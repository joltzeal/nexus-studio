use std::collections::BTreeMap;

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};

use super::dto::text;
use super::gateway::{fields, validate_timestamp};
use super::store::{Job, event, read_job};
use super::{AgentResult, canonical, invalid, now_ms, storage_error};

pub(super) fn initialize(db: &Connection) -> AgentResult<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS agent_job_receipts(
           job_id TEXT PRIMARY KEY REFERENCES agent_jobs(id),
           receipt_json TEXT NOT NULL,
           prev_receipt_json TEXT,
           updated_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')));
         CREATE TABLE IF NOT EXISTS agent_batch_breakers(
           batch_id TEXT PRIMARY KEY REFERENCES agent_batches(id),
           tripped_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
           reason TEXT NOT NULL,
           risk_count INTEGER NOT NULL DEFAULT 0);",
    )
    .map_err(storage_error)?;
    let has_prev: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('agent_job_receipts') WHERE name='prev_receipt_json')",
            [],
            |r| r.get(0),
        )
        .map_err(storage_error)?;
    if !has_prev {
        db.execute(
            "ALTER TABLE agent_job_receipts ADD COLUMN prev_receipt_json TEXT",
            [],
        )
        .map_err(storage_error)?;
    }
    Ok(())
}

fn valid_amount(value: &str) -> bool {
    let unsigned = value.strip_prefix('-').unwrap_or(value);
    let (whole, fraction) = unsigned
        .split_once('.')
        .map_or((unsigned, None), |(a, b)| (a, Some(b)));
    value.len() <= 18
        && !whole.is_empty()
        && whole.len() <= 12
        && whole.bytes().all(|b| b.is_ascii_digit())
        && (whole == "0" || !whole.starts_with('0'))
        && fraction
            .is_none_or(|v| !v.is_empty() && v.len() <= 4 && v.bytes().all(|b| b.is_ascii_digit()))
}

fn validate_money(value: &Value) -> AgentResult<()> {
    if value.is_null() {
        return Ok(());
    }
    fields(value, &["amount", "currency"])?;
    let amount = value["amount"]
        .as_str()
        .ok_or_else(|| invalid("Receipt money amount must be a decimal string"))?;
    let currency = value["currency"]
        .as_str()
        .ok_or_else(|| invalid("Receipt money currency must be a 3-letter code"))?;
    if !valid_amount(amount)
        || currency.len() != 3
        || !currency.bytes().all(|b| b.is_ascii_uppercase())
    {
        return Err(invalid("Invalid receipt money value"));
    }
    Ok(())
}

fn validate_sync_flags(value: &Value) -> AgentResult<()> {
    fields(value, &["identity", "wallet", "bankAccounts"])?;
    for key in ["identity", "wallet", "bankAccounts"] {
        if let Some(flag) = value.get(key)
            && !flag.is_boolean()
        {
            return Err(invalid("Invalid receipt account-pool sync flag"));
        }
    }
    Ok(())
}

/// Strict PII-free validation for `StepOutput.receipt` (no bank names, masked
/// account numbers, or routing numbers are ever accepted).
pub(super) fn validate_receipt(value: &Value) -> AgentResult<()> {
    fields(
        value,
        &[
            "platform",
            "accountStatus",
            "failureKind",
            "isAccountBanned",
            "platformUserId",
            "username",
            "executionMode",
            "wallet",
            "bankAccounts",
            "messages",
            "orders",
            "wardrobe",
            "warmup",
            "syncedToVintedAccounts",
            "syncedToAccountPool",
            "observedAt",
        ],
    )?;
    if let Some(platform) = value.get("platform") {
        text(
            platform
                .as_str()
                .ok_or_else(|| invalid("Invalid receipt platform"))?,
            1,
            64,
        )?;
    }
    if !matches!(
        value["accountStatus"].as_str(),
        Some("active" | "blocked" | "logged_out" | "unknown")
    ) {
        return Err(invalid("Invalid receipt accountStatus"));
    }
    if let Some(kind) = value.get("failureKind")
        && !matches!(
            kind.as_str(),
            Some(
                "none"
                    | "blocked"
                    | "login_required"
                    | "challenge"
                    | "proxy_error"
                    | "schema_drift"
                    | "timeout"
                    | "unknown"
            )
        )
    {
        return Err(invalid("Invalid receipt failureKind"));
    }
    if let Some(banned) = value.get("isAccountBanned")
        && !banned.is_boolean()
    {
        return Err(invalid("Invalid receipt isAccountBanned"));
    }
    if let Some(uid) = value.get("platformUserId").filter(|v| !v.is_null()) {
        let uid = uid
            .as_str()
            .ok_or_else(|| invalid("Invalid receipt platformUserId"))?;
        if uid.is_empty()
            || uid.len() > 32
            || uid.starts_with('0')
            || !uid.bytes().all(|b| b.is_ascii_digit())
        {
            return Err(invalid("Invalid receipt platformUserId"));
        }
    }
    if let Some(username) = value.get("username").filter(|v| !v.is_null()) {
        text(
            username
                .as_str()
                .ok_or_else(|| invalid("Invalid receipt username"))?,
            0,
            200,
        )?;
    }
    if let Some(mode) = value.get("executionMode")
        && !matches!(
            mode.as_str(),
            Some("api_only" | "api_only_blocked" | "warmup_and_api")
        )
    {
        return Err(invalid("Invalid receipt executionMode"));
    }
    if let Some(wallet) = value.get("wallet") {
        fields(wallet, &["status", "available", "pending"])?;
        if !matches!(
            wallet["status"].as_str(),
            Some("observed" | "not_activated" | "unavailable" | "skipped")
        ) {
            return Err(invalid("Invalid receipt wallet status"));
        }
        if let Some(avail) = wallet.get("available") {
            validate_money(avail)?;
        }
        if let Some(pend) = wallet.get("pending") {
            validate_money(pend)?;
        }
    }
    if let Some(banks) = value.get("bankAccounts") {
        fields(banks, &["status", "count", "hasDefault"])?;
        if !matches!(
            banks["status"].as_str(),
            Some("observed" | "unavailable" | "skipped")
        ) {
            return Err(invalid("Invalid receipt bankAccounts status"));
        }
        if let Some(count) = banks.get("count").filter(|v| !v.is_null())
            && count.as_u64().is_none_or(|n| n > 20)
        {
            return Err(invalid("Invalid receipt bankAccounts count"));
        }
        if let Some(def) = banks.get("hasDefault").filter(|v| !v.is_null())
            && !def.is_boolean()
        {
            return Err(invalid("Invalid receipt bankAccounts hasDefault"));
        }
    }
    if let Some(msgs) = value.get("messages") {
        fields(
            msgs,
            &[
                "status",
                "unreadMessages",
                "unreadNotifications",
                "conversationCount",
            ],
        )?;
        if !matches!(
            msgs["status"].as_str(),
            Some("observed" | "unavailable" | "skipped")
        ) {
            return Err(invalid("Invalid receipt messages status"));
        }
        for (key, limit) in [
            ("unreadMessages", 1_000_000u64),
            ("unreadNotifications", 1_000_000u64),
            ("conversationCount", 10_000u64),
        ] {
            if let Some(val) = msgs.get(key).filter(|v| !v.is_null())
                && val.as_u64().is_none_or(|n| n > limit)
            {
                return Err(invalid("Invalid receipt messages counter"));
            }
        }
    }
    if let Some(orders) = value.get("orders") {
        fields(orders, &["status", "pendingShipment", "awaitingAction"])?;
        if !matches!(
            orders["status"].as_str(),
            Some("observed" | "unavailable" | "skipped")
        ) {
            return Err(invalid("Invalid receipt orders status"));
        }
        for key in ["pendingShipment", "awaitingAction"] {
            if let Some(val) = orders.get(key).filter(|v| !v.is_null())
                && val.as_u64().is_none_or(|n| n > 10_000)
            {
                return Err(invalid("Invalid receipt orders counter"));
            }
        }
    }
    if let Some(wardrobe) = value.get("wardrobe") {
        fields(wardrobe, &["status", "totalEntries"])?;
        if !matches!(
            wardrobe["status"].as_str(),
            Some("observed" | "unavailable" | "skipped")
        ) {
            return Err(invalid("Invalid receipt wardrobe status"));
        }
        if let Some(total) = wardrobe.get("totalEntries").filter(|v| !v.is_null())
            && total.as_u64().is_none_or(|n| n > 1_000_000)
        {
            return Err(invalid("Invalid receipt wardrobe totalEntries"));
        }
    }
    if let Some(warmup) = value.get("warmup") {
        fields(
            warmup,
            &[
                "visitedItems",
                "searches",
                "favorites",
                "noImageMode",
                "durationMs",
            ],
        )?;
        for (key, limit) in [
            ("visitedItems", 100u64),
            ("searches", 50u64),
            ("favorites", 10u64),
            ("durationMs", 3_600_000u64),
        ] {
            if let Some(val) = warmup.get(key)
                && val.as_u64().is_none_or(|n| n > limit)
            {
                return Err(invalid("Invalid receipt warmup counter"));
            }
        }
        if let Some(mode) = warmup.get("noImageMode")
            && !matches!(mode.as_str(), Some("off" | "cdn_only" | "all_images"))
        {
            return Err(invalid("Invalid receipt warmup noImageMode"));
        }
    }
    if let Some(synced) = value.get("syncedToVintedAccounts") {
        validate_sync_flags(synced)?;
    }
    if let Some(synced) = value.get("syncedToAccountPool") {
        validate_sync_flags(synced)?;
    }
    if let Some(at) = value.get("observedAt") {
        validate_timestamp(
            at.as_str()
                .ok_or_else(|| invalid("Invalid receipt observedAt"))?,
        )?;
    }
    if canonical(value).len() > 16 * 1024 {
        return Err(invalid("Receipt exceeds bounded byte budget"));
    }
    Ok(())
}

fn find_previous_account_receipt(
    db: &Connection,
    batch_id: &str,
    account_id: &str,
) -> AgentResult<Option<String>> {
    db.query_row(
        "SELECT r.receipt_json
         FROM agent_job_receipts r JOIN agent_jobs j ON j.id=r.job_id
         WHERE j.batch_id!=?1
           AND json_extract(j.snapshot_json,'$.account.accountId')=?2
         ORDER BY r.updated_at DESC, r.job_id DESC
         LIMIT 1",
        params![batch_id, account_id],
        |r| r.get(0),
    )
    .optional()
    .map_err(storage_error)
}

fn is_newly_blocked(job: &Job, receipt: Option<&Value>, prev: Option<&Value>) -> bool {
    let cur_blocked = job.state == "blocked"
        || receipt.and_then(|r| r["accountStatus"].as_str()) == Some("blocked");
    if !cur_blocked {
        return false;
    }
    if let Some(prev_receipt) = prev {
        return prev_receipt["accountStatus"].as_str() != Some("blocked");
    }
    job.snapshot.account["status"].as_str() != Some("blocked")
}

fn receipt_is_high_risk(job: &Job, receipt: &Value, prev: Option<&Value>) -> bool {
    let kind = receipt["failureKind"].as_str().unwrap_or("none");
    matches!(kind, "challenge" | "proxy_error" | "schema_drift")
        || is_newly_blocked(job, Some(receipt), prev)
}

fn evaluate_circuit_breaker(
    db: &Connection,
    job: &Job,
    receipt: &Value,
    prev: Option<&Value>,
) -> AgentResult<()> {
    let kind = receipt["failureKind"].as_str().unwrap_or("none");
    let cooldown_ms = job.settings["execution"]["circuitBreakerCooldownMs"]
        .as_u64()
        .unwrap_or(3_600_000)
        .clamp(60_000, 86_400_000) as i64;
    if matches!(kind, "challenge" | "proxy_error" | "schema_drift")
        && let Ok(account_id) = job.snapshot.account_id()
    {
        let resource_key = format!("account:{account_id}");
        let until = now_ms().saturating_add(cooldown_ms);
        db.execute(
            "INSERT INTO agent_cooldowns(resource_key,until_ms) VALUES(?1,?2)
             ON CONFLICT(resource_key) DO UPDATE SET until_ms=MAX(until_ms,excluded.until_ms)",
            params![resource_key, until],
        )
        .map_err(storage_error)?;
    }

    let threshold = job.settings["execution"]["circuitBreakerThreshold"]
        .as_u64()
        .unwrap_or(3);
    if threshold == 0 || !receipt_is_high_risk(job, receipt, prev) {
        return Ok(());
    }
    let already_tripped: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM agent_batch_breakers WHERE batch_id=?1)",
            [&job.batch_id],
            |r| r.get(0),
        )
        .map_err(storage_error)?;
    if already_tripped {
        return Ok(());
    }

    let mut stmt = db
        .prepare(
            "SELECT j.id,r.receipt_json,r.prev_receipt_json
             FROM agent_jobs j JOIN agent_job_receipts r ON r.job_id=j.id
             WHERE j.batch_id=?1",
        )
        .map_err(storage_error)?;
    let rows = stmt
        .query_map([&job.batch_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(storage_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(storage_error)?;
    drop(stmt);

    let mut risk_count: u64 = 0;
    let mut challenge_count: u64 = 0;
    let mut proxy_count: u64 = 0;
    let mut drift_count: u64 = 0;
    let mut newly_blocked_count: u64 = 0;
    for (row_job_id, raw_rec, raw_prev) in rows {
        let Ok(rec) = serde_json::from_str::<Value>(&raw_rec) else {
            continue;
        };
        let prev_val = raw_prev.and_then(|s| serde_json::from_str::<Value>(&s).ok());
        let row_job = read_job(db, &row_job_id)?;
        let rk = rec["failureKind"].as_str().unwrap_or("none");
        let nb = is_newly_blocked(&row_job, Some(&rec), prev_val.as_ref());
        if matches!(rk, "challenge" | "proxy_error" | "schema_drift") || nb {
            risk_count += 1;
            match rk {
                "challenge" => challenge_count += 1,
                "proxy_error" => proxy_count += 1,
                "schema_drift" => drift_count += 1,
                _ => {}
            }
            if nb {
                newly_blocked_count += 1;
            }
        }
    }

    if risk_count >= threshold {
        let mut parts = Vec::new();
        if challenge_count > 0 {
            parts.push(format!("人机验证 {challenge_count}"));
        }
        if proxy_count > 0 {
            parts.push(format!("代理异常 {proxy_count}"));
        }
        if drift_count > 0 {
            parts.push(format!("接口结构变化 {drift_count}"));
        }
        if newly_blocked_count > 0 {
            parts.push(format!("新增封禁 {newly_blocked_count}"));
        }
        let reason = format!(
            "累计高风险异常 {risk_count} 次达到熔断阈值 {threshold}（{}），已自动暂停剩余队列",
            parts.join("，")
        );
        db.execute(
            "INSERT OR IGNORE INTO agent_batch_breakers(batch_id,reason,risk_count) VALUES(?1,?2,?3)",
            params![&job.batch_id, &reason, risk_count as i64],
        )
        .map_err(storage_error)?;
        db.execute(
            "UPDATE agent_batches SET control='pause',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE id=?1 AND control='run'",
            [&job.batch_id],
        )
        .map_err(storage_error)?;
        event(
            db,
            &job.batch_id,
            Some(&job.id),
            "batch.circuit_breaker_tripped",
            &reason,
        )?;
    }
    Ok(())
}

fn merge_sync_object(merged: &mut Map<String, Value>, key: &str, value: &Value) {
    let mut prev = merged
        .get(key)
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    for flag in ["identity", "wallet", "bankAccounts"] {
        let prev_val = prev.get(flag).and_then(Value::as_bool).unwrap_or(false);
        let next_val = value.get(flag).and_then(Value::as_bool).unwrap_or(false);
        prev.insert(flag.to_owned(), json!(prev_val || next_val));
    }
    merged.insert(key.to_owned(), Value::Object(prev));
}

pub(super) fn merge_and_save_receipt(
    db: &Connection,
    job_id: &str,
    incoming: &Value,
) -> AgentResult<()> {
    validate_receipt(incoming)?;
    let job = read_job(db, job_id)?;
    let existing: Option<(String, Option<String>)> = db
        .query_row(
            "SELECT receipt_json,prev_receipt_json FROM agent_job_receipts WHERE job_id=?1",
            [job_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(storage_error)?;
    let (mut merged, prev_raw): (Map<String, Value>, Option<String>) = match existing {
        Some((raw, prev)) => (
            serde_json::from_str::<Value>(&raw)
                .ok()
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_default(),
            prev,
        ),
        None => {
            let prev = match job.snapshot.account_id() {
                Ok(account_id) => find_previous_account_receipt(db, &job.batch_id, account_id)?,
                Err(_) => None,
            };
            (Map::new(), prev)
        }
    };
    if let Some(inc) = incoming.as_object() {
        for (key, value) in inc {
            if key == "syncedToVintedAccounts" || key == "syncedToAccountPool" {
                merge_sync_object(&mut merged, key, value);
            } else {
                merged.insert(key.clone(), value.clone());
            }
        }
    }
    let merged_value = Value::Object(merged);
    db.execute(
        "INSERT INTO agent_job_receipts(job_id,receipt_json,prev_receipt_json,updated_at)
         VALUES(?1,?2,?3,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(job_id) DO UPDATE SET receipt_json=excluded.receipt_json,
         updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')",
        params![job_id, canonical(&merged_value), prev_raw.as_deref()],
    )
    .map_err(storage_error)?;
    let prev_val = prev_raw.and_then(|s| serde_json::from_str::<Value>(&s).ok());
    evaluate_circuit_breaker(db, &job, &merged_value, prev_val.as_ref())?;
    Ok(())
}

pub(super) fn read_job_receipt(db: &Connection, job_id: &str) -> AgentResult<Option<Value>> {
    let raw: Option<String> = db
        .query_row(
            "SELECT receipt_json FROM agent_job_receipts WHERE job_id=?1",
            [job_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(storage_error)?;
    raw.map(|s| serde_json::from_str(&s).map_err(storage_error))
        .transpose()
}

/// Parses a validated decimal money string (`-?whole(.frac{1,4})?`) into exact
/// fixed-point units scaled by `10_000` (4 decimal places) to avoid float drift.
fn parse_scaled_amount(raw: &str) -> Option<i128> {
    if !valid_amount(raw) {
        return None;
    }
    let (negative, unsigned) = match raw.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, raw),
    };
    let (whole_str, frac_str) = unsigned
        .split_once('.')
        .map_or((unsigned, ""), |(w, f)| (w, f));
    let whole: i128 = whole_str.parse().ok()?;
    let mut frac: i128 = 0;
    for (idx, b) in frac_str.bytes().enumerate() {
        let digit = i128::from(b - b'0');
        let mult = match idx {
            0 => 1_000,
            1 => 100,
            2 => 10,
            3 => 1,
            _ => return None,
        };
        frac += digit * mult;
    }
    let scaled = whole.checked_mul(10_000)?.checked_add(frac)?;
    Some(if negative { -scaled } else { scaled })
}

fn format_scaled_amount(scaled: i128) -> String {
    let negative = scaled < 0;
    let abs = scaled.unsigned_abs();
    let whole = abs / 10_000;
    let frac = abs % 10_000;
    let mut frac_str = format!("{frac:04}");
    while frac_str.len() > 2 && frac_str.ends_with('0') {
        frac_str.pop();
    }
    if negative {
        format!("-{whole}.{frac_str}")
    } else {
        format!("{whole}.{frac_str}")
    }
}

#[derive(Default)]
struct CurrencyAccumulator {
    available_scaled: i128,
    pending_scaled: i128,
    available_accounts: u64,
    pending_accounts: u64,
}

#[derive(Default)]
struct CurrencyDeltaAccumulator {
    available_delta: i128,
    pending_delta: i128,
    has_delta: bool,
}

fn money_parts(value: &Value) -> Option<(i128, &str)> {
    let amount = value["amount"].as_str()?;
    let currency = value["currency"].as_str()?;
    let scaled = parse_scaled_amount(amount)?;
    Some((scaled, currency))
}

pub(super) fn batch_report(db: &Connection, batch_id: &str) -> AgentResult<Value> {
    let mut stmt = db
        .prepare(
            "SELECT j.id,r.receipt_json,r.prev_receipt_json
             FROM agent_jobs j LEFT JOIN agent_job_receipts r ON r.job_id=j.id
             WHERE j.batch_id=?1 ORDER BY j.created_at,j.id",
        )
        .map_err(storage_error)?;
    let rows = stmt
        .query_map([batch_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(storage_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(storage_error)?;
    drop(stmt);

    let breaker_reason: Option<String> = db
        .query_row(
            "SELECT reason FROM agent_batch_breakers WHERE batch_id=?1",
            [batch_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(storage_error)?;

    let mut total_windows: u64 = 0;
    let mut completed_windows: u64 = 0;
    let mut blocked_windows: u64 = 0;
    let mut login_required_windows: u64 = 0;
    let mut attention_windows: u64 = 0;
    let mut running_windows: u64 = 0;
    let mut queued_windows: u64 = 0;
    let mut challenge_windows: u64 = 0;
    let mut proxy_error_windows: u64 = 0;
    let mut schema_drift_windows: u64 = 0;
    let mut pending_shipment_total: u64 = 0;
    let mut unread_messages_total: u64 = 0;
    let mut synced_count: u64 = 0;

    let mut blocked_accounts: Vec<Value> = Vec::new();
    let mut newly_blocked_accounts: Vec<Value> = Vec::new();
    let mut unread_highlights: Vec<(u64, Value)> = Vec::new();
    let mut balances: Vec<Value> = Vec::new();
    let mut currencies: BTreeMap<String, CurrencyAccumulator> = BTreeMap::new();
    let mut deltas: BTreeMap<String, CurrencyDeltaAccumulator> = BTreeMap::new();

    for (job_id, receipt_raw, prev_raw) in rows {
        let job = read_job(db, &job_id)?;
        total_windows += 1;
        match job.state.as_str() {
            "completed" | "skipped" => completed_windows += 1,
            "blocked" => {
                blocked_windows += 1;
                attention_windows += 1;
            }
            "login_required" => {
                login_required_windows += 1;
                attention_windows += 1;
            }
            "review_required" | "result_unknown" | "sync_pending" | "failed" => {
                attention_windows += 1;
            }
            "running" => running_windows += 1,
            "queued" => queued_windows += 1,
            _ => {}
        }

        let receipt: Option<Value> = receipt_raw.and_then(|s| serde_json::from_str(&s).ok());
        let prev_receipt: Option<Value> = prev_raw.and_then(|s| serde_json::from_str(&s).ok());
        let account_status = receipt
            .as_ref()
            .and_then(|r| r["accountStatus"].as_str())
            .unwrap_or(match job.state.as_str() {
                "blocked" => "blocked",
                "login_required" => "logged_out",
                "completed" => "active",
                _ => "unknown",
            });
        let failure_kind = receipt
            .as_ref()
            .and_then(|r| r["failureKind"].as_str())
            .unwrap_or(match job.state.as_str() {
                "blocked" => "blocked",
                "login_required" => "login_required",
                "failed" => "unknown",
                _ => "none",
            });
        match failure_kind {
            "challenge" => challenge_windows += 1,
            "proxy_error" => proxy_error_windows += 1,
            "schema_drift" => schema_drift_windows += 1,
            _ => {}
        }
        let newly_blocked = is_newly_blocked(&job, receipt.as_ref(), prev_receipt.as_ref());

        let wallet_status = receipt
            .as_ref()
            .and_then(|r| r["wallet"]["status"].as_str())
            .unwrap_or("skipped");
        let available = receipt
            .as_ref()
            .and_then(|r| r.get("wallet"))
            .and_then(|w| w.get("available"))
            .filter(|v| !v.is_null())
            .cloned()
            .unwrap_or(Value::Null);
        let pending = receipt
            .as_ref()
            .and_then(|r| r.get("wallet"))
            .and_then(|w| w.get("pending"))
            .filter(|v| !v.is_null())
            .cloned()
            .unwrap_or(Value::Null);
        let bank_count = receipt
            .as_ref()
            .and_then(|r| r["bankAccounts"]["count"].as_u64());
        let unread_messages = receipt
            .as_ref()
            .and_then(|r| r["messages"]["unreadMessages"].as_u64());
        if let Some(unread) = unread_messages {
            unread_messages_total = unread_messages_total.saturating_add(unread);
        }
        let pending_ship = receipt
            .as_ref()
            .and_then(|r| r["orders"]["pendingShipment"].as_u64());
        if let Some(ship) = pending_ship {
            pending_shipment_total = pending_shipment_total.saturating_add(ship);
        }
        let synced = receipt.as_ref().is_some_and(|r| {
            ["syncedToAccountPool", "syncedToVintedAccounts"]
                .iter()
                .any(|key| {
                    r.get(*key).is_some_and(|s| {
                        s["identity"] == true || s["wallet"] == true || s["bankAccounts"] == true
                    })
                })
        });
        if synced {
            synced_count += 1;
        }

        if let Some((scaled, currency)) = money_parts(&available) {
            let acc = currencies.entry(currency.to_owned()).or_default();
            acc.available_scaled = acc.available_scaled.saturating_add(scaled);
            acc.available_accounts += 1;
        }
        if let Some((scaled, currency)) = money_parts(&pending) {
            let acc = currencies.entry(currency.to_owned()).or_default();
            acc.pending_scaled = acc.pending_scaled.saturating_add(scaled);
            acc.pending_accounts += 1;
        }

        // Compute exact fixed-point delta against frozen previous-batch receipt
        let mut available_delta = Value::Null;
        if let Some(prev) = prev_receipt.as_ref() {
            if let (Some((cur_avail, cur_ccy)), Some((prev_avail, prev_ccy))) = (
                money_parts(&available),
                money_parts(&prev["wallet"]["available"]),
            ) && cur_ccy == prev_ccy
            {
                let diff = cur_avail.saturating_sub(prev_avail);
                if diff != 0 {
                    available_delta = json!({
                        "amount": format_scaled_amount(diff),
                        "currency": cur_ccy,
                    });
                }
                let d = deltas.entry(cur_ccy.to_owned()).or_default();
                d.available_delta = d.available_delta.saturating_add(diff);
                d.has_delta = true;
            }
            if let (Some((cur_pend, cur_ccy)), Some((prev_pend, prev_ccy))) = (
                money_parts(&pending),
                money_parts(&prev["wallet"]["pending"]),
            ) && cur_ccy == prev_ccy
            {
                let diff = cur_pend.saturating_sub(prev_pend);
                let d = deltas.entry(cur_ccy.to_owned()).or_default();
                d.pending_delta = d.pending_delta.saturating_add(diff);
                d.has_delta = true;
            }
        }

        let account_id = job.snapshot.account_id()?.to_owned();
        let account_name = job.snapshot.account["account"]
            .as_str()
            .unwrap_or("")
            .to_owned();
        let row = json!({
            "jobId": job.id,
            "windowId": job.snapshot.window_id,
            "windowName": job.snapshot.window_name,
            "accountId": account_id,
            "account": account_name,
            "accountStatus": account_status,
            "failureKind": failure_kind,
            "newlyBlocked": newly_blocked,
            "walletStatus": wallet_status,
            "available": available,
            "pending": pending,
            "availableDelta": available_delta,
            "bankAccountCount": bank_count,
            "unreadMessages": unread_messages,
            "pendingShipmentOrders": pending_ship,
            "synced": synced,
        });
        if job.state == "blocked" || account_status == "blocked" {
            blocked_accounts.push(row.clone());
        }
        if newly_blocked {
            newly_blocked_accounts.push(row.clone());
        }
        if let Some(unread) = unread_messages
            && unread > 0
        {
            unread_highlights.push((unread, row.clone()));
        }
        balances.push(row);
    }

    unread_highlights.sort_by(|a, b| b.0.cmp(&a.0));
    let unread_highlight_rows: Vec<Value> = unread_highlights
        .into_iter()
        .map(|(_, row)| row)
        .take(100)
        .collect();

    let currency_totals: Vec<Value> = currencies
        .into_iter()
        .map(|(currency, acc)| {
            json!({
                "currency": currency,
                "availableTotal": format_scaled_amount(acc.available_scaled),
                "pendingTotal": format_scaled_amount(acc.pending_scaled),
                "availableAccounts": acc.available_accounts,
                "pendingAccounts": acc.pending_accounts,
            })
        })
        .collect();
    let currency_deltas: Vec<Value> = deltas
        .into_iter()
        .filter(|(_, d)| d.has_delta && (d.available_delta != 0 || d.pending_delta != 0))
        .map(|(currency, d)| {
            json!({
                "currency": currency,
                "availableDelta": format_scaled_amount(d.available_delta),
                "pendingDelta": format_scaled_amount(d.pending_delta),
            })
        })
        .collect();

    Ok(json!({
        "totalWindows": total_windows,
        "completedWindows": completed_windows,
        "blockedWindows": blocked_windows,
        "loginRequiredWindows": login_required_windows,
        "attentionWindows": attention_windows,
        "runningWindows": running_windows,
        "queuedWindows": queued_windows,
        "challengeWindows": challenge_windows,
        "proxyErrorWindows": proxy_error_windows,
        "schemaDriftWindows": schema_drift_windows,
        "pendingShipmentTotal": pending_shipment_total,
        "circuitBreakerTripped": breaker_reason.is_some(),
        "circuitBreakerReason": breaker_reason,
        "blockedAccounts": blocked_accounts,
        "newlyBlockedAccounts": newly_blocked_accounts,
        "unreadHighlights": unread_highlight_rows,
        "balances": balances,
        "currencyTotals": currency_totals,
        "currencyDeltas": currency_deltas,
        "unreadMessagesTotal": unread_messages_total,
        "syncedCount": synced_count,
    }))
}

pub(super) fn format_notification_summary(
    preset: &str,
    kind: &str,
    batch: &Value,
    report: &Value,
) -> (String, String) {
    let label = match preset {
        "warmup" => "预热巡店任务",
        "inspect_accounts" => "账号巡检任务",
        _ => "销售任务",
    };
    let breaker = report["circuitBreakerTripped"] == true;
    let title = if breaker {
        format!("{label}触发风控熔断")
    } else if kind == "attention" {
        format!("{label}需要处理")
    } else {
        format!("{label}已结束")
    };

    let total = report["totalWindows"]
        .as_u64()
        .unwrap_or_else(|| batch["total"].as_u64().unwrap_or(0));
    let completed = report["completedWindows"]
        .as_u64()
        .unwrap_or_else(|| batch["completed"].as_u64().unwrap_or(0));
    let blocked = report["blockedWindows"].as_u64().unwrap_or(0);
    let logged_out = report["loginRequiredWindows"].as_u64().unwrap_or(0);
    let attention = report["attentionWindows"]
        .as_u64()
        .unwrap_or_else(|| batch["attention"].as_u64().unwrap_or(0));

    let mut lines = Vec::new();
    if breaker
        && let Some(reason) = report["circuitBreakerReason"].as_str()
        && !reason.is_empty()
    {
        lines.push(format!("风控熔断：{reason}"));
    }
    lines.push(format!(
        "共运行 {total} 个窗口：完成 {completed}，封禁 {blocked}，掉登 {logged_out}，待处理 {attention}。"
    ));

    if let Some(totals) = report["currencyTotals"].as_array()
        && !totals.is_empty()
    {
        let items: Vec<String> = totals
            .iter()
            .filter_map(|entry| {
                let cur = entry["currency"].as_str()?;
                let avail = entry["availableTotal"].as_str()?;
                let pend = entry["pendingTotal"].as_str()?;
                Some(format!("可用 {avail} {cur} / 待结算 {pend} {cur}"))
            })
            .collect();
        if !items.is_empty() {
            lines.push(format!("余额汇总：{}。", items.join("；")));
        }
    }

    if let Some(newly_list) = report["newlyBlockedAccounts"].as_array()
        && !newly_list.is_empty()
    {
        let items: Vec<String> = newly_list
            .iter()
            .take(8)
            .map(|entry| {
                let name = entry["account"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .or_else(|| entry["windowName"].as_str())
                    .unwrap_or("unknown");
                if let (Some(amt), Some(cur)) = (
                    entry["available"]["amount"].as_str(),
                    entry["available"]["currency"].as_str(),
                ) {
                    format!("{name}({amt} {cur})")
                } else {
                    name.to_owned()
                }
            })
            .collect();
        lines.push(format!("今日新增封禁：{}。", items.join("、")));
    } else if let Some(blocked_list) = report["blockedAccounts"].as_array()
        && !blocked_list.is_empty()
    {
        let items: Vec<String> = blocked_list
            .iter()
            .take(8)
            .map(|entry| {
                let name = entry["account"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .or_else(|| entry["windowName"].as_str())
                    .unwrap_or("unknown");
                if let (Some(amt), Some(cur)) = (
                    entry["available"]["amount"].as_str(),
                    entry["available"]["currency"].as_str(),
                ) {
                    format!("{name}({amt} {cur})")
                } else {
                    name.to_owned()
                }
            })
            .collect();
        let suffix = if blocked_list.len() > 8 { " 等" } else { "" };
        lines.push(format!("封禁账号：{}{suffix}。", items.join("、")));
    }

    let unread = report["unreadMessagesTotal"].as_u64().unwrap_or(0);
    let pending_ship = report["pendingShipmentTotal"].as_u64().unwrap_or(0);
    let synced = report["syncedCount"].as_u64().unwrap_or(0);
    if unread > 0 || pending_ship > 0 || synced > 0 {
        let mut status_parts = Vec::new();
        if unread > 0 {
            status_parts.push(format!("未读消息 {unread} 条"));
        }
        if pending_ship > 0 {
            status_parts.push(format!("待发货 {pending_ship} 单"));
        }
        if synced > 0 {
            status_parts.push(format!("已同步账号池 {synced} 窗"));
        }
        lines.push(format!("{}。", status_parts.join("，")));
    }

    lines.push("打开 Raccoon 查看完整执行汇报。".to_owned());
    let mut body = lines.join("\n");
    if body.chars().count() > 3800 {
        body = body.chars().take(3800).collect();
    }
    (title, body)
}
