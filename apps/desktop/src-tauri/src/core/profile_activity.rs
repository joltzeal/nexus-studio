use crate::core::browser::provider::{BrowserError, BrowserResult, WindowState};
use crate::core::database::open_database;
use crate::core::window_store::now_seconds;
use rusqlite::{OptionalExtension, TransactionBehavior, params};
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileActivity {
    pub launches: u64,
    pub total_runtime_ms: u64,
}

fn failure(_: impl std::fmt::Display) -> BrowserError {
    BrowserError::new("storage_failed", "无法读取或保存 Profile 活动")
}

pub fn observe(path: &Path, id: &str, state: WindowState) -> BrowserResult<ProfileActivity> {
    let mut map = observe_many(path, &[(id.to_owned(), state)])?;
    Ok(map.remove(id).unwrap_or_default())
}

pub fn observe_many(
    path: &Path,
    observations: &[(String, WindowState)],
) -> BrowserResult<HashMap<String, ProfileActivity>> {
    if observations.is_empty() {
        return Ok(HashMap::new());
    }
    let mut database = open_database(path).map_err(failure)?;
    let existing = {
        let mut stmt = database
            .prepare(
                "SELECT profile_id,launches,total_ms,running_since,last_running FROM profile_activity",
            )
            .map_err(failure)?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    (
                        row.get::<_, i64>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, Option<i64>>(3)?,
                        row.get::<_, Option<i64>>(4)?,
                    ),
                ))
            })
            .map_err(failure)?;
        rows.collect::<Result<HashMap<_, _>, _>>()
            .map_err(failure)?
    };

    let now = now_seconds();
    let mut result = HashMap::with_capacity(observations.len());
    let mut pending_writes: Vec<(&str, WindowState)> = Vec::new();

    for (profile_id, state) in observations {
        let (launches, total, since, last_running) = existing
            .get(profile_id.as_str())
            .copied()
            .unwrap_or((0, 0, None, None));
        match state {
            WindowState::Running if since.is_none() => {
                pending_writes.push((profile_id.as_str(), *state));
            }
            WindowState::Stopped | WindowState::Missing if since.is_some() => {
                pending_writes.push((profile_id.as_str(), *state));
            }
            WindowState::Running => {
                let active = since.map_or(0, |start| {
                    now.saturating_sub(start).max(0).saturating_mul(1000)
                });
                result.insert(
                    profile_id.clone(),
                    ProfileActivity {
                        launches: launches.max(0) as u64,
                        total_runtime_ms: total.saturating_add(active).max(0) as u64,
                    },
                );
            }
            _ => {
                let active = since.zip(last_running).map_or(0, |(start, end)| {
                    end.saturating_sub(start).max(0).saturating_mul(1000)
                });
                result.insert(
                    profile_id.clone(),
                    ProfileActivity {
                        launches: launches.max(0) as u64,
                        total_runtime_ms: total.saturating_add(active).max(0) as u64,
                    },
                );
            }
        }
    }

    if !pending_writes.is_empty() {
        let transaction = database
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(failure)?;
        let now = now_seconds();
        for (profile_id, state) in pending_writes {
            let exists: bool = transaction
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM profile_records WHERE id=?1)",
                    [profile_id],
                    |row| row.get(0),
                )
                .map_err(failure)?;
            if !exists {
                result.insert(profile_id.to_owned(), ProfileActivity::default());
                continue;
            }
            let row: Option<(i64, i64, Option<i64>, Option<i64>)> = transaction
                .query_row(
                    "SELECT launches,total_ms,running_since,last_running FROM profile_activity WHERE profile_id=?1",
                    [profile_id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .optional()
                .map_err(failure)?;
            let (mut launches, mut total, mut since, mut last_running) =
                row.unwrap_or((0, 0, None, None));
            match state {
                WindowState::Running => {
                    if since.is_none() {
                        since = Some(now);
                        launches = launches.saturating_add(1);
                    }
                    last_running = Some(now);
                }
                WindowState::Stopped | WindowState::Missing => {
                    if let Some(start) = since.take() {
                        total = total
                            .saturating_add(now.saturating_sub(start).max(0).saturating_mul(1000));
                    }
                    last_running = None;
                }
                _ => {}
            }
            transaction
                .execute(
                    "INSERT INTO profile_activity(profile_id,launches,total_ms,running_since,last_running) VALUES(?1,?2,?3,?4,?5)
                     ON CONFLICT(profile_id) DO UPDATE SET launches=excluded.launches,total_ms=excluded.total_ms,running_since=excluded.running_since,last_running=excluded.last_running",
                    params![profile_id, launches, total, since, last_running],
                )
                .map_err(failure)?;
            let active = match state {
                WindowState::Running => since.map_or(0, |start| {
                    now.saturating_sub(start).max(0).saturating_mul(1000)
                }),
                _ => 0,
            };
            result.insert(
                profile_id.to_owned(),
                ProfileActivity {
                    launches: launches.max(0) as u64,
                    total_runtime_ms: total.saturating_add(active).max(0) as u64,
                },
            );
        }
        transaction.commit().map_err(failure)?;
    }

    Ok(result)
}
