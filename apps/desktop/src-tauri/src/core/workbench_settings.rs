use super::database::open_database;
use super::workspace_paths::{database_path, workspace_root};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::Manager;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProfileDefaults {
    pub timezone: String,
    pub language: String,
    pub webrtc: String,
    pub do_not_track: bool,
    pub maximized: bool,
}

impl Default for ProfileDefaults {
    fn default() -> Self {
        Self {
            timezone: "auto".into(),
            language: "auto".into(),
            webrtc: "auto".into(),
            do_not_track: false,
            maximized: false,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkbenchSettings {
    pub language: String,
    pub start_minimized: bool,
    pub close_behavior: String,
    #[serde(default)]
    pub change_ip_hotkey: Option<String>,
    #[serde(default = "default_screen_resolution_mode")]
    pub screen_resolution_mode: String,
    #[serde(default)]
    pub profile_passwords: bool,
    #[serde(default)]
    pub extra_launch_args: String,
    #[serde(default)]
    pub shardbrowser_launch_arg_allowlist: String,
    #[serde(default = "default_true")]
    pub show_profile_name: bool,
    #[serde(default = "default_true")]
    pub camera_enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub geo_custom_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stun_server: Option<String>,
    pub profile_defaults: ProfileDefaults,
}

fn default_screen_resolution_mode() -> String {
    "fingerprint".into()
}

fn default_true() -> bool {
    true
}

impl Default for WorkbenchSettings {
    fn default() -> Self {
        Self {
            language: "zh".into(),
            start_minimized: false,
            close_behavior: "exit".into(),
            change_ip_hotkey: None,
            screen_resolution_mode: default_screen_resolution_mode(),
            profile_passwords: false,
            extra_launch_args: String::new(),
            shardbrowser_launch_arg_allowlist: String::new(),
            show_profile_name: true,
            camera_enabled: true,
            geo_custom_url: None,
            stun_server: None,
            profile_defaults: ProfileDefaults::default(),
        }
    }
}

fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|_| "无法读取工作台目录".into())
        .and_then(|path| workspace_root(&path))
}

fn connect(app: &tauri::AppHandle) -> Result<rusqlite::Connection, String> {
    open_database(&database_path(&root(app)?))
}

fn parse_stored_settings(text: &str) -> Result<WorkbenchSettings, String> {
    let mut raw: serde_json::Value =
        serde_json::from_str(text).map_err(|_| "工作台设置已损坏".to_string())?;
    // Existing databases created before removing the browser fill helper may
    // still contain `helperEnabled`; ignore only that retired key on read.
    if let Some(object) = raw.as_object_mut() {
        object.remove("helperEnabled");
    }
    serde_json::from_value(raw).map_err(|_| "工作台设置已损坏".to_string())
}

fn read_settings(db: &rusqlite::Connection) -> Result<WorkbenchSettings, String> {
    let text: Option<String> = db
        .query_row(
            "SELECT record_json FROM workbench_settings WHERE id=1",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| "无法读取工作台设置")?;
    let value = text
        .map(|text| parse_stored_settings(&text))
        .transpose()?
        .unwrap_or_default();
    validate(&value)?;
    Ok(value)
}

/// Read the settings without a Tauri app handle. The managed browser provider
/// uses the same database for launch-time preferences such as the Change IP
/// shortcut.
pub(crate) fn load_from_path(path: &std::path::Path) -> Result<WorkbenchSettings, String> {
    let db = open_database(path)?;
    read_settings(&db)
}

/// Read settings from an existing connection so callers that already hold the
/// workbench database do not open a second handle.
pub(crate) fn read_from_connection(db: &rusqlite::Connection) -> Result<WorkbenchSettings, String> {
    read_settings(db)
}

fn valid_hotkey(value: &str) -> bool {
    let parts: Vec<&str> = value.split('+').collect();
    if parts.is_empty() || parts.iter().any(|part| part.is_empty()) {
        return false;
    }
    let (key, modifiers) = parts.split_last().expect("non-empty hotkey");
    let key_is_allowed = (key.len() == 1
        && (key.as_bytes()[0].is_ascii_uppercase() || key.as_bytes()[0].is_ascii_digit()))
        || key
            .strip_prefix('F')
            .is_some_and(|n| matches!(n.parse::<u8>(), Ok(1..=24)));
    if !key_is_allowed {
        return false;
    }
    let mut seen = [false; 4];
    for modifier in modifiers {
        let index = match *modifier {
            "Ctrl" => 0,
            "Alt" => 1,
            "Shift" => 2,
            "Cmd" => 3,
            _ => return false,
        };
        if seen[index] {
            return false;
        }
        seen[index] = true;
    }
    // A bare letter or digit would fire while typing; a bare function key is fine.
    !modifiers.is_empty() || key.starts_with('F')
}

fn valid_geo_url(value: &str) -> bool {
    let trimmed = value.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 512
        && !trimmed.chars().any(char::is_control)
        && url::Url::parse(trimmed).ok().is_some_and(|u| {
            matches!(u.scheme(), "http" | "https")
                && u.host_str().is_some()
                && u.username().is_empty()
                && u.password().is_none()
        })
}

fn valid_stun_server(value: &str) -> bool {
    let trimmed = value.trim();
    let stripped = trimmed
        .strip_prefix("stun://")
        .or_else(|| trimmed.strip_prefix("stuns://"))
        .or_else(|| trimmed.strip_prefix("stun:"))
        .or_else(|| trimmed.strip_prefix("stuns:"))
        .unwrap_or(trimmed)
        .trim_end_matches('/');
    if stripped.is_empty()
        || stripped.len() > 255
        || stripped
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || "/?#@\\".contains(c))
    {
        return false;
    }
    let (host, port_ok) = match stripped.rsplit_once(':') {
        Some((h, p)) => (h, p.parse::<u16>().is_ok_and(|n| n != 0)),
        None => (stripped, true),
    };
    port_ok
        && !host.is_empty()
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
        && !host.starts_with(['.', '-'])
        && !host.ends_with(['.', '-'])
}

fn validate(value: &WorkbenchSettings) -> Result<(), String> {
    let defaults = &value.profile_defaults;
    if !["zh", "en", "ru"].contains(&value.language.as_str())
        || !["exit", "minimize"].contains(&value.close_behavior.as_str())
        || value
            .change_ip_hotkey
            .as_deref()
            .is_some_and(|hotkey| !valid_hotkey(hotkey))
        || value
            .geo_custom_url
            .as_deref()
            .is_some_and(|url| !valid_geo_url(url))
        || value
            .stun_server
            .as_deref()
            .is_some_and(|server| !valid_stun_server(server))
        || !["fingerprint", "real"].contains(&value.screen_resolution_mode.as_str())
        || !["auto", "tcp_only", "block"].contains(&defaults.webrtc.as_str())
        || defaults.timezone.is_empty()
        || defaults.timezone.len() > 80
        || !defaults
            .timezone
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/_+-".contains(&b))
        || defaults.language.is_empty()
        || defaults.language.len() > 35
        || !defaults
            .language
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err("工作台设置格式无效".into());
    }
    super::launch_args::validate_allowlist(&value.shardbrowser_launch_arg_allowlist)?;
    super::launch_args::parse_with_allowlist(
        &value.extra_launch_args,
        &value.shardbrowser_launch_arg_allowlist,
    )?;
    Ok(())
}

fn get_settings(app: &tauri::AppHandle) -> Result<WorkbenchSettings, String> {
    read_settings(&connect(app)?)
}

#[tauri::command]
pub async fn workbench_settings_get(app: tauri::AppHandle) -> Result<WorkbenchSettings, String> {
    tauri::async_runtime::spawn_blocking(move || get_settings(&app))
        .await
        .map_err(|_| "读取工作台设置任务中断".to_string())?
}

#[tauri::command]
pub async fn workbench_settings_set(
    app: tauri::AppHandle,
    value: WorkbenchSettings,
) -> Result<WorkbenchSettings, String> {
    tauri::async_runtime::spawn_blocking(move || {
        validate(&value)?;
        let text = serde_json::to_string(&value).map_err(|_| "无法编码工作台设置".to_string())?;
        connect(&app)?
            .execute(
                "INSERT INTO workbench_settings(id,record_json) VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET record_json=excluded.record_json",
                params![text],
            )
            .map_err(|_| "无法保存工作台设置".to_string())?;
        Ok(value)
    })
    .await
    .map_err(|_| "保存工作台设置任务中断".to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchInfo {
    version: String,
    platform: String,
    debug: bool,
    data_path: PathBuf,
    database_bytes: u64,
    profiles: u64,
    folders: u64,
    proxies: u64,
}

#[tauri::command]
pub async fn workbench_info(app: tauri::AppHandle) -> Result<WorkbenchInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let data_path = root(&app)?;
        let db = connect(&app)?;
        let (profiles, folders, proxies): (i64, i64, i64) = db
            .query_row(
                "SELECT (SELECT COUNT(*) FROM profile_records),(SELECT COUNT(*) FROM groups),(SELECT COUNT(*) FROM browser_proxy_library)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .map_err(|_| "无法读取工作台统计".to_string())?;
        let database_bytes = std::fs::metadata(database_path(&data_path))
            .map_err(|_| "无法读取数据库文件信息".to_string())?
            .len();
        Ok(WorkbenchInfo {
            version: app.package_info().version.to_string(),
            platform: format!("{} / {}", std::env::consts::OS, std::env::consts::ARCH),
            debug: cfg!(debug_assertions),
            data_path,
            database_bytes,
            profiles: u64::try_from(profiles).map_err(|_| "工作台统计无效".to_string())?,
            folders: u64::try_from(folders).map_err(|_| "工作台统计无效".to_string())?,
            proxies: u64::try_from(proxies).map_err(|_| "工作台统计无效".to_string())?,
        })
    })
    .await
    .map_err(|_| "读取工作台统计任务中断".to_string())?
}

#[tauri::command]
pub async fn workbench_storage_reveal(app: tauri::AppHandle) -> Result<(), String> {
    let root = root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        let mut command = std::process::Command::new("/usr/bin/open");
        #[cfg(target_os = "windows")]
        let mut command = std::process::Command::new("explorer.exe");
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        let mut command = std::process::Command::new("xdg-open");
        command
            .arg(root)
            .status()
            .map_err(|_| "无法打开数据目录".to_string())?
            .success()
            .then_some(())
            .ok_or_else(|| "无法打开数据目录".to_string())
    })
    .await
    .map_err(|_| "打开目录任务中断".to_string())?
}

pub fn initialize(app: &tauri::AppHandle) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if is_v2_workbench(app)
        && let Err(error) = initialize_tray(app)
    {
        eprintln!("无法创建系统托盘：{error}");
    }

    // Keep the UI available to report an unreadable preference record.
    let Ok(settings) = get_settings(app) else {
        return Ok(());
    };
    if settings.start_minimized
        && let Some(window) = app.get_webview_window("main")
    {
        window.minimize().map_err(|_| "无法最小化应用窗口")?;
    }
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
const TRAY_ID: &str = "raccoon-main-tray";

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) fn is_v2_workbench(app: &tauri::AppHandle) -> bool {
    matches!(
        app.config().identifier.as_str(),
        "com.raccoon.desktop" | "com.raccoon.preview"
    )
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn initialize_tray(app: &tauri::AppHandle) -> Result<(), String> {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    const OPEN_MAIN: &str = "raccoon-tray-open-main";
    let icon = app.default_window_icon().ok_or("应用图标不可用")?;
    let open = MenuItem::with_id(app, OPEN_MAIN, "打开主窗口", true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let menu = Menu::with_items(app, &[&open]).map_err(|error| error.to_string())?;
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon.clone())
        .tooltip(&app.package_info().name)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            if event.id() == OPEN_MAIN {
                show_main_window(app);
            }
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)
        .map_err(|error| error.to_string())?;
    Ok(())
}

pub fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if window.label() != "main" {
        return;
    }
    let tauri::WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };

    let app = window.app_handle();
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if is_v2_workbench(app) {
        #[cfg(target_os = "windows")]
        if app.tray_by_id(TRAY_ID).is_none() {
            return;
        }
        api.prevent_close();
        if let Err(error) = window.hide() {
            eprintln!("无法隐藏应用窗口：{error}");
        }
        return;
    }

    if get_settings(app).is_ok_and(|settings| settings.close_behavior == "minimize")
        && window.minimize().is_ok()
    {
        api.prevent_close();
    }
}

#[cfg(test)]
mod tests {
    use super::{WorkbenchSettings, parse_stored_settings};

    #[test]
    fn stored_settings_ignores_retired_helper_enabled_field() {
        let mut raw = serde_json::to_value(WorkbenchSettings::default()).expect("serialize");
        raw.as_object_mut()
            .expect("settings object")
            .insert("helperEnabled".into(), serde_json::Value::Bool(true));
        let text = serde_json::to_string(&raw).expect("encode");

        let parsed = parse_stored_settings(&text).expect("load legacy settings");
        let reencoded = serde_json::to_value(&parsed).expect("re-encode");
        assert!(reencoded.get("helperEnabled").is_none());
    }

    #[test]
    fn stored_settings_still_rejects_unknown_fields() {
        let mut raw = serde_json::to_value(WorkbenchSettings::default()).expect("serialize");
        raw.as_object_mut()
            .expect("settings object")
            .insert("unexpectedField".into(), serde_json::Value::Bool(true));
        let text = serde_json::to_string(&raw).expect("encode");

        assert!(parse_stored_settings(&text).is_err());
    }
}
