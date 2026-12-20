use super::browser::provider::automation::{
    AutomationChannel, AutomationSession, CdpActor, validate_request,
};
use super::browser::{
    bitbrowser_launcher,
    connection_store::{BrowserConnection, ConnectionInput, ConnectionStore},
    operation_store::{BrowserOperation, OperationResolution, OperationStore},
    provider::*,
    providers::{
        adspower::AdsPowerProvider,
        aliasmode::AliasModeProvider,
        bitbrowser::BitBrowserProvider,
        camoufox::CamoufoxProvider,
        cloakbrowser::{CloakBrowserProvider, LocalSession},
        shardbrowser::ShardBrowserProvider,
    },
    proxy_library::ProxyLibrary,
    registry::ProviderRegistry,
    session_store::SessionStore,
};
use super::{
    aliasmode_fonts::AliasModeFontPackService,
    aliasmode_kernels::{AliasEngine, AliasModeKernelService},
    camoufox_kernels::CamoufoxKernelService,
    laboratory_gate::LaboratoryGate,
    license_store::LicenseStore,
    network_proxy::NetworkProxyStore,
    plugin_host::PluginHost,
    runtime_paths::RuntimePaths,
    scheduler::{LaunchRequest, ProxyBinding, Scheduler},
    shardbrowser_kernels::ShardKernelService,
    window_store::{
        StoreError, WindowRecord, WindowSettings, WindowStore, now_seconds, valid_profile_color,
        validate_draft,
    },
};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{Manager, State};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateWindowInput {
    pub operation_id: String,
    pub connection_id: String,
    #[serde(default)]
    pub temporary: bool,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extension_ids: Option<Vec<String>>,
    pub proxy_mode: ProxyMode,
    pub proxy: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proxy_id: Option<String>,
    pub proxy_plugin: Option<String>,
    pub proxy_endpoint: Option<i64>,
    pub settings: WindowSettings,
    pub group_id: Option<String>,
    pub kernel_version: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateWindowInput {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extension_ids: Option<Vec<String>>,
    pub proxy_mode: ProxyMode,
    pub proxy: Option<String>,
    #[serde(default)]
    pub proxy_id: Option<String>,
    pub proxy_plugin: Option<String>,
    pub proxy_endpoint: Option<i64>,
    pub settings: WindowSettings,
    pub group_id: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MoveWindowsGroupInput {
    pub connection_id: String,
    pub ids: Vec<String>,
    pub group_id: Option<String>,
}
#[derive(Debug, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ResolveOperationInput {
    Associate {
        id: String,
        provider_profile_id: String,
        confirmed: bool,
    },
    Abandon {
        id: String,
        confirmed: bool,
    },
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserWindow {
    pub id: String,
    pub name: String,
    pub color: Option<String>,
    pub pinned: bool,
    pub tag_ids: Vec<String>,
    pub extension_ids: Vec<String>,
    pub protected: bool,
    pub temporary: bool,
    pub provider_id: BrowserProviderId,
    pub connection_id: String,
    pub provider_profile_id: String,
    pub origin: WindowOrigin,
    pub state: WindowState,
    pub version: String,
    pub kernel_version: Option<String>,
    pub proxy: Option<String>,
    pub proxy_id: Option<String>,
    pub proxy_plugin: Option<String>,
    pub proxy_endpoint: Option<i64>,
    pub proxy_mode: ProxyMode,
    pub settings: WindowSettings,
    pub group_id: Option<String>,
    pub created_at: i64,
    pub last_opened_at: Option<i64>,
    pub sort_order: i64,
    pub activity: super::profile_activity::ProfileActivity,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginProxyUsage {
    pub id: String,
    pub name: String,
    pub connection_id: String,
    pub endpoint: Option<i64>,
    pub follows_default: bool,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionView {
    #[serde(flatten)]
    pub connection: BrowserConnection,
    pub capabilities: BrowserCapabilities,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationView {
    pub id: String,
    pub window_id: String,
    pub connection_id: String,
    pub kind: String,
    pub phase: String,
    pub message: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}
impl From<BrowserOperation> for OperationView {
    fn from(op: BrowserOperation) -> Self {
        Self {
            id: op.id,
            window_id: op.window_id,
            connection_id: op.connection_id,
            kind: op.kind,
            phase: op.phase,
            message: op.message,
            created_at: op.created_at,
            updated_at: op.updated_at,
        }
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacePollView {
    pub profiles: Vec<BrowserWindow>,
    pub operations: Vec<OperationView>,
    pub probe: ProviderProbe,
    pub folders: Vec<super::group_store::Folder>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BitBrowserDetectView {
    pub endpoint: String,
    pub changed: bool,
    pub connection: ConnectionView,
    pub probe: ProviderProbe,
}
struct WindowManagerState {
    scheduler: Scheduler,
    epochs: HashMap<String, u64>,
    busy: HashSet<String>,
    agent_owners: HashMap<String, String>,
    transfers: HashSet<String>,
    recoveries: HashSet<String>,
    installing: bool,
    transfer_operations: usize,
}
impl WindowManagerState {
    fn epoch(&self, id: &str) -> u64 {
        self.epochs.get(id).copied().unwrap_or(0)
    }
    fn advance(&mut self, id: &str) -> BrowserResult<()> {
        let epoch = self
            .epoch(id)
            .checked_add(1)
            .ok_or_else(|| failure("窗口状态版本已用尽，请重启应用"))?;
        self.epochs.insert(id.into(), epoch);
        Ok(())
    }
    fn can_observe(&self, id: &str) -> bool {
        !self.installing
            && !self.busy.contains("connections")
            && !self.busy.contains(id)
            && !self.transfers.contains(id)
            && !self.recoveries.contains(id)
    }
}
pub struct WindowService {
    pub(crate) store: WindowStore,
    kernels_root: PathBuf,
    pub(crate) builtin: Arc<CloakBrowserProvider>,
    pub(crate) alias: Arc<AliasModeProvider>,
    pub(crate) shard: Arc<ShardBrowserProvider>,
    pub(crate) camoufox: Arc<CamoufoxProvider>,
    pub(crate) bitbrowser: Arc<BitBrowserProvider>,
    pub(crate) copy_plans: super::profile_copy::CopyPlanStore,
    automation_runtime: RuntimePaths,
    pub(crate) registry: ProviderRegistry,
    pub(crate) connections: ConnectionStore,
    pub(crate) operations: OperationStore,
    observations: SessionStore,
    plugin_host: Option<Arc<PluginHost>>,
    laboratory_gate: Option<Arc<LaboratoryGate>>,
    state: Mutex<WindowManagerState>,
    agent_actors: Mutex<HashMap<String, AgentActor>>,
    vault: super::profile_vault::ProfileVault,
    unlocked_profiles: Mutex<HashMap<String, UnlockedProfile>>,
    launch_cancellations: LaunchCancellations,
    app_handle: std::sync::OnceLock<tauri::AppHandle>,
}
#[derive(Default)]
struct LaunchCancellations(Mutex<HashSet<String>>);
struct LaunchCancelGuard<'a> {
    cancellations: &'a LaunchCancellations,
    profile_id: String,
}
impl LaunchCancellations {
    fn cancel(&self, profile_id: &str) -> BrowserResult<()> {
        if profile_id.trim().is_empty() || profile_id.len() > 256 {
            return Err(BrowserError::new("invalid_config", "Profile 标识无效"));
        }
        self.0
            .lock()
            .map_err(failure)?
            .insert(profile_id.to_string());
        Ok(())
    }
    fn begin(&self, profile_id: &str) -> LaunchCancelGuard<'_> {
        if let Ok(mut cancellations) = self.0.lock() {
            cancellations.remove(profile_id);
        }
        LaunchCancelGuard {
            cancellations: self,
            profile_id: profile_id.to_string(),
        }
    }
}
impl LaunchCancelGuard<'_> {
    fn check(&self) -> BrowserResult<()> {
        let cancelled = self
            .cancellations
            .0
            .lock()
            .map_err(failure)?
            .contains(&self.profile_id);
        if cancelled {
            return Err(BrowserError::new("launch_cancelled", "launch cancelled"));
        }
        Ok(())
    }
}
impl Drop for LaunchCancelGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut cancellations) = self.cancellations.0.lock() {
            cancellations.remove(&self.profile_id);
        }
    }
}
struct AgentActor {
    channel: Arc<AutomationChannel>,
    _external: Option<CdpActor>,
}
#[derive(Clone)]
pub(crate) struct UnlockedProfile {
    pub(crate) record: WindowRecord,
    key: Vec<u8>,
    password: String,
}
fn failure(error: impl std::fmt::Display) -> BrowserError {
    BrowserError::new("storage_failed", error.to_string())
}
fn busy() -> BrowserError {
    BrowserError::new("profile_busy", "窗口正在操作或等待恢复，请稍后重试")
}
fn uncertain() -> BrowserError {
    BrowserError::new(
        "operation_uncertain",
        "操作结果尚未确认，请在待处理操作中重新检查",
    )
}
fn agent_pending() -> BrowserError {
    BrowserError::new(
        "operation_pending",
        "Browser operation still requires reconciliation",
    )
}
fn known_rejection(error: &BrowserError) -> bool {
    matches!(
        error.code.as_str(),
        "invalid_config"
            | "unsupported"
            | "auth_required"
            | "permission_denied"
            | "not_submitted"
            | "rate_limited"
            | "profile_busy"
            | "profile_missing"
    )
}

impl WindowService {
    pub fn set_app_handle(&self, handle: tauri::AppHandle) {
        let _ = self.app_handle.set(handle);
    }

    pub(crate) fn notify_workspace_changed(&self, connection_id: &str) {
        if let Some(handle) = self.app_handle.get() {
            use tauri::Emitter;
            let _ = handle.emit(
                "raccoon://workspace-changed",
                json!({ "connectionId": connection_id }),
            );
        }
    }

    pub(crate) fn notify_managed_workspaces(&self) {
        for id in [
            BUILTIN_CONNECTION_ID,
            ALIASMODE_CONNECTION_ID,
            SHARDBROWSER_CONNECTION_ID,
            CAMOUFOX_CONNECTION_ID,
        ] {
            self.notify_workspace_changed(id);
        }
    }

    pub fn with_laboratory_gate(mut self, gate: Arc<LaboratoryGate>) -> Self {
        self.laboratory_gate = Some(gate);
        self
    }

    pub(crate) fn require_laboratory_license(&self) -> BrowserResult<()> {
        let Some(gate) = self.laboratory_gate.as_ref() else {
            return Ok(());
        };
        gate.require()
            .map_err(|error| BrowserError::new(error.browser_code(), error.message()))
    }

    pub(crate) fn require_local_laboratory_license(&self) -> BrowserResult<()> {
        let Some(gate) = self.laboratory_gate.as_ref() else {
            return Ok(());
        };
        gate.require_local()
            .map_err(|error| BrowserError::new(error.browser_code(), error.message()))
    }

    fn require_laboratory_for(&self, provider_id: BrowserProviderId) -> BrowserResult<()> {
        if provider_id.is_managed() {
            self.require_laboratory_license()?;
        }
        Ok(())
    }

    pub(crate) fn save_inline_proxy(
        &self,
        connection_url: &str,
        reference: Option<&str>,
    ) -> BrowserResult<String> {
        ProxyLibrary::new(self.store.database_path())
            .save_inline(connection_url, reference)
            .map(|entry| entry.id)
    }

    fn normalize_inline_proxy(
        &self,
        proxy_mode: ProxyMode,
        proxy: &mut Option<String>,
        proxy_id: &mut Option<String>,
        reference: Option<&str>,
    ) -> BrowserResult<bool> {
        if proxy_mode != ProxyMode::Manual || proxy_id.is_some() {
            return Ok(false);
        }
        let Some(connection_url) = proxy.as_deref() else {
            return Ok(false);
        };
        let id = self.save_inline_proxy(connection_url, reference)?;
        *proxy = None;
        *proxy_id = Some(id);
        Ok(true)
    }

    fn normalize_saved_proxy(&self, record: &mut WindowRecord) -> BrowserResult<()> {
        if !self.normalize_inline_proxy(
            record.proxy_mode,
            &mut record.proxy,
            &mut record.proxy_id,
            None,
        )? {
            return Ok(());
        }
        let group_id = self.store.group_id(&record.id).map_err(failure)?;
        self.store
            .save(record, group_id.as_deref())
            .map_err(failure)
    }

    fn local_profile_dir(&self, record: &WindowRecord) -> BrowserResult<PathBuf> {
        if record.binding.provider_id != BrowserProviderId::ShardBrowser {
            return Err(BrowserError::unsupported(
                "密码密封当前仅支持 ShardBrowser Profile",
            ));
        }
        uuid::Uuid::parse_str(&record.id)
            .map_err(|_| BrowserError::new("invalid_config", "Profile 标识无效"))?;
        Ok(self.store.root().join("shardbrowser").join(&record.id))
    }

    fn unlocked(&self, id: &str) -> BrowserResult<Option<UnlockedProfile>> {
        Ok(self
            .unlocked_profiles
            .lock()
            .map_err(failure)?
            .get(id)
            .cloned())
    }

    pub(crate) fn require_unlocked(&self, id: &str) -> BrowserResult<UnlockedProfile> {
        self.unlocked(id)?
            .ok_or_else(|| BrowserError::new("password_required", "请先输入此 Profile 的密码"))
    }

    fn unlock_profile(&self, id: &str, password: &str) -> BrowserResult<UnlockedProfile> {
        let stored = self.store.get(id).map_err(failure)?;
        if !stored.protected {
            return Err(BrowserError::new("invalid_config", "此 Profile 未设置密码"));
        }
        let sealed = self
            .store
            .sealed_record(id)
            .map_err(failure)?
            .ok_or_else(|| BrowserError::new("invalid_config", "Profile 密码记录缺失"))?;
        let (mut record, key) = super::profile_vault::open_record(&sealed, password, id)?;
        if stored.binary_path.is_some()
            && super::window_store::same_managed_binary_binding(
                &stored.binary_path,
                &record.binary_path,
            )
        {
            record.binary_path = stored.binary_path.clone();
        }
        let before_sync = record.clone();
        let effective_pinned = stored.effective_pinned();
        record.pinned = effective_pinned;
        let _ = self.store.sync_live_tags_into_record(&mut record);
        if let Some(meta) = record
            .settings
            .shardbrowser
            .as_mut()
            .and_then(Value::as_object_mut)
            .and_then(|obj| obj.get_mut("_meta"))
            .and_then(Value::as_object_mut)
        {
            meta.insert("pinned".into(), Value::Bool(effective_pinned));
        }
        if record != before_sync
            && let Ok(resealed) = super::profile_vault::seal_record(&record, &key, password)
        {
            let _ = self.store.replace_secret(id, &resealed);
        }
        let data_dir = self.local_profile_dir(&record)?;
        self.vault.unseal_data(id, &data_dir, &key)?;
        let unlocked = UnlockedProfile {
            record,
            key,
            password: password.into(),
        };
        self.unlocked_profiles
            .lock()
            .map_err(failure)?
            .insert(id.into(), unlocked.clone());
        Ok(unlocked)
    }

    pub(crate) fn sync_unlocked_tags(&self, connection_id: &str) {
        let Ok(mut cache) = self.unlocked_profiles.lock() else {
            return;
        };
        for (id, unlocked) in cache.iter_mut() {
            if unlocked.record.binding.connection_id != connection_id {
                continue;
            }
            let before = unlocked.record.tag_ids.clone();
            if self
                .store
                .sync_live_tags_into_record(&mut unlocked.record)
                .is_ok()
                && unlocked.record.tag_ids != before
                && let Ok(sealed) = super::profile_vault::seal_record(
                    &unlocked.record,
                    &unlocked.key,
                    &unlocked.password,
                )
            {
                let _ = self.store.replace_secret(id, &sealed);
            }
        }
    }

    pub fn set_pin(&self, connection_id: &str, id: &str, pinned: bool) -> BrowserResult<bool> {
        uuid::Uuid::parse_str(id)
            .map_err(|_| BrowserError::new("invalid_config", "Profile 标识无效"))?;
        self.with_profile_access(id, || {
            self.connections.get(connection_id)?;
            let stored = self
                .store
                .get(id)
                .map_err(|_| BrowserError::new("profile_missing", "Profile 不存在"))?;
            if stored.binding.connection_id != connection_id {
                return Err(BrowserError::new(
                    "scope_mismatch",
                    "Profile 不属于当前 Workspace",
                ));
            }
            if stored.protected
                && let Some(mut unlocked) = self.unlocked(id)?
            {
                unlocked.record.pinned = pinned;
                if let Some(meta) = unlocked
                    .record
                    .settings
                    .shardbrowser
                    .as_mut()
                    .and_then(Value::as_object_mut)
                    .and_then(|obj| obj.get_mut("_meta"))
                    .and_then(Value::as_object_mut)
                {
                    meta.insert("pinned".into(), Value::Bool(pinned));
                }
                let sealed = super::profile_vault::seal_record(
                    &unlocked.record,
                    &unlocked.key,
                    &unlocked.password,
                )?;
                self.store
                    .set_pin_with_secret(id, connection_id, pinned, Some(&sealed))
                    .map_err(pin_store_error)?;
                if let Ok(mut cache) = self.unlocked_profiles.lock()
                    && let Some(cached) = cache.get_mut(id)
                {
                    cached.record = unlocked.record;
                }
                return Ok(pinned);
            }
            self.store
                .set_pin(id, connection_id, pinned)
                .map_err(pin_store_error)
        })
    }

    pub fn set_color(
        &self,
        connection_id: &str,
        id: &str,
        color: Option<&str>,
    ) -> BrowserResult<Option<String>> {
        uuid::Uuid::parse_str(id)
            .map_err(|_| BrowserError::new("invalid_config", "Profile 标识无效"))?;
        let normalized = match color {
            Some(raw) => normalize_color_input(raw)?,
            None => None,
        };
        self.with_profile_access(id, || {
            self.connections.get(connection_id)?;
            let stored = self
                .store
                .get(id)
                .map_err(|_| BrowserError::new("profile_missing", "Profile 不存在"))?;
            if stored.binding.connection_id != connection_id {
                return Err(BrowserError::new(
                    "scope_mismatch",
                    "Profile 不属于当前 Workspace",
                ));
            }
            if stored.protected
                && let Some(mut unlocked) = self.unlocked(id)?
            {
                unlocked.record.color = normalized.clone();
                if let Some(meta) = unlocked
                    .record
                    .settings
                    .shardbrowser
                    .as_mut()
                    .and_then(Value::as_object_mut)
                    .and_then(|obj| obj.get_mut("_meta"))
                    .and_then(Value::as_object_mut)
                {
                    if let Some(ref hex) = normalized {
                        meta.insert("color".into(), Value::String(hex.clone()));
                    } else {
                        meta.remove("color");
                    }
                }
                let sealed = super::profile_vault::seal_record(
                    &unlocked.record,
                    &unlocked.key,
                    &unlocked.password,
                )?;
                let saved = self
                    .store
                    .set_color_with_secret(id, connection_id, normalized.as_deref(), Some(&sealed))
                    .map_err(pin_store_error)?;
                if let Ok(mut cache) = self.unlocked_profiles.lock()
                    && let Some(cached) = cache.get_mut(id)
                {
                    cached.record = unlocked.record;
                }
                return Ok(saved);
            }
            self.store
                .set_color(id, connection_id, normalized.as_deref())
                .map_err(pin_store_error)
        })
    }

    pub(crate) fn shutdown_all(&self) {
        self.builtin.shutdown();
        self.shard.shutdown();
        self.alias.shutdown();
        self.camoufox.shutdown();
        let unlocked_entries: Vec<(String, UnlockedProfile)> = self
            .unlocked_profiles
            .lock()
            .map(|cache| {
                cache
                    .iter()
                    .map(|(id, item)| (id.clone(), item.clone()))
                    .collect()
            })
            .unwrap_or_default();
        for (id, unlocked) in unlocked_entries {
            let Ok(data_dir) = self.local_profile_dir(&unlocked.record) else {
                continue;
            };
            if !data_dir.exists() {
                let _ = self.forget_unlocked(&id);
                continue;
            }
            let is_stopped = self
                .connections
                .get(&unlocked.record.binding.connection_id)
                .ok()
                .and_then(|conn| {
                    self.observe(&conn, std::slice::from_ref(&unlocked.record))
                        .ok()
                })
                .and_then(|obs| obs.states.get(&unlocked.record.binding.profile_id).copied())
                == Some(WindowState::Stopped);
            if is_stopped && self.vault.seal_data(&id, &data_dir, &unlocked.key).is_ok() {
                let _ = self.forget_unlocked(&id);
            }
        }
    }

    fn forget_unlocked(&self, id: &str) -> BrowserResult<()> {
        self.unlocked_profiles.lock().map_err(failure)?.remove(id);
        Ok(())
    }

    fn protected_data_dir(&self, id: &str) -> BrowserResult<PathBuf> {
        let record = self.store.get(id).map_err(failure)?;
        self.local_profile_dir(&record)
    }

    fn protected_is_sealed(&self, id: &str) -> bool {
        self.vault.has_archive(id)
            && self
                .protected_data_dir(id)
                .is_ok_and(|directory| !directory.exists())
    }

    fn save_updated_record(
        &self,
        record: &WindowRecord,
        group: Option<&str>,
        unlocked: Option<&UnlockedProfile>,
    ) -> BrowserResult<()> {
        if let Some(unlocked) = unlocked {
            let sealed =
                super::profile_vault::seal_record(record, &unlocked.key, &unlocked.password)?;
            self.store
                .save_protected(record, &sealed, group)
                .map_err(failure)?;
            if let Ok(mut cache) = self.unlocked_profiles.lock()
                && let Some(cached) = cache.get_mut(&record.id)
            {
                cached.record = record.clone();
            }
            Ok(())
        } else {
            self.store.save(record, group).map_err(failure)
        }
    }

    pub fn remove_managed_kernel(
        &self,
        provider: BrowserProviderId,
        version: &str,
        engine: AliasEngine,
    ) -> BrowserResult<()> {
        let connection_id = match provider {
            BrowserProviderId::CloakBrowser => BUILTIN_CONNECTION_ID,
            BrowserProviderId::AliasMode => ALIASMODE_CONNECTION_ID,
            BrowserProviderId::ShardBrowser => SHARDBROWSER_CONNECTION_ID,
            BrowserProviderId::Camoufox => CAMOUFOX_CONNECTION_ID,
            _ => return Err(BrowserError::unsupported("该接入的内核由厂商管理")),
        };
        let _guard = self.hold(&format!("bindings:{connection_id}"))?;
        if self.store.list().map_err(failure)?.iter().any(|record| {
            record.binding.connection_id == connection_id
                && record.kernel_version.as_deref() == Some(version)
                && (provider != BrowserProviderId::AliasMode
                    || record.settings.alias_engine.as_deref()
                        == Some(if engine == AliasEngine::Firefox {
                            "firefox"
                        } else {
                            "chromium"
                        }))
        }) {
            return Err(BrowserError::new(
                "profile_busy",
                "该内核仍被窗口使用，请先删除对应窗口",
            ));
        }
        if !self.operations.list(Some(connection_id))?.is_empty() {
            return Err(BrowserError::new(
                "operation_uncertain",
                "该接入有待确认操作，暂时不能删除内核",
            ));
        }
        match provider {
            BrowserProviderId::CloakBrowser => self.builtin.kernels.remove(version),
            BrowserProviderId::AliasMode => self.alias.kernel(engine).remove(version),
            BrowserProviderId::ShardBrowser => self.shard.kernels.remove(version),
            BrowserProviderId::Camoufox => self.camoufox.kernels.remove(version),
            _ => unreachable!(),
        }
        .map_err(|message| BrowserError::new("kernel_remove_failed", message))
    }

    pub fn with_runtime(
        root: PathBuf,
        plugin_host: Option<Arc<PluginHost>>,
        license: LicenseStore,
        runtime: RuntimePaths,
    ) -> Result<Self, String> {
        let store = WindowStore::new(root.clone());
        let kernels_root = store.root().parent().unwrap_or(store.root()).to_path_buf();
        let vault = super::profile_vault::ProfileVault::new(root.clone());
        let path = store.database_path();
        let connections = ConnectionStore::new(path.clone()).map_err(|e| e.to_string())?;
        connections
            .reset_confirmations()
            .map_err(|e| e.to_string())?;
        let builtin = Arc::new(
            CloakBrowserProvider::new(root, license, runtime.clone(), None)
                .with_database(path.clone()),
        );
        let alias_kernels = Arc::new(AliasModeKernelService::new(
            kernels_root.join("aliasmode-kernels"),
            None,
        ));
        let firefox_kernels = Arc::new(AliasModeKernelService::for_engine(
            kernels_root.join("aliasmode-firefox-kernels"),
            None,
            AliasEngine::Firefox,
        ));
        let alias_font_packs = Arc::new(AliasModeFontPackService::new(
            kernels_root.join("aliasmode-firefox-fonts"),
            None,
        ));
        let alias = Arc::new(
            AliasModeProvider::new(
                store.root().join("aliasmode"),
                alias_kernels,
                firefox_kernels,
                alias_font_packs,
            )
            .with_database(path.clone()),
        );
        let shard_kernels = Arc::new(ShardKernelService::new(
            kernels_root.join("shardbrowser-kernels"),
            None,
        ));
        let shard = Arc::new(
            ShardBrowserProvider::new(store.root().join("shardbrowser"), shard_kernels)
                .with_database(path.clone()),
        );
        let camoufox_kernels = Arc::new(CamoufoxKernelService::new(
            kernels_root.join("camoufox-kernels"),
            None,
        ));
        let camoufox = Arc::new(
            CamoufoxProvider::new(store.root().join("camoufox"), camoufox_kernels)
                .with_database(path.clone()),
        );
        let bitbrowser = Arc::new(BitBrowserProvider::new());
        let mut registry = ProviderRegistry::default();
        registry.register(builtin.clone());
        registry.register(alias.clone());
        registry.register(shard.clone());
        registry.register(camoufox.clone());
        registry.register(Arc::new(AdsPowerProvider::new()));
        registry.register(bitbrowser.clone());
        Ok(Self {
            store,
            kernels_root,
            builtin,
            alias,
            shard,
            camoufox,
            bitbrowser,
            copy_plans: Default::default(),
            automation_runtime: runtime,
            registry,
            connections,
            operations: OperationStore::new(path.clone()),
            observations: SessionStore::new(path),
            plugin_host,
            laboratory_gate: None,
            agent_actors: Mutex::new(HashMap::new()),
            vault,
            unlocked_profiles: Mutex::new(HashMap::new()),
            launch_cancellations: LaunchCancellations::default(),
            app_handle: std::sync::OnceLock::new(),
            state: Mutex::new(WindowManagerState {
                scheduler: Scheduler::default(),
                epochs: HashMap::new(),
                busy: HashSet::new(),
                agent_owners: HashMap::new(),
                transfers: HashSet::new(),
                recoveries: HashSet::new(),
                installing: false,
                transfer_operations: 0,
            }),
        })
    }
    pub(crate) fn shared_root(&self) -> &Path {
        &self.kernels_root
    }

    pub fn with_kernels_root(mut self, kernels_root: PathBuf) -> Self {
        self.kernels_root = kernels_root;
        let network = self.builtin.network.clone();
        self.rebuild_managed_providers(network);
        self
    }

    pub fn with_network(mut self, network: NetworkProxyStore) -> Self {
        self.rebuild_managed_providers(Some(network.clone()));
        self.builtin = Arc::new(
            CloakBrowserProvider::new(
                self.store.root().into(),
                self.builtin.license_store.clone(),
                self.builtin.runtime.clone(),
                Some(network),
            )
            .with_database(self.store.database_path()),
        );
        self.registry.register(self.builtin.clone());
        self
    }

    fn rebuild_managed_providers(&mut self, network: Option<NetworkProxyStore>) {
        let database = self.store.database_path();
        let shard_kernels = Arc::new(ShardKernelService::new(
            self.kernels_root.join("shardbrowser-kernels"),
            network.clone(),
        ));
        self.shard = Arc::new(
            ShardBrowserProvider::new(self.store.root().join("shardbrowser"), shard_kernels)
                .with_database(database.clone()),
        );
        self.registry.register(self.shard.clone());
        let alias_kernels = Arc::new(AliasModeKernelService::new(
            self.kernels_root.join("aliasmode-kernels"),
            network.clone(),
        ));
        let firefox_kernels = Arc::new(AliasModeKernelService::for_engine(
            self.kernels_root.join("aliasmode-firefox-kernels"),
            network.clone(),
            AliasEngine::Firefox,
        ));
        let alias_font_packs = Arc::new(AliasModeFontPackService::new(
            self.kernels_root.join("aliasmode-firefox-fonts"),
            network.clone(),
        ));
        self.alias = Arc::new(
            AliasModeProvider::new(
                self.store.root().join("aliasmode"),
                alias_kernels,
                firefox_kernels,
                alias_font_packs,
            )
            .with_database(database.clone()),
        );
        self.registry.register(self.alias.clone());
        let camoufox_kernels = Arc::new(CamoufoxKernelService::new(
            self.kernels_root.join("camoufox-kernels"),
            network,
        ));
        self.camoufox = Arc::new(
            CamoufoxProvider::new(self.store.root().join("camoufox"), camoufox_kernels)
                .with_database(database),
        );
        self.registry.register(self.camoufox.clone());
    }

    pub fn agent_window_snapshot(&self, id: &str) -> BrowserResult<Value> {
        let record = self.store.get(id).map_err(failure)?;
        let connection = self.connection(&record.binding.connection_id, false)?;
        let states = self.observe_states(&connection, std::slice::from_ref(&record))?;
        let actual = states
            .get(&record.binding.profile_id)
            .copied()
            .unwrap_or(WindowState::Unknown);
        Ok(json!({
            "id":record.id, "name":record.name,
            "providerId":record.binding.provider_id,
            "connectionId":record.binding.connection_id,
            "profileId":record.binding.profile_id, "state":actual
        }))
    }

    pub(crate) fn automation_connection(&self, id: &str) -> BrowserResult<BrowserConnection> {
        let connection = self.connection(id, true)?;
        self.require_laboratory_for(connection.provider_id)?;
        Ok(connection)
    }

    pub(crate) fn automation_record(
        &self,
        connection_id: &str,
        id: &str,
    ) -> BrowserResult<WindowRecord> {
        self.require_active_profile(id)?;
        let record = self.store.get(id).map_err(failure)?;
        if record.binding.connection_id != connection_id {
            return Err(BrowserError::new(
                "scope_mismatch",
                "Profile 不属于此次自动化的 Workspace",
            ));
        }
        Ok(record)
    }

    pub(crate) fn automation_cdp_endpoint(
        &self,
        connection_id: &str,
        id: &str,
        owner: &str,
    ) -> BrowserResult<String> {
        let _guard = self.hold_agent(id, Some(owner))?;
        let record = self.automation_record(connection_id, id)?;
        let connection = self.connection(connection_id, true)?;
        if self.operations.window_pending(id)? {
            return Err(uncertain());
        }
        let endpoint = self
            .registry
            .get(connection.provider_id)?
            .automation_cdp(&connection, &record)?;
        Ok(endpoint.as_str().to_owned())
    }

    pub(crate) fn stop_automation_window(
        &self,
        connection_id: &str,
        id: &str,
        owner: &str,
    ) -> BrowserResult<()> {
        let _guard = self.hold_agent(id, Some(owner))?;
        let record = self.automation_record(connection_id, id)?;
        if record.protected {
            return Err(BrowserError::new(
                "password_required",
                "Agent 不能停止密码保护的 Profile",
            ));
        }
        self.stop_window_held(id, record)
    }

    pub(crate) fn delete_automation_window(
        &self,
        connection_id: &str,
        id: &str,
        owner: &str,
        delete_environment: bool,
    ) -> BrowserResult<()> {
        let _guard = self.hold_agent(id, Some(owner))?;
        self.automation_record(connection_id, id)?;
        self.delete_window_held(id, delete_environment)
    }

    pub(crate) fn update_automation_window(
        &self,
        connection_id: &str,
        owner: &str,
        input: UpdateWindowInput,
    ) -> BrowserResult<()> {
        let _guard = self.hold_agent(&input.id, Some(owner))?;
        self.automation_record(connection_id, &input.id)?;
        self.update_window_held(input)
    }

    pub(crate) fn resolve_automation_proxy(
        &self,
        connection_id: &str,
        id: &str,
        owner: &str,
    ) -> BrowserResult<Option<String>> {
        let _guard = self.hold_agent(id, Some(owner))?;
        let record = self.automation_record(connection_id, id)?;
        self.connection(connection_id, true)?;
        if record.proxy_mode == ProxyMode::Provider {
            return Err(BrowserError::unsupported(
                "此 Profile 的代理由厂商管理，当前无法确认宿主 HTTP 请求的相同出口",
            ));
        }
        let (_, proxy) = self.proxy(&record)?;
        Ok(proxy.connection_url)
    }

    pub fn agent_provider_capacity(
        &self,
        id: &str,
    ) -> BrowserResult<Option<crate::core::browser::provider::ProviderCapacity>> {
        let record = self.store.get(id).map_err(failure)?;
        let connection = self.connection(&record.binding.connection_id, false)?;
        let capacity = self
            .registry
            .get(connection.provider_id)?
            .capacity(&connection)?;
        if let Some(value) = &capacity
            && (value.max_running > 1_000_000
                || value.running_profiles.len() > 100_000
                || value
                    .running_profiles
                    .iter()
                    .any(|id| id.is_empty() || id.len() > 200))
        {
            return Err(BrowserError::new(
                "invalid_response",
                "Invalid provider capacity observation",
            ));
        }
        Ok(capacity)
    }

    pub fn acquire_agent_window(&self, id: &str, owner: &str) -> BrowserResult<()> {
        self.reserve_agent_window(id, owner, false)
    }

    /// Restore durable ownership before exposing commands, without probing the provider.
    pub fn restore_agent_window(&self, id: &str, owner: &str) -> BrowserResult<()> {
        self.reserve_agent_window(id, owner, true)
    }

    fn reserve_agent_window(
        &self,
        id: &str,
        owner: &str,
        allow_pending: bool,
    ) -> BrowserResult<()> {
        if owner.is_empty() || owner.len() > 256 || owner.chars().any(char::is_control) {
            return Err(BrowserError::new(
                "invalid_config",
                "Invalid Agent lease owner",
            ));
        }
        {
            let state = self.state.lock().map_err(failure)?;
            if let Some(current) = state.agent_owners.get(id) {
                return if current == owner {
                    Ok(())
                } else {
                    Err(busy())
                };
            }
        }
        let _guard = self.hold(id)?;
        self.require_active_profile(id)?;
        self.store.get(id).map_err(failure)?;
        if !allow_pending && self.operations.window_pending(id)? {
            return Err(uncertain());
        }
        self.state
            .lock()
            .map_err(failure)?
            .agent_owners
            .insert(id.into(), owner.into());
        Ok(())
    }

    fn hold_agent(&self, id: &str, owner: Option<&str>) -> BrowserResult<WindowGuard<'_>> {
        if super::data_root::in_progress() {
            return Err(BrowserError::new(
                "data_root_migrating",
                "数据目录正在迁移，应用即将重新启动",
            ));
        }
        let mut state = self.state.lock().map_err(failure)?;
        let current = state.agent_owners.get(id).ok_or_else(|| {
            BrowserError::new("permission_denied", "Agent window lease is required")
        })?;
        if owner.is_some_and(|owner| owner != current) {
            return Err(BrowserError::new(
                "permission_denied",
                "Agent window lease owner mismatch",
            ));
        }
        if state.installing
            || state.busy.contains("connections")
            || state.busy.contains(id)
            || state.transfers.contains(id)
            || state.recoveries.contains(id)
        {
            return Err(busy());
        }
        state.advance(id)?;
        state.busy.insert(id.into());
        Ok(WindowGuard {
            service: self,
            id: id.into(),
        })
    }

    pub fn release_agent_window(&self, id: &str, owner: &str) -> BrowserResult<()> {
        self.finish_agent_window(id, owner, true)
    }

    /// Remove an idle actor while retaining the reservation for review/reconciliation.
    pub fn quiesce_agent_window(&self, id: &str, owner: &str) -> BrowserResult<()> {
        self.finish_agent_window(id, owner, false)
    }

    fn finish_agent_window(&self, id: &str, owner: &str, release_owner: bool) -> BrowserResult<()> {
        let _guard = self.hold_agent(id, Some(owner))?;
        if self.operations.window_pending(id)? {
            return Err(agent_pending());
        }
        let channel = self
            .agent_actors
            .lock()
            .map_err(failure)?
            .get(id)
            .map(|actor| actor.channel.clone());
        if let Some(channel) = channel {
            // A timeout/disconnect with an outstanding request keeps the lease.
            // A normal release also removes the page's temporary origin guard.
            channel.release()?;
        }
        let actor = self.agent_actors.lock().map_err(failure)?.remove(id);
        drop(actor);
        if release_owner {
            self.state.lock().map_err(failure)?.agent_owners.remove(id);
        }
        Ok(())
    }

    /// Observe lifecycle outcomes without replaying provider writes or dropping ownership.
    pub fn reconcile_agent_window(&self, id: &str, owner: &str) -> BrowserResult<()> {
        let _guard = self.hold_agent(id, Some(owner))?;
        let channel = self
            .agent_actors
            .lock()
            .map_err(failure)?
            .get(id)
            .map(|actor| actor.channel.clone());
        if let Some(channel) = channel {
            channel.idle()?;
        }
        let mut operations: Vec<_> = self
            .operations
            .list(None)?
            .into_iter()
            .filter(|operation| operation.window_id == id)
            .collect();
        if operations.is_empty() {
            return Ok(());
        }
        if operations.iter().any(|operation| {
            !matches!(operation.kind.as_str(), "start" | "stop")
                || !matches!(
                    operation.phase.as_str(),
                    "prepared" | "submitted" | "uncertain" | "confirmed"
                )
        }) {
            return Err(agent_pending());
        }
        let record = self.store.get(id).map_err(failure)?;
        for operation in &operations {
            let snapshot: WindowRecord =
                serde_json::from_value(operation.payload["record"].clone()).map_err(failure)?;
            if operation.connection_id != record.binding.connection_id
                || snapshot.id != record.id
                || snapshot.binding != record.binding
            {
                return Err(BrowserError::new(
                    "scope_mismatch",
                    "Pending operation does not match the reserved window",
                ));
            }
        }
        // Startup resets scope confirmation. Read-only identity checks do not
        // silently reconfirm it or grant permission for later provider writes.
        let connection = self.connection(&record.binding.connection_id, false)?;
        self.check_external(&connection, &record, true)?;
        let actual = self
            .observe_states(&connection, std::slice::from_ref(&record))?
            .get(&record.binding.profile_id)
            .copied()
            .unwrap_or(WindowState::Unknown);
        if !matches!(actual, WindowState::Running | WindowState::Stopped)
            || operations.iter().any(|operation| {
                operation.phase != "prepared"
                    && actual
                        != if operation.kind == "start" {
                            WindowState::Running
                        } else {
                            WindowState::Stopped
                        }
            })
        {
            return Err(agent_pending());
        }
        let owned = self
            .observations
            .get(id)?
            .is_some_and(|observation| observation.nexus_started)
            || operations
                .iter()
                .any(|operation| operation.kind == "start" && operation.phase != "prepared");
        self.accept_session(&record, actual, owned)?;
        for operation in &mut operations {
            let _operation_guard = self.hold(&format!("operation:{}", operation.id))?;
            if operation.phase == "prepared" {
                self.operations.phase(
                    operation,
                    "failed",
                    Some("Provider operation was never submitted".into()),
                )?;
            } else {
                if operation.kind == "start" {
                    self.store.mark_opened(id).map_err(failure)?;
                }
                self.operations.phase(operation, "committed", None)?;
            }
        }
        Ok(())
    }

    pub fn agent_browser_execute(&self, id: &str, request: Value) -> BrowserResult<Value> {
        validate_request(&request)?;
        let _guard = self.hold_agent(id, None)?;
        if self.operations.window_pending(id)? {
            return Err(uncertain());
        }
        let record = self.store.get(id).map_err(failure)?;
        let connection = self.connection(&record.binding.connection_id, true)?;
        let existing = self
            .agent_actors
            .lock()
            .map_err(failure)?
            .get(id)
            .map(|actor| actor.channel.clone());
        let channel = match existing {
            Some(channel) => channel,
            None => {
                let session = self
                    .registry
                    .get(connection.provider_id)?
                    .automation_session(&connection, &record)?;
                let actor = match session {
                    AutomationSession::Managed(channel) => AgentActor {
                        channel,
                        _external: None,
                    },
                    AutomationSession::Cdp(endpoint) => {
                        let external = CdpActor::attach(&self.automation_runtime, endpoint)?;
                        AgentActor {
                            channel: external.channel.clone(),
                            _external: Some(external),
                        }
                    }
                };
                let channel = actor.channel.clone();
                self.agent_actors
                    .lock()
                    .map_err(failure)?
                    .insert(id.into(), actor);
                channel
            }
        };
        channel.execute(request)
    }

    pub(crate) fn agent_shard_cdp_endpoint(
        &self,
        id: &str,
        owner: &str,
    ) -> BrowserResult<(String, RuntimePaths)> {
        let _guard = self.hold_agent(id, Some(owner))?;
        if self.operations.window_pending(id)? {
            return Err(uncertain());
        }
        let record = self.store.get(id).map_err(failure)?;
        if record.binding.provider_id != BrowserProviderId::ShardBrowser {
            return Err(BrowserError::new(
                "unsupported",
                "Zero-exposure ShardMotion endpoint is available only for ShardBrowser profiles",
            ));
        }
        let connection = self.connection(&record.binding.connection_id, true)?;
        let session = self
            .registry
            .get(connection.provider_id)?
            .automation_session(&connection, &record)?;
        match session {
            AutomationSession::Cdp(endpoint) => Ok((
                endpoint.as_str().to_owned(),
                self.automation_runtime.clone(),
            )),
            AutomationSession::Managed(_) => Err(BrowserError::new(
                "unsupported",
                "ShardBrowser profile did not expose a CDP endpoint",
            )),
        }
    }

    pub fn watch_sessions(self: &Arc<Self>) {
        let service = Arc::downgrade(self);
        std::thread::spawn(move || {
            loop {
                {
                    let Some(service) = service.upgrade() else {
                        return;
                    };
                    // Observation never replays pending mutations or launches a browser.
                    if let Ok((_, changed_connections)) = service.list_observed(None) {
                        for connection_id in changed_connections {
                            service.notify_workspace_changed(&connection_id);
                        }
                    }
                }
                std::thread::sleep(std::time::Duration::from_secs(10));
            }
        });
    }
    fn purge_temporary_profile(&self, id: &str) -> BrowserResult<bool> {
        let _guard = self.hold(id)?;
        let record = self.store.get(id).map_err(failure)?;
        if !record.temporary || record.protected {
            return Ok(false);
        }
        if self.operations.window_pending(id)? {
            return Ok(false);
        }
        let connection = self.connection(&record.binding.connection_id, false)?;
        let state = self
            .observe_states(&connection, std::slice::from_ref(&record))
            .ok()
            .and_then(|states| states.get(&record.binding.profile_id).copied())
            .unwrap_or(WindowState::Unknown);
        if state != WindowState::Stopped {
            let _ = self
                .registry
                .get(connection.provider_id)?
                .stop_profile(&connection, &record);
            let stopped = self
                .observe_states(&connection, std::slice::from_ref(&record))
                .ok()
                .is_some_and(|states| {
                    states.get(&record.binding.profile_id) == Some(&WindowState::Stopped)
                });
            if !stopped {
                return Ok(false);
            }
        }
        self.delete_window_held(id, true)?;
        Ok(true)
    }
    /// Remove Profiles created by `POST /profiles/temporary` that were left
    /// behind by a crash. Ordinary automation-created Profiles are not marked
    /// temporary in the WindowStore and are therefore never swept here.
    pub(crate) fn purge_temporary_profiles(&self) -> usize {
        let Ok(records) = self.store.list() else {
            return 0;
        };
        let mut removed = 0;
        for record in records.into_iter().filter(|record| record.temporary) {
            match self.purge_temporary_profile(&record.id) {
                Ok(true) => removed += 1,
                Ok(false) => {}
                Err(error) => {
                    eprintln!(
                        "[raccoon] temporary profile {} was not swept: {}",
                        record.id, error.message
                    );
                }
            }
        }
        removed
    }
    fn hold(&self, id: &str) -> BrowserResult<WindowGuard<'_>> {
        if super::data_root::in_progress() {
            return Err(BrowserError::new(
                "data_root_migrating",
                "数据目录正在迁移，应用即将重新启动",
            ));
        }
        let mut state = self.state.lock().map_err(failure)?;
        if state.installing
            || state.busy.contains("connections")
            || state.busy.contains(id)
            || state.agent_owners.contains_key(id)
            || state.transfers.contains(id)
            || state.recoveries.contains(id)
        {
            return Err(busy());
        }
        state.advance(id)?;
        state.busy.insert(id.into());
        Ok(WindowGuard {
            service: self,
            id: id.into(),
        })
    }

    /// Reserve every Profile-facing write before the data root is copied.
    /// The migration lock already stops new commands; this pass also refuses
    /// to copy while a launch, Agent lease, transfer or unsealed Profile is
    /// still active.
    pub(crate) fn prepare_data_root_move(&self) -> BrowserResult<()> {
        if self
            .unlocked_profiles
            .lock()
            .map_err(failure)?
            .values()
            .next()
            .is_some()
        {
            return Err(BrowserError::new(
                "profile_busy",
                "请先关闭已解锁的密码保护 Profile，再迁移数据目录",
            ));
        }
        if !self.operations.list(None)?.is_empty() {
            return Err(BrowserError::new(
                "operation_uncertain",
                "仍有待确认的浏览器操作，暂时不能迁移数据目录",
            ));
        }

        let records = self.store.list().map_err(failure)?;
        let mut running = Vec::new();
        for connection in self.connections.list()? {
            let selected: Vec<_> = records
                .iter()
                .filter(|record| record.binding.connection_id == connection.id)
                .cloned()
                .collect();
            if selected.is_empty() {
                continue;
            }
            let states = self.observe_states(&connection, &selected)?;
            for record in &selected {
                if states.get(&record.binding.profile_id) != Some(&WindowState::Stopped) {
                    running.push(record.name.clone());
                }
            }
        }
        if !running.is_empty() {
            return Err(BrowserError::new(
                "profile_busy",
                format!(
                    "请先停止所有 Profile，再迁移数据目录：{}",
                    running.join("、")
                ),
            ));
        }

        let mut state = self.state.lock().map_err(failure)?;
        if state.installing
            || !state.busy.is_empty()
            || !state.agent_owners.is_empty()
            || !state.transfers.is_empty()
            || !state.recoveries.is_empty()
            || state.transfer_operations > 0
            || !state.scheduler.is_idle()
        {
            return Err(BrowserError::new(
                "profile_busy",
                "仍有 Profile 操作、Agent 或传输任务，暂时不能迁移数据目录",
            ));
        }
        state.advance("data-root")?;
        state.busy.insert("data-root".into());
        Ok(())
    }

    pub(crate) fn abort_data_root_move(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.busy.remove("data-root");
        }
    }

    /// Fast pre-flight check before switching Personal/Team vaults: only inspects managed
    /// local browsers and active in-process operations without probing closed external vendor HTTP ports.
    pub(crate) fn ensure_quiescent_for_space_switch(&self) -> BrowserResult<()> {
        if self
            .unlocked_profiles
            .lock()
            .map_err(failure)?
            .values()
            .next()
            .is_some()
        {
            return Err(BrowserError::new(
                "profile_busy",
                "请先关闭已解锁的密码保护 Profile，再切换工作空间",
            ));
        }
        if !self.operations.list(None)?.is_empty() {
            return Err(BrowserError::new(
                "operation_uncertain",
                "仍有待确认的浏览器操作，请先处理后再切换工作空间",
            ));
        }

        let records = self.store.list().map_err(failure)?;
        let mut running = Vec::new();
        for connection in self.connections.list()? {
            if !connection.provider_id.is_managed() {
                continue;
            }
            if connection.provider_id != BrowserProviderId::CloakBrowser && !connection.enabled {
                continue;
            }
            let selected: Vec<_> = records
                .iter()
                .filter(|record| record.binding.connection_id == connection.id)
                .cloned()
                .collect();
            if selected.is_empty() {
                continue;
            }
            let states = self.observe_states(&connection, &selected)?;
            for record in &selected {
                let st = states
                    .get(&record.binding.profile_id)
                    .or_else(|| states.get(&record.id))
                    .copied();
                if matches!(
                    st,
                    Some(WindowState::Running | WindowState::Starting | WindowState::Stopping)
                ) {
                    running.push(record.name.clone());
                }
            }
        }
        if !running.is_empty() {
            return Err(BrowserError::new(
                "profile_busy",
                format!("切换工作空间前请先关闭运行中的窗口：{}", running.join("、")),
            ));
        }

        let state = self.state.lock().map_err(failure)?;
        if state.installing
            || !state.busy.is_empty()
            || !state.agent_owners.is_empty()
            || !state.transfers.is_empty()
            || !state.recoveries.is_empty()
            || state.transfer_operations > 0
            || !state.scheduler.is_idle()
        {
            return Err(BrowserError::new(
                "profile_busy",
                "仍有窗口操作、Agent 或传输任务进行中，请稍后再切换工作空间",
            ));
        }
        Ok(())
    }

    pub(crate) fn with_profile_access<T>(
        &self,
        id: &str,
        access: impl FnOnce() -> BrowserResult<T>,
    ) -> BrowserResult<T> {
        self.with_profile_trash_access(id, || {
            self.require_active_profile(id)?;
            access()
        })
    }

    /// Shared exclusion for recovery/restoration, which may access a Trash record.
    pub(crate) fn with_profile_trash_access<T>(
        &self,
        id: &str,
        access: impl FnOnce() -> BrowserResult<T>,
    ) -> BrowserResult<T> {
        let _guard = self.hold(id)?;
        if self.operations.window_pending(id)? {
            return Err(busy());
        }
        access()
    }

    fn require_active_profile(&self, id: &str) -> BrowserResult<()> {
        if super::workbench_trash::is_trashed(&self.store.database_path(), id)? {
            return Err(BrowserError::new(
                "profile_trashed",
                "Profile 位于回收站，请先恢复",
            ));
        }
        Ok(())
    }

    fn sequence(&self) -> BrowserResult<i64> {
        self.store.reserve_sort_order().map_err(failure)
    }
    fn hold_connections(
        &self,
        provider_id: BrowserProviderId,
        confirming_scope: bool,
    ) -> BrowserResult<WindowGuard<'_>> {
        if super::data_root::in_progress() {
            return Err(BrowserError::new(
                "data_root_migrating",
                "数据目录正在迁移，应用即将重新启动",
            ));
        }
        let mut state = self.state.lock().map_err(failure)?;
        if state.installing
            || !state.busy.is_empty()
            || (!confirming_scope && !state.agent_owners.is_empty())
            || !state.transfers.is_empty()
            || state.transfer_operations > 0
        {
            return Err(busy());
        }
        // Reconfirmation probes the unchanged connection; retained Agent owners
        // still guard window writes and prevent connection edits or activation.
        if !confirming_scope {
            for operation in self.operations.list(None)? {
                if self.connections.get(&operation.connection_id)?.provider_id == provider_id {
                    return Err(busy());
                }
            }
        }
        state.advance("connections")?;
        state.busy.insert("connections".into());
        Ok(WindowGuard {
            service: self,
            id: "connections".into(),
        })
    }
    fn connection(&self, id: &str, write: bool) -> BrowserResult<BrowserConnection> {
        let connection = self.connections.get(id)?;
        if !connection.enabled {
            return Err(BrowserError::new(
                "unavailable",
                "此浏览器接入已停用，请先在设置中启用",
            ));
        }
        if write && !connection.scope_confirmed {
            return Err(BrowserError::new(
                "scope_mismatch",
                "请先在浏览器接入设置中确认当前账户",
            ));
        }
        Ok(connection)
    }
    pub fn probe_connection(&self, id: &str) -> BrowserResult<ProviderProbe> {
        let connection = self.connections.get(id)?;
        let provider = self.registry.get(connection.provider_id)?;
        if connection.provider_id.is_managed()
            && let Err(error) = self.require_local_laboratory_license()
        {
            return Ok(ProviderProbe {
                connected: false,
                message: error.message,
                scope_id: Some(connection.id),
                capabilities: BrowserCapabilities {
                    create: false,
                    update: false,
                    ..provider.capabilities()
                },
            });
        }
        match provider.probe(&connection) {
            Ok(probe) => Ok(probe),
            // BitBrowser is a separate application. A stopped local API is an
            // ordinary state the workspace guides through, not a broken record.
            Err(error)
                if connection.provider_id == BrowserProviderId::BitBrowser
                    && error.code == "unavailable" =>
            {
                #[cfg(not(test))]
                if connection.id == BITBROWSER_CONNECTION_ID
                    && connection.enabled
                    && let Some((_, detected_probe)) = self.try_autodetect_bitbrowser(&connection)
                {
                    return Ok(detected_probe);
                }
                Ok(ProviderProbe {
                    connected: false,
                    message: "未检测到比特浏览器本地 API，请先启动比特浏览器".into(),
                    scope_id: None,
                    capabilities: provider.capabilities(),
                })
            }
            Err(error) => Err(error),
        }
    }
    fn save_bitbrowser_endpoint_checked(
        &self,
        current: &BrowserConnection,
        endpoint: &str,
    ) -> BrowserResult<BrowserConnection> {
        if current.endpoint == endpoint {
            return Ok(current.clone());
        }
        let _guard = self.hold_connections(BrowserProviderId::BitBrowser, false)?;
        let fresh = self.connections.get(&current.id)?;
        let saved = self.connections.save(ConnectionInput {
            id: Some(fresh.id.clone()),
            provider_id: BrowserProviderId::BitBrowser,
            name: fresh.name,
            endpoint: endpoint.to_owned(),
            api_key: fresh.api_key,
            default_group_id: fresh.default_group_id,
            scope_label: fresh.scope_label,
        })?;
        self.notify_workspace_changed(&saved.id);
        Ok(saved)
    }
    fn try_autodetect_bitbrowser(
        &self,
        connection: &BrowserConnection,
    ) -> Option<(BrowserConnection, ProviderProbe)> {
        let candidates = bitbrowser_launcher::candidate_endpoints(&connection.endpoint);
        for candidate in candidates {
            if candidate == connection.endpoint {
                continue;
            }
            if !bitbrowser_launcher::tcp_reachable(
                &candidate,
                std::time::Duration::from_millis(150),
            ) {
                continue;
            }
            let mut probe_conn = connection.clone();
            probe_conn.endpoint = candidate.clone();
            if let Ok(probe) = self.bitbrowser.probe(&probe_conn)
                && probe.connected
                && let Ok(saved) = self.save_bitbrowser_endpoint_checked(connection, &candidate)
            {
                return Some((saved, probe));
            }
        }
        None
    }
    pub fn detect_bitbrowser_endpoint(&self) -> BrowserResult<BitBrowserDetectView> {
        let current = self.connections.get(BITBROWSER_CONNECTION_ID)?;
        let candidates = bitbrowser_launcher::candidate_endpoints(&current.endpoint);
        self.detect_bitbrowser_endpoint_candidates(
            &candidates,
            bitbrowser_launcher::configured_port(),
        )
    }
    pub(crate) fn detect_bitbrowser_endpoint_candidates(
        &self,
        candidates: &[String],
        configured_port: Option<u16>,
    ) -> BrowserResult<BitBrowserDetectView> {
        let current = self.connections.get(BITBROWSER_CONNECTION_ID)?;
        let capabilities = self.bitbrowser.capabilities();
        for candidate in candidates {
            if !bitbrowser_launcher::tcp_reachable(candidate, std::time::Duration::from_millis(200))
            {
                continue;
            }
            let mut probe_conn = current.clone();
            probe_conn.endpoint = candidate.clone();
            if let Ok(probe) = self.bitbrowser.probe(&probe_conn)
                && probe.connected
            {
                let changed = current.endpoint != *candidate;
                let saved = if changed {
                    self.save_bitbrowser_endpoint_checked(&current, candidate)?
                } else {
                    current
                };
                return Ok(BitBrowserDetectView {
                    endpoint: saved.endpoint.clone(),
                    changed,
                    connection: ConnectionView {
                        connection: saved,
                        capabilities,
                    },
                    probe,
                });
            }
        }
        if let Some(port) = configured_port {
            let configured_endpoint = format!("http://127.0.0.1:{port}");
            let changed = current.endpoint != configured_endpoint;
            let saved = if changed {
                self.save_bitbrowser_endpoint_checked(&current, &configured_endpoint)?
            } else {
                current
            };
            return Ok(BitBrowserDetectView {
                endpoint: saved.endpoint.clone(),
                changed,
                connection: ConnectionView {
                    connection: saved,
                    capabilities: capabilities.clone(),
                },
                probe: ProviderProbe {
                    connected: false,
                    message: format!("已从比特浏览器本地配置读取端口 {port}，请先启动比特浏览器"),
                    scope_id: None,
                    capabilities,
                },
            });
        }
        Ok(BitBrowserDetectView {
            endpoint: current.endpoint.clone(),
            changed: false,
            connection: ConnectionView {
                connection: current,
                capabilities: capabilities.clone(),
            },
            probe: ProviderProbe {
                connected: false,
                message: "未检测到运行中的比特浏览器本地 API，请确认比特浏览器已打开本地接口"
                    .into(),
                scope_id: None,
                capabilities,
            },
        })
    }
    pub fn launch_bitbrowser(&self) -> BrowserResult<ProviderProbe> {
        let connection = self.connections.get(BITBROWSER_CONNECTION_ID)?;
        if !connection.enabled {
            return Err(BrowserError::new("unavailable", "比特浏览器接入未启用"));
        }
        let provider = self.registry.get(BrowserProviderId::BitBrowser)?;
        if let Ok(probe) = provider.probe(&connection)
            && probe.connected
        {
            return Ok(probe);
        }
        if let Some((_, probe)) = self.try_autodetect_bitbrowser(&connection) {
            return Ok(probe);
        }
        bitbrowser_launcher::launch()?;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(25);
        loop {
            std::thread::sleep(std::time::Duration::from_millis(600));
            let latest = self.connections.get(BITBROWSER_CONNECTION_ID)?;
            if let Ok(probe) = provider.probe(&latest)
                && probe.connected
            {
                return Ok(probe);
            }
            if let Some((_, probe)) = self.try_autodetect_bitbrowser(&latest) {
                return Ok(probe);
            }
            if std::time::Instant::now() >= deadline {
                return Err(BrowserError::new(
                    "unavailable",
                    "比特浏览器尚未就绪，请完成登录并在系统设置中开启本地接口",
                ));
            }
        }
    }
    pub fn confirm_connection(&self, id: &str, scope_label: &str) -> BrowserResult<ConnectionView> {
        let provider_id = self.connections.get(id)?.provider_id;
        let _guard = self.hold_connections(provider_id, true)?;
        let previous = self.connections.get(id)?;
        let provider = self.registry.get(provider_id)?;
        let probe = provider.probe(&previous)?;
        if !probe.connected {
            return Err(BrowserError::new("unavailable", probe.message));
        }
        let connection =
            self.connections
                .confirm(id, scope_label, probe.scope_id, previous.revision)?;
        Ok(ConnectionView {
            connection,
            capabilities: provider.capabilities(),
        })
    }
    pub fn activate_connection(&self, id: &str) -> BrowserResult<ConnectionView> {
        let provider_id = self.connections.get(id)?.provider_id;
        let _guard = self.hold_connections(provider_id, false)?;
        let connection = self.connections.activate(id)?;
        Ok(ConnectionView {
            connection,
            capabilities: self.registry.get(provider_id)?.capabilities(),
        })
    }
    pub fn set_managed_cloakbrowser(&self, enabled: bool) -> BrowserResult<ConnectionView> {
        let _guard = self.hold_connections(BrowserProviderId::CloakBrowser, false)?;
        if enabled {
            self.require_laboratory_license()?;
        }
        if !enabled {
            let records: Vec<_> = self
                .store
                .list()
                .map_err(failure)?
                .into_iter()
                .filter(|record| record.binding.connection_id == BUILTIN_CONNECTION_ID)
                .collect();
            if !records.is_empty() {
                let connection = self.connections.get(BUILTIN_CONNECTION_ID)?;
                let states = self.observe_states(&connection, &records)?;
                if records.iter().any(|record| {
                    states.get(&record.binding.profile_id) != Some(&WindowState::Stopped)
                }) {
                    return Err(BrowserError::new(
                        "profile_busy",
                        "请先停止并确认所有实验浏览器窗口，再关闭接入",
                    ));
                }
            }
        }
        let connection = self.connections.set_managed_cloakbrowser(enabled)?;
        Ok(ConnectionView {
            connection,
            capabilities: self
                .registry
                .get(BrowserProviderId::CloakBrowser)?
                .capabilities(),
        })
    }
    pub fn set_managed_aliasmode(&self, enabled: bool) -> BrowserResult<ConnectionView> {
        let _guard = self.hold_connections(BrowserProviderId::AliasMode, false)?;
        if enabled {
            self.require_laboratory_license()?;
        }
        if !enabled {
            let records: Vec<_> = self
                .store
                .list()
                .map_err(failure)?
                .into_iter()
                .filter(|r| r.binding.connection_id == ALIASMODE_CONNECTION_ID)
                .collect();
            if !records.is_empty() {
                let connection = self.connections.get(ALIASMODE_CONNECTION_ID)?;
                let states = self.observe_states(&connection, &records)?;
                if records
                    .iter()
                    .any(|r| states.get(&r.id) != Some(&WindowState::Stopped))
                {
                    return Err(BrowserError::new("profile_busy", "请先关闭 AliasMode 窗口"));
                }
            }
        }
        let connection = self.connections.set_managed_aliasmode(enabled)?;
        Ok(ConnectionView {
            connection,
            capabilities: self
                .registry
                .get(BrowserProviderId::AliasMode)?
                .capabilities(),
        })
    }
    pub fn set_managed_shardbrowser(&self, enabled: bool) -> BrowserResult<ConnectionView> {
        let _guard = self.hold_connections(BrowserProviderId::ShardBrowser, false)?;
        if enabled {
            self.require_laboratory_license()?;
        }
        if !enabled {
            let records: Vec<_> = self
                .store
                .list()
                .map_err(failure)?
                .into_iter()
                .filter(|record| record.binding.connection_id == SHARDBROWSER_CONNECTION_ID)
                .collect();
            if !records.is_empty() {
                let connection = self.connections.get(SHARDBROWSER_CONNECTION_ID)?;
                let states = self.observe_states(&connection, &records)?;
                if records
                    .iter()
                    .any(|record| states.get(&record.id) != Some(&WindowState::Stopped))
                {
                    return Err(BrowserError::new(
                        "profile_busy",
                        "请先停止 ShardBrowser 窗口",
                    ));
                }
            }
        }
        let connection = self.connections.set_managed_shardbrowser(enabled)?;
        Ok(ConnectionView {
            connection,
            capabilities: self
                .registry
                .get(BrowserProviderId::ShardBrowser)?
                .capabilities(),
        })
    }
    pub fn set_managed_camoufox(&self, enabled: bool) -> BrowserResult<ConnectionView> {
        let _guard = self.hold_connections(BrowserProviderId::Camoufox, false)?;
        if enabled {
            self.require_laboratory_license()?;
        }
        if !enabled {
            let records: Vec<_> = self
                .store
                .list()
                .map_err(failure)?
                .into_iter()
                .filter(|record| record.binding.connection_id == CAMOUFOX_CONNECTION_ID)
                .collect();
            if !records.is_empty() {
                let connection = self.connections.get(CAMOUFOX_CONNECTION_ID)?;
                let states = self.observe_states(&connection, &records)?;
                if records
                    .iter()
                    .any(|record| states.get(&record.id) != Some(&WindowState::Stopped))
                {
                    return Err(BrowserError::new(
                        "profile_busy",
                        "请先停止 Camoufox Profile，再关闭接入",
                    ));
                }
            }
        }
        let connection = self.connections.set_managed_camoufox(enabled)?;
        Ok(ConnectionView {
            connection,
            capabilities: self
                .registry
                .get(BrowserProviderId::Camoufox)?
                .capabilities(),
        })
    }
    pub fn connection_groups(&self, id: &str) -> BrowserResult<Vec<ProviderGroup>> {
        let connection = self.connections.get(id)?;
        self.registry
            .get(connection.provider_id)?
            .list_groups(&connection)
    }
    fn sync_remote_groups_and_memberships(
        &self,
        store: &super::group_store::GroupStore,
        connection_id: &str,
        observed_profiles: Option<&[RemoteProfile]>,
    ) -> BrowserResult<(Vec<super::group_store::Folder>, bool)> {
        let connection = self.connections.get(connection_id)?;
        let provider = self.registry.get(connection.provider_id)?;
        if !connection.enabled || !provider.supports_remote_groups() {
            let folders = store
                .list_for_connection(connection_id)
                .map(|groups| groups.into_iter().map(Into::into).collect())
                .map_err(super::group_store::folder_error)?;
            return Ok((folders, false));
        }
        let remote_groups = match provider.list_groups(&connection) {
            Ok(groups) => groups,
            Err(error) if error.code == "unavailable" => {
                let folders = store
                    .list_for_connection(connection_id)
                    .map(|groups| groups.into_iter().map(Into::into).collect())
                    .map_err(super::group_store::folder_error)?;
                return Ok((folders, false));
            }
            Err(error) => return Err(error),
        };
        let reconciled = store
            .reconcile_remote_groups(connection_id, &remote_groups)
            .map_err(super::group_store::folder_error)?;
        let folder_by_remote_gid: HashMap<&str, &str> = reconciled
            .iter()
            .filter_map(|group| {
                group
                    .provider_group_id
                    .as_deref()
                    .map(|rgid| (rgid, group.id.as_str()))
            })
            .collect();
        let local_records = self
            .store
            .list_with_groups(Some(connection_id))
            .map_err(failure)?;
        let mut memberships_changed = false;
        if !local_records.is_empty() && !folder_by_remote_gid.is_empty() {
            let fetched;
            let remotes_opt: Option<&[RemoteProfile]> = match observed_profiles {
                Some(slice) => Some(slice),
                None => {
                    fetched = provider.list_profiles(&connection).ok();
                    fetched.as_deref()
                }
            };
            if let Some(remotes) = remotes_opt {
                let remote_by_pid: HashMap<&str, &RemoteProfile> =
                    remotes.iter().map(|r| (r.id.as_str(), r)).collect();
                let pending_ids: HashSet<String> = self
                    .operations
                    .list(Some(connection_id))?
                    .into_iter()
                    .map(|op| op.window_id)
                    .collect();
                let trashed_ids = super::workbench_trash::trashed_ids(
                    &self.store.database_path(),
                    Some(connection_id),
                )?;
                for (record, current_gid) in &local_records {
                    if pending_ids.contains(&record.id) || trashed_ids.contains(&record.id) {
                        continue;
                    }
                    let can_obs = self
                        .state
                        .lock()
                        .map(|s| s.can_observe(&record.id))
                        .unwrap_or(false);
                    if !can_obs {
                        continue;
                    }
                    if let Some(remote) = remote_by_pid.get(record.binding.profile_id.as_str())
                        && let Some(rgid) = remote
                            .provider_config
                            .pointer("/raw/groupId")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                    {
                        let ungrouped_gid = record
                            .provider_config
                            .get("ungroupedRemoteGroupId")
                            .and_then(Value::as_str);
                        if ungrouped_gid == Some(rgid) {
                            continue;
                        }
                        if let Some(&target_folder_id) = folder_by_remote_gid.get(rgid)
                            && current_gid.as_deref() != Some(target_folder_id)
                        {
                            if ungrouped_gid.is_some() {
                                let _ = self.store.set_ungrouped_remote_group(&record.id, None);
                            }
                            if self
                                .store
                                .assign_group_for_connection(
                                    connection_id,
                                    connection.provider_id,
                                    std::slice::from_ref(&record.id),
                                    Some(target_folder_id),
                                )
                                .is_ok()
                            {
                                memberships_changed = true;
                            }
                        }
                    }
                }
            }
        }
        let final_groups = if memberships_changed {
            store
                .list_for_connection(connection_id)
                .map_err(super::group_store::folder_error)?
        } else {
            reconciled
        };
        Ok((
            final_groups.into_iter().map(Into::into).collect(),
            memberships_changed,
        ))
    }
    pub fn list_folders(
        &self,
        store: &super::group_store::GroupStore,
        connection_id: &str,
    ) -> BrowserResult<Vec<super::group_store::Folder>> {
        let (folders, changed) =
            self.sync_remote_groups_and_memberships(store, connection_id, None)?;
        if changed {
            self.notify_workspace_changed(connection_id);
        }
        Ok(folders)
    }
    pub fn create_folder(
        &self,
        store: &super::group_store::GroupStore,
        connection_id: &str,
        name: &str,
        note: &str,
        appearance: super::group_store::FolderAppearance,
    ) -> BrowserResult<super::group_store::Folder> {
        let (clean_name, clean_note) =
            super::group_store::validate_folder_draft(name, note, Some(&appearance))
                .map_err(super::group_store::folder_error)?;
        let existing = store
            .list_for_connection(connection_id)
            .map_err(super::group_store::folder_error)?;
        if existing.iter().any(|group| group.name == clean_name) {
            return Err(super::group_store::folder_error(
                "此文件夹名称已存在".into(),
            ));
        }
        let connection = self.connections.get(connection_id)?;
        let provider = self.registry.get(connection.provider_id)?;
        let created = if provider.supports_remote_groups() {
            let active = self.connection(connection_id, true)?;
            let remote = provider.create_group(&active, &clean_name)?;
            store
                .create_with_provider_group(
                    connection_id,
                    &clean_name,
                    &clean_note,
                    appearance,
                    Some(&remote.id),
                )
                .map_err(super::group_store::folder_error)?
        } else {
            store
                .create_with_appearance(connection_id, &clean_name, &clean_note, appearance)
                .map_err(super::group_store::folder_error)?
        };
        self.notify_workspace_changed(connection_id);
        Ok(created.into())
    }
    pub fn update_folder(
        &self,
        store: &super::group_store::GroupStore,
        connection_id: &str,
        id: &str,
        name: &str,
        note: &str,
        appearance: Option<super::group_store::FolderAppearance>,
    ) -> BrowserResult<()> {
        let (clean_name, clean_note) =
            super::group_store::validate_folder_draft(name, note, appearance.as_ref())
                .map_err(super::group_store::folder_error)?;
        let existing = store
            .get_for_connection(connection_id, id)
            .map_err(super::group_store::folder_error)?
            .ok_or_else(|| super::group_store::folder_error("文件夹不存在".into()))?;
        let all = store
            .list_for_connection(connection_id)
            .map_err(super::group_store::folder_error)?;
        if all
            .iter()
            .any(|group| group.id != id && group.name == clean_name)
        {
            return Err(super::group_store::folder_error(
                "此文件夹名称已存在".into(),
            ));
        }
        let connection = self.connections.get(connection_id)?;
        let provider = self.registry.get(connection.provider_id)?;
        if provider.supports_remote_groups() && clean_name != existing.name {
            let active = self.connection(connection_id, true)?;
            if let Some(ref remote_gid) = existing.provider_group_id {
                provider.update_group(&active, remote_gid, &clean_name)?;
            } else {
                let remote = provider.create_group(&active, &clean_name)?;
                store
                    .set_provider_group_id(connection_id, id, Some(&remote.id))
                    .map_err(super::group_store::folder_error)?;
            }
        }
        store
            .update_with_appearance(connection_id, id, &clean_name, &clean_note, appearance)
            .map_err(super::group_store::folder_error)?;
        self.notify_workspace_changed(connection_id);
        Ok(())
    }
    pub fn delete_folder(
        &self,
        store: &super::group_store::GroupStore,
        connection_id: &str,
        id: &str,
    ) -> BrowserResult<()> {
        let existing = store
            .get_for_connection(connection_id, id)
            .map_err(super::group_store::folder_error)?
            .ok_or_else(|| super::group_store::folder_error("文件夹不存在".into()))?;
        let connection = self.connections.get(connection_id)?;
        let provider = self.registry.get(connection.provider_id)?;
        if provider.supports_remote_groups()
            && let Some(ref remote_gid) = existing.provider_group_id
        {
            let active = self.connection(connection_id, true)?;
            provider.delete_group(&active, remote_gid)?;
            if active.default_group_id.as_deref() == Some(remote_gid.as_str())
                && let Ok(_guard) = self.hold_connections(active.provider_id, false)
                && let Ok(fresh) = self.connections.get(connection_id)
                && fresh.default_group_id.as_deref() == Some(remote_gid.as_str())
            {
                let _ = self.connections.save(ConnectionInput {
                    id: Some(fresh.id),
                    provider_id: fresh.provider_id,
                    name: fresh.name,
                    endpoint: fresh.endpoint,
                    api_key: fresh.api_key,
                    default_group_id: None,
                    scope_label: fresh.scope_label,
                });
            }
        }
        store
            .delete_for_connection(connection_id, id)
            .map_err(super::group_store::folder_error)?;
        self.notify_workspace_changed(connection_id);
        Ok(())
    }
    fn validate_group(&self, connection_id: &str, group: Option<&str>) -> BrowserResult<()> {
        if let Some(group) = group
            && !super::group_store::GroupStore::new(self.store.database_path())
                .map_err(failure)?
                .list_for_connection(connection_id)
                .map_err(failure)?
                .iter()
                .any(|g| g.id == group)
        {
            return Err(BrowserError::new("invalid_config", "所选文件夹不存在"));
        }
        Ok(())
    }

    fn normalize_tag_ids_input(
        &self,
        connection_id: &str,
        ids: Vec<String>,
    ) -> BrowserResult<Vec<String>> {
        let mut unique = Vec::with_capacity(ids.len());
        for id in ids {
            if id.is_empty() || id.len() > 128 || id.chars().any(char::is_control) {
                return Err(BrowserError::new("invalid_config", "标签标识无效"));
            }
            if !unique.contains(&id) {
                unique.push(id);
            }
        }
        if unique.len() > 64 {
            return Err(BrowserError::new(
                "invalid_config",
                "单个 Profile 最多绑定 64 个标签",
            ));
        }
        if !unique.is_empty() {
            let db =
                super::database::open_database(&self.store.database_path()).map_err(failure)?;
            for id in &unique {
                let exists: bool = db
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM browser_tags WHERE connection_id=?1 AND id=?2)",
                        params![connection_id, id],
                        |row| row.get(0),
                    )
                    .map_err(failure)?;
                if !exists {
                    return Err(BrowserError::new(
                        "invalid_config",
                        "所选标签不存在或不属于当前 Workspace",
                    ));
                }
            }
        }
        Ok(unique)
    }

    fn profile_tag_ids(&self, record: &WindowRecord) -> BrowserResult<Vec<String>> {
        let db = super::database::open_database(&self.store.database_path()).map_err(failure)?;
        let mut stmt = db
            .prepare(
                "SELECT tag_id FROM browser_profile_tags
                 WHERE connection_id=?1 AND profile_id=?2
                 ORDER BY position ASC, tag_id ASC",
            )
            .map_err(failure)?;
        let live: Vec<String> = stmt
            .query_map(params![record.binding.connection_id, record.id], |row| {
                row.get::<_, String>(0)
            })
            .map_err(failure)?
            .collect::<Result<_, _>>()
            .map_err(failure)?;
        if !live.is_empty() {
            return Ok(live);
        }
        let fallback = record
            .tag_ids
            .clone()
            .or_else(|| record.legacy_tag_ids())
            .unwrap_or_default();
        if fallback.is_empty() {
            return Ok(Vec::new());
        }
        let mut known_stmt = db
            .prepare("SELECT id FROM browser_tags WHERE connection_id=?1")
            .map_err(failure)?;
        let valid: HashSet<String> = known_stmt
            .query_map([&record.binding.connection_id], |row| {
                row.get::<_, String>(0)
            })
            .map_err(failure)?
            .collect::<Result<_, _>>()
            .map_err(failure)?;
        let mut out = Vec::new();
        for id in fallback {
            if valid.contains(&id) && !out.contains(&id) {
                out.push(id);
            }
        }
        Ok(out)
    }

    pub fn plugin_proxy_usage(
        &self,
        plugin_id: &str,
        endpoints: Option<&[i64]>,
    ) -> BrowserResult<Vec<PluginProxyUsage>> {
        if !super::plugin_host::manifest::valid_plugin_id(plugin_id) {
            return Err(BrowserError::new("invalid_config", "代理插件标识无效"));
        }
        if let Some(filter) = endpoints
            && filter.is_empty()
        {
            return Ok(Vec::new());
        }
        let matches_filter = |endpoint: Option<i64>| match endpoints {
            Some(filter) => endpoint.is_some_and(|ep| filter.contains(&ep)),
            None => true,
        };
        let db = super::database::open_database(&self.store.database_path()).map_err(failure)?;
        let mut seen = HashSet::new();
        let mut usages = Vec::new();
        let mut push_usage = |usage: PluginProxyUsage| {
            if matches_filter(usage.endpoint) && seen.insert((usage.id.clone(), usage.endpoint)) {
                usages.push(usage);
            }
        };

        {
            let mut query = db
                .prepare(
                    "SELECT id,
                            COALESCE(json_extract(record_json,'$.name'), id),
                            connection_id,
                            json_extract(record_json,'$.proxy_endpoint')
                     FROM profile_records
                     WHERE json_extract(record_json,'$.proxy_mode')='plugin'
                       AND json_extract(record_json,'$.proxy_plugin')=?1
                     ORDER BY sort_order ASC, id ASC",
                )
                .map_err(failure)?;
            let rows = query
                .query_map([plugin_id], |row| {
                    let endpoint: Option<i64> = row.get(3)?;
                    Ok(PluginProxyUsage {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        connection_id: row.get(2)?,
                        endpoint,
                        follows_default: endpoint.is_none(),
                    })
                })
                .map_err(failure)?;
            for row in rows {
                push_usage(row.map_err(failure)?);
            }
        }

        let prefix = format!("{plugin_id}:");
        {
            let mut query = db
                .prepare(
                    "SELECT profile.id,
                            COALESCE(json_extract(profile.record_json,'$.name'), profile.id),
                            profile.connection_id,
                            secret_ref.ref_id
                     FROM profile_secret_refs AS secret_ref
                     JOIN profile_records AS profile ON profile.id = secret_ref.profile_id
                     WHERE secret_ref.kind = 'plugin_proxy'
                       AND secret_ref.ref_id LIKE ?1
                     ORDER BY profile.sort_order ASC, profile.id ASC",
                )
                .map_err(failure)?;
            let rows = query
                .query_map([format!("{prefix}%")], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                    ))
                })
                .map_err(failure)?;
            for row in rows {
                let (id, name, connection_id, ref_id) = row.map_err(failure)?;
                let Some(suffix) = ref_id.strip_prefix(&prefix) else {
                    continue;
                };
                let endpoint = if suffix == "default" {
                    None
                } else if let Ok(parsed) = suffix.parse::<i64>() {
                    Some(parsed)
                } else {
                    continue;
                };
                push_usage(PluginProxyUsage {
                    id,
                    name,
                    connection_id,
                    endpoint,
                    follows_default: endpoint.is_none(),
                });
            }
        }

        {
            let mut query = db
                .prepare(
                    "SELECT window_id, connection_id, record_json
                     FROM browser_operations
                     WHERE phase NOT IN ('committed', 'cancelled', 'failed')
                     ORDER BY rowid ASC",
                )
                .map_err(failure)?;
            let rows = query
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                })
                .map_err(failure)?;
            for row in rows {
                let (window_id, connection_id, raw_json) = row.map_err(failure)?;
                let Ok(op_json) = serde_json::from_str::<Value>(&raw_json) else {
                    continue;
                };
                for path in ["/payload/record", "/payload/previous"] {
                    let Some(rec) = op_json.pointer(path) else {
                        continue;
                    };
                    if rec.get("proxy_mode").and_then(Value::as_str) != Some("plugin")
                        || rec.get("proxy_plugin").and_then(Value::as_str) != Some(plugin_id)
                    {
                        continue;
                    }
                    let endpoint = rec.get("proxy_endpoint").and_then(Value::as_i64);
                    let id = rec
                        .get("id")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(&window_id)
                        .to_owned();
                    let name = rec
                        .get("name")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(&id)
                        .to_owned();
                    push_usage(PluginProxyUsage {
                        id,
                        name,
                        connection_id: connection_id.clone(),
                        endpoint,
                        follows_default: endpoint.is_none(),
                    });
                }
            }
        }

        Ok(usages)
    }

    fn summary_with_context(
        record: WindowRecord,
        state: WindowState,
        group_id: Option<String>,
        tag_ids: Vec<String>,
        activity: super::profile_activity::ProfileActivity,
    ) -> BrowserWindow {
        let color = record.effective_color();
        let pinned = record.effective_pinned();
        let extension_ids = record.effective_extension_ids();
        BrowserWindow {
            id: record.id,
            name: record.name,
            color,
            pinned,
            tag_ids,
            extension_ids,
            protected: record.protected,
            temporary: record.temporary,
            provider_id: record.binding.provider_id,
            connection_id: record.binding.connection_id,
            provider_profile_id: record.binding.profile_id,
            origin: record.origin,
            state,
            version: record
                .provider_config
                .get("displayVersion")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .or_else(|| record.kernel_version.clone())
                .unwrap_or_default(),
            kernel_version: record.kernel_version,
            proxy: record.proxy,
            proxy_id: record.proxy_id,
            proxy_plugin: record.proxy_plugin,
            proxy_endpoint: record.proxy_endpoint,
            proxy_mode: record.proxy_mode,
            settings: record.settings,
            group_id,
            created_at: record.created_at,
            last_opened_at: record.last_opened_at,
            sort_order: record.sort_order,
            activity,
        }
    }

    fn summary(&self, record: WindowRecord, state: WindowState) -> BrowserResult<BrowserWindow> {
        let group_id = self.store.group_id(&record.id).map_err(failure)?;
        let activity =
            super::profile_activity::observe(&self.store.database_path(), &record.id, state)?;
        let tag_ids = self.profile_tag_ids(&record)?;
        Ok(Self::summary_with_context(
            record, state, group_id, tag_ids, activity,
        ))
    }
    fn observe(
        &self,
        connection: &BrowserConnection,
        records: &[WindowRecord],
    ) -> BrowserResult<ObservedProfiles> {
        let result = self
            .registry
            .get(connection.provider_id)?
            .observe_profiles(connection, records);
        if result.is_err() && !connection.provider_id.is_managed() {
            self.connections
                .unconfirm(&connection.id, connection.revision)?;
        }
        result
    }
    fn observe_batch(
        &self,
        connection: &BrowserConnection,
        records: &[WindowRecord],
    ) -> BrowserResult<ObservedProfiles> {
        let mut regular = Vec::new();
        let mut states = HashMap::new();
        for record in records {
            if !record.protected {
                regular.push(record.clone());
                continue;
            }
            if let Some(unlocked) = self.unlocked(&record.id)? {
                regular.push(unlocked.record);
            } else if self.protected_is_sealed(&record.id) {
                states.insert(record.id.clone(), WindowState::Stopped);
            } else {
                states.insert(record.id.clone(), WindowState::Unknown);
            }
        }
        let mut profiles = Vec::new();
        if !regular.is_empty() {
            let observed = self.observe(connection, &regular)?;
            states.extend(observed.states);
            profiles = observed.profiles;
        }
        Ok(ObservedProfiles { states, profiles })
    }
    fn observe_states(
        &self,
        connection: &BrowserConnection,
        records: &[WindowRecord],
    ) -> BrowserResult<HashMap<String, WindowState>> {
        self.observe_batch(connection, records)
            .map(|batch| batch.states)
    }
    pub fn list(&self, connection_id: Option<&str>) -> BrowserResult<Vec<BrowserWindow>> {
        self.list_observed(connection_id)
            .map(|(windows, _)| windows)
    }
    fn list_observed(
        &self,
        connection_id: Option<&str>,
    ) -> BrowserResult<(Vec<BrowserWindow>, HashSet<String>)> {
        let records_with_groups = self
            .store
            .list_with_groups(connection_id)
            .map_err(failure)?;
        let listed_connections = self.connections.list()?;
        let mut states = HashMap::with_capacity(records_with_groups.len());
        let mut refreshed = HashMap::new();
        let mut changed_connections = HashSet::new();

        for listed in listed_connections {
            if connection_id.is_some_and(|id| id != listed.id) {
                continue;
            }
            let selected: Vec<WindowRecord> = records_with_groups
                .iter()
                .filter(|(r, _)| r.binding.connection_id == listed.id)
                .map(|(r, _)| r.clone())
                .collect();
            if selected.is_empty() {
                continue;
            }
            let tickets: HashMap<String, Option<(u64, u64)>> = {
                let state = self.state.lock().map_err(failure)?;
                selected
                    .iter()
                    .map(|record| {
                        (
                            record.id.clone(),
                            state
                                .can_observe(&record.id)
                                .then(|| (state.epoch(&record.id), state.epoch("connections"))),
                        )
                    })
                    .collect()
            };
            let connection = self.connections.get(&listed.id)?;
            let observation = if connection.enabled {
                self.observe_batch(&connection, &selected).ok()
            } else {
                None
            };
            let current_connection = self.connections.get(&connection.id)?;
            let previous_observations = self.observations.list_map()?;
            let pending_window_ids: HashSet<String> = self
                .operations
                .list(None)?
                .into_iter()
                .map(|op| op.window_id)
                .collect();
            let remote_by_id: HashMap<&str, &RemoteProfile> = observation
                .as_ref()
                .map(|batch| {
                    batch
                        .profiles
                        .iter()
                        .map(|remote| (remote.id.as_str(), remote))
                        .collect()
                })
                .unwrap_or_default();

            let mut observation_updates: Vec<(String, WindowState, bool)> = Vec::new();
            let mut metadata_candidates: Vec<(String, RemoteProfile)> = Vec::new();

            {
                let mut state = self.state.lock().map_err(failure)?;
                for record in &selected {
                    let observed = observation
                        .as_ref()
                        .and_then(|batch| batch.states.get(&record.binding.profile_id))
                        .copied()
                        .unwrap_or(WindowState::Unknown);
                    let previous = previous_observations.get(&record.id);
                    let fresh = tickets.get(&record.id).copied().flatten().is_some_and(
                        |(epoch, connection_epoch)| {
                            state.can_observe(&record.id)
                                && state.epoch(&record.id) == epoch
                                && state.epoch("connections") == connection_epoch
                                && current_connection.revision == connection.revision
                                && current_connection.enabled == connection.enabled
                        },
                    );
                    if !fresh {
                        let display = state
                            .scheduler
                            .status(&record.id)
                            .map(|active| active.state)
                            .or_else(|| previous.map(|obs| obs.state))
                            .unwrap_or(WindowState::Unknown);
                        states.insert(record.id.clone(), display);
                        continue;
                    }
                    let current = state.scheduler.status(&record.id).cloned();
                    let pending = pending_window_ids.contains(&record.id);
                    let display = match current {
                        Some(active)
                            if matches!(
                                active.state,
                                WindowState::Starting | WindowState::Stopping
                            ) =>
                        {
                            active.state
                        }
                        Some(active) if observed == WindowState::Stopped && !pending => {
                            state
                                .scheduler
                                .release(&active.snapshot)
                                .map_err(|_| busy())?;
                            observed
                        }
                        Some(active) if active.state == WindowState::Unknown => {
                            WindowState::Unknown
                        }
                        _ => observed,
                    };
                    if display == WindowState::Running && connection.provider_id.is_managed() {
                        Self::retain_running(&mut state, record)?;
                    }
                    let started = previous.is_some_and(|o| o.nexus_started)
                        && !matches!(display, WindowState::Stopped | WindowState::Missing);
                    if !pending
                        && !connection.provider_id.is_managed()
                        && let Some(remote) = remote_by_id.get(record.binding.profile_id.as_str())
                        && self.store.needs_external_metadata_refresh(record, remote)
                    {
                        metadata_candidates.push((record.id.clone(), (*remote).clone()));
                    }
                    if previous.map(|o| o.state) != Some(display) {
                        changed_connections.insert(connection.id.clone());
                    }
                    if previous.map(|o| (o.state, o.nexus_started)) != Some((display, started)) {
                        observation_updates.push((record.id.clone(), display, started));
                    }
                    state.advance(&record.id)?;
                    states.insert(record.id.clone(), display);
                }
            }

            for (record_id, remote) in metadata_candidates {
                let updated = self
                    .store
                    .refresh_external_metadata(&record_id, &remote)
                    .map_err(failure)?;
                refreshed.insert(record_id, updated);
            }
            self.observations.set_many(&observation_updates)?;
        }

        let final_pending_ids: HashSet<String> = if records_with_groups
            .iter()
            .any(|(r, _)| r.temporary && r.last_opened_at.is_some())
        {
            self.operations
                .list(connection_id)?
                .into_iter()
                .map(|op| op.window_id)
                .collect()
        } else {
            HashSet::new()
        };

        let stopped_temporary = records_with_groups
            .iter()
            .filter(|(record, _)| record.temporary && record.last_opened_at.is_some())
            .filter(|(record, _)| connection_id.is_none_or(|id| id == record.binding.connection_id))
            .filter(|(record, _)| {
                states.get(&record.id) == Some(&WindowState::Stopped)
                    && !final_pending_ids.contains(&record.id)
            })
            .map(|(record, _)| (record.id.clone(), record.binding.connection_id.clone()))
            .collect::<Vec<_>>();
        for (id, temp_conn_id) in stopped_temporary {
            match self.purge_temporary_profile(&id) {
                Ok(true) => {
                    changed_connections.insert(temp_conn_id);
                }
                Ok(false) => {}
                Err(error) => {
                    eprintln!(
                        "[raccoon] closed temporary profile {id} was not cleaned up: {}",
                        error.message
                    );
                }
            }
        }

        let db_path = self.store.database_path();
        let trashed = super::workbench_trash::trashed_ids(&db_path, connection_id)?;
        let active_items: Vec<(WindowRecord, Option<String>, WindowState)> = records_with_groups
            .into_iter()
            .filter(|(r, _)| connection_id.is_none_or(|id| id == r.binding.connection_id))
            .filter(|(r, _)| !r.temporary)
            .filter(|(r, _)| !trashed.contains(&r.id))
            .map(|(record, group_id)| {
                let mut record = refreshed.remove(&record.id).unwrap_or(record);
                if record.protected
                    && let Ok(Some(unlocked)) = self.unlocked(&record.id)
                {
                    let last_opened = record.last_opened_at;
                    record = unlocked.record;
                    record.protected = true;
                    record.last_opened_at = last_opened;
                }
                let state = states
                    .get(&record.id)
                    .copied()
                    .unwrap_or(WindowState::Unknown);
                (record, group_id, state)
            })
            .collect();

        if active_items.is_empty() {
            return Ok((Vec::new(), changed_connections));
        }

        let activity_inputs: Vec<(String, WindowState)> = active_items
            .iter()
            .map(|(record, _, state)| (record.id.clone(), *state))
            .collect();
        let mut activities = super::profile_activity::observe_many(&db_path, &activity_inputs)?;
        let mut tags_map = super::workbench_tags::profile_tags_map(&db_path, connection_id)?;

        let mut windows = Vec::with_capacity(active_items.len());
        for (record, group_id, state) in active_items {
            let activity = activities.remove(&record.id).unwrap_or_default();
            let tag_ids = match tags_map.remove(&record.id) {
                Some(live) if !live.is_empty() => live,
                _ if record.tag_ids.as_ref().is_some_and(|ids| !ids.is_empty())
                    || record.legacy_tag_ids().is_some_and(|ids| !ids.is_empty()) =>
                {
                    self.profile_tag_ids(&record)?
                }
                _ => Vec::new(),
            };
            windows.push(Self::summary_with_context(
                record, state, group_id, tag_ids, activity,
            ));
        }
        Ok((windows, changed_connections))
    }

    pub fn poll_workspace(&self, connection_id: &str) -> BrowserResult<WorkspacePollView> {
        let probe = {
            let connection = self.connections.get(connection_id)?;
            let provider = self.registry.get(connection.provider_id)?;
            match self.probe_connection(connection_id) {
                Ok(probe) => probe,
                Err(error) if error.code == "unavailable" => ProviderProbe {
                    connected: false,
                    message: error.message,
                    scope_id: None,
                    capabilities: provider.capabilities(),
                },
                Err(error) => return Err(error),
            }
        };
        let group_store =
            super::group_store::GroupStore::new(self.store.database_path()).map_err(failure)?;
        let folders = if probe.connected {
            let (folders, _) =
                self.sync_remote_groups_and_memberships(&group_store, connection_id, None)?;
            folders
        } else {
            group_store
                .list_for_connection(connection_id)
                .map(|groups| groups.into_iter().map(Into::into).collect())
                .map_err(super::group_store::folder_error)?
        };
        let profiles = self.list(Some(connection_id))?;
        let operations = self
            .operations
            .list(Some(connection_id))?
            .into_iter()
            .map(OperationView::from)
            .collect();
        Ok(WorkspacePollView {
            profiles,
            operations,
            probe,
            folders,
        })
    }

    /// Read one active Profile without exposing a Trash record or a record
    /// from another Workspace. The returned state is observed through the
    /// same path as `list`, including protected Profile handling.
    pub fn get_summary(&self, connection_id: &str, id: &str) -> BrowserResult<BrowserWindow> {
        let (mut record, group_id) = self
            .store
            .get_optional_with_group(id)
            .map_err(failure)?
            .ok_or_else(|| BrowserError::new("profile_missing", "Profile 不存在"))?;
        if record.binding.connection_id != connection_id {
            return Err(BrowserError::new(
                "scope_mismatch",
                "Profile 不属于当前 Workspace",
            ));
        }
        if super::workbench_trash::is_trashed(&self.store.database_path(), id)? {
            return Err(BrowserError::new(
                "profile_trashed",
                "Profile 位于回收站，请先恢复",
            ));
        }
        let connection = self.connections.get(connection_id)?;
        let state = if connection.enabled {
            self.observe_states(&connection, std::slice::from_ref(&record))
                .ok()
                .and_then(|states| states.get(&record.binding.profile_id).copied())
                .unwrap_or(WindowState::Unknown)
        } else {
            WindowState::Unknown
        };
        if record.protected
            && let Ok(Some(unlocked)) = self.unlocked(&record.id)
        {
            let last_opened = record.last_opened_at;
            record = unlocked.record;
            record.protected = true;
            record.last_opened_at = last_opened;
        }
        let activity =
            super::profile_activity::observe(&self.store.database_path(), &record.id, state)?;
        let tag_ids = self.profile_tag_ids(&record)?;
        Ok(Self::summary_with_context(
            record, state, group_id, tag_ids, activity,
        ))
    }
    /// Read the live CDP endpoint for a running Profile (ShardBrowser,
    /// CloakBrowser, or BitBrowser). Kept separate from start so launch succeeds
    /// even when the endpoint is not published yet.
    pub(crate) fn cdp_info(
        &self,
        connection_id: &str,
        id: &str,
    ) -> BrowserResult<super::shardbrowser_profiles::CdpInfo> {
        self.with_profile_access(id, || {
            let record = self.store.get(id).map_err(failure)?;
            if record.binding.connection_id != connection_id {
                return Err(BrowserError::new(
                    "scope_mismatch",
                    "Profile 不属于当前 Workspace",
                ));
            }
            let connection = self.connection(connection_id, false)?;
            self.require_laboratory_for(record.binding.provider_id)?;
            match record.binding.provider_id {
                BrowserProviderId::ShardBrowser => {
                    self.shard.with_profile_cdp(&connection, &record, Ok)
                }
                BrowserProviderId::CloakBrowser
                | BrowserProviderId::BitBrowser
                | BrowserProviderId::AliasMode
                | BrowserProviderId::AdsPower => {
                    let endpoint = self
                        .registry
                        .get(record.binding.provider_id)?
                        .automation_cdp(&connection, &record)?;
                    let parsed = url::Url::parse(endpoint.as_str())
                        .map_err(|_| BrowserError::new("unavailable", "无法解析浏览器调试地址"))?;
                    let port = parsed
                        .port()
                        .ok_or_else(|| BrowserError::new("unavailable", "浏览器调试端口不可用"))?;
                    Ok(super::shardbrowser_profiles::CdpInfo {
                        port,
                        http_url: format!("http://127.0.0.1:{port}"),
                        web_socket_debugger_url: endpoint.as_str().to_owned(),
                    })
                }
                _ => Err(BrowserError::unsupported(
                    "调试地址读取当前仅支持 ShardBrowser、CloakBrowser、AliasMode Chromium、AdsPower 与比特浏览器",
                )),
            }
        })
    }
    pub(crate) fn export_profile_cookies(
        &self,
        connection_id: &str,
        id: &str,
    ) -> BrowserResult<Vec<super::shardbrowser_profiles::Cookie>> {
        self.with_profile_access(id, || {
            let record = self.store.get(id).map_err(failure)?;
            if record.binding.connection_id != connection_id {
                return Err(BrowserError::new(
                    "scope_mismatch",
                    "Profile 不属于当前 Workspace",
                ));
            }
            self.require_laboratory_for(record.binding.provider_id)?;
            if record.protected {
                return Err(BrowserError::new(
                    "password_required",
                    "请先解锁密码保护的 Profile 再读写 Cookie",
                ));
            }
            let connection = self.connection(connection_id, false)?;
            match record.binding.provider_id {
                BrowserProviderId::ShardBrowser => self.shard.export_cookies(&connection, &record),
                BrowserProviderId::BitBrowser => {
                    self.bitbrowser.export_cookies(&connection, &record)
                }
                _ => Err(BrowserError::unsupported(
                    "Cookie 接口当前仅支持 ShardBrowser 与比特浏览器",
                )),
            }
        })
    }
    pub(crate) fn import_profile_cookies(
        &self,
        connection_id: &str,
        id: &str,
        cookies: &[super::shardbrowser_profiles::Cookie],
    ) -> BrowserResult<usize> {
        super::shardbrowser_profiles::validate(cookies)?;
        self.with_profile_access(id, || {
            let record = self.store.get(id).map_err(failure)?;
            if record.binding.connection_id != connection_id {
                return Err(BrowserError::new(
                    "scope_mismatch",
                    "Profile 不属于当前 Workspace",
                ));
            }
            self.require_laboratory_for(record.binding.provider_id)?;
            if record.protected {
                return Err(BrowserError::new(
                    "password_required",
                    "请先解锁密码保护的 Profile 再读写 Cookie",
                ));
            }
            let connection = self.connection(connection_id, false)?;
            match record.binding.provider_id {
                BrowserProviderId::ShardBrowser => {
                    self.shard.import_cookies(&connection, &record, cookies)
                }
                BrowserProviderId::BitBrowser => {
                    self.bitbrowser
                        .import_cookies(&connection, &record, cookies)
                }
                _ => Err(BrowserError::unsupported(
                    "Cookie 接口当前仅支持 ShardBrowser 与比特浏览器",
                )),
            }
        })
    }
    pub(crate) fn clear_profile_local_data(
        &self,
        connection_id: &str,
        id: &str,
        options: &super::shardbrowser_profiles::ClearLocalDataOptions,
    ) -> BrowserResult<super::shardbrowser_profiles::ClearLocalDataResult> {
        options.validate()?;
        uuid::Uuid::parse_str(id)
            .map_err(|_| BrowserError::new("invalid_config", "Profile ID 格式无效"))?;
        self.with_profile_access(id, || {
            let record = self.store.get(id).map_err(failure)?;
            if record.binding.connection_id != connection_id {
                return Err(BrowserError::new(
                    "scope_mismatch",
                    "Profile 不属于当前 Workspace",
                ));
            }
            if record.binding.provider_id != BrowserProviderId::ShardBrowser {
                return Err(BrowserError::unsupported(
                    "清理本地数据接口当前仅支持 ShardBrowser Profile",
                ));
            }
            self.require_laboratory_for(record.binding.provider_id)?;
            if record.protected {
                return Err(BrowserError::new(
                    "password_required",
                    "请先解锁密码保护的 Profile 再清理本地数据",
                ));
            }
            let connection = self.connection(connection_id, false)?;
            self.shard.clear_local_data(&connection, &record, options)
        })
    }
    fn retain_running(state: &mut WindowManagerState, record: &WindowRecord) -> BrowserResult<()> {
        let snapshot = if let Some(active) = state.scheduler.status(&record.id) {
            if active.snapshot.binding != record.binding {
                return Err(BrowserError::new(
                    "operation_conflict",
                    "运行中的窗口绑定与保存的环境不一致",
                ));
            }
            active.snapshot.clone()
        } else {
            state
                .scheduler
                .reserve(LaunchRequest {
                    window_id: record.id.clone(),
                    binding: record.binding.clone(),
                    proxy: ProxyBinding::Observed,
                })
                .map_err(|_| busy())?
        };
        state
            .scheduler
            .confirm_running(&snapshot)
            .map_err(|_| busy())
    }
    fn proxy(&self, record: &WindowRecord) -> BrowserResult<(ProxyBinding, ResolvedProxy)> {
        let (binding, url) = match record.proxy_mode {
            ProxyMode::Provider => (ProxyBinding::Provider, None),
            ProxyMode::Direct => (ProxyBinding::Direct, None),
            ProxyMode::Manual => {
                let url = match record.proxy_id.as_deref() {
                    Some(id) => ProxyLibrary::new(self.store.database_path())
                        .get(id)?
                        .connection_url()?,
                    None => record
                        .proxy
                        .clone()
                        .ok_or_else(|| failure("代理地址缺失"))?,
                };
                (
                    ProxyBinding::Configured {
                        server: url.clone(),
                    },
                    Some(url),
                )
            }
            ProxyMode::Plugin => {
                let plugin = record
                    .proxy_plugin
                    .as_deref()
                    .ok_or_else(|| failure("代理插件缺失"))?;
                let host = self
                    .plugin_host
                    .as_ref()
                    .ok_or_else(|| BrowserError::new("invalid_config", "代理插件宿主不可用"))?;
                let resolved = host
                    .resolve_browser_proxy(plugin, &record.id, record.proxy_endpoint)
                    .map_err(|e| BrowserError::new("invalid_config", e.message()))?;
                if resolved.connection_url.trim().is_empty() {
                    return Err(BrowserError::new(
                        "invalid_config",
                        "代理插件未提供可用连接",
                    ));
                }
                (
                    ProxyBinding::Required {
                        plugin_id: plugin.into(),
                        config_handle: resolved.reference.config_handle,
                        secret_ref: resolved.reference.secret_ref,
                    },
                    Some(resolved.connection_url),
                )
            }
        };
        Ok((
            binding,
            ResolvedProxy {
                mode: record.proxy_mode,
                connection_url: url,
            },
        ))
    }
    pub(crate) fn resolve_proxy_for_record(
        &self,
        record: &WindowRecord,
    ) -> BrowserResult<ResolvedProxy> {
        self.proxy(record).map(|(_, resolved)| resolved)
    }
    fn transient(&self, record: &WindowRecord) -> BrowserResult<WindowRecord> {
        let mut transient = record.clone();
        let (_, proxy) = self.proxy(record)?;
        if record.proxy_mode == ProxyMode::Plugin || record.proxy_id.is_some() {
            transient.proxy = proxy.connection_url;
            transient.proxy_id = None;
        }
        Ok(transient)
    }
    fn check_external(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        destructive: bool,
    ) -> BrowserResult<()> {
        if connection.provider_id.is_managed() {
            return Ok(());
        }
        let remote = self
            .registry
            .get(connection.provider_id)?
            .list_profiles(connection)?
            .into_iter()
            .find(|r| r.id == record.binding.profile_id)
            .ok_or_else(|| {
                BrowserError::new("profile_missing", "官方环境不可见，请核对账户和权限")
            })?;
        let saved = record.provider_config.get("identity");
        let current = remote.provider_config.get("identity");
        if saved.zip(current).is_some_and(|(a, b)| a != b) {
            return Err(BrowserError::new(
                "scope_mismatch",
                "环境身份已变化，已阻止操作",
            ));
        }
        let identity_present = |value: Option<&Value>| {
            value
                .and_then(Value::as_object)
                .is_some_and(|fields| !fields.is_empty())
        };
        if destructive && (!identity_present(saved) || !identity_present(current)) {
            return Err(BrowserError::new(
                "scope_mismatch",
                "缺少环境身份信息，请在官方应用操作，或重新接入环境",
            ));
        }
        Ok(())
    }
    fn validate_capabilities(&self, record: &WindowRecord, editing: bool) -> BrowserResult<()> {
        let capabilities = self
            .registry
            .get(record.binding.provider_id)?
            .capabilities();
        if (editing && !capabilities.update) || (!editing && !capabilities.create) {
            return Err(BrowserError::unsupported(
                "此浏览器当前不支持在工作台中修改这些配置，请在官方应用中操作",
            ));
        }
        if (record.proxy_mode == ProxyMode::Manual && !capabilities.manual_proxy)
            || (record.proxy_mode == ProxyMode::Plugin && !capabilities.proxy_plugin)
            || (record.settings.fingerprint_seed.is_some() && !capabilities.fingerprint_seed)
            || (record.kernel_version.is_some()
                && record.binding.provider_id.is_managed()
                && !capabilities.kernel_selection)
            || (record.settings.geoip
                && record.proxy_mode != ProxyMode::Provider
                && !capabilities.geoip)
        {
            return Err(BrowserError::unsupported(
                "所选浏览器接入暂不支持此配置，请调整后重试",
            ));
        }
        Ok(())
    }
    pub fn create(&self, input: CreateWindowInput) -> BrowserResult<BrowserWindow> {
        self.create_with_source(input, "profile")
    }
    /// The source is durable operation metadata. Reusing an operation id from
    /// a different API route is a conflict, never a silent replay.
    pub(crate) fn create_with_source(
        &self,
        input: CreateWindowInput,
        source: &str,
    ) -> BrowserResult<BrowserWindow> {
        let notify_connection_id = input.connection_id.clone();
        let result = self.create_with_source_inner(input, source);
        if result.is_ok()
            || result
                .as_ref()
                .is_err_and(|err| err.code == "operation_uncertain")
        {
            self.notify_workspace_changed(&notify_connection_id);
        }
        result
    }
    fn create_with_source_inner(
        &self,
        mut input: CreateWindowInput,
        source: &str,
    ) -> BrowserResult<BrowserWindow> {
        let _guard = self.hold(&format!("operation:{}", input.operation_id))?;
        let _binding_guard = self.hold(&format!("bindings:{}", input.connection_id))?;
        let original_input_value = serde_json::to_value(&input).map_err(failure)?;
        if let Some(mut op) = self.operations.get(&input.operation_id)? {
            if op.payload["input"] != original_input_value {
                let operation_id = input.operation_id.clone();
                self.normalize_inline_proxy(
                    input.proxy_mode,
                    &mut input.proxy,
                    &mut input.proxy_id,
                    Some(&operation_id),
                )?;
            }
            let input_value = serde_json::to_value(&input).map_err(failure)?;
            let existing_source = op
                .payload
                .get("source")
                .and_then(Value::as_str)
                .unwrap_or("profile");
            if op.kind != "create"
                || existing_source != source
                || op.connection_id != input.connection_id
                || op.payload["input"] != input_value && op.payload["input"] != original_input_value
            {
                return Err(BrowserError::new(
                    "operation_conflict",
                    "同一创建操作的配置已改变",
                ));
            }
            if op.phase == "committed" {
                let record = self.store.get(&op.window_id).map_err(failure)?;
                let connection = self.connections.get(&op.connection_id)?;
                let state = self
                    .observe_states(&connection, std::slice::from_ref(&record))
                    .ok()
                    .and_then(|states| states.get(&record.binding.profile_id).copied())
                    .unwrap_or(WindowState::Unknown);
                return self.summary(record, state);
            }
            if op.phase == "cancelled" {
                return Err(BrowserError::new(
                    "operation_cancelled",
                    "此操作已由人工结束，请重新创建窗口",
                ));
            }
            let connection = self.connection(&op.connection_id, true)?;
            let _window_guard = self.hold(&op.window_id)?;
            if op.phase == "failed" {
                // A known rejection can be retried with the original UUID and draft.
                return self.execute_create(&connection, &mut op);
            }
            return self.reconcile_operation(&mut op)?.ok_or_else(uncertain);
        }
        let operation_id = input.operation_id.clone();
        self.normalize_inline_proxy(
            input.proxy_mode,
            &mut input.proxy,
            &mut input.proxy_id,
            Some(&operation_id),
        )?;
        let input_value = serde_json::to_value(&input).map_err(failure)?;
        let connection = self.connection(&input.connection_id, true)?;
        if input.temporary
            && (source != "temporary" || connection.provider_id != BrowserProviderId::ShardBrowser)
        {
            return Err(BrowserError::new(
                "invalid_config",
                "临时 Profile 只能通过 ShardBrowser 的临时创建入口生成",
            ));
        }
        self.validate_group(&connection.id, input.group_id.as_deref())?;
        let builtin = connection.provider_id.is_managed();
        if builtin {
            self.require_laboratory_license()?;
        }
        let owns_kernel = builtin || connection.provider_id == BrowserProviderId::BitBrowser;
        let id = uuid::Uuid::new_v4().to_string();
        let mut settings = input.settings.clone();
        let (legacy_color, legacy_pinned, legacy_tags) =
            extract_legacy_shardbrowser_meta(settings.shardbrowser.as_ref());
        if connection.provider_id != BrowserProviderId::ShardBrowser
            && settings
                .shardbrowser
                .as_ref()
                .is_some_and(is_metadata_only_shardbrowser_carrier)
        {
            settings.shardbrowser = None;
        }
        let color = match input.color.as_deref() {
            Some(raw) => normalize_color_input(raw)?,
            None => match legacy_color.as_deref() {
                Some(raw) => normalize_color_input(raw)?,
                None => None,
            },
        };
        let pinned = input.pinned.or(legacy_pinned).unwrap_or(false);
        let tag_ids = match input.tag_ids.clone().or(legacy_tags) {
            Some(ids) => {
                let unique = self.normalize_tag_ids_input(&connection.id, ids)?;
                (!unique.is_empty()).then_some(unique)
            }
            None => None,
        };
        let supports_extensions = match connection.provider_id {
            BrowserProviderId::ShardBrowser | BrowserProviderId::CloakBrowser => true,
            BrowserProviderId::AliasMode => settings.alias_engine.as_deref() != Some("firefox"),
            _ => false,
        };
        if connection.provider_id == BrowserProviderId::ShardBrowser {
            sync_shardbrowser_meta_fields(&mut settings.shardbrowser, color.as_deref(), pinned);
        }
        let has_explicit_extensions = input.extension_ids.is_some()
            || (connection.provider_id == BrowserProviderId::ShardBrowser
                && settings
                    .shardbrowser
                    .as_ref()
                    .and_then(|value| value.pointer("/_meta/extensions"))
                    .is_some());
        let extension_ids = if supports_extensions {
            let mut resolved = match input.extension_ids.as_ref() {
                Some(ids) => super::shardbrowser_extensions::validate_id_list(ids)?,
                None if connection.provider_id == BrowserProviderId::ShardBrowser => settings
                    .shardbrowser
                    .as_ref()
                    .map(super::shardbrowser_extensions::validate_config_shape)
                    .transpose()?
                    .unwrap_or_default(),
                None => Vec::new(),
            };
            if source != "profile" || !has_explicit_extensions {
                let auto_ids = super::shardbrowser_extensions::auto_extensions_for_profile(
                    self,
                    &connection.id,
                    input.group_id.as_deref(),
                    true,
                )?;
                super::shardbrowser_extensions::merge_extension_ids(&mut resolved, &auto_ids);
            }
            if !resolved.is_empty() {
                super::shardbrowser_extensions::validate_ids_exist(
                    &self.store.database_path(),
                    &resolved,
                )?;
            }
            if connection.provider_id == BrowserProviderId::ShardBrowser
                && let Some(config) = settings.shardbrowser.as_mut()
            {
                super::shardbrowser_extensions::set_shard_config_extensions(config, &resolved);
            }
            (!resolved.is_empty()).then_some(resolved)
        } else {
            if input
                .extension_ids
                .as_ref()
                .is_some_and(|ids| !ids.is_empty())
            {
                return Err(BrowserError::new(
                    "invalid_config",
                    "当前浏览器引擎不支持受管 Chrome 扩展库",
                ));
            }
            None
        };
        if settings.fingerprint_seed.is_some() && !builtin
            || input.kernel_version.is_some() && !owns_kernel
        {
            return Err(BrowserError::unsupported(
                "此接入的内核和指纹由官方浏览器管理",
            ));
        }
        if builtin && settings.fingerprint_seed.is_none() {
            settings.fingerprint_seed = Some(random_fingerprint_seed());
        }
        if connection.provider_id == BrowserProviderId::CloakBrowser
            && settings
                .fingerprint_seed
                .is_some_and(|seed| !valid_cloak_seed(seed))
        {
            return Err(BrowserError::new(
                "invalid_config",
                "CloakBrowser 指纹种子应为 10000 至 99999 的整数",
            ));
        }
        if builtin && input.proxy_mode == ProxyMode::Provider {
            return Err(BrowserError::new(
                "invalid_config",
                if connection.provider_id == BrowserProviderId::BitBrowser {
                    "新建环境需要明确代理来源"
                } else {
                    "内置浏览器需要明确代理来源"
                },
            ));
        }
        let record = WindowRecord {
            schema_version: 2,
            protected: false,
            temporary: input.temporary,
            id: id.clone(),
            name: input.name.trim().into(),
            color,
            pinned,
            tag_ids,
            extension_ids,
            binding: BrowserBinding {
                provider_id: connection.provider_id,
                connection_id: connection.id.clone(),
                profile_id: if builtin { id.clone() } else { String::new() },
            },
            binary_path: None,
            kernel_version: input.kernel_version.clone(),
            proxy: input.proxy.clone(),
            proxy_id: input.proxy_id.clone(),
            proxy_plugin: input.proxy_plugin.clone(),
            proxy_endpoint: input.proxy_endpoint,
            proxy_mode: input.proxy_mode,
            settings,
            origin: WindowOrigin::Created,
            provider_config: json!({}),
            created_at: now_seconds(),
            last_opened_at: None,
            sort_order: self.sequence()?,
        };
        validate_draft(&record).map_err(failure)?;
        self.validate_capabilities(&record, false)?;
        let mut op = self.operations.prepare(
            &input.operation_id,
            &id,
            &connection.id,
            "create",
            json!({"input":input_value,"record":record,"groupId":input.group_id,"source":source}),
        )?;
        let _window_guard = self.hold(&op.window_id)?;
        self.execute_create(&connection, &mut op)
    }
    /// Read the exact input retained by a durable create operation so an API
    /// retry can replay it without rerolling a fingerprint or name.
    pub(crate) fn existing_create_input(
        &self,
        operation_id: &str,
        source: &str,
    ) -> BrowserResult<Option<CreateWindowInput>> {
        let Some(op) = self.operations.get(operation_id)? else {
            return Ok(None);
        };
        let existing_source = op
            .payload
            .get("source")
            .and_then(Value::as_str)
            .unwrap_or("profile");
        if op.kind != "create" || existing_source != source {
            return Err(BrowserError::new(
                "operation_conflict",
                "此操作标识已用于另一种创建请求",
            ));
        }
        serde_json::from_value(op.payload["input"].clone())
            .map(Some)
            .map_err(|_| uncertain())
    }
    fn execute_create(
        &self,
        connection: &BrowserConnection,
        op: &mut BrowserOperation,
    ) -> BrowserResult<BrowserWindow> {
        let mut record: WindowRecord =
            serde_json::from_value(op.payload["record"].clone()).map_err(failure)?;
        self.validate_capabilities(&record, false)?;
        if let Some(id) = record.proxy_id.as_deref() {
            ProxyLibrary::new(self.store.database_path()).get(id)?;
        }
        let mut transient = match self.transient(&record) {
            Ok(record) => record,
            Err(error) => {
                self.operations
                    .phase(op, "failed", Some(error.message.clone()))?;
                return Err(error);
            }
        };
        if connection.provider_id == BrowserProviderId::BitBrowser
            && let Some(folder_id) = op.payload["groupId"].as_str()
            && let Ok(group_store) = super::group_store::GroupStore::new(self.store.database_path())
            && let Ok(Some(folder)) = group_store.get_for_connection(&connection.id, folder_id)
        {
            let remote_gid = match folder.provider_group_id {
                Some(gid) => Some(gid),
                None => self
                    .registry
                    .get(connection.provider_id)?
                    .create_group(connection, &folder.name)
                    .ok()
                    .inspect(|created| {
                        let _ = group_store.set_provider_group_id(
                            &connection.id,
                            folder_id,
                            Some(&created.id),
                        );
                    })
                    .map(|created| created.id),
            };
            if let Some(gid) = remote_gid
                && let Some(object) = transient.provider_config.as_object_mut()
            {
                object.insert("targetGroupId".into(), Value::String(gid));
            }
        }
        self.operations.phase(op, "submitted", None)?;
        match self
            .registry
            .get(connection.provider_id)?
            .create_profile(connection, &transient, &op.id)
        {
            Ok(created) => {
                record.binding.profile_id = created.profile_id;
                record.binary_path = created.binary_path;
                record.kernel_version = created.kernel_version;
                record.provider_config = created.provider_config;
                if connection.provider_id.is_managed() {
                    record
                        .provider_config
                        .as_object_mut()
                        .ok_or_else(|| failure("创建结果缺少浏览器配置"))?
                        .remove("binaryPath");
                }
                op.payload["record"] = serde_json::to_value(&record).map_err(failure)?;
                self.operations.phase(op, "confirmed", None)?;
                self.commit_create(op, record)
            }
            Err(error) => {
                let phase = if known_rejection(&error) {
                    "failed"
                } else {
                    "uncertain"
                };
                self.operations
                    .phase(op, phase, Some(error.message.clone()))?;
                Err(error)
            }
        }
    }
    fn commit_create(
        &self,
        op: &mut BrowserOperation,
        record: WindowRecord,
    ) -> BrowserResult<BrowserWindow> {
        let group = op.payload["groupId"].as_str();
        if let Some(existing) = self
            .store
            .list()
            .map_err(failure)?
            .into_iter()
            .find(|existing| existing.id == record.id)
        {
            if existing != record {
                return Err(BrowserError::new(
                    "operation_conflict",
                    "窗口已有不同配置，请检查待处理操作",
                ));
            }
        } else {
            self.store
                .insert_confirmed(&record, group)
                .map_err(failure)?;
        }
        let connection = self.connections.get(&record.binding.connection_id)?;
        let state = self
            .observe_states(&connection, std::slice::from_ref(&record))
            .ok()
            .and_then(|states| states.get(&record.binding.profile_id).copied())
            .unwrap_or(WindowState::Unknown);
        self.observations.set(&record.id, state, false)?;
        self.operations.phase(op, "committed", None)?;
        self.summary(record, state)
    }
    fn stopped(&self, connection: &BrowserConnection, record: &WindowRecord) -> BrowserResult<()> {
        let states = self.observe_states(connection, std::slice::from_ref(record))?;
        if states.get(&record.binding.profile_id) != Some(&WindowState::Stopped) {
            return Err(BrowserError::new(
                "profile_busy",
                "请先确认窗口已停止，再修改或删除环境",
            ));
        }
        Ok(())
    }
    pub fn update(&self, input: UpdateWindowInput) -> BrowserResult<()> {
        let id = input.id.clone();
        let (connection_id, result) = {
            let _guard = self.hold(&id)?;
            let connection_id = self
                .store
                .get(&id)
                .ok()
                .map(|record| record.binding.connection_id);
            let result = self.update_window_held(input);
            (connection_id, result)
        };
        if let Some(connection_id) = connection_id.as_deref()
            && (result.is_ok()
                || result
                    .as_ref()
                    .is_err_and(|err| err.code == "operation_uncertain"))
        {
            self.notify_workspace_changed(connection_id);
        }
        result
    }

    fn update_window_held(&self, mut input: UpdateWindowInput) -> BrowserResult<()> {
        self.require_active_profile(&input.id)?;
        if self.operations.window_pending(&input.id)? {
            return Err(uncertain());
        }
        self.normalize_inline_proxy(
            input.proxy_mode,
            &mut input.proxy,
            &mut input.proxy_id,
            None,
        )?;
        let stored = self.store.get(&input.id).map_err(failure)?;
        self.require_laboratory_for(stored.binding.provider_id)?;
        let unlocked = if stored.protected {
            Some(self.require_unlocked(&input.id)?)
        } else {
            None
        };
        let mut previous = unlocked
            .as_ref()
            .map(|entry| entry.record.clone())
            .unwrap_or_else(|| stored.clone());
        if unlocked.is_none() {
            self.normalize_saved_proxy(&mut previous)?;
        }
        self.validate_group(&previous.binding.connection_id, input.group_id.as_deref())?;
        let previous_camoufox_gpu = previous
            .settings
            .camoufox
            .as_ref()
            .map(|c| (c.webgl_vendor.as_deref(), c.webgl_renderer.as_deref()));
        let input_camoufox_gpu = input
            .settings
            .camoufox
            .as_ref()
            .map(|c| (c.webgl_vendor.as_deref(), c.webgl_renderer.as_deref()));
        let previous_alias_identity = previous.settings.aliasmode.as_ref().map(|c| {
            (
                c.native_fingerprint,
                c.gpu_mode.as_deref(),
                c.gpu_anchor.as_deref(),
                c.webgl_vendor.as_deref(),
                c.webgl_renderer.as_deref(),
            )
        });
        let input_alias_identity = input.settings.aliasmode.as_ref().map(|c| {
            (
                c.native_fingerprint,
                c.gpu_mode.as_deref(),
                c.gpu_anchor.as_deref(),
                c.webgl_vendor.as_deref(),
                c.webgl_renderer.as_deref(),
            )
        });
        if previous.settings.fingerprint_seed != input.settings.fingerprint_seed
            || previous.settings.alias_engine != input.settings.alias_engine
            || previous.settings.operating_system != input.settings.operating_system
            || previous.settings.cpu_cores != input.settings.cpu_cores
            || (previous.binding.provider_id == BrowserProviderId::Camoufox
                && previous_camoufox_gpu != input_camoufox_gpu)
            || (previous.binding.provider_id == BrowserProviderId::AliasMode
                && previous_alias_identity != input_alias_identity)
        {
            return Err(BrowserError::new(
                "invalid_config",
                "已创建窗口的浏览器身份不能修改",
            ));
        }
        let (input_legacy_color, input_legacy_pinned, input_legacy_tags) =
            extract_legacy_shardbrowser_meta(input.settings.shardbrowser.as_ref());
        if previous.binding.provider_id != BrowserProviderId::ShardBrowser
            && input
                .settings
                .shardbrowser
                .as_ref()
                .is_some_and(is_metadata_only_shardbrowser_carrier)
        {
            input.settings.shardbrowser = None;
        }
        let color = match input.color.as_deref() {
            Some(raw) => normalize_color_input(raw)?,
            None => {
                if let Some(raw) = input_legacy_color.as_deref() {
                    normalize_color_input(raw)?
                } else if previous.binding.provider_id == BrowserProviderId::ShardBrowser
                    && input.settings.shardbrowser.is_some()
                    && previous.color.is_none()
                    && previous
                        .settings
                        .shardbrowser
                        .as_ref()
                        .and_then(|value| value.pointer("/_meta/color"))
                        .is_some()
                {
                    None
                } else {
                    previous.effective_color()
                }
            }
        };
        let pinned = input
            .pinned
            .or(if previous.pinned {
                None
            } else {
                input_legacy_pinned
            })
            .unwrap_or_else(|| previous.effective_pinned());
        let previous_live_tags = self.profile_tag_ids(&previous)?;
        let tag_ids = if let Some(ids) = input.tag_ids {
            let unique = self.normalize_tag_ids_input(&previous.binding.connection_id, ids)?;
            if unique.is_empty() && previous.tag_ids.is_none() && previous_live_tags.is_empty() {
                None
            } else {
                Some(unique)
            }
        } else if let Some(ids) = input_legacy_tags {
            let unique = self.normalize_tag_ids_input(&previous.binding.connection_id, ids)?;
            if unique.is_empty() && previous.tag_ids.is_none() && previous_live_tags.is_empty() {
                None
            } else {
                Some(unique)
            }
        } else if previous_live_tags.is_empty() && previous.tag_ids.is_none() {
            None
        } else {
            Some(previous_live_tags)
        };
        if previous.binding.provider_id == BrowserProviderId::ShardBrowser {
            sync_shardbrowser_meta_fields(
                &mut input.settings.shardbrowser,
                color.as_deref(),
                pinned,
            );
        }
        let supports_extensions = previous.supports_chromium_extensions();
        let extension_ids = if let Some(ids) = input.extension_ids {
            let normalized = super::shardbrowser_extensions::validate_id_list(&ids)?;
            if !normalized.is_empty() && !supports_extensions {
                return Err(BrowserError::new(
                    "invalid_config",
                    "当前浏览器引擎不支持受管 Chrome 扩展库",
                ));
            }
            if !normalized.is_empty() {
                super::shardbrowser_extensions::validate_ids_exist(
                    &self.store.database_path(),
                    &normalized,
                )?;
            }
            if previous.binding.provider_id == BrowserProviderId::ShardBrowser
                && let Some(config) = input.settings.shardbrowser.as_mut()
            {
                super::shardbrowser_extensions::set_shard_config_extensions(config, &normalized);
            }
            (!normalized.is_empty()).then_some(normalized)
        } else if previous.binding.provider_id == BrowserProviderId::ShardBrowser
            && input
                .settings
                .shardbrowser
                .as_ref()
                .and_then(|value| value.pointer("/_meta/extensions"))
                .is_some()
        {
            let normalized = input
                .settings
                .shardbrowser
                .as_ref()
                .map(super::shardbrowser_extensions::validate_config_shape)
                .transpose()?
                .unwrap_or_default();
            if !normalized.is_empty() {
                super::shardbrowser_extensions::validate_ids_exist(
                    &self.store.database_path(),
                    &normalized,
                )?;
            }
            (!normalized.is_empty()).then_some(normalized)
        } else {
            let preserved = previous.effective_extension_ids();
            if previous.binding.provider_id == BrowserProviderId::ShardBrowser
                && let Some(config) = input.settings.shardbrowser.as_mut()
            {
                super::shardbrowser_extensions::set_shard_config_extensions(config, &preserved);
            }
            (!preserved.is_empty()).then_some(preserved)
        };
        let mut updated = previous.clone();
        updated.name = input.name.trim().into();
        updated.color = color;
        updated.pinned = pinned;
        updated.tag_ids = tag_ids;
        updated.extension_ids = extension_ids;
        updated.proxy = input.proxy;
        updated.proxy_id = input.proxy_id;
        updated.proxy_plugin = input.proxy_plugin;
        updated.proxy_endpoint = input.proxy_endpoint;
        updated.proxy_mode = input.proxy_mode;
        updated.settings = input.settings;
        validate_draft(&updated).map_err(failure)?;
        // Resolve library bindings even for metadata-only saves so a missing proxy blocks saving.
        let library_transient = if updated.proxy_id.is_some() {
            Some(self.transient(&updated)?)
        } else {
            None
        };
        let remote_changed = previous.name != updated.name
            || previous.proxy != updated.proxy
            || previous.proxy_id != updated.proxy_id
            || previous.proxy_plugin != updated.proxy_plugin
            || previous.proxy_endpoint != updated.proxy_endpoint
            || previous.proxy_mode != updated.proxy_mode
            || previous.settings.geoip != updated.settings.geoip
            || previous.settings.timezone != updated.settings.timezone
            || previous.settings.locale != updated.settings.locale
            || previous.settings.viewport != updated.settings.viewport
            || previous.kernel_version != updated.kernel_version
            || (previous.binding.provider_id == BrowserProviderId::ShardBrowser
                && previous.settings.shardbrowser != updated.settings.shardbrowser)
            || previous.settings.bitbrowser != updated.settings.bitbrowser
            || previous.settings.cloakbrowser != updated.settings.cloakbrowser
            || previous.settings.camoufox != updated.settings.camoufox
            || previous.settings.aliasmode != updated.settings.aliasmode
            || previous.settings.extra_launch_args != updated.settings.extra_launch_args
            || previous.effective_extension_ids() != updated.effective_extension_ids()
            || previous.settings.start_url != updated.settings.start_url;
        if !remote_changed {
            self.sync_remote_folder_assignment_for_record(&mut updated, input.group_id.as_deref())?;
            return self.save_updated_record(
                &updated,
                input.group_id.as_deref(),
                unlocked.as_ref(),
            );
        }
        let connection = self.connection(&previous.binding.connection_id, true)?;
        if connection.provider_id == BrowserProviderId::ShardBrowser {
            let states = self.observe_states(&connection, std::slice::from_ref(&previous))?;
            if !matches!(
                states.get(&previous.binding.profile_id),
                Some(WindowState::Stopped | WindowState::Running)
            ) {
                return Err(BrowserError::new(
                    "profile_busy",
                    "请等待窗口完成启动或停止后再修改配置",
                ));
            }
        } else {
            self.stopped(&connection, &previous)?;
        }
        self.check_external(&connection, &previous, true)?;
        self.validate_capabilities(&updated, true)?;
        let proxy_source_changed = previous.proxy_mode != updated.proxy_mode
            || previous.proxy != updated.proxy
            || previous.proxy_id != updated.proxy_id
            || previous.proxy_plugin != updated.proxy_plugin
            || previous.proxy_endpoint != updated.proxy_endpoint;
        let transient = if let Some(transient) = library_transient {
            transient
        } else if proxy_source_changed {
            self.transient(&updated)?
        } else {
            updated.clone()
        };
        let provider = self.registry.get(connection.provider_id)?;
        let evidence = provider.prepare_update_evidence(&previous, &transient)?;
        let operation_previous = if unlocked.is_some() {
            super::profile_vault::stub_of(&previous)
        } else {
            previous.clone()
        };
        let operation_updated = if unlocked.is_some() {
            super::profile_vault::stub_of(&updated)
        } else {
            updated.clone()
        };
        let mut op = self.operations.prepare(
            &uuid::Uuid::new_v4().to_string(),
            &updated.id,
            &connection.id,
            "update",
            json!({"previous":operation_previous,"record":operation_updated,"groupId":input.group_id,"updateEvidence":evidence}),
        )?;
        self.operations.phase(&mut op, "submitted", None)?;
        match provider.update_profile(&connection, &previous, &transient) {
            Ok(()) => {
                self.sync_remote_folder_assignment_for_record(
                    &mut updated,
                    input.group_id.as_deref(),
                )?;
                self.operations.phase(&mut op, "confirmed", None)?;
                if let Some(unlocked) = unlocked.as_ref() {
                    let sealed = super::profile_vault::seal_record(
                        &updated,
                        &unlocked.key,
                        &unlocked.password,
                    )?;
                    self.store
                        .save_protected(&updated, &sealed, input.group_id.as_deref())
                        .map_err(failure)?;
                    if let Ok(mut cache) = self.unlocked_profiles.lock()
                        && let Some(cached) = cache.get_mut(&updated.id)
                    {
                        cached.record = updated.clone();
                    }
                } else {
                    self.store
                        .save_confirmed(&updated, input.group_id.as_deref())
                        .map_err(failure)?;
                }
                self.operations.phase(&mut op, "committed", None)
            }
            Err(error) => {
                self.operations.phase(
                    &mut op,
                    if known_rejection(&error) {
                        "failed"
                    } else {
                        "uncertain"
                    },
                    Some(error.message.clone()),
                )?;
                Err(error)
            }
        }
    }
    pub fn update_note(&self, id: &str, note: &str) -> BrowserResult<String> {
        let _guard = self.hold(id)?;
        self.require_active_profile(id)?;
        if self.operations.window_pending(id)? {
            return Err(uncertain());
        }
        let stored = self.store.get(id).map_err(failure)?;
        if stored.protected {
            let note = note.trim();
            if note.chars().count() > 120 {
                return Err(BrowserError::new("invalid_config", "备注最多 120 个字符"));
            }
            let unlocked = self.require_unlocked(id)?;
            let mut record = unlocked.record.clone();
            record.settings.note = note.into();
            let group = self.store.group_id(id).map_err(failure)?;
            self.save_updated_record(&record, group.as_deref(), Some(&unlocked))?;
            return Ok(note.into());
        }
        self.store.update_note(id, note).map_err(failure)
    }

    pub fn protect_profile(&self, id: &str, password: &str) -> BrowserResult<BrowserWindow> {
        let _guard = self.hold(id)?;
        self.require_active_profile(id)?;
        if self.operations.window_pending(id)? {
            return Err(uncertain());
        }
        let mut record = self.store.get(id).map_err(failure)?;
        if record.protected {
            return Err(BrowserError::new(
                "invalid_config",
                "此 Profile 已经设置密码",
            ));
        }
        if record.temporary {
            return Err(BrowserError::unsupported(
                "临时 Profile 会在关闭时删除，不能设置密码",
            ));
        }
        self.normalize_saved_proxy(&mut record)?;
        let connection = self.connection(&record.binding.connection_id, true)?;
        self.stopped(&connection, &record)?;
        let data_dir = self.local_profile_dir(&record)?;
        let sealed_data = self.vault.protect_data(id, &data_dir)?;
        let sealed = match super::profile_vault::seal_record(&record, &sealed_data.key, password) {
            Ok(value) => value,
            Err(error) => {
                self.vault.rollback_protect(id, sealed_data, &data_dir);
                return Err(error);
            }
        };
        let group = self.store.group_id(id).map_err(failure)?;
        if let Err(error) = self
            .store
            .save_protected(&record, &sealed, group.as_deref())
        {
            self.vault.rollback_protect(id, sealed_data, &data_dir);
            return Err(failure(error));
        }
        self.vault.finalize_protect(sealed_data);
        self.forget_unlocked(id)?;
        let stub = self.store.get(id).map_err(failure)?;
        self.summary(stub, WindowState::Stopped)
    }

    pub fn unlock_profile_view(&self, id: &str, password: &str) -> BrowserResult<BrowserWindow> {
        let _guard = self.hold(id)?;
        self.require_active_profile(id)?;
        let unlocked = self.unlock_profile(id, password)?;
        let connection = self.connection(&unlocked.record.binding.connection_id, false)?;
        let state = self
            .observe_states(&connection, std::slice::from_ref(&unlocked.record))
            .ok()
            .and_then(|states| states.get(&unlocked.record.binding.profile_id).copied())
            .unwrap_or(WindowState::Stopped);
        self.summary(unlocked.record, state)
    }

    pub fn seal_profile(&self, id: &str) -> BrowserResult<BrowserWindow> {
        let _guard = self.hold(id)?;
        self.require_active_profile(id)?;
        let record = self.store.get(id).map_err(failure)?;
        if !record.protected {
            return Err(BrowserError::new("invalid_config", "此 Profile 未设置密码"));
        }
        let data_dir = self.local_profile_dir(&record)?;
        if !data_dir.exists() {
            self.forget_unlocked(id)?;
            return self.summary(record, WindowState::Stopped);
        }
        let unlocked = self.require_unlocked(id)?;
        let connection = self.connection(&unlocked.record.binding.connection_id, true)?;
        let states = self.observe_states(&connection, std::slice::from_ref(&unlocked.record))?;
        if states.get(&unlocked.record.binding.profile_id) == Some(&WindowState::Running) {
            return self.summary(unlocked.record, WindowState::Running);
        }
        if states.get(&unlocked.record.binding.profile_id) != Some(&WindowState::Stopped) {
            return Err(BrowserError::new(
                "profile_busy",
                "请先确认窗口已停止，再修改或删除环境",
            ));
        }
        self.vault.seal_data(id, &data_dir, &unlocked.key)?;
        self.forget_unlocked(id)?;
        self.summary(record, WindowState::Stopped)
    }

    pub fn unprotect_profile(&self, id: &str, password: &str) -> BrowserResult<BrowserWindow> {
        let _guard = self.hold(id)?;
        self.require_active_profile(id)?;
        if self.operations.window_pending(id)? {
            return Err(uncertain());
        }
        let unlocked = self.unlock_profile(id, password)?;
        let connection = self.connection(&unlocked.record.binding.connection_id, true)?;
        self.stopped(&connection, &unlocked.record)?;
        let data_dir = self.local_profile_dir(&unlocked.record)?;
        let group = self.store.group_id(id).map_err(failure)?;
        if let Err(error) = self
            .store
            .unprotect_record(&unlocked.record, group.as_deref())
        {
            let _ = self.vault.seal_data(id, &data_dir, &unlocked.key);
            self.forget_unlocked(id)?;
            return Err(failure(error));
        }
        self.forget_unlocked(id)?;
        self.vault.remove_data(id);
        let record = self.store.get(id).map_err(failure)?;
        self.summary(record, WindowState::Stopped)
    }

    pub fn change_profile_password(
        &self,
        id: &str,
        old_password: &str,
        new_password: &str,
    ) -> BrowserResult<()> {
        let _guard = self.hold(id)?;
        self.require_active_profile(id)?;
        let record = self.store.get(id).map_err(failure)?;
        if !record.protected {
            return Err(BrowserError::new("invalid_config", "此 Profile 未设置密码"));
        }
        let sealed = self
            .store
            .sealed_record(id)
            .map_err(failure)?
            .ok_or_else(|| BrowserError::new("invalid_config", "Profile 密码记录缺失"))?;
        let (mut full, key) = super::profile_vault::open_record(&sealed, old_password, id)?;
        if record.binary_path.is_some()
            && super::window_store::same_managed_binary_binding(
                &record.binary_path,
                &full.binary_path,
            )
        {
            full.binary_path = record.binary_path.clone();
        }
        full.pinned = record.effective_pinned();
        let _ = self.store.sync_live_tags_into_record(&mut full);
        let sealed = super::profile_vault::seal_record(&full, &key, new_password)?;
        self.store.replace_secret(id, &sealed).map_err(failure)?;
        if let Ok(mut unlocked) = self.unlocked_profiles.lock()
            && let Some(cached) = unlocked.get_mut(id)
        {
            cached.record = full;
            cached.key = key;
            cached.password = new_password.into();
        }
        Ok(())
    }
    fn resolve_or_create_remote_folder_id(
        &self,
        connection: &BrowserConnection,
        folder_id: &str,
    ) -> BrowserResult<String> {
        let group_store =
            super::group_store::GroupStore::new(self.store.database_path()).map_err(failure)?;
        let folder = group_store
            .get_for_connection(&connection.id, folder_id)
            .map_err(super::group_store::folder_error)?
            .ok_or_else(|| BrowserError::new("invalid_config", "所选文件夹不存在"))?;
        if let Some(gid) = folder.provider_group_id {
            return Ok(gid);
        }
        let created = self
            .registry
            .get(connection.provider_id)?
            .create_group(connection, &folder.name)?;
        group_store
            .set_provider_group_id(&connection.id, folder_id, Some(&created.id))
            .map_err(super::group_store::folder_error)?;
        Ok(created.id)
    }
    fn sync_remote_folder_assignment_for_record(
        &self,
        record: &mut WindowRecord,
        next_group: Option<&str>,
    ) -> BrowserResult<()> {
        let provider = self.registry.get(record.binding.provider_id)?;
        if !provider.supports_remote_groups() {
            return Ok(());
        }
        let previous_group = self.store.group_id(&record.id).map_err(failure)?;
        if previous_group.as_deref() == next_group {
            return Ok(());
        }
        match next_group {
            Some(folder_id) => {
                let active = self.connection(&record.binding.connection_id, true)?;
                let remote_gid = self.resolve_or_create_remote_folder_id(&active, folder_id)?;
                provider.assign_profiles_group(
                    &active,
                    std::slice::from_ref(&record.binding.profile_id),
                    &remote_gid,
                )?;
                if let Some(obj) = record.provider_config.as_object_mut() {
                    obj.remove("ungroupedRemoteGroupId");
                    if let Some(raw) = obj.get_mut("raw").and_then(Value::as_object_mut) {
                        raw.insert("groupId".into(), Value::String(remote_gid));
                    }
                }
            }
            None => {
                let current_rgid = record
                    .provider_config
                    .pointer("/raw/groupId")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
                if let (Some(rgid), Some(obj)) =
                    (current_rgid, record.provider_config.as_object_mut())
                {
                    obj.insert("ungroupedRemoteGroupId".into(), Value::String(rgid));
                }
            }
        }
        Ok(())
    }
    pub fn move_group(&self, input: MoveWindowsGroupInput) -> BrowserResult<MoveWindowsGroupInput> {
        let result = {
            if input.ids.is_empty()
                || input.ids.iter().collect::<HashSet<_>>().len() != input.ids.len()
            {
                return Err(BrowserError::new("invalid_config", "请选择不重复的窗口"));
            }
            let connection = self.connections.get(&input.connection_id)?;
            let provider = self.registry.get(connection.provider_id)?;
            let mut guards = Vec::with_capacity(input.ids.len());
            let mut records = Vec::with_capacity(input.ids.len());
            for id in &input.ids {
                guards.push(self.hold(id)?);
                self.require_active_profile(id)?;
                if self.operations.window_pending(id)? {
                    return Err(uncertain());
                }
                let record = self.store.get(id).map_err(failure)?;
                if record.binding.connection_id != input.connection_id {
                    return Err(BrowserError::new(
                        "scope_mismatch",
                        "所选窗口不属于当前浏览器接入",
                    ));
                }
                records.push(record);
            }
            if provider.supports_remote_groups() {
                match input.group_id.as_deref() {
                    Some(folder_id) => {
                        let active = self.connection(&input.connection_id, true)?;
                        let remote_gid =
                            self.resolve_or_create_remote_folder_id(&active, folder_id)?;
                        let remote_profile_ids: Vec<String> = records
                            .iter()
                            .map(|r| r.binding.profile_id.clone())
                            .collect();
                        provider.assign_profiles_group(
                            &active,
                            &remote_profile_ids,
                            &remote_gid,
                        )?;
                        for record in &records {
                            self.store
                                .set_remote_group_and_ungrouped(&record.id, Some(&remote_gid), None)
                                .map_err(failure)?;
                        }
                    }
                    None => {
                        for record in &records {
                            let rgid = record
                                .provider_config
                                .pointer("/raw/groupId")
                                .and_then(Value::as_str)
                                .filter(|s| !s.is_empty());
                            self.store
                                .set_ungrouped_remote_group(&record.id, rgid)
                                .map_err(failure)?;
                        }
                    }
                }
            }
            self.store
                .assign_group_for_connection(
                    &input.connection_id,
                    connection.provider_id,
                    &input.ids,
                    input.group_id.as_deref(),
                )
                .map_err(failure)?;
            if connection.provider_id.supports_chromium_extensions()
                && let Some(folder_id) = input.group_id.as_deref()
            {
                super::shardbrowser_extensions::apply_folder_extensions_on_move(
                    self,
                    &input.connection_id,
                    folder_id,
                    &input.ids,
                )?;
            }
            input
        };
        self.notify_workspace_changed(&result.connection_id);
        Ok(result)
    }
    pub(crate) fn delete_window(&self, id: &str, delete_environment: bool) -> BrowserResult<()> {
        let (connection_id, result) = {
            let _guard = self.hold(id)?;
            self.require_active_profile(id)?;
            let connection_id = self
                .store
                .get(id)
                .ok()
                .map(|record| record.binding.connection_id);
            let result = self.delete_window_held(id, delete_environment);
            (connection_id, result)
        };
        if result.is_ok() {
            super::companion_bridge::revoke_profile(id);
        }
        if let Some(connection_id) = connection_id.as_deref()
            && (result.is_ok()
                || result
                    .as_ref()
                    .is_err_and(|err| err.code == "operation_uncertain"))
        {
            self.notify_workspace_changed(connection_id);
        }
        result
    }

    pub(crate) fn delete_trashed_profile(
        &self,
        connection_id: &str,
        id: &str,
    ) -> BrowserResult<()> {
        let _guard = self.hold(id)?;
        super::workbench_trash::require_trashed(&self.store.database_path(), connection_id, id)?;
        self.delete_window_held(id, true)
    }

    /// The caller owns the Profile guard and has checked active/Trash membership.
    fn delete_window_held(&self, id: &str, delete_environment: bool) -> BrowserResult<()> {
        if self.operations.window_pending(id)? {
            return Err(uncertain());
        }
        let mut record = self.store.get(id).map_err(failure)?;
        self.normalize_saved_proxy(&mut record)?;
        let connection = self.connections.get(&record.binding.connection_id)?;
        if delete_environment {
            self.connection(&connection.id, true)?;
            if !self
                .registry
                .get(connection.provider_id)?
                .capabilities()
                .delete_environment
            {
                return Err(BrowserError::unsupported("此浏览器不支持删除环境"));
            }
            self.stopped(&connection, &record)?;
            self.check_external(&connection, &record, true)?;
        } else if record.binding.provider_id.is_managed() {
            return Err(BrowserError::unsupported("内置窗口请使用删除浏览器环境"));
        }
        let binding_plugins = self
            .plugin_host
            .as_ref()
            .map(|host| host.window_binding_plugins())
            .transpose()
            .map_err(|error| BrowserError::new("plugin_cleanup_failed", error.message()))?
            .unwrap_or_default();
        let mut op = self.operations.prepare(
            &uuid::Uuid::new_v4().to_string(),
            id,
            &connection.id,
            "delete",
            json!({"record":record,"deleteEnvironment":delete_environment,"bindingPlugins":binding_plugins}),
        )?;
        self.execute_delete(&connection, &record, &mut op)
    }
    fn execute_delete(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        op: &mut BrowserOperation,
    ) -> BrowserResult<()> {
        let delete_environment = op.payload["deleteEnvironment"]
            .as_bool()
            .ok_or_else(|| failure("删除操作数据损坏"))?;
        if delete_environment && !record.protected {
            self.operations.phase(op, "submitted", None)?;
            if let Err(error) = self
                .registry
                .get(connection.provider_id)?
                .delete_profile(connection, record)
            {
                self.operations.phase(
                    op,
                    if known_rejection(&error) {
                        "failed"
                    } else {
                        "uncertain"
                    },
                    Some(error.message.clone()),
                )?;
                return Err(error);
            }
        } else if delete_environment {
            self.operations.phase(op, "submitted", None)?;
            if let Ok(directory) = self.local_profile_dir(record) {
                let _ = std::fs::remove_dir_all(directory);
            }
            self.vault.remove_data(&record.id);
        }
        self.operations.phase(op, "confirmed", None)?;
        self.finish_delete(op, record)
    }
    fn finish_delete(&self, op: &mut BrowserOperation, record: &WindowRecord) -> BrowserResult<()> {
        let targets: Vec<String> =
            serde_json::from_value(op.payload["bindingPlugins"].clone()).map_err(failure)?;
        if !targets.is_empty() {
            let host = self.plugin_host.as_ref().ok_or_else(|| {
                BrowserError::new("plugin_cleanup_failed", "请恢复插件宿主后重新检查删除操作")
            })?;
            if let Err(error) = host.detach_window_bindings(&record.id, &targets) {
                self.operations.phase(
                    op,
                    "confirmed",
                    Some("浏览器操作已完成，等待清理插件中的窗口关联".into()),
                )?;
                return Err(BrowserError::new("plugin_cleanup_failed", error.message()));
            }
        }
        if self
            .store
            .list()
            .map_err(failure)?
            .iter()
            .any(|window| window.id == record.id)
        {
            self.store.delete(&record.id).map_err(failure)?;
            self.store.delete_secret(&record.id).map_err(failure)?;
            self.vault.remove_data(&record.id);
        }
        self.forget_unlocked(&record.id)?;
        self.observations.delete(&record.id)?;
        self.release_snapshot(&record.id)?;
        self.operations.phase(op, "committed", None)
    }
    fn release_snapshot(&self, id: &str) -> BrowserResult<()> {
        let mut state = self.state.lock().map_err(failure)?;
        if let Some(active) = state.scheduler.status(id).cloned() {
            state
                .scheduler
                .release(&active.snapshot)
                .map_err(|_| busy())?;
        }
        Ok(())
    }
    fn accept_session(
        &self,
        record: &WindowRecord,
        actual: WindowState,
        owned: bool,
    ) -> BrowserResult<()> {
        let mut state = self.state.lock().map_err(failure)?;
        match actual {
            WindowState::Running => Self::retain_running(&mut state, record)?,
            WindowState::Stopped => {
                if let Some(active) = state.scheduler.status(&record.id).cloned() {
                    state
                        .scheduler
                        .release(&active.snapshot)
                        .map_err(|_| busy())?;
                }
            }
            _ => {
                if let Some(active) = state.scheduler.status(&record.id).cloned() {
                    state
                        .scheduler
                        .uncertain(&active.snapshot)
                        .map_err(|_| busy())?;
                }
            }
        }
        self.observations
            .set(&record.id, actual, owned && actual != WindowState::Stopped)?;
        state.advance(&record.id)
    }
    fn mark_start_uncertain(
        &self,
        op: &mut BrowserOperation,
        snapshot: &super::scheduler::LaunchSnapshot,
        message: String,
    ) -> BrowserResult<()> {
        self.state
            .lock()
            .map_err(failure)?
            .scheduler
            .uncertain(snapshot)
            .map_err(|_| busy())?;
        self.operations.phase(op, "uncertain", Some(message))?;
        self.observations
            .set(&op.window_id, WindowState::Unknown, true)
    }
    #[cfg(test)]
    pub(crate) fn start_window(&self, id: &str) -> BrowserResult<()> {
        self.start_window_with_password(id, None, true)
    }
    pub(crate) fn cancel_launch(&self, id: &str) -> BrowserResult<()> {
        self.launch_cancellations.cancel(id)
    }
    #[cfg(test)]
    pub(crate) fn start_window_with_password(
        &self,
        id: &str,
        password: Option<&str>,
        confirm_direct: bool,
    ) -> BrowserResult<()> {
        self.start_window_with_password_options(id, password, false, confirm_direct)
    }
    pub(crate) fn start_window_with_password_options(
        &self,
        id: &str,
        password: Option<&str>,
        headless: bool,
        confirm_direct: bool,
    ) -> BrowserResult<()> {
        self.start_window_with_automation_options(id, password, headless, headless, confirm_direct)
    }
    pub(crate) fn start_window_with_automation_options(
        &self,
        id: &str,
        password: Option<&str>,
        headless: bool,
        automation: bool,
        confirm_direct: bool,
    ) -> BrowserResult<()> {
        let (connection_id, result) = {
            let _guard = self.hold(id)?;
            let stored = self.store.get(id).map_err(failure)?;
            let connection_id = stored.binding.connection_id.clone();
            let record = if stored.protected {
                let unlocked = match self.unlocked(id)? {
                    Some(unlocked) => unlocked,
                    None => {
                        let password = password.ok_or_else(|| {
                            BrowserError::new("password_required", "请输入此 Profile 的密码")
                        })?;
                        self.unlock_profile(id, password)?
                    }
                };
                let directory = self.local_profile_dir(&unlocked.record)?;
                self.vault.unseal_data(id, &directory, &unlocked.key)?;
                unlocked.record
            } else {
                stored
            };
            let result = self.start_window_held_with_mode(
                id,
                record,
                None,
                headless,
                automation || headless,
                confirm_direct,
            );
            (connection_id, result)
        };
        if result.is_ok()
            || result
                .as_ref()
                .is_err_and(|err| err.code == "operation_uncertain")
        {
            self.notify_workspace_changed(&connection_id);
        }
        result
    }
    pub(crate) fn start_window_synced(
        &self,
        id: &str,
        group: &str,
        confirm_direct: bool,
    ) -> BrowserResult<()> {
        let _guard = self.hold(id)?;
        let record = self.store.get(id).map_err(failure)?;
        if record.protected {
            return Err(BrowserError::unsupported(
                "密码保护的 Profile 暂不支持同步组启动",
            ));
        }
        self.start_window_held_with_mode(id, record, Some(group), false, true, confirm_direct)
    }
    pub(crate) fn start_synced_group(
        &self,
        ids: &[String],
        group: &str,
        confirm_direct: bool,
        expected_connection_id: Option<&str>,
    ) -> BrowserResult<String> {
        crate::core::automation::sync_bus::validate_group_name(group)?;
        if ids.len() < 2 {
            return Err(BrowserError::new(
                "invalid_config",
                "同步组至少需要两个 Profile",
            ));
        }
        let records = ids
            .iter()
            .map(|id| self.store.get(id).map_err(failure))
            .collect::<BrowserResult<Vec<_>>>()?;
        if records.iter().any(|record| record.protected) {
            return Err(BrowserError::unsupported(
                "密码保护的 Profile 暂不支持同步组启动",
            ));
        }
        let connection_id = records[0].binding.connection_id.clone();
        if records
            .iter()
            .any(|record| record.binding.connection_id != connection_id)
        {
            return Err(BrowserError::new(
                "invalid_config",
                "一个同步组只能包含同一 Workspace 内的 Profile",
            ));
        }
        if let Some(expected) = expected_connection_id.filter(|value| !value.trim().is_empty())
            && expected != connection_id
        {
            return Err(BrowserError::new(
                "scope_mismatch",
                "所选 Profile 不属于当前 Workspace",
            ));
        }
        let connection = self.connection(&connection_id, true)?;
        self.require_laboratory_for(connection.provider_id)?;
        let provider = self.registry.get(connection.provider_id)?;
        provider.validate_sync_group(&connection, &records)?;
        let observed = self.observe_states(&connection, &records)?;
        if records
            .iter()
            .any(|record| observed.get(&record.binding.profile_id) != Some(&WindowState::Stopped))
        {
            return Err(BrowserError::new(
                "invalid_config",
                "同步启动前请先停止组内所有 Profile",
            ));
        }
        let mut failures = Vec::new();
        for record in &records {
            if let Err(error) = self.start_window_synced(&record.id, group, confirm_direct) {
                failures.push(format!("{}: {}", record.name, error.message));
            }
        }
        if failures.len() == records.len() {
            return Err(BrowserError::new(
                "unavailable",
                format!("同步组未能启动任何 Profile：{}", failures.join("；")),
            ));
        }
        if !failures.is_empty() {
            eprintln!(
                "[raccoon] sync group '{group}' started with {} failure(s): {}",
                failures.len(),
                failures.join("; ")
            );
        }
        Ok(connection_id)
    }
    /// The Agent gateway must first acquire its durable resources and local lease.
    pub fn start_agent_window(
        &self,
        id: &str,
        owner: &str,
        confirm_direct: bool,
    ) -> BrowserResult<()> {
        let _guard = self.hold_agent(id, Some(owner))?;
        let record = self.store.get(id).map_err(failure)?;
        if record.protected {
            return Err(BrowserError::new(
                "password_required",
                "Agent 不能启动密码保护的 Profile",
            ));
        }
        self.start_window_held_with_mode(id, record, None, false, true, confirm_direct)
    }
    fn start_window_held_with_mode(
        &self,
        id: &str,
        mut record: WindowRecord,
        sync_group: Option<&str>,
        headless: bool,
        automation: bool,
        confirm_direct: bool,
    ) -> BrowserResult<()> {
        self.require_active_profile(id)?;
        let cancel = self.launch_cancellations.begin(id);
        if self.operations.window_pending(id)? {
            return Err(uncertain());
        }
        let stored = self.store.get(id).map_err(failure)?;
        if !record.protected {
            self.normalize_saved_proxy(&mut record)?;
        }
        let connection = self.connection(&record.binding.connection_id, true)?;
        self.require_laboratory_for(connection.provider_id)?;
        if headless
            && !matches!(
                connection.provider_id,
                BrowserProviderId::ShardBrowser
                    | BrowserProviderId::CloakBrowser
                    | BrowserProviderId::BitBrowser
            )
        {
            return Err(BrowserError::unsupported(
                "无头启动当前仅支持 ShardBrowser、CloakBrowser 与比特浏览器 Profile",
            ));
        }
        self.check_external(&connection, &record, false)?;
        let observed = self.observe_states(&connection, std::slice::from_ref(&record))?;
        match observed.get(&record.binding.profile_id) {
            Some(WindowState::Running) => {
                let owned = self.observations.get(id)?.is_some_and(|o| o.nexus_started);
                self.accept_session(&record, WindowState::Running, owned)?;
                return Ok(());
            }
            Some(WindowState::Stopped) => {}
            _ => {
                return Err(BrowserError::new(
                    "unavailable",
                    "无法确认环境已停止，请刷新后重试",
                ));
            }
        }
        if connection.provider_id == BrowserProviderId::ShardBrowser
            && record.proxy_mode == ProxyMode::Direct
            && !confirm_direct
        {
            return Err(BrowserError::new(
                "direct_confirmation_required",
                "直连启动需要显式确认；请配置代理或传递 confirmDirect=true",
            ));
        }
        let capabilities = self.registry.get(connection.provider_id)?.capabilities();
        if (record.proxy_mode == ProxyMode::Plugin && !capabilities.proxy_plugin)
            || (record.proxy_mode == ProxyMode::Manual && !capabilities.manual_proxy)
        {
            return Err(BrowserError::unsupported("此接入不支持所选代理来源"));
        }
        cancel.check()?;
        self.release_snapshot(id)?;
        let (binding, proxy) = self.proxy(&record)?;
        cancel.check()?;
        let mut op = self.operations.prepare(
            &uuid::Uuid::new_v4().to_string(),
            id,
            &connection.id,
            "start",
            json!({"record":stored}),
        )?;
        let snapshot = self
            .state
            .lock()
            .map_err(failure)?
            .scheduler
            .reserve(LaunchRequest {
                window_id: id.into(),
                binding: record.binding.clone(),
                proxy: binding,
            })
            .map_err(|_| busy())?;
        if let Err(error) = self.operations.phase(&mut op, "submitted", None) {
            self.release_snapshot(id)?;
            return Err(error);
        }
        let provider = self.registry.get(connection.provider_id)?;
        let result = provider.start_profile_with_mode(
            &connection,
            &record,
            &proxy,
            sync_group,
            headless,
            automation || headless || sync_group.is_some(),
            &|| cancel.check().is_err(),
        );
        if let Err(error) = result {
            let observed = self
                .observe_states(&connection, std::slice::from_ref(&record))
                .ok()
                .and_then(|states| states.get(&record.binding.profile_id).copied())
                .unwrap_or(WindowState::Unknown);
            if error.code == "launch_cancelled" && observed == WindowState::Stopped {
                self.operations
                    .phase(&mut op, "cancelled", Some(error.message.clone()))?;
                self.accept_session(&record, WindowState::Stopped, false)?;
                return Err(error);
            }
            if known_rejection(&error)
                || (connection.provider_id.is_managed() && observed == WindowState::Stopped)
            {
                self.operations
                    .phase(&mut op, "failed", Some(error.message.clone()))?;
                self.accept_session(&record, observed, false)?;
            } else {
                self.mark_start_uncertain(&mut op, &snapshot, error.message.clone())?;
            }
            return Err(error);
        }
        let running = self
            .observe_states(&connection, std::slice::from_ref(&record))
            .ok()
            .is_some_and(|states| {
                states.get(&record.binding.profile_id) == Some(&WindowState::Running)
            });
        if !running {
            self.mark_start_uncertain(&mut op, &snapshot, "等待浏览器确认启动".into())?;
            return Err(uncertain());
        }
        self.operations.phase(&mut op, "confirmed", None)?;
        self.state
            .lock()
            .map_err(failure)?
            .scheduler
            .confirm_running(&snapshot)
            .map_err(|_| busy())?;
        self.observations.set(id, WindowState::Running, true)?;
        self.store.mark_opened(id).map_err(failure)?;
        self.operations.phase(&mut op, "committed", None)?;
        Ok(())
    }
    pub fn stop(&self, id: &str) -> BrowserResult<()> {
        self.stop_with_password(id, None)
    }
    pub fn stop_with_password(&self, id: &str, password: Option<&str>) -> BrowserResult<()> {
        let (connection_id, result) = {
            let _guard = self.hold(id)?;
            let stored = self.store.get(id).map_err(failure)?;
            let connection_id = stored.binding.connection_id.clone();
            let result = if stored.protected {
                let record = match self.unlocked(id)? {
                    Some(unlocked) => unlocked,
                    None => {
                        let password = password.ok_or_else(|| {
                            BrowserError::new(
                                "password_required",
                                "请输入此 Profile 的密码以重新密封数据",
                            )
                        })?;
                        self.unlock_profile(id, password)?
                    }
                };
                self.stop_window_held(id, record.record.clone())
                    .and_then(|()| {
                        let directory = self.local_profile_dir(&record.record)?;
                        self.vault.seal_data(id, &directory, &record.key)?;
                        self.forget_unlocked(id)
                    })
            } else {
                self.stop_window_held(id, stored)
            };
            (connection_id, result)
        };
        if result.is_ok() {
            super::companion_bridge::revoke_profile(id);
        }
        if result.is_ok()
            || result
                .as_ref()
                .is_err_and(|err| err.code == "operation_uncertain")
        {
            self.notify_workspace_changed(&connection_id);
        }
        result
    }

    fn cleanup_cloakbrowser_session(&self, id: &str) -> BrowserResult<()> {
        let _guard = self.hold(id)?;
        let record = self.store.get(id).map_err(failure)?;
        let connection = self.connection(&record.binding.connection_id, false)?;
        self.builtin.recover_session(&connection, &record)?;
        self.accept_session(&record, WindowState::Stopped, false)?;
        for mut operation in self.operations.list(Some(&connection.id))? {
            if operation.window_id != id {
                continue;
            }
            match operation.kind.as_str() {
                "start" if operation.phase == "confirmed" => {
                    self.store.mark_opened(id).map_err(failure)?;
                    self.operations.phase(&mut operation, "committed", None)?;
                }
                "start" => self.operations.phase(
                    &mut operation,
                    "failed",
                    Some("已结束未完成的 CloakBrowser 会话".into()),
                )?,
                "stop" => self.operations.phase(&mut operation, "committed", None)?,
                _ => {}
            }
        }
        Ok(())
    }

    fn cloakbrowser_sessions(&self) -> BrowserResult<Vec<LocalSession>> {
        let connection = self.connection(BUILTIN_CONNECTION_ID, false)?;
        let records: Vec<_> = self
            .store
            .list()
            .map_err(failure)?
            .into_iter()
            .filter(|record| record.binding.connection_id == connection.id)
            .collect();
        self.builtin.local_diagnostics(&connection, &records)
    }

    fn stop_window_held(&self, id: &str, mut record: WindowRecord) -> BrowserResult<()> {
        if self.operations.window_pending(id)? {
            return Err(uncertain());
        }
        if !record.protected {
            self.normalize_saved_proxy(&mut record)?;
        }
        let stored = self.store.get(id).map_err(failure)?;
        let connection = self.connection(&record.binding.connection_id, true)?;
        self.check_external(&connection, &record, false)?;
        let states = self.observe_states(&connection, std::slice::from_ref(&record))?;
        if states.get(&record.binding.profile_id) == Some(&WindowState::Stopped) {
            self.accept_session(&record, WindowState::Stopped, false)?;
            if record.temporary {
                self.delete_window_held(id, true)?;
            }
            return Ok(());
        }
        let mut op = self.operations.prepare(
            &uuid::Uuid::new_v4().to_string(),
            id,
            &connection.id,
            "stop",
            json!({"record":stored}),
        )?;
        self.operations.phase(&mut op, "submitted", None)?;
        {
            let mut state = self.state.lock().map_err(failure)?;
            if let Some(active) = state.scheduler.status(id).cloned() {
                state
                    .scheduler
                    .begin_stop(&active.snapshot)
                    .map_err(|_| busy())?;
            }
        }
        let result = self
            .registry
            .get(connection.provider_id)?
            .stop_profile(&connection, &record);
        if let Err(error) = result {
            if known_rejection(&error) {
                self.operations
                    .phase(&mut op, "failed", Some(error.message.clone()))?;
                let actual = self
                    .observe_states(&connection, std::slice::from_ref(&record))
                    .ok()
                    .and_then(|states| states.get(&record.binding.profile_id).copied())
                    .unwrap_or(WindowState::Unknown);
                let owned = self.observations.get(id)?.is_some_and(|o| o.nexus_started);
                self.accept_session(&record, actual, owned)?;
                return Err(error);
            }
            self.operations
                .phase(&mut op, "uncertain", Some(error.message.clone()))?;
            return Err(error);
        }
        let stopped = self
            .observe_states(&connection, std::slice::from_ref(&record))
            .ok()
            .is_some_and(|states| {
                states.get(&record.binding.profile_id) == Some(&WindowState::Stopped)
            });
        if !stopped {
            self.operations
                .phase(&mut op, "uncertain", Some("等待浏览器确认停止".into()))?;
            return Err(uncertain());
        }
        self.operations.phase(&mut op, "confirmed", None)?;
        self.accept_session(&record, WindowState::Stopped, false)?;
        self.operations.phase(&mut op, "committed", None)?;
        if record.temporary {
            self.delete_window_held(id, true)?;
        }
        Ok(())
    }
    pub fn attach(&self, connection_id: &str, ids: &[String]) -> BrowserResult<Vec<BrowserWindow>> {
        let result = {
            let _guard = self.hold(&format!("bindings:{connection_id}"))?;
            if self
                .operations
                .list(Some(connection_id))?
                .iter()
                .any(|op| op.kind == "create")
            {
                return Err(BrowserError::new(
                    "operation_uncertain",
                    "此接入有尚未保存的创建结果，请先处理待核对操作后再接入已有环境",
                ));
            }
            let connection = self.connection(connection_id, true)?;
            let provider = self.registry.get(connection.provider_id)?;
            if !provider.capabilities().attach {
                return Err(BrowserError::unsupported("此浏览器不提供已有环境接入"));
            }
            let remote = provider.list_profiles(&connection)?;
            let mut folder_by_remote_gid: HashMap<String, String> = HashMap::new();
            if provider.supports_remote_groups()
                && let Ok(group_store) =
                    super::group_store::GroupStore::new(self.store.database_path())
                && let Ok(remote_groups) = provider.list_groups(&connection)
                && let Ok(reconciled) =
                    group_store.reconcile_remote_groups(connection_id, &remote_groups)
            {
                for group in reconciled {
                    if let Some(rgid) = group.provider_group_id {
                        folder_by_remote_gid.insert(rgid, group.id);
                    }
                }
            }
            let mut result = Vec::new();
            for id in ids {
                let profile = remote
                    .iter()
                    .find(|r| r.id == *id)
                    .ok_or_else(|| BrowserError::new("profile_missing", "所选环境不存在"))?;
                let target_folder = profile
                    .provider_config
                    .pointer("/raw/groupId")
                    .and_then(Value::as_str)
                    .and_then(|gid| folder_by_remote_gid.get(gid))
                    .map(String::as_str);
                if let Some(existing) = self.store.list().map_err(failure)?.into_iter().find(|r| {
                    r.binding.connection_id == connection_id && r.binding.profile_id == *id
                }) {
                    let _window_guard = self.hold(&existing.id)?;
                    self.require_active_profile(&existing.id)?;
                    if self.operations.window_pending(&existing.id)? {
                        return Err(uncertain());
                    }
                    let updated = self
                        .store
                        .refresh_external_metadata(&existing.id, profile)
                        .map_err(failure)?;
                    if let Some(folder_id) = target_folder
                        && updated
                            .provider_config
                            .get("ungroupedRemoteGroupId")
                            .is_none()
                    {
                        let _ = self.store.assign_group_for_connection(
                            connection_id,
                            connection.provider_id,
                            std::slice::from_ref(&updated.id),
                            Some(folder_id),
                        );
                    }
                    result.push(self.summary(updated, WindowState::Unknown)?);
                    continue;
                }
                let record = WindowRecord {
                    schema_version: 2,
                    protected: false,
                    temporary: false,
                    id: uuid::Uuid::new_v4().to_string(),
                    name: profile.name.clone(),
                    color: None,
                    pinned: false,
                    tag_ids: None,
                    extension_ids: None,
                    binding: BrowserBinding {
                        provider_id: connection.provider_id,
                        connection_id: connection_id.into(),
                        profile_id: id.clone(),
                    },
                    binary_path: None,
                    kernel_version: profile.kernel_version.clone(),
                    proxy: None,
                    proxy_id: None,
                    proxy_plugin: None,
                    proxy_endpoint: None,
                    proxy_mode: ProxyMode::Provider,
                    settings: WindowSettings::default(),
                    origin: WindowOrigin::Attached,
                    provider_config: profile.provider_config.clone(),
                    created_at: now_seconds(),
                    last_opened_at: None,
                    sort_order: self.sequence()?,
                };
                self.store.insert(&record, target_folder).map_err(failure)?;
                result.push(self.summary(record, WindowState::Unknown)?);
            }
            result
        };
        if !result.is_empty() {
            self.notify_workspace_changed(connection_id);
        }
        Ok(result)
    }
    pub fn sync_all_external_profiles(
        &self,
        connection_id: &str,
    ) -> BrowserResult<Vec<BrowserWindow>> {
        let connection = self.connection(connection_id, true)?;
        let provider = self.registry.get(connection.provider_id)?;
        if !provider.capabilities().attach {
            return Err(BrowserError::unsupported("此浏览器不提供已有环境同步"));
        }
        let remote = provider.list_profiles(&connection)?;
        if let Ok(group_store) = super::group_store::GroupStore::new(self.store.database_path()) {
            let _ =
                self.sync_remote_groups_and_memberships(&group_store, connection_id, Some(&remote));
        }
        let attached_remote_ids: HashSet<String> = self
            .store
            .list_with_groups(Some(connection_id))
            .map_err(failure)?
            .into_iter()
            .map(|(record, _)| record.binding.profile_id)
            .collect();
        let unattached_ids: Vec<String> = remote
            .into_iter()
            .filter(|profile| !attached_remote_ids.contains(&profile.id))
            .map(|profile| profile.id)
            .collect();
        if unattached_ids.is_empty() {
            self.notify_workspace_changed(connection_id);
            return Ok(Vec::new());
        }
        self.attach(connection_id, &unattached_ids)
    }
    pub fn bitbrowser_clear_cookies(&self, connection_id: &str, id: &str) -> BrowserResult<()> {
        self.with_profile_access(id, || {
            let record = self.store.get(id).map_err(failure)?;
            if record.binding.connection_id != connection_id {
                return Err(BrowserError::new(
                    "scope_mismatch",
                    "Profile 不属于当前 Workspace",
                ));
            }
            if record.binding.provider_id != BrowserProviderId::BitBrowser {
                return Err(BrowserError::unsupported(
                    "清理 Cookie 接口当前仅支持比特浏览器 Profile",
                ));
            }
            let connection = self.connection(connection_id, true)?;
            self.bitbrowser.clear_cookies(&connection, &record)
        })
    }
    pub fn bitbrowser_arrange_windows(
        &self,
        connection_id: &str,
        ids: Option<&[String]>,
        mode: &str,
    ) -> BrowserResult<usize> {
        let connection = self.connection(connection_id, true)?;
        if connection.provider_id != BrowserProviderId::BitBrowser {
            return Err(BrowserError::unsupported(
                "窗口排列接口当前仅支持比特浏览器",
            ));
        }
        let Some(ids) = ids.filter(|list| !list.is_empty()) else {
            return self.bitbrowser.arrange_windows(&connection, &[], mode);
        };
        if ids.iter().collect::<HashSet<_>>().len() != ids.len() {
            return Err(BrowserError::new(
                "invalid_config",
                "请选择不重复的 Profile",
            ));
        }
        let mut records = Vec::with_capacity(ids.len());
        for id in ids {
            self.require_active_profile(id)?;
            let record = self.store.get(id).map_err(failure)?;
            if record.binding.connection_id != connection_id {
                return Err(BrowserError::new(
                    "scope_mismatch",
                    "所选 Profile 不属于当前 Workspace",
                ));
            }
            records.push(record);
        }
        self.bitbrowser.arrange_windows(&connection, &records, mode)
    }
    pub fn bitbrowser_reset_closing(&self, id: &str) -> BrowserResult<()> {
        let connection_id = {
            let _guard = self.hold(id)?;
            self.require_active_profile(id)?;
            let record = self.store.get(id).map_err(failure)?;
            if record.binding.provider_id != BrowserProviderId::BitBrowser {
                return Err(BrowserError::unsupported(
                    "重置异常关闭状态当前仅支持比特浏览器 Profile",
                ));
            }
            let operations = self.operations.list(Some(&record.binding.connection_id))?;
            if operations
                .iter()
                .any(|op| op.window_id == id && !matches!(op.kind.as_str(), "start" | "stop"))
            {
                return Err(uncertain());
            }
            let connection = self.connection(&record.binding.connection_id, true)?;
            self.bitbrowser.reset_closing_state(&connection, &record)?;
            self.accept_session(&record, WindowState::Stopped, false)?;
            for mut operation in operations {
                if operation.window_id != id {
                    continue;
                }
                match operation.kind.as_str() {
                    "start" if operation.phase == "confirmed" => {
                        self.store.mark_opened(id).map_err(failure)?;
                        self.operations.phase(&mut operation, "committed", None)?;
                    }
                    "start" => self.operations.phase(
                        &mut operation,
                        "failed",
                        Some("已重置比特浏览器异常关闭状态".into()),
                    )?,
                    "stop" => self.operations.phase(&mut operation, "committed", None)?,
                    _ => {}
                }
            }
            connection.id
        };
        self.notify_workspace_changed(&connection_id);
        Ok(())
    }
    pub fn bitbrowser_clear_cache(
        &self,
        connection_id: &str,
        ids: &[String],
    ) -> BrowserResult<usize> {
        if ids.is_empty() || ids.iter().collect::<HashSet<_>>().len() != ids.len() {
            return Err(BrowserError::new(
                "invalid_config",
                "请选择不重复的 Profile 再清理缓存",
            ));
        }
        let connection = self.connection(connection_id, true)?;
        if connection.provider_id != BrowserProviderId::BitBrowser {
            return Err(BrowserError::unsupported(
                "清理缓存接口当前仅支持比特浏览器",
            ));
        }
        let mut guards = Vec::with_capacity(ids.len());
        let mut records = Vec::with_capacity(ids.len());
        for id in ids {
            guards.push(self.hold(id)?);
            self.require_active_profile(id)?;
            if self.operations.window_pending(id)? {
                return Err(uncertain());
            }
            let record = self.store.get(id).map_err(failure)?;
            if record.binding.connection_id != connection_id {
                return Err(BrowserError::new(
                    "scope_mismatch",
                    "所选 Profile 不属于当前 Workspace",
                ));
            }
            records.push(record);
        }
        self.bitbrowser.clear_cache(&connection, &records)
    }
    pub fn reconcile(&self, id: &str) -> BrowserResult<Option<BrowserWindow>> {
        let _operation_guard = self.hold(&format!("operation:{id}"))?;
        let mut op = self
            .operations
            .get(id)?
            .ok_or_else(|| BrowserError::new("operation_missing", "待处理操作不存在"))?;
        let _binding_guard = (op.kind == "create")
            .then(|| self.hold(&format!("bindings:{}", op.connection_id)))
            .transpose()?;
        let _window_guard = self.hold(&op.window_id)?;
        self.reconcile_operation(&mut op)
    }

    /// Reconcile an existing intent while retaining its automation reservation.
    /// This only dispatches the existing read/reconciliation path.
    pub(crate) fn reconcile_automation_operation(
        &self,
        connection_id: &str,
        operation_id: &str,
        owner: &str,
    ) -> BrowserResult<Option<BrowserWindow>> {
        let _operation_guard = self.hold(&format!("operation:{operation_id}"))?;
        let mut operation = self
            .operations
            .get(operation_id)?
            .ok_or_else(|| BrowserError::new("operation_missing", "待处理操作不存在"))?;
        if operation.connection_id != connection_id {
            return Err(BrowserError::new(
                "scope_mismatch",
                "待处理操作不属于此次自动化的 Workspace",
            ));
        }
        let _binding_guard = (operation.kind == "create")
            .then(|| self.hold(&format!("bindings:{connection_id}")))
            .transpose()?;
        let _profile_guard = self.hold_agent(&operation.window_id, Some(owner))?;
        self.reconcile_operation(&mut operation)
    }

    pub fn resolve_operation(
        &self,
        input: ResolveOperationInput,
    ) -> BrowserResult<Option<BrowserWindow>> {
        let (id, confirmed) = match &input {
            ResolveOperationInput::Associate { id, confirmed, .. }
            | ResolveOperationInput::Abandon { id, confirmed } => (id, *confirmed),
        };
        if !confirmed {
            return Err(BrowserError::new(
                "invalid_config",
                "请先核对官方应用中的操作结果并明确确认",
            ));
        }
        let _operation_guard = self.hold(&format!("operation:{id}"))?;
        let mut op = self
            .operations
            .get(id)?
            .ok_or_else(|| BrowserError::new("operation_missing", "待处理操作不存在"))?;
        if !matches!(op.phase.as_str(), "submitted" | "uncertain") {
            return Err(BrowserError::new(
                "operation_conflict",
                "操作状态已改变，请刷新后重新核对",
            ));
        }
        let _binding_guard = (op.kind == "create")
            .then(|| self.hold(&format!("bindings:{}", op.connection_id)))
            .transpose()?;
        let _window_guard = self.hold(&op.window_id)?;
        let saved_connection = self.connections.get(&op.connection_id)?;
        if matches!(&input, ResolveOperationInput::Abandon { .. })
            && op.kind == "create"
            && !saved_connection.provider_id.is_managed()
        {
            if self
                .store
                .list()
                .map_err(failure)?
                .iter()
                .any(|window| window.id == op.window_id)
            {
                return Err(BrowserError::new(
                    "operation_conflict",
                    "窗口已经保存，请重新核对本机提交结果",
                ));
            }
            let resolution = OperationResolution {
                action: "abandon".into(),
                provider_profile_id: None,
                observed_state: None,
                confirmed_at: now_seconds(),
            };
            self.operations.resolve(&mut op, resolution, "cancelled")?;
            return Ok(None);
        }
        let connection = self.connection(&op.connection_id, true)?;
        let provider = self.registry.get(connection.provider_id)?;
        let mut record: WindowRecord =
            serde_json::from_value(op.payload["record"].clone()).map_err(failure)?;
        match input {
            ResolveOperationInput::Associate {
                provider_profile_id,
                ..
            } => {
                if op.kind != "create" || !provider.capabilities().attach {
                    return Err(BrowserError::unsupported("此操作不支持关联已有环境"));
                }
                if self.store.list().map_err(failure)?.iter().any(|window| {
                    window.binding.connection_id == connection.id
                        && window.binding.profile_id == provider_profile_id
                        && window.id != op.window_id
                }) || self
                    .operations
                    .list(Some(&connection.id))?
                    .iter()
                    .any(|other| {
                        other.id != op.id
                            && other.kind == "create"
                            && other.payload["record"]["binding"]["profile_id"]
                                .as_str()
                                .is_some_and(|id| id == provider_profile_id)
                    })
                {
                    return Err(BrowserError::new(
                        "operation_conflict",
                        "所选环境已被其他窗口或待处理操作占用",
                    ));
                }
                let remote = provider
                    .list_profiles(&connection)?
                    .into_iter()
                    .find(|profile| profile.id == provider_profile_id)
                    .ok_or_else(|| BrowserError::new("profile_missing", "所选官方环境不可见"))?;
                if remote.provider_config["identity"]
                    .as_object()
                    .is_none_or(|identity| identity.is_empty())
                {
                    return Err(BrowserError::new(
                        "scope_mismatch",
                        "无法核对所选环境身份，请先在官方应用中检查账户和权限",
                    ));
                }
                record.binding.profile_id = remote.id;
                record.name = remote.name;
                record.kernel_version = remote.kernel_version;
                record.provider_config = remote.provider_config;
                record.origin = WindowOrigin::Attached;
                Self::inherit_provider_settings(&mut record);
                self.store
                    .validate_record(&record.id, &record)
                    .map_err(failure)?;
                op.payload["record"] = serde_json::to_value(&record).map_err(failure)?;
                let resolution = OperationResolution {
                    action: "associate".into(),
                    provider_profile_id: Some(record.binding.profile_id.clone()),
                    observed_state: None,
                    confirmed_at: now_seconds(),
                };
                self.operations.resolve(&mut op, resolution, "confirmed")?;
                self.commit_create(&mut op, record).map(Some)
            }
            ResolveOperationInput::Abandon { .. } => {
                if connection.provider_id.is_managed()
                    && !matches!(op.kind.as_str(), "start" | "stop")
                {
                    return Err(BrowserError::unsupported(
                        "此本机操作需要通过重新核对完成恢复",
                    ));
                }
                let remote = if !connection.provider_id.is_managed() {
                    let remote = provider
                        .list_profiles(&connection)?
                        .into_iter()
                        .find(|remote| remote.id == record.binding.profile_id);
                    if let Some(remote) = &remote {
                        if record.provider_config["identity"] != remote.provider_config["identity"]
                        {
                            return Err(BrowserError::new(
                                "scope_mismatch",
                                "官方环境身份已变化，无法结束此操作",
                            ));
                        }
                    } else if op.kind != "delete" {
                        return Err(BrowserError::new("profile_missing", "官方环境不可见"));
                    }
                    remote
                } else {
                    None
                };
                let actual = self
                    .observe_states(&connection, std::slice::from_ref(&record))?
                    .get(&record.binding.profile_id)
                    .copied()
                    .unwrap_or(WindowState::Unknown);
                if !(matches!(actual, WindowState::Stopped | WindowState::Running)
                    || op.kind == "delete" && actual == WindowState::Missing)
                {
                    return Err(uncertain());
                }
                let mut saved = self.store.get(&record.id).map_err(failure)?;
                if op.kind == "update" {
                    let remote = remote.ok_or_else(uncertain)?;
                    saved.name = remote.name;
                    saved.provider_config = remote.provider_config;
                    Self::inherit_provider_settings(&mut saved);
                    let group = self.store.group_id(&saved.id).map_err(failure)?;
                    self.store.save(&saved, group.as_deref()).map_err(failure)?;
                }
                let owned = self
                    .observations
                    .get(&saved.id)?
                    .is_some_and(|observation| observation.nexus_started);
                self.accept_session(&saved, actual, owned)?;
                let resolution = OperationResolution {
                    action: "abandon".into(),
                    provider_profile_id: Some(saved.binding.profile_id.clone()),
                    observed_state: Some(actual),
                    confirmed_at: now_seconds(),
                };
                self.operations.resolve(&mut op, resolution, "cancelled")?;
                self.summary(saved, actual).map(Some)
            }
        }
    }
    fn inherit_provider_settings(record: &mut WindowRecord) {
        record.proxy_mode = ProxyMode::Provider;
        record.proxy = None;
        record.proxy_id = None;
        record.proxy_plugin = None;
        record.proxy_endpoint = None;
        record.settings = WindowSettings {
            platform: record.settings.platform.clone(),
            note: record.settings.note.clone(),
            ..WindowSettings::default()
        };
    }
    fn reconcile_operation(
        &self,
        op: &mut BrowserOperation,
    ) -> BrowserResult<Option<BrowserWindow>> {
        if op.phase == "committed" {
            return self
                .store
                .list()
                .map_err(failure)?
                .into_iter()
                .find(|record| record.id == op.window_id)
                .map(|record| self.summary(record, WindowState::Unknown))
                .transpose();
        }
        if op.phase == "failed" {
            return Err(BrowserError::new(
                "operation_failed",
                "操作已被明确拒绝，请重新发起",
            ));
        }
        if op.phase == "cancelled" {
            return Err(BrowserError::new(
                "operation_cancelled",
                "此操作已由人工结束",
            ));
        }
        let mut record: WindowRecord =
            serde_json::from_value(op.payload["record"].clone()).map_err(failure)?;
        // Confirmed deletion only needs local cleanup, even when the vendor is offline.
        if op.kind == "delete" && op.phase == "confirmed" {
            self.finish_delete(op, &record)?;
            return Ok(None);
        }
        let connection = self.connection(&op.connection_id, true)?;
        let provider = self.registry.get(connection.provider_id)?;
        if op.kind == "create" {
            if op.phase == "prepared" {
                return self.execute_create(&connection, op).map(Some);
            }
            if op.phase == "confirmed" {
                return self.commit_create(op, record).map(Some);
            }
            let remote = provider
                .reconcile_create(&connection, &op.id)?
                .ok_or_else(uncertain)?;
            record.binding.profile_id = remote.id;
            record.kernel_version = remote.kernel_version;
            record.provider_config = remote.provider_config;
            if connection.provider_id.is_managed() {
                record.binary_path = Some(PathBuf::from(
                    record
                        .provider_config
                        .get("binaryPath")
                        .and_then(Value::as_str)
                        .ok_or_else(|| failure("创建恢复记录缺少内核绑定"))?,
                ));
                record
                    .provider_config
                    .as_object_mut()
                    .ok_or_else(|| failure("创建恢复记录无效"))?
                    .remove("binaryPath");
            }
            self.store
                .validate_record(&record.id, &record)
                .map_err(failure)?;
            op.payload["record"] = serde_json::to_value(&record).map_err(failure)?;
            self.operations.phase(op, "confirmed", None)?;
            return self.commit_create(op, record).map(Some);
        }
        if op.kind == "delete" {
            if op.phase == "prepared" {
                if op.payload["deleteEnvironment"].as_bool() == Some(true) {
                    self.stopped(&connection, &record)?;
                    self.check_external(&connection, &record, true)?;
                }
                self.execute_delete(&connection, &record, op)?;
                return Ok(None);
            }
            if op.payload["deleteEnvironment"].as_bool() != Some(false)
                && !provider.reconcile_delete(&connection, &record)?
            {
                return Err(uncertain());
            }
            self.operations.phase(op, "confirmed", None)?;
            self.finish_delete(op, &record)?;
            return Ok(None);
        }
        if op.kind == "update" {
            if op.phase == "prepared" {
                self.operations
                    .phase(op, "failed", Some("配置尚未提交，可以重新保存".into()))?;
                return self
                    .summary(
                        self.store.get(&record.id).map_err(failure)?,
                        WindowState::Unknown,
                    )
                    .map(Some);
            }
            if op.phase != "confirmed" {
                let previous: WindowRecord =
                    serde_json::from_value(op.payload["previous"].clone()).map_err(failure)?;
                self.check_external(&connection, &previous, true)?;
                let evidence: UpdateEvidence =
                    serde_json::from_value(op.payload["updateEvidence"].clone())
                        .map_err(failure)?;
                if !provider.reconcile_update(&connection, &previous, &record, &evidence)? {
                    return Err(BrowserError::new(
                        "operation_uncertain",
                        "配置结果尚未确认，请在官方应用核对配置后重新检查",
                    ));
                }
                self.operations.phase(op, "confirmed", None)?;
            }
            self.store
                .save_confirmed(&record, op.payload["groupId"].as_str())
                .map_err(failure)?;
            self.operations.phase(op, "committed", None)?;
            let state = self
                .observe_states(&connection, std::slice::from_ref(&record))
                .ok()
                .and_then(|states| states.get(&record.binding.profile_id).copied())
                .unwrap_or(WindowState::Stopped);
            return self.summary(record, state).map(Some);
        }
        if !matches!(op.kind.as_str(), "start" | "stop") {
            return Err(failure("浏览器操作类型无效"));
        }
        self.check_external(&connection, &record, false)?;
        let observed = self.observe_states(&connection, std::slice::from_ref(&record))?;
        let actual = observed
            .get(&record.binding.profile_id)
            .copied()
            .unwrap_or(WindowState::Unknown);
        let desired = if op.kind == "start" {
            WindowState::Running
        } else {
            WindowState::Stopped
        };
        if actual != desired {
            if op.phase == "prepared"
                || (op.kind == "start"
                    && connection.provider_id.is_managed()
                    && actual == WindowState::Stopped)
            {
                self.operations.phase(
                    op,
                    "failed",
                    Some("浏览器未执行此操作，可以重新发起".into()),
                )?;
                let owned = self
                    .observations
                    .get(&record.id)?
                    .is_some_and(|observation| observation.nexus_started);
                self.accept_session(&record, actual, owned)?;
                return self.summary(record, actual).map(Some);
            }
            return Err(uncertain());
        }
        self.accept_session(&record, desired, op.kind == "start")?;
        if op.kind == "start" {
            self.store.mark_opened(&record.id).map_err(failure)?;
        }
        self.operations.phase(op, "committed", None)?;
        self.summary(record, desired).map(Some)
    }
    pub(crate) fn lock_transfer(&self, ids: &[String]) -> Result<TransferGuard<'_>, String> {
        let mut state = self.state.lock().map_err(|_| "窗口状态不可用")?;
        if state.installing
            || state.busy.contains("connections")
            || ids.iter().any(|id| {
                state.busy.contains(id)
                    || state.agent_owners.contains_key(id)
                    || state.transfers.contains(id)
                    || state.recoveries.contains(id)
                    || state.scheduler.status(id).is_some()
            })
        {
            return Err("请先关闭窗口并等待已有操作完成".into());
        }
        for id in ids {
            if self
                .operations
                .window_pending(id)
                .map_err(|e| e.to_string())?
            {
                return Err("窗口有待确认操作".into());
            }
        }
        for id in ids {
            state.advance(id).map_err(|error| error.message)?;
        }
        state.transfers.extend(ids.iter().cloned());
        let guard = TransferGuard {
            service: self,
            ids: ids.to_vec(),
        };
        drop(state);
        // The reservation excludes lifecycle mutations while fresh provider facts are read.
        let records = self.store.list().map_err(|error| error.to_string())?;
        for record in records.iter().filter(|record| ids.contains(&record.id)) {
            let connection = self
                .connection(&record.binding.connection_id, true)
                .map_err(|error| error.message)?;
            self.stopped(&connection, record)
                .map_err(|error| error.message)?;
        }
        Ok(guard)
    }
    pub(crate) fn block_recovery(&self, ids: &[String]) -> Result<(), String> {
        self.state
            .lock()
            .map_err(|_| "窗口状态不可用")?
            .recoveries
            .extend(ids.iter().cloned());
        Ok(())
    }
    pub(crate) fn restore_imported(&self, records: &[WindowRecord]) -> Result<(), String> {
        for record in records {
            self.store
                .validate_record(&record.id, record)
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }
    pub(crate) fn lock_transfer_operation(self: &Arc<Self>) -> Result<AppOperationGuard, String> {
        let mut state = self.state.lock().map_err(|_| "窗口状态不可用")?;
        if state.installing {
            return Err("应用正在安装更新".into());
        }
        state.transfer_operations += 1;
        Ok(AppOperationGuard {
            service: self.clone(),
            install: false,
        })
    }
    pub(crate) fn lock_app_install(self: &Arc<Self>) -> Result<AppOperationGuard, &'static str> {
        let guard = {
            let mut state = self.state.lock().map_err(|_| "profiles_failed")?;
            if state.installing
                || !state.busy.is_empty()
                || !state.agent_owners.is_empty()
                || !state.transfers.is_empty()
                || !state.recoveries.is_empty()
                || state.transfer_operations > 0
                || state
                    .scheduler
                    .has_active_provider(BrowserProviderId::CloakBrowser)
                || state
                    .scheduler
                    .has_active_provider(BrowserProviderId::ShardBrowser)
                || state
                    .scheduler
                    .has_active_provider(BrowserProviderId::AliasMode)
                || state
                    .scheduler
                    .has_active_provider(BrowserProviderId::Camoufox)
                || !self
                    .operations
                    .list(None)
                    .map_err(|_| "profiles_failed")?
                    .is_empty()
            {
                return Err("running_windows");
            }
            state.installing = true;
            AppOperationGuard {
                service: self.clone(),
                install: true,
            }
        };
        let records = self.store.list().map_err(|_| "profiles_failed")?;
        let connections = self.connections.list().map_err(|_| "profiles_failed")?;
        for connection in connections {
            if !connection.provider_id.is_managed() {
                continue;
            }
            if connection.provider_id != BrowserProviderId::CloakBrowser && !connection.enabled {
                continue;
            }
            let selected: Vec<_> = records
                .iter()
                .filter(|r| r.binding.connection_id == connection.id)
                .cloned()
                .collect();
            if selected.is_empty() {
                continue;
            }
            let observed = if connection.enabled {
                self.observe_states(&connection, &selected)
                    .map_err(|_| "profiles_failed")?
            } else {
                self.registry
                    .get(connection.provider_id)
                    .map_err(|_| "profiles_failed")?
                    .observe_profiles(&connection, &selected)
                    .map_err(|_| "profiles_failed")?
                    .states
            };
            if selected.iter().any(|record| {
                observed.get(&record.binding.profile_id) != Some(&WindowState::Stopped)
            }) {
                return Err("running_windows");
            }
        }
        Ok(guard)
    }
}

fn pin_store_error(error: StoreError) -> BrowserError {
    match error {
        StoreError::ScopeMismatch => {
            BrowserError::new("scope_mismatch", "Profile 不属于当前 Workspace")
        }
        StoreError::CorruptWindow => BrowserError::new("profile_missing", "Profile 不存在"),
        StoreError::InvalidWindowId | StoreError::InvalidSettings => {
            BrowserError::new("invalid_config", error.to_string())
        }
        _ => failure(error),
    }
}

fn normalize_color_input(raw: &str) -> BrowserResult<Option<String>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let lower = trimmed.to_ascii_lowercase();
    if !valid_profile_color(&lower) {
        return Err(BrowserError::new(
            "invalid_config",
            "Profile 颜色格式无效，请使用 #rgb 或 #rrggbb",
        ));
    }
    Ok(Some(lower))
}

fn extract_legacy_shardbrowser_meta(
    config: Option<&Value>,
) -> (Option<String>, Option<bool>, Option<Vec<String>>) {
    let Some(meta) = config
        .and_then(|value| value.get("_meta"))
        .and_then(Value::as_object)
    else {
        return (None, None, None);
    };
    let color = meta.get("color").and_then(Value::as_str).map(str::to_owned);
    let pinned = meta.get("pinned").and_then(Value::as_bool);
    let tags = meta
        .get("raccoon_tag_ids")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        });
    (color, pinned, tags)
}

fn is_metadata_only_shardbrowser_carrier(config: &Value) -> bool {
    let Some(object) = config.as_object() else {
        return false;
    };
    if object
        .keys()
        .any(|key| !matches!(key.as_str(), "navigator" | "_meta"))
    {
        return false;
    }
    if let Some(navigator) = object.get("navigator") {
        let Some(nav_obj) = navigator.as_object() else {
            return false;
        };
        if nav_obj.keys().any(|key| key != "platform")
            || nav_obj
                .get("platform")
                .is_some_and(|value| !value.is_string())
        {
            return false;
        }
    }
    if let Some(meta) = object.get("_meta") {
        let Some(meta_obj) = meta.as_object() else {
            return false;
        };
        if meta_obj
            .get("extensions")
            .and_then(Value::as_array)
            .is_some_and(|items| !items.is_empty())
        {
            return false;
        }
        if meta_obj.keys().any(|key| {
            !matches!(
                key.as_str(),
                "id" | "rev"
                    | "color"
                    | "pinned"
                    | "raccoon_tag_ids"
                    | "raccoon_tags"
                    | "folder"
                    | "platform"
                    | "extensions"
            )
        }) {
            return false;
        }
    }
    true
}

fn sync_shardbrowser_meta_fields(config: &mut Option<Value>, color: Option<&str>, pinned: bool) {
    let Some(meta) = config
        .as_mut()
        .and_then(Value::as_object_mut)
        .and_then(|obj| obj.get_mut("_meta"))
        .and_then(Value::as_object_mut)
    else {
        return;
    };
    meta.remove("raccoon_tag_ids");
    meta.remove("raccoon_tags");
    match color {
        Some(color) => {
            meta.insert("color".into(), Value::String(color.to_owned()));
        }
        None => {
            meta.remove("color");
        }
    }
    meta.insert("pinned".into(), Value::Bool(pinned));
}

fn random_fingerprint_seed() -> u32 {
    let bytes = uuid::Uuid::new_v4().into_bytes();
    10_000 + u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) % 90_000
}

fn valid_cloak_seed(seed: u32) -> bool {
    (10_000..=99_999).contains(&seed)
}
struct WindowGuard<'a> {
    service: &'a WindowService,
    id: String,
}
impl Drop for WindowGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.service.state.lock() {
            state.busy.remove(&self.id);
        }
    }
}
pub(crate) struct TransferGuard<'a> {
    service: &'a WindowService,
    ids: Vec<String>,
}
impl Drop for TransferGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.service.state.lock() {
            for id in &self.ids {
                state.transfers.remove(id);
            }
        }
    }
}
pub(crate) struct AppOperationGuard {
    service: Arc<WindowService>,
    install: bool,
}
impl Drop for AppOperationGuard {
    fn drop(&mut self) {
        if let Ok(mut state) = self.service.state.lock() {
            if self.install {
                state.installing = false;
            } else {
                state.transfer_operations = state.transfer_operations.saturating_sub(1);
            }
        }
    }
}

#[tauri::command]
pub async fn browser_window_list(
    state: State<'_, Arc<WindowService>>,
    connection_id: Option<String>,
) -> BrowserResult<Vec<BrowserWindow>> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.list(connection_id.as_deref()))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "浏览器操作任务中断，请重新检查结果"))?
}
#[tauri::command]
pub async fn browser_workspace_poll(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
) -> BrowserResult<WorkspacePollView> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.poll_workspace(&connection_id))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "工作区状态读取中断，请重试"))?
}
#[tauri::command]
pub async fn browser_window_create(
    state: State<'_, Arc<WindowService>>,
    input: CreateWindowInput,
) -> BrowserResult<BrowserWindow> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.create(input))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "浏览器操作任务中断，请重新检查结果"))?
}
#[tauri::command]
pub async fn browser_window_update(
    state: State<'_, Arc<WindowService>>,
    input: UpdateWindowInput,
) -> BrowserResult<()> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.update(input))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "浏览器操作任务中断，请重新检查结果"))?
}
#[tauri::command]
pub async fn browser_window_update_note(
    state: State<'_, Arc<WindowService>>,
    id: String,
    note: String,
) -> BrowserResult<String> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.update_note(&id, &note))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "浏览器操作任务中断，请重新检查结果"))?
}
#[tauri::command]
pub async fn browser_window_move_group(
    state: State<'_, Arc<WindowService>>,
    input: MoveWindowsGroupInput,
) -> BrowserResult<MoveWindowsGroupInput> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.move_group(input))
        .await
        .map_err(|_| {
            BrowserError::new(
                "task_interrupted",
                "文件夹移动任务中断，请刷新 Profile 列表检查结果",
            )
        })?
}
#[tauri::command]
pub async fn browser_window_delete(
    state: State<'_, Arc<WindowService>>,
    id: String,
    delete_environment: bool,
) -> BrowserResult<()> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.delete_window(&id, delete_environment))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "浏览器操作任务中断，请重新检查结果"))?
}
#[tauri::command]
pub async fn browser_window_start(
    app: tauri::AppHandle,
    state: State<'_, Arc<WindowService>>,
    id: String,
    password: Option<String>,
    confirm_direct: Option<bool>,
    headless: Option<bool>,
) -> BrowserResult<()> {
    if let Some(sync) = app.try_state::<Arc<super::team_sync::TeamSyncService>>() {
        sync.acquire_profile_lease(&id)
            .await
            .map_err(|msg| BrowserError::new("profile_busy", msg))?;
    }
    let state = Arc::clone(&state);
    let target_id = id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        state.start_window_with_password_options(
            &target_id,
            password.as_deref(),
            headless.unwrap_or(false),
            confirm_direct.unwrap_or(false),
        )
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "浏览器操作任务中断，请重新检查结果"))?;
    if result.is_err()
        && let Some(sync) = app.try_state::<Arc<super::team_sync::TeamSyncService>>()
    {
        sync.release_profile_lease(&id).await;
    }
    result
}
#[tauri::command]
pub fn launch_cancel(
    state: State<'_, Arc<WindowService>>,
    profile_id: String,
) -> BrowserResult<()> {
    state.cancel_launch(&profile_id)
}
#[tauri::command]
pub async fn browser_window_stop(
    app: tauri::AppHandle,
    state: State<'_, Arc<WindowService>>,
    id: String,
    password: Option<String>,
) -> BrowserResult<()> {
    let state = Arc::clone(&state);
    let target_id = id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        state.stop_with_password(&target_id, password.as_deref())
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "浏览器操作任务中断，请重新检查结果"))?;
    if result.is_ok()
        && let Some(sync) = app.try_state::<Arc<super::team_sync::TeamSyncService>>()
    {
        sync.release_profile_lease(&id).await;
    }
    result
}
#[tauri::command]
pub async fn browser_profile_protect(
    app: tauri::AppHandle,
    state: State<'_, Arc<WindowService>>,
    id: String,
    password: String,
) -> BrowserResult<BrowserWindow> {
    if app
        .try_state::<Arc<super::team_sync::TeamSyncService>>()
        .is_some_and(|sync| sync.is_team_space())
    {
        return Err(BrowserError::new(
            "unsupported",
            "单窗口独立密码锁仅限个人工作台使用",
        ));
    }
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.protect_profile(&id, &password))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "Profile 密封任务中断"))?
}
#[tauri::command]
pub async fn browser_profile_unlock(
    state: State<'_, Arc<WindowService>>,
    id: String,
    password: String,
) -> BrowserResult<BrowserWindow> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.unlock_profile_view(&id, &password))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "Profile 解锁任务中断"))?
}
#[tauri::command]
pub async fn browser_profile_seal(
    state: State<'_, Arc<WindowService>>,
    id: String,
) -> BrowserResult<BrowserWindow> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.seal_profile(&id))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "Profile 重新密封任务中断"))?
}
#[tauri::command]
pub async fn browser_profile_unprotect(
    state: State<'_, Arc<WindowService>>,
    id: String,
    password: String,
) -> BrowserResult<BrowserWindow> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.unprotect_profile(&id, &password))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "Profile 解除密码任务中断"))?
}
#[tauri::command]
pub async fn browser_profile_change_password(
    state: State<'_, Arc<WindowService>>,
    id: String,
    old_password: String,
    new_password: String,
) -> BrowserResult<()> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        state.change_profile_password(&id, &old_password, &new_password)
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "Profile 密码更新任务中断"))?
}
#[tauri::command]
pub async fn browser_cloakbrowser_cleanup(
    state: State<'_, Arc<WindowService>>,
    id: String,
) -> BrowserResult<()> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.cleanup_cloakbrowser_session(&id))
        .await
        .map_err(|_| {
            BrowserError::new("task_interrupted", "会话清理任务中断，请重新检查 Profile")
        })?
}
#[tauri::command]
pub async fn browser_cloakbrowser_sessions(
    state: State<'_, Arc<WindowService>>,
) -> BrowserResult<Vec<LocalSession>> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.cloakbrowser_sessions())
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "无法读取 CloakBrowser 本机会话"))?
}
#[tauri::command]
pub async fn browser_connection_list(
    state: State<'_, Arc<WindowService>>,
) -> BrowserResult<Vec<ConnectionView>> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        state
            .connections
            .list()?
            .into_iter()
            .map(|connection| {
                let capabilities = state.registry.get(connection.provider_id)?.capabilities();
                Ok(ConnectionView {
                    connection,
                    capabilities,
                })
            })
            .collect()
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "浏览器操作任务中断，请重新检查结果"))?
}
#[tauri::command]
pub async fn browser_managed_cloakbrowser_set(
    state: State<'_, Arc<WindowService>>,
    enabled: bool,
) -> BrowserResult<ConnectionView> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.set_managed_cloakbrowser(enabled))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "浏览器接入操作中断，请重新检查状态"))?
}
#[tauri::command]
pub async fn browser_managed_aliasmode_set(
    state: State<'_, Arc<WindowService>>,
    enabled: bool,
) -> BrowserResult<ConnectionView> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.set_managed_aliasmode(enabled))
        .await
        .map_err(|_| {
            BrowserError::new("task_interrupted", "AliasMode 接入操作中断，请重新检查状态")
        })?
}
#[tauri::command]
pub async fn browser_managed_shardbrowser_set(
    state: State<'_, Arc<WindowService>>,
    enabled: bool,
) -> BrowserResult<ConnectionView> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.set_managed_shardbrowser(enabled))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "浏览器接入任务中断"))?
}
#[tauri::command]
pub async fn browser_managed_camoufox_set(
    state: State<'_, Arc<WindowService>>,
    enabled: bool,
) -> BrowserResult<ConnectionView> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.set_managed_camoufox(enabled))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "Camoufox 接入任务中断"))?
}
#[tauri::command]
pub async fn browser_connection_save(
    state: State<'_, Arc<WindowService>>,
    input: ConnectionInput,
) -> BrowserResult<ConnectionView> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = state.hold_connections(input.provider_id, false)?;
        let connection = state.connections.save(input)?;
        let capabilities = state.registry.get(connection.provider_id)?.capabilities();
        Ok(ConnectionView {
            connection,
            capabilities,
        })
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "浏览器操作任务中断，请重新检查结果"))?
}
#[tauri::command]
pub async fn browser_connection_probe(
    state: State<'_, Arc<WindowService>>,
    id: String,
) -> BrowserResult<ProviderProbe> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.probe_connection(&id))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "浏览器操作任务中断，请重新检查结果"))?
}

#[tauri::command]
pub async fn browser_bitbrowser_launch(
    state: State<'_, Arc<WindowService>>,
) -> BrowserResult<ProviderProbe> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.launch_bitbrowser())
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "启动比特浏览器时任务中断"))?
}

#[tauri::command]
pub async fn browser_bitbrowser_detect_endpoint(
    state: State<'_, Arc<WindowService>>,
) -> BrowserResult<BitBrowserDetectView> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.detect_bitbrowser_endpoint())
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "比特浏览器端口探测任务中断"))?
}

#[tauri::command]
pub async fn browser_window_sync_all(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
) -> BrowserResult<Vec<BrowserWindow>> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.sync_all_external_profiles(&connection_id))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "同步已有环境任务中断"))?
}

#[tauri::command]
pub async fn browser_bitbrowser_arrange(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    ids: Option<Vec<String>>,
    mode: String,
) -> BrowserResult<usize> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        state.bitbrowser_arrange_windows(&connection_id, ids.as_deref(), &mode)
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "比特浏览器窗口排列任务中断"))?
}

#[tauri::command]
pub async fn browser_bitbrowser_reset_closing(
    state: State<'_, Arc<WindowService>>,
    id: String,
) -> BrowserResult<()> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.bitbrowser_reset_closing(&id))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "重置关闭状态任务中断"))?
}

#[tauri::command]
pub async fn browser_bitbrowser_clear_cache(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    ids: Vec<String>,
) -> BrowserResult<usize> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.bitbrowser_clear_cache(&connection_id, &ids))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "清理缓存任务中断"))?
}

#[tauri::command]
pub async fn browser_bitbrowser_clear_cookies(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    id: String,
) -> BrowserResult<()> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        state.bitbrowser_clear_cookies(&connection_id, &id)
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "清理 Cookie 任务中断"))?
}

#[tauri::command]
pub async fn browser_connection_confirm(
    state: State<'_, Arc<WindowService>>,
    id: String,
    scope_label: String,
) -> BrowserResult<ConnectionView> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.confirm_connection(&id, &scope_label))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "浏览器操作任务中断，请重新检查结果"))?
}

#[tauri::command]
pub async fn browser_connection_activate(
    state: State<'_, Arc<WindowService>>,
    id: String,
) -> BrowserResult<ConnectionView> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.activate_connection(&id))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "浏览器操作任务中断，请重新检查结果"))?
}

#[tauri::command]
pub async fn browser_profile_discover(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
) -> BrowserResult<Vec<RemoteProfile>> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        let connection = state.connection(&connection_id, false)?;
        state
            .registry
            .get(connection.provider_id)?
            .list_profiles(&connection)
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "浏览器操作任务中断，请重新检查结果"))?
}
#[tauri::command]
pub async fn browser_group_list(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
) -> BrowserResult<Vec<ProviderGroup>> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.connection_groups(&connection_id))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "浏览器操作任务中断，请重新检查结果"))?
}

#[tauri::command]
pub async fn browser_window_attach(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    profile_ids: Vec<String>,
) -> BrowserResult<Vec<BrowserWindow>> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.attach(&connection_id, &profile_ids))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "浏览器操作任务中断，请重新检查结果"))?
}
#[tauri::command]
pub async fn browser_operation_get(
    state: State<'_, Arc<WindowService>>,
    operation_id: String,
) -> BrowserResult<Option<OperationView>> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        state
            .operations
            .get(&operation_id)
            .map(|operation| operation.map(OperationView::from))
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "操作状态读取中断"))?
}

#[tauri::command]
pub async fn browser_operation_list(
    state: State<'_, Arc<WindowService>>,
    connection_id: Option<String>,
) -> BrowserResult<Vec<OperationView>> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        Ok(state
            .operations
            .list(connection_id.as_deref())?
            .into_iter()
            .map(OperationView::from)
            .collect())
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "浏览器操作任务中断，请重新检查结果"))?
}
#[tauri::command]
pub async fn browser_operation_reconcile(
    state: State<'_, Arc<WindowService>>,
    operation_id: String,
) -> BrowserResult<Option<BrowserWindow>> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.reconcile(&operation_id))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "浏览器操作任务中断，请重新检查结果"))?
}
#[tauri::command]
pub async fn browser_operation_resolve(
    state: State<'_, Arc<WindowService>>,
    input: ResolveOperationInput,
) -> BrowserResult<Option<BrowserWindow>> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.resolve_operation(input))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "浏览器操作任务中断，请重新检查结果"))?
}

#[tauri::command]
pub async fn browser_plugin_proxy_usage(
    state: State<'_, Arc<WindowService>>,
    plugin_id: String,
    endpoints: Option<Vec<i64>>,
) -> BrowserResult<Vec<PluginProxyUsage>> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        state.plugin_proxy_usage(&plugin_id, endpoints.as_deref())
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "代理占用查询任务中断"))?
}

#[cfg(test)]
#[path = "window_service_tests.rs"]
mod tests;
