//! Move the workspace to another disk. Startup resolves `data-root.json`
//! outside the workspace itself, so the pointer travels with the app config,
//! never with the files it points at.

use super::window_service::WindowService;
use super::workspace_paths;
use rusqlite::{Connection, OpenFlags, TransactionBehavior, params};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{Emitter, Manager, State};

static MIGRATING: AtomicBool = AtomicBool::new(false);

pub fn in_progress() -> bool {
    MIGRATING.load(Ordering::SeqCst)
}

fn begin() -> bool {
    !MIGRATING.swap(true, Ordering::SeqCst)
}

fn release() {
    MIGRATING.store(false, Ordering::SeqCst);
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MigrationProgress {
    phase: &'static str,
    done: u64,
    total: u64,
    percent: u8,
    current: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataRootInfo {
    path: String,
    custom: bool,
    migrating: bool,
    default_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    previous_path: Option<String>,
}

fn emit_progress(app: &tauri::AppHandle, progress: MigrationProgress) {
    let _ = app.emit("data-migration", progress);
}

fn progress(phase: &'static str, done: u64, total: u64, current: String) -> MigrationProgress {
    let percent = if total == 0 {
        0
    } else {
        u8::try_from(done.saturating_mul(100) / total).unwrap_or(100)
    };
    MigrationProgress {
        phase,
        done,
        total,
        percent,
        current,
    }
}

fn utf8_path(path: &Path) -> Result<String, String> {
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| "数据目录路径不是有效的 UTF-8".into())
}

fn info(app_data: &Path, root: &Path, previous: Option<&Path>) -> Result<DataRootInfo, String> {
    Ok(DataRootInfo {
        path: utf8_path(root)?,
        custom: workspace_paths::is_custom_root(app_data, root),
        migrating: in_progress(),
        default_path: utf8_path(&workspace_paths::default_workspace_root(app_data))?,
        previous_path: previous.map(utf8_path).transpose()?,
    })
}

#[tauri::command]
pub async fn data_root_get(app: tauri::AppHandle) -> Result<DataRootInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let app_data = app
            .path()
            .app_data_dir()
            .map_err(|_| "无法读取应用配置目录".to_string())?;
        let root = workspace_paths::workspace_root(&app_data)?;
        info(&app_data, &root, None)
    })
    .await
    .map_err(|_| "读取数据目录任务中断".to_string())?
}

#[tauri::command]
pub async fn data_root_migrate(
    app: tauri::AppHandle,
    windows: State<'_, Arc<WindowService>>,
    path: String,
) -> Result<u64, String> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|_| "无法读取应用配置目录".to_string())?;
    let windows = Arc::clone(&windows);
    let destination = PathBuf::from(path);
    if !begin() {
        return Err("数据目录迁移已在进行".into());
    }
    let prep_app = app.clone();
    let prep_app_data = app_data.clone();
    let prep_windows = Arc::clone(&windows);
    let prepared = tauri::async_runtime::spawn_blocking(move || {
        prepare_migration(&prep_windows, &prep_app_data, &destination, &prep_app)
    })
    .await;
    let (source, destination) = match prepared {
        Ok(Ok(paths)) => paths,
        Ok(Err(error)) => {
            release();
            return Err(error);
        }
        Err(_) => {
            release();
            return Err("数据目录迁移任务中断".into());
        }
    };

    if let Some(http) = app.try_state::<Arc<super::automation::http::AutomationHttpServer>>() {
        let _ = http.stop().await;
    }

    let event_app = app.clone();
    let exec_windows = Arc::clone(&windows);
    let joined = tauri::async_runtime::spawn_blocking(move || {
        execute_migration(&exec_windows, &app_data, &source, &destination, &event_app)
    })
    .await;
    match joined {
        Ok(Ok((_info, moved))) => {
            let restart = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(900));
                restart.restart();
            });
            Ok(moved)
        }
        Ok(Err(error)) => {
            release();
            Err(error)
        }
        Err(_) => {
            windows.abort_data_root_move();
            if let Some(host) = app.try_state::<Arc<super::plugin_host::PluginHost>>() {
                host.inner().resume_after_quiesce();
            }
            release();
            Err("数据目录迁移任务中断".into())
        }
    }
}

fn prepare_migration(
    windows: &WindowService,
    app_data: &Path,
    destination: &Path,
    app: &tauri::AppHandle,
) -> Result<(PathBuf, PathBuf), String> {
    if !destination.is_absolute() {
        return Err("请选择绝对路径形式的数据目录".into());
    }
    if destination.to_str().is_none() {
        return Err("目标目录路径不是有效的 UTF-8".into());
    }
    if let Some(automation) = app.try_state::<Arc<super::automation::AutomationService>>()
        && automation
            .has_active_work()
            .map_err(|error| error.message)?
    {
        return Err("仍有运行中的自动化任务或预览会话，暂时不能迁移数据目录".into());
    }
    if let Some(agent) = app.try_state::<Arc<super::agent::AgentService>>()
        && agent.has_active_work().map_err(|error| error.message)?
    {
        return Err("仍有运行中的 Agent 批次任务，暂时不能迁移数据目录".into());
    }
    let source = workspace_paths::workspace_root(app_data)?;
    let source = source
        .canonicalize()
        .map_err(|_| "当前数据目录不可用".to_string())?;
    if destination.exists() {
        let meta = fs::symlink_metadata(destination).map_err(|_| "无法读取目标目录")?;
        if !meta.is_dir() || meta.file_type().is_symlink() {
            return Err("目标路径不是普通文件夹".into());
        }
        if fs::read_dir(destination)
            .map_err(|_| "无法读取目标目录")?
            .filter_map(Result::ok)
            .any(|entry| entry.file_name() != ".DS_Store")
        {
            return Err("目标文件夹必须为空".into());
        }
    } else {
        fs::create_dir_all(destination).map_err(|_| "无法创建目标文件夹")?;
    }
    let destination = destination
        .canonicalize()
        .map_err(|_| "目标目录不可用".to_string())?;
    if destination == source {
        return Err("目标目录已经是当前数据目录".into());
    }
    if destination.starts_with(&source) || source.starts_with(&destination) {
        return Err("目标目录不能位于当前数据目录内，也不能包含当前数据目录".into());
    }
    let probe = destination.join(".raccoon-write-test");
    fs::write(&probe, b"ok").map_err(|_| "目标目录不可写")?;
    fs::remove_file(&probe).map_err(|_| "无法清理目标目录写入测试")?;

    windows
        .prepare_data_root_move()
        .map_err(|error| error.message)?;
    Ok((source, destination))
}

fn rollback_quiesced(windows: &WindowService, destination: &Path, app: &tauri::AppHandle) {
    windows.abort_data_root_move();
    let _ = fs::remove_dir_all(destination);
    if let Some(host) = app.try_state::<Arc<super::plugin_host::PluginHost>>() {
        host.inner().resume_after_quiesce();
    }
}

fn execute_migration(
    windows: &WindowService,
    app_data: &Path,
    source: &Path,
    destination: &Path,
    event_app: &tauri::AppHandle,
) -> Result<(DataRootInfo, u64), String> {
    if let Some(host) = event_app.try_state::<Arc<super::plugin_host::PluginHost>>() {
        host.shutdown();
    }

    let copied = copy_workspace(source, destination, event_app);
    let moved = match copied {
        Ok(moved) => moved,
        Err(error) => {
            rollback_quiesced(windows, destination, event_app);
            return Err(error);
        }
    };
    let next = match info(app_data, destination, Some(source)) {
        Ok(next) => next,
        Err(error) => {
            rollback_quiesced(windows, destination, event_app);
            return Err(error);
        }
    };
    if let Err(error) = workspace_paths::set_workspace_root(app_data, destination) {
        rollback_quiesced(windows, destination, event_app);
        return Err(error);
    }
    super::database::invalidate_database_cache(&workspace_paths::database_path(source));
    super::database::invalidate_database_cache(&workspace_paths::database_path(destination));
    // The pointer is the commit point. From here on a failure to remove the
    // old copy must not delete the new one or roll the pointer back.
    let pointer_matches =
        workspace_paths::workspace_root(app_data).is_ok_and(|root| root == destination);
    if pointer_matches {
        emit_progress(event_app, progress("cleanup", moved, moved, String::new()));
        if let Err(error) = fs::remove_dir_all(source) {
            eprintln!(
                "[raccoon] data root switched to {}, but the old copy at {} could not be removed: {error}",
                destination.display(),
                source.display()
            );
        }
    }
    emit_progress(event_app, progress("done", moved, moved, String::new()));
    Ok((next, moved))
}

fn copy_workspace(
    source: &Path,
    destination: &Path,
    app: &tauri::AppHandle,
) -> Result<u64, String> {
    let database = workspace_paths::database_path(source);
    let destination_db = workspace_paths::database_path(destination);
    let total = count_files(source, &database)?.saturating_add(1);
    emit_progress(app, progress("scan", 0, total, String::new()));
    let mut done = 0;
    copy_tree(
        source,
        source,
        destination,
        &database,
        &mut done,
        total,
        app,
    )?;
    snapshot_database(&database, &destination_db)?;
    done = done.saturating_add(1);
    emit_progress(app, progress("copy", done, total, "raccoon.sqlite".into()));
    emit_progress(app, progress("verify", total, total, String::new()));
    verify_database(&database, &destination_db)?;
    rebase_workspace_paths(source, destination, &destination_db)?;
    super::database::invalidate_database_cache(&destination_db);
    Ok(done)
}

fn is_skipped_entry(name: &str, file_type: &fs::FileType) -> bool {
    if matches!(
        name,
        "workspace.lock"
            | "SingletonLock"
            | "SingletonCookie"
            | "SingletonSocket"
            | "RunningChromeVersion"
            | "parent.lock"
            | ".parentlock"
    ) || name.starts_with("raccoon.sqlite-")
    {
        return true;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::FileTypeExt;
        if file_type.is_socket() || file_type.is_fifo() {
            return true;
        }
    }
    let _ = file_type;
    false
}

fn resolve_lexical(base: &Path, relative: &Path) -> Option<PathBuf> {
    if relative.is_absolute() {
        return None;
    }
    let mut resolved = PathBuf::new();
    for component in base.components().chain(relative.components()) {
        match component {
            Component::Prefix(prefix) => resolved.push(prefix.as_os_str()),
            Component::RootDir => resolved.push(component.as_os_str()),
            Component::CurDir => {}
            Component::Normal(part) => resolved.push(part),
            Component::ParentDir => {
                if !resolved.pop() {
                    return None;
                }
            }
        }
    }
    Some(resolved)
}

fn validate_internal_symlink(root_source: &Path, symlink_path: &Path) -> Result<PathBuf, String> {
    let target = fs::read_link(symlink_path).map_err(|_| "无法读取数据目录符号链接")?;
    if target.is_absolute() {
        return Err("数据目录包含指向外部路径的符号链接，已停止迁移".into());
    }
    let parent = symlink_path.parent().unwrap_or(root_source);
    let Some(resolved) = resolve_lexical(parent, &target) else {
        return Err("数据目录包含越界符号链接，已停止迁移".into());
    };
    if !resolved.starts_with(root_source) {
        return Err("数据目录包含指向工作区外部的符号链接，已停止迁移".into());
    }
    if let Ok(canon) = fs::canonicalize(symlink_path)
        && !canon.starts_with(root_source)
    {
        return Err("数据目录符号链接解析到工作区外部，已停止迁移".into());
    }
    Ok(target)
}

fn recreate_relative_symlink(
    link_target: &Path,
    source_symlink: &Path,
    destination: &Path,
) -> Result<(), String> {
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent).map_err(|_| "无法创建目标子目录")?;
    }
    #[cfg(unix)]
    {
        let _ = source_symlink;
        std::os::unix::fs::symlink(link_target, destination)
            .map_err(|_| "无法复制应用包内符号链接".to_string())
    }
    #[cfg(windows)]
    {
        let is_dir = fs::metadata(source_symlink)
            .map(|meta| meta.is_dir())
            .unwrap_or(false);
        if is_dir {
            std::os::windows::fs::symlink_dir(link_target, destination)
                .map_err(|_| "无法复制目录符号链接".to_string())
        } else {
            std::os::windows::fs::symlink_file(link_target, destination)
                .map_err(|_| "无法复制文件符号链接".to_string())
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (link_target, source_symlink, destination);
        Err("当前平台不支持复制符号链接".into())
    }
}

fn count_files(source: &Path, database: &Path) -> Result<u64, String> {
    count_files_inner(source, source, database)
}

fn count_files_inner(root_source: &Path, source: &Path, database: &Path) -> Result<u64, String> {
    let mut count = 0u64;
    for entry in fs::read_dir(source).map_err(|_| "无法读取当前数据目录")? {
        let entry = entry.map_err(|_| "无法读取当前数据目录")?;
        let path = entry.path();
        let name = entry.file_name();
        let name = name.to_str().unwrap_or_default();
        let file_type = entry.file_type().map_err(|_| "无法识别数据文件类型")?;
        if path == database || is_skipped_entry(name, &file_type) {
            continue;
        }
        if file_type.is_symlink() {
            validate_internal_symlink(root_source, &path)?;
            continue;
        }
        if file_type.is_dir() {
            count = count.saturating_add(count_files_inner(root_source, &path, database)?);
        } else if file_type.is_file() {
            count = count.saturating_add(1);
        }
    }
    Ok(count)
}

fn snapshot_database(source: &Path, destination: &Path) -> Result<(), String> {
    let connection =
        Connection::open(source).map_err(|_| "无法打开当前工作台数据库".to_string())?;
    connection
        .execute_batch("PRAGMA busy_timeout=5000;")
        .map_err(|_| "无法锁定当前工作台数据库")?;
    let path = destination
        .to_str()
        .ok_or_else(|| "目标数据库路径不是有效的 UTF-8".to_string())?
        .replace('\'', "''");
    connection
        .execute_batch(&format!("VACUUM INTO '{path}'"))
        .map_err(|_| "无法生成一致的工作台数据库快照".to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(destination, fs::Permissions::from_mode(0o600))
            .map_err(|_| "无法设置目标数据库权限")?;
    }
    Ok(())
}

fn copy_tree(
    root_source: &Path,
    source: &Path,
    destination: &Path,
    database: &Path,
    done: &mut u64,
    total: u64,
    app: &tauri::AppHandle,
) -> Result<(), String> {
    fs::create_dir_all(destination).map_err(|_| "无法创建目标子目录")?;
    for entry in fs::read_dir(source).map_err(|_| "无法读取当前数据目录")? {
        let entry = entry.map_err(|_| "无法读取当前数据目录")?;
        let path = entry.path();
        let name = entry.file_name();
        let file_type = entry.file_type().map_err(|_| "无法识别数据文件类型")?;
        if path == database || is_skipped_entry(name.to_str().unwrap_or_default(), &file_type) {
            continue;
        }
        let target = destination.join(entry.file_name());
        if file_type.is_symlink() {
            let link_target = validate_internal_symlink(root_source, &path)?;
            recreate_relative_symlink(&link_target, &path, &target)?;
            continue;
        }
        if file_type.is_dir() {
            copy_tree(root_source, &path, &target, database, done, total, app)?;
        } else if file_type.is_file() {
            copy_file(&path, &target)?;
            *done = done.saturating_add(1);
            if (*done).is_multiple_of(25) || *done == total {
                emit_progress(
                    app,
                    progress(
                        "copy",
                        *done,
                        total,
                        path.strip_prefix(root_source)
                            .unwrap_or(&path)
                            .display()
                            .to_string(),
                    ),
                );
            }
        } else {
            return Err("数据目录包含不支持的文件类型".into());
        }
    }
    Ok(())
}

fn rebase_binary_fields(value: &mut Value, source: &Path, destination: &Path) -> bool {
    let mut changed = false;
    match value {
        Value::Object(map) => {
            for (key, item) in map.iter_mut() {
                if matches!(key.as_str(), "binary_path" | "binaryPath")
                    && let Some(raw) = item.as_str()
                    && let Ok(rel) = Path::new(raw).strip_prefix(source)
                    && let Some(rebased) = destination.join(rel).to_str()
                    && rebased != raw
                {
                    *item = Value::String(rebased.to_owned());
                    changed = true;
                } else if rebase_binary_fields(item, source, destination) {
                    changed = true;
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                if rebase_binary_fields(item, source, destination) {
                    changed = true;
                }
            }
        }
        _ => {}
    }
    changed
}

fn rebase_json_file(path: &Path, source: &Path, destination: &Path) -> Result<(), String> {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return Ok(());
    };
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Ok(());
    }
    let bytes = fs::read(path).map_err(|_| "无法读取迁移后的凭据文件")?;
    let Ok(mut value) = serde_json::from_slice::<Value>(&bytes) else {
        return Ok(());
    };
    if rebase_binary_fields(&mut value, source, destination) {
        let encoded = serde_json::to_vec(&value).map_err(|_| "无法编码迁移后的凭据文件")?;
        fs::write(path, encoded).map_err(|_| "无法更新迁移后的凭据文件")?;
    }
    Ok(())
}

fn rebase_receipt_dir(dir: &Path, source: &Path, destination: &Path) -> Result<(), String> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Ok(());
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let name = entry.file_name();
        let name_str = name.to_str().unwrap_or_default();
        if file_type.is_file() && name_str.ends_with(".json") {
            rebase_json_file(&path, source, destination)?;
        } else if file_type.is_dir() {
            rebase_json_file(&path.join("create.json"), source, destination)?;
            rebase_json_file(&path.join(".native-create.json"), source, destination)?;
            if matches!(name_str, ".operations" | ".native-create") {
                rebase_receipt_dir(&path, source, destination)?;
            }
        }
    }
    Ok(())
}

fn rebase_workspace_paths(
    source: &Path,
    destination: &Path,
    destination_db: &Path,
) -> Result<(), String> {
    let mut db =
        Connection::open(destination_db).map_err(|_| "无法打开迁移后的数据库进行路径重绑")?;
    db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;")
        .map_err(|_| "无法准备迁移后的数据库重绑")?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "无法开始迁移后的数据库路径重绑")?;
    for table in ["profile_records", "browser_operations"] {
        let rows: Vec<(String, String)> = {
            let mut stmt = tx
                .prepare(&format!("SELECT id, record_json FROM {table}"))
                .map_err(|_| "无法读取迁移后的路径绑定记录")?;
            let mapped = stmt
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .map_err(|_| "无法读取迁移后的路径绑定记录")?;
            mapped
                .collect::<Result<Vec<_>, _>>()
                .map_err(|_| "无法读取迁移后的路径绑定记录")?
        };
        for (id, raw) in rows {
            let mut parsed: Value =
                serde_json::from_str(&raw).map_err(|_| "迁移后的记录格式损坏")?;
            if rebase_binary_fields(&mut parsed, source, destination) {
                let updated =
                    serde_json::to_string(&parsed).map_err(|_| "无法序列化重绑后的记录")?;
                tx.execute(
                    &format!("UPDATE {table} SET record_json=?2 WHERE id=?1"),
                    params![id, updated],
                )
                .map_err(|_| "无法更新重绑后的内核路径记录")?;
            }
        }
    }
    tx.commit().map_err(|_| "无法提交迁移后的内核路径重绑")?;

    let profiles = destination.join("profiles");
    rebase_receipt_dir(&profiles, source, destination)?;
    rebase_receipt_dir(&profiles.join("shardbrowser"), source, destination)?;
    rebase_receipt_dir(&profiles.join("aliasmode"), source, destination)?;
    rebase_receipt_dir(&profiles.join("camoufox"), source, destination)?;
    Ok(())
}

fn copy_file(source: &Path, destination: &Path) -> Result<(), String> {
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent).map_err(|_| "无法创建目标子目录")?;
    }
    fs::copy(source, destination).map_err(|_| "复制数据文件失败")?;
    let source_len = fs::metadata(source).map_err(|_| "无法读取源文件")?.len();
    let target_len = fs::metadata(destination)
        .map_err(|_| "无法读取复制后的文件")?
        .len();
    if source_len != target_len {
        return Err("复制后的文件大小不一致".into());
    }
    let source_hash = digest(source)?;
    let target_hash = digest(destination)?;
    if source_hash != target_hash {
        return Err("复制后的文件校验和不一致".into());
    }
    Ok(())
}

fn digest(path: &Path) -> Result<[u8; 32], String> {
    let mut file = File::open(path).map_err(|_| "无法读取复制校验文件")?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 1024 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(|_| "无法读取复制校验文件")?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hasher.finalize().into())
}

fn verify_database(source: &Path, destination: &Path) -> Result<(), String> {
    let check = |path: &Path| -> Result<((i64, i64, i64), i64), String> {
        let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|_| "无法打开迁移后的数据库")?;
        let integrity: String = connection
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))
            .map_err(|_| "无法校验迁移后的数据库")?;
        if integrity != "ok" {
            return Err("迁移后的数据库完整性校验失败".into());
        }
        let version: i64 = connection
            .query_row("SELECT MAX(version) FROM browser_schema", [], |row| {
                row.get(0)
            })
            .map_err(|_| "迁移后的数据库版本缺失")?;
        let counts = connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM profile_records),
                        (SELECT COUNT(*) FROM groups),
                        (SELECT COUNT(*) FROM browser_proxy_library)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .map_err(|_| "无法读取迁移后的数据库统计")?;
        Ok((counts, version))
    };
    if check(source)? != check(destination)? {
        return Err("迁移后的数据库统计与源数据库不一致".into());
    }
    Ok(())
}
