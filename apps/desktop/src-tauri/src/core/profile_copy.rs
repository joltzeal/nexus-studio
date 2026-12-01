//! Cross-workspace Profile copy.
//!
//! Supports CloakBrowser -> ShardBrowser and unprotected ShardBrowser -> ShardBrowser,
//! including optional offline Cookie migration. The source workspace is read through
//! Raccoon's own record; the target is created through the normal `WindowService::create`
//! path so operation journaling, kernel binding and provider reconciliation are not bypassed.

use super::{
    browser::{
        provider::{BrowserError, BrowserProviderId, BrowserResult, ProxyMode, WindowState},
        providers::cloakbrowser::encode_runtime_window,
        proxy_library::ProxyLibrary,
    },
    group_store::{FolderAppearance, Group, GroupStore},
    shardbrowser_fingerprints::{self, FingerprintEntry},
    shardbrowser_profiles::{self, Cookie},
    window_service::{CreateWindowInput, WindowService},
    window_store::{
        CloakFingerprintConfig, WindowRecord, WindowSettings, now_seconds, validate_draft,
    },
    workbench_tags::{Tag, TagLibrary},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::{Read, Write},
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::State;

const PLAN_TTL_SECONDS: i64 = 10 * 60;
const MAX_COOKIE_SNAPSHOT_BYTES: u64 = 64 * 1024 * 1024;
const MAX_COOKIE_EXPIRES_SECS: f64 = 253_402_300_799.0;
const NOISE_VECTORS: [&str; 6] = [
    "canvas",
    "webgl",
    "audio",
    "client_rects",
    "sensors",
    "fonts",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PrepareCopyInput {
    pub source_id: String,
    pub target_connection_id: String,
    #[serde(default)]
    pub options: CopyProfileOptions,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CopyProfileOptions {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default)]
    pub recreate_folder: bool,
    #[serde(default)]
    pub include_cookies: bool,
    #[serde(default)]
    pub kernel_version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExecuteCopyInput {
    pub plan_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CopyDisposition {
    Direct,
    Transformed,
    Regenerated,
    Deferred,
    Unsupported,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyFieldReport {
    pub key: String,
    pub label: String,
    pub disposition: CopyDisposition,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyDeferred {
    pub key: String,
    pub label: String,
    pub reason: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CopyFolderMode {
    Root,
    Existing,
    Recreate,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyFolderPlan {
    pub mode: CopyFolderMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyTag {
    pub id: String,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyProxy {
    pub mode: ProxyMode,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopySource {
    pub id: String,
    pub name: String,
    pub provider_id: BrowserProviderId,
    pub connection_id: String,
    pub connection_name: String,
    pub state: WindowState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kernel_version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyTarget {
    pub connection_id: String,
    pub provider_id: BrowserProviderId,
    pub connection_name: String,
    pub kernel_version: String,
    pub fingerprint_id: String,
    pub fingerprint_label: String,
    pub fingerprint_platform: String,
    pub fingerprint_gpu: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyPlan {
    pub plan_id: String,
    pub expires_at: i64,
    pub source: CopySource,
    pub target: CopyTarget,
    pub name: String,
    pub notes: String,
    pub folder: CopyFolderPlan,
    pub tags: Vec<CopyTag>,
    pub proxy: CopyProxy,
    pub include_cookies: bool,
    pub fields: Vec<CopyFieldReport>,
    pub deferred: Vec<CopyDeferred>,
    pub warnings: Vec<String>,
}

#[derive(Clone)]
enum PreparedFolder {
    Root,
    Existing(String),
    Recreate {
        name: String,
        note: String,
        color: Option<String>,
        icon: String,
    },
}

#[derive(Clone)]
struct PreparedCopy {
    plan: CopyPlan,
    input: CreateWindowInput,
    source_digest: String,
    target_revision: u64,
    folder: PreparedFolder,
    tags: Vec<Tag>,
    execution: Arc<Mutex<()>>,
}

#[derive(Default)]
pub(crate) struct CopyPlanStore {
    plans: Mutex<HashMap<String, PreparedCopy>>,
}

impl CopyPlanStore {
    fn insert(&self, prepared: PreparedCopy) -> BrowserResult<()> {
        let mut plans = self.plans.lock().map_err(storage)?;
        let now = now_seconds();
        plans.retain(|_, item| item.plan.expires_at > now);
        plans.insert(prepared.plan.plan_id.clone(), prepared);
        Ok(())
    }

    fn get(&self, plan_id: &str) -> BrowserResult<PreparedCopy> {
        let now = now_seconds();
        let mut plans = self.plans.lock().map_err(storage)?;
        if plans
            .get(plan_id)
            .is_some_and(|prepared| prepared.plan.expires_at <= now)
        {
            plans.remove(plan_id);
        }
        plans.get(plan_id).cloned().ok_or_else(|| {
            BrowserError::new(
                "copy_plan_missing",
                "复制方案不存在或已过期，请重新生成预览",
            )
        })
    }
}

enum PortableSourceFlavor {
    Cloak(CloakFingerprintConfig),
    Shard {
        config: Value,
        cookie_count: Option<usize>,
    },
}

/// Migration object read by the target adapter.
///
/// Raw provider fingerprint JSON from non-ShardBrowser providers is never forwarded
/// unchanged; ShardBrowser sources clone their validated `shardx` config while
/// resetting identity metadata and noise seeds.
struct PortableProfileV1 {
    source: WindowRecord,
    source_connection_name: String,
    source_state: WindowState,
    flavor: PortableSourceFlavor,
    os: String,
    tags: Vec<Tag>,
    folder: Option<Group>,
    proxy: PortableProxy,
}

struct PortableProxy {
    mode: ProxyMode,
    proxy: Option<String>,
    proxy_id: Option<String>,
    proxy_plugin: Option<String>,
    proxy_endpoint: Option<i64>,
    label: String,
}

struct TargetShell {
    connection_name: String,
    revision: u64,
    kernel_version: String,
    fingerprint: FingerprintEntry,
}

fn storage(error: impl std::fmt::Display) -> BrowserError {
    BrowserError::new("storage_failed", error.to_string())
}

fn invalid(message: &str) -> BrowserError {
    BrowserError::new("invalid_config", message)
}

fn unsupported(message: &str) -> BrowserError {
    BrowserError::new("unsupported", message)
}

fn unavailable(message: impl Into<String>) -> BrowserError {
    BrowserError::new("unavailable", message)
}

fn host_os() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    }
}

fn source_os(record: &WindowRecord, cloak: &CloakFingerprintConfig) -> String {
    cloak
        .platform
        .clone()
        .unwrap_or_else(|| match record.settings.operating_system.as_str() {
            "windows" | "macos" | "linux" => record.settings.operating_system.clone(),
            _ => host_os().into(),
        })
}

fn shard_config_os(config: &Value) -> String {
    let platform = config
        .pointer("/navigator/platform")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    if platform.starts_with("win") {
        "windows".into()
    } else if platform.contains("mac") {
        "macos".into()
    } else if platform.starts_with("linux") && !platform.contains("android") {
        "linux".into()
    } else {
        host_os().into()
    }
}

fn source_state(service: &WindowService, source_id: &str) -> BrowserResult<WindowState> {
    let record = service
        .store
        .get(source_id)
        .map_err(|_| BrowserError::new("profile_missing", "源 Profile 不存在或已被删除"))?;
    let rows = service.list(Some(&record.binding.connection_id))?;
    rows.into_iter()
        .find(|row| row.id == source_id)
        .map(|row| row.state)
        .ok_or_else(|| BrowserError::new("profile_missing", "源 Profile 当前不可见"))
}

fn read_tags(service: &WindowService, record: &WindowRecord) -> BrowserResult<Vec<Tag>> {
    let library = TagLibrary::new(service.store.database_path());
    let state = library.list(&record.binding.connection_id)?;
    let ids = state
        .by_profile
        .get(&record.id)
        .cloned()
        .unwrap_or_default();
    let mut tags = Vec::with_capacity(ids.len());
    for id in ids {
        if let Some(tag) = state.tags.iter().find(|tag| tag.id == id) {
            tags.push(Tag {
                id: tag.id.clone(),
                name: tag.name.clone(),
                color: tag.color.clone(),
            });
        }
    }
    Ok(tags)
}

fn read_folder(service: &WindowService, record: &WindowRecord) -> BrowserResult<Option<Group>> {
    let Some(group_id) = service.store.group_id(&record.id).map_err(storage)? else {
        return Ok(None);
    };
    let groups = GroupStore::new(service.store.database_path())
        .map_err(storage)?
        .list_for_connection(&record.binding.connection_id)
        .map_err(|error| BrowserError::new("folder_failed", error))?;
    Ok(groups.into_iter().find(|group| group.id == group_id))
}

fn portable_proxy(service: &WindowService, record: &WindowRecord) -> BrowserResult<PortableProxy> {
    let label = match record.proxy_mode {
        ProxyMode::Direct => "直连".into(),
        ProxyMode::Provider => {
            return Err(unsupported(
                "源 Profile 使用 Provider 代理，ShardBrowser 无法安全复制该代理来源",
            ));
        }
        ProxyMode::Manual => {
            if let Some(id) = record.proxy_id.as_deref() {
                let entry = ProxyLibrary::new(service.store.database_path()).get(id)?;
                let name = if entry.name.trim().is_empty() {
                    format!("{}:{}", entry.host, entry.port)
                } else {
                    entry.name
                };
                format!("代理库 / {name}")
            } else if let Some(raw) = record.proxy.as_deref() {
                let parsed = url::Url::parse(raw).map_err(|_| invalid("源代理地址无效"))?;
                format!(
                    "内联代理 / {}:{}",
                    parsed.host_str().unwrap_or(""),
                    parsed.port().unwrap_or(0)
                )
            } else {
                return Err(invalid("源 Profile 缺少手动代理地址"));
            }
        }
        ProxyMode::Plugin => {
            let plugin = record
                .proxy_plugin
                .as_deref()
                .filter(|value| !value.is_empty())
                .ok_or_else(|| invalid("源 Profile 缺少代理插件"))?;
            match record.proxy_endpoint {
                Some(endpoint) => format!("代理插件 / {plugin} #{endpoint}"),
                None => format!("代理插件 / {plugin}"),
            }
        }
    };
    Ok(PortableProxy {
        mode: record.proxy_mode,
        proxy: record.proxy.clone(),
        proxy_id: record.proxy_id.clone(),
        proxy_plugin: record.proxy_plugin.clone(),
        proxy_endpoint: record.proxy_endpoint,
        label,
    })
}

fn portable_profile(
    service: &WindowService,
    source_id: &str,
    include_cookies: bool,
) -> BrowserResult<PortableProfileV1> {
    let source = service
        .store
        .get(source_id)
        .map_err(|_| BrowserError::new("profile_missing", "源 Profile 不存在或已被删除"))?;
    if source.protected {
        return Err(BrowserError::new(
            "password_required",
            "请先移除源 Profile 的密码保护",
        ));
    }
    if !matches!(
        source.binding.provider_id,
        BrowserProviderId::CloakBrowser | BrowserProviderId::ShardBrowser
    ) {
        return Err(unsupported(
            "本阶段仅支持从 CloakBrowser 或 ShardBrowser 复制到 ShardBrowser",
        ));
    }
    let source_connection = service.connections.get(&source.binding.connection_id)?;
    if !source_connection.enabled {
        return Err(unavailable("源 Workspace 未启用，请先启用对应浏览器接入"));
    }
    let state = source_state(service, source_id)?;
    if state != WindowState::Stopped {
        let message = match state {
            WindowState::Starting | WindowState::Running | WindowState::Stopping => {
                "请先停止源 Profile，再生成复制方案"
            }
            WindowState::Unknown | WindowState::Missing => {
                "无法确认源 Profile 已停止，请先检查源 Workspace 接入"
            }
            WindowState::Stopped => unreachable!(),
        };
        return Err(BrowserError::new("profile_busy", message));
    }
    let tags = read_tags(service, &source)?;
    let folder = read_folder(service, &source)?;
    let proxy = portable_proxy(service, &source)?;
    let (os, flavor) = match source.binding.provider_id {
        BrowserProviderId::CloakBrowser => {
            if include_cookies {
                let user_data = service.store.user_data_dir(&source.id).map_err(storage)?;
                if user_data.exists() {
                    service
                        .builtin
                        .license_store
                        .require_key()
                        .map_err(unavailable)?;
                }
            }
            let cloak = source.settings.cloakbrowser.clone().unwrap_or_default();
            let os = source_os(&source, &cloak);
            (os, PortableSourceFlavor::Cloak(cloak))
        }
        BrowserProviderId::ShardBrowser => {
            let editable = service
                .shard
                .editable_profile(&source_connection, &source)?;
            let cookie_count = if include_cookies {
                Some(
                    service
                        .export_profile_cookies(&source.binding.connection_id, &source.id)?
                        .len(),
                )
            } else {
                None
            };
            let os = shard_config_os(&editable.config);
            (
                os,
                PortableSourceFlavor::Shard {
                    config: editable.config,
                    cookie_count,
                },
            )
        }
        _ => unreachable!(),
    };
    Ok(PortableProfileV1 {
        os,
        source,
        source_connection_name: source_connection.name,
        source_state: state,
        flavor,
        tags,
        folder,
        proxy,
    })
}

fn target_shell(
    service: &WindowService,
    target_connection_id: &str,
    kernel: Option<&str>,
    os: &str,
    flavor: &PortableSourceFlavor,
    seed_key: &str,
) -> BrowserResult<TargetShell> {
    let connection = service.connections.get(target_connection_id)?;
    if connection.provider_id != BrowserProviderId::ShardBrowser {
        return Err(unsupported("本阶段仅支持复制到 ShardBrowser Workspace"));
    }
    if !connection.enabled {
        return Err(unavailable("目标 Workspace 未启用"));
    }
    if !connection.scope_confirmed {
        return Err(BrowserError::new(
            "scope_mismatch",
            "目标 Workspace 的作用域尚未确认",
        ));
    }
    let probe = service.probe_connection(target_connection_id)?;
    if !probe.connected {
        return Err(unavailable(probe.message));
    }
    if probe.scope_id.is_none() || probe.scope_id.as_deref() != connection.scope_id.as_deref() {
        return Err(BrowserError::new(
            "scope_mismatch",
            "目标 Workspace 的账号或作用域已变化，请先在设置中重新确认",
        ));
    }
    if !probe.capabilities.create {
        return Err(unsupported("目标 Workspace 不支持创建 Profile"));
    }
    let installed = service.shard.kernels.installed().map_err(unavailable)?;
    let selected = match kernel {
        Some(version) => installed
            .into_iter()
            .find(|item| item.version == version)
            .ok_or_else(|| invalid("目标内核版本未安装"))?,
        None => installed
            .into_iter()
            .next()
            .ok_or_else(|| unavailable("请先在实验室下载 ShardBrowser 内核"))?,
    };
    let fingerprint = match flavor {
        PortableSourceFlavor::Cloak(cloak) => {
            let entries = shardbrowser_fingerprints::list_for_kernel(
                service,
                target_connection_id,
                &selected.version,
            )?;
            select_fingerprint(entries, os, cloak.gpu_vendor.as_deref(), seed_key)?
        }
        PortableSourceFlavor::Shard { config, .. } => {
            let preset_id = config
                .pointer("/_meta/gpu_preset_id")
                .and_then(Value::as_str)
                .filter(|value| !value.trim().is_empty());
            let matched = preset_id.and_then(|expected| {
                shardbrowser_fingerprints::list_for_kernel(
                    service,
                    target_connection_id,
                    &selected.version,
                )
                .ok()?
                .into_iter()
                .find(|entry| entry.id == expected)
            });
            matched.unwrap_or_else(|| FingerprintEntry {
                id: preset_id.unwrap_or("source-shard-config").into(),
                label: "源 ShardBrowser 指纹".into(),
                platform: config
                    .pointer("/navigator/platform")
                    .and_then(Value::as_str)
                    .unwrap_or(os)
                    .into(),
                chrome: selected.version.clone(),
                gpu: config
                    .pointer("/webgl/renderer")
                    .and_then(Value::as_str)
                    .unwrap_or("沿用源 GPU")
                    .into(),
                tag_color: String::new(),
                builtin: false,
                payload: config.clone(),
            })
        }
    };
    Ok(TargetShell {
        connection_name: connection.name,
        revision: connection.revision,
        kernel_version: selected.version,
        fingerprint,
    })
}

fn platform_matches(platform: &str, os: &str) -> bool {
    let platform = platform.to_ascii_lowercase();
    match os {
        "windows" => platform.starts_with("win"),
        "macos" => platform.contains("mac"),
        "linux" => platform.starts_with("linux") && !platform.contains("android"),
        _ => false,
    }
}

fn gpu_matches(entry: &FingerprintEntry, vendor: &str) -> bool {
    let text = format!(
        "{} {} {} {}",
        entry.gpu,
        entry
            .payload
            .pointer("/webgl/vendor")
            .and_then(Value::as_str)
            .unwrap_or(""),
        entry
            .payload
            .pointer("/webgl/renderer")
            .and_then(Value::as_str)
            .unwrap_or(""),
        entry
            .payload
            .pointer("/webgpu/vendor")
            .and_then(Value::as_str)
            .unwrap_or("")
    )
    .to_ascii_lowercase();
    match vendor {
        "nvidia" => text.contains("nvidia"),
        "intel" => text.contains("intel"),
        _ => true,
    }
}

fn select_fingerprint(
    entries: Vec<FingerprintEntry>,
    os: &str,
    gpu: Option<&str>,
    seed_key: &str,
) -> BrowserResult<FingerprintEntry> {
    let mut candidates: Vec<_> = entries
        .into_iter()
        .filter(|entry| platform_matches(&entry.platform, os))
        .collect();
    if candidates.is_empty() {
        return Err(unavailable(format!("目标指纹库没有匹配 {os} 的指纹模板")));
    }
    if let Some(vendor) = gpu {
        candidates.retain(|entry| gpu_matches(entry, vendor));
        if candidates.is_empty() {
            return Err(unavailable(format!(
                "目标指纹库没有匹配 {os} + {vendor} 的指纹模板"
            )));
        }
    }
    candidates.sort_by(|left, right| {
        right
            .builtin
            .cmp(&left.builtin)
            .then_with(|| left.label.cmp(&right.label))
            .then_with(|| left.id.cmp(&right.id))
    });
    let digest = Sha256::digest(seed_key.as_bytes());
    let index = u32::from_be_bytes([digest[0], digest[1], digest[2], digest[3]]) as usize
        % candidates.len();
    Ok(candidates.swap_remove(index))
}

fn unique_copy_name(source_name: &str, target_names: &[String]) -> String {
    let base: String = source_name.chars().take(37).collect();
    let first = format!("{base} 副本");
    if !target_names.iter().any(|name| name == &first) {
        return first;
    }
    for suffix in 2..10_000 {
        let tail = format!(" 副本 {suffix}");
        let keep = 40usize.saturating_sub(tail.chars().count());
        let candidate = format!(
            "{}{tail}",
            source_name.chars().take(keep).collect::<String>()
        );
        if !target_names.iter().any(|name| name == &candidate) {
            return candidate;
        }
    }
    format!("{base} 副本")
}

fn validate_copy_name(source_name: &str, requested: Option<&str>) -> BrowserResult<String> {
    let name = requested
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(source_name)
        .to_string();
    if name.is_empty() || name.chars().count() > 40 || name.chars().any(char::is_control) {
        return Err(invalid("Profile 名称需为 1 至 40 个字符"));
    }
    Ok(name)
}

fn prepare_folder(
    service: &WindowService,
    source_folder: Option<&Group>,
    target_connection_id: &str,
    options: &CopyProfileOptions,
) -> BrowserResult<(CopyFolderPlan, PreparedFolder, Vec<String>)> {
    if options.folder_id.is_some() && options.recreate_folder {
        return Err(invalid("不能同时选择已有 Folder 和按源名称创建 Folder"));
    }
    let groups = GroupStore::new(service.store.database_path())
        .map_err(storage)?
        .list_for_connection(target_connection_id)
        .map_err(|error| BrowserError::new("folder_failed", error))?;
    if let Some(id) = options.folder_id.as_deref() {
        let group = groups
            .iter()
            .find(|group| group.id == id)
            .ok_or_else(|| invalid("所选目标 Folder 不存在"))?;
        return Ok((
            CopyFolderPlan {
                mode: CopyFolderMode::Existing,
                source_name: source_folder.map(|folder| folder.name.clone()),
                target_id: Some(group.id.clone()),
                target_name: Some(group.name.clone()),
            },
            PreparedFolder::Existing(group.id.clone()),
            Vec::new(),
        ));
    }
    if options.recreate_folder {
        let source = source_folder
            .ok_or_else(|| invalid("源 Profile 不在 Folder 中，无法按源名称创建 Folder"))?;
        if source.name.trim().is_empty() || source.name.chars().count() > 40 {
            return Err(invalid("源 Folder 名称无法在目标 Workspace 重建"));
        }
        let existing = groups.iter().find(|group| group.name == source.name);
        let mut warnings = Vec::new();
        if existing.is_some() {
            warnings.push("目标 Workspace 已有同名 Folder，将直接复用。".into());
        }
        return Ok((
            CopyFolderPlan {
                mode: CopyFolderMode::Recreate,
                source_name: Some(source.name.clone()),
                target_id: existing.map(|group| group.id.clone()),
                target_name: Some(source.name.clone()),
            },
            PreparedFolder::Recreate {
                name: source.name.clone(),
                note: source.note.clone(),
                color: source.color.clone(),
                icon: source.icon.clone(),
            },
            warnings,
        ));
    }
    Ok((
        CopyFolderPlan {
            mode: CopyFolderMode::Root,
            source_name: source_folder.map(|folder| folder.name.clone()),
            target_id: None,
            target_name: None,
        },
        PreparedFolder::Root,
        Vec::new(),
    ))
}

fn set_noise(config: &mut Value, off: bool) {
    if !config.get("noise").is_some_and(Value::is_object) {
        if !off {
            return;
        }
        config["noise"] = json!({});
    }
    let Some(noise) = config.get_mut("noise").and_then(Value::as_object_mut) else {
        return;
    };
    if off {
        for slot in NOISE_VECTORS {
            noise
                .entry(slot)
                .or_insert_with(|| json!({"enabled": false, "seed": 0}));
        }
    }
    for (slot, block) in noise.iter_mut() {
        if !block.is_object() {
            *block = json!({});
        }
        let Some(block) = block.as_object_mut() else {
            continue;
        };
        if off {
            block.insert("enabled".into(), json!(false));
            if slot == "webgl" {
                block.insert("intensity".into(), json!(0));
            }
        }
        block.insert("seed".into(), json!(0));
    }
}

fn apply_screen(config: &mut Value, cloak: &CloakFingerprintConfig) {
    if cloak.screen_width.is_none()
        && cloak.screen_height.is_none()
        && cloak.taskbar_height.is_none()
    {
        return;
    }
    let mut screen = config
        .get("screen")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let template_width = screen.get("width").and_then(Value::as_u64).unwrap_or(0);
    let template_height = screen.get("height").and_then(Value::as_u64).unwrap_or(0);
    let template_avail_width = screen
        .get("avail_width")
        .and_then(Value::as_u64)
        .unwrap_or(template_width);
    let template_avail_height = screen
        .get("avail_height")
        .and_then(Value::as_u64)
        .unwrap_or(template_height);
    let width = cloak
        .screen_width
        .map(u64::from)
        .filter(|value| *value > 0)
        .unwrap_or(template_width);
    let height = cloak
        .screen_height
        .map(u64::from)
        .filter(|value| *value > 0)
        .unwrap_or(template_height);
    if width == 0 || height == 0 {
        return;
    }
    let inset_width = template_width.saturating_sub(template_avail_width);
    let inset_height = cloak
        .taskbar_height
        .map(u64::from)
        .unwrap_or_else(|| template_height.saturating_sub(template_avail_height));
    let avail_width = width.saturating_sub(inset_width).max(1);
    let avail_height = height.saturating_sub(inset_height).max(1);
    screen.insert("width".into(), json!(width));
    screen.insert("height".into(), json!(height));
    screen.insert("avail_width".into(), json!(avail_width));
    screen.insert("avail_height".into(), json!(avail_height));
    config["screen"] = Value::Object(screen);

    let mut window = config
        .get("window")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let outer_height = avail_height.saturating_sub(1).max(1);
    window.insert("outer_width".into(), json!(avail_width));
    window.insert("outer_height".into(), json!(outer_height));
    window.insert("inner_width".into(), json!(avail_width));
    window.insert(
        "inner_height".into(),
        json!(outer_height.saturating_sub(87).max(1)),
    );
    config["window"] = Value::Object(window);
}

fn apply_locale(config: &mut Value, locale: &str) {
    if locale.is_empty() {
        return;
    }
    let base = locale.split('-').next().unwrap_or(locale);
    let languages = if base == locale {
        vec![locale]
    } else {
        vec![locale, base]
    };
    let accept_language = if base == locale {
        locale.to_string()
    } else {
        format!("{locale},{base};q=0.9")
    };
    if !config.get("navigator").is_some_and(Value::is_object) {
        config["navigator"] = json!({});
    }
    if let Some(navigator) = config.get_mut("navigator").and_then(Value::as_object_mut) {
        navigator.insert("language".into(), json!(locale));
        navigator.insert("languages".into(), json!(languages));
        navigator.insert("accept_language".into(), json!(accept_language));
    }
    config["icu_locale"] = json!(locale);
}

fn reset_meta_for_copy(config: &mut Value, preset_id: Option<&str>, color: Option<&str>) {
    if !config.get("_meta").is_some_and(Value::is_object) {
        config["_meta"] = json!({});
    }
    if let Some(meta) = config.get_mut("_meta").and_then(Value::as_object_mut) {
        meta.insert("id".into(), json!(""));
        meta.insert("pinned".into(), json!(false));
        meta.insert("rev".into(), json!(0));
        if let Some(id) = preset_id.filter(|value| !value.trim().is_empty()) {
            meta.insert("gpu_preset_id".into(), json!(id));
        }
        meta.remove("raccoon_tag_ids");
        meta.remove("raccoon_tags");
        meta.remove("extensions");
        match color.filter(|value| !value.trim().is_empty()) {
            Some(color) => {
                meta.insert("color".into(), json!(color));
            }
            None => {
                meta.remove("color");
            }
        }
    }
}

fn converted_shard_source_config(
    source_config: &Value,
    name: &str,
    note: &str,
    color: Option<&str>,
    include_cookies: bool,
    has_tags: bool,
) -> BrowserResult<(Value, Vec<String>)> {
    let mut config = source_config.clone();
    shardx::validate_fingerprint_config(&config).map_err(|_| invalid("源 Profile 指纹配置无效"))?;
    let mut warnings = Vec::new();
    config["name"] = json!(name);
    config["notes"] = json!(note);
    let preset_id = source_config
        .pointer("/_meta/gpu_preset_id")
        .and_then(Value::as_str);
    reset_meta_for_copy(&mut config, preset_id, color);
    set_noise(&mut config, false);
    warnings.push("噪声种子将按新 Profile 重新生成。".into());
    if has_tags {
        warnings.push("标签按名称和颜色在目标 Workspace 重建；同名标签沿用目标颜色。".into());
    }
    if include_cookies {
        warnings.push("浏览器扩展和站点存储（localStorage/IndexedDB）本阶段不复制。".into());
    } else {
        warnings
            .push("Cookie、浏览器扩展和站点存储（localStorage/IndexedDB）本阶段不复制。".into());
    }
    shardx::validate_fingerprint_config(&config)
        .map_err(|_| invalid("转换后的 ShardBrowser 指纹配置无效"))?;
    Ok((config, warnings))
}

fn converted_cloak_config(
    portable: &PortableProfileV1,
    cloak: &CloakFingerprintConfig,
    template: &FingerprintEntry,
    name: &str,
    color: Option<&str>,
    include_cookies: bool,
) -> BrowserResult<(Value, Vec<String>)> {
    let mut config = template.payload.clone();
    shardx::validate_fingerprint_config(&config)
        .map_err(|_| invalid("所选 ShardBrowser 指纹模板无效，请重新选择目标内核"))?;
    let mut warnings = Vec::new();
    config["name"] = json!(name);
    config["notes"] = json!(portable.source.settings.note);
    reset_meta_for_copy(&mut config, Some(&template.id), color);
    if portable.source.settings.timezone == "auto" {
        config["timezone"] = json!("auto");
    } else if !portable.source.settings.timezone.is_empty() {
        config["timezone"] = json!(portable.source.settings.timezone);
    } else if portable.source.settings.geoip {
        config["timezone"] = json!("auto");
    }
    if portable.source.settings.locale != "auto" {
        apply_locale(&mut config, &portable.source.settings.locale);
    }
    config["geolocation"] = json!({
        "mode": if portable.source.settings.geoip { "auto" } else { "block" }
    });
    if !config.get("navigator").is_some_and(Value::is_object) {
        config["navigator"] = json!({});
    }
    if let Some(navigator) = config.get_mut("navigator").and_then(Value::as_object_mut) {
        if let Some(cores) = portable
            .source
            .settings
            .cpu_cores
            .or(cloak.hardware_concurrency)
        {
            navigator.insert("hardware_concurrency".into(), json!(cores));
        }
        if let Some(memory) = cloak.device_memory {
            navigator.insert("device_memory".into(), json!(memory));
        }
        if let Some(version) = cloak.platform_version.as_deref() {
            navigator.insert("platform_version".into(), json!(version));
        }
    }
    if let Some(version) = cloak.platform_version.as_deref() {
        if !config.get("client_hints").is_some_and(Value::is_object) {
            config["client_hints"] = json!({});
        }
        if let Some(hints) = config
            .get_mut("client_hints")
            .and_then(Value::as_object_mut)
        {
            hints.insert("platform_version".into(), json!(version));
        }
    }
    apply_screen(&mut config, cloak);
    set_noise(&mut config, cloak.noise == Some(false));
    match cloak.webrtc_ip.as_deref() {
        Some("auto") => config["webrtc"] = json!("auto"),
        Some(ip) if !ip.is_empty() => {
            config["webrtc"] = json!("auto");
            warnings.push(format!(
                "固定 WebRTC IP {ip} 本阶段未复制，目标将按代理出口使用 auto。"
            ));
        }
        _ => {
            if config.get("webrtc").is_none() {
                config["webrtc"] = json!("auto");
            }
        }
    }
    if cloak.native_fingerprint == Some(true) {
        warnings.push(
            "源 Profile 使用 nativeFingerprint，ShardBrowser 无法原样使用本机指纹，已改选同 OS 模板。"
                .into(),
        );
    }
    if cloak.noise.is_none() || cloak.noise == Some(true) {
        warnings.push("噪声种子将按新 Profile 重新生成。".into());
    }
    if cloak.gpu_vendor.is_none() {
        warnings
            .push("源配置未声明 GPU 厂商，目标模板的 GPU/WebGL/WebGPU 将按目标指纹库生成。".into());
    }
    if !portable.tags.is_empty() {
        warnings.push("标签按名称和颜色在目标 Workspace 重建；同名标签沿用目标颜色。".into());
    }
    if include_cookies {
        warnings.push("浏览器扩展和站点存储（localStorage/IndexedDB）本阶段不复制。".into());
    } else {
        warnings
            .push("Cookie、浏览器扩展和站点存储（localStorage/IndexedDB）本阶段不复制。".into());
    }
    shardx::validate_fingerprint_config(&config)
        .map_err(|_| invalid("转换后的 ShardBrowser 指纹配置无效"))?;
    Ok((config, warnings))
}

fn converted_config(
    portable: &PortableProfileV1,
    template: &FingerprintEntry,
    name: &str,
    color: Option<&str>,
    include_cookies: bool,
) -> BrowserResult<(Value, Vec<String>)> {
    match &portable.flavor {
        PortableSourceFlavor::Cloak(cloak) => {
            converted_cloak_config(portable, cloak, template, name, color, include_cookies)
        }
        PortableSourceFlavor::Shard { config, .. } => converted_shard_source_config(
            config,
            name,
            &portable.source.settings.note,
            color,
            include_cookies,
            !portable.tags.is_empty(),
        ),
    }
}

fn field(
    key: &str,
    label: &str,
    disposition: CopyDisposition,
    detail: impl Into<String>,
) -> CopyFieldReport {
    CopyFieldReport {
        key: key.into(),
        label: label.into(),
        disposition,
        detail: detail.into(),
    }
}

fn field_reports(
    portable: &PortableProfileV1,
    template: &FingerprintEntry,
    name: &str,
    folder: &CopyFolderPlan,
    include_cookies: bool,
) -> Vec<CopyFieldReport> {
    let mut fields = vec![
        field(
            "name",
            "名称",
            CopyDisposition::Transformed,
            format!("源名称「{}」→ 目标名称「{name}」", portable.source.name),
        ),
        field(
            "platform",
            "业务平台",
            CopyDisposition::Direct,
            portable.source.settings.platform.clone(),
        ),
        field(
            "proxy",
            "代理",
            CopyDisposition::Direct,
            portable.proxy.label.clone(),
        ),
    ];

    match &portable.flavor {
        PortableSourceFlavor::Cloak(cloak) => {
            fields.push(field(
                "os",
                "操作系统",
                CopyDisposition::Transformed,
                format!("源 {} → 目标模板 {}", portable.os, template.platform),
            ));
            if !portable.source.settings.note.is_empty() {
                fields.push(field(
                    "notes",
                    "备注",
                    CopyDisposition::Direct,
                    "按原文复制",
                ));
            }
            if !portable.source.settings.start_url.is_empty() {
                fields.push(field(
                    "startUrl",
                    "起始地址",
                    CopyDisposition::Direct,
                    portable.source.settings.start_url.clone(),
                ));
            }
            if let Some(vendor) = cloak.gpu_vendor.as_deref() {
                fields.push(field(
                    "gpu",
                    "GPU 厂商",
                    CopyDisposition::Transformed,
                    format!("{vendor} → 筛选目标 GPU 模板"),
                ));
            }
            if let Some(cores) = portable
                .source
                .settings
                .cpu_cores
                .or(cloak.hardware_concurrency)
            {
                fields.push(field(
                    "hardwareConcurrency",
                    "CPU 核心",
                    CopyDisposition::Direct,
                    cores.to_string(),
                ));
            }
            if let Some(memory) = cloak.device_memory {
                fields.push(field(
                    "deviceMemory",
                    "设备内存",
                    CopyDisposition::Direct,
                    format!("{memory} GB"),
                ));
            }
            if cloak.screen_width.is_some() || cloak.screen_height.is_some() {
                fields.push(field(
                    "screen",
                    "屏幕",
                    CopyDisposition::Transformed,
                    format!(
                        "{} × {}，可用区域按目标模板/任务栏高度换算",
                        cloak.screen_width.unwrap_or_default(),
                        cloak.screen_height.unwrap_or_default()
                    ),
                ));
            }
            if let Some(version) = cloak.platform_version.as_deref() {
                fields.push(field(
                    "platformVersion",
                    "系统版本",
                    CopyDisposition::Transformed,
                    format!("{version} → navigator/client hints"),
                ));
            }
            if !portable.source.settings.timezone.is_empty() || portable.source.settings.geoip {
                fields.push(field(
                    "timezone",
                    "时区",
                    CopyDisposition::Transformed,
                    if portable.source.settings.timezone.is_empty() {
                        "按代理出口自动匹配".into()
                    } else {
                        portable.source.settings.timezone.clone()
                    },
                ));
            }
            if !portable.source.settings.locale.is_empty() {
                fields.push(field(
                    "locale",
                    "语言",
                    CopyDisposition::Transformed,
                    portable.source.settings.locale.clone(),
                ));
            }
            fields.push(field(
                "fingerprintTemplate",
                "指纹模板",
                CopyDisposition::Regenerated,
                format!("{} / {}", template.label, template.gpu),
            ));
            fields.push(field(
                "userAgent",
                "UA / Client Hints",
                CopyDisposition::Regenerated,
                "由目标模板与已安装内核重新生成",
            ));
            fields.push(field(
                "webgl",
                "WebGL / WebGPU",
                CopyDisposition::Regenerated,
                format!("由目标模板生成：{}", template.gpu),
            ));
            fields.push(field(
                "fingerprintSeed",
                "指纹种子",
                CopyDisposition::Regenerated,
                "目标 Profile 使用新的 Raccoon 种子",
            ));
            fields.push(field(
                "noise",
                "噪声",
                if cloak.noise == Some(false) {
                    CopyDisposition::Transformed
                } else {
                    CopyDisposition::Regenerated
                },
                if cloak.noise == Some(false) {
                    "源关闭噪声 → 目标六类噪声全部关闭"
                } else {
                    "保留模板噪声开关，种子按新 Profile 重新生成"
                },
            ));
            if include_cookies {
                fields.push(field(
                    "cookies",
                    "Cookie",
                    CopyDisposition::Transformed,
                    "通过源内核离线快照导出 Cookie，并加密写入目标 ShardBrowser",
                ));
            }
        }
        PortableSourceFlavor::Shard { cookie_count, .. } => {
            fields.push(field(
                "os",
                "操作系统",
                CopyDisposition::Direct,
                template.platform.clone(),
            ));
            if !portable.source.settings.note.is_empty() {
                fields.push(field(
                    "notes",
                    "备注",
                    CopyDisposition::Direct,
                    "按原文复制",
                ));
            }
            if !portable.source.settings.start_url.is_empty() {
                fields.push(field(
                    "startUrl",
                    "起始地址",
                    CopyDisposition::Direct,
                    portable.source.settings.start_url.clone(),
                ));
            }
            fields.push(field(
                "fingerprintTemplate",
                "指纹配置",
                CopyDisposition::Direct,
                format!("{} / {}", template.label, template.gpu),
            ));
            fields.push(field(
                "noise",
                "噪声种子",
                CopyDisposition::Regenerated,
                "保留源噪声开关配置，种子按新 Profile 重新生成",
            ));
            if include_cookies {
                let count = cookie_count.unwrap_or(0);
                fields.push(field(
                    "cookies",
                    "Cookie",
                    CopyDisposition::Direct,
                    format!("离线复制源 Profile Cookie（当前检测到 {count} 条）"),
                ));
            }
        }
    }

    fields.push(field(
        "folder",
        "Folder",
        CopyDisposition::Transformed,
        match folder.mode {
            CopyFolderMode::Root => "目标根目录".into(),
            CopyFolderMode::Existing => format!(
                "目标 Folder「{}」",
                folder.target_name.as_deref().unwrap_or("")
            ),
            CopyFolderMode::Recreate => format!(
                "按源名称「{}」在目标重建/复用",
                folder.source_name.as_deref().unwrap_or("")
            ),
        },
    ));
    if !portable.tags.is_empty() {
        fields.push(field(
            "tags",
            "标签",
            CopyDisposition::Transformed,
            portable
                .tags
                .iter()
                .map(|tag| tag.name.as_str())
                .collect::<Vec<_>>()
                .join("、"),
        ));
    }
    fields
}

fn deferred_objects(portable: &PortableProfileV1, include_cookies: bool) -> Vec<CopyDeferred> {
    let mut out = Vec::new();
    if !include_cookies {
        out.push(CopyDeferred {
            key: "cookies".into(),
            label: "Cookie".into(),
            reason: "本次未勾选复制离线 Cookie；源登录态不会写入目标 Profile。".into(),
        });
    }
    out.extend([
        CopyDeferred {
            key: "extensions".into(),
            label: "浏览器扩展".into(),
            reason: "ShardBrowser 扩展库按 connection 存储，源扩展 ID 不能在目标连接复用。".into(),
        },
        CopyDeferred {
            key: "siteStorage".into(),
            label: "站点存储".into(),
            reason: "localStorage、IndexedDB、OPFS 和站点会话未进入本阶段迁移对象。".into(),
        },
        CopyDeferred {
            key: "pluginAssociations".into(),
            label: "Raccoon 插件关联".into(),
            reason: "账号池、订单、地址和插件业务关系不属于浏览器身份，不随 Profile 复制。".into(),
        },
    ]);
    if let PortableSourceFlavor::Cloak(cloak) = &portable.flavor {
        if cloak.storage_quota.is_some() {
            out.push(CopyDeferred {
                key: "storageQuota".into(),
                label: "存储配额".into(),
                reason: "ShardBrowser 指纹配置没有等价 storageQuota 字段。".into(),
            });
        }
        if cloak.allow_third_party_cookies.is_some() {
            out.push(CopyDeferred {
                key: "allowThirdPartyCookies".into(),
                label: "第三方 Cookie".into(),
                reason: "目标内核没有对应的 Profile 级配置项，保留目标模板默认值。".into(),
            });
        }
        if cloak.sapi_voices.is_some() {
            out.push(CopyDeferred {
                key: "sapiVoices".into(),
                label: "SAPI 语音".into(),
                reason: "ShardBrowser 指纹模板不提供 SAPI voice 开关。".into(),
            });
        }
        if cloak.max_touch_points.is_some() {
            out.push(CopyDeferred {
                key: "maxTouchPoints".into(),
                label: "触控点".into(),
                reason: "目标模板的触控能力来自其平台模板，本阶段未单独覆盖。".into(),
            });
        }
        if cloak.search_engine.is_some() {
            out.push(CopyDeferred {
                key: "searchEngine".into(),
                label: "搜索引擎".into(),
                reason: "ShardBrowser 没有对应的 Profile 指纹字段。".into(),
            });
        }
        if cloak.transparent_proxy == Some(true) {
            out.push(CopyDeferred {
                key: "transparentProxy".into(),
                label: "透明代理".into(),
                reason: "透明代理由源运行组件实现；目标只接受 Raccoon 代理绑定。".into(),
            });
        }
        if cloak.transparent_proxy_dns.is_some() {
            out.push(CopyDeferred {
                key: "transparentProxyDns".into(),
                label: "透明代理 DNS".into(),
                reason: "透明代理 DNS 与源运行组件绑定，ShardBrowser 没有等价的 Profile 级输入。"
                    .into(),
            });
        }
        if cloak.portable_cookies == Some(true) {
            out.push(CopyDeferred {
                key: "portableCookies".into(),
                label: "便携 Cookie".into(),
                reason: "便携 Cookie 依赖源运行组件，不能作为目标 Provider 的通用输入。".into(),
            });
        }
    }
    out
}

fn playwright_cookies_from_storage_state(state: &Value) -> BrowserResult<Vec<Cookie>> {
    if state.get("schemaVersion") != Some(&json!(1)) {
        return Err(invalid("源浏览器返回的站点数据版本不受支持"));
    }
    let items = state
        .pointer("/storageState/cookies")
        .and_then(Value::as_array)
        .ok_or_else(|| invalid("源浏览器返回的 Cookie 快照格式无效"))?;
    let mut cookies = Vec::with_capacity(items.len());
    for item in items {
        let domain = item
            .get("domain")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| invalid("源 Cookie 缺少有效域名"))?
            .to_owned();
        let name = item
            .get("name")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| invalid("源 Cookie 缺少名称"))?
            .to_owned();
        let value = item
            .get("value")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let raw_path = item
            .get("path")
            .and_then(Value::as_str)
            .filter(|p| !p.is_empty())
            .unwrap_or("/");
        let path = if raw_path.starts_with('/') {
            raw_path.to_owned()
        } else {
            format!("/{raw_path}")
        };
        let expires = item
            .get("expires")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && *v > 0.0)
            .map(|v| v.min(MAX_COOKIE_EXPIRES_SECS));
        let secure = item.get("secure").and_then(Value::as_bool).unwrap_or(false);
        let http_only = item
            .get("httpOnly")
            .or_else(|| item.get("http_only"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let same_site = item
            .get("sameSite")
            .or_else(|| item.get("same_site"))
            .and_then(Value::as_str)
            .and_then(|raw| match raw.to_ascii_lowercase().as_str() {
                "strict" => Some("Strict".into()),
                "lax" => Some("Lax".into()),
                "none" | "no_restriction" => Some("None".into()),
                "unspecified" => Some("unspecified".into()),
                _ => None,
            });
        cookies.push(Cookie {
            domain,
            name,
            value,
            path,
            expires,
            secure,
            http_only,
            same_site,
        });
    }
    shardbrowser_profiles::validate(&cookies)?;
    Ok(cookies)
}

fn export_cloak_cookies_offline(
    service: &WindowService,
    record: &WindowRecord,
) -> BrowserResult<Vec<Cookie>> {
    let user_data = service
        .store
        .user_data_dir(&record.id)
        .map_err(|_| storage("源 Profile 数据目录无效"))?;
    if !user_data.exists() {
        return Ok(Vec::new());
    }
    let license_key = service
        .builtin
        .license_store
        .require_key()
        .map_err(unavailable)?;
    let mut command = Command::new(&service.builtin.runtime.node);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    if let Some(network) = &service.builtin.network {
        network
            .get()
            .map_err(unavailable)?
            .apply_to_node(&mut command, &service.builtin.runtime.network_preload)
            .map_err(unavailable)?;
    }
    command
        .arg(&service.builtin.runtime.browser_script)
        .arg("snapshot")
        .arg(user_data)
        .env(
            "CLOAKBROWSER_CACHE_DIR",
            service.builtin.license_store.browser_cache_dir(),
        )
        .env("CLOAKBROWSER_LICENSE_KEY", license_key)
        .env("CLOAKBROWSER_AUTO_UPDATE", "false")
        .env_remove("CLOAKBROWSER_VERSION")
        .env_remove("CLOAKBROWSER_BINARY_PATH")
        .env_remove("CLOAKBROWSER_DOWNLOAD_URL")
        .env_remove("CLOAKBROWSER_RELEASE_CHANNEL")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut snapshot_record = record.clone();
    snapshot_record.proxy_mode = ProxyMode::Direct;
    snapshot_record.proxy = None;
    snapshot_record.proxy_plugin = None;
    snapshot_record.proxy_endpoint = None;
    let encoded =
        encode_runtime_window(&snapshot_record).map_err(|_| invalid("无法编码源 Profile 配置"))?;

    let mut child = command
        .spawn()
        .map_err(|_| unavailable("无法启动源浏览器离线 Cookie 读取进程"))?;
    let write = child
        .stdin
        .take()
        .ok_or_else(|| unavailable("无法写入源浏览器输入流"))
        .and_then(|mut stdin| {
            stdin
                .write_all(&encoded)
                .and_then(|()| stdin.write_all(b"\n"))
                .map_err(|_| unavailable("无法传入源 Profile 配置"))
        });
    if let Err(error) = write {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| unavailable("无法读取源浏览器输出流"))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| unavailable("无法读取源浏览器状态流"))?;
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout
            .take(MAX_COOKIE_SNAPSHOT_BYTES + 1)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    });
    let diagnostics = std::thread::spawn(move || {
        let mut stderr = stderr;
        let mut captured = Vec::new();
        let mut buffer = [0; 1024];
        loop {
            match stderr.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(length) => {
                    let remaining = 8192usize.saturating_sub(captured.len());
                    captured.extend_from_slice(&buffer[..length.min(remaining)]);
                }
            }
        }
        String::from_utf8_lossy(&captured).into_owned()
    });
    let started = Instant::now();
    let success = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if started.elapsed() < Duration::from_secs(120) => {
                std::thread::sleep(Duration::from_millis(50));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    let bytes = reader
        .join()
        .map_err(|_| unavailable("源浏览器 Cookie 读取中断"))?
        .map_err(|_| unavailable("无法读取源浏览器离线 Cookie"))?;
    let detail = diagnostics.join().unwrap_or_default();
    if !success || bytes.len() as u64 > MAX_COOKIE_SNAPSHOT_BYTES {
        let lower = detail.to_ascii_lowercase();
        if lower.contains("session limit")
            || lower.contains("invalid or expired")
            || lower.contains("profile_launch_timeout")
            || lower.contains("portable_state")
            || lower.contains("profile_engine_mismatch")
        {
            return Err(unavailable(super::kernel_service::sanitize_kernel_error(
                &detail,
            )));
        }
        return Err(unavailable(
            "无法读取源浏览器离线 Cookie；请确认源 Profile 已停止且原内核可用",
        ));
    }
    let state: Value =
        serde_json::from_slice(&bytes).map_err(|_| invalid("源浏览器返回的站点数据格式无效"))?;
    playwright_cookies_from_storage_state(&state)
}

fn extract_source_cookies(
    service: &WindowService,
    source: &WindowRecord,
) -> BrowserResult<Vec<Cookie>> {
    match source.binding.provider_id {
        BrowserProviderId::CloakBrowser => export_cloak_cookies_offline(service, source),
        BrowserProviderId::ShardBrowser => {
            let cookies =
                service.export_profile_cookies(&source.binding.connection_id, &source.id)?;
            shardbrowser_profiles::validate(&cookies)?;
            Ok(cookies)
        }
        _ => Err(unsupported("当前源浏览器不支持离线 Cookie 导出")),
    }
}

fn source_digest(
    source: &WindowRecord,
    group_id: Option<&str>,
    tags: &[Tag],
    folder: Option<&Group>,
) -> BrowserResult<String> {
    let tags: Vec<_> = tags
        .iter()
        .map(|tag| json!({"id": tag.id, "name": tag.name, "color": tag.color}))
        .collect();
    let folder = folder.map(|folder| {
        json!({
            "id": folder.id,
            "name": folder.name,
            "note": folder.note,
            "color": folder.color,
            "icon": folder.icon,
        })
    });
    let payload = json!({
        "id": source.id,
        "protected": source.protected,
        "binding": source.binding,
        "name": source.name,
        "color": source.effective_color(),
        "pinned": source.effective_pinned(),
        "settings": source.settings,
        "proxyMode": source.proxy_mode,
        "proxy": source.proxy,
        "proxyId": source.proxy_id,
        "proxyPlugin": source.proxy_plugin,
        "proxyEndpoint": source.proxy_endpoint,
        "kernelVersion": source.kernel_version,
        "groupId": group_id,
        "folder": folder,
        "tags": tags,
    });
    let bytes = serde_json::to_vec(&payload).map_err(storage)?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn current_source_digest(service: &WindowService, source: &WindowRecord) -> BrowserResult<String> {
    let group_id = service.store.group_id(&source.id).map_err(storage)?;
    let tags = read_tags(service, source)?;
    let folder = read_folder(service, source)?;
    source_digest(source, group_id.as_deref(), &tags, folder.as_ref())
}

fn draft_for_validation(
    input: &CreateWindowInput,
    source: &WindowRecord,
    target_connection_id: &str,
) -> WindowRecord {
    WindowRecord {
        schema_version: 2,
        protected: false,
        temporary: false,
        id: uuid::Uuid::new_v4().to_string(),
        name: input.name.clone(),
        color: input.color.clone(),
        pinned: input.pinned.unwrap_or(false),
        tag_ids: input.tag_ids.clone(),
        binding: super::browser::provider::BrowserBinding {
            provider_id: BrowserProviderId::ShardBrowser,
            connection_id: target_connection_id.into(),
            profile_id: source.id.clone(),
        },
        binary_path: None,
        kernel_version: input.kernel_version.clone(),
        proxy: input.proxy.clone(),
        proxy_id: input.proxy_id.clone(),
        proxy_plugin: input.proxy_plugin.clone(),
        proxy_endpoint: input.proxy_endpoint,
        proxy_mode: input.proxy_mode,
        settings: input.settings.clone(),
        origin: super::browser::provider::WindowOrigin::Created,
        provider_config: json!({}),
        created_at: now_seconds(),
        last_opened_at: None,
        sort_order: 0,
    }
}

pub(crate) fn prepare(service: &WindowService, input: PrepareCopyInput) -> BrowserResult<CopyPlan> {
    let include_cookies = input.options.include_cookies;
    let portable = portable_profile(service, &input.source_id, include_cookies)?;
    let template_selection_seed = format!(
        "{}:{}:{}:{}",
        portable.source.id,
        input.target_connection_id,
        portable.os,
        uuid::Uuid::new_v4()
    );
    let target = target_shell(
        service,
        &input.target_connection_id,
        input.options.kernel_version.as_deref(),
        &portable.os,
        &portable.flavor,
        &template_selection_seed,
    )?;
    let target_names: Vec<String> = service
        .store
        .list()
        .map_err(storage)?
        .into_iter()
        .filter(|record| record.binding.connection_id == input.target_connection_id)
        .map(|record| record.name)
        .collect();
    let requested_name = input
        .options
        .name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let name = match requested_name {
        Some(name) => validate_copy_name(&portable.source.name, Some(name))?,
        None => unique_copy_name(&portable.source.name, &target_names),
    };
    let (folder, prepared_folder, folder_warnings) = prepare_folder(
        service,
        portable.folder.as_ref(),
        &input.target_connection_id,
        &input.options,
    )?;
    let source_color = portable.source.effective_color();
    let (config, mut warnings) = converted_config(
        &portable,
        &target.fingerprint,
        &name,
        source_color.as_deref(),
        include_cookies,
    )?;
    warnings.extend(folder_warnings);
    let tags: Vec<_> = portable.tags.clone();
    let cpu_cores = match &portable.flavor {
        PortableSourceFlavor::Cloak(cloak) => portable
            .source
            .settings
            .cpu_cores
            .or(cloak.hardware_concurrency),
        PortableSourceFlavor::Shard { .. } => portable.source.settings.cpu_cores,
    };
    let input_settings = WindowSettings {
        platform: portable.source.settings.platform.clone(),
        note: portable.source.settings.note.clone(),
        geoip: portable.source.settings.geoip,
        timezone: if portable.source.settings.timezone == "auto" {
            String::new()
        } else {
            portable.source.settings.timezone.clone()
        },
        locale: if portable.source.settings.locale == "auto" {
            String::new()
        } else {
            portable.source.settings.locale.clone()
        },
        viewport: portable.source.settings.viewport.clone(),
        fingerprint_seed: None,
        alias_engine: None,
        operating_system: "host".into(),
        cpu_cores,
        start_url: portable.source.settings.start_url.clone(),
        extra_launch_args: portable.source.settings.extra_launch_args.clone(),
        shardbrowser_camera: portable.source.settings.shardbrowser_camera.clone(),
        shardbrowser: Some(config),
        cloakbrowser: None,
        bitbrowser: None,
        camoufox: None,
    };
    let target_group_id = match &prepared_folder {
        PreparedFolder::Root => None,
        PreparedFolder::Existing(id) => Some(id.clone()),
        PreparedFolder::Recreate { .. } => folder.target_id.clone(),
    };
    let operation_id = uuid::Uuid::new_v4().to_string();
    let create_input = CreateWindowInput {
        operation_id,
        connection_id: input.target_connection_id.clone(),
        temporary: false,
        name: name.clone(),
        color: source_color,
        pinned: Some(false),
        tag_ids: None,
        proxy_mode: portable.proxy.mode,
        proxy: portable.proxy.proxy.clone(),
        proxy_id: portable.proxy.proxy_id.clone(),
        proxy_plugin: portable.proxy.proxy_plugin.clone(),
        proxy_endpoint: portable.proxy.proxy_endpoint,
        settings: input_settings,
        group_id: target_group_id,
        kernel_version: Some(target.kernel_version.clone()),
    };
    let draft = draft_for_validation(&create_input, &portable.source, &input.target_connection_id);
    validate_draft(&draft).map_err(|_| invalid("转换后的目标 Profile 配置无效"))?;
    let plan_id = uuid::Uuid::new_v4().to_string();
    let expires_at = now_seconds() + PLAN_TTL_SECONDS;
    let fields = field_reports(
        &portable,
        &target.fingerprint,
        &name,
        &folder,
        include_cookies,
    );
    let deferred = deferred_objects(&portable, include_cookies);
    let plan = CopyPlan {
        plan_id: plan_id.clone(),
        expires_at,
        source: CopySource {
            id: portable.source.id.clone(),
            name: portable.source.name.clone(),
            provider_id: portable.source.binding.provider_id,
            connection_id: portable.source.binding.connection_id.clone(),
            connection_name: portable.source_connection_name.clone(),
            state: portable.source_state,
            kernel_version: portable.source.kernel_version.clone(),
        },
        target: CopyTarget {
            connection_id: input.target_connection_id.clone(),
            provider_id: BrowserProviderId::ShardBrowser,
            connection_name: target.connection_name,
            kernel_version: target.kernel_version.clone(),
            fingerprint_id: target.fingerprint.id.clone(),
            fingerprint_label: target.fingerprint.label.clone(),
            fingerprint_platform: target.fingerprint.platform.clone(),
            fingerprint_gpu: target.fingerprint.gpu.clone(),
        },
        name,
        notes: portable.source.settings.note.clone(),
        folder,
        tags: tags
            .iter()
            .map(|tag| CopyTag {
                id: tag.id.clone(),
                name: tag.name.clone(),
                color: tag.color.clone(),
            })
            .collect(),
        proxy: CopyProxy {
            mode: portable.proxy.mode,
            label: portable.proxy.label.clone(),
        },
        include_cookies,
        fields,
        deferred,
        warnings,
    };
    let digest = source_digest(
        &portable.source,
        portable.folder.as_ref().map(|folder| folder.id.as_str()),
        &portable.tags,
        portable.folder.as_ref(),
    )?;
    service.copy_plans.insert(PreparedCopy {
        plan: plan.clone(),
        input: create_input,
        source_digest: digest,
        target_revision: target.revision,
        folder: prepared_folder,
        tags,
        execution: Arc::new(Mutex::new(())),
    })?;
    Ok(plan)
}

fn resolve_folder(
    service: &WindowService,
    target_connection_id: &str,
    prepared: &PreparedCopy,
) -> BrowserResult<Option<String>> {
    match &prepared.folder {
        PreparedFolder::Root => Ok(None),
        PreparedFolder::Existing(id) => {
            let groups = GroupStore::new(service.store.database_path())
                .map_err(storage)?
                .list_for_connection(target_connection_id)
                .map_err(|error| BrowserError::new("folder_failed", error))?;
            if groups.iter().any(|group| group.id == *id) {
                Ok(Some(id.clone()))
            } else {
                Err(invalid("目标 Folder 已不存在，请重新生成复制方案"))
            }
        }
        PreparedFolder::Recreate {
            name,
            note,
            color,
            icon,
        } => {
            let store = GroupStore::new(service.store.database_path()).map_err(storage)?;
            let groups = store
                .list_for_connection(target_connection_id)
                .map_err(|error| BrowserError::new("folder_failed", error))?;
            if let Some(group) = groups.iter().find(|group| group.name == *name) {
                return Ok(Some(group.id.clone()));
            }
            match store.create_with_appearance(
                target_connection_id,
                name,
                note,
                FolderAppearance {
                    color: color.clone(),
                    icon: icon.clone(),
                },
            ) {
                Ok(group) => Ok(Some(group.id)),
                Err(error) => {
                    let groups = store
                        .list_for_connection(target_connection_id)
                        .map_err(|_| BrowserError::new("folder_failed", error.clone()))?;
                    groups
                        .iter()
                        .find(|group| group.name == *name)
                        .map(|group| Some(group.id.clone()))
                        .ok_or_else(|| BrowserError::new("folder_failed", error))
                }
            }
        }
    }
}

pub(crate) fn execute(
    service: &WindowService,
    input: ExecuteCopyInput,
) -> BrowserResult<super::window_service::BrowserWindow> {
    let prepared = service.copy_plans.get(&input.plan_id)?;
    let _execution = prepared
        .execution
        .lock()
        .map_err(|_| storage("复制执行锁不可用"))?;
    let source = service
        .store
        .get(&prepared.plan.source.id)
        .map_err(|_| BrowserError::new("profile_missing", "源 Profile 不存在"))?;
    if source.protected
        || source.binding.provider_id != prepared.plan.source.provider_id
        || !matches!(
            source.binding.provider_id,
            BrowserProviderId::CloakBrowser | BrowserProviderId::ShardBrowser
        )
        || current_source_digest(service, &source)? != prepared.source_digest
    {
        return Err(BrowserError::new(
            "copy_plan_stale",
            "源 Profile 已变化，请重新生成复制方案",
        ));
    }
    if source_state(service, &source.id)? != WindowState::Stopped {
        return Err(BrowserError::new(
            "profile_busy",
            "源 Profile 已不是停止状态，请停止后重试",
        ));
    }
    let target = service
        .connections
        .get(&prepared.plan.target.connection_id)?;
    if target.provider_id != BrowserProviderId::ShardBrowser
        || target.revision != prepared.target_revision
        || !target.enabled
        || !target.scope_confirmed
    {
        return Err(BrowserError::new(
            "copy_plan_stale",
            "目标 Workspace 已变化，请重新生成复制方案",
        ));
    }
    let probe = service.probe_connection(&prepared.plan.target.connection_id)?;
    if !probe.connected {
        return Err(unavailable(probe.message));
    }
    if probe.scope_id.is_none() || probe.scope_id.as_deref() != target.scope_id.as_deref() {
        return Err(BrowserError::new(
            "scope_mismatch",
            "目标 Workspace 的账号或作用域已变化，请重新生成复制方案并确认接入",
        ));
    }
    if !service
        .shard
        .kernels
        .installed()
        .map_err(unavailable)?
        .iter()
        .any(|kernel| kernel.version == prepared.plan.target.kernel_version)
    {
        return Err(unavailable("目标内核已被删除，请重新生成复制方案"));
    }

    // Extract and validate source cookies offline BEFORE creating any target folder,
    // tags, or profile so snapshot/decryption failures leave zero orphaned artifacts.
    let cookies = if prepared.plan.include_cookies {
        extract_source_cookies(service, &source)?
    } else {
        Vec::new()
    };

    let folder_id = resolve_folder(service, &prepared.plan.target.connection_id, &prepared)?;
    let tags = TagLibrary::new(service.store.database_path())
        .ensure_copy_tags(&prepared.plan.target.connection_id, &prepared.tags)?;
    let tag_ids: Vec<_> = tags.iter().map(|tag| tag.id.clone()).collect();
    let mut input = prepared.input.clone();
    input.group_id = folder_id;
    input.tag_ids = (!tag_ids.is_empty()).then_some(tag_ids);
    let created = service.create(input)?;
    if !cookies.is_empty()
        && let Err(error) =
            service.import_profile_cookies(&created.connection_id, &created.id, &cookies)
    {
        let _ = service.delete_window(&created.id, true);
        return Err(error);
    }
    Ok(created)
}

#[tauri::command]
pub async fn browser_window_copy_prepare(
    state: State<'_, Arc<WindowService>>,
    input: PrepareCopyInput,
) -> BrowserResult<CopyPlan> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || prepare(&state, input))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "复制方案生成中断，请重试"))?
}

#[tauri::command]
pub async fn browser_window_copy(
    state: State<'_, Arc<WindowService>>,
    input: ExecuteCopyInput,
) -> BrowserResult<super::window_service::BrowserWindow> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || execute(&state, input))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "复制任务中断，请重新检查操作"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, platform: &str, gpu: &str, builtin: bool) -> FingerprintEntry {
        FingerprintEntry {
            id: id.into(),
            label: id.into(),
            platform: platform.into(),
            chrome: "141.0.0.0".into(),
            gpu: gpu.into(),
            tag_color: String::new(),
            builtin,
            payload: json!({"navigator": {"platform": platform}}),
        }
    }

    #[test]
    fn selects_matching_os_and_gpu_template() {
        let selected = select_fingerprint(
            vec![
                entry("mac-intel", "MacIntel", "Intel Iris", true),
                entry("win-nvidia", "Win32", "NVIDIA RTX 3060", true),
                entry("win-intel", "Win32", "Intel UHD", true),
            ],
            "windows",
            Some("nvidia"),
            "profile-a:builtin-shardbrowser",
        )
        .unwrap();
        assert_eq!(selected.id, "win-nvidia");
    }

    #[test]
    fn rejects_unmatched_os_or_gpu() {
        let entries = vec![entry("mac-intel", "MacIntel", "Intel Iris", true)];
        assert!(select_fingerprint(entries.clone(), "windows", None, "seed").is_err());
        assert!(
            select_fingerprint(
                vec![entry("win-amd", "Win32", "AMD Radeon", true)],
                "windows",
                Some("nvidia"),
                "seed",
            )
            .is_err()
        );
    }

    #[test]
    fn copy_name_stays_within_managed_limit_and_is_unique() {
        let source = "a".repeat(40);
        let first = unique_copy_name(&source, &[]);
        assert!(first.chars().count() <= 40);
        let second = unique_copy_name(&source, std::slice::from_ref(&first));
        assert_ne!(first, second);
        assert!(second.chars().count() <= 40);
    }

    #[test]
    fn source_noise_off_disables_every_target_vector() {
        let mut config = json!({
            "noise": {
                "canvas": {"enabled": true, "seed": 12},
                "webgl": {"enabled": true, "seed": 12, "intensity": 0.01},
                "audio": {"enabled": true, "seed": 12},
                "client_rects": {"enabled": true, "seed": 12, "max_offset": 2},
                "sensors": {"enabled": true, "seed": 12},
                "fonts": {"enabled": true, "seed": 12}
            }
        });
        set_noise(&mut config, true);
        for vector in NOISE_VECTORS {
            assert_eq!(config["noise"][vector]["enabled"], json!(false));
            assert_eq!(config["noise"][vector]["seed"], json!(0));
        }
        assert_eq!(config["noise"]["webgl"]["intensity"], json!(0));
    }

    #[test]
    fn enabled_noise_keeps_absent_template_empty_for_sdk_seeding() {
        let mut config = json!({"navigator": {"platform": "Win32"}});
        set_noise(&mut config, false);
        assert!(config.get("noise").is_none());

        let mut with_noise = json!({
            "noise": {
                "canvas": {"enabled": false, "seed": 41}
            }
        });
        set_noise(&mut with_noise, false);
        assert_eq!(with_noise["noise"]["canvas"]["seed"], json!(0));
        assert_eq!(with_noise["noise"]["canvas"]["enabled"], json!(false));
    }

    #[test]
    fn screen_source_size_keeps_template_taskbar_inset() {
        let mut config = json!({
            "screen": {
                "width": 1920,
                "height": 1080,
                "avail_width": 1920,
                "avail_height": 1040
            },
            "window": {
                "outer_width": 1920,
                "outer_height": 1039,
                "inner_width": 1920,
                "inner_height": 952
            }
        });
        let cloak = CloakFingerprintConfig {
            screen_width: Some(2560),
            screen_height: Some(1440),
            ..Default::default()
        };
        apply_screen(&mut config, &cloak);
        assert_eq!(config["screen"]["width"], json!(2560));
        assert_eq!(config["screen"]["height"], json!(1440));
        assert_eq!(config["screen"]["avail_height"], json!(1400));
        assert_eq!(config["window"]["outer_width"], json!(2560));
        assert_eq!(config["window"]["outer_height"], json!(1399));
    }

    #[test]
    fn parses_playwright_storage_state_cookies_for_shardbrowser_import() {
        let state = json!({
            "schemaVersion": 1,
            "storageState": {
                "cookies": [
                    {
                        "name": "session_id",
                        "value": "abc123",
                        "domain": ".vinted.fr",
                        "path": "/",
                        "expires": -1,
                        "httpOnly": true,
                        "secure": true,
                        "sameSite": "Lax"
                    },
                    {
                        "name": "prefs",
                        "value": "dark",
                        "domain": "www.vinted.fr",
                        "path": "member",
                        "expires": 1_900_000_000.5,
                        "httpOnly": false,
                        "secure": true,
                        "sameSite": "None"
                    }
                ],
                "origins": []
            }
        });
        let cookies = playwright_cookies_from_storage_state(&state).unwrap();
        assert_eq!(cookies.len(), 2);
        assert_eq!(cookies[0].expires, None);
        assert!(cookies[0].http_only);
        assert_eq!(cookies[0].same_site.as_deref(), Some("Lax"));
        assert_eq!(cookies[1].path, "/member");
        assert_eq!(cookies[1].expires, Some(1_900_000_000.5));
        assert_eq!(cookies[1].same_site.as_deref(), Some("None"));
    }

    #[test]
    fn shard_source_config_resets_identity_meta_and_noise_seeds() {
        let source = json!({
            "name": "Original",
            "notes": "old",
            "_meta": {
                "id": "old-uuid",
                "pinned": true,
                "rev": 7,
                "gpu_preset_id": "preset-mac-1",
                "raccoon_tag_ids": ["tag-1"],
                "extensions": ["ext-1"],
                "color": "#ff0000"
            },
            "navigator": {
                "platform": "MacIntel",
                "user_agent": "Mozilla/5.0"
            },
            "noise": {
                "canvas": { "enabled": true, "seed": 999 },
                "audio": { "enabled": false, "seed": 888 }
            }
        });
        let (converted, warnings) = converted_shard_source_config(
            &source,
            "Original 副本",
            "copied note",
            Some("#00ff00"),
            true,
            false,
        )
        .unwrap();
        assert_eq!(converted["name"], json!("Original 副本"));
        assert_eq!(converted["notes"], json!("copied note"));
        assert_eq!(converted["_meta"]["id"], json!(""));
        assert_eq!(converted["_meta"]["pinned"], json!(false));
        assert_eq!(converted["_meta"]["rev"], json!(0));
        assert_eq!(converted["_meta"]["gpu_preset_id"], json!("preset-mac-1"));
        assert_eq!(converted["_meta"]["color"], json!("#00ff00"));
        assert!(converted["_meta"].get("raccoon_tag_ids").is_none());
        assert!(converted["_meta"].get("extensions").is_none());
        assert_eq!(converted["noise"]["canvas"]["enabled"], json!(true));
        assert_eq!(converted["noise"]["canvas"]["seed"], json!(0));
        assert_eq!(converted["noise"]["audio"]["enabled"], json!(false));
        assert_eq!(converted["noise"]["audio"]["seed"], json!(0));
        assert!(warnings.iter().all(|w| !w.contains("Cookie、")));
    }
}
