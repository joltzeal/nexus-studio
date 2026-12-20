use crate::core::browser::lease::{
    LeaseOwnerKind, ProfileAutomationLeaseRegistry, ProfileLeaseGuard,
};
use crate::core::browser::provider::BrowserProviderId;
use crate::core::network_proxy::NetworkProxyStore;
use crate::core::plugin_host::manifest::Capability;
use crate::core::plugin_host::{PluginHost, PluginView};
use crate::core::plugin_service::{self, CallInput};
use crate::core::runtime_paths::RuntimePaths;
use crate::core::window_service::WindowService;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::watch;

pub const SCRIPT_PACK_MANIFEST_FILE: &str = "raccoon.script.json";
const PACK_META_FILE: &str = ".raccoon-script-meta.json";
const RUN_HISTORY_FILE: &str = "script-runs.json";
pub(crate) const WORKER_SCRIPT_SOURCE: &str =
    include_str!("../../../../../scripts/cdp-tasks/stdio-worker.mjs");
pub(crate) const SHARD_MOTION_SOURCE: &str =
    include_str!("../../../../../scripts/cdp-tasks/shard-motion.mjs");
const MAX_PACK_BYTES: u64 = 10 * 1024 * 1024;
const MAX_RUN_HISTORY: usize = 100;
const MAX_RUN_LOGS: usize = 300;
const SCRIPT_RUNS_CHANGED_EVENT: &str = "raccoon://script-runs-changed";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptTaskError {
    pub code: String,
    pub message: String,
}

impl ScriptTaskError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

pub type ScriptTaskResult<T> = Result<T, ScriptTaskError>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum ScriptDriver {
    #[default]
    Cdp,
    Webdriver,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum ScriptCategory {
    Check,
    Warmup,
    Form,
    Workflow,
    #[default]
    Custom,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum ScriptFieldType {
    #[default]
    Text,
    Password,
    Number,
    Boolean,
    Select,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScriptSelectOption {
    pub value: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScriptPluginHint {
    pub plugin_id: String,
    pub method: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capability: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScriptFieldDefinition {
    pub name: String,
    pub label: String,
    #[serde(default)]
    pub r#type: ScriptFieldType,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub secret: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_value: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<ScriptSelectOption>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_length: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_length: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plugin_hint: Option<ScriptPluginHint>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScriptTaskDescriptor {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub category: ScriptCategory,
    #[serde(default)]
    pub driver: ScriptDriver,
    pub entry: String,
    #[serde(default = "default_true")]
    pub dry_run_default: bool,
    #[serde(default)]
    pub fields: Vec<ScriptFieldDefinition>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScriptPackManifest {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub description: String,
    pub tasks: Vec<ScriptTaskDescriptor>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ScriptPackSource {
    Imported,
    Workspace,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptPackView {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub source: ScriptPackSource,
    pub root_dir: String,
    pub installed_at: String,
    pub updated_at: String,
    pub tasks: Vec<ScriptTaskDescriptor>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PackMeta {
    installed_at: String,
    updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScriptPluginBinding {
    pub plugin_id: String,
    pub method: String,
    #[serde(default = "empty_object")]
    pub payload: Value,
    pub path: String,
    #[serde(default)]
    pub capability: Option<String>,
    #[serde(default)]
    pub optional: bool,
}

fn empty_object() -> Value {
    Value::Object(Map::new())
}

fn default_timeout_ms() -> u64 {
    60_000
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScriptRunRequest {
    pub operation_id: String,
    pub pack_id: String,
    pub task_id: String,
    pub connection_id: String,
    pub profile_id: String,
    #[serde(default = "default_true")]
    pub dry_run: bool,
    #[serde(default)]
    pub fields: Map<String, Value>,
    #[serde(default)]
    pub bindings: BTreeMap<String, ScriptPluginBinding>,
    #[serde(default)]
    pub stop_profile_on_blocked: bool,
    #[serde(default)]
    pub stop_profile_on_failure: bool,
    #[serde(default)]
    pub stop_profile_on_complete: bool,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
    #[serde(default)]
    pub headless: Option<bool>,
    #[serde(default)]
    pub confirm_direct: Option<bool>,
    #[serde(default)]
    pub password: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptRunRecord {
    pub run_id: String,
    pub operation_id: String,
    pub pack_id: String,
    pub pack_name: String,
    pub task_id: String,
    pub task_name: String,
    pub driver: ScriptDriver,
    pub connection_id: String,
    pub profile_id: String,
    pub profile_name: String,
    pub dry_run: bool,
    pub status: String,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub duration_ms: u64,
    pub reused_cdp: bool,
    pub profile_stopped: bool,
    pub current_url: Option<String>,
    pub logs: Vec<String>,
    pub output: Option<Value>,
    pub error: Option<ScriptTaskError>,
}

fn is_safe_identifier(value: &str) -> bool {
    let bytes = value.as_bytes();
    (2..=64).contains(&bytes.len())
        && (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit())
        && bytes.iter().all(|b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(*b, b'.' | b'_' | b'-')
        })
}

fn is_safe_field_name(value: &str) -> bool {
    let bytes = value.as_bytes();
    (1..=64).contains(&bytes.len())
        && bytes[0].is_ascii_alphabetic()
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'_')
}

fn validate_relative_entry(entry: &str) -> ScriptTaskResult<PathBuf> {
    let trimmed = entry.trim();
    if trimmed.is_empty()
        || trimmed.len() > 240
        || trimmed.starts_with('/')
        || trimmed.contains('\\')
        || !(trimmed.ends_with(".mjs") || trimmed.ends_with(".js"))
    {
        return Err(ScriptTaskError::new(
            "invalid_manifest",
            format!("脚本入口路径无效：{entry}"),
        ));
    }
    let path = PathBuf::from(trimmed);
    for comp in path.components() {
        match comp {
            Component::Normal(part) if !part.is_empty() => {}
            _ => {
                return Err(ScriptTaskError::new(
                    "invalid_manifest",
                    format!("脚本入口路径包含不允许的路径段：{entry}"),
                ));
            }
        }
    }
    Ok(path)
}

fn normalize_and_validate_manifest(
    mut manifest: ScriptPackManifest,
    pack_dir: &Path,
) -> ScriptTaskResult<ScriptPackManifest> {
    if manifest.schema_version != 1 {
        return Err(ScriptTaskError::new(
            "invalid_manifest",
            "仅支持 schemaVersion 为 1 的脚本包清单",
        ));
    }
    if !is_safe_identifier(&manifest.id) {
        return Err(ScriptTaskError::new(
            "invalid_manifest",
            "脚本包 id 格式无效（需 2-64 位小写字母、数字或 . _ -）",
        ));
    }
    if manifest.name.trim().is_empty() || manifest.name.len() > 200 {
        return Err(ScriptTaskError::new(
            "invalid_manifest",
            "脚本包名称不能为空且不超过 200 字符",
        ));
    }
    if semver::Version::parse(manifest.version.trim()).is_err() {
        return Err(ScriptTaskError::new(
            "invalid_manifest",
            "脚本包 version 必须是合法的语义化版本号（例如 0.1.0）",
        ));
    }
    if manifest.tasks.is_empty() || manifest.tasks.len() > 50 {
        return Err(ScriptTaskError::new(
            "invalid_manifest",
            "脚本包至少包含 1 个任务且不超过 50 个任务",
        ));
    }
    let mut seen_tasks = HashSet::new();
    for task in &mut manifest.tasks {
        if !is_safe_identifier(&task.id) {
            return Err(ScriptTaskError::new(
                "invalid_manifest",
                format!("任务 id 格式无效：{}", task.id),
            ));
        }
        if !seen_tasks.insert(task.id.clone()) {
            return Err(ScriptTaskError::new(
                "invalid_manifest",
                format!("脚本包中存在重复的任务 id：{}", task.id),
            ));
        }
        if task.name.trim().is_empty() || task.name.len() > 200 {
            return Err(ScriptTaskError::new(
                "invalid_manifest",
                format!("任务 {} 的名称无效", task.id),
            ));
        }
        let rel = validate_relative_entry(&task.entry)?;
        let full_entry = pack_dir.join(&rel);
        let meta = fs::symlink_metadata(&full_entry).map_err(|_| {
            ScriptTaskError::new(
                "entry_missing",
                format!("找不到脚本入口文件：{}", task.entry),
            )
        })?;
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err(ScriptTaskError::new(
                "invalid_manifest",
                format!("脚本入口必须是包内普通文件：{}", task.entry),
            ));
        }
        let mut seen_fields = HashSet::new();
        for field in &mut task.fields {
            if !is_safe_field_name(&field.name) {
                return Err(ScriptTaskError::new(
                    "invalid_manifest",
                    format!("任务 {} 的字段名 {} 无效", task.id, field.name),
                ));
            }
            if !seen_fields.insert(field.name.clone()) {
                return Err(ScriptTaskError::new(
                    "invalid_manifest",
                    format!("任务 {} 中存在重复字段 {}", task.id, field.name),
                ));
            }
            if field.r#type == ScriptFieldType::Password {
                field.secret = true;
            }
            if field.r#type == ScriptFieldType::Select
                && field.options.as_ref().is_none_or(Vec::is_empty)
            {
                return Err(ScriptTaskError::new(
                    "invalid_manifest",
                    format!("下拉字段 {} 必须配置 options", field.name),
                ));
            }
        }
    }
    Ok(manifest)
}

fn format_iso_utc(epoch_ms: u128) -> String {
    let secs = (epoch_ms / 1000) as i64;
    let millis = (epoch_ms % 1000) as u32;
    let days = secs.div_euclid(86_400);
    let sec_of_day = secs.rem_euclid(86_400) as u32;
    let hour = sec_of_day / 3600;
    let minute = (sec_of_day % 3600) / 60;
    let second = sec_of_day % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u32;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { y + 1 } else { y };

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

fn now_iso_utc() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format_iso_utc(ms)
}

fn file_mtime_iso(path: &Path) -> String {
    fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| format_iso_utc(d.as_millis()))
        .unwrap_or_else(now_iso_utc)
}

fn read_pack_at(dir: &Path, source: ScriptPackSource) -> ScriptTaskResult<ScriptPackView> {
    let manifest_path = dir.join(SCRIPT_PACK_MANIFEST_FILE);
    let raw = fs::read_to_string(&manifest_path).map_err(|_| {
        ScriptTaskError::new(
            "manifest_missing",
            format!("目录中未找到 {SCRIPT_PACK_MANIFEST_FILE}"),
        )
    })?;
    let parsed: ScriptPackManifest = serde_json::from_str(&raw).map_err(|err| {
        ScriptTaskError::new("invalid_manifest", format!("脚本包清单解析失败：{err}"))
    })?;
    let manifest = normalize_and_validate_manifest(parsed, dir)?;
    let meta_path = dir.join(PACK_META_FILE);
    let fallback_time = file_mtime_iso(&manifest_path);
    let (installed_at, updated_at) = fs::read_to_string(&meta_path)
        .ok()
        .and_then(|text| serde_json::from_str::<PackMeta>(&text).ok())
        .map(|m| (m.installed_at, m.updated_at))
        .unwrap_or_else(|| (fallback_time.clone(), fallback_time));

    Ok(ScriptPackView {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        description: manifest.description,
        source,
        root_dir: dir.to_string_lossy().into_owned(),
        installed_at,
        updated_at,
        tasks: manifest.tasks,
    })
}

fn copy_pack_tree(src: &Path, dst: &Path, budget: &mut u64) -> ScriptTaskResult<()> {
    fs::create_dir_all(dst)
        .map_err(|_| ScriptTaskError::new("io_error", "无法创建脚本包目标目录"))?;
    let entries = fs::read_dir(src)
        .map_err(|_| ScriptTaskError::new("io_error", "无法读取待导入的脚本目录"))?;
    for entry in entries {
        let entry = entry.map_err(|_| ScriptTaskError::new("io_error", "读取脚本目录条目失败"))?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if matches!(
            name_str.as_ref(),
            "node_modules" | ".git" | ".DS_Store" | PACK_META_FILE
        ) {
            continue;
        }
        let src_path = entry.path();
        let meta = fs::symlink_metadata(&src_path)
            .map_err(|_| ScriptTaskError::new("io_error", "无法读取脚本文件属性"))?;
        if meta.file_type().is_symlink() {
            return Err(ScriptTaskError::new(
                "invalid_pack",
                format!("脚本包不允许包含符号链接：{name_str}"),
            ));
        }
        let dst_path = dst.join(&name);
        if meta.is_dir() {
            copy_pack_tree(&src_path, &dst_path, budget)?;
        } else if meta.is_file() {
            *budget = budget.saturating_add(meta.len());
            if *budget > MAX_PACK_BYTES {
                return Err(ScriptTaskError::new(
                    "pack_too_large",
                    "脚本包总大小不能超过 10 MB",
                ));
            }
            fs::copy(&src_path, &dst_path)
                .map_err(|_| ScriptTaskError::new("io_error", "复制脚本文件失败"))?;
        }
    }
    Ok(())
}

fn extract_dotted_path(source: &Value, dotted_path: &str) -> ScriptTaskResult<Option<Value>> {
    let trimmed = dotted_path.trim();
    if trimmed.is_empty() {
        return Err(ScriptTaskError::new(
            "invalid_binding",
            "插件提取路径不能为空",
        ));
    }
    let mut current = source;
    for segment in trimmed.split('.') {
        if segment.is_empty() || matches!(segment, "__proto__" | "constructor" | "prototype") {
            return Err(ScriptTaskError::new(
                "invalid_binding",
                format!("插件提取路径段无效：{segment}"),
            ));
        }
        match current {
            Value::Null => return Ok(None),
            Value::Array(items) => {
                let Ok(index) = segment.parse::<usize>() else {
                    return Ok(None);
                };
                let Some(next) = items.get(index) else {
                    return Ok(None);
                };
                current = next;
            }
            Value::Object(map) => {
                let Some(next) = map.get(segment) else {
                    return Ok(None);
                };
                current = next;
            }
            _ => return Ok(None),
        }
    }
    Ok(Some(current.clone()))
}

fn scrub_string(input: &str, secrets: &[String]) -> String {
    let mut out = input.to_owned();
    for secret in secrets {
        if secret.len() >= 3 && out.contains(secret) {
            out = out.replace(secret, "[REDACTED]");
        }
    }
    out
}

fn scrub_value(value: &Value, secrets: &[String]) -> Value {
    match value {
        Value::String(s) => Value::String(scrub_string(s, secrets)),
        Value::Array(items) => {
            Value::Array(items.iter().map(|v| scrub_value(v, secrets)).collect())
        }
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(k, v)| (k.clone(), scrub_value(v, secrets)))
                .collect(),
        ),
        other => other.clone(),
    }
}

fn resolve_plugin_capability(
    requested: Option<&str>,
    view: &PluginView,
) -> ScriptTaskResult<Capability> {
    if let Some(raw) = requested {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err(ScriptTaskError::new(
                "invalid_plugin_call",
                "capability 不能为空字符串",
            ));
        }
        return Capability::parse(trimmed).ok_or_else(|| {
            ScriptTaskError::new("invalid_plugin_call", format!("未知插件能力：{trimmed}"))
        });
    }
    let granted: Vec<Capability> = view
        .granted
        .iter()
        .filter_map(|name| Capability::parse(name))
        .collect();
    match granted.as_slice() {
        [only] => Ok(*only),
        [] => Err(ScriptTaskError::new(
            "plugin_permission_denied",
            format!("插件 {} 没有可用授权能力", view.id),
        )),
        _ => Err(ScriptTaskError::new(
            "invalid_plugin_call",
            format!("插件 {} 拥有多项能力，请显式指定 capability", view.id),
        )),
    }
}

fn call_plugin_guarded(
    plugins: &PluginHost,
    windows: &WindowService,
    plugin_id: &str,
    requested_capability: Option<&str>,
    method: &str,
    payload: Value,
) -> ScriptTaskResult<Value> {
    if plugin_id.trim().is_empty()
        || plugin_id.len() > 128
        || plugin_id.contains('/')
        || plugin_id.contains('\\')
    {
        return Err(ScriptTaskError::new("invalid_plugin_call", "插件 ID 无效"));
    }
    let view = plugins
        .view_of(plugin_id)
        .map_err(|err| ScriptTaskError::new(err.code(), err.message()))?;
    let capability = resolve_plugin_capability(requested_capability, &view)?;
    plugin_service::automation_http_method_capability(capability, method)
        .map_err(|msg| ScriptTaskError::new("plugin_permission_denied", msg))?;
    let guard_input = CallInput {
        id: plugin_id.to_owned(),
        capability: capability.as_str().to_owned(),
        method: method.to_owned(),
        payload: payload.clone(),
        deadline_ms: Some(30_000),
        expected_identity: None,
    };
    plugin_service::guard_proxy_pool_delete(windows, Some(plugins), &guard_input)
        .map_err(|err| ScriptTaskError::new(err.code, err.message))?;
    plugins
        .call(
            plugin_id,
            capability,
            method,
            payload,
            Duration::from_secs(30),
        )
        .map_err(|err| ScriptTaskError::new(err.code(), err.message()))
}

struct ActiveRunState {
    pack_id: String,
    cancel_tx: watch::Sender<bool>,
}

struct RuntimeState {
    active_runs: HashMap<String, ActiveRunState>,
    runs: VecDeque<ScriptRunRecord>,
}

struct ActiveRunGuard {
    state: Arc<Mutex<RuntimeState>>,
    run_id: String,
    _profile_lease: ProfileLeaseGuard,
}

impl Drop for ActiveRunGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.state.lock() {
            guard.active_runs.remove(&self.run_id);
        }
    }
}

pub struct ScriptTaskService {
    packs_root: PathBuf,
    runs_file: PathBuf,
    dev_packs: Vec<PathBuf>,
    runtime: RuntimePaths,
    network: Option<NetworkProxyStore>,
    windows: Arc<WindowService>,
    plugins: Arc<PluginHost>,
    leases: Arc<ProfileAutomationLeaseRegistry>,
    app_handle: AppHandle,
    state: Arc<Mutex<RuntimeState>>,
}

impl ScriptTaskService {
    pub fn open(
        space_root: PathBuf,
        runtime: RuntimePaths,
        network: Option<NetworkProxyStore>,
        windows: Arc<WindowService>,
        plugins: Arc<PluginHost>,
        leases: Arc<ProfileAutomationLeaseRegistry>,
        app_handle: AppHandle,
    ) -> Result<Self, String> {
        let packs_root = space_root.join("script-packs");
        fs::create_dir_all(&packs_root).map_err(|_| "无法创建脚本包目录".to_string())?;
        let runs_file = space_root.join(RUN_HISTORY_FILE);
        let initial_runs = fs::read_to_string(&runs_file)
            .ok()
            .and_then(|raw| serde_json::from_str::<Vec<ScriptRunRecord>>(&raw).ok())
            .map(|items| {
                items
                    .into_iter()
                    .take(MAX_RUN_HISTORY)
                    .map(|mut r| {
                        if r.status == "running" {
                            r.status = "failed".into();
                            r.finished_at = Some(now_iso_utc());
                            r.error = Some(ScriptTaskError::new(
                                "interrupted",
                                "应用重启前该脚本运行未完成",
                            ));
                        }
                        r
                    })
                    .collect::<VecDeque<_>>()
            })
            .unwrap_or_default();

        let dev_packs = if cfg!(debug_assertions) {
            let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../scripts/cdp-tasks");
            let mut found = Vec::new();
            if let Ok(entries) = fs::read_dir(&root) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.is_dir() && path.join(SCRIPT_PACK_MANIFEST_FILE).is_file() {
                        found.push(path);
                    }
                }
            }
            found.sort();
            found
        } else {
            Vec::new()
        };

        Ok(Self {
            packs_root,
            runs_file,
            dev_packs,
            runtime,
            network,
            windows,
            plugins,
            leases,
            app_handle,
            state: Arc::new(Mutex::new(RuntimeState {
                active_runs: HashMap::new(),
                runs: initial_runs,
            })),
        })
    }

    pub fn has_active_work(&self) -> bool {
        self.state
            .lock()
            .map(|guard| !guard.active_runs.is_empty())
            .unwrap_or(false)
    }

    pub fn catalog(&self) -> ScriptTaskResult<Vec<ScriptPackView>> {
        let mut by_id = BTreeMap::<String, ScriptPackView>::new();

        for dev_dir in &self.dev_packs {
            if let Ok(pack) = read_pack_at(dev_dir, ScriptPackSource::Workspace) {
                by_id.insert(pack.id.clone(), pack);
            }
        }

        if let Ok(entries) = fs::read_dir(&self.packs_root) {
            for entry in entries.flatten() {
                let path = entry.path();
                let name = entry.file_name();
                if name.to_string_lossy().starts_with('.') || !path.is_dir() {
                    continue;
                }
                if let Ok(pack) = read_pack_at(&path, ScriptPackSource::Imported) {
                    by_id.insert(pack.id.clone(), pack);
                }
            }
        }

        Ok(by_id.into_values().collect())
    }

    pub fn import_dir(&self, source_dir: &Path) -> ScriptTaskResult<ScriptPackView> {
        if !source_dir.is_dir() {
            return Err(ScriptTaskError::new(
                "invalid_source",
                "请选择包含 raccoon.script.json 的脚本包目录",
            ));
        }
        let preview = read_pack_at(source_dir, ScriptPackSource::Imported)?;
        {
            let state = self
                .state
                .lock()
                .map_err(|_| ScriptTaskError::new("unavailable", "脚本状态锁不可用"))?;
            if state
                .active_runs
                .values()
                .any(|active| active.pack_id == preview.id)
            {
                return Err(ScriptTaskError::new(
                    "pack_busy",
                    "该脚本包有任务正在运行，请等待结束后再更新导入",
                ));
            }
        }

        let target_dir = self.packs_root.join(&preview.id);
        let staging_dir =
            self.packs_root
                .join(format!(".staging-{}-{}", preview.id, uuid::Uuid::new_v4()));
        if staging_dir.exists() {
            let _ = fs::remove_dir_all(&staging_dir);
        }

        let mut total_bytes = 0u64;
        if let Err(err) = copy_pack_tree(source_dir, &staging_dir, &mut total_bytes) {
            let _ = fs::remove_dir_all(&staging_dir);
            return Err(err);
        }

        let now = now_iso_utc();
        let installed_at = fs::read_to_string(target_dir.join(PACK_META_FILE))
            .ok()
            .and_then(|raw| serde_json::from_str::<PackMeta>(&raw).ok())
            .map(|m| m.installed_at)
            .unwrap_or_else(|| now.clone());
        let meta_bytes = serde_json::to_vec_pretty(&PackMeta {
            installed_at,
            updated_at: now,
        })
        .unwrap_or_default();
        let _ = fs::write(staging_dir.join(PACK_META_FILE), meta_bytes);

        if let Err(err) = read_pack_at(&staging_dir, ScriptPackSource::Imported) {
            let _ = fs::remove_dir_all(&staging_dir);
            return Err(err);
        }

        let backup_dir =
            self.packs_root
                .join(format!(".backup-{}-{}", preview.id, uuid::Uuid::new_v4()));
        let had_existing = target_dir.exists();
        if had_existing {
            fs::rename(&target_dir, &backup_dir).map_err(|_| {
                let _ = fs::remove_dir_all(&staging_dir);
                ScriptTaskError::new("io_error", "无法替换已有脚本包目录")
            })?;
        }
        if fs::rename(&staging_dir, &target_dir).is_err() {
            let _ = fs::remove_dir_all(&staging_dir);
            if had_existing {
                let _ = fs::rename(&backup_dir, &target_dir);
            }
            return Err(ScriptTaskError::new("io_error", "写入脚本包目录失败"));
        }
        if had_existing {
            let _ = fs::remove_dir_all(&backup_dir);
        }

        read_pack_at(&target_dir, ScriptPackSource::Imported)
    }

    pub fn remove_pack(&self, pack_id: &str) -> ScriptTaskResult<()> {
        if !is_safe_identifier(pack_id) {
            return Err(ScriptTaskError::new("invalid_id", "脚本包 ID 格式无效"));
        }
        {
            let state = self
                .state
                .lock()
                .map_err(|_| ScriptTaskError::new("unavailable", "脚本状态锁不可用"))?;
            if state
                .active_runs
                .values()
                .any(|active| active.pack_id == pack_id)
            {
                return Err(ScriptTaskError::new(
                    "pack_busy",
                    "该脚本包正在执行任务，请先停止任务后再移除",
                ));
            }
        }
        let target_dir = self.packs_root.join(pack_id);
        if !target_dir.exists() {
            if self.dev_packs.iter().any(|dev| {
                read_pack_at(dev, ScriptPackSource::Workspace)
                    .map(|p| p.id == pack_id)
                    .unwrap_or(false)
            }) {
                return Err(ScriptTaskError::new(
                    "workspace_pack",
                    "源码调试脚本包来自工作区目录，无需在界面中移除",
                ));
            }
            return Err(ScriptTaskError::new("not_found", "未找到该已导入脚本包"));
        }
        fs::remove_dir_all(&target_dir)
            .map_err(|_| ScriptTaskError::new("io_error", "移除脚本包目录失败"))?;
        Ok(())
    }

    pub fn list_runs(&self, connection_id: Option<&str>) -> ScriptTaskResult<Vec<ScriptRunRecord>> {
        let state = self
            .state
            .lock()
            .map_err(|_| ScriptTaskError::new("unavailable", "脚本状态锁不可用"))?;
        let filtered = state
            .runs
            .iter()
            .filter(|record| connection_id.is_none_or(|cid| record.connection_id == cid))
            .cloned()
            .collect();
        Ok(filtered)
    }

    pub fn cancel_run(&self, run_id: &str) -> ScriptTaskResult<bool> {
        let state = self
            .state
            .lock()
            .map_err(|_| ScriptTaskError::new("unavailable", "脚本状态锁不可用"))?;
        if let Some(active) = state.active_runs.get(run_id) {
            let _ = active.cancel_tx.send(true);
            Ok(true)
        } else {
            Ok(false)
        }
    }

    fn record_run(&self, record: ScriptRunRecord) {
        let snapshot = if let Ok(mut state) = self.state.lock() {
            if let Some(existing) = state.runs.iter_mut().find(|r| r.run_id == record.run_id) {
                *existing = record;
            } else {
                state.runs.push_front(record);
                while state.runs.len() > MAX_RUN_HISTORY {
                    state.runs.pop_back();
                }
            }
            Some(state.runs.iter().cloned().collect::<Vec<_>>())
        } else {
            None
        };

        if let Some(items) = snapshot {
            let tmp = self.runs_file.with_extension("json.tmp");
            if let Ok(bytes) = serde_json::to_vec_pretty(&items)
                && let Ok(mut file) = fs::File::create(&tmp)
                && file.write_all(&bytes).is_ok()
                && file.sync_all().is_ok()
            {
                let _ = fs::rename(&tmp, &self.runs_file);
            }
        }
        let _ = self.app_handle.emit(SCRIPT_RUNS_CHANGED_EVENT, ());
    }

    fn ensure_worker_script(&self) -> ScriptTaskResult<PathBuf> {
        let worker_dir = self.packs_root.join(".worker");
        fs::create_dir_all(&worker_dir)
            .map_err(|_| ScriptTaskError::new("io_error", "无法初始化脚本 Worker 目录"))?;
        for (filename, source) in [
            ("shard-motion.mjs", SHARD_MOTION_SOURCE),
            ("stdio-worker-v1.mjs", WORKER_SCRIPT_SOURCE),
        ] {
            let target_path = worker_dir.join(filename);
            let needs_write = fs::read_to_string(&target_path)
                .map(|existing| existing != source)
                .unwrap_or(true);
            if needs_write {
                let tmp = worker_dir.join(format!("{filename}-{}.tmp", uuid::Uuid::new_v4()));
                fs::write(&tmp, source.as_bytes())
                    .map_err(|_| ScriptTaskError::new("io_error", "无法写入脚本 Worker 文件"))?;
                fs::rename(&tmp, &target_path)
                    .map_err(|_| ScriptTaskError::new("io_error", "无法更新脚本 Worker 文件"))?;
            }
        }
        Ok(worker_dir.join("stdio-worker-v1.mjs"))
    }

    fn runtime_package_json(&self) -> Option<PathBuf> {
        self.runtime
            .network_preload
            .parent()
            .and_then(Path::parent)
            .map(|dir| dir.join("package.json"))
            .filter(|pkg| pkg.is_file())
    }

    pub async fn run_task(
        self: &Arc<Self>,
        req: ScriptRunRequest,
    ) -> ScriptTaskResult<ScriptRunRecord> {
        if uuid::Uuid::parse_str(req.operation_id.trim()).is_err() {
            return Err(ScriptTaskError::new(
                "invalid_operation_id",
                "operationId 必须是有效的 UUID",
            ));
        }
        if req.connection_id.trim().is_empty() || req.profile_id.trim().is_empty() {
            return Err(ScriptTaskError::new(
                "invalid_scope",
                "connectionId 与 profileId 不能为空",
            ));
        }

        // Reconcile duplicate operationId instead of re-executing side effects.
        {
            let state = self
                .state
                .lock()
                .map_err(|_| ScriptTaskError::new("unavailable", "脚本状态锁不可用"))?;
            if let Some(existing) = state
                .runs
                .iter()
                .find(|r| r.operation_id == req.operation_id)
            {
                return Ok(existing.clone());
            }
        }

        let packs = self.catalog()?;
        let pack = packs
            .into_iter()
            .find(|p| p.id == req.pack_id)
            .ok_or_else(|| ScriptTaskError::new("pack_missing", "未找到指定的脚本包"))?;
        let task = pack
            .tasks
            .iter()
            .find(|t| t.id == req.task_id)
            .cloned()
            .ok_or_else(|| ScriptTaskError::new("task_missing", "脚本包中不存在该任务"))?;

        let windows = Arc::clone(&self.windows);
        let cid_check = req.connection_id.clone();
        let pid_check = req.profile_id.clone();
        let profile = tauri::async_runtime::spawn_blocking(move || {
            windows.get_summary(&cid_check, &pid_check)
        })
        .await
        .map_err(|_| ScriptTaskError::new("unavailable", "读取 Profile 信息任务中断"))?
        .map_err(|err| ScriptTaskError::new(err.code, err.message))?;

        let started_instant = Instant::now();
        let started_at = now_iso_utc();
        let run_id = uuid::Uuid::new_v4().to_string();

        if task.driver == ScriptDriver::Webdriver {
            let record = ScriptRunRecord {
                run_id,
                operation_id: req.operation_id,
                pack_id: pack.id,
                pack_name: pack.name,
                task_id: task.id,
                task_name: task.name,
                driver: task.driver,
                connection_id: req.connection_id,
                profile_id: req.profile_id,
                profile_name: profile.name,
                dry_run: req.dry_run,
                status: "unsupported_driver".into(),
                started_at: started_at.clone(),
                finished_at: Some(started_at),
                duration_ms: 0,
                reused_cdp: false,
                profile_stopped: false,
                current_url: None,
                logs: Vec::new(),
                output: None,
                error: Some(ScriptTaskError::new(
                    "unsupported_driver",
                    "当前宿主仅已接入 Chromium CDP 脚本驱动；WebDriver/Selenium 驱动尚未启用",
                )),
            };
            self.record_run(record.clone());
            return Ok(record);
        }

        // Acquire cross-module exclusive per-Profile automation lease.
        let profile_lease = self
            .leases
            .acquire_guard(
                &req.profile_id,
                &req.connection_id,
                LeaseOwnerKind::ScriptTask,
                &run_id,
                format!("{}/{}", pack.name, task.name),
                None,
            )
            .map_err(|conflict| ScriptTaskError::new(conflict.code, conflict.message))?;
        let (cancel_tx, mut cancel_rx) = watch::channel(false);
        {
            let mut state = self
                .state
                .lock()
                .map_err(|_| ScriptTaskError::new("unavailable", "脚本状态锁不可用"))?;
            state.active_runs.insert(
                run_id.clone(),
                ActiveRunState {
                    pack_id: pack.id.clone(),
                    cancel_tx,
                },
            );
        }
        let _lease = ActiveRunGuard {
            state: Arc::clone(&self.state),
            run_id: run_id.clone(),
            _profile_lease: profile_lease,
        };

        let mut record = ScriptRunRecord {
            run_id: run_id.clone(),
            operation_id: req.operation_id.clone(),
            pack_id: pack.id.clone(),
            pack_name: pack.name.clone(),
            task_id: task.id.clone(),
            task_name: task.name.clone(),
            driver: task.driver.clone(),
            connection_id: req.connection_id.clone(),
            profile_id: req.profile_id.clone(),
            profile_name: profile.name.clone(),
            dry_run: req.dry_run,
            status: "running".into(),
            started_at,
            finished_at: None,
            duration_ms: 0,
            reused_cdp: false,
            profile_stopped: false,
            current_url: None,
            logs: Vec::new(),
            output: None,
            error: None,
        };
        self.record_run(record.clone());

        // Step 1: Resolve defaults + plugin bindings + explicit input fields, and collect secrets.
        let mut resolved_fields = Map::new();
        for field in &task.fields {
            if let Some(default_val) = &field.default_value {
                resolved_fields.insert(field.name.clone(), default_val.clone());
            }
        }

        if !req.bindings.is_empty() {
            let plugins = Arc::clone(&self.plugins);
            let windows = Arc::clone(&self.windows);
            let bindings = req.bindings.clone();
            let explicit_fields = req.fields.clone();
            let bound_values = tauri::async_runtime::spawn_blocking(
                move || -> ScriptTaskResult<Map<String, Value>> {
                    let mut out = Map::new();
                    for (field_name, binding) in bindings {
                        if explicit_fields
                            .get(&field_name)
                            .is_some_and(|v| !v.is_null())
                        {
                            continue;
                        }
                        let response = call_plugin_guarded(
                            &plugins,
                            &windows,
                            &binding.plugin_id,
                            binding.capability.as_deref(),
                            &binding.method,
                            binding.payload,
                        )?;
                        match extract_dotted_path(&response, &binding.path)? {
                            Some(val) if !val.is_null() => {
                                out.insert(field_name, val);
                            }
                            _ if binding.optional => {}
                            _ => {
                                return Err(ScriptTaskError::new(
                                    "binding_empty",
                                    format!(
                                        "插件 {} 的 {} 未在路径 {} 返回有效值",
                                        binding.plugin_id, binding.method, binding.path
                                    ),
                                ));
                            }
                        }
                    }
                    Ok(out)
                },
            )
            .await
            .map_err(|_| ScriptTaskError::new("unavailable", "插件绑定解析任务中断"))?;

            match bound_values {
                Ok(map) => {
                    for (k, v) in map {
                        resolved_fields.insert(k, v);
                    }
                }
                Err(err) => {
                    record.status = "failed".into();
                    record.error = Some(err);
                    record.finished_at = Some(now_iso_utc());
                    record.duration_ms = started_instant.elapsed().as_millis() as u64;
                    self.record_run(record.clone());
                    return Ok(record);
                }
            }
        }

        for (k, v) in &req.fields {
            if !v.is_null() {
                resolved_fields.insert(k.clone(), v.clone());
            }
        }

        let mut secrets = Vec::new();
        if let Some(pw) = &req.password
            && !pw.is_empty()
        {
            secrets.push(pw.clone());
        }
        for field in &task.fields {
            if (field.secret || field.r#type == ScriptFieldType::Password)
                && let Some(Value::String(s)) = resolved_fields.get(&field.name)
                && !s.is_empty()
            {
                secrets.push(s.clone());
            }
        }

        if let Err(validation_err) = validate_field_values(&task, &resolved_fields) {
            record.status = "validation_error".into();
            record.error = Some(validation_err);
            record.finished_at = Some(now_iso_utc());
            record.duration_ms = started_instant.elapsed().as_millis() as u64;
            self.record_run(record.clone());
            return Ok(record);
        }

        // Step 2: Acquire or launch CDP endpoint for the scoped Profile.
        if !matches!(
            profile.provider_id,
            BrowserProviderId::ShardBrowser
                | BrowserProviderId::CloakBrowser
                | BrowserProviderId::BitBrowser
                | BrowserProviderId::AliasMode
                | BrowserProviderId::AdsPower
        ) {
            record.status = "profile_error".into();
            record.error = Some(ScriptTaskError::new(
                "cdp_unsupported",
                "该 Profile 所属内核不支持 Chromium CDP 脚本控制",
            ));
            record.finished_at = Some(now_iso_utc());
            record.duration_ms = started_instant.elapsed().as_millis() as u64;
            self.record_run(record.clone());
            return Ok(record);
        }

        let existing_cdp = {
            let windows = Arc::clone(&self.windows);
            let cid = req.connection_id.clone();
            let pid = req.profile_id.clone();
            tauri::async_runtime::spawn_blocking(move || {
                windows
                    .cdp_info(&cid, &pid)
                    .ok()
                    .map(|info| info.web_socket_debugger_url)
                    .filter(|url| !url.is_empty())
            })
            .await
            .map_err(|_| ScriptTaskError::new("unavailable", "获取 Profile CDP 地址任务中断"))?
        };

        let cdp_acquire: ScriptTaskResult<(String, bool)> = if let Some(ws_url) = existing_cdp {
            Ok((ws_url, true))
        } else {
            let mut acquired_lease = false;
            if let Some(sync) = self
                .app_handle
                .try_state::<Arc<crate::core::team_sync::TeamSyncService>>()
            {
                match sync.acquire_profile_lease(&req.profile_id).await {
                    Ok(()) => acquired_lease = true,
                    Err(msg) => {
                        record.status = "profile_error".into();
                        record.error = Some(ScriptTaskError::new("profile_busy", msg));
                        record.finished_at = Some(now_iso_utc());
                        record.duration_ms = started_instant.elapsed().as_millis() as u64;
                        self.record_run(record.clone());
                        return Ok(record);
                    }
                }
            }
            let windows = Arc::clone(&self.windows);
            let cid = req.connection_id.clone();
            let pid = req.profile_id.clone();
            let password = req.password.clone();
            let headless = req.headless.unwrap_or(false);
            let confirm_direct = req.confirm_direct.unwrap_or(false);
            let start_result = tauri::async_runtime::spawn_blocking(
                move || -> ScriptTaskResult<(String, bool)> {
                    windows
                        .start_window_with_automation_options(
                            &pid,
                            password.as_deref(),
                            headless,
                            true,
                            confirm_direct,
                        )
                        .map_err(|err| ScriptTaskError::new(err.code, err.message))?;
                    let started = windows
                        .cdp_info(&cid, &pid)
                        .map_err(|err| ScriptTaskError::new(err.code, err.message))?;
                    Ok((started.web_socket_debugger_url, false))
                },
            )
            .await
            .map_err(|_| ScriptTaskError::new("unavailable", "获取 Profile CDP 地址任务中断"))?;

            if start_result.is_err()
                && acquired_lease
                && let Some(sync) = self
                    .app_handle
                    .try_state::<Arc<crate::core::team_sync::TeamSyncService>>()
            {
                sync.release_profile_lease(&req.profile_id).await;
            }
            start_result
        };

        let (cdp_ws_url, reused_cdp) = match cdp_acquire {
            Ok(pair) => pair,
            Err(err) => {
                record.status = "profile_error".into();
                record.error = Some(err);
                record.finished_at = Some(now_iso_utc());
                record.duration_ms = started_instant.elapsed().as_millis() as u64;
                self.record_run(record.clone());
                return Ok(record);
            }
        };
        record.reused_cdp = reused_cdp;

        // Step 3: Spawn embedded stdio Node worker and bridge logs + plugin calls.
        let worker_path = match self.ensure_worker_script() {
            Ok(p) => p,
            Err(err) => {
                record.status = "failed".into();
                record.error = Some(err);
                record.finished_at = Some(now_iso_utc());
                record.duration_ms = started_instant.elapsed().as_millis() as u64;
                self.record_run(record.clone());
                return Ok(record);
            }
        };

        let entry_path = PathBuf::from(&pack.root_dir).join(&task.entry);
        let mut std_cmd = std::process::Command::new(&self.runtime.node);
        if let Some(network) = &self.network
            && let Err(msg) = network
                .get()
                .and_then(|cfg| cfg.apply_to_node(&mut std_cmd, &self.runtime.network_preload))
        {
            record.status = "failed".into();
            record.error = Some(ScriptTaskError::new("network_error", msg));
            record.finished_at = Some(now_iso_utc());
            record.duration_ms = started_instant.elapsed().as_millis() as u64;
            self.record_run(record.clone());
            return Ok(record);
        }
        if let Some(pkg) = self.runtime_package_json() {
            std_cmd.env("RACCOON_RUNTIME_PACKAGE_JSON", pkg);
        }
        std_cmd
            .arg(&worker_path)
            .current_dir(&pack.root_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            std_cmd.creation_flags(0x0800_0000);
        }

        let mut cmd = tokio::process::Command::from(std_cmd);
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(err) => {
                record.status = "failed".into();
                record.error = Some(ScriptTaskError::new(
                    "spawn_failed",
                    format!("无法启动脚本运行时进程：{err}"),
                ));
                record.finished_at = Some(now_iso_utc());
                record.duration_ms = started_instant.elapsed().as_millis() as u64;
                self.record_run(record.clone());
                return Ok(record);
            }
        };

        let mut child_stdin = child.stdin.take();
        let child_stdout = child.stdout.take();
        let child_stderr = child.stderr.take();

        let timeout_ms = req.timeout_ms.clamp(1_000, 300_000);
        let init_frame = json!({
            "type": "init",
            "entryPath": entry_path.to_string_lossy(),
            "taskId": task.id,
            "connectionId": req.connection_id,
            "profileId": req.profile_id,
            "cdpWsUrl": cdp_ws_url,
            "dryRun": req.dry_run,
            "timeoutMs": timeout_ms,
            "fields": resolved_fields,
        });
        if let Some(stdin) = child_stdin.as_mut() {
            let line = format!("{init_frame}\n");
            let _ = stdin.write_all(line.as_bytes()).await;
            let _ = stdin.flush().await;
        }

        let stderr_task = tokio::spawn(async move {
            let Some(stderr) = child_stderr else {
                return String::new();
            };
            let mut reader = BufReader::new(stderr).lines();
            let mut lines = Vec::new();
            while let Ok(Some(line)) = reader.next_line().await {
                if lines.len() < 40 && !line.trim().is_empty() {
                    lines.push(line);
                }
            }
            lines.join("\n")
        });

        let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
        let mut got_result = false;

        if let Some(stdout) = child_stdout {
            let mut lines = BufReader::new(stdout).lines();
            loop {
                tokio::select! {
                    _ = tokio::time::sleep_until(deadline) => {
                        let _ = child.kill().await;
                        record.status = "timeout".into();
                        record.error = Some(ScriptTaskError::new(
                            "timeout",
                            format!("脚本任务执行超过上限 {timeout_ms} ms，已终止"),
                        ));
                        got_result = true;
                        break;
                    }
                    changed = cancel_rx.changed() => {
                        if changed.is_ok() && *cancel_rx.borrow() {
                            if let Some(stdin) = child_stdin.as_mut() {
                                let _ = stdin.write_all(b"{\"type\":\"cancel\"}\n").await;
                            }
                            let _ = child.kill().await;
                            record.status = "cancelled".into();
                            record.error = Some(ScriptTaskError::new(
                                "cancelled",
                                "脚本任务已被用户取消",
                            ));
                            got_result = true;
                            break;
                        }
                    }
                    next_line = lines.next_line() => {
                        let Ok(Some(raw_line)) = next_line else {
                            break;
                        };
                        let Ok(frame) = serde_json::from_str::<Value>(&raw_line) else {
                            continue;
                        };
                        match frame.get("type").and_then(Value::as_str) {
                            Some("log") => {
                                if let Some(msg) = frame.get("message").and_then(Value::as_str)
                                    && record.logs.len() < MAX_RUN_LOGS
                                {
                                    record.logs.push(scrub_string(msg, &secrets));
                                }
                            }
                            Some("plugin.call") => {
                                let request_id = frame
                                    .get("requestId")
                                    .and_then(Value::as_str)
                                    .unwrap_or_default()
                                    .to_owned();
                                let plugin_id = frame
                                    .get("pluginId")
                                    .and_then(Value::as_str)
                                    .unwrap_or_default()
                                    .to_owned();
                                let method = frame
                                    .get("method")
                                    .and_then(Value::as_str)
                                    .unwrap_or_default()
                                    .to_owned();
                                let capability = frame
                                    .get("capability")
                                    .and_then(Value::as_str)
                                    .map(str::to_owned);
                                let payload = frame
                                    .get("payload")
                                    .cloned()
                                    .unwrap_or_else(empty_object);
                                let plugins = Arc::clone(&self.plugins);
                                let windows = Arc::clone(&self.windows);
                                let call_res = tauri::async_runtime::spawn_blocking(move || {
                                    call_plugin_guarded(
                                        &plugins,
                                        &windows,
                                        &plugin_id,
                                        capability.as_deref(),
                                        &method,
                                        payload,
                                    )
                                })
                                .await;
                                let reply = match call_res {
                                    Ok(Ok(val)) => json!({
                                        "type": "plugin.response",
                                        "requestId": request_id,
                                        "ok": true,
                                        "result": val,
                                    }),
                                    Ok(Err(err)) => json!({
                                        "type": "plugin.response",
                                        "requestId": request_id,
                                        "ok": false,
                                        "error": { "code": err.code, "message": err.message },
                                    }),
                                    Err(_) => json!({
                                        "type": "plugin.response",
                                        "requestId": request_id,
                                        "ok": false,
                                        "error": { "code": "unavailable", "message": "插件调用中断" },
                                    }),
                                };
                                if let Some(stdin) = child_stdin.as_mut() {
                                    let encoded = format!("{reply}\n");
                                    let _ = stdin.write_all(encoded.as_bytes()).await;
                                    let _ = stdin.flush().await;
                                }
                            }
                            Some("result") => {
                                record.status = frame
                                    .get("status")
                                    .and_then(Value::as_str)
                                    .unwrap_or("failed")
                                    .to_owned();
                                record.current_url = frame
                                    .get("currentUrl")
                                    .and_then(Value::as_str)
                                    .map(|u| scrub_string(u, &secrets));
                                record.output = frame
                                    .get("output")
                                    .filter(|v| !v.is_null())
                                    .map(|v| scrub_value(v, &secrets));
                                record.error = frame
                                    .get("error")
                                    .filter(|v| !v.is_null())
                                    .map(|err_val| {
                                        let code = err_val
                                            .get("code")
                                            .and_then(Value::as_str)
                                            .unwrap_or("script_error");
                                        let message = err_val
                                            .get("message")
                                            .and_then(Value::as_str)
                                            .unwrap_or("脚本返回错误");
                                        ScriptTaskError::new(code, scrub_string(message, &secrets))
                                    });
                                got_result = true;
                                break;
                            }
                            _ => {}
                        }
                    }
                }
            }
        }

        drop(child_stdin);
        let exit_status = child.wait().await.ok();
        let stderr_output = stderr_task.await.unwrap_or_default();

        if !got_result {
            if *cancel_rx.borrow() {
                record.status = "cancelled".into();
                record.error = Some(ScriptTaskError::new("cancelled", "脚本任务已被用户取消"));
            } else {
                record.status = "failed".into();
                let detail = if !stderr_output.trim().is_empty() {
                    scrub_string(stderr_output.trim(), &secrets)
                } else {
                    format!(
                        "脚本进程未返回结构化结果即退出（status={:?}）",
                        exit_status.and_then(|s| s.code())
                    )
                };
                record.error = Some(ScriptTaskError::new("worker_exited", detail));
            }
        }

        // Step 4: Apply optional post-run Profile stop policy.
        let should_stop = (record.status == "blocked" && req.stop_profile_on_blocked)
            || ((record.status == "dry_run_ok" || record.status == "completed")
                && req.stop_profile_on_complete)
            || (matches!(
                record.status.as_str(),
                "failed" | "timeout" | "validation_error"
            ) && req.stop_profile_on_failure);

        if should_stop {
            let windows = Arc::clone(&self.windows);
            let pid = req.profile_id.clone();
            let pw = req.password.clone();
            let stopped = tauri::async_runtime::spawn_blocking(move || {
                windows.stop_with_password(&pid, pw.as_deref())
            })
            .await
            .ok()
            .and_then(Result::ok)
            .is_some();
            record.profile_stopped = stopped;
        }

        record.finished_at = Some(now_iso_utc());
        record.duration_ms = started_instant.elapsed().as_millis() as u64;
        self.record_run(record.clone());
        Ok(record)
    }
}

fn validate_field_values(
    task: &ScriptTaskDescriptor,
    values: &Map<String, Value>,
) -> ScriptTaskResult<()> {
    for field in &task.fields {
        let val = values.get(&field.name);
        let missing = match val {
            None | Some(Value::Null) => true,
            Some(Value::String(s)) if field.r#type != ScriptFieldType::Boolean => {
                s.trim().is_empty()
            }
            _ => false,
        };
        if field.required {
            if field.r#type == ScriptFieldType::Boolean {
                if val.and_then(Value::as_bool) != Some(true) {
                    return Err(ScriptTaskError::new(
                        "field_required",
                        format!("请勾选「{}」", field.label),
                    ));
                }
            } else if missing {
                return Err(ScriptTaskError::new(
                    "field_required",
                    format!("请填写「{}」", field.label),
                ));
            }
        }
        if missing {
            continue;
        }
        match field.r#type {
            ScriptFieldType::Boolean => {
                if val.and_then(Value::as_bool).is_none() {
                    return Err(ScriptTaskError::new(
                        "invalid_field",
                        format!("字段「{}」必须是布尔值", field.label),
                    ));
                }
            }
            ScriptFieldType::Number => {
                let ok = val.is_some_and(|v| {
                    v.as_f64().is_some()
                        || v.as_str().is_some_and(|s| s.trim().parse::<f64>().is_ok())
                });
                if !ok {
                    return Err(ScriptTaskError::new(
                        "invalid_field",
                        format!("字段「{}」必须是有效数字", field.label),
                    ));
                }
            }
            ScriptFieldType::Text | ScriptFieldType::Password | ScriptFieldType::Select => {
                let text = match val {
                    Some(Value::String(s)) => s.clone(),
                    Some(other) => other.to_string(),
                    None => String::new(),
                };
                let char_len = text.chars().count();
                if let Some(min_len) = field.min_length
                    && char_len < min_len
                {
                    return Err(ScriptTaskError::new(
                        "min_length",
                        format!("字段「{}」至少需要 {min_len} 个字符", field.label),
                    ));
                }
                if let Some(max_len) = field.max_length
                    && char_len > max_len
                {
                    return Err(ScriptTaskError::new(
                        "max_length",
                        format!("字段「{}」不能超过 {max_len} 个字符", field.label),
                    ));
                }
                if let Some(pat) = &field.pattern {
                    let re = Regex::new(pat).map_err(|_| {
                        ScriptTaskError::new(
                            "invalid_pattern",
                            format!("字段「{}」的校验正则无效", field.label),
                        )
                    })?;
                    if !re.is_match(&text) {
                        return Err(ScriptTaskError::new(
                            "pattern_mismatch",
                            format!("字段「{}」格式不符合要求", field.label),
                        ));
                    }
                }
                if field.r#type == ScriptFieldType::Select
                    && let Some(options) = &field.options
                    && !options.iter().any(|opt| opt.value == text)
                {
                    return Err(ScriptTaskError::new(
                        "invalid_option",
                        format!("字段「{}」不在可选范围内", field.label),
                    ));
                }
            }
        }
    }
    Ok(())
}

pub fn initialize(app: &mut tauri::App) -> Result<(), String> {
    let base_dir = app
        .path()
        .app_data_dir()
        .map_err(|_| "无法定位应用配置目录".to_string())?;
    let space_root = super::workspace_paths::active_space_root(&base_dir)?;
    let runtime = RuntimePaths::for_app(app)?;
    let network = app.try_state::<NetworkProxyStore>().map(|s| (*s).clone());
    let windows = app
        .try_state::<Arc<WindowService>>()
        .map(|s| Arc::clone(&s))
        .ok_or_else(|| "窗口服务尚未初始化".to_string())?;
    let plugins = app
        .try_state::<Arc<PluginHost>>()
        .map(|s| Arc::clone(&s))
        .ok_or_else(|| "插件宿主尚未初始化".to_string())?;
    let leases = app
        .try_state::<Arc<ProfileAutomationLeaseRegistry>>()
        .map(|s| Arc::clone(&s))
        .unwrap_or_else(|| Arc::new(ProfileAutomationLeaseRegistry::new()));

    let service = Arc::new(ScriptTaskService::open(
        space_root,
        runtime,
        network,
        windows,
        plugins,
        leases,
        app.handle().clone(),
    )?);
    app.manage(service);
    Ok(())
}

#[tauri::command]
pub async fn script_task_catalog(
    service: State<'_, Arc<ScriptTaskService>>,
) -> Result<Vec<ScriptPackView>, ScriptTaskError> {
    let service = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || service.catalog())
        .await
        .map_err(|_| ScriptTaskError::new("unavailable", "读取脚本任务目录中断"))?
}

#[tauri::command]
pub async fn script_task_import_dir(
    service: State<'_, Arc<ScriptTaskService>>,
    dir: String,
) -> Result<ScriptPackView, ScriptTaskError> {
    let service = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || service.import_dir(Path::new(&dir)))
        .await
        .map_err(|_| ScriptTaskError::new("unavailable", "导入脚本包任务中断"))?
}

#[tauri::command]
pub async fn script_task_remove(
    service: State<'_, Arc<ScriptTaskService>>,
    pack_id: String,
) -> Result<(), ScriptTaskError> {
    let service = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || service.remove_pack(&pack_id))
        .await
        .map_err(|_| ScriptTaskError::new("unavailable", "移除脚本包任务中断"))?
}

#[tauri::command]
pub async fn script_task_runs(
    service: State<'_, Arc<ScriptTaskService>>,
    connection_id: Option<String>,
) -> Result<Vec<ScriptRunRecord>, ScriptTaskError> {
    service.list_runs(connection_id.as_deref())
}

#[tauri::command]
pub async fn script_task_run(
    service: State<'_, Arc<ScriptTaskService>>,
    request: ScriptRunRequest,
) -> Result<ScriptRunRecord, ScriptTaskError> {
    let service = Arc::clone(&service);
    service.run_task(request).await
}

#[tauri::command]
pub async fn script_task_cancel(
    service: State<'_, Arc<ScriptTaskService>>,
    run_id: String,
) -> Result<bool, ScriptTaskError> {
    service.cancel_run(&run_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_iso_utc_timestamps_accurately() {
        assert_eq!(format_iso_utc(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(
            format_iso_utc(1_733_356_800_123),
            "2024-12-05T00:00:00.123Z"
        );
    }

    #[test]
    fn rejects_unsafe_relative_entry_paths() {
        assert!(validate_relative_entry("tasks/check.mjs").is_ok());
        assert!(validate_relative_entry("../escape.mjs").is_err());
        assert!(validate_relative_entry("/abs/path.mjs").is_err());
        assert!(validate_relative_entry("tasks/not-js.txt").is_err());
    }

    #[test]
    fn scrubs_secrets_recursively_and_safely_extracts_paths() {
        let secrets = vec!["SuperSecret123".to_string()];
        let raw = json!({
            "msg": "password was SuperSecret123!",
            "nested": ["SuperSecret123", "public"]
        });
        let scrubbed = scrub_value(&raw, &secrets);
        assert_eq!(scrubbed["msg"], "password was [REDACTED]!");
        assert_eq!(scrubbed["nested"][0], "[REDACTED]");
        assert_eq!(scrubbed["nested"][1], "public");

        let plugin_resp = json!({ "items": [{ "email": "user@example.test" }] });
        assert_eq!(
            extract_dotted_path(&plugin_resp, "items.0.email").unwrap(),
            Some(json!("user@example.test"))
        );
        assert!(extract_dotted_path(&plugin_resp, "__proto__.polluted").is_err());
    }
}
