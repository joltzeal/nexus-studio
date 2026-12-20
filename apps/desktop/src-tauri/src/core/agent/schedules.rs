use std::collections::HashSet;

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::{Value, json};
use uuid::Uuid;

use super::dto::{Assignment, BatchCreateInput, Preset, text, uuid};
use super::gateway::fields;
use super::schema::timestamp;
use super::service::{AgentService, browser_error};
use super::store::{AgentStore, read_job};
use super::{AgentResult, canonical, conflict, invalid, now_ms, storage_error};
use crate::core::browser::provider::{ProxyMode, WindowState};

pub(super) fn initialize(db: &Connection) -> AgentResult<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS agent_schedules(
           id TEXT PRIMARY KEY,
           connection_id TEXT NOT NULL,
           name TEXT NOT NULL,
           enabled INTEGER NOT NULL DEFAULT 1,
           preset TEXT NOT NULL,
           instruction TEXT NOT NULL DEFAULT '',
           concurrency INTEGER NOT NULL DEFAULT 2,
           confirm_direct INTEGER NOT NULL DEFAULT 0,
           window_start_minute INTEGER NOT NULL DEFAULT 540,
           window_end_minute INTEGER NOT NULL DEFAULT 690,
           weekdays_json TEXT NOT NULL,
           shuffle_order INTEGER NOT NULL DEFAULT 1,
           missed_policy TEXT NOT NULL DEFAULT 'skip',
           target_json TEXT NOT NULL,
           next_run_at_ms INTEGER,
           last_run_at TEXT,
           last_batch_id TEXT,
           last_status TEXT NOT NULL DEFAULT '',
           created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
           updated_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')));
         CREATE INDEX IF NOT EXISTS agent_schedules_due
           ON agent_schedules(enabled, next_run_at_ms);",
    )
    .map_err(storage_error)
}

fn random_u64() -> u64 {
    let bytes = Uuid::new_v4().into_bytes();
    u64::from_le_bytes([
        bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
    ])
}

fn random_in_inclusive(min: u32, max: u32) -> u32 {
    if max <= min {
        return min;
    }
    let span = u64::from(max - min) + 1;
    min + (random_u64() % span) as u32
}

fn shuffle<T>(items: &mut [T]) {
    if items.len() < 2 {
        return;
    }
    for i in (1..items.len()).rev() {
        let j = (random_u64() as usize) % (i + 1);
        items.swap(i, j);
    }
}

/// Computes the next UTC epoch millisecond timestamp for a schedule using
/// SQLite's local-timezone calendar conversion and randomized minute jitter
/// inside `[start_minute, end_minute]`.
fn compute_next_run_ms(
    db: &Connection,
    after_ms: i64,
    start_minute: u32,
    end_minute: u32,
    weekdays: &[u32],
) -> AgentResult<Option<i64>> {
    if weekdays.is_empty() {
        return Ok(None);
    }
    for day_offset in 0..=8i64 {
        let modifier = format!("+{day_offset} days");
        let weekday: u32 = db
            .query_row(
                "SELECT CAST(strftime('%w', ?1/1000.0, 'unixepoch', 'localtime', ?2) AS INTEGER)",
                params![after_ms, &modifier],
                |r| r.get(0),
            )
            .map_err(storage_error)?;
        if !weekdays.contains(&weekday) {
            continue;
        }
        let picked_minute = random_in_inclusive(start_minute, end_minute);
        let hour = picked_minute / 60;
        let minute = picked_minute % 60;
        let candidate_ms: i64 = db
            .query_row(
                "SELECT CAST(strftime('%s',
                   strftime('%Y-%m-%d', ?1/1000.0, 'unixepoch', 'localtime', ?2)
                   || printf(' %02d:%02d:00', ?3, ?4), 'utc') AS INTEGER) * 1000",
                params![after_ms, &modifier, hour, minute],
                |r| r.get(0),
            )
            .map_err(storage_error)?;
        if candidate_ms > after_ms + 30_000 {
            return Ok(Some(candidate_ms));
        }
        if day_offset == 0 {
            // If today's window hasn't closed yet, sample inside the remaining portion.
            let end_hour = end_minute / 60;
            let end_min = end_minute % 60;
            let end_ms: i64 = db
                .query_row(
                    "SELECT CAST(strftime('%s',
                       strftime('%Y-%m-%d', ?1/1000.0, 'unixepoch', 'localtime', '+0 days')
                       || printf(' %02d:%02d:00', ?2, ?3), 'utc') AS INTEGER) * 1000",
                    params![after_ms, end_hour, end_min],
                    |r| r.get(0),
                )
                .map_err(storage_error)?;
            if end_ms > after_ms + 60_000 {
                let remaining_mins = ((end_ms - after_ms) / 60_000) as u32;
                let offset_mins = random_in_inclusive(1, remaining_mins.max(1));
                return Ok(Some(after_ms + i64::from(offset_mins) * 60_000));
            }
        }
    }
    Ok(None)
}

#[derive(Debug, Clone)]
struct ScheduleRow {
    id: String,
    connection_id: String,
    name: String,
    enabled: bool,
    preset: String,
    instruction: String,
    concurrency: u32,
    confirm_direct: bool,
    window_start_minute: u32,
    window_end_minute: u32,
    weekdays: Vec<u32>,
    shuffle_order: bool,
    missed_policy: String,
    target: Value,
    next_run_at_ms: Option<i64>,
    last_run_at: Option<String>,
    last_batch_id: Option<String>,
    last_status: String,
    created_at: String,
    updated_at: String,
}

fn schedule_to_view(db: &Connection, row: &ScheduleRow) -> AgentResult<Value> {
    let next_run_at = match row.next_run_at_ms {
        Some(ms) => Some(timestamp(db, ms)?),
        None => None,
    };
    Ok(json!({
        "id": row.id,
        "connectionId": row.connection_id,
        "name": row.name,
        "enabled": row.enabled,
        "preset": row.preset,
        "instruction": row.instruction,
        "concurrency": row.concurrency,
        "confirmDirect": row.confirm_direct,
        "windowStartMinute": row.window_start_minute,
        "windowEndMinute": row.window_end_minute,
        "weekdays": row.weekdays,
        "shuffleOrder": row.shuffle_order,
        "missedPolicy": row.missed_policy,
        "target": row.target,
        "nextRunAt": next_run_at,
        "lastRunAt": row.last_run_at,
        "lastBatchId": row.last_batch_id,
        "lastStatus": row.last_status,
        "createdAt": row.created_at,
        "updatedAt": row.updated_at,
    }))
}

fn read_schedule_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ScheduleRow> {
    let weekdays_raw: String = row.get(10)?;
    let target_raw: String = row.get(13)?;
    Ok(ScheduleRow {
        id: row.get(0)?,
        connection_id: row.get(1)?,
        name: row.get(2)?,
        enabled: row.get::<_, i64>(3)? != 0,
        preset: row.get(4)?,
        instruction: row.get(5)?,
        concurrency: row.get::<_, u32>(6)?,
        confirm_direct: row.get::<_, i64>(7)? != 0,
        window_start_minute: row.get::<_, u32>(8)?,
        window_end_minute: row.get::<_, u32>(9)?,
        weekdays: serde_json::from_str(&weekdays_raw).unwrap_or_else(|_| vec![0, 1, 2, 3, 4, 5, 6]),
        shuffle_order: row.get::<_, i64>(11)? != 0,
        missed_policy: row.get(12)?,
        target: serde_json::from_str(&target_raw).unwrap_or_else(|_| json!({})),
        next_run_at_ms: row.get(14)?,
        last_run_at: row.get(15)?,
        last_batch_id: row.get(16)?,
        last_status: row.get(17)?,
        created_at: row.get(18)?,
        updated_at: row.get(19)?,
    })
}

const SELECT_SCHEDULE: &str = "SELECT id,connection_id,name,enabled,preset,instruction,concurrency,
    confirm_direct,window_start_minute,window_end_minute,weekdays_json,shuffle_order,missed_policy,
    target_json,next_run_at_ms,last_run_at,last_batch_id,last_status,created_at,updated_at
    FROM agent_schedules";

fn validate_target(value: &Value) -> AgentResult<Value> {
    fields(
        value,
        &[
            "folderIds",
            "windowIds",
            "includeBlocked",
            "minIntervalHours",
            "skipRunning",
            "maxWindows",
        ],
    )?;
    let mut folder_ids = Vec::new();
    if let Some(arr) = value.get("folderIds") {
        let items = arr
            .as_array()
            .ok_or_else(|| invalid("Schedule folderIds must be an array"))?;
        if items.len() > 50 {
            return Err(invalid("Too many folder filters in schedule"));
        }
        for item in items {
            let s = item
                .as_str()
                .ok_or_else(|| invalid("Invalid folderId in schedule"))?
                .trim();
            text(s, 1, 128)?;
            folder_ids.push(s.to_owned());
        }
    }
    let mut window_ids = Vec::new();
    if let Some(arr) = value.get("windowIds") {
        let items = arr
            .as_array()
            .ok_or_else(|| invalid("Schedule windowIds must be an array"))?;
        if items.len() > 100 {
            return Err(invalid("Too many explicit windows in schedule"));
        }
        for item in items {
            let s = item
                .as_str()
                .ok_or_else(|| invalid("Invalid windowId in schedule"))?;
            uuid(s)?;
            window_ids.push(s.to_owned());
        }
    }
    let include_blocked = value
        .get("includeBlocked")
        .map(|v| {
            v.as_bool()
                .ok_or_else(|| invalid("Invalid includeBlocked flag"))
        })
        .transpose()?
        .unwrap_or(true);
    let min_interval_hours = value
        .get("minIntervalHours")
        .map(|v| {
            v.as_u64()
                .filter(|n| *n <= 168)
                .ok_or_else(|| invalid("minIntervalHours must be 0..=168"))
        })
        .transpose()?
        .unwrap_or(18);
    let skip_running = value
        .get("skipRunning")
        .map(|v| {
            v.as_bool()
                .ok_or_else(|| invalid("Invalid skipRunning flag"))
        })
        .transpose()?
        .unwrap_or(true);
    let max_windows = value
        .get("maxWindows")
        .map(|v| {
            v.as_u64()
                .filter(|n| (1..=100).contains(n))
                .ok_or_else(|| invalid("maxWindows must be 1..=100"))
        })
        .transpose()?
        .unwrap_or(50);
    Ok(json!({
        "folderIds": folder_ids,
        "windowIds": window_ids,
        "includeBlocked": include_blocked,
        "minIntervalHours": min_interval_hours,
        "skipRunning": skip_running,
        "maxWindows": max_windows,
    }))
}

impl AgentStore {
    #[allow(clippy::let_and_return)]
    pub fn schedule_list(&self, connection_id: Option<&str>) -> AgentResult<Value> {
        let db = self.open()?;
        let rows: Vec<ScheduleRow> = if let Some(conn) = connection_id {
            let mut stmt = db
                .prepare(&format!(
                    "{SELECT_SCHEDULE} WHERE connection_id=?1 ORDER BY created_at DESC, id DESC LIMIT 100"
                ))
                .map_err(storage_error)?;
            let mapped = stmt
                .query_map([conn], read_schedule_row)
                .map_err(storage_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(storage_error)?;
            mapped
        } else {
            let mut stmt = db
                .prepare(&format!(
                    "{SELECT_SCHEDULE} ORDER BY created_at DESC, id DESC LIMIT 100"
                ))
                .map_err(storage_error)?;
            let mapped = stmt
                .query_map([], read_schedule_row)
                .map_err(storage_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(storage_error)?;
            mapped
        };
        let mut items = Vec::with_capacity(rows.len());
        for row in &rows {
            items.push(schedule_to_view(&db, row)?);
        }
        Ok(json!({ "items": items }))
    }

    pub fn schedule_save(&self, input: &Value) -> AgentResult<Value> {
        fields(
            input,
            &[
                "id",
                "connectionId",
                "name",
                "enabled",
                "preset",
                "instruction",
                "concurrency",
                "confirmDirect",
                "windowStartMinute",
                "windowEndMinute",
                "weekdays",
                "shuffleOrder",
                "missedPolicy",
                "target",
            ],
        )?;
        let id = match input.get("id").and_then(Value::as_str) {
            Some(existing) if !existing.trim().is_empty() => {
                uuid(existing)?;
                existing.to_owned()
            }
            _ => Uuid::new_v4().to_string(),
        };
        let connection_id = input["connectionId"]
            .as_str()
            .ok_or_else(|| invalid("Schedule connectionId is required"))?
            .trim();
        text(connection_id, 1, 128)?;
        let name = input["name"]
            .as_str()
            .ok_or_else(|| invalid("Schedule name is required"))?
            .trim();
        text(name, 1, 120)?;
        let enabled = input
            .get("enabled")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let preset = input
            .get("preset")
            .and_then(Value::as_str)
            .unwrap_or("warmup");
        if !matches!(preset, "warmup" | "inspect_accounts") {
            return Err(invalid(
                "Patrol schedules only support warmup or inspect_accounts presets",
            ));
        }
        let instruction = input
            .get("instruction")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        text(instruction, 0, 4000)?;
        let concurrency = input
            .get("concurrency")
            .and_then(Value::as_u64)
            .unwrap_or(2);
        if !(1..=10).contains(&concurrency) {
            return Err(invalid("Schedule concurrency must be 1..=10"));
        }
        let confirm_direct = input
            .get("confirmDirect")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let start_minute = input
            .get("windowStartMinute")
            .and_then(Value::as_u64)
            .unwrap_or(540);
        let end_minute = input
            .get("windowEndMinute")
            .and_then(Value::as_u64)
            .unwrap_or(690);
        if start_minute > 1439 || end_minute > 1439 || end_minute < start_minute {
            return Err(invalid("Schedule time window is invalid"));
        }
        let weekdays_val = input
            .get("weekdays")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_else(|| {
                vec![
                    json!(0),
                    json!(1),
                    json!(2),
                    json!(3),
                    json!(4),
                    json!(5),
                    json!(6),
                ]
            });
        if weekdays_val.is_empty() || weekdays_val.len() > 7 {
            return Err(invalid("Schedule weekdays must contain 1..=7 entries"));
        }
        let mut weekdays = Vec::with_capacity(weekdays_val.len());
        let mut seen_days = HashSet::new();
        for d in weekdays_val {
            let day = d
                .as_u64()
                .filter(|n| *n <= 6)
                .ok_or_else(|| invalid("Schedule weekday must be 0..=6"))?
                as u32;
            if !seen_days.insert(day) {
                return Err(invalid("Duplicate weekday in schedule"));
            }
            weekdays.push(day);
        }
        let shuffle_order = input
            .get("shuffleOrder")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let missed_policy = input
            .get("missedPolicy")
            .and_then(Value::as_str)
            .unwrap_or("skip");
        if !matches!(missed_policy, "skip" | "run_once") {
            return Err(invalid("Schedule missedPolicy must be skip or run_once"));
        }
        let target = match input.get("target") {
            Some(t) => validate_target(t)?,
            None => validate_target(&json!({}))?,
        };

        let mut db = self.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let next_run_ms = if enabled {
            compute_next_run_ms(
                &tx,
                now_ms(),
                start_minute as u32,
                end_minute as u32,
                &weekdays,
            )?
        } else {
            None
        };
        tx.execute(
            "INSERT INTO agent_schedules(
               id,connection_id,name,enabled,preset,instruction,concurrency,confirm_direct,
               window_start_minute,window_end_minute,weekdays_json,shuffle_order,missed_policy,
               target_json,next_run_at_ms,updated_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
             ON CONFLICT(id) DO UPDATE SET
               connection_id=excluded.connection_id,
               name=excluded.name,
               enabled=excluded.enabled,
               preset=excluded.preset,
               instruction=excluded.instruction,
               concurrency=excluded.concurrency,
               confirm_direct=excluded.confirm_direct,
               window_start_minute=excluded.window_start_minute,
               window_end_minute=excluded.window_end_minute,
               weekdays_json=excluded.weekdays_json,
               shuffle_order=excluded.shuffle_order,
               missed_policy=excluded.missed_policy,
               target_json=excluded.target_json,
               next_run_at_ms=excluded.next_run_at_ms,
               updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')",
            params![
                &id,
                connection_id,
                name,
                i64::from(enabled),
                preset,
                instruction,
                concurrency as i64,
                i64::from(confirm_direct),
                start_minute as i64,
                end_minute as i64,
                canonical(&json!(weekdays)),
                i64::from(shuffle_order),
                missed_policy,
                canonical(&target),
                next_run_ms,
            ],
        )
        .map_err(storage_error)?;
        let saved: ScheduleRow = tx
            .query_row(
                &format!("{SELECT_SCHEDULE} WHERE id=?1"),
                [&id],
                read_schedule_row,
            )
            .map_err(storage_error)?;
        let view = schedule_to_view(&tx, &saved)?;
        tx.commit().map_err(storage_error)?;
        Ok(view)
    }

    pub fn schedule_delete(&self, id: &str) -> AgentResult<Value> {
        uuid(id)?;
        let db = self.open()?;
        let affected = db
            .execute("DELETE FROM agent_schedules WHERE id=?1", [id])
            .map_err(storage_error)?;
        Ok(json!({ "deleted": affected > 0, "id": id }))
    }

    fn schedule_get_row(&self, id: &str) -> AgentResult<ScheduleRow> {
        uuid(id)?;
        let db = self.open()?;
        db.query_row(
            &format!("{SELECT_SCHEDULE} WHERE id=?1"),
            [id],
            read_schedule_row,
        )
        .optional()
        .map_err(storage_error)?
        .ok_or_else(|| invalid("Schedule not found"))
    }

    /// Atomically claims due schedules and advances `next_run_at_ms` first so
    /// concurrent ticks or restarts never double-fire the same scheduled slot.
    fn claim_due_schedules(&self) -> AgentResult<Vec<(ScheduleRow, bool)>> {
        let mut db = self.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let now = now_ms();
        let mut stmt = tx
            .prepare(&format!(
                "{SELECT_SCHEDULE} WHERE enabled=1 AND next_run_at_ms IS NOT NULL AND next_run_at_ms<=?1
                 ORDER BY next_run_at_ms ASC LIMIT 10"
            ))
            .map_err(storage_error)?;
        let due = stmt
            .query_map([now], read_schedule_row)
            .map_err(storage_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage_error)?;
        drop(stmt);

        let mut claimed = Vec::with_capacity(due.len());
        for row in due {
            let overdue_ms = now.saturating_sub(row.next_run_at_ms.unwrap_or(now));
            // Missed window if app was asleep > 2 hours past the picked slot
            let missed_skip = row.missed_policy == "skip" && overdue_ms > 2 * 3_600_000;
            let next_ms = compute_next_run_ms(
                &tx,
                now + 60_000,
                row.window_start_minute,
                row.window_end_minute,
                &row.weekdays,
            )?;
            let status_update = if missed_skip {
                "已错过时间窗，按策略跳过并顺延至下次"
            } else {
                "正在挑选目标窗口并创建批次"
            };
            tx.execute(
                "UPDATE agent_schedules SET next_run_at_ms=?2,last_status=?3,
                 updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?1",
                params![&row.id, next_ms, status_update],
            )
            .map_err(storage_error)?;
            claimed.push((row, missed_skip));
        }
        tx.commit().map_err(storage_error)?;
        Ok(claimed)
    }

    fn record_schedule_outcome(
        &self,
        id: &str,
        batch_id: Option<&str>,
        status: &str,
    ) -> AgentResult<()> {
        let db = self.open()?;
        db.execute(
            "UPDATE agent_schedules SET
               last_run_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
               last_batch_id=COALESCE(?2,last_batch_id),
               last_status=?3,
               updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE id=?1",
            params![id, batch_id, status],
        )
        .map_err(storage_error)?;
        Ok(())
    }

    fn window_recently_patrolled(
        &self,
        window_id: &str,
        min_interval_hours: u64,
    ) -> AgentResult<bool> {
        if min_interval_hours == 0 {
            return Ok(false);
        }
        let db = self.open()?;
        let cutoff = timestamp(&db, now_ms() - (min_interval_hours as i64) * 3_600_000)?;
        db.query_row(
            "SELECT EXISTS(
               SELECT 1 FROM agent_job_receipts r JOIN agent_jobs j ON j.id=r.job_id
               WHERE json_extract(j.snapshot_json,'$.windowId')=?1
                 AND r.updated_at>=?2
             )",
            params![window_id, cutoff],
            |r| r.get(0),
        )
        .map_err(storage_error)
    }

    fn resource_in_cooldown_or_busy(&self, window_id: &str, account_id: &str) -> AgentResult<bool> {
        let db = self.open()?;
        let now = now_ms();
        let win_key = format!("window:{window_id}");
        let acc_key = format!("account:{account_id}");
        let busy: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM agent_resources WHERE resource_key IN (?1,?2))
                     OR EXISTS(SELECT 1 FROM agent_cooldowns WHERE resource_key IN (?1,?2) AND until_ms>?3)",
                params![win_key, acc_key, now],
                |r| r.get(0),
            )
            .map_err(storage_error)?;
        Ok(busy)
    }

    pub(super) fn attention_retry_candidates(
        &self,
        batch_id: &str,
    ) -> AgentResult<(Preset, String, u32, bool, Vec<String>)> {
        uuid(batch_id)?;
        let db = self.open()?;
        let (preset_str, instruction, concurrency): (String, String, u32) = db
            .query_row(
                "SELECT preset,instruction,concurrency FROM agent_batches WHERE id=?1",
                [batch_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(storage_error)?
            .ok_or_else(|| invalid("Batch not found"))?;
        let preset = match preset_str.as_str() {
            "warmup" => Preset::Warmup,
            "inspect_accounts" => Preset::InspectAccounts,
            _ => {
                return Err(invalid(
                    "一键复检异常窗口仅支持预热（warmup）与账号巡检（inspect_accounts）批次",
                ));
            }
        };
        let mut stmt = db
            .prepare(
                "SELECT id FROM agent_jobs
                 WHERE batch_id=?1 AND state IN ('login_required','failed','review_required','paused')
                 ORDER BY created_at, id",
            )
            .map_err(storage_error)?;
        let job_ids = stmt
            .query_map([batch_id], |r| r.get::<_, String>(0))
            .map_err(storage_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage_error)?;
        drop(stmt);

        let mut window_ids = Vec::new();
        let mut seen = HashSet::new();
        let mut confirm_direct = false;
        for job_id in job_ids {
            let job = read_job(&db, &job_id)?;
            confirm_direct |= job.snapshot.confirm_direct;
            if seen.insert(job.snapshot.window_id.clone()) {
                window_ids.push(job.snapshot.window_id);
            }
        }
        Ok((preset, instruction, concurrency, confirm_direct, window_ids))
    }
}

impl AgentService {
    pub fn schedule_list(&self, connection_id: Option<String>) -> AgentResult<Value> {
        self.store.schedule_list(connection_id.as_deref())
    }

    pub fn schedule_save(&self, input: Value) -> AgentResult<Value> {
        self.store.schedule_save(&input)
    }

    pub fn schedule_delete(&self, id: &str) -> AgentResult<Value> {
        self.store.schedule_delete(id)
    }

    pub fn schedule_run_now(&self, id: &str) -> AgentResult<Value> {
        let row = self.store.schedule_get_row(id)?;
        self.execute_schedule(&row)
    }

    pub(super) fn tick_schedules(&self) {
        let Ok(claimed) = self.store.claim_due_schedules() else {
            return;
        };
        for (row, missed_skip) in claimed {
            if missed_skip {
                continue;
            }
            let _ = self.execute_schedule(&row);
        }
    }

    fn execute_schedule(&self, row: &ScheduleRow) -> AgentResult<Value> {
        let windows = self
            .windows()?
            .list(Some(&row.connection_id))
            .map_err(browser_error)?;

        let folder_filter: HashSet<String> = row.target["folderIds"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        let explicit_windows: HashSet<String> = row.target["windowIds"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        let include_blocked = row.target["includeBlocked"].as_bool().unwrap_or(true);
        let skip_running = row.target["skipRunning"].as_bool().unwrap_or(true);
        let min_interval_hours = row.target["minIntervalHours"].as_u64().unwrap_or(18);
        let max_windows = row.target["maxWindows"]
            .as_u64()
            .unwrap_or(50)
            .clamp(1, 100) as usize;

        let mut candidates = Vec::new();
        let mut skipped_running: u64 = 0;
        let mut skipped_recent: u64 = 0;
        let mut skipped_cooldown: u64 = 0;
        let mut skipped_unbound: u64 = 0;
        let mut seen_accounts = HashSet::new();
        let mut seen_identities = HashSet::new();

        for w in windows {
            if !explicit_windows.is_empty() && !explicit_windows.contains(&w.id) {
                continue;
            }
            if !folder_filter.is_empty() {
                let in_folder = w
                    .group_id
                    .as_ref()
                    .is_some_and(|gid| folder_filter.contains(gid));
                if !in_folder {
                    continue;
                }
            }
            if matches!(
                w.state,
                WindowState::Unknown
                    | WindowState::Missing
                    | WindowState::Starting
                    | WindowState::Stopping
            ) {
                continue;
            }
            if skip_running && w.state == WindowState::Running {
                skipped_running += 1;
                continue;
            }
            if !row.confirm_direct && w.proxy_mode == ProxyMode::Direct {
                continue;
            }
            let Ok((account, _origin)) = self.account_snapshot(&w.id) else {
                skipped_unbound += 1;
                continue;
            };
            if !include_blocked && account["status"] == "blocked" {
                continue;
            }
            let Some(account_id) = account["accountId"].as_str() else {
                skipped_unbound += 1;
                continue;
            };
            if !seen_accounts.insert(account_id.to_owned()) {
                continue;
            }
            if let Some(platform_uid) = account["platformUserId"].as_str().filter(|s| !s.is_empty())
            {
                let norm_uid = platform_uid.trim_start_matches('0').to_owned();
                if !seen_identities.insert(norm_uid) {
                    continue;
                }
            }
            if self
                .store
                .resource_in_cooldown_or_busy(&w.id, account_id)
                .unwrap_or(true)
            {
                skipped_cooldown += 1;
                continue;
            }
            if self
                .store
                .window_recently_patrolled(&w.id, min_interval_hours)
                .unwrap_or(false)
            {
                skipped_recent += 1;
                continue;
            }
            candidates.push(w.id);
        }

        if row.shuffle_order {
            shuffle(&mut candidates);
        }
        candidates.truncate(max_windows);

        if candidates.is_empty() {
            let summary = format!(
                "无可巡检窗口（人工使用跳过 {skipped_running}，近期已巡检跳过 {skipped_recent}，冷却/占用跳过 {skipped_cooldown}，未绑定跳过 {skipped_unbound}）"
            );
            let _ = self.store.record_schedule_outcome(&row.id, None, &summary);
            return Ok(json!({
                "batch": Value::Null,
                "selectedWindows": 0,
                "status": summary,
            }));
        }

        let preset = match row.preset.as_str() {
            "inspect_accounts" => Preset::InspectAccounts,
            _ => Preset::Warmup,
        };
        let selected_count = candidates.len();
        let batch_input = BatchCreateInput {
            operation_id: Uuid::new_v4().to_string(),
            preset,
            confirm_direct: row.confirm_direct,
            instruction: row.instruction.clone(),
            concurrency: row.concurrency,
            assignments: candidates
                .into_iter()
                .map(|window_id| Assignment {
                    window_id,
                    product_ids: vec![],
                    overrides: vec![],
                    messages: vec![],
                })
                .collect(),
        };
        match self.create(batch_input) {
            Ok(batch) => {
                let batch_id = batch["id"].as_str();
                let summary = format!("已创建巡店批次（{selected_count} 个窗口）");
                let _ = self
                    .store
                    .record_schedule_outcome(&row.id, batch_id, &summary);
                Ok(json!({
                    "batch": batch,
                    "selectedWindows": selected_count,
                    "status": summary,
                }))
            }
            Err(err) => {
                let summary = format!("计划触发失败：{}", err.message);
                let _ = self.store.record_schedule_outcome(&row.id, None, &summary);
                Err(err)
            }
        }
    }

    /// Creates a focused follow-up batch retrying ONLY the windows in `batch_id`
    /// that require attention (`login_required`, `failed`, `review_required`, `paused`).
    pub fn retry_attention_batch(&self, batch_id: &str) -> AgentResult<Value> {
        let (preset, instruction, concurrency, confirm_direct, window_ids) =
            self.store.attention_retry_candidates(batch_id)?;
        if window_ids.is_empty() {
            return Err(conflict("该批次没有可复检的异常或掉登窗口"));
        }
        let input = BatchCreateInput {
            operation_id: Uuid::new_v4().to_string(),
            preset,
            confirm_direct,
            instruction,
            concurrency,
            assignments: window_ids
                .into_iter()
                .map(|window_id| Assignment {
                    window_id,
                    product_ids: vec![],
                    overrides: vec![],
                    messages: vec![],
                })
                .collect(),
        };
        self.create(input)
    }
}
