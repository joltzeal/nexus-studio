use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use crate::core::agent::AgentService;
use crate::core::agent::dto::{BatchGetInput, ControlAction, ControlInput, EventsInput, PageInput};
use crate::core::automation::AutomationService;
use crate::core::browser::lease::{
    DEFAULT_ASSISTANT_LEASE_IDLE_TIMEOUT, LeaseOwnerKind, ProfileAutomationLeaseRegistry,
};
use crate::core::browser::provider::{BrowserProviderId, ProxyMode, WindowState};
use crate::core::browser::proxy_library::ProxyLibrary;
use crate::core::group_store::{FolderAppearance, GroupStore};
use crate::core::plugin_host::PluginHost;
use crate::core::plugin_host::manifest::Capability;
use crate::core::plugin_service::{self, CallInput};
use crate::core::script_tasks::{ScriptRunRequest, ScriptTaskService};
use crate::core::window_service::{CreateWindowInput, MoveWindowsGroupInput, WindowService};
use crate::core::window_store::WindowSettings;
use crate::core::workbench_tags::TagLibrary;
use crate::core::workbench_trash;

use super::dto::{AssistantError, AssistantResult};
use super::policy::redact_sensitive_json;

pub struct WorkbenchTools {
    pub windows: Arc<WindowService>,
    pub groups: GroupStore,
    pub plugins: Arc<PluginHost>,
    pub leases: Arc<ProfileAutomationLeaseRegistry>,
    pub automation: Option<Arc<AutomationService>>,
    pub script_tasks: Option<Arc<ScriptTaskService>>,
    pub sales_agent: Option<Arc<AgentService>>,
    pub raccoon_db_path: PathBuf,
    pub shard_motion_path: Option<PathBuf>,
}

#[derive(Debug, Clone)]
pub struct BrowserLeaseTarget {
    pub connection_id: String,
    pub profile_id: String,
    pub profile_name: String,
    pub provider_id: String,
    pub cdp_ws_url: String,
    pub lease_id: String,
    pub reused_cdp: bool,
    pub shard_motion_path: Option<String>,
}

pub struct ToolExecutionOutput {
    pub outcome: String,
    pub summary: String,
    pub model_content: Value,
    pub detail: Option<Value>,
    pub ui_intent: Option<Value>,
}

fn require_str<'a>(args: &'a Value, key: &str) -> AssistantResult<&'a str> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AssistantError::new("invalid_args", format!("缺少必填参数 `{key}`")))
}

fn optional_str<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn string_vec(args: &Value, key: &str) -> Vec<String> {
    args.get(key)
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn redact_proxy_entry(entry: &crate::core::browser::proxy_library::ProxyEntry) -> Value {
    json!({
        "id": entry.id,
        "name": entry.name,
        "kind": entry.kind,
        "host": entry.host,
        "port": entry.port,
        "hasAuth": !entry.username.is_empty() || !entry.password.is_empty(),
        "country": entry.country,
        "notes": entry.notes,
    })
}

impl WorkbenchTools {
    pub fn tool_definitions(&self) -> Vec<Value> {
        vec![
            json!({
                "name": "list_connections",
                "description": "List all configured Raccoon browser Workspace connections with providerId, enabled status, and capabilities.",
                "inputSchema": { "type": "object", "properties": {} }
            }),
            json!({
                "name": "probe_connection",
                "description": "Probe connectivity and readiness of a specific browser Workspace connectionId.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId"],
                    "properties": { "connectionId": { "type": "string" } }
                }
            }),
            json!({
                "name": "list_profiles",
                "description": "List Profiles in a specific Workspace connectionId (never mixes across Workspaces).",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "query": { "type": "string", "description": "Optional substring filter by name or note" },
                        "runningOnly": { "type": "boolean" }
                    }
                }
            }),
            json!({
                "name": "get_profile",
                "description": "Read detailed metadata and observed runtime state of one Profile by connectionId and profileId (Raccoon UUID).",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "create_profile",
                "description": "Create a new browser Profile in the given Workspace connectionId with optional proxyId, folderId, and note.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "name"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "name": { "type": "string" },
                        "proxyId": { "type": "string" },
                        "folderId": { "type": "string" },
                        "note": { "type": "string" },
                        "color": { "type": "string" },
                        "pinned": { "type": "boolean" }
                    }
                }
            }),
            json!({
                "name": "update_profile_note",
                "description": "Update the saved note on a Profile.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId", "note"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "note": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "pin_profile",
                "description": "Pin or unpin a Profile in its Workspace.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId", "pinned"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "pinned": { "type": "boolean" }
                    }
                }
            }),
            json!({
                "name": "start_profile",
                "description": "Start a Profile browser environment. Set confirmDirect=true only if launching without a proxy has been explicitly approved.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "confirmDirect": { "type": "boolean" }
                    }
                }
            }),
            json!({
                "name": "stop_profile",
                "description": "Stop a running Profile browser environment.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "move_profiles_to_folder",
                "description": "Move one or more Profiles in a Workspace into a Folder (omit folderId to move back to All Profiles).",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "ids"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "ids": { "type": "array", "items": { "type": "string" } },
                        "folderId": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "trash_profiles",
                "description": "Move one or more Profiles in a Workspace to Trash.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "ids"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "ids": { "type": "array", "items": { "type": "string" } }
                    }
                }
            }),
            json!({
                "name": "list_trash",
                "description": "List Profiles currently in Trash for a Workspace connectionId.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId"],
                    "properties": { "connectionId": { "type": "string" } }
                }
            }),
            json!({
                "name": "restore_trash_profile",
                "description": "Restore a trashed Profile back to its Workspace.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "purge_trash_profile",
                "description": "Irreversibly delete a trashed Profile and its browser environment.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "list_folders",
                "description": "List Folders inside a Workspace connectionId.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId"],
                    "properties": { "connectionId": { "type": "string" } }
                }
            }),
            json!({
                "name": "create_folder",
                "description": "Create a new Folder inside a Workspace connectionId.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "name"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "name": { "type": "string" },
                        "note": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "delete_folder",
                "description": "Delete a Folder inside a Workspace connectionId.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "folderId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "folderId": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "list_tags",
                "description": "List Tags registered in a Workspace connectionId.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId"],
                    "properties": { "connectionId": { "type": "string" } }
                }
            }),
            json!({
                "name": "assign_tags",
                "description": "Assign tagIds to a Profile in a Workspace.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId", "tagIds"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "tagIds": { "type": "array", "items": { "type": "string" } }
                    }
                }
            }),
            json!({
                "name": "list_proxies",
                "description": "List saved proxies from the global proxy library (credentials stripped).",
                "inputSchema": { "type": "object", "properties": {} }
            }),
            json!({
                "name": "proxy_usage",
                "description": "Inspect which Profiles reference each saved global proxy.",
                "inputSchema": { "type": "object", "properties": {} }
            }),
            json!({
                "name": "test_proxy",
                "description": "Test reachability and exit IP of a saved global proxy by proxyId.",
                "inputSchema": {
                    "type": "object",
                    "required": ["proxyId"],
                    "properties": { "proxyId": { "type": "string" } }
                }
            }),
            json!({
                "name": "change_proxy_ip",
                "description": "Trigger the configured Change IP rotation URL for a saved global proxy.",
                "inputSchema": {
                    "type": "object",
                    "required": ["proxyId"],
                    "properties": { "proxyId": { "type": "string" } }
                }
            }),
            json!({
                "name": "list_automation_projects",
                "description": "List internal automation projects in a Workspace connectionId.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId"],
                    "properties": { "connectionId": { "type": "string" } }
                }
            }),
            json!({
                "name": "get_automation_status",
                "description": "Check running status of an internal automation project.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "projectId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "projectId": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "run_automation_project",
                "description": "Run an internal automation project inside a Workspace.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "projectId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "projectId": { "type": "string" },
                        "confirmDirect": { "type": "boolean" }
                    }
                }
            }),
            json!({
                "name": "stop_automation_project",
                "description": "Stop a running internal automation project.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "projectId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "projectId": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "list_script_packs",
                "description": "List imported browser script task packs and their descriptors.",
                "inputSchema": { "type": "object", "properties": {} }
            }),
            json!({
                "name": "list_script_runs",
                "description": "List recent script task execution records (redacted).",
                "inputSchema": {
                    "type": "object",
                    "properties": { "connectionId": { "type": "string" } }
                }
            }),
            json!({
                "name": "run_script_task",
                "description": "Execute a script task on a Chromium Profile under an exclusive CDP lease.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId", "packId", "taskId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "packId": { "type": "string" },
                        "taskId": { "type": "string" },
                        "dryRun": { "type": "boolean" },
                        "confirmDirect": { "type": "boolean" },
                        "fields": { "type": "object" }
                    }
                }
            }),
            json!({
                "name": "list_plugins",
                "description": "List installed Raccoon plugins, their states, and granted capabilities.",
                "inputSchema": { "type": "object", "properties": {} }
            }),
            json!({
                "name": "call_plugin",
                "description": "Invoke an allowed RPC method on an installed plugin through Rust PluginHost guards (blocks secrets, config export, and unsafe internal methods).",
                "inputSchema": {
                    "type": "object",
                    "required": ["pluginId", "capability", "method"],
                    "properties": {
                        "pluginId": { "type": "string" },
                        "capability": { "type": "string" },
                        "method": { "type": "string" },
                        "payload": { "type": "object" }
                    }
                }
            }),
            json!({
                "name": "sales_agent_list_batches",
                "description": "List Ecom Sales Agent batches and summary statuses (read-only).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "connectionId": { "type": "string" },
                        "page": { "type": "integer" },
                        "pageSize": { "type": "integer" }
                    }
                }
            }),
            json!({
                "name": "sales_agent_get_batch",
                "description": "Read details and job progress of a specific Sales Agent batch.",
                "inputSchema": {
                    "type": "object",
                    "required": ["batchId"],
                    "properties": {
                        "batchId": { "type": "string" },
                        "page": { "type": "integer" },
                        "pageSize": { "type": "integer" }
                    }
                }
            }),
            json!({
                "name": "sales_agent_events",
                "description": "Read recent execution events of a Sales Agent batch using cursor pagination.",
                "inputSchema": {
                    "type": "object",
                    "required": ["batchId"],
                    "properties": {
                        "batchId": { "type": "string" },
                        "cursor": { "type": "integer", "minimum": 0 },
                        "limit": { "type": "integer", "minimum": 1, "maximum": 200 }
                    }
                }
            }),
            json!({
                "name": "sales_agent_control",
                "description": "Pause, resume, or cancel/stop a Sales Agent batch (always requires human approval).",
                "inputSchema": {
                    "type": "object",
                    "required": ["batchId", "action"],
                    "properties": {
                        "batchId": { "type": "string" },
                        "action": { "type": "string", "enum": ["pause", "resume", "cancel", "stop"] }
                    }
                }
            }),
            json!({
                "name": "workbench_navigate",
                "description": "Ask the Raccoon desktop UI to navigate to a page, open a Profile Peek, Proxy Peek, or Sales Agent batch.",
                "inputSchema": {
                    "type": "object",
                    "required": ["intent"],
                    "properties": {
                        "intent": {
                            "type": "string",
                            "enum": ["open_profile_peek", "navigate_section", "open_sales_agent", "open_proxy_peek", "open_settings_tab"]
                        },
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "proxyId": { "type": "string" },
                        "section": { "type": "string" },
                        "batchId": { "type": "string" },
                        "tab": { "type": "string" }
                    }
                }
            }),
            // ── Direct Browser Page Control (Chromium CDP + Shared Lease) ──
            json!({
                "name": "browser_tabs_list",
                "description": "List open browser tabs (index, title, url, active) in a Chromium-backed Profile via its exclusive CDP lease.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "confirmDirect": { "type": "boolean" }
                    }
                }
            }),
            json!({
                "name": "browser_snapshot",
                "description": "Read a compact ARIA accessibility tree + [eN] interactive element refs of the active page (password values are automatically redacted and web content is framed as untrusted). Always call this before clicking or typing.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "maxChars": { "type": "integer", "minimum": 500, "maximum": 14000 },
                        "confirmDirect": { "type": "boolean" }
                    }
                }
            }),
            json!({
                "name": "browser_screenshot",
                "description": "Capture a screenshot of the active browser page and store it as an assistant attachment.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "fullPage": { "type": "boolean" },
                        "confirmDirect": { "type": "boolean" }
                    }
                }
            }),
            json!({
                "name": "browser_extract_text",
                "description": "Extract clean visible text from the active page or a specific CSS selector (framed as untrusted web content).",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "selector": { "type": "string" },
                        "maxChars": { "type": "integer", "minimum": 200, "maximum": 14000 },
                        "confirmDirect": { "type": "boolean" }
                    }
                }
            }),
            json!({
                "name": "browser_navigate",
                "description": "Navigate the active tab of the Profile to an http:// or https:// URL.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId", "url"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "url": { "type": "string" },
                        "waitUntil": { "type": "string", "enum": ["domcontentloaded", "load", "networkidle"] },
                        "confirmDirect": { "type": "boolean" }
                    }
                }
            }),
            json!({
                "name": "browser_tab_open",
                "description": "Open a new browser tab, optionally navigating to an http:// or https:// URL.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "url": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "browser_tab_switch",
                "description": "Switch active focus to the tab at tabIndex (from browser_tabs_list).",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId", "tabIndex"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "tabIndex": { "type": "integer", "minimum": 0 }
                    }
                }
            }),
            json!({
                "name": "browser_tab_close",
                "description": "Close the tab at tabIndex (refuses to close the last remaining tab).",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId", "tabIndex"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "tabIndex": { "type": "integer", "minimum": 0 }
                    }
                }
            }),
            json!({
                "name": "browser_click",
                "description": "Click an element by snapshot ref (e.g. 'e12') or CSS selector. Set riskySubmit=true when clicking publish, delete, checkout, or payment submit buttons.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "ref": { "type": "string" },
                        "selector": { "type": "string" },
                        "riskySubmit": { "type": "boolean" }
                    }
                }
            }),
            json!({
                "name": "browser_hover",
                "description": "Hover the pointer over an element by snapshot ref or CSS selector.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "ref": { "type": "string" },
                        "selector": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "browser_type",
                "description": "Fill or type text into an input/textarea by snapshot ref or CSS selector. Set riskySubmit=true if pressing Enter submits a high-impact form.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId", "text"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "ref": { "type": "string" },
                        "selector": { "type": "string" },
                        "text": { "type": "string" },
                        "clear": { "type": "boolean" },
                        "pressEnter": { "type": "boolean" },
                        "riskySubmit": { "type": "boolean" }
                    }
                }
            }),
            json!({
                "name": "browser_select",
                "description": "Select an option value or label in a <select> element by snapshot ref or CSS selector.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId", "value"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "ref": { "type": "string" },
                        "selector": { "type": "string" },
                        "value": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "browser_scroll",
                "description": "Scroll the active page vertically or horizontally, or scroll a referenced element into view.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "deltaY": { "type": "integer" },
                        "deltaX": { "type": "integer" },
                        "ref": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "browser_wait",
                "description": "Wait for a short delay (ms <= 15000), a CSS selector, or text to appear on the page.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "ms": { "type": "integer", "minimum": 50, "maximum": 15000 },
                        "selector": { "type": "string" },
                        "text": { "type": "string" },
                        "timeoutMs": { "type": "integer", "minimum": 500, "maximum": 30000 }
                    }
                }
            }),
            json!({
                "name": "browser_press_key",
                "description": "Press a keyboard key (e.g. 'Enter', 'Escape', 'Tab', 'PageDown') on the active page.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId", "key"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "key": { "type": "string" },
                        "riskySubmit": { "type": "boolean" }
                    }
                }
            }),
            json!({
                "name": "browser_evaluate",
                "description": "High-risk (L2 approval required): evaluate a read/inspection JavaScript expression on the active page and return a JSON-serializable result.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId", "expression"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "expression": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "browser_restart_for_cdp",
                "description": "High-risk (L2 approval required): stop a manually running Profile that has no CDP port and restart it with controlled automation enabled.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "confirmDirect": { "type": "boolean" }
                    }
                }
            }),
            json!({
                "name": "browser_request_human_takeover",
                "description": "Pause automation and ask the user to complete login, 2FA, CAPTCHA/human verification, or payment directly in the browser window. NEVER attempt to bypass CAPTCHAs or complete payment yourself.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId", "reason"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "reason": { "type": "string" },
                        "url": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "browser_close_lease",
                "description": "Release the assistant's exclusive browser automation lease and disconnect CDP without closing the user's browser window.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" }
                    }
                }
            }),
        ]
    }

    pub async fn ensure_browser_cdp_lease(
        &self,
        connection_id: &str,
        profile_id: &str,
        session_id: &str,
        confirm_direct: bool,
        restart_if_no_cdp: bool,
    ) -> AssistantResult<BrowserLeaseTarget> {
        let windows = Arc::clone(&self.windows);
        let cid = connection_id.to_string();
        let pid = profile_id.to_string();
        let profile = tokio::task::spawn_blocking(move || windows.get_summary(&cid, &pid))
            .await
            .map_err(|_| AssistantError::new("task_join", "读取 Profile 状态任务中断"))?
            .map_err(|e| AssistantError::new(e.code, e.message))?;

        let is_alias_firefox = profile.provider_id == BrowserProviderId::AliasMode
            && profile
                .settings
                .alias_engine
                .as_deref()
                .is_some_and(|e| e.eq_ignore_ascii_case("firefox"));
        if profile.provider_id == BrowserProviderId::Camoufox || is_alias_firefox {
            return Err(AssistantError::new(
                "cdp_unsupported",
                "该 Profile 使用 Firefox/Camoufox 内核，当前不支持 Chromium CDP 网页直控",
            ));
        }

        let session_short: String = session_id.chars().take(8).collect();
        let (lease_id, _reused_lease) = self
            .leases
            .acquire_or_refresh(
                profile_id,
                connection_id,
                LeaseOwnerKind::Assistant,
                session_id,
                format!("会话 {session_short}"),
                Some(DEFAULT_ASSISTANT_LEASE_IDLE_TIMEOUT),
            )
            .map_err(|conflict| AssistantError::new(conflict.code, conflict.message))?;

        let existing_cdp = {
            let windows = Arc::clone(&self.windows);
            let cid = connection_id.to_string();
            let pid = profile_id.to_string();
            tokio::task::spawn_blocking(move || {
                windows
                    .cdp_info(&cid, &pid)
                    .ok()
                    .map(|info| info.web_socket_debugger_url)
                    .filter(|u| !u.is_empty())
            })
            .await
            .map_err(|_| AssistantError::new("task_join", "读取 CDP 端点任务中断"))?
        };

        let (cdp_ws_url, reused_cdp) = if let Some(ws) = existing_cdp {
            (ws, true)
        } else if profile.state == WindowState::Running && !restart_if_no_cdp {
            self.leases
                .release(profile_id, LeaseOwnerKind::Assistant, session_id);
            return Err(AssistantError::new(
                "manual_running_no_cdp",
                "该 Profile 当前为手动运行且未开启受控 CDP 调试端口。请调用 `browser_restart_for_cdp` 请求用户批准后再重启开启调试通道。",
            ));
        } else {
            let windows = Arc::clone(&self.windows);
            let cid = connection_id.to_string();
            let pid = profile_id.to_string();
            let need_stop = profile.state == WindowState::Running && restart_if_no_cdp;
            let start_res = tokio::task::spawn_blocking(move || {
                if need_stop {
                    windows.stop(&pid)?;
                }
                windows.start_window_with_automation_options(
                    &pid,
                    None,
                    false,
                    true,
                    confirm_direct,
                )?;
                let info = windows.cdp_info(&cid, &pid)?;
                Ok::<String, crate::core::browser::provider::BrowserError>(
                    info.web_socket_debugger_url,
                )
            })
            .await
            .map_err(|_| AssistantError::new("task_join", "启动受控浏览器任务中断"))?;

            match start_res {
                Ok(ws) if !ws.is_empty() => {
                    self.windows.notify_workspace_changed(connection_id);
                    (ws, false)
                }
                Ok(_) => {
                    self.leases
                        .release(profile_id, LeaseOwnerKind::Assistant, session_id);
                    return Err(AssistantError::new(
                        "cdp_unavailable",
                        "浏览器已启动但未返回可用的 CDP 调试地址",
                    ));
                }
                Err(err) => {
                    self.leases
                        .release(profile_id, LeaseOwnerKind::Assistant, session_id);
                    return Err(AssistantError::new(err.code, err.message));
                }
            }
        };

        Ok(BrowserLeaseTarget {
            connection_id: connection_id.to_string(),
            profile_id: profile_id.to_string(),
            profile_name: profile.name,
            provider_id: profile.provider_id.as_str().to_string(),
            cdp_ws_url,
            lease_id,
            reused_cdp,
            shard_motion_path: if profile.provider_id == BrowserProviderId::ShardBrowser {
                self.shard_motion_path
                    .as_ref()
                    .map(|p| p.to_string_lossy().to_string())
            } else {
                None
            },
        })
    }

    pub async fn execute(
        &self,
        tool_name: &str,
        args: &Value,
        operation_id: &str,
    ) -> AssistantResult<ToolExecutionOutput> {
        match tool_name {
            "list_connections" => {
                let connections = self
                    .windows
                    .connections
                    .list()
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                let list: Vec<Value> = connections
                    .into_iter()
                    .map(|c| {
                        let caps = self
                            .windows
                            .registry
                            .get(c.provider_id)
                            .ok()
                            .map(|p| p.capabilities());
                        json!({
                            "id": c.id,
                            "name": c.name,
                            "providerId": c.provider_id,
                            "enabled": c.enabled,
                            "capabilities": caps,
                        })
                    })
                    .collect();
                let count = list.len();
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("共读取 {count} 个浏览器工作区连接"),
                    model_content: Value::Array(list.clone()),
                    detail: Some(Value::Array(list)),
                    ui_intent: None,
                })
            }
            "probe_connection" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let windows = Arc::clone(&self.windows);
                let probe = tokio::task::spawn_blocking(move || windows.probe_connection(&conn_id))
                    .await
                    .map_err(|_| AssistantError::new("task_join", "探测任务中断"))?
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                let val = serde_json::to_value(&probe).unwrap_or(Value::Null);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: if probe.connected {
                        "连接探测可达".into()
                    } else {
                        format!("连接不可达: {}", probe.message)
                    },
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "list_profiles" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let query = optional_str(args, "query").map(|s| s.to_lowercase());
                let running_only = args
                    .get("runningOnly")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let windows = Arc::clone(&self.windows);
                let list = tokio::task::spawn_blocking(move || windows.list(Some(&conn_id)))
                    .await
                    .map_err(|_| AssistantError::new("task_join", "读取 Profile 列表中断"))?
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                let filtered: Vec<Value> = list
                    .into_iter()
                    .filter(|w| {
                        if running_only && format!("{:?}", w.state).to_lowercase() != "running" {
                            return false;
                        }
                        if let Some(q) = &query {
                            let hay =
                                format!("{} {} {}", w.name, w.id, w.settings.note).to_lowercase();
                            return hay.contains(q);
                        }
                        true
                    })
                    .map(|w| {
                        json!({
                            "id": w.id,
                            "name": w.name,
                            "connectionId": w.connection_id,
                            "providerId": w.provider_id,
                            "state": w.state,
                            "groupId": w.group_id,
                            "pinned": w.pinned,
                            "color": w.color,
                            "tagIds": w.tag_ids,
                            "proxyMode": w.proxy_mode,
                            "proxyId": w.proxy_id,
                            "note": w.settings.note,
                        })
                    })
                    .collect();
                let count = filtered.len();
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("找到 {count} 个 Profile"),
                    model_content: Value::Array(filtered.clone()),
                    detail: Some(Value::Array(filtered)),
                    ui_intent: None,
                })
            }
            "get_profile" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let profile_id = require_str(args, "profileId")?.to_string();
                let windows = Arc::clone(&self.windows);
                let profile =
                    tokio::task::spawn_blocking(move || windows.get_summary(&conn_id, &profile_id))
                        .await
                        .map_err(|_| AssistantError::new("task_join", "读取 Profile 详情中断"))?
                        .map_err(|e| AssistantError::new(e.code, e.message))?;
                let val =
                    redact_sensitive_json(&serde_json::to_value(&profile).unwrap_or(Value::Null));
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已读取 Profile「{}」", profile.name),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "create_profile" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let name = require_str(args, "name")?.to_string();
                let proxy_id = optional_str(args, "proxyId").map(str::to_string);
                let folder_id = optional_str(args, "folderId").map(str::to_string);
                let color = optional_str(args, "color").map(str::to_string);
                let pinned = args.get("pinned").and_then(Value::as_bool);
                let note = optional_str(args, "note").unwrap_or("").to_string();
                let settings = WindowSettings {
                    note,
                    ..WindowSettings::default()
                };
                let proxy_mode = if proxy_id.is_some() {
                    ProxyMode::Manual
                } else {
                    ProxyMode::Direct
                };
                let input = CreateWindowInput {
                    operation_id: operation_id.to_string(),
                    connection_id: conn_id.clone(),
                    temporary: false,
                    name,
                    color,
                    pinned,
                    tag_ids: None,
                    extension_ids: None,
                    proxy_mode,
                    proxy: None,
                    proxy_id,
                    proxy_plugin: None,
                    proxy_endpoint: None,
                    settings,
                    group_id: folder_id,
                    kernel_version: None,
                };
                let windows = Arc::clone(&self.windows);
                let created = tokio::task::spawn_blocking(move || windows.create(input))
                    .await
                    .map_err(|_| AssistantError::new("task_join", "创建 Profile 任务中断"))?
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.windows.notify_workspace_changed(&conn_id);
                let val = json!({
                    "id": created.id,
                    "name": created.name,
                    "connectionId": created.connection_id,
                    "state": created.state,
                });
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已创建 Profile「{}」({})", created.name, created.id),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: Some(json!({
                        "intent": "open_profile_peek",
                        "connectionId": conn_id,
                        "profileId": created.id,
                    })),
                })
            }
            "update_profile_note" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let profile_id = require_str(args, "profileId")?.to_string();
                let note = args
                    .get("note")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let windows = Arc::clone(&self.windows);
                let pid_check = profile_id.clone();
                let conn_check = conn_id.clone();
                tokio::task::spawn_blocking(move || {
                    let _ = windows.get_summary(&conn_check, &pid_check)?;
                    windows.update_note(&pid_check, &note)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "更新备注任务中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.windows.notify_workspace_changed(&conn_id);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已更新 Profile ({profile_id}) 备注"),
                    model_content: json!({ "profileId": profile_id, "updated": true }),
                    detail: None,
                    ui_intent: None,
                })
            }
            "pin_profile" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let profile_id = require_str(args, "profileId")?.to_string();
                let pinned = args.get("pinned").and_then(Value::as_bool).unwrap_or(true);
                let windows = Arc::clone(&self.windows);
                let conn_copy = conn_id.clone();
                let pid_copy = profile_id.clone();
                tokio::task::spawn_blocking(move || windows.set_pin(&conn_copy, &pid_copy, pinned))
                    .await
                    .map_err(|_| AssistantError::new("task_join", "置顶任务中断"))?
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.windows.notify_workspace_changed(&conn_id);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: if pinned {
                        format!("已置顶 Profile ({profile_id})")
                    } else {
                        format!("已取消置顶 Profile ({profile_id})")
                    },
                    model_content: json!({ "profileId": profile_id, "pinned": pinned }),
                    detail: None,
                    ui_intent: None,
                })
            }
            "start_profile" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let profile_id = require_str(args, "profileId")?.to_string();
                let confirm_direct = args
                    .get("confirmDirect")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let windows = Arc::clone(&self.windows);
                let conn_check = conn_id.clone();
                let pid_check = profile_id.clone();
                tokio::task::spawn_blocking(move || {
                    let _ = windows.get_summary(&conn_check, &pid_check)?;
                    windows.start_window_with_password_options(
                        &pid_check,
                        None,
                        false,
                        confirm_direct,
                    )
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "启动 Profile 任务中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.windows.notify_workspace_changed(&conn_id);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已发起启动 Profile ({profile_id})"),
                    model_content: json!({ "profileId": profile_id, "started": true }),
                    detail: None,
                    ui_intent: None,
                })
            }
            "stop_profile" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let profile_id = require_str(args, "profileId")?.to_string();
                let windows = Arc::clone(&self.windows);
                let conn_check = conn_id.clone();
                let pid_check = profile_id.clone();
                tokio::task::spawn_blocking(move || {
                    let _ = windows.get_summary(&conn_check, &pid_check)?;
                    windows.stop(&pid_check)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "停止 Profile 任务中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                let _ = self
                    .leases
                    .release_if_owner_kind(&profile_id, LeaseOwnerKind::Assistant);
                self.windows.notify_workspace_changed(&conn_id);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已停止 Profile ({profile_id})"),
                    model_content: json!({ "profileId": profile_id, "stopped": true }),
                    detail: None,
                    ui_intent: None,
                })
            }
            "move_profiles_to_folder" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let ids = string_vec(args, "ids");
                if ids.is_empty() {
                    return Err(AssistantError::new(
                        "invalid_args",
                        "缺少要移动的 Profile ID 列表",
                    ));
                }
                let group_id = optional_str(args, "folderId").map(str::to_string);
                let count = ids.len();
                let windows = Arc::clone(&self.windows);
                let input = MoveWindowsGroupInput {
                    connection_id: conn_id.clone(),
                    ids,
                    group_id: group_id.clone(),
                };
                tokio::task::spawn_blocking(move || windows.move_group(input))
                    .await
                    .map_err(|_| AssistantError::new("task_join", "移动 Folder 任务中断"))?
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.windows.notify_workspace_changed(&conn_id);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已将 {count} 个 Profile 移动至指定 Folder"),
                    model_content: json!({ "moved": count, "folderId": group_id }),
                    detail: None,
                    ui_intent: None,
                })
            }
            "trash_profiles" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let ids = string_vec(args, "ids");
                if ids.is_empty() {
                    return Err(AssistantError::new(
                        "invalid_args",
                        "缺少要移入回收站的 Profile ID",
                    ));
                }
                let windows = Arc::clone(&self.windows);
                let conn_copy = conn_id.clone();
                let trashed = tokio::task::spawn_blocking(move || {
                    workbench_trash::trash(&windows, &conn_copy, ids)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "移入回收站任务中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.windows.notify_workspace_changed(&conn_id);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已将 {} 个 Profile 移入回收站", trashed.len()),
                    model_content: json!({ "trashedIds": trashed }),
                    detail: None,
                    ui_intent: None,
                })
            }
            "list_trash" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let windows = Arc::clone(&self.windows);
                let items =
                    tokio::task::spawn_blocking(move || workbench_trash::list(&windows, &conn_id))
                        .await
                        .map_err(|_| AssistantError::new("task_join", "读取回收站中断"))?
                        .map_err(|e| AssistantError::new(e.code, e.message))?;
                let val = serde_json::to_value(&items).unwrap_or_else(|_| json!([]));
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("回收站共有 {} 个 Profile", items.len()),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "restore_trash_profile" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let profile_id = require_str(args, "profileId")?.to_string();
                let windows = Arc::clone(&self.windows);
                let conn_copy = conn_id.clone();
                let pid_copy = profile_id.clone();
                let restored = tokio::task::spawn_blocking(move || {
                    workbench_trash::restore(&windows, &conn_copy, &pid_copy)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "恢复回收站任务中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.windows.notify_workspace_changed(&conn_id);
                let val = serde_json::to_value(&restored).unwrap_or(Value::Null);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已从回收站恢复 Profile ({profile_id})"),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "purge_trash_profile" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let profile_id = require_str(args, "profileId")?.to_string();
                let windows = Arc::clone(&self.windows);
                let conn_copy = conn_id.clone();
                let pid_copy = profile_id.clone();
                tokio::task::spawn_blocking(move || {
                    windows.delete_trashed_profile(&conn_copy, &pid_copy)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "永久删除任务中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.windows.notify_workspace_changed(&conn_id);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已永久删除 Profile ({profile_id})"),
                    model_content: json!({ "purged": true, "profileId": profile_id }),
                    detail: None,
                    ui_intent: None,
                })
            }
            "list_folders" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let windows = Arc::clone(&self.windows);
                let groups = self.groups.clone();
                let folders =
                    tokio::task::spawn_blocking(move || windows.list_folders(&groups, &conn_id))
                        .await
                        .map_err(|_| AssistantError::new("task_join", "读取 Folder 列表中断"))?
                        .map_err(|e| AssistantError::new(e.code, e.message))?;
                let val = serde_json::to_value(&folders).unwrap_or_else(|_| json!([]));
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("共读取 {} 个 Folder", folders.len()),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "create_folder" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let name = require_str(args, "name")?.to_string();
                let note = optional_str(args, "note").unwrap_or("").to_string();
                let windows = Arc::clone(&self.windows);
                let groups = self.groups.clone();
                let conn_copy = conn_id.clone();
                let created = tokio::task::spawn_blocking(move || {
                    windows.create_folder(
                        &groups,
                        &conn_copy,
                        &name,
                        &note,
                        FolderAppearance::default(),
                    )
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "创建 Folder 中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.windows.notify_workspace_changed(&conn_id);
                let val = serde_json::to_value(&created).unwrap_or(Value::Null);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已创建 Folder「{}」", created.name),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "delete_folder" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let folder_id = require_str(args, "folderId")?.to_string();
                let windows = Arc::clone(&self.windows);
                let groups = self.groups.clone();
                let conn_copy = conn_id.clone();
                let fid_copy = folder_id.clone();
                tokio::task::spawn_blocking(move || {
                    windows.delete_folder(&groups, &conn_copy, &fid_copy)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "删除 Folder 中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.windows.notify_workspace_changed(&conn_id);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已删除 Folder ({folder_id})"),
                    model_content: json!({ "deleted": true, "folderId": folder_id }),
                    detail: None,
                    ui_intent: None,
                })
            }
            "list_tags" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let db_path = self.raccoon_db_path.clone();
                let tag_state =
                    tokio::task::spawn_blocking(move || TagLibrary::new(db_path).list(&conn_id))
                        .await
                        .map_err(|_| AssistantError::new("task_join", "读取标签列表中断"))?
                        .map_err(|e| AssistantError::new(e.code, e.message))?;
                let val = serde_json::to_value(&tag_state).unwrap_or_else(|_| json!({}));
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("共读取 {} 个标签", tag_state.tags.len()),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "assign_tags" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let profile_id = require_str(args, "profileId")?.to_string();
                let tag_ids = string_vec(args, "tagIds");
                let db_path = self.raccoon_db_path.clone();
                let conn_copy = conn_id.clone();
                let pid_copy = profile_id.clone();
                tokio::task::spawn_blocking(move || {
                    let mut map = BTreeMap::new();
                    map.insert(pid_copy, tag_ids);
                    TagLibrary::new(db_path).assign(&conn_copy, map)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "分配标签中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.windows.notify_workspace_changed(&conn_id);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已更新 Profile ({profile_id}) 的标签"),
                    model_content: json!({ "profileId": profile_id, "updated": true }),
                    detail: None,
                    ui_intent: None,
                })
            }
            "list_proxies" => {
                let db_path = self.raccoon_db_path.clone();
                let list = tokio::task::spawn_blocking(move || ProxyLibrary::new(db_path).list())
                    .await
                    .map_err(|_| AssistantError::new("task_join", "读取代理库中断"))?
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                let sanitized: Vec<Value> = list.iter().map(redact_proxy_entry).collect();
                let count = sanitized.len();
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("全局代理库共有 {count} 条代理（已剥离凭据）"),
                    model_content: Value::Array(sanitized.clone()),
                    detail: Some(Value::Array(sanitized)),
                    ui_intent: None,
                })
            }
            "proxy_usage" => {
                let db_path = self.raccoon_db_path.clone();
                let usage = tokio::task::spawn_blocking(move || ProxyLibrary::new(db_path).usage())
                    .await
                    .map_err(|_| AssistantError::new("task_join", "读取代理占用中断"))?
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                let val = serde_json::to_value(&usage).unwrap_or_else(|_| json!([]));
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已查询 {} 条代理的引用关系", usage.len()),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "test_proxy" => {
                let proxy_id = require_str(args, "proxyId")?.to_string();
                let db_path = self.raccoon_db_path.clone();
                let snapshot = tokio::task::spawn_blocking(move || {
                    let lib = ProxyLibrary::new(db_path);
                    let entry = lib.get(&proxy_id)?;
                    lib.full_test(entry)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "测试代理连通性中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                let val =
                    redact_sensitive_json(&serde_json::to_value(&snapshot).unwrap_or(Value::Null));
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: "代理连通性探测已完成".into(),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "change_proxy_ip" => {
                let proxy_id = require_str(args, "proxyId")?.to_string();
                let db_path = self.raccoon_db_path.clone();
                let pid_copy = proxy_id.clone();
                let res = tokio::task::spawn_blocking(move || {
                    ProxyLibrary::new(db_path).change_ip(&pid_copy)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "代理切换 IP 中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                let val = redact_sensitive_json(&serde_json::to_value(&res).unwrap_or(Value::Null));
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已执行代理 ({proxy_id}) 切换出口 IP"),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "list_automation_projects" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let auto = self.automation.as_ref().ok_or_else(|| {
                    AssistantError::new("automation_unavailable", "内部自动化服务未初始化")
                })?;
                let projects = auto
                    .list_projects(conn_id)
                    .await
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                let val = serde_json::to_value(&projects).unwrap_or_else(|_| json!([]));
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("共读取 {} 个内部自动化项目", projects.len()),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "get_automation_status" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let project_id = require_str(args, "projectId")?.to_string();
                let auto = self.automation.as_ref().ok_or_else(|| {
                    AssistantError::new("automation_unavailable", "内部自动化服务未初始化")
                })?;
                let status = auto
                    .project_status(conn_id, project_id)
                    .await
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                let val = serde_json::to_value(&status).unwrap_or(Value::Null);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: "已读取自动化项目运行状态".into(),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "run_automation_project" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let project_id = require_str(args, "projectId")?.to_string();
                let confirm_direct = args
                    .get("confirmDirect")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let auto = self.automation.as_ref().ok_or_else(|| {
                    AssistantError::new("automation_unavailable", "内部自动化服务未初始化")
                })?;
                let run = auto
                    .run(
                        conn_id,
                        project_id,
                        operation_id.to_string(),
                        confirm_direct,
                    )
                    .await
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                let val = serde_json::to_value(&run).unwrap_or(Value::Null);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: "已启动内部自动化项目运行".into(),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "stop_automation_project" => {
                let conn_id = require_str(args, "connectionId")?;
                let project_id = require_str(args, "projectId")?;
                let auto = self.automation.as_ref().ok_or_else(|| {
                    AssistantError::new("automation_unavailable", "内部自动化服务未初始化")
                })?;
                auto.stop(conn_id, project_id)
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已停止自动化项目 ({project_id})"),
                    model_content: json!({ "stopped": true, "projectId": project_id }),
                    detail: None,
                    ui_intent: None,
                })
            }
            "list_script_packs" => {
                let scripts = self.script_tasks.as_ref().ok_or_else(|| {
                    AssistantError::new("script_tasks_unavailable", "脚本任务服务未初始化")
                })?;
                let catalog = scripts
                    .catalog()
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                let val = serde_json::to_value(&catalog).unwrap_or_else(|_| json!([]));
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("共发现 {} 个脚本任务包", catalog.len()),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "list_script_runs" => {
                let conn_id = optional_str(args, "connectionId");
                let scripts = self.script_tasks.as_ref().ok_or_else(|| {
                    AssistantError::new("script_tasks_unavailable", "脚本任务服务未初始化")
                })?;
                let runs = scripts
                    .list_runs(conn_id)
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                let val = serde_json::to_value(&runs).unwrap_or_else(|_| json!([]));
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("共读取 {} 条脚本运行记录", runs.len()),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "run_script_task" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let profile_id = require_str(args, "profileId")?.to_string();
                let pack_id = require_str(args, "packId")?.to_string();
                let task_id = require_str(args, "taskId")?.to_string();
                let dry_run = args.get("dryRun").and_then(Value::as_bool).unwrap_or(true);
                let confirm_direct = args
                    .get("confirmDirect")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let fields: serde_json::Map<String, Value> = args
                    .get("fields")
                    .and_then(Value::as_object)
                    .cloned()
                    .unwrap_or_default();
                let scripts = self.script_tasks.as_ref().ok_or_else(|| {
                    AssistantError::new("script_tasks_unavailable", "脚本任务服务未初始化")
                })?;
                let req = ScriptRunRequest {
                    operation_id: operation_id.to_string(),
                    pack_id,
                    task_id,
                    connection_id: conn_id,
                    profile_id,
                    dry_run,
                    fields,
                    bindings: BTreeMap::new(),
                    stop_profile_on_blocked: false,
                    stop_profile_on_failure: false,
                    stop_profile_on_complete: false,
                    timeout_ms: 60_000,
                    headless: None,
                    confirm_direct: Some(confirm_direct),
                    password: None,
                };
                let run = scripts
                    .run_task(req)
                    .await
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                let val = redact_sensitive_json(&serde_json::to_value(&run).unwrap_or(Value::Null));
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("脚本任务执行完成（状态: {}）", run.status),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "list_plugins" => {
                let host = Arc::clone(&self.plugins);
                let catalog = tokio::task::spawn_blocking(move || host.catalog())
                    .await
                    .map_err(|_| AssistantError::new("task_join", "读取插件列表中断"))?
                    .map_err(|e| AssistantError::new(e.code(), e.message()))?;
                let list: Vec<Value> = catalog
                    .into_iter()
                    .map(|p| {
                        json!({
                            "id": p.id,
                            "name": p.name,
                            "version": p.version,
                            "enabled": p.enabled,
                            "state": p.state,
                            "granted": p.granted,
                        })
                    })
                    .collect();
                let count = list.len();
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("共读取 {count} 个插件"),
                    model_content: Value::Array(list.clone()),
                    detail: Some(Value::Array(list)),
                    ui_intent: None,
                })
            }
            "call_plugin" => {
                let plugin_id = require_str(args, "pluginId")?.to_string();
                let cap_str = require_str(args, "capability")?;
                let method = require_str(args, "method")?.to_string();
                let capability = Capability::parse(cap_str).ok_or_else(|| {
                    AssistantError::new("invalid_capability", format!("未知插件能力: {cap_str}"))
                })?;
                let checked_cap =
                    plugin_service::automation_http_method_capability(capability, &method)
                        .map_err(|msg| AssistantError::new("plugin_method_blocked", msg))?;
                let payload = args.get("payload").cloned().unwrap_or_else(|| json!({}));
                let call_input = CallInput {
                    id: plugin_id.clone(),
                    capability: checked_cap.as_str().to_string(),
                    method: method.clone(),
                    payload: payload.clone(),
                    deadline_ms: None,
                    expected_identity: None,
                };
                plugin_service::guard_proxy_pool_delete(
                    &self.windows,
                    Some(self.plugins.as_ref()),
                    &call_input,
                )
                .map_err(|e| AssistantError::new(e.code, e.message))?;

                let host = Arc::clone(&self.plugins);
                let result = tokio::task::spawn_blocking(move || {
                    host.call(
                        &plugin_id,
                        checked_cap,
                        &method,
                        payload,
                        Duration::from_secs(30),
                    )
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "调用插件任务中断"))?
                .map_err(|e| AssistantError::new(e.code(), e.message()))?;
                let clean = redact_sensitive_json(&result);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: "插件 RPC 调用成功（已自动脱敏）".into(),
                    model_content: clean.clone(),
                    detail: Some(clean),
                    ui_intent: None,
                })
            }
            "sales_agent_list_batches" => {
                let agent = self.sales_agent.as_ref().ok_or_else(|| {
                    AssistantError::new("sales_agent_unavailable", "Sales Agent 服务未初始化")
                })?;
                let conn_id = optional_str(args, "connectionId").map(str::to_string);
                let page = args.get("page").and_then(Value::as_u64).unwrap_or(1) as u32;
                let page_size = args
                    .get("pageSize")
                    .and_then(Value::as_u64)
                    .unwrap_or(20)
                    .min(100) as u32;
                let agent_arc = Arc::clone(agent);
                let res = tokio::task::spawn_blocking(move || {
                    agent_arc.list_for_connection(PageInput { page, page_size }, conn_id)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "查询 Sales Agent 批次中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: "已读取 Sales Agent 批次列表".into(),
                    model_content: res.clone(),
                    detail: Some(res),
                    ui_intent: None,
                })
            }
            "sales_agent_get_batch" => {
                let batch_id = require_str(args, "batchId")?.to_string();
                let page = args.get("page").and_then(Value::as_u64).unwrap_or(1) as u32;
                let page_size = args
                    .get("pageSize")
                    .and_then(Value::as_u64)
                    .unwrap_or(20)
                    .min(100) as u32;
                let agent = self.sales_agent.as_ref().ok_or_else(|| {
                    AssistantError::new("sales_agent_unavailable", "Sales Agent 服务未初始化")
                })?;
                let agent_arc = Arc::clone(agent);
                let bid = batch_id.clone();
                let res = tokio::task::spawn_blocking(move || {
                    agent_arc.get(BatchGetInput {
                        batch_id: bid,
                        page,
                        page_size,
                    })
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "读取 Sales Agent 批次详情中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已读取 Sales Agent 批次 ({batch_id})"),
                    model_content: res.clone(),
                    detail: Some(res),
                    ui_intent: Some(json!({
                        "intent": "open_sales_agent",
                        "batchId": batch_id
                    })),
                })
            }
            "sales_agent_events" => {
                let batch_id = require_str(args, "batchId")?.to_string();
                let cursor = args.get("cursor").and_then(Value::as_u64).unwrap_or(0);
                let limit = args
                    .get("limit")
                    .and_then(Value::as_u64)
                    .unwrap_or(50)
                    .clamp(1, 200) as u32;
                let agent = self.sales_agent.as_ref().ok_or_else(|| {
                    AssistantError::new("sales_agent_unavailable", "Sales Agent 服务未初始化")
                })?;
                let agent_arc = Arc::clone(agent);
                let res = tokio::task::spawn_blocking(move || {
                    agent_arc.events(EventsInput {
                        batch_id,
                        cursor,
                        limit,
                    })
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "读取 Sales Agent 事件中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: "已读取 Sales Agent 运行事件".into(),
                    model_content: res.clone(),
                    detail: Some(res),
                    ui_intent: None,
                })
            }
            "sales_agent_control" => {
                let batch_id = require_str(args, "batchId")?.to_string();
                let action_str = require_str(args, "action")?;
                let action = match action_str {
                    "pause" => ControlAction::Pause,
                    "resume" => ControlAction::Resume,
                    "cancel" | "stop" => ControlAction::Cancel,
                    other => {
                        return Err(AssistantError::new(
                            "invalid_args",
                            format!("不支持的批次控制动作: {other}"),
                        ));
                    }
                };
                let agent = self.sales_agent.as_ref().ok_or_else(|| {
                    AssistantError::new("sales_agent_unavailable", "Sales Agent 服务未初始化")
                })?;
                let agent_arc = Arc::clone(agent);
                let bid = batch_id.clone();
                let res = tokio::task::spawn_blocking(move || {
                    agent_arc.control(ControlInput {
                        batch_id: bid,
                        action,
                    })
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "控制 Sales Agent 批次中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已对 Sales Agent 批次 ({batch_id}) 执行 {action_str}"),
                    model_content: res.clone(),
                    detail: Some(res),
                    ui_intent: Some(json!({
                        "intent": "open_sales_agent",
                        "batchId": batch_id
                    })),
                })
            }
            "workbench_navigate" => {
                let intent_kind = require_str(args, "intent")?;
                let intent_val = match intent_kind {
                    "open_profile_peek" => json!({
                        "intent": "open_profile_peek",
                        "connectionId": require_str(args, "connectionId")?,
                        "profileId": require_str(args, "profileId")?,
                    }),
                    "navigate_section" => json!({
                        "intent": "navigate_section",
                        "section": require_str(args, "section")?,
                        "connectionId": optional_str(args, "connectionId"),
                    }),
                    "open_sales_agent" => json!({
                        "intent": "open_sales_agent",
                        "batchId": optional_str(args, "batchId"),
                    }),
                    "open_proxy_peek" => json!({
                        "intent": "open_proxy_peek",
                        "proxyId": require_str(args, "proxyId")?,
                    }),
                    "open_settings_tab" => json!({
                        "intent": "open_settings_tab",
                        "tab": require_str(args, "tab")?,
                    }),
                    other => {
                        return Err(AssistantError::new(
                            "invalid_args",
                            format!("未知的导航意图: {other}"),
                        ));
                    }
                };
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已发送界面定位指令：{intent_kind}"),
                    model_content: intent_val.clone(),
                    detail: Some(intent_val.clone()),
                    ui_intent: Some(intent_val),
                })
            }
            other => Err(AssistantError::new(
                "unknown_tool",
                format!("未注册的工作台工具: {other}"),
            )),
        }
    }
}
