//! Per-space SQLite synchronization ledger, core entity serializer/applier,
//! offline plugin staging buffer (`sync_plugin_staging`), and safe team-to-personal archiver.

use super::super::database::open_database;
use base64::{Engine, engine::general_purpose::STANDARD};
use raccoon_sync_model::{EncryptionMode, PluginRequirement, RecordSummary, core_collections};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeaseView {
    pub member_id: String,
    pub device_id: String,
    pub device_name: String,
    pub acquired_at: u64,
    pub expires_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileSyncBadge {
    pub on: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open_on: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seen_at: Option<u64>,
    #[serde(default)]
    pub conflict: bool,
    #[serde(default)]
    pub trashed: bool,
    /// A copy exists on the personal sync server (whether or not it still syncs).
    #[serde(default)]
    pub remote: bool,
}

/// One line of the sync activity log shown in Settings → Sync.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncActivityEntry {
    pub at: u64,
    /// `push` | `pull` | `delete` | `publish` | `unpublish` | `remove_remote`
    pub direction: String,
    pub namespace: String,
    pub collection: String,
    pub record_id: String,
    pub name: String,
    /// `manual` | `auto_all` | `adopted` | `dependency` | `remote` | `team` | `plugin`
    pub reason: String,
    /// Team name for publish / unpublish; empty otherwise.
    #[serde(default)]
    pub target: String,
}

/// How many activity lines a space keeps.
const ACTIVITY_KEEP: i64 = 500;

#[derive(Debug, Clone)]
pub struct LocalSyncEnvelope {
    pub namespace: String,
    pub collection: String,
    pub id: String,
    pub name: String,
    pub data: Vec<u8>,
    pub summary: RecordSummary,
}

#[derive(Debug, Clone)]
pub struct RemoteRecordToApply {
    pub namespace: String,
    pub collection: String,
    pub id: String,
    pub name: String,
    pub revision: u64,
    pub summary: RecordSummary,
    pub data: Vec<u8>,
    pub open_on: Option<LeaseView>,
}

#[derive(Debug, Clone)]
pub struct StagedPluginRecord {
    pub plugin_id: String,
    pub collection: String,
    pub id: String,
    pub name: String,
    pub schema_version: u32,
    pub revision: u64,
    pub deleted: bool,
    pub summary: RecordSummary,
    pub data: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveSummary {
    pub profiles_copied: usize,
    pub folders_copied: usize,
    pub proxies_copied: usize,
    pub plugin_records_staged: usize,
}

#[derive(Clone)]
pub struct SpaceSyncStore {
    db_path: PathBuf,
}

#[derive(Serialize, Deserialize)]
struct SyncedFolderPayload {
    id: String,
    provider_id: String,
    connection_id: String,
    name: String,
    #[serde(default)]
    note: String,
    #[serde(default)]
    color: Option<String>,
    #[serde(default = "default_folder_icon")]
    icon: String,
    #[serde(default)]
    provider_group_id: Option<String>,
}

fn default_folder_icon() -> String {
    "folder".into()
}

#[derive(Serialize, Deserialize)]
struct SyncedTagPayload {
    connection_id: String,
    id: String,
    name: String,
    color: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    position: Option<i64>,
}

#[derive(Serialize, Deserialize)]
struct SyncedProfilePayload {
    record_json: String,
    group_id: Option<String>,
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

impl SpaceSyncStore {
    pub fn open(db_path: PathBuf) -> Result<Self, String> {
        let db = open_database(&db_path)?;
        ensure_sync_tables(&db)?;
        super::super::database::record_initialized_database(&db_path, &db);
        Ok(Self { db_path })
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    fn conn(&self) -> Result<Connection, String> {
        let db = open_database(&self.db_path)?;
        ensure_sync_tables(&db)?;
        super::super::database::record_initialized_database(&self.db_path, &db);
        Ok(db)
    }

    pub fn last_seq(&self) -> Result<u64, String> {
        let db = self.conn()?;
        let raw: Option<String> = db
            .query_row(
                "SELECT value FROM sync_meta WHERE key = 'last_seq'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|_| "无法读取同步游标")?;
        Ok(raw.and_then(|s| s.parse::<u64>().ok()).unwrap_or(0))
    }

    pub fn set_last_seq(&self, seq: u64) -> Result<(), String> {
        let db = self.conn()?;
        db.execute(
            "INSERT INTO sync_meta(key, value) VALUES('last_seq', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![seq.to_string()],
        )
        .map_err(|_| "无法更新同步游标")?;
        Ok(())
    }

    pub fn set_last_sync_at(&self, ts: u64) -> Result<(), String> {
        let db = self.conn()?;
        db.execute(
            "INSERT INTO sync_meta(key, value) VALUES('last_sync_at', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![ts.to_string()],
        )
        .map_err(|_| "无法更新同步时间戳")?;
        Ok(())
    }

    pub fn last_sync_at(&self) -> Result<Option<u64>, String> {
        let db = self.conn()?;
        let raw: Option<String> = db
            .query_row(
                "SELECT value FROM sync_meta WHERE key = 'last_sync_at'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|_| "无法读取同步时间戳")?;
        Ok(raw.and_then(|s| s.parse::<u64>().ok()))
    }

    pub fn ledger_map(
        &self,
        namespace: &str,
        collection: &str,
    ) -> Result<HashMap<String, (u64, String)>, String> {
        let db = self.conn()?;
        let mut q = db
            .prepare(
                "SELECT id, remote_revision, content_hash
                 FROM sync_ledger
                 WHERE namespace = ?1 AND collection = ?2",
            )
            .map_err(|_| "无法查询同步账本")?;
        let rows = q
            .query_map(params![namespace, collection], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    (r.get::<_, i64>(1)? as u64, r.get::<_, String>(2)?),
                ))
            })
            .map_err(|_| "无法读取同步账本")?
            .collect::<rusqlite::Result<HashMap<_, _>>>()
            .map_err(|_| "无法解析同步账本")?;
        Ok(rows)
    }

    pub fn record_ledger_upsert(
        &self,
        namespace: &str,
        collection: &str,
        id: &str,
        revision: u64,
        content_hash: &str,
        open_on: Option<&LeaseView>,
    ) -> Result<(), String> {
        let db = self.conn()?;
        let lease_json = open_on
            .map(serde_json::to_string)
            .transpose()
            .map_err(|_| "无法编码租约状态")?;
        db.execute(
            "INSERT INTO sync_ledger(
                namespace, collection, id, remote_revision, content_hash, open_on_json, conflict, trashed, updated_at
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 0, ?7)
             ON CONFLICT(namespace, collection, id) DO UPDATE SET
                remote_revision = excluded.remote_revision,
                content_hash = excluded.content_hash,
                open_on_json = excluded.open_on_json,
                trashed = 0,
                updated_at = excluded.updated_at",
            params![
                namespace,
                collection,
                id,
                revision as i64,
                content_hash,
                lease_json,
                now_secs() as i64
            ],
        )
        .map_err(|_| "无法更新同步账本记录")?;
        Ok(())
    }

    pub fn update_profile_lease(
        &self,
        profile_id: &str,
        open_on: Option<&LeaseView>,
    ) -> Result<(), String> {
        let db = self.conn()?;
        let lease_json = open_on
            .map(serde_json::to_string)
            .transpose()
            .map_err(|_| "无法编码窗口租约状态")?;
        db.execute(
            "INSERT INTO sync_ledger(
                namespace, collection, id, remote_revision, content_hash, open_on_json, conflict, trashed, updated_at
             )
             VALUES ('core', 'profiles', ?1, 0, '', ?2, 0, 0, ?3)
             ON CONFLICT(namespace, collection, id) DO UPDATE SET
                open_on_json = excluded.open_on_json,
                updated_at = excluded.updated_at",
            params![profile_id, lease_json, now_secs() as i64],
        )
        .map_err(|_| "无法更新窗口租约记录")?;
        Ok(())
    }

    pub fn profile_sync_badges(
        &self,
        own_device_id: &str,
        all_profiles_on: bool,
    ) -> Result<BTreeMap<String, ProfileSyncBadge>, String> {
        let db = self.conn()?;
        let selected_off: HashSet<String> = {
            let mut q = db
                .prepare("SELECT profile_id FROM sync_profile_opt_out")
                .map_err(|_| "无法读取不同步窗口列表")?;
            q.query_map([], |r| r.get::<_, String>(0))
                .map_err(|_| "无法读取不同步窗口列表")?
                .collect::<rusqlite::Result<_>>()
                .map_err(|_| "无法解析不同步窗口列表")?
        };
        let selected_on: HashSet<String> = {
            let mut q = db
                .prepare("SELECT profile_id FROM sync_profile_opt_in")
                .map_err(|_| "无法读取已选同步窗口列表")?;
            q.query_map([], |r| r.get::<_, String>(0))
                .map_err(|_| "无法读取已选同步窗口列表")?
                .collect::<rusqlite::Result<_>>()
                .map_err(|_| "无法解析已选同步窗口列表")?
        };
        let mut ledger: HashMap<String, (Option<String>, bool, bool)> = HashMap::new();
        {
            let mut q = db
                .prepare(
                    "SELECT id, open_on_json, conflict, trashed
                     FROM sync_ledger
                     WHERE namespace = 'core' AND collection = 'profiles'",
                )
                .map_err(|_| "无法读取窗口同步状态")?;
            let rows = q
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        (
                            r.get::<_, Option<String>>(1)?,
                            r.get::<_, i64>(2)? != 0,
                            r.get::<_, i64>(3)? != 0,
                        ),
                    ))
                })
                .map_err(|_| "无法读取窗口同步状态")?;
            for row in rows {
                let (id, val) = row.map_err(|_| "无法解析窗口同步状态")?;
                ledger.insert(id, val);
            }
        }
        let mut q = db
            .prepare("SELECT id FROM profile_records")
            .map_err(|_| "无法读取本地窗口列表")?;
        let ids: Vec<String> = q
            .query_map([], |r| r.get(0))
            .map_err(|_| "无法读取本地窗口列表")?
            .collect::<rusqlite::Result<_>>()
            .map_err(|_| "无法读取本地窗口列表")?;

        let now = now_secs();
        let mut out = BTreeMap::new();
        for id in ids {
            let on = if all_profiles_on {
                !selected_off.contains(&id)
            } else {
                !selected_off.contains(&id) && selected_on.contains(&id)
            };
            let mut open_on = None;
            let mut seen_at = None;
            let mut conflict = false;
            let mut trashed = false;
            let remote = ledger.get(&id).is_some_and(|(_, _, tr)| !*tr);
            if let Some((lease_raw, c, tr)) = ledger.get(&id) {
                conflict = *c;
                trashed = *tr;
                if let Some(raw) = lease_raw
                    && let Ok(lease) = serde_json::from_str::<LeaseView>(raw)
                    && lease.expires_at > now
                    && lease.device_id != own_device_id
                {
                    let holder = if lease.device_name.trim().is_empty() {
                        lease.member_id
                    } else {
                        lease.device_name
                    };
                    open_on = Some(holder);
                    seen_at = Some(lease.acquired_at);
                }
            }
            out.insert(
                id,
                ProfileSyncBadge {
                    on,
                    open_on,
                    seen_at,
                    conflict,
                    trashed,
                    remote,
                },
            );
        }
        Ok(out)
    }

    pub fn set_profiles_sync_enabled(&self, ids: &[String], enabled: bool) -> Result<(), String> {
        let mut db = self.conn()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "无法更新窗口同步开关")?;
        for id in ids {
            if enabled {
                tx.execute(
                    "DELETE FROM sync_profile_opt_out WHERE profile_id = ?1",
                    params![id],
                )
                .map_err(|_| "无法开启窗口同步")?;
                tx.execute(
                    "INSERT OR IGNORE INTO sync_profile_opt_in(profile_id) VALUES(?1)",
                    params![id],
                )
                .map_err(|_| "无法开启窗口同步")?;
            } else {
                tx.execute(
                    "DELETE FROM sync_profile_opt_in WHERE profile_id = ?1",
                    params![id],
                )
                .map_err(|_| "无法关闭窗口同步")?;
                tx.execute(
                    "INSERT OR IGNORE INTO sync_profile_opt_out(profile_id) VALUES(?1)",
                    params![id],
                )
                .map_err(|_| "无法关闭窗口同步")?;
            }
        }
        tx.commit().map_err(|_| "无法提交窗口同步设置")?;
        Ok(())
    }

    /// Profiles another of the person's devices synced into Personal space keep syncing
    /// here too, unless this device explicitly stopped syncing them.
    pub fn adopt_remote_profiles(&self, ids: &[String]) -> Result<(), String> {
        if ids.is_empty() {
            return Ok(());
        }
        let mut db = self.conn()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "无法更新窗口同步开关")?;
        for id in ids {
            tx.execute(
                "INSERT OR IGNORE INTO sync_profile_opt_in(profile_id)
                 SELECT ?1 WHERE NOT EXISTS(
                    SELECT 1 FROM sync_profile_opt_out WHERE profile_id = ?1
                 )",
                params![id],
            )
            .map_err(|_| "无法更新窗口同步开关")?;
        }
        tx.commit().map_err(|_| "无法提交窗口同步设置")?;
        Ok(())
    }

    /// Content hash each profile had when this device last published it to `team_id`.
    pub fn publish_ledger(&self, team_id: &str) -> Result<HashMap<String, String>, String> {
        let db = self.conn()?;
        let mut q = db
            .prepare("SELECT profile_id, content_hash FROM team_publish_ledger WHERE team_id = ?1")
            .map_err(|_| "无法读取团队发布记录")?;
        q.query_map(params![team_id], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|_| "无法读取团队发布记录")?
            .collect::<rusqlite::Result<_>>()
            .map_err(|_| "无法解析团队发布记录".into())
    }

    pub fn record_published(&self, team_id: &str, rows: &[(String, String)]) -> Result<(), String> {
        let mut db = self.conn()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "无法写入团队发布记录")?;
        let now = now_secs() as i64;
        for (id, hash) in rows {
            tx.execute(
                "INSERT INTO team_publish_ledger(team_id, profile_id, content_hash, published_at)
                 VALUES(?1, ?2, ?3, ?4)
                 ON CONFLICT(team_id, profile_id) DO UPDATE SET
                    content_hash = excluded.content_hash,
                    published_at = excluded.published_at",
                params![team_id, id, hash, now],
            )
            .map_err(|_| "无法写入团队发布记录")?;
        }
        tx.commit().map_err(|_| "无法提交团队发布记录".into())
    }

    pub fn forget_published(&self, team_id: &str, ids: &[String]) -> Result<(), String> {
        let db = self.conn()?;
        for id in ids {
            db.execute(
                "DELETE FROM team_publish_ledger WHERE team_id = ?1 AND profile_id = ?2",
                params![team_id, id],
            )
            .map_err(|_| "无法更新团队发布记录")?;
        }
        Ok(())
    }

    /// Marks profiles whose server copy this device is deleting on purpose: the delete
    /// echoed back by the changefeed must not remove the local profile.
    pub fn mark_remote_removed(&self, id: &str, marked: bool) -> Result<(), String> {
        let db = self.conn()?;
        let sql = if marked {
            "INSERT OR IGNORE INTO sync_remote_removed(profile_id) VALUES(?1)"
        } else {
            "DELETE FROM sync_remote_removed WHERE profile_id = ?1"
        };
        db.execute(sql, params![id])
            .map_err(|_| "无法更新云端副本删除标记")?;
        Ok(())
    }

    /// After the server copy is gone: this device no longer syncs it nor tracks a copy.
    pub fn finish_remote_removal(&self, id: &str) -> Result<(), String> {
        let mut db = self.conn()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "无法更新同步状态")?;
        for sql in [
            "DELETE FROM sync_profile_opt_in WHERE profile_id = ?1",
            "DELETE FROM sync_ledger WHERE namespace = 'core' AND collection = 'profiles' AND id = ?1",
        ] {
            tx.execute(sql, params![id])
                .map_err(|_| "无法更新同步状态")?;
        }
        tx.commit().map_err(|_| "无法提交同步状态".into())
    }

    pub fn log_activity(&self, entries: &[SyncActivityEntry]) -> Result<(), String> {
        if entries.is_empty() {
            return Ok(());
        }
        let mut db = self.conn()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "无法写入同步记录")?;
        for e in entries {
            tx.execute(
                "INSERT INTO sync_activity(at, direction, namespace, collection, record_id, name, reason, target)
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    e.at as i64,
                    e.direction,
                    e.namespace,
                    e.collection,
                    e.record_id,
                    e.name,
                    e.reason,
                    e.target
                ],
            )
            .map_err(|_| "无法写入同步记录")?;
        }
        tx.execute(
            "DELETE FROM sync_activity WHERE seq <= (SELECT MAX(seq) FROM sync_activity) - ?1",
            params![ACTIVITY_KEEP],
        )
        .map_err(|_| "无法整理同步记录")?;
        tx.commit().map_err(|_| "无法提交同步记录".into())
    }

    pub fn recent_activity(&self, limit: u32) -> Result<Vec<SyncActivityEntry>, String> {
        let db = self.conn()?;
        let mut q = db
            .prepare(
                "SELECT at, direction, namespace, collection, record_id, name, reason, target
                 FROM sync_activity ORDER BY seq DESC LIMIT ?1",
            )
            .map_err(|_| "无法读取同步记录")?;
        q.query_map(params![limit.clamp(1, ACTIVITY_KEEP as u32) as i64], |r| {
            Ok(SyncActivityEntry {
                at: r.get::<_, i64>(0)?.max(0) as u64,
                direction: r.get(1)?,
                namespace: r.get(2)?,
                collection: r.get(3)?,
                record_id: r.get(4)?,
                name: r.get(5)?,
                reason: r.get(6)?,
                target: r.get(7)?,
            })
        })
        .map_err(|_| "无法读取同步记录")?
        .collect::<rusqlite::Result<_>>()
        .map_err(|_| "无法解析同步记录".into())
    }

    /// Display names of local profiles, for activity lines.
    pub fn profile_names(&self, ids: &[String]) -> Result<HashMap<String, String>, String> {
        let db = self.conn()?;
        let mut out = HashMap::new();
        for id in ids {
            let name: Option<String> = db
                .query_row(
                    "SELECT json_extract(record_json, '$.name') FROM profile_records WHERE id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|_| "无法读取配置名称")?
                .flatten();
            if let Some(name) = name {
                out.insert(id.clone(), name);
            }
        }
        Ok(out)
    }

    pub fn save_plugin_requirements(&self, reqs: &[PluginRequirement]) -> Result<(), String> {
        let mut db = self.conn()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "无法更新插件版本要求缓存")?;
        tx.execute("DELETE FROM sync_plugin_requirements", [])
            .map_err(|_| "无法清理旧插件版本要求")?;
        for r in reqs {
            tx.execute(
                "INSERT INTO sync_plugin_requirements(
                    plugin_id, min_plugin_version, min_schema_version, updated_at, updated_by
                 ) VALUES(?1, ?2, ?3, ?4, ?5)",
                params![
                    &r.plugin_id,
                    &r.min_plugin_version,
                    r.min_schema_version as i64,
                    r.updated_at as i64,
                    &r.updated_by
                ],
            )
            .map_err(|_| "无法写入插件版本要求")?;
        }
        tx.commit().map_err(|_| "无法提交插件版本要求")?;
        Ok(())
    }

    pub fn list_plugin_requirements(&self) -> Result<Vec<PluginRequirement>, String> {
        let db = self.conn()?;
        let mut q = db
            .prepare(
                "SELECT plugin_id, min_plugin_version, min_schema_version, updated_at, updated_by
                 FROM sync_plugin_requirements
                 ORDER BY plugin_id ASC",
            )
            .map_err(|_| "无法读取插件版本要求")?;
        let rows = q
            .query_map([], |r| {
                Ok(PluginRequirement {
                    plugin_id: r.get(0)?,
                    min_plugin_version: r.get(1)?,
                    min_schema_version: r.get::<_, i64>(2)? as u32,
                    updated_at: r.get::<_, i64>(3)? as u64,
                    updated_by: r.get(4)?,
                })
            })
            .map_err(|_| "无法读取插件版本要求")?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|_| "无法解析插件版本要求")?;
        Ok(rows)
    }

    /// Persist incoming `plugin:<id>` upserts or deletes into SQLite `sync_plugin_staging`
    /// even when the plugin is not yet installed or licensed on this machine.
    #[allow(clippy::too_many_arguments)]
    pub fn stage_plugin_record(
        &self,
        plugin_id: &str,
        collection: &str,
        id: &str,
        name: &str,
        schema_version: u32,
        revision: u64,
        deleted: bool,
        summary: &RecordSummary,
        data: &[u8],
    ) -> Result<(), String> {
        let mut db = self.conn()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "无法写入插件同步缓冲表")?;
        let summary_json =
            serde_json::to_string(summary).map_err(|_| "无法编码插件同步摘要".to_string())?;
        let data_b64 = STANDARD.encode(data);
        let ts = now_secs() as i64;
        tx.execute(
            "INSERT INTO sync_plugin_staging(
                plugin_id, collection, id, name, schema_version, revision, deleted,
                summary_json, data_b64, applied_revision, updated_at
             )
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, ?10)
             ON CONFLICT(plugin_id, collection, id) DO UPDATE SET
                name = excluded.name,
                schema_version = excluded.schema_version,
                revision = excluded.revision,
                deleted = excluded.deleted,
                summary_json = excluded.summary_json,
                data_b64 = excluded.data_b64,
                updated_at = excluded.updated_at",
            params![
                plugin_id,
                collection,
                id,
                name,
                schema_version as i64,
                revision as i64,
                deleted as i64,
                summary_json,
                data_b64,
                ts
            ],
        )
        .map_err(|_| "无法更新插件同步缓冲表")?;
        let ns = format!("plugin:{plugin_id}");
        if deleted {
            tx.execute(
                "DELETE FROM sync_ledger WHERE namespace = ?1 AND collection = ?2 AND id = ?3",
                params![ns, collection, id],
            )
            .map_err(|_| "无法清理插件同步账本")?;
        } else {
            tx.execute(
                "INSERT INTO sync_ledger(
                    namespace, collection, id, remote_revision, content_hash, open_on_json, conflict, trashed, updated_at
                 )
                 VALUES(?1, ?2, ?3, ?4, ?5, NULL, 0, 0, ?6)
                 ON CONFLICT(namespace, collection, id) DO UPDATE SET
                    remote_revision = excluded.remote_revision,
                    content_hash = excluded.content_hash,
                    trashed = 0,
                    updated_at = excluded.updated_at",
                params![ns, collection, id, revision as i64, &summary.content_hash, ts],
            )
            .map_err(|_| "无法记录插件同步账本")?;
        }
        tx.commit().map_err(|_| "无法提交插件同步缓冲表")?;
        Ok(())
    }

    pub fn pending_plugin_staging(
        &self,
        plugin_id: &str,
    ) -> Result<Vec<StagedPluginRecord>, String> {
        let db = self.conn()?;
        let mut q = db
            .prepare(
                "SELECT collection, id, name, schema_version, revision, deleted, summary_json, data_b64
                 FROM sync_plugin_staging
                 WHERE plugin_id = ?1 AND applied_revision < revision
                 ORDER BY updated_at ASC, collection ASC, id ASC",
            )
            .map_err(|_| "无法读取待重放插件同步记录")?;
        let raw = q
            .query_map(params![plugin_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)? as u32,
                    r.get::<_, i64>(4)? as u64,
                    r.get::<_, i64>(5)? != 0,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                ))
            })
            .map_err(|_| "无法读取待重放插件同步记录")?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|_| "无法解析待重放插件同步记录")?;

        let mut out = Vec::with_capacity(raw.len());
        for (collection, id, name, schema_version, revision, deleted, sum_json, data_b64) in raw {
            let summary: RecordSummary = serde_json::from_str(&sum_json).unwrap_or_default();
            let data = if deleted || data_b64.is_empty() {
                Value::Null
            } else {
                let bytes = STANDARD
                    .decode(data_b64)
                    .map_err(|_| "插件同步缓冲数据解码失败".to_string())?;
                serde_json::from_slice(&bytes).map_err(|_| "插件同步缓冲 JSON 损坏".to_string())?
            };
            out.push(StagedPluginRecord {
                plugin_id: plugin_id.to_owned(),
                collection,
                id,
                name,
                schema_version,
                revision,
                deleted,
                summary,
                data,
            });
        }
        Ok(out)
    }

    pub fn mark_plugin_staging_applied(
        &self,
        plugin_id: &str,
        collection: &str,
        id: &str,
        revision: u64,
        content_hash: Option<&str>,
    ) -> Result<(), String> {
        let mut db = self.conn()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "无法标记插件同步已重放")?;
        tx.execute(
            "UPDATE sync_plugin_staging
             SET applied_revision = MAX(applied_revision, ?4)
             WHERE plugin_id = ?1 AND collection = ?2 AND id = ?3",
            params![plugin_id, collection, id, revision as i64],
        )
        .map_err(|_| "无法更新插件重放进度")?;
        if let Some(hash) = content_hash.filter(|h| !h.is_empty()) {
            let ns = format!("plugin:{plugin_id}");
            tx.execute(
                "UPDATE sync_ledger SET content_hash = ?4
                 WHERE namespace = ?1 AND collection = ?2 AND id = ?3",
                params![ns, collection, id, hash],
            )
            .map_err(|_| "无法更新插件账本摘要")?;
        }
        tx.commit().map_err(|_| "无法提交插件重放进度")?;
        Ok(())
    }

    /// Collect local `core` records in dependency order (`workspaces` -> `proxies` -> `tags` -> `folders` -> `profiles`)
    /// so outgoing pushes satisfy all foreign-key constraints on receiving clients.
    pub fn collect_local_core_envelopes(
        &self,
        include_proxies: bool,
        include_folders_tags: bool,
        only_selected_profiles: bool,
        for_team_space: bool,
    ) -> Result<Vec<LocalSyncEnvelope>, String> {
        let db = self.conn()?;
        let mut out = Vec::new();

        // 1. Workspaces (`browser_connections`)
        {
            let mut q = db
                .prepare(
                    "SELECT id, provider, record_json FROM browser_connections ORDER BY id ASC",
                )
                .map_err(|_| "无法读取浏览器接入")?;
            let rows = q
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                })
                .map_err(|_| "无法读取浏览器接入")?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|_| "无法解析浏览器接入")?;
            for (id, provider_quoted, record_json) in rows {
                let provider_id = provider_quoted.trim_matches('"').to_owned();
                let name = serde_json::from_str::<Value>(&record_json)
                    .ok()
                    .and_then(|v| v.get("name").and_then(Value::as_str).map(str::to_owned))
                    .unwrap_or_else(|| id.clone());
                let bytes = record_json.into_bytes();
                out.push(LocalSyncEnvelope {
                    namespace: "core".into(),
                    collection: core_collections::WORKSPACES.into(),
                    id: id.clone(),
                    name,
                    summary: RecordSummary {
                        workspace_id: Some(id),
                        provider_id: Some(provider_id),
                        schema_version: 1,
                        content_hash: sha256_hex(&bytes),
                        ..RecordSummary::default()
                    },
                    data: bytes,
                });
            }
        }

        // 2. Global Proxy Library (`browser_proxy_library`)
        if include_proxies {
            let mut q = db
                .prepare("SELECT id, record_json FROM browser_proxy_library ORDER BY id ASC")
                .map_err(|_| "无法读取全局代理库")?;
            let rows = q
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|_| "无法读取全局代理库")?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|_| "无法解析全局代理库")?;
            for (id, record_json) in rows {
                let name = serde_json::from_str::<Value>(&record_json)
                    .ok()
                    .and_then(|v| v.get("name").and_then(Value::as_str).map(str::to_owned))
                    .unwrap_or_else(|| id.clone());
                let bytes = record_json.into_bytes();
                out.push(LocalSyncEnvelope {
                    namespace: "core".into(),
                    collection: core_collections::PROXIES.into(),
                    id,
                    name,
                    summary: RecordSummary {
                        schema_version: 1,
                        content_hash: sha256_hex(&bytes),
                        ..RecordSummary::default()
                    },
                    data: bytes,
                });
            }
        }

        // 3. Tags (`browser_tags`) & 4. Folders (`groups`)
        if include_folders_tags {
            {
                let mut q = db
                    .prepare(
                        "SELECT connection_id, id, name, color, position
                         FROM browser_tags
                         ORDER BY connection_id ASC, position ASC, id ASC",
                    )
                    .map_err(|_| "无法读取标签")?;
                let rows = q
                    .query_map([], |r| {
                        Ok(SyncedTagPayload {
                            connection_id: r.get(0)?,
                            id: r.get(1)?,
                            name: r.get(2)?,
                            color: r.get(3)?,
                            position: Some(r.get(4)?),
                        })
                    })
                    .map_err(|_| "无法读取标签")?
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .map_err(|_| "无法解析标签")?;
                for tag in rows {
                    let sync_id = format!("{}::{}", tag.connection_id, tag.id);
                    let bytes = serde_json::to_vec(&tag).map_err(|_| "无法编码标签")?;
                    out.push(LocalSyncEnvelope {
                        namespace: "core".into(),
                        collection: core_collections::TAGS.into(),
                        id: sync_id,
                        name: tag.name,
                        summary: RecordSummary {
                            workspace_id: Some(tag.connection_id),
                            color: tag.color,
                            schema_version: 1,
                            content_hash: sha256_hex(&bytes),
                            ..RecordSummary::default()
                        },
                        data: bytes,
                    });
                }
            }

            {
                let mut q = db
                    .prepare(
                        "SELECT id, provider_id, connection_id, name, note, color, icon, provider_group_id
                         FROM groups
                         ORDER BY connection_id ASC, id ASC",
                    )
                    .map_err(|_| "无法读取文件夹")?;
                let rows = q
                    .query_map([], |r| {
                        Ok(SyncedFolderPayload {
                            id: r.get(0)?,
                            provider_id: r.get(1)?,
                            connection_id: r.get(2)?,
                            name: r.get(3)?,
                            note: r.get(4)?,
                            color: r.get(5)?,
                            icon: r.get(6)?,
                            provider_group_id: r.get(7)?,
                        })
                    })
                    .map_err(|_| "无法读取文件夹")?
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .map_err(|_| "无法解析文件夹")?;
                for folder in rows {
                    let bytes = serde_json::to_vec(&folder).map_err(|_| "无法编码文件夹")?;
                    out.push(LocalSyncEnvelope {
                        namespace: "core".into(),
                        collection: core_collections::FOLDERS.into(),
                        id: folder.id,
                        name: folder.name,
                        summary: RecordSummary {
                            workspace_id: Some(folder.connection_id),
                            provider_id: Some(folder.provider_id),
                            color: folder.color.unwrap_or_default(),
                            notes: folder.note,
                            schema_version: 1,
                            content_hash: sha256_hex(&bytes),
                            ..RecordSummary::default()
                        },
                        data: bytes,
                    });
                }
            }
        }

        // 5. Profiles (`profile_records`, skipping trashed or temporary profiles; skipping personal-locked in Team)
        let opted_out: HashSet<String> = {
            let mut q = db
                .prepare("SELECT profile_id FROM sync_profile_opt_out")
                .map_err(|_| "无法读取窗口同步排除列表")?;
            q.query_map([], |r| r.get::<_, String>(0))
                .map_err(|_| "无法读取窗口同步排除列表")?
                .collect::<rusqlite::Result<_>>()
                .map_err(|_| "无法解析窗口同步排除列表")?
        };
        // Manual mode uploads ONLY profiles the person explicitly opted in. Having been
        // uploaded once (a ledger row, e.g. after briefly turning "all" on) never keeps
        // a profile syncing by itself.
        let opted_in: HashSet<String> = if only_selected_profiles {
            let mut q = db
                .prepare("SELECT profile_id FROM sync_profile_opt_in")
                .map_err(|_| "无法读取已选同步窗口列表")?;
            q.query_map([], |r| r.get::<_, String>(0))
                .map_err(|_| "无法读取已选同步窗口列表")?
                .collect::<rusqlite::Result<_>>()
                .map_err(|_| "无法解析已选同步窗口列表")?
        } else {
            HashSet::new()
        };

        let mut q = db
            .prepare(
                "SELECT p.id, p.record_json, p.group_id, p.connection_id, p.provider_id
                 FROM profile_records p
                 WHERE NOT EXISTS(SELECT 1 FROM browser_profile_trash t WHERE t.profile_id = p.id)
                 ORDER BY p.sort_order ASC, p.id ASC",
            )
            .map_err(|_| "无法读取窗口记录")?;
        let rows = q
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                ))
            })
            .map_err(|_| "无法读取窗口记录")?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|_| "无法解析窗口记录")?;

        let mut bound_proxy_ids: HashSet<String> = HashSet::new();
        let mut profile_envelopes: Vec<LocalSyncEnvelope> = Vec::new();

        for (id, record_json, group_id, connection_id, provider_id) in rows {
            if opted_out.contains(&id) {
                continue;
            }
            if only_selected_profiles && !opted_in.contains(&id) {
                continue;
            }
            let Ok(parsed) = serde_json::from_str::<Value>(&record_json) else {
                continue;
            };
            if let Some(px_id) = parsed
                .get("proxy_id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                bound_proxy_ids.insert(px_id.to_owned());
            }
            if parsed
                .get("temporary")
                .and_then(Value::as_bool)
                .unwrap_or(false)
            {
                continue;
            }
            let is_protected = parsed
                .get("protected")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if for_team_space && is_protected {
                // Single-profile password locks belong exclusively to Personal space.
                continue;
            }
            let name = parsed
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(&id)
                .to_owned();
            let color = parsed
                .get("color")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let note = parsed
                .pointer("/settings/note")
                .and_then(Value::as_str)
                .unwrap_or("")
                .chars()
                .take(RecordSummary::MAX_NOTES)
                .collect::<String>();
            let payload = SyncedProfilePayload {
                record_json,
                group_id: group_id.clone(),
            };
            let bytes = serde_json::to_vec(&payload).map_err(|_| "无法编码窗口同步载荷")?;
            let encryption = if is_protected {
                EncryptionMode::ClientSealed {
                    scheme: "profile-vault-v1".into(),
                    key_hint: String::new(),
                }
            } else {
                EncryptionMode::ServerVault
            };
            profile_envelopes.push(LocalSyncEnvelope {
                namespace: "core".into(),
                collection: core_collections::PROFILES.into(),
                id,
                name,
                summary: RecordSummary {
                    workspace_id: Some(connection_id),
                    folder_id: group_id,
                    provider_id: Some(provider_id),
                    color,
                    notes: note,
                    schema_version: 2,
                    content_hash: sha256_hex(&bytes),
                    encryption,
                    ..RecordSummary::default()
                },
                data: bytes,
            });
        }

        if !include_proxies && !bound_proxy_ids.is_empty() {
            let mut q = db
                .prepare("SELECT id, record_json FROM browser_proxy_library ORDER BY id ASC")
                .map_err(|_| "无法读取全局代理库")?;
            let rows = q
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|_| "无法读取全局代理库")?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|_| "无法解析全局代理库")?;
            for (id, record_json) in rows {
                if !bound_proxy_ids.contains(&id) {
                    continue;
                }
                let name = serde_json::from_str::<Value>(&record_json)
                    .ok()
                    .and_then(|v| v.get("name").and_then(Value::as_str).map(str::to_owned))
                    .unwrap_or_else(|| id.clone());
                let bytes = record_json.into_bytes();
                out.push(LocalSyncEnvelope {
                    namespace: "core".into(),
                    collection: core_collections::PROXIES.into(),
                    id,
                    name,
                    summary: RecordSummary {
                        schema_version: 1,
                        content_hash: sha256_hex(&bytes),
                        ..RecordSummary::default()
                    },
                    data: bytes,
                });
            }
        }

        out.extend(profile_envelopes);

        Ok(out)
    }

    /// Apply incoming remote `core` upserts in foreign-key safe order and update `sync_ledger`.
    pub fn apply_remote_core_records(
        &self,
        records: &[RemoteRecordToApply],
    ) -> Result<usize, String> {
        if records.is_empty() {
            return Ok(0);
        }
        let mut sorted: Vec<&RemoteRecordToApply> = records.iter().collect();
        let rank = |col: &str| match col {
            core_collections::WORKSPACES => 0u8,
            core_collections::PROXIES => 1,
            core_collections::TAGS => 2,
            core_collections::FOLDERS => 3,
            core_collections::PROFILES => 4,
            _ => 5,
        };
        sorted.sort_by_key(|r| rank(&r.collection));

        let mut db = self.conn()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "无法启动核心数据同步写入事务")?;
        let mut applied = 0usize;

        for rec in sorted {
            let mut ledger_hash: Option<String> = None;
            match rec.collection.as_str() {
                core_collections::WORKSPACES => {
                    if let Ok(mut val) = serde_json::from_slice::<Value>(&rec.data) {
                        let Some(provider_str) = val
                            .get("providerId")
                            .and_then(Value::as_str)
                            .map(str::to_owned)
                        else {
                            continue;
                        };
                        let provider_quoted = format!("\"{provider_str}\"");
                        let mut want_enabled =
                            val.get("enabled").and_then(Value::as_bool).unwrap_or(false);
                        if want_enabled {
                            let other_enabled: bool = tx
                                .query_row(
                                    "SELECT EXISTS(SELECT 1 FROM browser_connections WHERE provider = ?1 AND enabled = 1 AND id != ?2)",
                                    params![&provider_quoted, &rec.id],
                                    |r| r.get(0),
                                )
                                .unwrap_or(false);
                            if other_enabled {
                                want_enabled = false;
                                if let Some(obj) = val.as_object_mut() {
                                    obj.insert("enabled".into(), Value::Bool(false));
                                }
                            }
                        }
                        let stored_json = if want_enabled
                            == val.get("enabled").and_then(Value::as_bool).unwrap_or(false)
                            && let Ok(raw) = std::str::from_utf8(&rec.data)
                            && (!raw.is_empty() && want_enabled
                                || serde_json::from_str::<Value>(raw)
                                    .ok()
                                    .and_then(|v| v.get("enabled").and_then(Value::as_bool))
                                    == Some(want_enabled))
                        {
                            raw.to_owned()
                        } else {
                            let Ok(encoded) = serde_json::to_string(&val) else {
                                continue;
                            };
                            encoded
                        };
                        if tx
                            .execute(
                                "INSERT INTO browser_connections(id, provider, enabled, record_json)
                                 VALUES(?1, ?2, ?3, ?4)
                                 ON CONFLICT(id) DO UPDATE SET
                                    enabled = excluded.enabled,
                                    record_json = excluded.record_json",
                                params![&rec.id, &provider_quoted, want_enabled as i64, &stored_json],
                            )
                            .is_ok()
                        {
                            applied += 1;
                            ledger_hash = Some(sha256_hex(stored_json.as_bytes()));
                        }
                    }
                }
                core_collections::PROXIES => {
                    if let Ok(json_str) = std::str::from_utf8(&rec.data)
                        && tx
                            .execute(
                                "INSERT INTO browser_proxy_library(id, record_json) VALUES(?1, ?2)
                                 ON CONFLICT(id) DO UPDATE SET record_json = excluded.record_json",
                                params![&rec.id, json_str],
                            )
                            .is_ok()
                    {
                        applied += 1;
                        ledger_hash = Some(sha256_hex(json_str.as_bytes()));
                    }
                }
                core_collections::TAGS => {
                    if let Ok(tag) = serde_json::from_slice::<SyncedTagPayload>(&rec.data) {
                        let trimmed_name = tag.name.trim().to_owned();
                        if trimmed_name.is_empty() {
                            continue;
                        }
                        let name_key = trimmed_name.to_lowercase();
                        let has_conn: bool = tx
                            .query_row(
                                "SELECT EXISTS(SELECT 1 FROM browser_connections WHERE id = ?1)",
                                params![&tag.connection_id],
                                |r| r.get(0),
                            )
                            .unwrap_or(false);
                        if has_conn {
                            let conflicting_id: Option<String> = tx
                                .query_row(
                                    "SELECT id FROM browser_tags WHERE connection_id = ?1 AND name_key = ?2 AND id != ?3",
                                    params![&tag.connection_id, &name_key, &tag.id],
                                    |r| r.get(0),
                                )
                                .optional()
                                .unwrap_or(None);
                            if let Some(ref old_id) = conflicting_id {
                                let temp_key = format!("__sync_migrating__{old_id}");
                                let _ = tx.execute(
                                    "UPDATE browser_tags SET name_key = ?3 WHERE connection_id = ?1 AND id = ?2",
                                    params![&tag.connection_id, old_id, &temp_key],
                                );
                            }
                            let existing_pos: Option<i64> = tx
                                .query_row(
                                    "SELECT position FROM browser_tags WHERE connection_id = ?1 AND id = ?2",
                                    params![&tag.connection_id, &tag.id],
                                    |r| r.get(0),
                                )
                                .optional()
                                .unwrap_or(None);
                            let next_pos: i64 = tx
                                .query_row(
                                    "SELECT COALESCE(MAX(position) + 1, 0) FROM browser_tags WHERE connection_id = ?1",
                                    params![&tag.connection_id],
                                    |r| r.get(0),
                                )
                                .unwrap_or(0);
                            let pos = existing_pos.or(tag.position).unwrap_or(next_pos);
                            if tx
                                .execute(
                                    "INSERT INTO browser_tags(connection_id, id, name, name_key, color, position)
                                     VALUES(?1, ?2, ?3, ?4, ?5, ?6)
                                     ON CONFLICT(connection_id, id) DO UPDATE SET
                                        name = excluded.name,
                                        name_key = excluded.name_key,
                                        color = excluded.color,
                                        position = excluded.position",
                                    params![
                                        &tag.connection_id,
                                        &tag.id,
                                        &trimmed_name,
                                        &name_key,
                                        &tag.color,
                                        pos
                                    ],
                                )
                                .is_ok()
                            {
                                if let Some(old_id) = conflicting_id {
                                    let affected_profiles: Vec<(String, String)> = tx
                                        .prepare(
                                            "SELECT p.id, p.record_json
                                             FROM profile_records p
                                             JOIN browser_profile_tags bpt ON bpt.profile_id = p.id
                                             WHERE bpt.connection_id = ?1 AND bpt.tag_id = ?2",
                                        )
                                        .and_then(|mut q| {
                                            q.query_map(params![&tag.connection_id, &old_id], |r| {
                                                Ok((r.get(0)?, r.get(1)?))
                                            })?
                                            .collect::<rusqlite::Result<Vec<_>>>()
                                        })
                                        .unwrap_or_default();
                                    for (pid, raw_json) in affected_profiles {
                                        if let Ok(mut pval) = serde_json::from_str::<Value>(&raw_json)
                                            && let Some(obj) = pval.as_object_mut()
                                        {
                                            if let Some(arr) =
                                                obj.get("tag_ids").and_then(Value::as_array)
                                            {
                                                let mut next_ids: Vec<Value> = Vec::new();
                                                for item in arr {
                                                    let mapped = match item.as_str() {
                                                        Some(s) if s == old_id => {
                                                            Value::String(tag.id.clone())
                                                        }
                                                        _ => item.clone(),
                                                    };
                                                    if !next_ids.contains(&mapped) {
                                                        next_ids.push(mapped);
                                                    }
                                                }
                                                obj.insert("tag_ids".into(), Value::Array(next_ids));
                                            }
                                            if let Some(meta) = obj
                                                .get_mut("settings")
                                                .and_then(|s| s.get_mut("shardbrowser"))
                                                .and_then(|sb| sb.get_mut("_meta"))
                                                .and_then(Value::as_object_mut)
                                            {
                                                meta.remove("raccoon_tag_ids");
                                                meta.remove("raccoon_tags");
                                            }
                                            if let Ok(updated_raw) = serde_json::to_string(&pval) {
                                                let _ = tx.execute(
                                                    "UPDATE profile_records SET record_json = ?2 WHERE id = ?1",
                                                    params![&pid, &updated_raw],
                                                );
                                            }
                                        }
                                    }
                                    let _ = tx.execute(
                                        "DELETE FROM browser_tags WHERE connection_id = ?1 AND id = ?2",
                                        params![&tag.connection_id, &old_id],
                                    );
                                }
                                applied += 1;
                                let local_tag = SyncedTagPayload {
                                    connection_id: tag.connection_id,
                                    id: tag.id,
                                    name: trimmed_name,
                                    color: tag.color,
                                    position: Some(pos),
                                };
                                if let Ok(local_bytes) = serde_json::to_vec(&local_tag) {
                                    ledger_hash = Some(sha256_hex(&local_bytes));
                                }
                            }
                        }
                    }
                }
                core_collections::FOLDERS => {
                    if let Ok(f) = serde_json::from_slice::<SyncedFolderPayload>(&rec.data) {
                        let conn_matches: bool = tx
                            .query_row(
                                "SELECT EXISTS(SELECT 1 FROM browser_connections WHERE id = ?1 AND provider = json_quote(?2))",
                                params![&f.connection_id, &f.provider_id],
                                |r| r.get(0),
                            )
                            .unwrap_or(false);
                        if conn_matches {
                            let exists: bool = tx
                                .query_row(
                                    "SELECT EXISTS(SELECT 1 FROM groups WHERE id = ?1)",
                                    params![&f.id],
                                    |r| r.get(0),
                                )
                                .unwrap_or(false);
                            let write_ok = if exists {
                                tx.execute(
                                    "UPDATE groups SET name = ?2, note = ?3, color = ?4, icon = ?5, provider_group_id = ?6
                                     WHERE id = ?1",
                                    params![&f.id, &f.name, &f.note, &f.color, &f.icon, &f.provider_group_id],
                                )
                                .is_ok()
                            } else {
                                tx.execute(
                                    "INSERT INTO groups(id, provider_id, connection_id, name, note, color, icon, provider_group_id)
                                     VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                                    params![
                                        &f.id,
                                        &f.provider_id,
                                        &f.connection_id,
                                        &f.name,
                                        &f.note,
                                        &f.color,
                                        &f.icon,
                                        &f.provider_group_id
                                    ],
                                )
                                .is_ok()
                            };
                            if write_ok {
                                applied += 1;
                                if let Ok(local_bytes) = serde_json::to_vec(&f) {
                                    ledger_hash = Some(sha256_hex(&local_bytes));
                                }
                            }
                        }
                    }
                }
                core_collections::PROFILES => {
                    if let Ok(payload) = serde_json::from_slice::<SyncedProfilePayload>(&rec.data)
                        && let Ok(mut record_val) =
                            serde_json::from_str::<Value>(&payload.record_json)
                    {
                        let conn_id = record_val
                            .pointer("/binding/connection_id")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned();
                        let prov_id = record_val
                            .pointer("/binding/provider_id")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned();

                        // Sanitize proxy_id & tag_ids & group_id if member lacks visibility on referenced rows
                        if let Some(proxy_id) = record_val.get("proxy_id").and_then(Value::as_str) {
                            let has_proxy: bool = tx
                                .query_row(
                                    "SELECT EXISTS(SELECT 1 FROM browser_proxy_library WHERE id = ?1)",
                                    params![proxy_id],
                                    |r| r.get(0),
                                )
                                .unwrap_or(false);
                            if !has_proxy && let Some(obj) = record_val.as_object_mut() {
                                obj.insert("proxy_id".into(), Value::Null);
                            }
                        }

                        let source_tags: Option<Vec<Value>> = record_val
                            .get("tag_ids")
                            .and_then(Value::as_array)
                            .cloned()
                            .or_else(|| {
                                record_val
                                    .pointer("/settings/shardbrowser/_meta/raccoon_tag_ids")
                                    .and_then(Value::as_array)
                                    .cloned()
                            });
                        if let Some(arr) = source_tags {
                            let mut valid_tags: Vec<Value> = Vec::new();
                            for v in arr {
                                if let Some(tid) = v.as_str()
                                    && tx
                                        .query_row(
                                            "SELECT EXISTS(SELECT 1 FROM browser_tags WHERE connection_id = ?1 AND id = ?2)",
                                            params![&conn_id, tid],
                                            |r| r.get(0),
                                        )
                                        .unwrap_or(false)
                                    && !valid_tags.contains(&v)
                                {
                                    valid_tags.push(v);
                                }
                            }
                            if let Some(obj) = record_val.as_object_mut() {
                                obj.insert("tag_ids".into(), Value::Array(valid_tags));
                            }
                        }
                        if let Some(meta) = record_val
                            .pointer_mut("/settings/shardbrowser/_meta")
                            .and_then(Value::as_object_mut)
                        {
                            meta.remove("raccoon_tag_ids");
                            meta.remove("raccoon_tags");
                        }

                        let effective_group = payload.group_id.filter(|gid| {
                            tx.query_row(
                                "SELECT EXISTS(SELECT 1 FROM groups WHERE id = ?1 AND connection_id = ?2 AND provider_id = ?3)",
                                params![gid, &conn_id, &prov_id],
                                |r| r.get(0),
                            )
                            .unwrap_or(false)
                        });

                        if let Ok(sanitized_json) = serde_json::to_string(&record_val)
                            && tx
                                .execute(
                                    "INSERT INTO profile_records(id, record_json, group_id)
                                     VALUES(?1, ?2, ?3)
                                     ON CONFLICT(id) DO UPDATE SET
                                        record_json = excluded.record_json,
                                        group_id = excluded.group_id",
                                    params![&rec.id, &sanitized_json, &effective_group],
                                )
                                .is_ok()
                        {
                            if let Some(sort) = record_val.get("sort_order").and_then(Value::as_i64)
                            {
                                let _ = tx.execute(
                                    "UPDATE browser_sequences
                                     SET value = MAX(value, ?1)
                                     WHERE name = 'window_sort_order'",
                                    params![sort],
                                );
                            }
                            applied += 1;
                            let local_payload = SyncedProfilePayload {
                                record_json: sanitized_json,
                                group_id: effective_group,
                            };
                            if let Ok(local_bytes) = serde_json::to_vec(&local_payload) {
                                ledger_hash = Some(sha256_hex(&local_bytes));
                            }
                        }
                    }
                }
                _ => {}
            }

            if let Some(effective_hash) = ledger_hash {
                let lease_json = rec
                    .open_on
                    .as_ref()
                    .and_then(|l| serde_json::to_string(l).ok());
                let _ = tx.execute(
                    "INSERT INTO sync_ledger(
                        namespace, collection, id, remote_revision, content_hash, open_on_json, conflict, trashed, updated_at
                     )
                     VALUES(?1, ?2, ?3, ?4, ?5, ?6, 0, 0, ?7)
                     ON CONFLICT(namespace, collection, id) DO UPDATE SET
                        remote_revision = excluded.remote_revision,
                        content_hash = excluded.content_hash,
                        open_on_json = excluded.open_on_json,
                        trashed = 0,
                        updated_at = excluded.updated_at",
                    params![
                        &rec.namespace,
                        &rec.collection,
                        &rec.id,
                        rec.revision as i64,
                        &effective_hash,
                        lease_json,
                        now_secs() as i64
                    ],
                );
            }
        }

        tx.commit().map_err(|_| "无法提交核心数据同步事务")?;
        Ok(applied)
    }

    /// Handle remote deletions: in a team space, deleted profiles are marked `trashed = 1` in
    /// `sync_ledger` and removed from active `profile_records` WITHOUT calling external vendor
    /// delete APIs, and plugin bindings remain soft-suspended until final trash purge.
    pub fn apply_remote_core_delete(
        &self,
        collection: &str,
        id: &str,
        in_team_space: bool,
    ) -> Result<(), String> {
        let mut db = self.conn()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "无法处理远端删除变更")?;
        match collection {
            core_collections::PROFILES => {
                // This device deleted the server copy on purpose ("remove cloud copy"):
                // the echoed delete keeps the local profile.
                let removed_here = !in_team_space
                    && tx
                        .execute(
                            "DELETE FROM sync_remote_removed WHERE profile_id = ?1",
                            params![id],
                        )
                        .unwrap_or(0)
                        > 0;
                if !removed_here {
                    let _ = tx.execute("DELETE FROM profile_records WHERE id = ?1", params![id]);
                }
                if in_team_space {
                    let _ = tx.execute(
                        "UPDATE sync_ledger SET trashed = 1, open_on_json = NULL, updated_at = ?2
                         WHERE namespace = 'core' AND collection = 'profiles' AND id = ?1",
                        params![id, now_secs() as i64],
                    );
                } else {
                    let _ = tx.execute(
                        "DELETE FROM sync_ledger WHERE namespace = 'core' AND collection = 'profiles' AND id = ?1",
                        params![id],
                    );
                    let _ = tx.execute(
                        "DELETE FROM sync_profile_opt_in WHERE profile_id = ?1",
                        params![id],
                    );
                }
            }
            core_collections::FOLDERS => {
                let _ = tx.execute("DELETE FROM groups WHERE id = ?1", params![id]);
                let _ = tx.execute(
                    "DELETE FROM sync_ledger WHERE namespace = 'core' AND collection = 'folders' AND id = ?1",
                    params![id],
                );
            }
            core_collections::TAGS => {
                if let Some((conn_id, tag_id)) = id.split_once("::") {
                    let _ = tx.execute(
                        "DELETE FROM browser_tags WHERE connection_id = ?1 AND id = ?2",
                        params![conn_id, tag_id],
                    );
                }
                let _ = tx.execute(
                    "DELETE FROM sync_ledger WHERE namespace = 'core' AND collection = 'tags' AND id = ?1",
                    params![id],
                );
            }
            core_collections::PROXIES => {
                let _ = tx.execute(
                    "DELETE FROM browser_proxy_library WHERE id = ?1",
                    params![id],
                );
                let _ = tx.execute(
                    "DELETE FROM sync_ledger WHERE namespace = 'core' AND collection = 'proxies' AND id = ?1",
                    params![id],
                );
            }
            _ => {}
        }
        tx.commit().map_err(|_| "无法提交远端删除变更")?;
        Ok(())
    }

    /// Archive all visible team assets from `self` (team database) into `personal_db_path`
    /// with freshly remapped UUIDs so zero IDs collide with personal data and zero assets are lost
    /// when a team dissolves.
    pub fn archive_into_personal(&self, personal_db_path: &Path) -> Result<ArchiveSummary, String> {
        let src = self.conn()?;
        let mut dst = open_database(personal_db_path)?;
        ensure_sync_tables(&dst)?;

        let tx = dst
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "无法开启个人空间归档事务")?;

        // Ensure referenced connections exist in personal space
        let mut conn_q = src
            .prepare("SELECT id, provider, record_json FROM browser_connections")
            .map_err(|_| "无法读取团队连接配置")?;
        let conns = conn_q
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(|_| "无法读取团队连接配置")?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|_| "无法解析团队连接配置")?;
        for (cid, prov, rec_json) in conns {
            let _ = tx.execute(
                "INSERT OR IGNORE INTO browser_connections(id, provider, enabled, record_json)
                 VALUES(?1, ?2, 0, ?3)",
                params![cid, prov, rec_json],
            );
        }

        // Copy proxies with fresh UUID mapping
        let mut proxy_id_map: HashMap<String, String> = HashMap::new();
        let mut proxies_copied = 0usize;
        {
            let mut pq = src
                .prepare("SELECT id, record_json FROM browser_proxy_library")
                .map_err(|_| "无法读取团队代理库")?;
            let rows = pq
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|_| "无法读取团队代理库")?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|_| "无法解析团队代理库")?;
            for (old_id, raw_json) in rows {
                let new_id = Uuid::new_v4().to_string();
                if let Ok(mut val) = serde_json::from_str::<Value>(&raw_json) {
                    if let Some(obj) = val.as_object_mut() {
                        obj.insert("id".into(), Value::String(new_id.clone()));
                    }
                    if let Ok(updated) = serde_json::to_string(&val)
                        && tx
                            .execute(
                                "INSERT INTO browser_proxy_library(id, record_json) VALUES(?1, ?2)",
                                params![&new_id, &updated],
                            )
                            .is_ok()
                    {
                        proxy_id_map.insert(old_id, new_id);
                        proxies_copied += 1;
                    }
                }
            }
        }

        // Copy folders with fresh UUID mapping
        let mut folder_id_map: HashMap<String, String> = HashMap::new();
        let mut folders_copied = 0usize;
        {
            let mut fq = src
                .prepare(
                    "SELECT id, provider_id, connection_id, name, note, color, icon
                     FROM groups",
                )
                .map_err(|_| "无法读取团队文件夹")?;
            let rows = fq
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, Option<String>>(5)?,
                        r.get::<_, String>(6)?,
                    ))
                })
                .map_err(|_| "无法读取团队文件夹")?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|_| "无法解析团队文件夹")?;
            for (old_id, prov_id, conn_id, name, note, color, icon) in rows {
                let new_id = Uuid::new_v4().to_string();
                if tx
                    .execute(
                        "INSERT INTO groups(id, provider_id, connection_id, name, note, color, icon, provider_group_id)
                         VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL)",
                        params![&new_id, &prov_id, &conn_id, &name, &note, &color, &icon],
                    )
                    .is_ok()
                {
                    folder_id_map.insert(old_id, new_id);
                    folders_copied += 1;
                }
            }
        }

        // Copy tags per connection (reusing same-name tag in personal space or inserting a fresh tag id)
        let mut tag_id_map: HashMap<(String, String), String> = HashMap::new();
        {
            let mut tq = src
                .prepare(
                    "SELECT connection_id, id, name, color
                     FROM browser_tags
                     ORDER BY connection_id ASC, position ASC, id ASC",
                )
                .map_err(|_| "无法读取团队标签")?;
            let rows = tq
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                })
                .map_err(|_| "无法读取团队标签")?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|_| "无法解析团队标签")?;
            for (conn_id, old_tid, name, color) in rows {
                let trimmed = name.trim().to_owned();
                if trimmed.is_empty() {
                    continue;
                }
                let name_key = trimmed.to_lowercase();
                let existing: Option<String> = tx
                    .query_row(
                        "SELECT id FROM browser_tags WHERE connection_id = ?1 AND name_key = ?2",
                        params![&conn_id, &name_key],
                        |r| r.get(0),
                    )
                    .optional()
                    .unwrap_or(None);
                if let Some(target_tid) = existing {
                    tag_id_map.insert((conn_id, old_tid), target_tid);
                    continue;
                }
                let mut candidate_tid = old_tid.clone();
                let collided: bool = tx
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM browser_tags WHERE connection_id = ?1 AND id = ?2)",
                        params![&conn_id, &candidate_tid],
                        |r| r.get(0),
                    )
                    .unwrap_or(false);
                if collided {
                    candidate_tid = format!("t-{}", Uuid::new_v4().simple());
                }
                let next_pos: i64 = tx
                    .query_row(
                        "SELECT COALESCE(MAX(position) + 1, 0) FROM browser_tags WHERE connection_id = ?1",
                        params![&conn_id],
                        |r| r.get(0),
                    )
                    .unwrap_or(0);
                if tx
                    .execute(
                        "INSERT INTO browser_tags(connection_id, id, name, name_key, color, position)
                         VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
                        params![&conn_id, &candidate_tid, &trimmed, &name_key, &color, next_pos],
                    )
                    .is_ok()
                {
                    tag_id_map.insert((conn_id, old_tid), candidate_tid);
                }
            }
        }

        // Copy profiles with fresh UUIDs and remapped folder/proxy/tag references
        let mut profile_id_map: HashMap<String, String> = HashMap::new();
        let mut profiles_copied = 0usize;
        let mut next_sort: i64 = tx
            .query_row(
                "SELECT value FROM browser_sequences WHERE name = 'window_sort_order'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        {
            let mut wq = src
                .prepare(
                    "SELECT id, record_json, group_id FROM profile_records ORDER BY sort_order ASC",
                )
                .map_err(|_| "无法读取团队窗口记录")?;
            let rows = wq
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                })
                .map_err(|_| "无法读取团队窗口记录")?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|_| "无法解析团队窗口记录")?;
            for (old_id, raw_json, old_group) in rows {
                let Ok(mut val) = serde_json::from_str::<Value>(&raw_json) else {
                    continue;
                };
                let new_id = Uuid::new_v4().to_string();
                next_sort += 1;
                let conn_id = val
                    .pointer("/binding/connection_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let prov = val
                    .pointer("/binding/provider_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let mapped_tags: Vec<Value> = val
                    .get("tag_ids")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        let mut out_tags = Vec::new();
                        for v in arr {
                            if let Some(tid) = v.as_str()
                                && let Some(mapped) =
                                    tag_id_map.get(&(conn_id.clone(), tid.to_owned()))
                            {
                                let next_v = Value::String(mapped.clone());
                                if !out_tags.contains(&next_v) {
                                    out_tags.push(next_v);
                                }
                            }
                        }
                        out_tags
                    })
                    .unwrap_or_default();
                if let Some(obj) = val.as_object_mut() {
                    obj.insert("id".into(), Value::String(new_id.clone()));
                    obj.insert("sort_order".into(), json!(next_sort));
                    if mapped_tags.is_empty() {
                        obj.remove("tag_ids");
                    } else {
                        obj.insert("tag_ids".into(), Value::Array(mapped_tags));
                    }
                    if let Some(meta) = obj
                        .get_mut("settings")
                        .and_then(|s| s.get_mut("shardbrowser"))
                        .and_then(|sb| sb.get_mut("_meta"))
                        .and_then(Value::as_object_mut)
                    {
                        meta.remove("raccoon_tag_ids");
                        meta.remove("raccoon_tags");
                    }
                    if let Some(old_pid) = obj.get("proxy_id").and_then(Value::as_str) {
                        let mapped = proxy_id_map.get(old_pid).cloned();
                        obj.insert(
                            "proxy_id".into(),
                            mapped.map(Value::String).unwrap_or(Value::Null),
                        );
                    }
                    // For managed browsers, binding.profile_id equals Raccoon UUID; for external vendors,
                    // generate a distinct non-colliding suffix if already present in personal DB.
                    if matches!(
                        prov.as_str(),
                        "shardbrowser" | "cloakbrowser" | "aliasmode" | "camoufox"
                    ) && let Some(binding) =
                        obj.get_mut("binding").and_then(Value::as_object_mut)
                    {
                        binding.insert("profile_id".into(), Value::String(new_id.clone()));
                    }
                }
                let new_group = old_group.and_then(|g| folder_id_map.get(&g).cloned());
                if let Ok(encoded) = serde_json::to_string(&val)
                    && tx
                        .execute(
                            "INSERT INTO profile_records(id, record_json, group_id) VALUES(?1, ?2, ?3)",
                            params![&new_id, &encoded, &new_group],
                        )
                        .is_ok()
                {
                    profile_id_map.insert(old_id, new_id);
                    profiles_copied += 1;
                }
            }
        }
        let _ = tx.execute(
            "UPDATE browser_sequences SET value = ?1 WHERE name = 'window_sort_order'",
            params![next_sort],
        );

        // Stage live plugin records into personal `sync_plugin_staging` with fresh record IDs
        // so running plugins in Personal space automatically ingest them on restart!
        let mut plugin_records_staged = 0usize;
        {
            let mut sq = src
                .prepare(
                    "SELECT plugin_id, collection, id, name, schema_version, summary_json, data_b64
                     FROM sync_plugin_staging
                     WHERE deleted = 0",
                )
                .map_err(|_| "无法读取团队插件缓存")?;
            let rows = sq
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                    ))
                })
                .map_err(|_| "无法读取团队插件缓存")?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|_| "无法解析团队插件缓存")?;
            let ts = now_secs() as i64;
            for (plugin_id, collection, old_rec_id, name, schema_v, sum_json, mut data_b64) in rows
            {
                let new_rec_id = if collection == "config" {
                    old_rec_id
                } else {
                    Uuid::new_v4().to_string()
                };
                // Remap any windowId references inside JSON data if present
                if let Ok(bytes) = STANDARD.decode(&data_b64)
                    && let Ok(mut json_text) = String::from_utf8(bytes)
                {
                    for (old_pid, new_pid) in &profile_id_map {
                        if json_text.contains(old_pid) {
                            json_text = json_text.replace(old_pid, new_pid);
                        }
                    }
                    data_b64 = STANDARD.encode(json_text.as_bytes());
                }
                let next_rev: i64 = tx
                    .query_row(
                        "SELECT COALESCE(MAX(revision), 0) + 1
                         FROM sync_plugin_staging
                         WHERE plugin_id = ?1 AND collection = ?2 AND id = ?3",
                        params![&plugin_id, &collection, &new_rec_id],
                        |r| r.get(0),
                    )
                    .unwrap_or(1);
                if tx
                    .execute(
                        "INSERT INTO sync_plugin_staging(
                            plugin_id, collection, id, name, schema_version, revision, deleted,
                            summary_json, data_b64, applied_revision, updated_at
                         )
                         VALUES(?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?8, 0, ?9)
                         ON CONFLICT(plugin_id, collection, id) DO UPDATE SET
                            name = excluded.name,
                            schema_version = excluded.schema_version,
                            revision = excluded.revision,
                            deleted = 0,
                            summary_json = excluded.summary_json,
                            data_b64 = excluded.data_b64,
                            applied_revision = 0,
                            updated_at = excluded.updated_at",
                        params![
                            &plugin_id,
                            &collection,
                            &new_rec_id,
                            &name,
                            schema_v,
                            next_rev,
                            &sum_json,
                            &data_b64,
                            ts
                        ],
                    )
                    .is_ok()
                {
                    plugin_records_staged += 1;
                }
            }
        }

        tx.commit().map_err(|_| "无法提交个人空间归档事务")?;
        Ok(ArchiveSummary {
            profiles_copied,
            folders_copied,
            proxies_copied,
            plugin_records_staged,
        })
    }
}

pub(crate) fn ensure_sync_tables(db: &Connection) -> Result<(), String> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS sync_meta(
            key   TEXT PRIMARY KEY,
            value TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS sync_ledger(
            namespace       TEXT NOT NULL,
            collection      TEXT NOT NULL,
            id              TEXT NOT NULL,
            remote_revision INTEGER NOT NULL DEFAULT 0,
            content_hash    TEXT NOT NULL DEFAULT '',
            open_on_json    TEXT,
            conflict        INTEGER NOT NULL DEFAULT 0,
            trashed         INTEGER NOT NULL DEFAULT 0,
            updated_at      INTEGER NOT NULL,
            PRIMARY KEY(namespace, collection, id)
         );
         CREATE TABLE IF NOT EXISTS sync_profile_opt_out(
            profile_id TEXT PRIMARY KEY
         );
         CREATE TABLE IF NOT EXISTS sync_profile_opt_in(
            profile_id TEXT PRIMARY KEY
         );
         CREATE TABLE IF NOT EXISTS sync_remote_removed(
            profile_id TEXT PRIMARY KEY
         );
         CREATE TABLE IF NOT EXISTS team_publish_ledger(
            team_id      TEXT NOT NULL,
            profile_id   TEXT NOT NULL,
            content_hash TEXT NOT NULL,
            published_at INTEGER NOT NULL,
            PRIMARY KEY(team_id, profile_id)
         );
         CREATE TABLE IF NOT EXISTS sync_activity(
            seq        INTEGER PRIMARY KEY AUTOINCREMENT,
            at         INTEGER NOT NULL,
            direction  TEXT NOT NULL,
            namespace  TEXT NOT NULL,
            collection TEXT NOT NULL,
            record_id  TEXT NOT NULL,
            name       TEXT NOT NULL DEFAULT '',
            reason     TEXT NOT NULL,
            target     TEXT NOT NULL DEFAULT ''
         );
         CREATE TABLE IF NOT EXISTS sync_plugin_staging(
            plugin_id        TEXT NOT NULL,
            collection       TEXT NOT NULL,
            id               TEXT NOT NULL,
            name             TEXT NOT NULL DEFAULT '',
            schema_version   INTEGER NOT NULL DEFAULT 1,
            revision         INTEGER NOT NULL DEFAULT 1,
            deleted          INTEGER NOT NULL DEFAULT 0,
            summary_json     TEXT NOT NULL DEFAULT '{}',
            data_b64         TEXT NOT NULL DEFAULT '',
            applied_revision INTEGER NOT NULL DEFAULT 0,
            updated_at       INTEGER NOT NULL,
            PRIMARY KEY(plugin_id, collection, id)
         );
         CREATE INDEX IF NOT EXISTS sync_plugin_staging_pending
            ON sync_plugin_staging(plugin_id) WHERE applied_revision < revision;
         CREATE TABLE IF NOT EXISTS sync_plugin_requirements(
            plugin_id          TEXT PRIMARY KEY,
            min_plugin_version TEXT NOT NULL,
            min_schema_version INTEGER NOT NULL,
            updated_at         INTEGER NOT NULL,
            updated_by         TEXT NOT NULL
         );",
    )
    .map_err(|_| "无法初始化同步缓冲表结构".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_profile_json(id: &str, tag_ids: &[&str]) -> String {
        json!({
            "schema_version": 2,
            "id": id,
            "name": "Tagged Profile",
            "color": null,
            "pinned": false,
            "tag_ids": tag_ids,
            "protected": false,
            "temporary": false,
            "binding": {
                "provider_id": "shardbrowser",
                "connection_id": "builtin-shardbrowser",
                "profile_id": id
            },
            "provider_config": {},
            "binary_path": "/Applications/ShardBrowser.app/Contents/MacOS/ShardBrowser",
            "kernel_version": "134.0.6998.88",
            "proxy": null,
            "proxy_id": null,
            "proxy_plugin": null,
            "proxy_endpoint": null,
            "proxy_mode": "direct",
            "settings": {
                "platform": "其他",
                "note": "",
                "geoip": true,
                "timezone": "",
                "locale": "",
                "viewport": "default",
                "fingerprint_seed": 12345,
                "alias_engine": null,
                "operating_system": "host",
                "cpu_cores": null,
                "start_url": "",
                "extra_launch_args": "",
                "shardbrowser_camera": null,
                "shardbrowser": null,
                "cloakbrowser": null,
                "bitbrowser": null,
                "camoufox": null
            },
            "created_at": 1700000000,
            "last_opened_at": null,
            "sort_order": 1
        })
        .to_string()
    }

    #[test]
    fn apply_remote_core_records_preserves_tags_even_when_profiles_arrive_before_tags_and_workspaces()
     {
        let dir = tempfile::tempdir().unwrap();
        let store = SpaceSyncStore::open(dir.path().join("space.sqlite")).unwrap();
        let pid = Uuid::new_v4().to_string();

        let ws_bytes = serde_json::to_vec(&json!({
            "id": "builtin-shardbrowser",
            "providerId": "shardbrowser",
            "name": "ShardBrowser",
            "enabled": true
        }))
        .unwrap();
        let tag_bytes = serde_json::to_vec(&json!({
            "connection_id": "builtin-shardbrowser",
            "id": "t-gemini",
            "name": "Gemini",
            "color": "violet"
        }))
        .unwrap();
        let profile_bytes = serde_json::to_vec(&SyncedProfilePayload {
            record_json: sample_profile_json(&pid, &["t-gemini"]),
            group_id: None,
        })
        .unwrap();

        // Supply PROFILES before TAGS and WORKSPACES to verify dependency ordering + NOT NULL tag columns.
        let batch = vec![
            RemoteRecordToApply {
                namespace: "core".into(),
                collection: core_collections::PROFILES.into(),
                id: pid.clone(),
                name: "Tagged Profile".into(),
                revision: 1,
                summary: RecordSummary {
                    content_hash: sha256_hex(&profile_bytes),
                    ..RecordSummary::default()
                },
                data: profile_bytes,
                open_on: None,
            },
            RemoteRecordToApply {
                namespace: "core".into(),
                collection: core_collections::TAGS.into(),
                id: "builtin-shardbrowser::t-gemini".into(),
                name: "Gemini".into(),
                revision: 1,
                summary: RecordSummary {
                    content_hash: sha256_hex(&tag_bytes),
                    ..RecordSummary::default()
                },
                data: tag_bytes,
                open_on: None,
            },
            RemoteRecordToApply {
                namespace: "core".into(),
                collection: core_collections::WORKSPACES.into(),
                id: "builtin-shardbrowser".into(),
                name: "ShardBrowser".into(),
                revision: 1,
                summary: RecordSummary {
                    content_hash: sha256_hex(&ws_bytes),
                    ..RecordSummary::default()
                },
                data: ws_bytes,
                open_on: None,
            },
        ];

        assert_eq!(store.apply_remote_core_records(&batch).unwrap(), 3);

        let db = open_database(store.db_path()).unwrap();
        let assigned: Vec<String> = db
            .prepare(
                "SELECT tag_id FROM browser_profile_tags
                 WHERE connection_id = 'builtin-shardbrowser' AND profile_id = ?1",
            )
            .unwrap()
            .query_map([&pid], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(assigned, vec!["t-gemini".to_string()]);

        // Verify ledger hash matches local envelope so push_local_diffs does not echo-push.
        let ledger = store
            .ledger_map("core", core_collections::PROFILES)
            .unwrap();
        let local = store
            .collect_local_core_envelopes(true, true, false, false)
            .unwrap();
        let local_profile = local
            .iter()
            .find(|e| e.collection == core_collections::PROFILES && e.id == pid)
            .unwrap();
        assert_eq!(
            ledger.get(&pid).map(|(_, h)| h.as_str()),
            Some(local_profile.summary.content_hash.as_str())
        );
    }

    #[test]
    fn rbac_sanitized_profile_records_local_hash_so_it_never_echoes_empty_tags_back() {
        let dir = tempfile::tempdir().unwrap();
        let store = SpaceSyncStore::open(dir.path().join("team.sqlite")).unwrap();
        let pid = Uuid::new_v4().to_string();

        let ws_bytes = serde_json::to_vec(&json!({
            "id": "builtin-shardbrowser",
            "providerId": "shardbrowser",
            "name": "ShardBrowser",
            "enabled": true
        }))
        .unwrap();
        let remote_profile_bytes = serde_json::to_vec(&SyncedProfilePayload {
            record_json: sample_profile_json(&pid, &["t-hidden-tag"]),
            group_id: None,
        })
        .unwrap();
        let remote_unsanitized_hash = sha256_hex(&remote_profile_bytes);

        store
            .apply_remote_core_records(&[
                RemoteRecordToApply {
                    namespace: "core".into(),
                    collection: core_collections::WORKSPACES.into(),
                    id: "builtin-shardbrowser".into(),
                    name: "ShardBrowser".into(),
                    revision: 1,
                    summary: RecordSummary {
                        content_hash: sha256_hex(&ws_bytes),
                        ..RecordSummary::default()
                    },
                    data: ws_bytes,
                    open_on: None,
                },
                RemoteRecordToApply {
                    namespace: "core".into(),
                    collection: core_collections::PROFILES.into(),
                    id: pid.clone(),
                    name: "Tagged Profile".into(),
                    revision: 1,
                    summary: RecordSummary {
                        content_hash: remote_unsanitized_hash.clone(),
                        ..RecordSummary::default()
                    },
                    data: remote_profile_bytes,
                    open_on: None,
                },
            ])
            .unwrap();

        let ledger = store
            .ledger_map("core", core_collections::PROFILES)
            .unwrap();
        let local = store
            .collect_local_core_envelopes(true, true, false, true)
            .unwrap();
        let local_profile = local
            .iter()
            .find(|e| e.collection == core_collections::PROFILES && e.id == pid)
            .unwrap();
        assert_ne!(local_profile.summary.content_hash, remote_unsanitized_hash);
        assert_eq!(
            ledger.get(&pid).map(|(_, h)| h.as_str()),
            Some(local_profile.summary.content_hash.as_str())
        );
    }

    #[test]
    fn selected_mode_never_auto_uploads_unselected_profiles_or_unbound_proxies() {
        let dir = tempfile::tempdir().unwrap();
        let store = SpaceSyncStore::open(dir.path().join("personal.sqlite")).unwrap();
        let p_local = Uuid::new_v4().to_string();
        let p_selected = Uuid::new_v4().to_string();
        {
            let db = store.conn().unwrap();
            db.execute(
                "INSERT INTO browser_connections(id, provider, enabled, record_json)
                 VALUES('builtin-shardbrowser', '\"shardbrowser\"', 1, '{\"id\":\"builtin-shardbrowser\",\"providerId\":\"shardbrowser\",\"name\":\"ShardBrowser\",\"enabled\":true}')",
                [],
            )
            .unwrap();
            db.execute(
                "INSERT INTO browser_proxy_library(id, record_json) VALUES('px-unused', '{\"id\":\"px-unused\",\"name\":\"Unused\"}'), ('px-bound', '{\"id\":\"px-bound\",\"name\":\"Bound\"}')",
                [],
            )
            .unwrap();
            let mut rec_selected: Value =
                serde_json::from_str(&sample_profile_json(&p_selected, &[])).unwrap();
            rec_selected["proxy_id"] = json!("px-bound");
            db.execute(
                "INSERT INTO profile_records(id, record_json, group_id) VALUES(?1, ?2, NULL), (?3, ?4, NULL)",
                params![
                    &p_local,
                    sample_profile_json(&p_local, &[]),
                    &p_selected,
                    serde_json::to_string(&rec_selected).unwrap(),
                ],
            )
            .unwrap();
        }

        // Default `selected` mode with 0 opted-in profiles uploads ZERO profiles and ZERO proxies.
        let initial = store
            .collect_local_core_envelopes(false, true, true, false)
            .unwrap();
        assert!(
            initial
                .iter()
                .all(|e| e.collection != core_collections::PROFILES
                    && e.collection != core_collections::PROXIES)
        );
        let badges = store.profile_sync_badges("dev-1", false).unwrap();
        assert!(!badges[&p_local].on);
        assert!(!badges[&p_selected].on);

        // Explicitly enabling only `p_selected` uploads ONLY `p_selected` and its bound proxy `px-bound`.
        store
            .set_profiles_sync_enabled(std::slice::from_ref(&p_selected), true)
            .unwrap();
        let after = store
            .collect_local_core_envelopes(false, true, true, false)
            .unwrap();
        let synced_profiles: Vec<_> = after
            .iter()
            .filter(|e| e.collection == core_collections::PROFILES)
            .map(|e| e.id.as_str())
            .collect();
        let synced_proxies: Vec<_> = after
            .iter()
            .filter(|e| e.collection == core_collections::PROXIES)
            .map(|e| e.id.as_str())
            .collect();
        assert_eq!(synced_profiles, vec![p_selected.as_str()]);
        assert_eq!(synced_proxies, vec!["px-bound"]);

        // A profile uploaded once (ledger row, e.g. "all" toggled on by mistake) is NOT
        // kept syncing in manual mode, and shows no synced badge.
        store
            .record_ledger_upsert("core", core_collections::PROFILES, &p_local, 3, "h", None)
            .unwrap();
        let after_ledger = store
            .collect_local_core_envelopes(false, true, true, false)
            .unwrap();
        assert!(
            after_ledger
                .iter()
                .all(|e| !(e.collection == core_collections::PROFILES && e.id == p_local))
        );
        assert!(!store.profile_sync_badges("dev-1", false).unwrap()[&p_local].on);

        // Pulled from another of the person's devices: adopted, unless stopped here.
        store
            .set_profiles_sync_enabled(std::slice::from_ref(&p_selected), false)
            .unwrap();
        store
            .adopt_remote_profiles(&[p_local.clone(), p_selected.clone()])
            .unwrap();
        let badges = store.profile_sync_badges("dev-1", false).unwrap();
        assert!(badges[&p_local].on);
        assert!(!badges[&p_selected].on);
    }

    #[test]
    fn publish_state_flags_team_edits_and_removing_cloud_copy_keeps_local_profile() {
        use super::super::commands::publish_state;
        assert_eq!(publish_state(None, "a", None), "new");
        assert_eq!(publish_state(Some("a"), "a", Some("x")), "same");
        assert_eq!(publish_state(Some("p"), "a", Some("p")), "update");
        assert_eq!(publish_state(Some("t"), "a", Some("p")), "team_changed");
        assert_eq!(publish_state(Some("t"), "a", None), "team_changed");

        let dir = tempfile::tempdir().unwrap();
        let store = SpaceSyncStore::open(dir.path().join("personal.sqlite")).unwrap();
        let pid = Uuid::new_v4().to_string();
        {
            let db = store.conn().unwrap();
            db.execute(
                "INSERT INTO browser_connections(id, provider, enabled, record_json)
                 VALUES('builtin-shardbrowser', '\"shardbrowser\"', 1, '{\"id\":\"builtin-shardbrowser\",\"providerId\":\"shardbrowser\",\"name\":\"ShardBrowser\",\"enabled\":true}')",
                [],
            )
            .unwrap();
            db.execute(
                "INSERT INTO profile_records(id, record_json, group_id) VALUES(?1, ?2, NULL)",
                params![&pid, sample_profile_json(&pid, &[])],
            )
            .unwrap();
        }
        let exists = |store: &SpaceSyncStore| -> bool {
            store
                .conn()
                .unwrap()
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM profile_records WHERE id = ?1)",
                    params![&pid],
                    |r| r.get(0),
                )
                .unwrap()
        };
        // The echo of a delete this device asked for keeps the local profile, once.
        store.mark_remote_removed(&pid, true).unwrap();
        store
            .apply_remote_core_delete(core_collections::PROFILES, &pid, false)
            .unwrap();
        assert!(exists(&store));
        // A delete from another device still removes it.
        store
            .apply_remote_core_delete(core_collections::PROFILES, &pid, false)
            .unwrap();
        assert!(!exists(&store));

        // Publish ledger and activity log round-trip, newest first.
        store
            .record_published("team-1", &[(pid.clone(), "h1".into())])
            .unwrap();
        assert_eq!(store.publish_ledger("team-1").unwrap()[&pid], "h1");
        store
            .forget_published("team-1", std::slice::from_ref(&pid))
            .unwrap();
        assert!(store.publish_ledger("team-1").unwrap().is_empty());
        let line = |n: u64| SyncActivityEntry {
            at: n,
            direction: "push".into(),
            namespace: "core".into(),
            collection: "profiles".into(),
            record_id: format!("r{n}"),
            name: String::new(),
            reason: "manual".into(),
            target: String::new(),
        };
        store.log_activity(&[line(1), line(2)]).unwrap();
        store.log_activity(&[line(3)]).unwrap();
        let recent = store.recent_activity(2).unwrap();
        assert_eq!(recent.iter().map(|e| e.at).collect::<Vec<_>>(), vec![3, 2]);
    }

    #[test]
    fn publish_scope_carries_only_what_selected_profiles_use() {
        use super::super::commands::publish_scope;
        let env =
            |collection: &str, id: &str, data: Vec<u8>, ws: Option<&str>, folder: Option<&str>| {
                LocalSyncEnvelope {
                    namespace: "core".into(),
                    collection: collection.into(),
                    id: id.into(),
                    name: id.into(),
                    data,
                    summary: RecordSummary {
                        workspace_id: ws.map(str::to_owned),
                        folder_id: folder.map(str::to_owned),
                        ..RecordSummary::default()
                    },
                }
            };
        let profile = |id: &str, proxy: &str, tag: &str| {
            let record = json!({ "id": id, "proxy_id": proxy, "tag_ids": [tag] }).to_string();
            serde_json::to_vec(&json!({ "record_json": record, "group_id": "f-1" })).unwrap()
        };
        let all = vec![
            env(
                core_collections::WORKSPACES,
                "ws-a",
                vec![],
                Some("ws-a"),
                None,
            ),
            env(
                core_collections::WORKSPACES,
                "ws-b",
                vec![],
                Some("ws-b"),
                None,
            ),
            env(core_collections::PROXIES, "px-1", vec![], None, None),
            env(core_collections::PROXIES, "px-2", vec![], None, None),
            env(
                core_collections::TAGS,
                "ws-a::t-1",
                vec![],
                Some("ws-a"),
                None,
            ),
            env(
                core_collections::TAGS,
                "ws-a::t-2",
                vec![],
                Some("ws-a"),
                None,
            ),
            env(core_collections::FOLDERS, "f-1", vec![], Some("ws-a"), None),
            env(core_collections::FOLDERS, "f-2", vec![], Some("ws-a"), None),
            env(
                core_collections::PROFILES,
                "p-1",
                profile("p-1", "px-1", "t-1"),
                Some("ws-a"),
                Some("f-1"),
            ),
            env(
                core_collections::PROFILES,
                "p-2",
                profile("p-2", "px-2", "t-2"),
                Some("ws-a"),
                Some("f-2"),
            ),
        ];
        let mut ids: Vec<String> = publish_scope(all.clone(), &["p-1".to_owned()])
            .into_iter()
            .map(|e| e.id)
            .collect();
        ids.sort();
        assert_eq!(ids, vec!["f-1", "p-1", "px-1", "ws-a", "ws-a::t-1"]);
        assert_eq!(publish_scope(all, &[]).len(), 10);
    }
}
