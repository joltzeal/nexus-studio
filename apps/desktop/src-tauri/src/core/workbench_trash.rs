use super::{
    browser::provider::{BrowserError, BrowserProviderId, BrowserResult},
    database::open_database,
    window_service::WindowService,
    window_store::now_seconds,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Serialize;
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::State;

/// ShardBrowser's Trash is a safety window, not a second Profile library.
/// Other Providers keep their own lifecycle; Raccoon does not auto-expire them.
pub(crate) const SHARDBROWSER_RETENTION_SECONDS: i64 = 7 * 24 * 60 * 60;

/// ShardBrowser caches are reproducible. Cookie jars, logins, local storage
/// and IndexedDB stay beside them. Paths are relative to one Profile directory.
const CACHE_DIRECTORIES: &[&str] = &[
    "Cache",
    "Code Cache",
    "GPUCache",
    "DawnGraphiteCache",
    "DawnWebGPUCache",
    "ShaderCache",
    "GraphiteDawnCache",
    "GrShaderCache",
    "GPUPersistentCache",
    "Media Cache",
    "Default/Cache",
    "Default/Code Cache",
    "Default/GPUCache",
    "Default/DawnGraphiteCache",
    "Default/DawnWebGPUCache",
    "Default/ShaderCache",
    "Default/GraphiteDawnCache",
    "Default/GrShaderCache",
    "Default/GPUPersistentCache",
    "Default/Media Cache",
    "Default/Shared Dictionary",
    "Default/Service Worker/CacheStorage",
    "Default/Service Worker/ScriptCache",
];

#[derive(Serialize)]
pub struct TrashEntry {
    id: String,
    name: String,
    folder: String,
    deleted_at: i64,
    /// Seven days after `deleted_at` for ShardBrowser only; the startup/list
    /// sweep then removes the provider environment, plugin bindings and local
    /// Profile directory. Other Providers return `null` and stay until an
    /// explicit permanent delete.
    expires_at: Option<i64>,
    /// Bounded on-disk directory byte count for Raccoon-managed Providers;
    /// `null` for external vendor Profiles, missing directories, or trees
    /// exceeding the scan cap.
    size_bytes: Option<u64>,
}

#[derive(Serialize)]
pub struct RestoredProfile {
    id: String,
    name: String,
}

fn storage(_: impl std::fmt::Display) -> BrowserError {
    BrowserError::new("storage_failed", "无法读写回收站，请重新读取结果")
}

pub(crate) fn ensure_schema(db: &mut Connection) -> Result<(), String> {
    let installed: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='browser_profile_trash_immutable')",
        [], |row| row.get(0),
    ).map_err(|_| "无法读取回收站数据结构")?;
    if installed {
        return Ok(());
    }
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "无法初始化回收站数据结构")?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS browser_profile_trash(
           profile_id TEXT PRIMARY KEY REFERENCES profile_records(id) ON DELETE CASCADE,
           connection_id TEXT NOT NULL REFERENCES browser_connections(id),
           deleted_at INTEGER NOT NULL CHECK(deleted_at>=0)
         );
         CREATE INDEX IF NOT EXISTS browser_profile_trash_connection
           ON browser_profile_trash(connection_id,deleted_at);
         CREATE TRIGGER IF NOT EXISTS browser_profile_trash_scope BEFORE INSERT ON browser_profile_trash
           WHEN NOT EXISTS(SELECT 1 FROM profile_records WHERE id=NEW.profile_id AND connection_id=NEW.connection_id)
           BEGIN SELECT RAISE(ABORT,'trash profile belongs to a different workspace'); END;
         CREATE TRIGGER IF NOT EXISTS browser_profile_trash_immutable BEFORE UPDATE ON browser_profile_trash
           BEGIN SELECT RAISE(ABORT,'trash marker is immutable'); END;",
    )
    .map_err(|_| "无法初始化回收站数据结构")?;
    tx.commit().map_err(|_| "无法保存回收站数据结构".into())
}

pub(crate) fn is_trashed(path: &Path, id: &str) -> BrowserResult<bool> {
    open_database(path)
        .map_err(storage)?
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM browser_profile_trash WHERE profile_id=?1)",
            [id],
            |row| row.get(0),
        )
        .map_err(storage)
}

/// Filter the returned list after observation, retaining health/recovery for Trash records.
pub(crate) fn trashed_ids(
    path: &Path,
    connection_id: Option<&str>,
) -> BrowserResult<HashSet<String>> {
    let db = open_database(path).map_err(storage)?;
    let mut query = db
        .prepare(
            "SELECT profile_id FROM browser_profile_trash WHERE ?1 IS NULL OR connection_id=?1",
        )
        .map_err(storage)?;
    query
        .query_map([connection_id], |row| row.get(0))
        .map_err(storage)?
        .collect::<Result<_, _>>()
        .map_err(storage)
}

fn require_connection(db: &Connection, id: &str) -> BrowserResult<()> {
    let exists: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM browser_connections WHERE id=?1)",
            [id],
            |row| row.get(0),
        )
        .map_err(storage)?;
    if !exists {
        return Err(BrowserError::new(
            "connection_missing",
            "Workspace 接入不存在",
        ));
    }
    Ok(())
}

fn require_profile(db: &Connection, connection_id: &str, id: &str) -> BrowserResult<String> {
    db.query_row(
        "SELECT json_extract(record_json,'$.name') FROM profile_records WHERE id=?1 AND connection_id=?2",
        params![id, connection_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(storage)?
    .ok_or_else(|| BrowserError::new("scope_mismatch", "Profile 不存在或不属于当前 Workspace"))
}

fn retention_deadline(provider_id: &str, deleted_at: i64) -> Option<i64> {
    (provider_id == BrowserProviderId::ShardBrowser.as_str())
        .then(|| deleted_at.saturating_add(SHARDBROWSER_RETENTION_SECONDS))
}

/// Called under the WindowService Profile guard before preparing a permanent delete.
pub(crate) fn require_trashed(path: &Path, connection_id: &str, id: &str) -> BrowserResult<()> {
    let db = open_database(path).map_err(storage)?;
    require_profile(&db, connection_id, id)?;
    let exists: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM browser_profile_trash WHERE profile_id=?1 AND connection_id=?2)",
        params![id, connection_id], |row| row.get(0),
    ).map_err(storage)?;
    if !exists {
        return Err(BrowserError::new(
            "trash_missing",
            "Profile 已离开回收站，请刷新列表",
        ));
    }
    Ok(())
}

fn managed_trash_directory(profiles_root: &Path, provider_id: &str, id: &str) -> Option<PathBuf> {
    uuid::Uuid::parse_str(id).ok()?;
    match provider_id {
        "shardbrowser" => Some(profiles_root.join("shardbrowser").join(id)),
        "cloakbrowser" => Some(profiles_root.join(id)),
        "aliasmode" => Some(profiles_root.join("aliasmode").join(id)),
        "camoufox" => Some(profiles_root.join("camoufox").join(id)),
        // External vendors (AdsPower, BitBrowser, …) own their profile storage.
        _ => None,
    }
}

fn bounded_directory_size(root: &Path) -> Option<u64> {
    const MAX_SCAN_DEPTH: usize = 16;
    const MAX_SCAN_ENTRIES: usize = 25_000;

    let meta = fs::symlink_metadata(root).ok()?;
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return None;
    }

    let mut total_bytes: u64 = 0;
    let mut visited_entries: usize = 0;
    let mut stack = vec![(root.to_path_buf(), 0usize)];

    while let Some((dir, depth)) = stack.pop() {
        let entries = fs::read_dir(&dir).ok()?;
        for entry in entries {
            let entry = entry.ok()?;
            visited_entries += 1;
            if visited_entries > MAX_SCAN_ENTRIES {
                return None;
            }
            let ft = entry.file_type().ok()?;
            if ft.is_symlink() {
                continue;
            }
            if ft.is_file() {
                let len = entry.metadata().ok()?.len();
                total_bytes = total_bytes.saturating_add(len);
            } else if ft.is_dir() && depth < MAX_SCAN_DEPTH {
                stack.push((entry.path(), depth + 1));
            }
        }
    }

    Some(total_bytes)
}

fn read_trash_rows(
    database_path: &Path,
    connection_id: &str,
) -> BrowserResult<Vec<(TrashEntry, String)>> {
    let mut db = open_database(database_path).map_err(storage)?;
    let tx = db.transaction().map_err(storage)?;
    require_connection(&tx, connection_id)?;
    let mut query = tx
        .prepare(
            "SELECT p.id,json_extract(p.record_json,'$.name'),COALESCE(g.name,''),t.deleted_at,p.provider_id
         FROM browser_profile_trash t JOIN profile_records p ON p.id=t.profile_id
         LEFT JOIN groups g ON g.id=p.group_id AND g.connection_id=t.connection_id
         WHERE t.connection_id=?1 AND p.connection_id=?1 ORDER BY t.deleted_at DESC,p.id",
        )
        .map_err(storage)?;
    query
        .query_map([connection_id], |row| {
            let deleted_at = row.get::<_, i64>(3)?;
            let provider_id = row.get::<_, String>(4)?;
            Ok((
                TrashEntry {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    folder: row.get(2)?,
                    deleted_at,
                    expires_at: retention_deadline(&provider_id, deleted_at),
                    size_bytes: None,
                },
                provider_id,
            ))
        })
        .map_err(storage)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(storage)
}

pub(crate) fn list(service: &WindowService, connection_id: &str) -> BrowserResult<Vec<TrashEntry>> {
    purge_expired(service);
    let rows = read_trash_rows(&service.store.database_path(), connection_id)?;
    let profiles_root = service.store.root();
    Ok(rows
        .into_iter()
        .map(|(mut entry, provider_id)| {
            entry.size_bytes = managed_trash_directory(profiles_root, &provider_id, &entry.id)
                .as_deref()
                .and_then(bounded_directory_size);
            entry
        })
        .collect())
}

pub(crate) fn trash(
    service: &WindowService,
    connection_id: &str,
    ids: Vec<String>,
) -> BrowserResult<Vec<String>> {
    let ids = unique_ids(ids)?;
    {
        let db = open_database(&service.store.database_path()).map_err(storage)?;
        require_connection(&db, connection_id)?;
        for id in &ids {
            require_profile(&db, connection_id, id)?;
        }
    }
    // Reserves the entire batch and obtains fresh stopped observations while held.
    // Unknown, missing, running, Agent-owned and pending Profiles fail before writes.
    let _guard = service.lock_transfer(&ids).map_err(|_| {
        BrowserError::new(
            "profile_busy",
            "请确认所有 Profile 已停止且没有待核对操作，再移入回收站",
        )
    })?;
    let mut db = open_database(&service.store.database_path()).map_err(storage)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage)?;
    require_connection(&tx, connection_id)?;
    for id in &ids {
        require_profile(&tx, connection_id, id)?;
        let pending: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM browser_operations WHERE window_id=?1 AND phase NOT IN('committed','cancelled','failed'))",
            [id], |row| row.get(0),
        ).map_err(storage)?;
        if pending {
            return Err(BrowserError::new(
                "operation_pending",
                "Profile 操作仍待核对",
            ));
        }
        tx.execute(
            "INSERT INTO browser_profile_trash(profile_id,connection_id,deleted_at) VALUES(?1,?2,?3) ON CONFLICT(profile_id) DO NOTHING",
            params![id, connection_id, now_seconds()],
        ).map_err(storage)?;
    }
    tx.commit().map_err(storage)?;
    // The Trash marker is durable before any cache is removed. A cleanup
    // failure can leave regenerable files behind, never a half-trashed Profile.
    // Only ShardBrowser defines this cache-trimming Trash policy.
    for id in &ids {
        let record = service.store.get(id).map_err(storage)?;
        if let Err(error) = trim_profile_caches(service, &record) {
            eprintln!(
                "[raccoon] trash cache trim skipped for {}: {}",
                record.id, error
            );
        }
    }
    Ok(ids)
}

fn profile_directory(
    service: &WindowService,
    record: &super::window_store::WindowRecord,
) -> Option<PathBuf> {
    if record.binding.provider_id != BrowserProviderId::ShardBrowser {
        return None;
    }
    uuid::Uuid::parse_str(&record.id).ok()?;
    Some(service.store.root().join("shardbrowser").join(&record.id))
}

fn trim_profile_caches(
    service: &WindowService,
    record: &super::window_store::WindowRecord,
) -> std::io::Result<()> {
    let Some(directory) = profile_directory(service, record) else {
        return Ok(());
    };
    trim_cache_directories(&directory)
}

fn trim_cache_directories(directory: &Path) -> std::io::Result<()> {
    let metadata = match fs::symlink_metadata(directory) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Ok(());
    }
    for relative in CACHE_DIRECTORIES {
        let path = directory.join(relative);
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            continue;
        };
        if metadata.file_type().is_symlink() || metadata.is_file() {
            if let Err(error) = fs::remove_file(&path)
                && error.kind() != std::io::ErrorKind::NotFound
            {
                return Err(error);
            }
        } else if metadata.is_dir()
            && let Err(error) = fs::remove_dir_all(&path)
            && error.kind() != std::io::ErrorKind::NotFound
        {
            return Err(error);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shardbrowser_trash_retention_is_seven_days() {
        assert_eq!(SHARDBROWSER_RETENTION_SECONDS, 7 * 24 * 60 * 60);
    }

    #[test]
    fn trash_retention_is_shardbrowser_only() {
        assert_eq!(
            retention_deadline(BrowserProviderId::ShardBrowser.as_str(), 100),
            Some(100 + SHARDBROWSER_RETENTION_SECONDS)
        );
        for provider in [
            BrowserProviderId::AdsPower,
            BrowserProviderId::BitBrowser,
            BrowserProviderId::CloakBrowser,
            BrowserProviderId::AliasMode,
            BrowserProviderId::Camoufox,
        ] {
            assert_eq!(retention_deadline(provider.as_str(), 100), None);
        }
    }

    #[test]
    fn trash_cache_cleanup_keeps_session_and_login_data() {
        let root = tempfile::tempdir().unwrap();
        for relative in [
            "Cache/data_0",
            "Default/GPUCache/data_0",
            "Default/Code Cache/js/data",
            "Default/Service Worker/CacheStorage/hash/index",
            "Default/Shared Dictionary/dictionary",
        ] {
            let path = root.path().join(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, b"cache").unwrap();
        }
        for relative in [
            "Default/Cookies",
            "Default/Login Data",
            "Default/Local Storage/leveldb/data",
            "Default/IndexedDB/https.example.invalid/0/index",
            "profile.json",
            "fingerprint.json",
        ] {
            let path = root.path().join(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, b"keep").unwrap();
        }

        trim_cache_directories(root.path()).unwrap();

        for relative in [
            "Cache",
            "Default/GPUCache",
            "Default/Code Cache",
            "Default/Service Worker/CacheStorage",
            "Default/Shared Dictionary",
        ] {
            assert!(
                !root.path().join(relative).exists(),
                "{relative} was not removed"
            );
        }
        for relative in [
            "Default/Cookies",
            "Default/Login Data",
            "Default/Local Storage/leveldb/data",
            "Default/IndexedDB/https.example.invalid/0/index",
            "profile.json",
            "fingerprint.json",
        ] {
            assert!(
                root.path().join(relative).exists(),
                "{relative} was removed"
            );
        }
    }

    #[test]
    fn managed_trash_directory_maps_managed_providers_and_skips_external() {
        let root = Path::new("/tmp/raccoon-profiles");
        let id = "11111111-1111-4111-8111-111111111111";

        assert_eq!(
            managed_trash_directory(root, "shardbrowser", id),
            Some(root.join("shardbrowser").join(id))
        );
        assert_eq!(
            managed_trash_directory(root, "cloakbrowser", id),
            Some(root.join(id))
        );
        assert_eq!(
            managed_trash_directory(root, "aliasmode", id),
            Some(root.join("aliasmode").join(id))
        );
        for external in ["adspower", "bitbrowser", "unknown"] {
            assert_eq!(managed_trash_directory(root, external, id), None);
        }
        for invalid_id in ["", "not-a-uuid", "../escape"] {
            assert_eq!(
                managed_trash_directory(root, "shardbrowser", invalid_id),
                None
            );
        }
    }

    #[test]
    fn bounded_directory_size_counts_nested_files_and_skips_symlinks_or_missing() {
        let temp = tempfile::tempdir().unwrap();
        let missing = temp.path().join("missing");
        assert_eq!(bounded_directory_size(&missing), None);

        let plain_file = temp.path().join("plain.bin");
        fs::write(&plain_file, [0u8; 32]).unwrap();
        assert_eq!(bounded_directory_size(&plain_file), None);

        let profile = temp.path().join("profile");
        fs::create_dir_all(profile.join("Default/Local Storage/leveldb")).unwrap();
        fs::write(profile.join("profile.json"), [b'a'; 10]).unwrap();
        fs::write(profile.join("Default/Cookies"), [b'b'; 25]).unwrap();
        fs::write(
            profile.join("Default/Local Storage/leveldb/000003.log"),
            [b'c'; 40],
        )
        .unwrap();
        assert_eq!(bounded_directory_size(&profile), Some(75));

        #[cfg(unix)]
        {
            let outside_file = temp.path().join("outside.bin");
            fs::write(&outside_file, [0u8; 1024]).unwrap();
            let outside_dir = temp.path().join("outside_dir");
            fs::create_dir_all(&outside_dir).unwrap();
            fs::write(outside_dir.join("secret.bin"), [0u8; 2048]).unwrap();

            std::os::unix::fs::symlink(&outside_file, profile.join("linked_file")).unwrap();
            std::os::unix::fs::symlink(&outside_dir, profile.join("linked_dir")).unwrap();
            assert_eq!(bounded_directory_size(&profile), Some(75));

            let symlink_root = temp.path().join("symlink_root");
            std::os::unix::fs::symlink(&profile, &symlink_root).unwrap();
            assert_eq!(bounded_directory_size(&symlink_root), None);
        }

        #[cfg(windows)]
        {
            let outside_file = temp.path().join("outside.bin");
            fs::write(&outside_file, [0u8; 1024]).unwrap();
            if std::os::windows::fs::symlink_file(&outside_file, profile.join("linked_file"))
                .is_ok()
            {
                assert_eq!(bounded_directory_size(&profile), Some(75));
            }
        }
    }

    #[test]
    fn bounded_directory_size_decreases_after_trim_cache_directories() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir_all(root.path().join("Cache")).unwrap();
        fs::create_dir_all(root.path().join("Default/Code Cache/js")).unwrap();
        fs::write(root.path().join("Cache/data_0"), [0u8; 500]).unwrap();
        fs::write(root.path().join("Default/Code Cache/js/data"), [0u8; 300]).unwrap();
        fs::write(root.path().join("Default/Cookies"), [0u8; 64]).unwrap();
        fs::write(root.path().join("profile.json"), [0u8; 36]).unwrap();

        assert_eq!(bounded_directory_size(root.path()), Some(900));
        trim_cache_directories(root.path()).unwrap();
        assert_eq!(bounded_directory_size(root.path()), Some(100));
    }
}

fn expired_entries(service: &WindowService) -> BrowserResult<Vec<(String, String)>> {
    let db = open_database(&service.store.database_path()).map_err(storage)?;
    let cutoff = now_seconds().saturating_sub(SHARDBROWSER_RETENTION_SECONDS);
    let mut query = db
        .prepare(
            "SELECT t.profile_id,t.connection_id
             FROM browser_profile_trash t
             JOIN profile_records p ON p.id=t.profile_id
             WHERE p.provider_id=?1 AND t.deleted_at<=?2
             ORDER BY t.deleted_at,t.profile_id",
        )
        .map_err(storage)?;
    query
        .query_map(
            params![BrowserProviderId::ShardBrowser.as_str(), cutoff],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(storage)?
        .collect::<Result<_, _>>()
        .map_err(storage)
}

/// Expired entries are deleted through the full provider/plugin/database path.
/// A provider failure keeps both the Trash marker and its binding for retry.
pub(crate) fn purge_expired(service: &WindowService) -> usize {
    let Ok(entries) = expired_entries(service) else {
        return 0;
    };
    let mut removed = 0;
    for (id, connection_id) in entries {
        match service.delete_trashed_profile(&connection_id, &id) {
            Ok(()) => removed += 1,
            Err(error) => eprintln!(
                "[raccoon] expired trash profile {} was not purged: {}",
                id, error.message
            ),
        }
    }
    removed
}

pub(crate) fn restore(
    service: &WindowService,
    connection_id: &str,
    id: &str,
) -> BrowserResult<RestoredProfile> {
    service.with_profile_trash_access(id, || {
        let mut db = open_database(&service.store.database_path()).map_err(storage)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let name = require_profile(&tx, connection_id, id)?;
        // Idempotent after a lost response. The record and Folder/Tag relationships stay intact.
        tx.execute(
            "DELETE FROM browser_profile_trash WHERE profile_id=?1 AND connection_id=?2",
            params![id, connection_id],
        )
        .map_err(storage)?;
        tx.commit().map_err(storage)?;
        Ok(RestoredProfile {
            id: id.into(),
            name,
        })
    })
}

fn unique_ids(ids: Vec<String>) -> BrowserResult<Vec<String>> {
    if ids.len() > 10_000 || ids.iter().any(|id| uuid::Uuid::parse_str(id).is_err()) {
        return Err(BrowserError::new("invalid_config", "Profile ID 列表无效"));
    }
    let mut seen = HashSet::new();
    Ok(ids
        .into_iter()
        .filter(|id| seen.insert(id.clone()))
        .collect())
}

async fn run<T: Send + 'static>(
    job: impl FnOnce() -> BrowserResult<T> + Send + 'static,
) -> BrowserResult<T> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|_| {
            BrowserError::new("task_interrupted", "回收站操作中断，请重新读取并核对结果")
        })?
}

#[tauri::command]
pub async fn browser_trash_list(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
) -> BrowserResult<Vec<TrashEntry>> {
    let service = state.inner().clone();
    run(move || list(&service, &connection_id)).await
}

#[tauri::command]
pub async fn browser_profile_trash(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    ids: Vec<String>,
) -> BrowserResult<Vec<String>> {
    let service = state.inner().clone();
    run(move || trash(&service, &connection_id, ids)).await
}

#[tauri::command]
pub async fn browser_trash_restore(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    id: String,
) -> BrowserResult<RestoredProfile> {
    let service = state.inner().clone();
    run(move || restore(&service, &connection_id, &id)).await
}

#[tauri::command]
pub async fn browser_trash_purge(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    id: String,
) -> BrowserResult<()> {
    let service = state.inner().clone();
    run(move || service.delete_trashed_profile(&connection_id, &id)).await
}

#[tauri::command]
pub async fn browser_trash_empty(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    ids: Vec<String>,
) -> BrowserResult<usize> {
    let service = state.inner().clone();
    run(move || {
        let ids = unique_ids(ids)?;
        let db = open_database(&service.store.database_path()).map_err(storage)?;
        require_connection(&db, &connection_id)?;
        // Validate the whole confirmed snapshot before the first irreversible operation.
        for id in &ids {
            require_trashed(&service.store.database_path(), &connection_id, id)?;
        }
        for id in &ids {
            service.delete_trashed_profile(&connection_id, id)?;
        }
        Ok(ids.len())
    })
    .await
}
