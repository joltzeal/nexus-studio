pub mod commands;
pub mod dto;
pub mod mentions;
pub mod p0_p2;
pub mod policy;
pub mod scheduler;
pub mod schema;
pub mod service;
pub mod store;
pub mod tools;
pub mod worker;

pub use service::AssistantService;

use crate::core::agent::AgentService;
use crate::core::automation::AutomationService;
use crate::core::browser::lease::ProfileAutomationLeaseRegistry;
use crate::core::group_store::GroupStore;
use crate::core::plugin_host::PluginHost;
use crate::core::runtime_paths::RuntimePaths;
use crate::core::script_tasks::{SHARD_MOTION_SOURCE, ScriptTaskService};
use crate::core::window_service::WindowService;
use crate::core::workspace_paths::{
    active_space_root, assistant_attachments_dir, assistant_database_path, assistant_exports_dir,
    database_path,
};
use std::fs;
use std::sync::Arc;
use tauri::Manager;
use tools::WorkbenchTools;

pub fn initialize(app: &tauri::App) -> Result<(), String> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|_| "无法定位应用数据目录".to_string())?;
    let space_root = active_space_root(&app_data)?;
    let db_path = assistant_database_path(&space_root);
    let attachments_dir = assistant_attachments_dir(&space_root);
    let exports_dir = assistant_exports_dir(&space_root);
    let raccoon_db_path = database_path(&space_root);
    let runtime = RuntimePaths::for_app(app)?;

    let windows = app
        .try_state::<Arc<WindowService>>()
        .map(|s| Arc::clone(&s))
        .ok_or_else(|| "窗口服务尚未初始化".to_string())?;
    let groups = app
        .try_state::<GroupStore>()
        .map(|s| s.inner().clone())
        .ok_or_else(|| "分组存储尚未初始化".to_string())?;
    let plugins = app
        .try_state::<Arc<PluginHost>>()
        .map(|s| Arc::clone(&s))
        .ok_or_else(|| "插件宿主尚未初始化".to_string())?;
    let leases = app
        .try_state::<Arc<ProfileAutomationLeaseRegistry>>()
        .map(|s| Arc::clone(&s))
        .unwrap_or_else(|| Arc::new(ProfileAutomationLeaseRegistry::new()));
    let automation = app
        .try_state::<Arc<AutomationService>>()
        .map(|s| Arc::clone(&s));
    let script_tasks = app
        .try_state::<Arc<ScriptTaskService>>()
        .map(|s| Arc::clone(&s));
    let sales_agent = app.try_state::<Arc<AgentService>>().map(|s| Arc::clone(&s));
    let sales_agent_for_attach = sales_agent.clone();

    let shard_motion_path = {
        let dir = space_root.join("assistant-runtime");
        let path = dir.join("shard-motion.mjs");
        if fs::create_dir_all(&dir).is_ok() && fs::write(&path, SHARD_MOTION_SOURCE).is_ok() {
            Some(path)
        } else {
            None
        }
    };

    let tools = Arc::new(WorkbenchTools {
        windows,
        groups,
        plugins,
        leases,
        automation,
        script_tasks,
        sales_agent,
        raccoon_db_path,
        shard_motion_path,
        app_handle: Some(app.handle().clone()),
    });

    let service = Arc::new(
        AssistantService::open_with_exports(db_path, attachments_dir, exports_dir, runtime, tools)
            .map_err(|err| err.message)?,
    );
    if let Some(agent) = sales_agent_for_attach {
        agent.attach_assistant(&service);
    }
    service.start_scheduler();
    app.manage(service);
    Ok(())
}
