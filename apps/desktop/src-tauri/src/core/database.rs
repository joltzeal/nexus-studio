use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

pub(crate) const WINDOW_SORT_SEQUENCE: &str = "window_sort_order";
const DATABASE_VERSION: i64 = 4;

#[derive(Clone, PartialEq, Eq)]
struct DatabaseStamp {
    #[cfg(unix)]
    dev: u64,
    #[cfg(unix)]
    ino: u64,
    created: Option<SystemTime>,
}

#[derive(Clone, PartialEq, Eq)]
struct InitializedDatabase {
    stamp: DatabaseStamp,
    schema_version: i64,
}

static INITIALIZED_DATABASES: OnceLock<Mutex<HashMap<PathBuf, InitializedDatabase>>> =
    OnceLock::new();
static INIT_SERIALIZER: OnceLock<Mutex<()>> = OnceLock::new();

pub(crate) fn record_initialized_database(path: &Path, db: &Connection) {
    if let (Some((key, stamp)), Some(schema_version)) =
        (database_stamp(path), current_schema_version(db))
        && let Ok(mut cache) = INITIALIZED_DATABASES
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
    {
        cache.insert(
            key,
            InitializedDatabase {
                stamp,
                schema_version,
            },
        );
    }
}

fn database_stamp(path: &Path) -> Option<(PathBuf, DatabaseStamp)> {
    let metadata = std::fs::metadata(path).ok()?;
    if metadata.len() == 0 {
        return None;
    }
    let key = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    #[cfg(unix)]
    let stamp = {
        use std::os::unix::fs::MetadataExt;
        DatabaseStamp {
            dev: metadata.dev(),
            ino: metadata.ino(),
            created: metadata.created().ok(),
        }
    };
    #[cfg(not(unix))]
    let stamp = {
        let created = metadata.created().ok()?;
        DatabaseStamp {
            created: Some(created),
        }
    };
    Some((key, stamp))
}

fn current_schema_version(db: &Connection) -> Option<i64> {
    db.query_row("PRAGMA schema_version", [], |row| row.get(0))
        .ok()
}

fn validate_sort_sequence(db: &Connection) -> Result<(), String> {
    let sequence: i64 = db
        .query_row(
            "SELECT value FROM browser_sequences WHERE name=?1",
            [WINDOW_SORT_SEQUENCE],
            |row| row.get(0),
        )
        .map_err(|_| "窗口排序数据缺失或损坏，数据库无法打开")?;
    if sequence < 0 {
        return Err("窗口排序数据缺失或损坏，数据库无法打开".into());
    }
    Ok(())
}

pub(crate) fn invalidate_database_cache(path: &Path) {
    let Some(lock) = INITIALIZED_DATABASES.get() else {
        return;
    };
    if let Ok(mut cache) = lock.lock() {
        cache.remove(path);
        if let Ok(canonical) = std::fs::canonicalize(path) {
            cache.remove(&canonical);
        }
    }
}

pub fn open_database(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|_| "无法创建数据目录")?;
    }
    let pre_open_stamp = database_stamp(path);
    let mut db = Connection::open(path).map_err(|_| "无法打开本地数据库")?;
    db.execute_batch(
        "PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;",
    )
    .map_err(|_| "无法初始化数据库")?;

    if let Some((ref key, ref stamp)) = pre_open_stamp
        && let Some(schema_version) = current_schema_version(&db)
        && let Ok(cache) = INITIALIZED_DATABASES
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
        && cache.get(key)
            == Some(&InitializedDatabase {
                stamp: stamp.clone(),
                schema_version,
            })
    {
        drop(cache);
        validate_sort_sequence(&db)?;
        return Ok(db);
    }

    let _init_guard = INIT_SERIALIZER
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    if let (Some((key, stamp)), Some(schema_version)) =
        (database_stamp(path), current_schema_version(&db))
        && let Ok(cache) = INITIALIZED_DATABASES
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
        && cache.get(&key)
            == Some(&InitializedDatabase {
                stamp,
                schema_version,
            })
    {
        drop(cache);
        validate_sort_sequence(&db)?;
        return Ok(db);
    }

    let has_schema: Option<i64> = db
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='browser_schema'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| "无法读取数据库版本")?;
    if has_schema.is_none() {
        let existing = {
            let mut query = db
                .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
                .map_err(|_| "无法检查数据库结构")?;
            query
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(|_| "无法检查数据库结构")?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|_| "无法检查数据库结构")?
        };
        // An interrupted 0.2 startup may have created only auxiliary tables.
        // Preserve those rows while completing the browser schema; reject other layouts.
        if existing.iter().any(|name| {
            !matches!(
                name.as_str(),
                "network_proxy"
                    | "cloakbrowser_license"
                    | "laboratory_gate_state"
                    | "plugin_entitlements"
                    | "profile_secrets"
                    | "profile_secret_refs"
                    | "profile_templates"
                    | "profile_activity"
                    | "workbench_settings"
                    | "sync_meta"
                    | "sync_ledger"
                    | "sync_profile_opt_out"
                    | "sync_plugin_staging"
                    | "sync_plugin_requirements"
            )
        }) {
            return Err("此数据库不是 Raccoon 0.2 工作区，旧数据需通过独立工具迁移".into());
        }
        initialize_database(&mut db)?;
    }
    let (count, version): (i64, Option<i64>) = db
        .query_row(
            "SELECT COUNT(*), MAX(version) FROM browser_schema",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|_| "无法读取数据库版本")?;
    if count != 1 || version != Some(DATABASE_VERSION) {
        return Err("此数据库版本不受 Raccoon 0.2 支持".into());
    }
    let _: Option<String> = db
        .query_row("PRAGMA journal_mode=WAL", [], |row| row.get(0))
        .optional()
        .map_err(|_| "无法启用数据库 WAL 模式")?;
    db.execute_batch("PRAGMA synchronous=NORMAL;")
        .map_err(|_| "无法配置数据库同步策略")?;
    ensure_folder_appearance(&mut db)?;
    ensure_folder_provider_group(&mut db)?;
    validate_sort_sequence(&db)?;
    ensure_profile_protection(&mut db)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS browser_proxy_library(id TEXT PRIMARY KEY,record_json TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS browser_proxy_tests(
           sequence INTEGER PRIMARY KEY AUTOINCREMENT,
           proxy_id TEXT NOT NULL REFERENCES browser_proxy_library(id) ON DELETE CASCADE,
           record_json TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS browser_proxy_tests_history ON browser_proxy_tests(proxy_id,sequence);
         CREATE TABLE IF NOT EXISTS browser_proxy_rotation(
           proxy_id TEXT PRIMARY KEY REFERENCES browser_proxy_library(id) ON DELETE CASCADE,
           url TEXT NOT NULL
         );
         CREATE TRIGGER IF NOT EXISTS profile_proxy_reference_insert BEFORE INSERT ON profile_records
           WHEN json_extract(NEW.record_json,'$.proxy_id') IS NOT NULL AND NOT EXISTS(
             SELECT 1 FROM browser_proxy_library WHERE id=json_extract(NEW.record_json,'$.proxy_id')
           ) BEGIN SELECT RAISE(ABORT,'bound proxy is missing'); END;
         CREATE TRIGGER IF NOT EXISTS profile_proxy_reference_update BEFORE UPDATE OF record_json ON profile_records
           WHEN json_extract(NEW.record_json,'$.proxy_id') IS NOT NULL AND NOT EXISTS(
             SELECT 1 FROM browser_proxy_library WHERE id=json_extract(NEW.record_json,'$.proxy_id')
           ) BEGIN SELECT RAISE(ABORT,'bound proxy is missing'); END;
         CREATE TRIGGER IF NOT EXISTS operation_proxy_reference_insert BEFORE INSERT ON browser_operations
           WHEN json_extract(NEW.record_json,'$.payload.record.proxy_id') IS NOT NULL AND NOT EXISTS(
             SELECT 1 FROM browser_proxy_library WHERE id=json_extract(NEW.record_json,'$.payload.record.proxy_id')
           ) BEGIN SELECT RAISE(ABORT,'bound proxy is missing'); END;
         CREATE TRIGGER IF NOT EXISTS operation_proxy_reference_update BEFORE UPDATE ON browser_operations
           WHEN NEW.phase NOT IN('committed','cancelled','failed')
             AND json_extract(NEW.record_json,'$.payload.record.proxy_id') IS NOT NULL AND NOT EXISTS(
               SELECT 1 FROM browser_proxy_library WHERE id=json_extract(NEW.record_json,'$.payload.record.proxy_id')
             ) BEGIN SELECT RAISE(ABORT,'bound proxy is missing'); END;
         CREATE TRIGGER IF NOT EXISTS browser_proxy_reference_delete BEFORE DELETE ON browser_proxy_library
           WHEN EXISTS(SELECT 1 FROM profile_records WHERE json_extract(record_json,'$.proxy_id')=OLD.id)
             OR EXISTS(SELECT 1 FROM profile_secret_refs WHERE kind='proxy' AND ref_id=OLD.id)
             OR EXISTS(SELECT 1 FROM browser_operations WHERE phase NOT IN('committed','failed','cancelled')
               AND (json_extract(record_json,'$.payload.record.proxy_id')=OLD.id
                 OR json_extract(record_json,'$.payload.previous.proxy_id')=OLD.id))
           BEGIN SELECT RAISE(ABORT,'proxy is referenced'); END;",
    )
    .map_err(|_| "无法初始化全局代理库")?;
    super::workbench_tags::ensure_schema(&mut db)?;
    super::workbench_trash::ensure_schema(&mut db)?;
    super::shardbrowser_extensions::ensure_schema(&mut db)?;
    super::shardbrowser_bookmarks::ensure_schema(&mut db)?;
    ensure_scope_triggers(&mut db)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
            .map_err(|_| "无法设置数据库权限")?;
        for suffix in ["-wal", "-shm"] {
            let mut sidecar = path.as_os_str().to_os_string();
            sidecar.push(suffix);
            match std::fs::set_permissions(
                Path::new(&sidecar),
                std::fs::Permissions::from_mode(0o600),
            ) {
                Ok(()) => {}
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => {}
            }
        }
    }
    record_initialized_database(path, &db);
    Ok(db)
}

fn ensure_profile_protection(db: &mut Connection) -> Result<(), String> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS profile_secrets(
           profile_id TEXT PRIMARY KEY,
           sealed_json TEXT NOT NULL,
           updated_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS profile_secret_refs(
           profile_id TEXT NOT NULL REFERENCES profile_records(id) ON DELETE CASCADE,
           kind TEXT NOT NULL,
           ref_id TEXT NOT NULL,
           PRIMARY KEY(profile_id, kind, ref_id)
         );
         CREATE INDEX IF NOT EXISTS idx_profile_secret_refs_lookup
           ON profile_secret_refs(kind, ref_id);
         CREATE TABLE IF NOT EXISTS profile_templates(
           id TEXT PRIMARY KEY,
           connection_id TEXT NOT NULL,
           name TEXT NOT NULL,
           is_default INTEGER NOT NULL DEFAULT 0,
           record_json TEXT NOT NULL,
           updated_at INTEGER NOT NULL
         );
         CREATE UNIQUE INDEX IF NOT EXISTS profile_template_name
           ON profile_templates(connection_id,name COLLATE NOCASE);
         CREATE UNIQUE INDEX IF NOT EXISTS profile_template_default
           ON profile_templates(connection_id) WHERE is_default=1;
         CREATE TABLE IF NOT EXISTS workbench_settings(
           id INTEGER PRIMARY KEY CHECK(id=1),
           record_json TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS profile_activity(
           profile_id TEXT PRIMARY KEY REFERENCES profile_records(id) ON DELETE CASCADE,
           launches INTEGER NOT NULL DEFAULT 0,
           total_ms INTEGER NOT NULL DEFAULT 0,
           running_since INTEGER,
           last_running INTEGER
         );",
    )
    .map_err(|_| "无法初始化 Profile 密封与模板数据".into())
}

/// Refresh the scope triggers in existing 0.2 databases. Connections store
/// providers as JSON strings, while Folders store plain provider IDs. Profile
/// triggers read the binding from `record_json` before generated columns are populated.
fn ensure_scope_triggers(db: &mut Connection) -> Result<(), String> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "无法更新 Folder 作用域校验")?;
    tx.execute_batch(
        "DROP TRIGGER IF EXISTS group_connection_scope_insert;
         DROP TRIGGER IF EXISTS window_group_scope_insert;
         DROP TRIGGER IF EXISTS window_group_scope_update;
         DROP TRIGGER IF EXISTS browser_proxy_reference_delete;
         DROP TRIGGER IF EXISTS shardbrowser_profile_extensions_insert;
         DROP TRIGGER IF EXISTS shardbrowser_profile_extensions_update;
         DROP TRIGGER IF EXISTS shardbrowser_extension_delete_referenced;
         DROP TRIGGER IF EXISTS browser_profile_extensions_insert;
         DROP TRIGGER IF EXISTS browser_profile_extensions_update;
         DROP TRIGGER IF EXISTS browser_extension_delete_referenced;
         DROP TRIGGER IF EXISTS browser_profile_tags_insert;
         DROP TRIGGER IF EXISTS browser_profile_tags_update;
         DROP TRIGGER IF EXISTS browser_operation_tags_insert;
         DROP TRIGGER IF EXISTS browser_operation_tags_update;
         CREATE TRIGGER group_connection_scope_insert BEFORE INSERT ON groups
           WHEN NOT EXISTS(SELECT 1 FROM browser_connections WHERE id=NEW.connection_id AND provider=json_quote(NEW.provider_id))
           BEGIN SELECT RAISE(ABORT,'folder provider does not match connection'); END;
         CREATE TRIGGER window_group_scope_insert BEFORE INSERT ON profile_records
           WHEN NEW.group_id IS NOT NULL AND NOT EXISTS(
             SELECT 1 FROM groups WHERE id=NEW.group_id
               AND provider_id=json_extract(NEW.record_json,'$.binding.provider_id')
               AND connection_id=json_extract(NEW.record_json,'$.binding.connection_id')
           ) BEGIN SELECT RAISE(ABORT,'window group belongs to a different workspace'); END;
         CREATE TRIGGER window_group_scope_update BEFORE UPDATE OF group_id,record_json ON profile_records
           WHEN NEW.group_id IS NOT NULL AND NOT EXISTS(
             SELECT 1 FROM groups WHERE id=NEW.group_id
               AND provider_id=json_extract(NEW.record_json,'$.binding.provider_id')
               AND connection_id=json_extract(NEW.record_json,'$.binding.connection_id')
           ) BEGIN SELECT RAISE(ABORT,'window group belongs to a different workspace'); END;
         CREATE TRIGGER browser_proxy_reference_delete BEFORE DELETE ON browser_proxy_library
           WHEN EXISTS(SELECT 1 FROM profile_records WHERE json_extract(record_json,'$.proxy_id')=OLD.id)
             OR EXISTS(SELECT 1 FROM profile_secret_refs WHERE kind='proxy' AND ref_id=OLD.id)
             OR EXISTS(SELECT 1 FROM browser_operations WHERE phase NOT IN('committed','failed','cancelled')
               AND (json_extract(record_json,'$.payload.record.proxy_id')=OLD.id
                 OR json_extract(record_json,'$.payload.previous.proxy_id')=OLD.id))
           BEGIN SELECT RAISE(ABORT,'proxy is referenced'); END;
         CREATE TRIGGER browser_profile_extensions_insert
         BEFORE INSERT ON profile_records
         BEGIN
           SELECT CASE
             WHEN json_type(NEW.record_json,'$.extension_ids') IS NOT NULL
               AND json_type(NEW.record_json,'$.extension_ids') NOT IN ('null','array')
             THEN RAISE(ABORT,'invalid browser extension selection')
             WHEN json_type(NEW.record_json,'$.extension_ids')='array'
               AND json_array_length(NEW.record_json,'$.extension_ids') > 0
               AND (
                 json_extract(NEW.record_json,'$.binding.provider_id') NOT IN ('shardbrowser','cloakbrowser','aliasmode')
                 OR (
                   json_extract(NEW.record_json,'$.binding.provider_id')='aliasmode'
                   AND json_extract(NEW.record_json,'$.settings.aliasEngine')='firefox'
                 )
               )
             THEN RAISE(ABORT,'invalid browser extension selection')
             WHEN EXISTS(
               SELECT 1
               FROM json_each(
                 CASE WHEN json_type(NEW.record_json,'$.extension_ids')='array'
                   THEN json_extract(NEW.record_json,'$.extension_ids')
                   ELSE '[]'
                 END
               ) AS selected
               WHERE selected.type <> 'text'
                 OR NOT EXISTS(
                   SELECT 1 FROM browser_extensions AS library
                   WHERE library.id=selected.value
                 )
             )
             THEN RAISE(ABORT,'invalid browser extension selection')
             WHEN json_type(NEW.record_json,'$.settings.shardbrowser._meta.extensions') IS NOT NULL
               AND json_type(NEW.record_json,'$.settings.shardbrowser._meta.extensions') NOT IN ('null','array')
             THEN RAISE(ABORT,'invalid ShardBrowser extension selection')
             WHEN json_type(NEW.record_json,'$.settings.shardbrowser._meta.extensions')='array'
               AND json_array_length(NEW.record_json,'$.settings.shardbrowser._meta.extensions') > 0
               AND json_extract(NEW.record_json,'$.binding.provider_id') <> 'shardbrowser'
             THEN RAISE(ABORT,'invalid ShardBrowser extension selection')
             WHEN EXISTS(
               SELECT 1
               FROM json_each(
                 CASE WHEN json_type(NEW.record_json,'$.settings.shardbrowser._meta.extensions')='array'
                   THEN json_extract(NEW.record_json,'$.settings.shardbrowser._meta.extensions')
                   ELSE '[]'
                 END
               ) AS selected
               WHERE selected.type <> 'text'
                 OR NOT EXISTS(
                   SELECT 1 FROM browser_extensions AS library
                   WHERE library.id=selected.value
                 )
             )
             THEN RAISE(ABORT,'invalid ShardBrowser extension selection')
           END;
         END;
         CREATE TRIGGER browser_profile_extensions_update
         BEFORE UPDATE OF record_json ON profile_records
         BEGIN
           SELECT CASE
             WHEN json_type(NEW.record_json,'$.extension_ids') IS NOT NULL
               AND json_type(NEW.record_json,'$.extension_ids') NOT IN ('null','array')
             THEN RAISE(ABORT,'invalid browser extension selection')
             WHEN json_type(NEW.record_json,'$.extension_ids')='array'
               AND json_array_length(NEW.record_json,'$.extension_ids') > 0
               AND (
                 json_extract(NEW.record_json,'$.binding.provider_id') NOT IN ('shardbrowser','cloakbrowser','aliasmode')
                 OR (
                   json_extract(NEW.record_json,'$.binding.provider_id')='aliasmode'
                   AND json_extract(NEW.record_json,'$.settings.aliasEngine')='firefox'
                 )
               )
             THEN RAISE(ABORT,'invalid browser extension selection')
             WHEN EXISTS(
               SELECT 1
               FROM json_each(
                 CASE WHEN json_type(NEW.record_json,'$.extension_ids')='array'
                   THEN json_extract(NEW.record_json,'$.extension_ids')
                   ELSE '[]'
                 END
               ) AS selected
               WHERE selected.type <> 'text'
                 OR NOT EXISTS(
                   SELECT 1 FROM browser_extensions AS library
                   WHERE library.id=selected.value
                 )
             )
             THEN RAISE(ABORT,'invalid browser extension selection')
             WHEN json_type(NEW.record_json,'$.settings.shardbrowser._meta.extensions') IS NOT NULL
               AND json_type(NEW.record_json,'$.settings.shardbrowser._meta.extensions') NOT IN ('null','array')
             THEN RAISE(ABORT,'invalid ShardBrowser extension selection')
             WHEN json_type(NEW.record_json,'$.settings.shardbrowser._meta.extensions')='array'
               AND json_array_length(NEW.record_json,'$.settings.shardbrowser._meta.extensions') > 0
               AND json_extract(NEW.record_json,'$.binding.provider_id') <> 'shardbrowser'
             THEN RAISE(ABORT,'invalid ShardBrowser extension selection')
             WHEN EXISTS(
               SELECT 1
               FROM json_each(
                 CASE WHEN json_type(NEW.record_json,'$.settings.shardbrowser._meta.extensions')='array'
                   THEN json_extract(NEW.record_json,'$.settings.shardbrowser._meta.extensions')
                   ELSE '[]'
                 END
               ) AS selected
               WHERE selected.type <> 'text'
                 OR NOT EXISTS(
                   SELECT 1 FROM browser_extensions AS library
                   WHERE library.id=selected.value
                 )
             )
             THEN RAISE(ABORT,'invalid ShardBrowser extension selection')
           END;
         END;
         CREATE TRIGGER browser_extension_delete_referenced
         BEFORE DELETE ON browser_extensions
         WHEN EXISTS(
           SELECT 1 FROM profile_records AS profile,
             json_each(
               CASE WHEN json_type(profile.record_json,'$.extension_ids')='array'
                 THEN json_extract(profile.record_json,'$.extension_ids')
                 ELSE '[]'
               END
             ) AS selected
           WHERE selected.value=OLD.id
         )
           OR EXISTS(
             SELECT 1 FROM profile_records AS profile,
               json_each(
                 CASE WHEN json_type(profile.record_json,'$.settings.shardbrowser._meta.extensions')='array'
                   THEN json_extract(profile.record_json,'$.settings.shardbrowser._meta.extensions')
                   ELSE '[]'
                 END
               ) AS selected
             WHERE selected.value=OLD.id
           )
           OR EXISTS(
             SELECT 1 FROM profile_secret_refs AS secret_ref
             WHERE secret_ref.kind='extension'
               AND secret_ref.ref_id=OLD.id
           )
           OR EXISTS(
             SELECT 1 FROM browser_operations AS operation,
               json_each(
                 CASE WHEN json_type(operation.record_json,'$.payload.record.extension_ids')='array'
                   THEN json_extract(operation.record_json,'$.payload.record.extension_ids')
                   ELSE '[]'
                 END
               ) AS selected
             WHERE operation.phase NOT IN('committed','failed','cancelled')
               AND selected.value=OLD.id
           )
           OR EXISTS(
             SELECT 1 FROM browser_operations AS operation,
               json_each(
                 CASE WHEN json_type(operation.record_json,'$.payload.previous.extension_ids')='array'
                   THEN json_extract(operation.record_json,'$.payload.previous.extension_ids')
                   ELSE '[]'
                 END
               ) AS selected
             WHERE operation.phase NOT IN('committed','failed','cancelled')
               AND selected.value=OLD.id
           )
           OR EXISTS(
             SELECT 1 FROM browser_operations AS operation,
               json_each(
                 CASE WHEN json_type(operation.record_json,'$.payload.record.settings.shardbrowser._meta.extensions')='array'
                   THEN json_extract(operation.record_json,'$.payload.record.settings.shardbrowser._meta.extensions')
                   ELSE '[]'
                 END
               ) AS selected
             WHERE operation.phase NOT IN('committed','failed','cancelled')
               AND selected.value=OLD.id
           )
           OR EXISTS(
             SELECT 1 FROM browser_operations AS operation,
               json_each(
                 CASE WHEN json_type(operation.record_json,'$.payload.previous.settings.shardbrowser._meta.extensions')='array'
                   THEN json_extract(operation.record_json,'$.payload.previous.settings.shardbrowser._meta.extensions')
                   ELSE '[]'
                 END
               ) AS selected
             WHERE operation.phase NOT IN('committed','failed','cancelled')
               AND selected.value=OLD.id
           )
         BEGIN SELECT RAISE(ABORT,'extension is referenced'); END;
         CREATE TRIGGER browser_profile_tags_insert AFTER INSERT ON profile_records
         BEGIN
           SELECT CASE
             WHEN json_type(NEW.record_json,'$.tag_ids') IS NOT NULL
               AND json_type(NEW.record_json,'$.tag_ids') NOT IN ('null','array')
             THEN RAISE(ABORT,'tag ids must be an array')
             WHEN (json_type(NEW.record_json,'$.tag_ids') IS NULL OR json_type(NEW.record_json,'$.tag_ids')='null')
               AND json_type(NEW.record_json,'$.settings.shardbrowser._meta.raccoon_tag_ids') IS NOT NULL
               AND json_type(NEW.record_json,'$.settings.shardbrowser._meta.raccoon_tag_ids') NOT IN ('null','array')
             THEN RAISE(ABORT,'tag ids must be an array')
           END;
           SELECT CASE WHEN EXISTS(
             SELECT 1 FROM json_each(COALESCE(
               CASE WHEN json_type(NEW.record_json,'$.tag_ids')='array' THEN json_extract(NEW.record_json,'$.tag_ids') END,
               CASE WHEN json_type(NEW.record_json,'$.settings.shardbrowser._meta.raccoon_tag_ids')='array' THEN json_extract(NEW.record_json,'$.settings.shardbrowser._meta.raccoon_tag_ids') END,
               '[]'
             )) AS given
             WHERE given.type != 'text' OR NOT EXISTS(
               SELECT 1 FROM browser_tags WHERE connection_id=NEW.connection_id AND id=given.value
             )
           ) THEN RAISE(ABORT,'tag belongs to a different workspace or is missing') END;
           DELETE FROM browser_profile_tags WHERE profile_id=NEW.id;
           INSERT INTO browser_profile_tags(connection_id,profile_id,tag_id,position)
             SELECT NEW.connection_id,NEW.id,value,MIN(CAST(key AS INTEGER))
             FROM json_each(COALESCE(
               CASE WHEN json_type(NEW.record_json,'$.tag_ids')='array' THEN json_extract(NEW.record_json,'$.tag_ids') END,
               CASE WHEN json_type(NEW.record_json,'$.settings.shardbrowser._meta.raccoon_tag_ids')='array' THEN json_extract(NEW.record_json,'$.settings.shardbrowser._meta.raccoon_tag_ids') END,
               '[]'
             )) GROUP BY value;
         END;
         CREATE TRIGGER browser_profile_tags_update AFTER UPDATE OF record_json ON profile_records
           WHEN COALESCE(json_extract(OLD.record_json,'$.tag_ids'), json_extract(OLD.record_json,'$.settings.shardbrowser._meta.raccoon_tag_ids'))
             IS NOT COALESCE(json_extract(NEW.record_json,'$.tag_ids'), json_extract(NEW.record_json,'$.settings.shardbrowser._meta.raccoon_tag_ids'))
             OR json_type(NEW.record_json,'$.tag_ids') NOT IN ('null','array')
         BEGIN
           SELECT CASE
             WHEN json_type(NEW.record_json,'$.tag_ids') IS NOT NULL
               AND json_type(NEW.record_json,'$.tag_ids') NOT IN ('null','array')
             THEN RAISE(ABORT,'tag ids must be an array')
             WHEN (json_type(NEW.record_json,'$.tag_ids') IS NULL OR json_type(NEW.record_json,'$.tag_ids')='null')
               AND json_type(NEW.record_json,'$.settings.shardbrowser._meta.raccoon_tag_ids') IS NOT NULL
               AND json_type(NEW.record_json,'$.settings.shardbrowser._meta.raccoon_tag_ids') NOT IN ('null','array')
             THEN RAISE(ABORT,'tag ids must be an array')
           END;
           SELECT CASE WHEN EXISTS(
             SELECT 1 FROM json_each(COALESCE(
               CASE WHEN json_type(NEW.record_json,'$.tag_ids')='array' THEN json_extract(NEW.record_json,'$.tag_ids') END,
               CASE WHEN json_type(NEW.record_json,'$.settings.shardbrowser._meta.raccoon_tag_ids')='array' THEN json_extract(NEW.record_json,'$.settings.shardbrowser._meta.raccoon_tag_ids') END,
               '[]'
             )) AS given
             WHERE given.type != 'text' OR NOT EXISTS(
               SELECT 1 FROM browser_tags WHERE connection_id=NEW.connection_id AND id=given.value
             )
           ) THEN RAISE(ABORT,'tag belongs to a different workspace or is missing') END;
           DELETE FROM browser_profile_tags WHERE profile_id=NEW.id;
           INSERT INTO browser_profile_tags(connection_id,profile_id,tag_id,position)
             SELECT NEW.connection_id,NEW.id,value,MIN(CAST(key AS INTEGER))
             FROM json_each(COALESCE(
               CASE WHEN json_type(NEW.record_json,'$.tag_ids')='array' THEN json_extract(NEW.record_json,'$.tag_ids') END,
               CASE WHEN json_type(NEW.record_json,'$.settings.shardbrowser._meta.raccoon_tag_ids')='array' THEN json_extract(NEW.record_json,'$.settings.shardbrowser._meta.raccoon_tag_ids') END,
               '[]'
             )) GROUP BY value;
         END;
         CREATE TRIGGER browser_operation_tags_insert BEFORE INSERT ON browser_operations
           WHEN NEW.phase NOT IN('committed','cancelled','failed')
         BEGIN
           SELECT CASE WHEN EXISTS(
             SELECT 1 FROM json_tree(NEW.record_json,'$.payload') AS field
             WHERE field.key IN('tag_ids','tagIds','raccoon_tag_ids') AND field.type!='null' AND (field.type!='array' OR EXISTS(
               SELECT 1 FROM json_each(field.value) AS given
               WHERE given.type!='text' OR NOT EXISTS(
                 SELECT 1 FROM browser_tags WHERE connection_id=NEW.connection_id AND id=given.value
               )
             ))
           ) THEN RAISE(ABORT,'operation tag belongs to a different workspace or is missing') END;
         END;
         CREATE TRIGGER browser_operation_tags_update BEFORE UPDATE ON browser_operations
           WHEN NEW.phase NOT IN('committed','cancelled','failed')
         BEGIN
           SELECT CASE WHEN EXISTS(
             SELECT 1 FROM json_tree(NEW.record_json,'$.payload') AS field
             WHERE field.key IN('tag_ids','tagIds','raccoon_tag_ids') AND field.type!='null' AND (field.type!='array' OR EXISTS(
               SELECT 1 FROM json_each(field.value) AS given
               WHERE given.type!='text' OR NOT EXISTS(
                 SELECT 1 FROM browser_tags WHERE connection_id=NEW.connection_id AND id=given.value
               )
             ))
           ) THEN RAISE(ABORT,'operation tag belongs to a different workspace or is missing') END;
         END;",
    )
    .map_err(|_| "无法更新 Folder 作用域校验")?;
    tx.commit().map_err(|_| "无法保存 Folder 作用域校验".into())
}

/// Add optional Folder presentation to existing 0.2 workspaces in one transaction.
fn ensure_folder_appearance(db: &mut Connection) -> Result<(), String> {
    let present: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info('groups') WHERE name IN('color','icon')",
            [],
            |row| row.get(0),
        )
        .map_err(|_| "无法读取 Folder 字段")?;
    if present == 2 {
        return Ok(());
    }
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "无法更新 Folder 外观字段")?;
    let columns = {
        let mut query = tx
            .prepare("PRAGMA table_info(groups)")
            .map_err(|_| "无法读取 Folder 字段")?;
        query
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|_| "无法读取 Folder 字段")?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| "无法读取 Folder 字段")?
    };
    if !columns.iter().any(|column| column == "color") {
        tx.execute_batch("ALTER TABLE groups ADD COLUMN color TEXT DEFAULT NULL CHECK(color IS NULL OR color IN('blue','violet','magenta','red','orange','yellow','green','sky'));")
            .map_err(|_| "无法添加 Folder 颜色字段")?;
    }
    if !columns.iter().any(|column| column == "icon") {
        tx.execute_batch("ALTER TABLE groups ADD COLUMN icon TEXT NOT NULL DEFAULT 'folder' CHECK(icon IN('folder','briefcase','cart','megaphone','people','globe','star','code','game','wallet','mail','rocket'));")
            .map_err(|_| "无法添加 Folder 图标字段")?;
    }
    tx.commit().map_err(|_| "无法保存 Folder 外观字段".into())
}

fn ensure_folder_provider_group(db: &mut Connection) -> Result<(), String> {
    let present: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info('groups') WHERE name='provider_group_id'",
            [],
            |row| row.get(0),
        )
        .map_err(|_| "无法读取 Folder 远端分组字段")?;
    if present == 1 {
        db.execute_batch(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_groups_provider_group
             ON groups(connection_id, provider_group_id)
             WHERE provider_group_id IS NOT NULL;",
        )
        .map_err(|_| "无法创建 Folder 远端分组索引")?;
        return Ok(());
    }
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "无法更新 Folder 远端分组字段")?;
    let has_column: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info('groups') WHERE name='provider_group_id'",
            [],
            |row| row.get(0),
        )
        .map_err(|_| "无法读取 Folder 远端分组字段")?;
    if has_column == 0 {
        tx.execute_batch("ALTER TABLE groups ADD COLUMN provider_group_id TEXT DEFAULT NULL;")
            .map_err(|_| "无法添加 Folder 远端分组字段")?;
    }
    tx.execute_batch(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_groups_provider_group
         ON groups(connection_id, provider_group_id)
         WHERE provider_group_id IS NOT NULL;",
    )
    .map_err(|_| "无法创建 Folder 远端分组索引")?;
    tx.commit()
        .map_err(|_| "无法保存 Folder 远端分组字段".into())
}

fn initialize_database(db: &mut Connection) -> Result<(), String> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "无法开始初始化数据库")?;
    tx.execute_batch(
        "CREATE TABLE browser_schema(version INTEGER NOT NULL);
         CREATE TABLE browser_connections(id TEXT PRIMARY KEY,provider TEXT NOT NULL,enabled INTEGER NOT NULL,record_json TEXT NOT NULL);
         CREATE UNIQUE INDEX one_active_browser_connection ON browser_connections(provider) WHERE enabled=1;
         CREATE TABLE groups(
           id TEXT PRIMARY KEY,provider_id TEXT NOT NULL,connection_id TEXT NOT NULL,
           name TEXT NOT NULL,note TEXT NOT NULL DEFAULT '',
           color TEXT DEFAULT NULL CHECK(color IS NULL OR color IN('blue','violet','magenta','red','orange','yellow','green','sky')),
           icon TEXT NOT NULL DEFAULT 'folder' CHECK(icon IN('folder','briefcase','cart','megaphone','people','globe','star','code','game','wallet','mail','rocket')),
           provider_group_id TEXT DEFAULT NULL,
           FOREIGN KEY(connection_id) REFERENCES browser_connections(id)
         );
         CREATE INDEX idx_group_connection ON groups(connection_id);
         CREATE UNIQUE INDEX idx_groups_provider_group ON groups(connection_id,provider_group_id) WHERE provider_group_id IS NOT NULL;
         CREATE TRIGGER group_connection_scope_insert BEFORE INSERT ON groups
           WHEN NOT EXISTS(SELECT 1 FROM browser_connections WHERE id=NEW.connection_id AND provider=json_quote(NEW.provider_id))
           BEGIN SELECT RAISE(ABORT,'folder provider does not match connection'); END;
         CREATE TRIGGER group_binding_immutable BEFORE UPDATE OF id,provider_id,connection_id ON groups
           WHEN NEW.id IS NOT OLD.id OR NEW.provider_id IS NOT OLD.provider_id OR NEW.connection_id IS NOT OLD.connection_id
           BEGIN SELECT RAISE(ABORT,'folder binding is immutable'); END;
         CREATE TABLE profile_records(
           id TEXT PRIMARY KEY,record_json TEXT NOT NULL,
           group_id TEXT REFERENCES groups(id) ON DELETE SET NULL,
           connection_id TEXT GENERATED ALWAYS AS(json_extract(record_json,'$.binding.connection_id')) VIRTUAL,
           provider_id TEXT GENERATED ALWAYS AS(json_extract(record_json,'$.binding.provider_id')) VIRTUAL,
           provider_profile_id TEXT GENERATED ALWAYS AS(json_extract(record_json,'$.binding.profile_id')) VIRTUAL,
           sort_order INTEGER GENERATED ALWAYS AS(json_extract(record_json,'$.sort_order')) VIRTUAL
         );
         CREATE INDEX idx_profile_group ON profile_records(group_id);
         CREATE UNIQUE INDEX browser_window_binding ON profile_records(connection_id,provider_profile_id);
         CREATE TRIGGER window_group_scope_insert BEFORE INSERT ON profile_records
           WHEN NEW.group_id IS NOT NULL AND NOT EXISTS(
             SELECT 1 FROM groups WHERE id=NEW.group_id
               AND provider_id=json_extract(NEW.record_json,'$.binding.provider_id')
               AND connection_id=json_extract(NEW.record_json,'$.binding.connection_id')
           ) BEGIN SELECT RAISE(ABORT,'window group belongs to a different workspace'); END;
         CREATE TRIGGER window_group_scope_update BEFORE UPDATE OF group_id,record_json ON profile_records
           WHEN NEW.group_id IS NOT NULL AND NOT EXISTS(
             SELECT 1 FROM groups WHERE id=NEW.group_id
               AND provider_id=json_extract(NEW.record_json,'$.binding.provider_id')
               AND connection_id=json_extract(NEW.record_json,'$.binding.connection_id')
           ) BEGIN SELECT RAISE(ABORT,'window group belongs to a different workspace'); END;
         CREATE TABLE browser_operations(id TEXT PRIMARY KEY,window_id TEXT NOT NULL,connection_id TEXT NOT NULL,kind TEXT NOT NULL,phase TEXT NOT NULL,record_json TEXT NOT NULL);
         CREATE TABLE browser_session_observations(window_id TEXT PRIMARY KEY,record_json TEXT NOT NULL);
         CREATE TABLE browser_sequences(name TEXT PRIMARY KEY,value INTEGER NOT NULL);",
    )
    .map_err(|_| "无法创建 0.2 数据结构")?;
    tx.execute(
        "INSERT INTO browser_sequences(name,value) VALUES(?1,0)",
        [WINDOW_SORT_SEQUENCE],
    )
    .map_err(|_| "无法初始化窗口排序数据")?;
    tx.execute(
        "INSERT INTO browser_schema(version) VALUES(?1)",
        params![DATABASE_VERSION],
    )
    .map_err(|_| "无法写入数据库版本")?;
    tx.commit().map_err(|_| "无法提交 0.2 数据结构".into())
}
