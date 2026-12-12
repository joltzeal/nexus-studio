use super::provider::BrowserResult;
use crate::core::automation::sync_bus;
use crate::core::window_service::WindowService;
use serde_json::json;
use std::sync::Arc;
use tauri::{Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

#[tauri::command]
pub async fn browser_sync_start(
    app: tauri::AppHandle,
    state: State<'_, Arc<WindowService>>,
    profile_ids: Vec<String>,
    group: Option<String>,
    confirm_direct: bool,
    connection_id: Option<String>,
) -> BrowserResult<String> {
    let group = group.unwrap_or_else(|| {
        let mut suffix = uuid::Uuid::new_v4().simple().to_string();
        suffix.truncate(12);
        format!("fleet-{suffix}")
    });
    sync_bus::validate_group_name(&group)?;
    let service = Arc::clone(&state);
    let launch_group = group.clone();
    let ids = profile_ids.clone();
    let expected_connection = connection_id.clone();
    let resolved_connection = tauri::async_runtime::spawn_blocking(move || {
        service.start_synced_group(
            &ids,
            &launch_group,
            confirm_direct,
            expected_connection.as_deref(),
        )
    })
    .await
    .map_err(|_| {
        super::provider::BrowserError::new("task_interrupted", "同步启动任务中断，请检查浏览器状态")
    })??;
    open_sync_panel(&app, &group, &resolved_connection);
    Ok(group)
}

#[tauri::command]
pub fn browser_sync_status(
    group: String,
    connection_id: Option<String>,
) -> BrowserResult<sync_bus::GroupStatus> {
    sync_bus::status_scoped(connection_id.as_deref(), &group)
}

#[tauri::command]
pub fn browser_sync_set_paused(
    group: String,
    paused: bool,
    connection_id: Option<String>,
) -> BrowserResult<()> {
    sync_bus::set_paused_scoped(connection_id.as_deref(), &group, paused)
}

#[tauri::command]
pub fn browser_sync_arrange(
    app: tauri::AppHandle,
    group: String,
    layout: sync_bus::Layout,
    connection_id: Option<String>,
) -> BrowserResult<()> {
    let monitor = app
        .primary_monitor()
        .map_err(|_| super::provider::BrowserError::new("unavailable", "无法读取主显示器"))?
        .ok_or_else(|| super::provider::BrowserError::new("unavailable", "没有可用的显示器"))?;
    let scale = monitor.scale_factor();
    let position = monitor.position().to_logical::<i32>(scale);
    let size = monitor.size().to_logical::<i32>(scale);
    let top = if cfg!(target_os = "macos") { 28 } else { 0 };
    sync_bus::arrange_scoped(
        connection_id.as_deref(),
        &group,
        layout,
        (position.x, position.y + top, size.width, size.height - top),
    )
}

#[tauri::command]
pub fn browser_sync_stop(group: String, connection_id: Option<String>) -> BrowserResult<()> {
    sync_bus::stop_scoped(connection_id.as_deref(), &group)
}

#[tauri::command]
pub fn browser_sync_set_excluded(
    group: String,
    profile: String,
    excluded: bool,
    connection_id: Option<String>,
) -> BrowserResult<()> {
    sync_bus::set_excluded_scoped(connection_id.as_deref(), &group, &profile, excluded)
}

#[tauri::command]
pub fn browser_sync_close_panel(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("sync-panel") {
        window.close().map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn encode_query_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn open_sync_panel(app: &tauri::AppHandle, group: &str, connection_id: &str) {
    let hash_route = format!(
        "/?syncPanel={}&connectionId={}",
        encode_query_component(group),
        encode_query_component(connection_id),
    );
    if let Some(window) = app.get_webview_window("sync-panel") {
        let _ = window.emit(
            "sync-panel-target",
            json!({ "group": group, "connectionId": connection_id }),
        );
        if let Ok(encoded_hash) = serde_json::to_string(&hash_route) {
            let _ = window.eval(format!("window.location.hash = {encoded_hash};"));
        }
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let url = format!("index.html#{hash_route}");
    let built = WebviewWindowBuilder::new(app, "sync-panel", WebviewUrl::App(url.into()))
        .title("Raccoon 同步")
        .inner_size(360.0, 168.0)
        .min_inner_size(280.0, 120.0)
        .resizable(false)
        .always_on_top(true)
        .decorations(false)
        .skip_taskbar(true)
        .build();
    if let Err(error) = built {
        eprintln!("[raccoon] sync panel unavailable: {error}");
    }
}
