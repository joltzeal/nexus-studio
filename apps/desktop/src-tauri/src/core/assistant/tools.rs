use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use uuid::Uuid;

use crate::core::agent::AgentService;
use crate::core::agent::dto::{BatchGetInput, ControlAction, ControlInput, EventsInput, PageInput};
use crate::core::automation::AutomationService;
use crate::core::browser::lease::{
    DEFAULT_ASSISTANT_LEASE_IDLE_TIMEOUT, LeaseOwnerKind, ProfileAutomationLeaseRegistry,
};
use crate::core::browser::provider::{BrowserError, BrowserProviderId, ProxyMode, WindowState};
use crate::core::browser::proxy_library::{
    ProxyEntry, ProxyKind, ProxyLibrary, bulk_parse as bulk_parse_proxies,
};
use crate::core::group_store::{FolderAppearance, GroupStore};
use crate::core::payment_verify::{self, PaymentGateway};
use crate::core::plugin_host::PluginHost;
use crate::core::plugin_host::manifest::Capability;
use crate::core::plugin_service::{self, CallInput};
use crate::core::profile_templates::{self, ProfileTemplateSettings, SaveProfileTemplateInput};
use crate::core::script_tasks::{ScriptRunRequest, ScriptTaskService};
use crate::core::shardbrowser_bookmarks::{self, Bookmark};
use crate::core::shardbrowser_extensions::{self, ExtensionEntry};
use crate::core::shardbrowser_profiles::{ClearLocalDataOptions, Cookie as ProfileCookie};
use crate::core::window_service::{
    CreateWindowInput, MoveWindowsGroupInput, UpdateWindowInput, WindowService,
};
use crate::core::window_store::WindowSettings;
use crate::core::workbench_tags::{Tag, TagLibrary};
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
    pub app_handle: Option<tauri::AppHandle>,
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

fn optional_string_vec(args: &Value, key: &str) -> Option<Vec<String>> {
    args.get(key).and_then(Value::as_array).map(|arr| {
        arr.iter()
            .filter_map(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect()
    })
}

fn parse_port_opt(args: &Value, key: &str) -> AssistantResult<Option<u16>> {
    let Some(val) = args.get(key) else {
        return Ok(None);
    };
    if val.is_null() {
        return Ok(None);
    }
    let parsed = if let Some(n) = val.as_u64() {
        u16::try_from(n).ok()
    } else if let Some(s) = val.as_str() {
        s.trim().parse::<u16>().ok()
    } else {
        None
    };
    match parsed {
        Some(port) if port > 0 => Ok(Some(port)),
        _ => Err(AssistantError::new(
            "invalid_args",
            format!("参数 `{key}` 必须是 1 至 65535 之间的有效端口号"),
        )),
    }
}

fn parse_proxy_kind(raw: &str) -> AssistantResult<ProxyKind> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "http" => Ok(ProxyKind::Http),
        "https" => Ok(ProxyKind::Https),
        "socks5" | "socks5h" => Ok(ProxyKind::Socks5),
        other => Err(AssistantError::new(
            "invalid_args",
            format!("不支持的代理协议 `{other}`，可选值：http、https、socks5"),
        )),
    }
}

fn parse_proxy_mode(raw: &str) -> AssistantResult<ProxyMode> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "direct" => Ok(ProxyMode::Direct),
        "manual" => Ok(ProxyMode::Manual),
        "provider" => Ok(ProxyMode::Provider),
        other => Err(AssistantError::new(
            "invalid_args",
            format!("不支持的代理模式 `{other}`，可选值：direct、manual、provider"),
        )),
    }
}

fn redact_proxy_entry(entry: &ProxyEntry) -> Value {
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

fn summarize_extension_entry(entry: &ExtensionEntry) -> Value {
    json!({
        "id": entry.id,
        "name": entry.name,
        "version": entry.version,
        "description": entry.description,
        "sizeBytes": entry.size_bytes,
        "addedAt": entry.added_at,
        "source": entry.source,
        "autoAdd": entry.auto_add,
        "folderIds": entry.folder_ids,
    })
}

impl WorkbenchTools {
    fn emit_store_changed(&self, kind: &str) {
        if let Some(app) = &self.app_handle {
            let _ = tauri::Emitter::emit(app, "store-changed", kind);
        }
    }

    pub fn tool_definitions(&self) -> Vec<Value> {
        let mut defs = vec![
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
                "description": "Create a new browser Profile in the given Workspace connectionId with optional proxyId (saved library proxy), inline proxy URL, folderId, tagIds, extensionIds, color, pinned, note, and startup settings.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "name"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "name": { "type": "string" },
                        "proxyId": { "type": "string", "description": "Saved global proxy library ID" },
                        "proxy": { "type": "string", "description": "Inline proxy URL (e.g. socks5://user:pass@host:port) if not using proxyId" },
                        "proxyMode": { "type": "string", "enum": ["direct", "manual", "provider"] },
                        "folderId": { "type": "string" },
                        "tagIds": { "type": "array", "items": { "type": "string" } },
                        "extensionIds": { "type": "array", "items": { "type": "string" } },
                        "note": { "type": "string" },
                        "color": { "type": "string", "description": "Hex color #rgb or #rrggbb" },
                        "pinned": { "type": "boolean" },
                        "temporary": { "type": "boolean" },
                        "kernelVersion": { "type": "string" },
                        "startUrl": { "type": "string" },
                        "timezone": { "type": "string" },
                        "locale": { "type": "string" },
                        "viewport": { "type": "string" },
                        "extraLaunchArgs": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "update_profile",
                "description": "Update an existing stopped Profile's configuration (name, proxyId/proxy/clearProxy, folderId, tagIds, extensionIds, color, pinned, note, startUrl, timezone, locale, viewport, extraLaunchArgs) while preserving its immutable fingerprint identity.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "name": { "type": "string" },
                        "note": { "type": "string" },
                        "color": { "type": "string", "description": "Hex color #rgb/#rrggbb, or empty string to clear" },
                        "pinned": { "type": "boolean" },
                        "folderId": { "type": "string", "description": "Target Folder ID, or empty string to move back to root" },
                        "tagIds": { "type": "array", "items": { "type": "string" } },
                        "extensionIds": { "type": "array", "items": { "type": "string" } },
                        "proxyMode": { "type": "string", "enum": ["direct", "manual", "provider"] },
                        "proxyId": { "type": "string" },
                        "proxy": { "type": "string", "description": "Inline proxy URL (e.g. socks5://user:pass@host:port)" },
                        "clearProxy": { "type": "boolean", "description": "Switch to direct mode and clear bound proxy" },
                        "startUrl": { "type": "string" },
                        "timezone": { "type": "string" },
                        "locale": { "type": "string" },
                        "viewport": { "type": "string" },
                        "extraLaunchArgs": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "set_profile_color",
                "description": "Set or clear the color tag (#rgb or #rrggbb) on a Profile (works even while running).",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "color": { "type": "string", "description": "Hex color #rgb or #rrggbb; omit or pass empty string to clear" }
                    }
                }
            }),
            json!({
                "name": "inspect_profile_cookies",
                "description": "Inspect saved Cookie summary (domain counts and cookie names only, NEVER secret cookie values) for a ShardBrowser or BitBrowser Profile.",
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
                "name": "import_profile_cookies",
                "description": "High-risk (L2 approval required): import Cookie objects into a ShardBrowser or BitBrowser Profile.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId", "cookies"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "cookies": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "required": ["domain", "name", "value"],
                                "properties": {
                                    "domain": { "type": "string" },
                                    "name": { "type": "string" },
                                    "value": { "type": "string" },
                                    "path": { "type": "string" },
                                    "expires": { "type": "number" },
                                    "secure": { "type": "boolean" },
                                    "http_only": { "type": "boolean" },
                                    "same_site": { "type": "string" }
                                }
                            }
                        }
                    }
                }
            }),
            json!({
                "name": "clear_profile_local_data",
                "description": "High-risk (L2 approval required): clear selected local browser data (cookies, cache, siteData, history) for a stopped ShardBrowser Profile while preserving fingerprint identity, bookmarks, extensions, preferences and Local State. At least one category must be true.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "cookies": { "type": "boolean" },
                        "cache": { "type": "boolean" },
                        "siteData": { "type": "boolean" },
                        "history": { "type": "boolean" }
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
                        "note": { "type": "string" },
                        "color": { "type": "string", "enum": ["blue", "violet", "magenta", "red", "orange", "yellow", "green", "sky"] },
                        "icon": { "type": "string", "enum": ["folder", "briefcase", "cart", "megaphone", "people", "globe", "star", "code", "game", "wallet", "mail", "rocket"] }
                    }
                }
            }),
            json!({
                "name": "update_folder",
                "description": "Rename or update note, color, or icon of an existing Folder in a Workspace connectionId.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "folderId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "folderId": { "type": "string" },
                        "name": { "type": "string" },
                        "note": { "type": "string" },
                        "color": { "type": "string", "description": "blue|violet|magenta|red|orange|yellow|green|sky, or empty string to clear" },
                        "icon": { "type": "string", "enum": ["folder", "briefcase", "cart", "megaphone", "people", "globe", "star", "code", "game", "wallet", "mail", "rocket"] }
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
                "name": "save_tag",
                "description": "Create or update a Tag in a Workspace connectionId.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "name"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "tagId": { "type": "string", "description": "Existing tag ID when updating; omit to create a new tag" },
                        "name": { "type": "string" },
                        "color": { "type": "string", "enum": ["blue", "violet", "magenta", "red", "orange", "yellow", "green", "sky"] }
                    }
                }
            }),
            json!({
                "name": "delete_tag",
                "description": "Delete a Tag from a Workspace connectionId (also detaches it from Profiles).",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "tagId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "tagId": { "type": "string" }
                    }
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
                "name": "save_proxy",
                "description": "Add a new proxy to the global proxy library or update an existing one by id. Accepts either structured fields (kind, host, port, username, password) OR a single-line url/raw string (e.g. socks5://user:pass@host:port or host:port:user:pass). Optionally sets rotationUrl and runs an immediate exit-IP test.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "id": { "type": "string", "description": "Existing proxyId when updating; omit when adding" },
                        "url": { "type": "string", "description": "Single-line proxy URL or host:port:user:pass string" },
                        "kind": { "type": "string", "enum": ["http", "https", "socks5"], "description": "Protocol (default socks5 when omitted)" },
                        "host": { "type": "string" },
                        "port": { "type": "integer", "minimum": 1, "maximum": 65535 },
                        "name": { "type": "string" },
                        "username": { "type": "string" },
                        "password": { "type": "string" },
                        "country": { "type": "string" },
                        "notes": { "type": "string" },
                        "rotationUrl": { "type": "string", "description": "Optional HTTP(S) Change IP rotation webhook URL" },
                        "dedup": { "type": "boolean", "description": "Reuse identical existing endpoint if present (default true)" },
                        "testAfterSave": { "type": "boolean", "description": "Run exit-IP and latency test immediately after saving" }
                    }
                }
            }),
            json!({
                "name": "bulk_import_proxies",
                "description": "Parse and bulk import newline-separated proxy lines (scheme://user:pass@host:port or host:port:user:pass, optional `  # name`) into the global proxy library with automatic deduplication.",
                "inputSchema": {
                    "type": "object",
                    "required": ["text"],
                    "properties": {
                        "text": { "type": "string", "description": "Newline-separated proxy lines" },
                        "defaultKind": { "type": "string", "enum": ["http", "https", "socks5"], "description": "Fallback protocol for lines without scheme:// (default socks5)" }
                    }
                }
            }),
            json!({
                "name": "delete_proxy",
                "description": "Delete a saved proxy from the global proxy library (refused by backend if still bound to any Profile).",
                "inputSchema": {
                    "type": "object",
                    "required": ["proxyId"],
                    "properties": { "proxyId": { "type": "string" } }
                }
            }),
            json!({
                "name": "set_proxy_rotation_url",
                "description": "Set or clear the HTTP(S) Change IP rotation webhook URL for a saved global proxy.",
                "inputSchema": {
                    "type": "object",
                    "required": ["proxyId"],
                    "properties": {
                        "proxyId": { "type": "string" },
                        "url": { "type": "string", "description": "HTTP(S) rotation link; omit or pass empty string to clear" }
                    }
                }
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
                "name": "proxy_test_history",
                "description": "Read historical exit-IP and latency test snapshots of a saved global proxy.",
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
                "name": "verify_payment_proxies",
                "description": "Check whether 1 to 50 saved global proxies can reach Stripe/PayPal payment gateway endpoints without proxy-layer blocks (HTTP 403 / SOCKS5 ruleset refusal).",
                "inputSchema": {
                    "type": "object",
                    "required": ["proxyIds"],
                    "properties": {
                        "proxyIds": { "type": "array", "items": { "type": "string" } },
                        "gateway": { "type": "string", "enum": ["stripe", "paypal", "all"] }
                    }
                }
            }),
            json!({
                "name": "verify_payment_profile",
                "description": "Verify payment gateway (Stripe/PayPal) reachability for a Profile using fast proxy probe or live CDP Stripe Element check.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "profileId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "profileId": { "type": "string" },
                        "gateway": { "type": "string", "enum": ["stripe", "paypal", "all"] },
                        "mode": { "type": "string", "enum": ["fast", "live"] }
                    }
                }
            }),
            // ── Managed Extension Library (ShardBrowser / CloakBrowser / AliasMode) ──
            json!({
                "name": "list_extensions",
                "description": "List Chrome extensions installed in the managed Extension Library for a Chromium-compatible Workspace connectionId (ShardBrowser, CloakBrowser, AliasMode).",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId"],
                    "properties": { "connectionId": { "type": "string" } }
                }
            }),
            json!({
                "name": "import_extension_from_url",
                "description": "Download, verify (CRX3), unpack, and add a Chrome extension into the Extension Library from a Chrome Web Store URL, a 32-character Chrome Web Store extension ID, or a direct .crx/.zip HTTPS URL.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "url"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "url": { "type": "string", "description": "Chrome Web Store URL, 32-char extension ID, or direct .crx/.zip HTTPS URL" },
                        "separate": { "type": "boolean", "description": "Install as a separate copy even if the same extension already exists (default false)" },
                        "autoAdd": { "type": "boolean", "description": "If true, automatically enable auto-add for newly created Profiles in this Workspace" },
                        "folderIds": { "type": "array", "items": { "type": "string" }, "description": "Optional Folder IDs to bind this extension to immediately" },
                        "applyExisting": { "type": "boolean", "description": "When folderIds is provided, also attach to stopped Profiles in those Folders (default true)" }
                    }
                }
            }),
            json!({
                "name": "import_extension_from_path",
                "description": "Import a Chrome extension into the Extension Library from an absolute local path to an unpacked extension directory, .crx file, or .zip archive.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "path"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "path": { "type": "string", "description": "Absolute local file/directory path" },
                        "separate": { "type": "boolean" },
                        "autoAdd": { "type": "boolean" }
                    }
                }
            }),
            json!({
                "name": "set_extension_auto_add",
                "description": "Enable or disable auto-adding an extension to newly created Profiles in the given Workspace connectionId.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "extensionId", "autoAdd"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "extensionId": { "type": "string" },
                        "autoAdd": { "type": "boolean" }
                    }
                }
            }),
            json!({
                "name": "set_extension_folders",
                "description": "Bind an extension to specific Folder IDs in the Workspace (pass empty folderIds to clear) and optionally apply to existing stopped Profiles in those Folders.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "extensionId", "folderIds"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "extensionId": { "type": "string" },
                        "folderIds": { "type": "array", "items": { "type": "string" } },
                        "applyExisting": { "type": "boolean" }
                    }
                }
            }),
            json!({
                "name": "check_extension_updates",
                "description": "Check Chrome Web Store for available updates on linked extensions in the Extension Library.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId"],
                    "properties": { "connectionId": { "type": "string" } }
                }
            }),
            json!({
                "name": "update_extension",
                "description": "Download and apply an update for a Chrome Web Store-linked extension in the Extension Library.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "extensionId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "extensionId": { "type": "string" },
                        "confirmed": { "type": "boolean", "description": "Set true only after user confirms expanded extension permissions" }
                    }
                }
            }),
            json!({
                "name": "delete_extension",
                "description": "Remove an extension from the Extension Library (refused if used by running or password-locked Profiles).",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "extensionId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "extensionId": { "type": "string" }
                    }
                }
            }),
            // ── Managed Bookmarks Library ──
            json!({
                "name": "list_bookmarks",
                "description": "List managed Bookmarks configured for a Chromium-compatible Workspace connectionId.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId"],
                    "properties": { "connectionId": { "type": "string" } }
                }
            }),
            json!({
                "name": "save_bookmark",
                "description": "Create or update a managed Bookmark in a Chromium-compatible Workspace connectionId.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "title", "url"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "bookmarkId": { "type": "string", "description": "Existing bookmark ID when editing; omit when creating" },
                        "title": { "type": "string" },
                        "url": { "type": "string" },
                        "folder": { "type": "string", "description": "Optional Workspace Folder name/ID scope; omit or empty for all Profiles" },
                        "root": { "type": "string", "enum": ["", "bookmark_bar", "other", "synced"] },
                        "path": { "type": "array", "items": { "type": "string" }, "description": "Optional nested Chrome bookmark folder path" }
                    }
                }
            }),
            json!({
                "name": "delete_bookmark",
                "description": "Delete a managed Bookmark from a Workspace connectionId.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "bookmarkId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "bookmarkId": { "type": "string" }
                    }
                }
            }),
            // ── Profile Templates ──
            json!({
                "name": "list_profile_templates",
                "description": "List saved Profile Templates in a Workspace connectionId.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId"],
                    "properties": { "connectionId": { "type": "string" } }
                }
            }),
            json!({
                "name": "save_profile_template",
                "description": "Create or update a reusable Profile Template in a Workspace connectionId.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "name"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "templateId": { "type": "string" },
                        "name": { "type": "string" },
                        "isDefault": { "type": "boolean" },
                        "folderId": { "type": "string" },
                        "tagIds": { "type": "array", "items": { "type": "string" } },
                        "sourcePresetId": { "type": "string" },
                        "sourceOs": { "type": "string", "enum": ["macOS", "Windows", "Linux", "Android"] },
                        "settings": { "type": "object", "description": "Optional ProfileTemplateSettings fields (timezone, language, webrtc, proxyId, color, extensions, etc.)" }
                    }
                }
            }),
            json!({
                "name": "delete_profile_template",
                "description": "Delete a Profile Template from a Workspace connectionId.",
                "inputSchema": {
                    "type": "object",
                    "required": ["connectionId", "templateId"],
                    "properties": {
                        "connectionId": { "type": "string" },
                        "templateId": { "type": "string" }
                    }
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
                "description": "Ask the Raccoon desktop UI to navigate to a page (profiles, proxies, extensions, bookmarks, trash, automation, plugins, settings), open a Profile Peek, Proxy Peek, Settings tab, or Sales Agent batch.",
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
                        "section": { "type": "string", "description": "e.g. profiles, proxies, extensions, bookmarks, trash, automation, plugins" },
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
        ];
        defs.extend(super::p0_p2::p0_p2_tool_definitions());
        defs
    }

    pub async fn needs_browser_restart_for_control(
        &self,
        connection_id: &str,
        profile_id: &str,
    ) -> bool {
        let windows = Arc::clone(&self.windows);
        let cid = connection_id.to_string();
        let pid = profile_id.to_string();
        tokio::task::spawn_blocking(move || {
            let Ok(profile) = windows.get_summary(&cid, &pid) else {
                return false;
            };
            if profile.state != WindowState::Running {
                return false;
            }
            let is_alias_firefox = profile.provider_id == BrowserProviderId::AliasMode
                && profile
                    .settings
                    .alias_engine
                    .as_deref()
                    .is_some_and(|e| e.eq_ignore_ascii_case("firefox"));
            if profile.provider_id == BrowserProviderId::Camoufox || is_alias_firefox {
                return false;
            }
            let has_cdp = windows
                .cdp_info(&cid, &pid)
                .ok()
                .map(|info| info.web_socket_debugger_url)
                .is_some_and(|u| !u.is_empty());
            !has_cdp
        })
        .await
        .unwrap_or(false)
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
                "该浏览器环境使用 Firefox/Camoufox 内核，暂不支持由助手自动操作网页",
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
            .map_err(|_| AssistantError::new("task_join", "连接浏览器页面任务中断"))?
        };

        let (cdp_ws_url, reused_cdp) = if let Some(ws) = existing_cdp {
            (ws, true)
        } else if profile.state == WindowState::Running && !restart_if_no_cdp {
            self.leases
                .release(profile_id, LeaseOwnerKind::Assistant, session_id);
            return Err(AssistantError::new(
                "manual_running_no_cdp",
                "该浏览器窗口目前是手动打开的，助手暂时无法直接操作里面的网页，需要重新打开一次窗口后才能继续。",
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
                        "浏览器已打开，但暂时无法建立页面控制连接，请稍后重试",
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
                let inline_proxy = optional_str(args, "proxy").map(str::to_string);
                if proxy_id.is_some() && inline_proxy.is_some() {
                    return Err(AssistantError::new(
                        "invalid_args",
                        "不能同时指定 `proxyId` 和内联 `proxy`，请二选一",
                    ));
                }
                let proxy_mode = match optional_str(args, "proxyMode") {
                    Some(raw) => parse_proxy_mode(raw)?,
                    None if proxy_id.is_some() || inline_proxy.is_some() => ProxyMode::Manual,
                    None => ProxyMode::Direct,
                };
                let folder_id = optional_str(args, "folderId").map(str::to_string);
                let color = optional_str(args, "color").map(str::to_string);
                let pinned = args.get("pinned").and_then(Value::as_bool);
                let temporary = args
                    .get("temporary")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let tag_ids = optional_string_vec(args, "tagIds");
                let extension_ids = optional_string_vec(args, "extensionIds");
                let kernel_version = optional_str(args, "kernelVersion").map(str::to_string);
                let mut settings = WindowSettings {
                    note: optional_str(args, "note").unwrap_or("").to_string(),
                    ..WindowSettings::default()
                };
                if let Some(v) = optional_str(args, "startUrl") {
                    settings.start_url = v.to_string();
                }
                if let Some(v) = optional_str(args, "timezone") {
                    settings.timezone = v.to_string();
                }
                if let Some(v) = optional_str(args, "locale") {
                    settings.locale = v.to_string();
                }
                if let Some(v) = optional_str(args, "viewport") {
                    settings.viewport = v.to_string();
                }
                if let Some(v) = optional_str(args, "extraLaunchArgs") {
                    settings.extra_launch_args = v.to_string();
                }
                let input = CreateWindowInput {
                    operation_id: operation_id.to_string(),
                    connection_id: conn_id.clone(),
                    temporary,
                    name,
                    color,
                    pinned,
                    tag_ids,
                    extension_ids,
                    proxy_mode,
                    proxy: inline_proxy,
                    proxy_id,
                    proxy_plugin: None,
                    proxy_endpoint: None,
                    settings,
                    group_id: folder_id,
                    kernel_version,
                };
                let windows = Arc::clone(&self.windows);
                let created = tokio::task::spawn_blocking(move || windows.create(input))
                    .await
                    .map_err(|_| AssistantError::new("task_join", "创建 Profile 任务中断"))?
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.windows.notify_workspace_changed(&conn_id);
                self.emit_store_changed("profiles");
                let val = json!({
                    "id": created.id,
                    "name": created.name,
                    "connectionId": created.connection_id,
                    "state": created.state,
                    "proxyMode": created.proxy_mode,
                    "proxyId": created.proxy_id,
                    "groupId": created.group_id,
                    "tagIds": created.tag_ids,
                    "extensionIds": created.extension_ids,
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
            "update_profile" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let profile_id = require_str(args, "profileId")?.to_string();
                let clear_proxy = args
                    .get("clearProxy")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let new_proxy_id = optional_str(args, "proxyId").map(str::to_string);
                let new_inline_proxy = optional_str(args, "proxy").map(str::to_string);
                let new_proxy_mode = optional_str(args, "proxyMode")
                    .map(parse_proxy_mode)
                    .transpose()?;
                if new_proxy_id.is_some() && new_inline_proxy.is_some() {
                    return Err(AssistantError::new(
                        "invalid_args",
                        "不能同时指定 `proxyId` 和内联 `proxy`，请二选一",
                    ));
                }
                if clear_proxy && (new_proxy_id.is_some() || new_inline_proxy.is_some()) {
                    return Err(AssistantError::new(
                        "invalid_args",
                        "不能同时设置 `clearProxy=true` 和新的代理配置",
                    ));
                }
                let new_name = optional_str(args, "name").map(str::to_string);
                let has_color = args.get("color").is_some();
                let color_arg = if has_color {
                    Some(
                        args.get("color")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                    )
                } else {
                    None
                };
                let new_pinned = args.get("pinned").and_then(Value::as_bool);
                let has_folder = args.get("folderId").is_some();
                let new_folder_id = optional_str(args, "folderId").map(str::to_string);
                let new_tag_ids = optional_string_vec(args, "tagIds");
                let new_extension_ids = optional_string_vec(args, "extensionIds");
                let new_note = args.get("note").and_then(Value::as_str).map(str::to_string);
                let new_start_url = args
                    .get("startUrl")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_string());
                let new_timezone = args
                    .get("timezone")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_string());
                let new_locale = args
                    .get("locale")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_string());
                let new_viewport = args
                    .get("viewport")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_string());
                let new_extra_launch_args = args
                    .get("extraLaunchArgs")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_string());

                let windows = Arc::clone(&self.windows);
                let conn_copy = conn_id.clone();
                let pid_copy = profile_id.clone();
                let updated = tokio::task::spawn_blocking(move || {
                    let (record, current_group_id) = windows
                        .store
                        .get_optional_with_group(&pid_copy)
                        .map_err(|_| BrowserError::new("storage_failed", "读取 Profile 记录失败"))?
                        .ok_or_else(|| BrowserError::new("profile_missing", "Profile 不存在"))?;
                    if record.binding.connection_id != conn_copy {
                        return Err(BrowserError::new(
                            "scope_mismatch",
                            "Profile 不属于当前 Workspace",
                        ));
                    }
                    if workbench_trash::is_trashed(&windows.store.database_path(), &pid_copy)? {
                        return Err(BrowserError::new(
                            "profile_trashed",
                            "Profile 位于回收站，请先恢复",
                        ));
                    }
                    if record.protected {
                        return Err(BrowserError::new(
                            "password_required",
                            "Profile 已启用密码保护，请先解锁后再编辑",
                        ));
                    }
                    let (proxy_mode, proxy, proxy_id, proxy_plugin, proxy_endpoint) = if clear_proxy
                    {
                        (ProxyMode::Direct, None, None, None, None)
                    } else if let Some(pid) = new_proxy_id {
                        (ProxyMode::Manual, None, Some(pid), None, None)
                    } else if let Some(raw_proxy) = new_inline_proxy {
                        (ProxyMode::Manual, Some(raw_proxy), None, None, None)
                    } else if let Some(mode) = new_proxy_mode {
                        match mode {
                            ProxyMode::Direct | ProxyMode::Provider => {
                                (mode, None, None, None, None)
                            }
                            ProxyMode::Manual | ProxyMode::Plugin => (
                                mode,
                                record.proxy.clone(),
                                record.proxy_id.clone(),
                                record.proxy_plugin.clone(),
                                record.proxy_endpoint,
                            ),
                        }
                    } else {
                        (
                            record.proxy_mode,
                            record.proxy.clone(),
                            record.proxy_id.clone(),
                            record.proxy_plugin.clone(),
                            record.proxy_endpoint,
                        )
                    };
                    let mut settings = record.settings.clone();
                    if let Some(note) = new_note {
                        settings.note = note;
                    }
                    if let Some(start_url) = new_start_url {
                        settings.start_url = start_url;
                    }
                    if let Some(timezone) = new_timezone {
                        settings.timezone = timezone;
                    }
                    if let Some(locale) = new_locale {
                        settings.locale = locale;
                    }
                    if let Some(viewport) = new_viewport {
                        settings.viewport = viewport;
                    }
                    if let Some(extra) = new_extra_launch_args {
                        settings.extra_launch_args = extra;
                    }
                    let input = UpdateWindowInput {
                        id: pid_copy.clone(),
                        name: new_name.unwrap_or_else(|| record.name.clone()),
                        color: color_arg,
                        pinned: new_pinned,
                        tag_ids: new_tag_ids,
                        extension_ids: new_extension_ids,
                        proxy_mode,
                        proxy,
                        proxy_id,
                        proxy_plugin,
                        proxy_endpoint,
                        settings,
                        group_id: if has_folder {
                            new_folder_id
                        } else {
                            current_group_id
                        },
                    };
                    windows.update(input)?;
                    windows.get_summary(&conn_copy, &pid_copy)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "更新 Profile 任务中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.emit_store_changed("profiles");
                let val =
                    redact_sensitive_json(&serde_json::to_value(&updated).unwrap_or(Value::Null));
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已更新 Profile「{}」({})", updated.name, updated.id),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "set_profile_color" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let profile_id = require_str(args, "profileId")?.to_string();
                let color = optional_str(args, "color").map(str::to_string);
                let windows = Arc::clone(&self.windows);
                let conn_copy = conn_id.clone();
                let pid_copy = profile_id.clone();
                let applied = tokio::task::spawn_blocking(move || {
                    windows.set_color(&conn_copy, &pid_copy, color.as_deref())
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "更新 Profile 颜色中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.windows.notify_workspace_changed(&conn_id);
                self.emit_store_changed("profiles");
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: match &applied {
                        Some(hex) => format!("已将 Profile ({profile_id}) 颜色设为 {hex}"),
                        None => format!("已清除 Profile ({profile_id}) 的颜色标记"),
                    },
                    model_content: json!({ "profileId": profile_id, "color": applied }),
                    detail: None,
                    ui_intent: None,
                })
            }
            "inspect_profile_cookies" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let profile_id = require_str(args, "profileId")?.to_string();
                let windows = Arc::clone(&self.windows);
                let conn_copy = conn_id.clone();
                let pid_copy = profile_id.clone();
                let cookies = tokio::task::spawn_blocking(move || {
                    windows.export_profile_cookies(&conn_copy, &pid_copy)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "读取 Profile Cookie 摘要中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                let total_count = cookies.len();
                let mut by_domain: BTreeMap<String, (usize, Vec<String>)> = BTreeMap::new();
                for cookie in cookies {
                    let entry = by_domain.entry(cookie.domain).or_insert((0, Vec::new()));
                    entry.0 += 1;
                    if entry.1.len() < 30 && !entry.1.contains(&cookie.name) {
                        entry.1.push(cookie.name);
                    }
                }
                let domain_count = by_domain.len();
                let domains: Vec<Value> = by_domain
                    .into_iter()
                    .take(100)
                    .map(|(domain, (count, names))| {
                        json!({
                            "domain": domain,
                            "count": count,
                            "names": names,
                        })
                    })
                    .collect();
                let val = json!({
                    "profileId": profile_id,
                    "totalCount": total_count,
                    "domainCount": domain_count,
                    "valuesStripped": true,
                    "domains": domains,
                });
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!(
                        "共检出 {total_count} 条 Cookie（{domain_count} 个域名，已剥离敏感值）"
                    ),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "import_profile_cookies" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let profile_id = require_str(args, "profileId")?.to_string();
                let raw_cookies = args
                    .get("cookies")
                    .cloned()
                    .ok_or_else(|| AssistantError::new("invalid_args", "缺少必填参数 `cookies`"))?;
                let cookies: Vec<ProfileCookie> =
                    serde_json::from_value(raw_cookies).map_err(|e| {
                        AssistantError::new("invalid_args", format!("Cookie 数组格式无效: {e}"))
                    })?;
                if cookies.is_empty() {
                    return Err(AssistantError::new("invalid_args", "Cookie 列表不能为空"));
                }
                let windows = Arc::clone(&self.windows);
                let conn_copy = conn_id.clone();
                let pid_copy = profile_id.clone();
                let imported = tokio::task::spawn_blocking(move || {
                    windows.import_profile_cookies(&conn_copy, &pid_copy, &cookies)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "导入 Profile Cookie 中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已向 Profile ({profile_id}) 导入 {imported} 条 Cookie"),
                    model_content: json!({
                        "profileId": profile_id,
                        "importedCount": imported,
                    }),
                    detail: None,
                    ui_intent: None,
                })
            }
            "clear_profile_local_data" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let profile_id = require_str(args, "profileId")?.to_string();
                let options = ClearLocalDataOptions {
                    cookies: args
                        .get("cookies")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    cache: args.get("cache").and_then(Value::as_bool).unwrap_or(false),
                    site_data: args
                        .get("siteData")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    history: args
                        .get("history")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                };
                if !options.cookies && !options.cache && !options.site_data && !options.history {
                    return Err(AssistantError::new(
                        "invalid_args",
                        "请至少选择一项要清理的本地数据（cookies/cache/siteData/history）",
                    ));
                }
                let windows = Arc::clone(&self.windows);
                let conn_copy = conn_id.clone();
                let pid_copy = profile_id.clone();
                let opts_copy = options.clone();
                let result = tokio::task::spawn_blocking(move || {
                    windows.clear_profile_local_data(&conn_copy, &pid_copy, &opts_copy)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "清理 Profile 本地数据中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                let scope_text = result.cleared_scopes.join("、");
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!(
                        "已清理 Profile ({profile_id}) 的本地数据（{scope_text}）：移除 {} 项，释放 {} 字节",
                        result.removed_entries, result.freed_bytes
                    ),
                    model_content: json!(result),
                    detail: None,
                    ui_intent: None,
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
                    let profile = windows.get_summary(&conn_check, &pid_check)?;
                    let is_alias_firefox = profile.provider_id == BrowserProviderId::AliasMode
                        && profile
                            .settings
                            .alias_engine
                            .as_deref()
                            .is_some_and(|e| e.eq_ignore_ascii_case("firefox"));
                    let enable_automation =
                        profile.provider_id != BrowserProviderId::Camoufox && !is_alias_firefox;
                    windows.start_window_with_automation_options(
                        &pid_check,
                        None,
                        false,
                        enable_automation,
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
                let appearance = FolderAppearance {
                    color: optional_str(args, "color").map(str::to_string),
                    icon: optional_str(args, "icon").unwrap_or("folder").to_string(),
                };
                let windows = Arc::clone(&self.windows);
                let groups = self.groups.clone();
                let conn_copy = conn_id.clone();
                let created = tokio::task::spawn_blocking(move || {
                    windows.create_folder(&groups, &conn_copy, &name, &note, appearance)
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
            "update_folder" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let folder_id = require_str(args, "folderId")?.to_string();
                let new_name = optional_str(args, "name").map(str::to_string);
                let new_note = args.get("note").and_then(Value::as_str).map(str::to_string);
                let has_color = args.get("color").is_some();
                let new_color = optional_str(args, "color").map(str::to_string);
                let new_icon = optional_str(args, "icon").map(str::to_string);
                let windows = Arc::clone(&self.windows);
                let groups = self.groups.clone();
                let conn_copy = conn_id.clone();
                let fid_copy = folder_id.clone();
                let updated_name = tokio::task::spawn_blocking(move || {
                    let existing = groups
                        .get_for_connection(&conn_copy, &fid_copy)
                        .map_err(|msg| BrowserError::new("folder_error", msg))?
                        .ok_or_else(|| BrowserError::new("folder_missing", "文件夹不存在"))?;
                    let final_name = new_name.unwrap_or_else(|| existing.name.clone());
                    let final_note = new_note.unwrap_or_else(|| existing.note.clone());
                    let appearance = if has_color || new_icon.is_some() {
                        Some(FolderAppearance {
                            color: if has_color {
                                new_color
                            } else {
                                existing.color.clone()
                            },
                            icon: new_icon.unwrap_or_else(|| existing.icon.clone()),
                        })
                    } else {
                        None
                    };
                    windows.update_folder(
                        &groups,
                        &conn_copy,
                        &fid_copy,
                        &final_name,
                        &final_note,
                        appearance,
                    )?;
                    Ok::<String, BrowserError>(final_name)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "更新 Folder 中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已更新 Folder「{updated_name}」({folder_id})"),
                    model_content: json!({
                        "folderId": folder_id,
                        "name": updated_name,
                        "updated": true,
                    }),
                    detail: None,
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
            "save_tag" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let name = require_str(args, "name")?.to_string();
                let color = optional_str(args, "color").unwrap_or("blue").to_string();
                let tag_id = optional_str(args, "tagId")
                    .or_else(|| optional_str(args, "id"))
                    .map(str::to_string)
                    .unwrap_or_else(|| Uuid::new_v4().to_string());
                let db_path = self.raccoon_db_path.clone();
                let conn_copy = conn_id.clone();
                let saved = tokio::task::spawn_blocking(move || {
                    TagLibrary::new(db_path).save(
                        &conn_copy,
                        Tag {
                            id: tag_id,
                            name,
                            color,
                        },
                        None,
                    )
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "保存标签中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.windows.notify_workspace_changed(&conn_id);
                let val = serde_json::to_value(&saved).unwrap_or(Value::Null);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已保存标签「{}」({})", saved.name, saved.id),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "delete_tag" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let tag_id = require_str(args, "tagId")?.to_string();
                let db_path = self.raccoon_db_path.clone();
                let conn_copy = conn_id.clone();
                let tid_copy = tag_id.clone();
                tokio::task::spawn_blocking(move || {
                    TagLibrary::new(db_path).delete(&conn_copy, &tid_copy)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "删除标签中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.windows.notify_workspace_changed(&conn_id);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已删除标签 ({tag_id})"),
                    model_content: json!({ "deleted": true, "tagId": tag_id }),
                    detail: None,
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
            "save_proxy" => {
                let existing_id = optional_str(args, "id").map(str::to_string);
                let raw_url = optional_str(args, "url")
                    .or_else(|| optional_str(args, "raw"))
                    .map(str::to_string);
                let explicit_kind = optional_str(args, "kind")
                    .map(parse_proxy_kind)
                    .transpose()?;
                let explicit_host = optional_str(args, "host").map(str::to_string);
                let explicit_port = parse_port_opt(args, "port")?;
                let explicit_name = args.get("name").and_then(Value::as_str).map(str::to_string);
                let explicit_user = args
                    .get("username")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let explicit_pass = args
                    .get("password")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let explicit_country = args
                    .get("country")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let explicit_notes = args
                    .get("notes")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let rotation_url = optional_str(args, "rotationUrl").map(str::to_string);
                let dedup = args.get("dedup").and_then(Value::as_bool).unwrap_or(true);
                let test_after_save = args
                    .get("testAfterSave")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);

                let db_path = self.raccoon_db_path.clone();
                let (saved, rotation_configured, test_snapshot, test_error) =
                    tokio::task::spawn_blocking(move || {
                        let lib = ProxyLibrary::new(db_path);
                        let entry = if let Some(id) = existing_id {
                            let mut current = lib.get(&id)?;
                            if let Some(raw) = raw_url {
                                let fallback = explicit_kind
                                    .clone()
                                    .unwrap_or_else(|| current.kind.clone());
                                let mut parsed = bulk_parse_proxies(&raw, fallback)?;
                                if parsed.len() != 1 {
                                    return Err(BrowserError::new(
                                        "invalid_config",
                                        "单条保存仅接受 1 条代理；多条请使用 bulk_import_proxies",
                                    ));
                                }
                                let item = parsed.remove(0);
                                current.kind = item.kind;
                                current.host = item.host;
                                current.port = item.port;
                                if !item.username.is_empty() || !item.password.is_empty() {
                                    current.username = item.username;
                                    current.password = item.password;
                                }
                            }
                            if let Some(k) = explicit_kind {
                                current.kind = k;
                            }
                            if let Some(h) = explicit_host {
                                current.host = h;
                            }
                            if let Some(p) = explicit_port {
                                current.port = p;
                            }
                            if let Some(n) = explicit_name {
                                current.name = n;
                            }
                            if let Some(u) = explicit_user {
                                current.username = u;
                            }
                            if let Some(pw) = explicit_pass {
                                current.password = pw;
                            }
                            if let Some(c) = explicit_country {
                                current.country = c;
                            }
                            if let Some(nt) = explicit_notes {
                                current.notes = nt;
                            }
                            lib.save(current)?
                        } else {
                            let mut candidate = if let Some(raw) = raw_url {
                                let fallback = explicit_kind.clone().unwrap_or(ProxyKind::Socks5);
                                let mut parsed = bulk_parse_proxies(&raw, fallback)?;
                                if parsed.len() != 1 {
                                    return Err(BrowserError::new(
                                        "invalid_config",
                                        "单条保存仅接受 1 条代理；多条请使用 bulk_import_proxies",
                                    ));
                                }
                                let mut item = parsed.remove(0);
                                item.id.clear();
                                if let Some(k) = explicit_kind {
                                    item.kind = k;
                                }
                                if let Some(h) = explicit_host {
                                    item.host = h;
                                }
                                if let Some(p) = explicit_port {
                                    item.port = p;
                                }
                                if let Some(n) = explicit_name {
                                    item.name = n;
                                }
                                if let Some(u) = explicit_user {
                                    item.username = u;
                                }
                                if let Some(pw) = explicit_pass {
                                    item.password = pw;
                                }
                                if let Some(c) = explicit_country {
                                    item.country = c;
                                }
                                if let Some(nt) = explicit_notes {
                                    item.notes = nt;
                                }
                                item
                            } else {
                                let host = explicit_host.ok_or_else(|| {
                                    BrowserError::new(
                                        "invalid_config",
                                        "缺少代理主机 `host`（或提供完整代理 `url`）",
                                    )
                                })?;
                                let port = explicit_port.ok_or_else(|| {
                                    BrowserError::new(
                                        "invalid_config",
                                        "缺少代理端口 `port`（或提供完整代理 `url`）",
                                    )
                                })?;
                                let name = explicit_name
                                    .filter(|n| !n.trim().is_empty())
                                    .unwrap_or_else(|| format!("{host}:{port}"));
                                ProxyEntry {
                                    id: String::new(),
                                    name,
                                    kind: explicit_kind.unwrap_or(ProxyKind::Socks5),
                                    host,
                                    port,
                                    username: explicit_user.unwrap_or_default(),
                                    password: explicit_pass.unwrap_or_default(),
                                    country: explicit_country.unwrap_or_default(),
                                    notes: explicit_notes.unwrap_or_default(),
                                }
                            };
                            if candidate.name.trim().is_empty() {
                                candidate.name = format!("{}:{}", candidate.host, candidate.port);
                            }
                            if dedup {
                                lib.save_dedup(candidate)?
                            } else {
                                lib.save(candidate)?
                            }
                        };

                        let mut rotation_configured = false;
                        if let Some(rot) = rotation_url {
                            lib.rotation_set(&entry.id, Some(&rot))?;
                            rotation_configured = true;
                        }
                        let (snap, test_err) = if test_after_save {
                            match lib.full_test(entry.clone()) {
                                Ok(s) => (Some(s), None),
                                Err(err) => (None, Some(err.message)),
                            }
                        } else {
                            (None, None)
                        };
                        Ok::<_, BrowserError>((entry, rotation_configured, snap, test_err))
                    })
                    .await
                    .map_err(|_| AssistantError::new("task_join", "保存代理任务中断"))?
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.emit_store_changed("proxies");
                let proxy_val = redact_proxy_entry(&saved);
                let mut payload = json!({
                    "proxy": proxy_val,
                    "rotationConfigured": rotation_configured,
                });
                if let Some(snap) = test_snapshot {
                    payload["testSnapshot"] =
                        redact_sensitive_json(&serde_json::to_value(&snap).unwrap_or(Value::Null));
                }
                if let Some(err_msg) = test_error {
                    payload["testError"] = Value::String(err_msg);
                }
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!(
                        "已保存代理「{}」({}:{}, id={})",
                        saved.name, saved.host, saved.port, saved.id
                    ),
                    model_content: payload.clone(),
                    detail: Some(payload),
                    ui_intent: None,
                })
            }
            "bulk_import_proxies" => {
                let text = require_str(args, "text")?.to_string();
                let default_kind = optional_str(args, "defaultKind")
                    .map(parse_proxy_kind)
                    .transpose()?
                    .unwrap_or(ProxyKind::Socks5);
                let db_path = self.raccoon_db_path.clone();
                let (parsed_count, added, matched) = tokio::task::spawn_blocking(move || {
                    let parsed = bulk_parse_proxies(&text, default_kind)?;
                    if parsed.is_empty() {
                        return Err(BrowserError::new(
                            "invalid_config",
                            "未解析出任何有效代理条目",
                        ));
                    }
                    let parsed_count = parsed.len();
                    let lib = ProxyLibrary::new(db_path);
                    let added = lib.bulk_save(parsed.clone())?;
                    let all_saved = lib.list()?;
                    let mut matched = Vec::new();
                    for item in parsed.iter().take(50) {
                        if let Some(found) = all_saved.iter().find(|s| {
                            s.kind == item.kind
                                && s.host == item.host
                                && s.port == item.port
                                && s.username == item.username
                                && s.password == item.password
                        }) {
                            matched.push(redact_proxy_entry(found));
                        }
                    }
                    Ok::<_, BrowserError>((parsed_count, added, matched))
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "批量导入代理任务中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.emit_store_changed("proxies");
                let skipped = parsed_count.saturating_sub(added);
                let val = json!({
                    "parsed": parsed_count,
                    "added": added,
                    "skippedDuplicates": skipped,
                    "proxies": matched,
                });
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!(
                        "代理批量导入完成：解析 {parsed_count} 条，新增 {added} 条，去重跳过 {skipped} 条"
                    ),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "delete_proxy" => {
                let proxy_id = require_str(args, "proxyId")?.to_string();
                let db_path = self.raccoon_db_path.clone();
                let pid_copy = proxy_id.clone();
                tokio::task::spawn_blocking(move || ProxyLibrary::new(db_path).delete(&pid_copy))
                    .await
                    .map_err(|_| AssistantError::new("task_join", "删除代理任务中断"))?
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.emit_store_changed("proxies");
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已从全局代理库删除代理 ({proxy_id})"),
                    model_content: json!({ "deleted": true, "proxyId": proxy_id }),
                    detail: None,
                    ui_intent: None,
                })
            }
            "set_proxy_rotation_url" => {
                let proxy_id = require_str(args, "proxyId")?.to_string();
                let url = optional_str(args, "url").map(str::to_string);
                let configured = url.is_some();
                let db_path = self.raccoon_db_path.clone();
                let pid_copy = proxy_id.clone();
                tokio::task::spawn_blocking(move || {
                    ProxyLibrary::new(db_path).rotation_set(&pid_copy, url.as_deref())
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "配置换 IP 链接中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.emit_store_changed("proxies");
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: if configured {
                        format!("已为代理 ({proxy_id}) 配置换 IP 链接")
                    } else {
                        format!("已清除代理 ({proxy_id}) 的换 IP 链接")
                    },
                    model_content: json!({
                        "proxyId": proxy_id,
                        "rotationConfigured": configured,
                    }),
                    detail: None,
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
                self.emit_store_changed("proxies");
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
            "proxy_test_history" => {
                let proxy_id = require_str(args, "proxyId")?.to_string();
                let db_path = self.raccoon_db_path.clone();
                let history = tokio::task::spawn_blocking(move || {
                    ProxyLibrary::new(db_path).history(&proxy_id)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "读取代理测试历史中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                let count = history.len();
                let val = redact_sensitive_json(
                    &serde_json::to_value(&history).unwrap_or_else(|_| json!([])),
                );
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("共读取 {count} 条代理历史检测快照"),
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
                self.emit_store_changed("proxies");
                let val = redact_sensitive_json(&serde_json::to_value(&res).unwrap_or(Value::Null));
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已执行代理 ({proxy_id}) 切换出口 IP"),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "verify_payment_proxies" => {
                let proxy_ids = string_vec(args, "proxyIds");
                if proxy_ids.is_empty() {
                    return Err(AssistantError::new(
                        "invalid_args",
                        "缺少必填参数 `proxyIds`",
                    ));
                }
                let gateway = PaymentGateway::parse(optional_str(args, "gateway"))
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                let windows = Arc::clone(&self.windows);
                let results = tokio::task::spawn_blocking(move || {
                    payment_verify::verify_proxies(&windows, proxy_ids, gateway)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "代理支付连通性检测中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                let count = results.len();
                let val = serde_json::to_value(&results).unwrap_or_else(|_| json!([]));
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已完成 {count} 条代理的支付网关连通性检测"),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "verify_payment_profile" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let profile_id = require_str(args, "profileId")?.to_string();
                let gateway = PaymentGateway::parse(optional_str(args, "gateway"))
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                let mode = optional_str(args, "mode").unwrap_or("fast").to_string();
                let windows = Arc::clone(&self.windows);
                let result = tokio::task::spawn_blocking(move || {
                    payment_verify::verify_profile(&windows, &conn_id, &profile_id, gateway, &mode)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "Profile 支付连通性检测中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                let summary = result.summary.clone();
                let val = serde_json::to_value(&result).unwrap_or(Value::Null);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary,
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            // ── Managed Extension Library ──
            "list_extensions" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let windows = Arc::clone(&self.windows);
                let list = tokio::task::spawn_blocking(move || {
                    shardbrowser_extensions::list_internal(&windows, &conn_id)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "读取扩展库中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                let summarized: Vec<Value> = list.iter().map(summarize_extension_entry).collect();
                let count = summarized.len();
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("扩展库共有 {count} 个扩展"),
                    model_content: Value::Array(summarized.clone()),
                    detail: Some(Value::Array(summarized)),
                    ui_intent: None,
                })
            }
            "import_extension_from_url" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let url = require_str(args, "url")?.to_string();
                let separate = args
                    .get("separate")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let auto_add = args.get("autoAdd").and_then(Value::as_bool);
                let folder_ids = optional_string_vec(args, "folderIds");
                let apply_existing = args
                    .get("applyExisting")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                let app = self.app_handle.clone().ok_or_else(|| {
                    AssistantError::new("unavailable", "当前运行时缺少应用句柄，无法下载扩展")
                })?;
                let mut entry = shardbrowser_extensions::import_url_internal(
                    app,
                    Arc::clone(&self.windows),
                    conn_id.clone(),
                    url,
                    separate,
                )
                .await
                .map_err(|e| AssistantError::new(e.code, e.message))?;

                if let Some(enable_auto) = auto_add {
                    let windows = Arc::clone(&self.windows);
                    let cid = conn_id.clone();
                    let eid = entry.id.clone();
                    entry = tokio::task::spawn_blocking(move || {
                        shardbrowser_extensions::set_auto_add_internal(
                            &windows,
                            &cid,
                            &eid,
                            enable_auto,
                        )
                    })
                    .await
                    .map_err(|_| AssistantError::new("task_join", "更新扩展自动添加规则中断"))?
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                    self.emit_store_changed("extensions");
                }

                let mut folder_apply_val = Value::Null;
                if let Some(fids) = folder_ids
                    && !fids.is_empty()
                {
                    let windows = Arc::clone(&self.windows);
                    let cid = conn_id.clone();
                    let eid = entry.id.clone();
                    let applied = tokio::task::spawn_blocking(move || {
                        shardbrowser_extensions::set_folders_internal(
                            &windows,
                            &cid,
                            &eid,
                            fids,
                            apply_existing,
                        )
                    })
                    .await
                    .map_err(|_| AssistantError::new("task_join", "绑定扩展 Folder 规则中断"))?
                    .map_err(|e| AssistantError::new(e.code, e.message))?;
                    entry = applied.entry;
                    self.emit_store_changed("extensions");
                    if applied.updated_profiles > 0 {
                        self.windows.notify_workspace_changed(&conn_id);
                        self.emit_store_changed("profiles");
                    }
                    folder_apply_val = json!({
                        "updatedProfiles": applied.updated_profiles,
                        "skippedRunning": applied.skipped_running,
                        "skippedLocked": applied.skipped_locked,
                    });
                }

                let mut val = summarize_extension_entry(&entry);
                if !folder_apply_val.is_null() {
                    val["folderApply"] = folder_apply_val;
                }
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!(
                        "已导入扩展「{}」v{} ({})",
                        entry.name, entry.version, entry.id
                    ),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "import_extension_from_path" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let path = require_str(args, "path")?.to_string();
                let separate = args
                    .get("separate")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let auto_add = args.get("autoAdd").and_then(Value::as_bool);
                let windows = Arc::clone(&self.windows);
                let conn_copy = conn_id.clone();
                let entry = tokio::task::spawn_blocking(move || {
                    let mut installed = shardbrowser_extensions::install_from_path(
                        &windows,
                        &conn_copy,
                        Path::new(&path),
                        separate,
                    )?;
                    if let Some(enable_auto) = auto_add {
                        installed = shardbrowser_extensions::set_auto_add_internal(
                            &windows,
                            &conn_copy,
                            &installed.id,
                            enable_auto,
                        )?;
                    }
                    Ok::<ExtensionEntry, BrowserError>(installed)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "导入本地扩展任务中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.emit_store_changed("extensions");
                let val = summarize_extension_entry(&entry);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!(
                        "已从本机导入扩展「{}」v{} ({})",
                        entry.name, entry.version, entry.id
                    ),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "set_extension_auto_add" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let ext_id = require_str(args, "extensionId")?.to_string();
                let auto_add = args
                    .get("autoAdd")
                    .and_then(Value::as_bool)
                    .ok_or_else(|| {
                        AssistantError::new("invalid_args", "缺少必填布尔参数 `autoAdd`")
                    })?;
                let windows = Arc::clone(&self.windows);
                let entry = tokio::task::spawn_blocking(move || {
                    shardbrowser_extensions::set_auto_add_internal(
                        &windows, &conn_id, &ext_id, auto_add,
                    )
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "更新扩展自动添加规则中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.emit_store_changed("extensions");
                let val = summarize_extension_entry(&entry);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: if auto_add {
                        format!("已开启扩展「{}」的新建 Profile 自动添加", entry.name)
                    } else {
                        format!("已关闭扩展「{}」的新建 Profile 自动添加", entry.name)
                    },
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "set_extension_folders" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let ext_id = require_str(args, "extensionId")?.to_string();
                let folder_ids = string_vec(args, "folderIds");
                let apply_existing = args
                    .get("applyExisting")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                let windows = Arc::clone(&self.windows);
                let conn_copy = conn_id.clone();
                let res = tokio::task::spawn_blocking(move || {
                    shardbrowser_extensions::set_folders_internal(
                        &windows,
                        &conn_copy,
                        &ext_id,
                        folder_ids,
                        apply_existing,
                    )
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "更新扩展 Folder 规则中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.emit_store_changed("extensions");
                if res.updated_profiles > 0 {
                    self.windows.notify_workspace_changed(&conn_id);
                    self.emit_store_changed("profiles");
                }
                let val = json!({
                    "entry": summarize_extension_entry(&res.entry),
                    "updatedProfiles": res.updated_profiles,
                    "skippedRunning": res.skipped_running,
                    "skippedLocked": res.skipped_locked,
                });
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!(
                        "已更新扩展「{}」的 Folder 规则（同步 {} 个既有 Profile）",
                        res.entry.name, res.updated_profiles
                    ),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "check_extension_updates" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let (updates, news) = shardbrowser_extensions::check_updates_internal(
                    Arc::clone(&self.windows),
                    conn_id,
                )
                .await
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.emit_store_changed("extension-updates");
                let fresh_count = news.fresh.len();
                let flagged_count = news.flagged.len();
                let val = json!({
                    "updates": updates,
                    "news": news,
                });
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!(
                        "扩展更新检查完成：发现 {fresh_count} 个可用更新，{flagged_count} 个风险标记"
                    ),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "update_extension" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let ext_id = require_str(args, "extensionId")?.to_string();
                let confirmed = args
                    .get("confirmed")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let app = self.app_handle.clone().ok_or_else(|| {
                    AssistantError::new("unavailable", "当前运行时缺少应用句柄，无法更新扩展")
                })?;
                let done = shardbrowser_extensions::update_internal(
                    app,
                    Arc::clone(&self.windows),
                    conn_id,
                    ext_id.clone(),
                    confirmed,
                )
                .await
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                let val = serde_json::to_value(&done).unwrap_or(Value::Null);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已完成扩展 ({ext_id}) 更新处理"),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "delete_extension" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let ext_id = require_str(args, "extensionId")?.to_string();
                let windows = Arc::clone(&self.windows);
                let conn_copy = conn_id.clone();
                let eid_copy = ext_id.clone();
                tokio::task::spawn_blocking(move || {
                    shardbrowser_extensions::delete_internal(&windows, &conn_copy, &eid_copy)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "删除扩展任务中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.emit_store_changed("extensions");
                self.emit_store_changed("profiles");
                self.windows.notify_workspace_changed(&conn_id);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已从扩展库删除扩展 ({ext_id})"),
                    model_content: json!({ "deleted": true, "extensionId": ext_id }),
                    detail: None,
                    ui_intent: None,
                })
            }
            // ── Managed Bookmarks Library ──
            "list_bookmarks" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let db_path = self.raccoon_db_path.clone();
                let list = tokio::task::spawn_blocking(move || {
                    shardbrowser_bookmarks::list_at(&db_path, &conn_id)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "读取书签库中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                let count = list.len();
                let val = serde_json::to_value(&list).unwrap_or_else(|_| json!([]));
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("书签库共有 {count} 条书签"),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "save_bookmark" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let title = require_str(args, "title")?.to_string();
                let url = require_str(args, "url")?.to_string();
                let id = optional_str(args, "bookmarkId")
                    .or_else(|| optional_str(args, "id"))
                    .unwrap_or("")
                    .to_string();
                let folder = optional_str(args, "folder").unwrap_or("").to_string();
                let root = optional_str(args, "root").unwrap_or("").to_string();
                let path = string_vec(args, "path");
                let db_path = self.raccoon_db_path.clone();
                let saved = tokio::task::spawn_blocking(move || {
                    shardbrowser_bookmarks::save_at(
                        &db_path,
                        &conn_id,
                        Bookmark {
                            id,
                            title,
                            url,
                            folder,
                            root,
                            path,
                        },
                    )
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "保存书签任务中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.emit_store_changed("bookmarks");
                let val = serde_json::to_value(&saved).unwrap_or(Value::Null);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已保存书签「{}」({})", saved.title, saved.id),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "delete_bookmark" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let bookmark_id = require_str(args, "bookmarkId")?.to_string();
                let db_path = self.raccoon_db_path.clone();
                let bid_copy = bookmark_id.clone();
                tokio::task::spawn_blocking(move || {
                    shardbrowser_bookmarks::delete_at(&db_path, &conn_id, &bid_copy)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "删除书签任务中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                self.emit_store_changed("bookmarks");
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已删除书签 ({bookmark_id})"),
                    model_content: json!({ "deleted": true, "bookmarkId": bookmark_id }),
                    detail: None,
                    ui_intent: None,
                })
            }
            // ── Profile Templates ──
            "list_profile_templates" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let db_path = self.raccoon_db_path.clone();
                let list = tokio::task::spawn_blocking(move || {
                    profile_templates::list_at(&db_path, &conn_id)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "读取 Profile 模板中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                let count = list.len();
                let val = serde_json::to_value(&list).unwrap_or_else(|_| json!([]));
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("共读取 {count} 个 Profile 模板"),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "save_profile_template" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let name = require_str(args, "name")?.to_string();
                let settings: ProfileTemplateSettings = match args.get("settings") {
                    Some(val) if !val.is_null() => {
                        serde_json::from_value(val.clone()).map_err(|e| {
                            AssistantError::new(
                                "invalid_args",
                                format!("模板 `settings` 参数格式无效: {e}"),
                            )
                        })?
                    }
                    _ => ProfileTemplateSettings::default(),
                };
                let input = SaveProfileTemplateInput {
                    id: optional_str(args, "templateId")
                        .or_else(|| optional_str(args, "id"))
                        .map(str::to_string),
                    name,
                    is_default: args
                        .get("isDefault")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    folder_id: optional_str(args, "folderId").map(str::to_string),
                    tag_ids: string_vec(args, "tagIds"),
                    source_preset_id: optional_str(args, "sourcePresetId").map(str::to_string),
                    source_os: optional_str(args, "sourceOs").map(str::to_string),
                    settings,
                };
                let db_path = self.raccoon_db_path.clone();
                let saved = tokio::task::spawn_blocking(move || {
                    profile_templates::save_at(&db_path, &conn_id, input)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "保存 Profile 模板中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                let val = serde_json::to_value(&saved).unwrap_or(Value::Null);
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已保存 Profile 模板「{}」({})", saved.name, saved.id),
                    model_content: val.clone(),
                    detail: Some(val),
                    ui_intent: None,
                })
            }
            "delete_profile_template" => {
                let conn_id = require_str(args, "connectionId")?.to_string();
                let template_id = require_str(args, "templateId")?.to_string();
                let db_path = self.raccoon_db_path.clone();
                let tid_copy = template_id.clone();
                tokio::task::spawn_blocking(move || {
                    profile_templates::delete_at(&db_path, &conn_id, &tid_copy)
                })
                .await
                .map_err(|_| AssistantError::new("task_join", "删除 Profile 模板中断"))?
                .map_err(|e| AssistantError::new(e.code, e.message))?;
                Ok(ToolExecutionOutput {
                    outcome: "ok".into(),
                    summary: format!("已删除 Profile 模板 ({template_id})"),
                    model_content: json!({ "deleted": true, "templateId": template_id }),
                    detail: None,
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
