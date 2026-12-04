use super::group_store::GroupStore;
use super::laboratory_gate::{LaboratoryGate, LaboratoryLicenseStatus};
use super::license_service::LicenseService;
use super::license_store::LicenseStore;
use super::network_proxy::NetworkProxyStore;
use super::plugin_host::discovery::development_roots;
use super::plugin_host::license::LicenseStatus;
use super::plugin_host::manifest::Capability;
use super::plugin_host::process::PluginErrorPayload;
use super::plugin_host::{HostError, MarketStatusView, PluginHost, PluginView};
use super::runtime_paths::RuntimePaths;
use super::window_service::{PluginProxyUsage, WindowService};
use serde::Deserialize;
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tauri::{Manager, State};

fn message(error: HostError) -> String {
    error.message()
}

fn call_failure(error: HostError) -> PluginErrorPayload {
    PluginErrorPayload::new(error.code(), &error.message(), error.retryable())
}

fn capability(value: &str) -> Result<Capability, String> {
    Capability::parse(value).ok_or_else(|| "未知的能力标识".to_string())
}

#[tauri::command]
pub async fn plugin_catalog(state: State<'_, Arc<PluginHost>>) -> Result<Vec<PluginView>, String> {
    let host = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || host.catalog().map_err(message))
        .await
        .map_err(|_| "插件目录读取任务中断".to_string())?
}

#[tauri::command]
pub async fn plugin_license_status(
    state: State<'_, Arc<PluginHost>>,
) -> Result<std::collections::BTreeMap<String, LicenseStatus>, String> {
    let host = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || host.license_statuses().map_err(message))
        .await
        .map_err(|_| "插件授权状态读取任务中断".to_string())?
}

#[tauri::command]
pub async fn plugin_license_activate(
    state: State<'_, Arc<PluginHost>>,
    plugin_id: String,
    card: String,
    market_selection: Option<String>,
    installed_selection: Option<String>,
) -> Result<LicenseStatus, String> {
    let host = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        host.activate_license(
            &plugin_id,
            &card,
            market_selection.as_deref(),
            installed_selection.as_deref(),
        )
        .map_err(message)
    })
    .await
    .map_err(|_| "插件激活任务中断".to_string())?
}

#[tauri::command]
pub async fn laboratory_license_status(
    gate: State<'_, Arc<LaboratoryGate>>,
) -> Result<LaboratoryLicenseStatus, String> {
    let gate = Arc::clone(&gate);
    tauri::async_runtime::spawn_blocking(move || {
        gate.status().map_err(|error| error.message().to_string())
    })
    .await
    .map_err(|_| "实验室授权状态读取任务中断".to_string())?
}

#[tauri::command]
pub async fn laboratory_license_activate(
    gate: State<'_, Arc<LaboratoryGate>>,
    windows: State<'_, Arc<WindowService>>,
    card: String,
) -> Result<LaboratoryLicenseStatus, String> {
    let gate = Arc::clone(&gate);
    let windows = Arc::clone(&windows);
    tauri::async_runtime::spawn_blocking(move || {
        let status = gate
            .activate(&card)
            .map_err(|error| error.message().to_string())?;
        windows.notify_managed_workspaces();
        Ok(status)
    })
    .await
    .map_err(|_| "实验室激活任务中断".to_string())?
}

#[tauri::command]
pub async fn plugin_proxy_providers(
    state: State<'_, Arc<PluginHost>>,
) -> Result<Vec<PluginView>, String> {
    let host = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || host.proxy_providers().map_err(message))
        .await
        .map_err(|_| "插件代理列表读取任务中断".to_string())?
}

#[tauri::command]
pub async fn plugin_install(
    state: State<'_, Arc<PluginHost>>,
    source: String,
) -> Result<PluginView, String> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        state.install(&PathBuf::from(source)).map_err(message)
    })
    .await
    .map_err(|_| "插件安装任务中断".to_string())?
}

#[tauri::command]
pub async fn plugin_uninstall(state: State<'_, Arc<PluginHost>>, id: String) -> Result<(), String> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.uninstall(&id).map_err(message))
        .await
        .map_err(|_| "插件卸载任务中断".to_string())?
}

#[tauri::command]
pub async fn plugin_market_status(
    state: State<'_, Arc<PluginHost>>,
) -> Result<MarketStatusView, String> {
    let host = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || host.market_status().map_err(message))
        .await
        .map_err(|_| "插件商店状态读取任务中断".to_string())?
}

#[tauri::command]
pub async fn plugin_market_set_store(
    state: State<'_, Arc<PluginHost>>,
    url: Option<String>,
) -> Result<MarketStatusView, String> {
    let state = Arc::clone(&state);
    // The fetch blocks, so it runs off the main thread; the page keeps painting
    // while a slow store is being reached.
    tauri::async_runtime::spawn_blocking(move || state.set_store_url(url).map_err(message))
        .await
        .map_err(|_| "插件商店设置中断".to_string())?
}

#[tauri::command]
pub async fn plugin_market_refresh(
    state: State<'_, Arc<PluginHost>>,
) -> Result<MarketStatusView, String> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.refresh_market().map_err(message))
        .await
        .map_err(|_| "插件商店检查中断".to_string())?
}

#[tauri::command]
pub async fn plugin_market_install(
    state: State<'_, Arc<PluginHost>>,
    id: String,
    selection: Option<String>,
    replacement: Option<String>,
) -> Result<PluginView, String> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        state
            .install_from_market(&id, selection.as_deref(), replacement.as_deref())
            .map_err(message)
    })
    .await
    .map_err(|_| "插件下载任务中断".to_string())?
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallInput {
    pub id: String,
    pub capability: String,
    pub method: String,
    #[serde(default)]
    pub payload: Value,
    #[serde(default)]
    pub deadline_ms: Option<u64>,
    #[serde(default)]
    pub expected_identity: Option<String>,
}

fn parse_endpoint_id(value: &Value) -> Option<i64> {
    value
        .as_i64()
        .or_else(|| {
            value
                .as_str()
                .and_then(|raw| raw.trim().parse::<i64>().ok())
        })
        .filter(|&id| id > 0)
}

fn extract_target_endpoint_ids(payload: &Value) -> Vec<i64> {
    let mut ids = Vec::new();
    let mut push = |id: i64| {
        if !ids.contains(&id) {
            ids.push(id);
        }
    };
    for key in ["id", "endpointId"] {
        if let Some(id) = payload.get(key).and_then(parse_endpoint_id) {
            push(id);
        }
    }
    for key in ["ids", "endpointIds"] {
        if let Some(items) = payload.get(key).and_then(Value::as_array) {
            for item in items {
                if let Some(id) = parse_endpoint_id(item) {
                    push(id);
                }
            }
        }
    }
    ids
}

fn proxy_in_use_error(usages: &[PluginProxyUsage]) -> PluginErrorPayload {
    let mut distinct_profiles = Vec::new();
    for usage in usages {
        if !distinct_profiles.iter().any(|(id, _)| id == &usage.id) {
            distinct_profiles.push((usage.id.clone(), usage.name.clone()));
        }
    }
    PluginErrorPayload::new(
        "PROXY_IN_USE",
        &format!(
            "代理池节点仍被 {} 个 Profile 绑定（如「{}」），请先修改或解绑相关 Profile 后再删除",
            distinct_profiles.len(),
            distinct_profiles[0].1
        ),
        false,
    )
}

fn collect_picker_endpoint_ids(
    host: &PluginHost,
    plugin_id: &str,
    account_id: &str,
    subscription_id: Option<&str>,
) -> Vec<i64> {
    let mut ids = Vec::new();
    let mut offset = 0usize;
    const LIMIT: usize = 500;
    loop {
        let payload = serde_json::json!({
            "accountId": account_id,
            "subscriptionId": subscription_id,
            "keyword": "",
            "offset": offset,
            "limit": LIMIT,
        });
        let Ok(page) = host.call(
            plugin_id,
            Capability::ProxyProvider,
            "proxy.picker.list",
            payload,
            Duration::from_secs(10),
        ) else {
            break;
        };
        let Some(items) = page.get("items").and_then(Value::as_array) else {
            break;
        };
        if items.is_empty() {
            break;
        }
        for item in items {
            if let Some(id) = item.get("id").and_then(parse_endpoint_id)
                && !ids.contains(&id)
            {
                ids.push(id);
            }
        }
        offset += items.len();
        let total = page.get("total").and_then(Value::as_u64).unwrap_or(0) as usize;
        if offset >= total || items.len() < LIMIT {
            break;
        }
    }
    ids
}

pub(crate) fn guard_proxy_pool_delete(
    windows: &WindowService,
    host: Option<&PluginHost>,
    input: &CallInput,
) -> Result<(), PluginErrorPayload> {
    if input.id != "studio.proxy-pool"
        && Capability::parse(&input.capability) != Some(Capability::ProxyProvider)
    {
        return Ok(());
    }
    if matches!(
        input.method.as_str(),
        "proxy.delete" | "proxy.deleteMany" | "proxy.batchDelete" | "proxy.remove"
    ) {
        let ids = extract_target_endpoint_ids(&input.payload);
        if ids.is_empty() {
            return Ok(());
        }
        let usages = windows
            .plugin_proxy_usage(&input.id, Some(&ids))
            .map_err(|error| PluginErrorPayload::new("UNAVAILABLE", &error.message, false))?;
        if !usages.is_empty() {
            return Err(proxy_in_use_error(&usages));
        }
        return Ok(());
    }
    if matches!(
        input.method.as_str(),
        "proxy.providerAccounts.delete" | "proxy.providerSubscriptions.delete"
    ) && let Some(target_id) = input
        .payload
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty())
    {
        let all_usages = windows
            .plugin_proxy_usage(&input.id, None)
            .map_err(|error| PluginErrorPayload::new("UNAVAILABLE", &error.message, false))?;
        if !all_usages.iter().any(|usage| usage.endpoint.is_some()) {
            return Ok(());
        }
        let Some(host) = host else {
            return Ok(());
        };
        let member_ids = if input.method == "proxy.providerAccounts.delete" {
            collect_picker_endpoint_ids(host, &input.id, target_id, None)
        } else {
            let subs = host
                .call(
                    &input.id,
                    Capability::ProxyProvider,
                    "proxy.providerSubscriptions.list",
                    serde_json::json!({}),
                    Duration::from_secs(10),
                )
                .ok();
            let account_id = subs
                .as_ref()
                .and_then(|value| {
                    value
                        .as_array()
                        .or_else(|| value.get("items").and_then(Value::as_array))
                })
                .and_then(|list| {
                    list.iter().find_map(|sub| {
                        (sub.get("id").and_then(Value::as_str) == Some(target_id))
                            .then(|| sub.get("accountId").and_then(Value::as_str))
                            .flatten()
                    })
                });
            match account_id {
                Some(account_id) => {
                    collect_picker_endpoint_ids(host, &input.id, account_id, Some(target_id))
                }
                None => Vec::new(),
            }
        };
        if !member_ids.is_empty() {
            let usages = windows
                .plugin_proxy_usage(&input.id, Some(&member_ids))
                .map_err(|error| PluginErrorPayload::new("UNAVAILABLE", &error.message, false))?;
            if !usages.is_empty() {
                return Err(proxy_in_use_error(&usages));
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn plugin_call(
    state: State<'_, Arc<PluginHost>>,
    windows: State<'_, Arc<WindowService>>,
    input: CallInput,
) -> Result<Value, PluginErrorPayload> {
    let capability = webview_capability(&input)
        .map_err(|message| PluginErrorPayload::new("PERMISSION_DENIED", &message, false))?;
    let deadline = Duration::from_millis(input.deadline_ms.unwrap_or(30_000).clamp(1_000, 120_000));
    let state = Arc::clone(&state);
    let windows = Arc::clone(&windows);
    tauri::async_runtime::spawn_blocking(move || {
        guard_proxy_pool_delete(&windows, Some(&state), &input)?;
        match input.expected_identity.as_deref() {
            Some(identity) => state.call_generation(
                &input.id,
                identity,
                capability,
                &input.method,
                input.payload,
                deadline,
            ),
            None => state.call(
                &input.id,
                capability,
                &input.method,
                input.payload,
                deadline,
            ),
        }
        .map_err(call_failure)
    })
    .await
    .map_err(|_| PluginErrorPayload::new("UNAVAILABLE", "插件调用任务中断", true))?
}

fn webview_capability(input: &CallInput) -> Result<Capability, String> {
    let capability = capability(&input.capability)?;
    webview_method_capability(capability, &input.method)
}

pub(crate) fn webview_method_capability(
    capability: Capability,
    method: &str,
) -> Result<Capability, String> {
    if method.starts_with("ui.") {
        return Err("插件界面只能通过作用域入口调用".into());
    }
    if method.starts_with("sync.") {
        return Err("插件同步接口仅供原生同步引擎调用".into());
    }
    if method == "window.detach" {
        return Err("窗口关联清理仅供原生窗口删除流程调用".into());
    }
    if matches!(
        method,
        "salesAgent.jobs.step"
            | "salesAgent.notifications.send"
            | "products.publications.record"
            | "vinted.accounts.observations.record"
    ) {
        return Err("Agent execution and confirmed observations/publications require the native scoped gateway".into());
    }
    if capability == Capability::SalesAgent
        && !matches!(
            method,
            "salesAgent.settings.get"
                | "salesAgent.settings.save"
                | "salesAgent.models.test"
                | "configuration.export"
                | "configuration.validate"
                | "configuration.import"
        )
    {
        return Err("Ecom Agent method is not available through the WebView".into());
    }
    if capability == Capability::ProxyProvider && method == "proxy.resolve" {
        return Err("代理连接解析仅供原生窗口启动调用".into());
    }
    let configuration = matches!(
        method,
        "configuration.export" | "configuration.validate" | "configuration.import"
    );
    if method.starts_with("transfer.") || (capability == Capability::WindowSync && !configuration) {
        return Err("窗口迁移与同步只能通过窗口管理调用".into());
    }
    Ok(capability)
}

/// Method policy for the local loopback automation HTTP API.
/// Keeps every WebView guard and additionally blocks bulk configuration
/// export/import/validation so automation tokens cannot dump or overwrite
/// plugin settings documents.
pub(crate) fn automation_http_method_capability(
    capability: Capability,
    method: &str,
) -> Result<Capability, String> {
    if method.is_empty()
        || method.len() > 128
        || method.trim() != method
        || method.chars().any(char::is_control)
    {
        return Err("插件方法名无效".into());
    }
    if matches!(
        method,
        "configuration.export" | "configuration.validate" | "configuration.import"
    ) {
        return Err("插件配置导入导出不能通过自动化 HTTP API 调用".into());
    }
    webview_method_capability(capability, method)
}

pub(crate) fn is_http_callable_method(capabilities: &[Capability], method: &str) -> bool {
    capabilities
        .iter()
        .any(|capability| automation_http_method_capability(*capability, method).is_ok())
}

/// Creates the host and the window service, sharing one plugin host so window
/// launches are gated by the same process that the plugin page talks to.
pub fn initialize(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let base_dir = app.path().app_data_dir()?;
    let shared_root =
        super::workspace_paths::workspace_root(&base_dir).map_err(std::io::Error::other)?;
    let space_root =
        super::workspace_paths::active_space_root(&base_dir).map_err(std::io::Error::other)?;
    std::fs::create_dir_all(&shared_root)?;
    if space_root != shared_root {
        std::fs::create_dir_all(&space_root)?;
    }
    let shared_database = super::workspace_paths::database_path(&shared_root);
    let space_database = super::workspace_paths::database_path(&space_root);
    let instance_lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(shared_root.join("workspace.lock"))?;
    instance_lock
        .try_lock()
        .map_err(|_| std::io::Error::other("此工作区已在另一个 Raccoon 实例中打开"))?;
    app.manage(WorkspaceLock(std::sync::Mutex::new(Some(instance_lock))));
    // Initialize the 0.2 schema before ancillary stores create their own tables.
    super::database::open_database(&shared_database).map_err(std::io::Error::other)?;
    if space_database != shared_database {
        super::database::open_database(&space_database).map_err(std::io::Error::other)?;
    }
    let runtime = RuntimePaths::for_app(app).map_err(std::io::Error::other)?;
    let root = shared_root.join("plugins");
    let network = NetworkProxyStore::new(shared_database.clone()).map_err(std::io::Error::other)?;
    let host = PluginHost::open_with_node(
        root,
        // A released build installs everything from the plugin store, so
        // there is nothing to discover next to the binary.
        if cfg!(debug_assertions) {
            development_roots()
        } else {
            Vec::new()
        },
        runtime.node.clone(),
    )
    .map_err(|error| std::io::Error::other(error.message()))?;
    let host = if cfg!(debug_assertions) {
        let workspace_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../plugins");
        let source_loader =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("scripts/plugin-source-loader.mjs");
        host.with_workspace_source(workspace_root, source_loader)
    } else {
        host
    };
    let host = if space_root != shared_root {
        host.with_storage_root(space_root.join("plugins"))
    } else {
        host
    };
    let host = Arc::new(host.with_network(network.clone(), runtime.network_preload.clone()));
    app.manage(network.clone());
    app.manage(Arc::clone(&host));
    // Plugins installed in an earlier session start on their own; the
    // supervisor owns restarts, so the app never asks the user to fix a process.
    host.supervise();
    // The store is polled in the background so a new plugin version shows up
    // without the user opening the plugin page.
    host.watch_market();
    // Native recovery precedes window loading. Plugin receipts are retried
    // through the transfer status command after the UI can open.
    super::transfer_service::recover_pending(&space_root).map_err(std::io::Error::other)?;
    let license_store =
        LicenseStore::new(shared_database.clone()).map_err(std::io::Error::other)?;
    let groups = GroupStore::new(space_database.clone()).map_err(std::io::Error::other)?;
    app.manage(groups);
    let license_service = LicenseService::with_runtime(
        license_store.clone(),
        license_store.browser_cache_dir(),
        runtime.clone(),
    )
    .with_network(network.clone());
    let laboratory_gate = Arc::new(
        LaboratoryGate::new(shared_database.clone(), Some(network.clone()))
            .map_err(|error| std::io::Error::other(error.message()))?,
    );
    laboratory_gate.watch_renewal();
    app.manage(Arc::clone(&laboratory_gate));
    let windows = super::window_service::WindowService::with_runtime(
        space_root.join("profiles"),
        Some(Arc::clone(&host)),
        license_store,
        runtime,
    )
    .map_err(std::io::Error::other)?
    .with_kernels_root(shared_root.clone())
    .with_network(network)
    .with_laboratory_gate(laboratory_gate);
    let windows = Arc::new(windows);
    let startup_cleanup_windows = Arc::clone(&windows);
    tauri::async_runtime::spawn_blocking(move || {
        let swept = startup_cleanup_windows.purge_temporary_profiles();
        if swept > 0 {
            eprintln!("[raccoon] purged {swept} stale temporary profile(s)");
        }
        let expired = super::workbench_trash::purge_expired(&startup_cleanup_windows);
        if expired > 0 {
            eprintln!("[raccoon] purged {expired} expired trash profile(s)");
        }
    });
    let agent = super::agent::AgentService::new(
        space_database,
        space_root.join("agent").join("artifacts"),
        &host,
        &windows,
    )
    .map_err(|error| std::io::Error::other(error.message))?;
    agent
        .register_gateway()
        .map_err(|error| std::io::Error::other(error.message))?;
    let transfer = super::transfer_service::TransferService::new(
        Arc::clone(&windows),
        Arc::clone(&host),
        space_root.join("transfers"),
    )
    .map_err(std::io::Error::other)?;
    app.manage(Arc::clone(&windows.alias.kernels));
    app.manage(Arc::clone(&windows.shard.kernels));
    app.manage(Arc::clone(&windows.camoufox.kernels));
    app.manage(super::aliasmode_kernels::FirefoxKernelService(Arc::clone(
        &windows.alias.firefox_kernels,
    )));
    app.manage(Arc::clone(&windows.alias.font_packs));
    windows.watch_sessions();
    let windows_for_sync = Arc::clone(&windows);
    app.manage(windows);
    app.manage(Arc::new(transfer));
    app.manage(Arc::new(license_service));
    agent.start();
    app.manage(agent);
    super::team_sync::initialize(
        app,
        shared_root,
        space_root,
        windows_for_sync,
        Arc::clone(&host),
    )
    .map_err(std::io::Error::other)?;
    Ok(())
}

/// Retains the operating-system lock for the application lifetime, allowing explicit release right before a space-switch relaunch.
pub(crate) struct WorkspaceLock(std::sync::Mutex<Option<std::fs::File>>);

pub(crate) fn release_workspace_lock(app: &tauri::AppHandle) {
    if let Some(lock) = app.try_state::<WorkspaceLock>()
        && let Ok(mut guard) = lock.0.lock()
    {
        let _ = guard.take();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn input(method: &str, capability: &str) -> CallInput {
        CallInput {
            id: "studio.vinted-accounts".into(),
            capability: capability.into(),
            method: method.into(),
            payload: json!({"windowId":"fixture-window"}),
            deadline_ms: None,
            expected_identity: None,
        }
    }

    #[test]
    fn generic_webview_rpc_rejects_the_host_private_window_cleanup_hook() {
        for capability in ["account.pool", "proxy.provider"] {
            assert!(webview_capability(&input("window.detach", capability)).is_err());
        }
        assert!(webview_capability(&input("vinted.accounts.unbind", "account.pool")).is_ok());
    }

    #[test]
    fn generic_webview_rpc_keeps_transfer_and_proxy_resolution_private() {
        assert!(webview_capability(&input("proxy.resolve", "proxy.provider")).is_err());
        assert!(webview_capability(&input("transfer.export", "account.pool")).is_err());
        assert!(webview_capability(&input("sync.offer", "window.sync")).is_err());
        for method in [
            "sync.collections",
            "sync.records.list",
            "sync.records.get",
            "sync.records.apply",
            "sync.records.delete",
            "sync.blobs.get",
            "sync.blobs.apply",
        ] {
            assert!(webview_capability(&input(method, "account.pool")).is_err());
        }
        for method in [
            "configuration.export",
            "configuration.validate",
            "configuration.import",
        ] {
            assert!(webview_capability(&input(method, "window.sync")).is_ok());
        }
        assert!(webview_capability(&input("configuration.sync.offer", "window.sync")).is_err());
    }

    #[test]
    fn every_ui_method_requires_the_scoped_ui_gateway() {
        for method in [
            "ui.view.open",
            "ui.tasks.poll",
            "ui.tasks.cancel",
            "ui.profile.status",
            "ui.future.method",
        ] {
            assert!(webview_capability(&input(method, "account.pool")).is_err());
            assert!(webview_method_capability(Capability::AccountPool, method).is_err());
        }
    }

    #[test]
    fn webview_rpc_cannot_forge_agent_steps_observations_or_publications() {
        for capability in [
            "sales.agent",
            "account.pool",
            "product.catalog",
            "proxy.provider",
        ] {
            for method in [
                "salesAgent.jobs.step",
                "salesAgent.notifications.send",
                "vinted.accounts.observations.record",
                "products.publications.record",
            ] {
                assert!(webview_capability(&input(method, capability)).is_err());
            }
        }
        assert!(webview_capability(&input("salesAgent.settings.get", "sales.agent")).is_ok());
    }

    #[test]
    fn webview_call_preserves_structured_plugin_failure() {
        use super::super::plugin_host::process::ProcessError;

        let failure = call_failure(HostError::Process(ProcessError::Plugin(
            PluginErrorPayload::new("PERMISSION_DENIED", "Missing mail permission", false),
        )));
        assert_eq!(
            serde_json::to_value(failure).unwrap(),
            json!({
                "code": "PERMISSION_DENIED",
                "message": "Missing mail permission",
                "retryable": false
            })
        );
        let missing = call_failure(HostError::NotInstalled);
        assert_eq!(missing.code, "NOT_CONFIGURED");
        assert!(!missing.retryable);
    }

    #[test]
    fn automation_http_policy_blocks_configuration_and_privileged_hooks() {
        for (cap, method) in [
            (Capability::EmailProvider, ""),
            (Capability::EmailProvider, " email.accounts.list"),
            (Capability::EmailProvider, "email\naccounts"),
            (Capability::EmailProvider, "configuration.export"),
            (Capability::EmailProvider, "configuration.import"),
            (Capability::EmailProvider, "configuration.validate"),
            (Capability::AccountPool, "ui.view.open"),
            (Capability::AccountPool, "sync.records.list"),
            (Capability::AccountPool, "window.detach"),
            (Capability::ProxyProvider, "proxy.resolve"),
            (Capability::WindowSync, "transfer.export"),
            (Capability::SalesAgent, "salesAgent.jobs.step"),
            (Capability::SalesAgent, "salesAgent.settings.get"),
        ] {
            if cap == Capability::SalesAgent && method == "salesAgent.settings.get" {
                assert!(automation_http_method_capability(cap, method).is_ok());
            } else {
                assert!(
                    automation_http_method_capability(cap, method).is_err(),
                    "expected {method} to be rejected"
                );
            }
        }
        for (cap, method) in [
            (Capability::EmailProvider, "email.accounts.list"),
            (Capability::EmailProvider, "email.messages.get"),
            (Capability::VerificationProvider, "sim8.records.list"),
            (Capability::VerificationProvider, "sim8.sms.read"),
            (Capability::AccountPool, "vinted.accounts.list"),
            (Capability::AddressGenerator, "address.saved.list"),
            (Capability::VirtualCard, "virtualCards.list"),
            (Capability::ProxyProvider, "proxy.picker.list"),
        ] {
            assert!(
                automation_http_method_capability(cap, method).is_ok(),
                "expected {method} to be allowed"
            );
            assert!(is_http_callable_method(&[cap], method));
        }
        assert!(!is_http_callable_method(
            &[Capability::EmailProvider],
            "configuration.export"
        ));
    }
}
