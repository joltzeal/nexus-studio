use super::provider::{BrowserError, BrowserResult, WindowState};
use crate::core::{database::open_database, window_store::now_seconds};
use rusqlite::{OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionObservation {
    pub state: WindowState,
    pub observed_at: i64,
    pub nexus_started: bool,
}
pub struct SessionStore {
    path: PathBuf,
}
fn error(_: impl std::fmt::Display) -> BrowserError {
    BrowserError::new("storage_failed", "无法保存窗口观察状态")
}
impl SessionStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }
    pub fn get(&self, id: &str) -> BrowserResult<Option<SessionObservation>> {
        let text: Option<String> = open_database(&self.path)
            .map_err(error)?
            .query_row(
                "SELECT record_json FROM browser_session_observations WHERE window_id=?1",
                [id],
                |r| r.get(0),
            )
            .optional()
            .map_err(error)?;
        text.map(|text| serde_json::from_str(&text).map_err(error))
            .transpose()
    }
    pub fn list_map(&self) -> BrowserResult<HashMap<String, SessionObservation>> {
        let db = open_database(&self.path).map_err(error)?;
        let mut stmt = db
            .prepare("SELECT window_id, record_json FROM browser_session_observations")
            .map_err(error)?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(error)?;
        let mut out = HashMap::new();
        for row in rows {
            let (window_id, text) = row.map_err(error)?;
            let observation: SessionObservation = serde_json::from_str(&text).map_err(error)?;
            out.insert(window_id, observation);
        }
        Ok(out)
    }
    pub fn set(&self, id: &str, state: WindowState, nexus_started: bool) -> BrowserResult<()> {
        let observation = SessionObservation {
            state,
            observed_at: now_seconds(),
            nexus_started,
        };
        open_database(&self.path)
            .map_err(error)?
            .execute(
                "INSERT INTO browser_session_observations(window_id,record_json) VALUES(?1,?2)
             ON CONFLICT(window_id) DO UPDATE SET record_json=excluded.record_json",
                params![id, serde_json::to_string(&observation).map_err(error)?],
            )
            .map_err(error)?;
        Ok(())
    }
    pub fn set_many(&self, updates: &[(String, WindowState, bool)]) -> BrowserResult<()> {
        if updates.is_empty() {
            return Ok(());
        }
        let mut db = open_database(&self.path).map_err(error)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(error)?;
        let observed_at = now_seconds();
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO browser_session_observations(window_id,record_json) VALUES(?1,?2)
                     ON CONFLICT(window_id) DO UPDATE SET record_json=excluded.record_json",
                )
                .map_err(error)?;
            for (id, state, nexus_started) in updates {
                let observation = SessionObservation {
                    state: *state,
                    observed_at,
                    nexus_started: *nexus_started,
                };
                stmt.execute(params![
                    id,
                    serde_json::to_string(&observation).map_err(error)?
                ])
                .map_err(error)?;
            }
        }
        tx.commit().map_err(error)
    }
    pub fn delete(&self, id: &str) -> BrowserResult<()> {
        open_database(&self.path)
            .map_err(error)?
            .execute(
                "DELETE FROM browser_session_observations WHERE window_id=?1",
                [id],
            )
            .map_err(error)?;
        Ok(())
    }
}
