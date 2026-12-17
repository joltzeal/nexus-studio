use super::connection_store::BrowserConnection;
use crate::core::window_store::WindowRecord;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;

#[path = "automation.rs"]
pub mod automation;

pub const BUILTIN_CONNECTION_ID: &str = "builtin-cloakbrowser";
pub const ALIASMODE_CONNECTION_ID: &str = "builtin-aliasmode-chromium";
pub const SHARDBROWSER_CONNECTION_ID: &str = "builtin-shardbrowser";
pub const CAMOUFOX_CONNECTION_ID: &str = "builtin-camoufox";
pub const BITBROWSER_CONNECTION_ID: &str = "builtin-bitbrowser";
pub const BITBROWSER_ENDPOINT: &str = "http://127.0.0.1:54345";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BrowserProviderId {
    CloakBrowser,
    AdsPower,
    BitBrowser,
    AliasMode,
    ShardBrowser,
    Camoufox,
}

impl BrowserProviderId {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::CloakBrowser => "cloakbrowser",
            Self::AdsPower => "adspower",
            Self::BitBrowser => "bitbrowser",
            Self::AliasMode => "aliasmode",
            Self::ShardBrowser => "shardbrowser",
            Self::Camoufox => "camoufox",
        }
    }
    pub const fn is_managed(self) -> bool {
        matches!(
            self,
            Self::CloakBrowser | Self::AliasMode | Self::ShardBrowser | Self::Camoufox
        )
    }
    pub const fn supports_chromium_bookmarks(self) -> bool {
        matches!(
            self,
            Self::ShardBrowser | Self::CloakBrowser | Self::AliasMode
        )
    }
    pub const fn supports_chromium_extensions(self) -> bool {
        matches!(
            self,
            Self::ShardBrowser | Self::CloakBrowser | Self::AliasMode
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BrowserBinding {
    pub provider_id: BrowserProviderId,
    pub connection_id: String,
    pub profile_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WindowState {
    Stopped,
    Starting,
    Running,
    Stopping,
    Unknown,
    Missing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProxyMode {
    Direct,
    Manual,
    Plugin,
    Provider,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WindowOrigin {
    Created,
    Attached,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BrowserCapabilities {
    pub create: bool,
    pub update: bool,
    pub delete_environment: bool,
    pub attach: bool,
    pub manual_proxy: bool,
    pub proxy_plugin: bool,
    pub geoip: bool,
    pub fingerprint_seed: bool,
    pub kernel_selection: bool,
    pub transfer: bool,
    #[serde(default)]
    pub bookmarks: bool,
    #[serde(default)]
    pub extensions: bool,
}

impl BrowserCapabilities {
    pub fn for_provider(provider: BrowserProviderId) -> Self {
        let builtin = provider == BrowserProviderId::CloakBrowser;
        Self {
            create: true,
            update: true,
            delete_environment: true,
            attach: !provider.is_managed(),
            manual_proxy: true,
            proxy_plugin: true,
            geoip: true,
            fingerprint_seed: provider.is_managed(),
            kernel_selection: provider.is_managed() || provider == BrowserProviderId::BitBrowser,
            transfer: builtin,
            bookmarks: provider.supports_chromium_bookmarks(),
            extensions: provider.supports_chromium_extensions(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
}

impl BrowserError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            retryable: matches!(code, "unavailable" | "rate_limited" | "not_submitted"),
        }
    }

    pub fn unsupported(message: impl Into<String>) -> Self {
        Self::new("unsupported", message)
    }
}

impl std::fmt::Display for BrowserError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for BrowserError {}

pub type BrowserResult<T> = Result<T, BrowserError>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderProbe {
    pub connected: bool,
    pub message: String,
    pub scope_id: Option<String>,
    pub capabilities: BrowserCapabilities,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderGroup {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteProfile {
    pub id: String,
    pub name: String,
    pub kernel_version: Option<String>,
    pub created_at: Option<i64>,
    pub provider_config: Value,
}

#[derive(Debug, Clone, Default)]
pub struct ObservedProfiles {
    pub states: HashMap<String, WindowState>,
    pub profiles: Vec<RemoteProfile>,
}

/// A complete running-profile observation from a provider with an authoritative limit.
/// Providers without such an API return None; plan names never imply a capacity.
#[derive(Debug, Clone)]
pub struct ProviderCapacity {
    pub max_running: u32,
    pub running_profiles: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct CreatedProfile {
    pub profile_id: String,
    pub kernel_version: Option<String>,
    pub binary_path: Option<PathBuf>,
    pub provider_config: Value,
}

#[derive(Debug, Clone)]
pub struct ResolvedProxy {
    pub mode: ProxyMode,
    pub connection_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateEvidence {
    pub schema_version: u32,
    pub provider_id: BrowserProviderId,
    pub fields: BTreeMap<String, String>,
}

impl UpdateEvidence {
    pub fn from_fields(provider_id: BrowserProviderId, fields: &Value) -> BrowserResult<Self> {
        fn collect(
            path: &str,
            value: &Value,
            fields: &mut BTreeMap<String, String>,
        ) -> BrowserResult<()> {
            if let Some(object) = value.as_object().filter(|object| !object.is_empty()) {
                for (key, value) in object {
                    let key = key.replace('~', "~0").replace('/', "~1");
                    collect(&format!("{path}/{key}"), value, fields)?;
                }
            } else {
                fields.insert(path.into(), UpdateEvidence::digest(value)?);
            }
            Ok(())
        }
        let object = fields
            .as_object()
            .ok_or_else(|| BrowserError::new("invalid_config", "配置确认数据无效"))?;
        let mut evidence = Self {
            schema_version: 1,
            provider_id,
            fields: BTreeMap::new(),
        };
        for (key, value) in object {
            let key = key.replace('~', "~0").replace('/', "~1");
            collect(&format!("/{key}"), value, &mut evidence.fields)?;
        }
        evidence.validate(provider_id)?;
        Ok(evidence)
    }

    fn digest(value: &Value) -> BrowserResult<String> {
        let bytes = serde_json::to_vec(value)
            .map_err(|_| BrowserError::new("invalid_config", "配置确认数据无效"))?;
        Ok(format!("{:x}", Sha256::digest(bytes)))
    }

    pub fn validate(&self, provider_id: BrowserProviderId) -> BrowserResult<()> {
        if self.schema_version != 1
            || self.provider_id != provider_id
            || self.fields.len() > 128
            || self.fields.iter().any(|(path, digest)| {
                !path.starts_with('/')
                    || path.len() > 512
                    || digest.len() != 64
                    || !digest.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
        {
            return Err(BrowserError::new(
                "invalid_config",
                "已提交配置的确认数据损坏，请人工核对操作",
            ));
        }
        Ok(())
    }

    pub fn matches_fields(
        &self,
        provider_id: BrowserProviderId,
        actual: &Value,
    ) -> BrowserResult<bool> {
        self.validate(provider_id)?;
        for (path, expected) in &self.fields {
            let Some(value) = actual.pointer(path) else {
                return Ok(false);
            };
            if &Self::digest(value)? != expected {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

/// Provider operations never write Raccoon business records or own plugin bindings.
pub trait BrowserProvider: Send + Sync {
    fn id(&self) -> BrowserProviderId;

    fn capabilities(&self) -> BrowserCapabilities {
        BrowserCapabilities::for_provider(self.id())
    }

    fn capacity(&self, _connection: &BrowserConnection) -> BrowserResult<Option<ProviderCapacity>> {
        Ok(None)
    }

    /// Read-only automation extension. It never starts or reconfigures a profile.
    fn automation_session(
        &self,
        _connection: &BrowserConnection,
        _record: &WindowRecord,
    ) -> BrowserResult<automation::AutomationSession> {
        Err(BrowserError::unsupported(
            "Browser automation is unavailable",
        ))
    }

    /// Resolves a running instance for the Rust automation runner without
    /// starting or reconfiguring the browser.
    fn automation_cdp(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<automation::CdpEndpoint> {
        match self.automation_session(connection, record)? {
            automation::AutomationSession::Cdp(endpoint) => Ok(endpoint),
            automation::AutomationSession::Managed(_) => Err(BrowserError::unsupported(
                "此浏览器尚未提供 Rust 自动化所需的 CDP 会话",
            )),
        }
    }

    fn probe(&self, connection: &BrowserConnection) -> BrowserResult<ProviderProbe>;
    fn list_profiles(&self, connection: &BrowserConnection) -> BrowserResult<Vec<RemoteProfile>>;
    fn list_groups(&self, connection: &BrowserConnection) -> BrowserResult<Vec<ProviderGroup>>;
    fn supports_remote_groups(&self) -> bool {
        false
    }
    fn create_group(
        &self,
        _connection: &BrowserConnection,
        _name: &str,
    ) -> BrowserResult<ProviderGroup> {
        Err(BrowserError::unsupported("此浏览器不支持远端分组创建"))
    }
    fn update_group(
        &self,
        _connection: &BrowserConnection,
        _group_id: &str,
        _name: &str,
    ) -> BrowserResult<()> {
        Err(BrowserError::unsupported("此浏览器不支持远端分组修改"))
    }
    fn delete_group(&self, _connection: &BrowserConnection, _group_id: &str) -> BrowserResult<()> {
        Err(BrowserError::unsupported("此浏览器不支持远端分组删除"))
    }
    fn assign_profiles_group(
        &self,
        _connection: &BrowserConnection,
        _profile_ids: &[String],
        _group_id: &str,
    ) -> BrowserResult<()> {
        Err(BrowserError::unsupported("此浏览器不支持远端环境分组移动"))
    }
    fn create_profile(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        operation_id: &str,
    ) -> BrowserResult<CreatedProfile>;
    fn update_profile(
        &self,
        connection: &BrowserConnection,
        previous: &WindowRecord,
        updated: &WindowRecord,
    ) -> BrowserResult<()>;
    fn prepare_update_evidence(
        &self,
        previous: &WindowRecord,
        updated: &WindowRecord,
    ) -> BrowserResult<UpdateEvidence>;
    fn delete_profile(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<()>;
    fn start_profile(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        proxy: &ResolvedProxy,
    ) -> BrowserResult<()>;
    /// Dispatch a launch while allowing managed providers to abandon it at the
    /// final pre-spawn boundary. External providers keep their existing paths.
    fn start_profile_checked(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        proxy: &ResolvedProxy,
        sync_group: Option<&str>,
        headless: bool,
        cancelled: &(dyn Fn() -> bool + Sync),
    ) -> BrowserResult<()> {
        let _ = cancelled;
        match (headless, sync_group) {
            (true, _) => self.start_profile_headless(connection, record, proxy),
            (false, Some(group)) => self.start_profile_synced(connection, record, proxy, group),
            (false, None) => self.start_profile(connection, record, proxy),
        }
    }
    /// Dispatch a launch with explicit manual vs. on-demand automation control.
    /// Ordinary manual clicks (`!automation && !headless && sync_group.is_none()`)
    /// omit `--remote-debugging-*` and `--shardx-automation` on managed Chromium
    /// providers and rely on PID + `SingletonLock` liveness probing instead.
    #[allow(clippy::too_many_arguments)]
    fn start_profile_with_mode(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        proxy: &ResolvedProxy,
        sync_group: Option<&str>,
        headless: bool,
        automation: bool,
        cancelled: &(dyn Fn() -> bool + Sync),
    ) -> BrowserResult<()> {
        let _ = automation;
        self.start_profile_checked(connection, record, proxy, sync_group, headless, cancelled)
    }
    fn start_profile_headless(
        &self,
        _connection: &BrowserConnection,
        _record: &WindowRecord,
        _proxy: &ResolvedProxy,
    ) -> BrowserResult<()> {
        Err(BrowserError::unsupported(
            "This browser does not expose headless launch",
        ))
    }
    /// A synchronised launch is validated once for the whole group, before any
    /// process starts. Providers without an input bus reject it.
    fn validate_sync_group(
        &self,
        _connection: &BrowserConnection,
        _records: &[WindowRecord],
    ) -> BrowserResult<()> {
        Err(BrowserError::unsupported(
            "This browser does not support input-sync groups",
        ))
    }
    fn start_profile_synced(
        &self,
        _connection: &BrowserConnection,
        _record: &WindowRecord,
        _proxy: &ResolvedProxy,
        _sync_group: &str,
    ) -> BrowserResult<()> {
        Err(BrowserError::unsupported(
            "This browser does not support input-sync groups",
        ))
    }
    fn stop_profile(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<()>;
    fn observe_profiles(
        &self,
        connection: &BrowserConnection,
        records: &[WindowRecord],
    ) -> BrowserResult<ObservedProfiles>;
    fn reconcile_create(
        &self,
        connection: &BrowserConnection,
        operation_id: &str,
    ) -> BrowserResult<Option<RemoteProfile>>;
    fn reconcile_update(
        &self,
        connection: &BrowserConnection,
        previous: &WindowRecord,
        updated: &WindowRecord,
        evidence: &UpdateEvidence,
    ) -> BrowserResult<bool>;
    fn reconcile_delete(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<bool> {
        Ok(!self
            .list_profiles(connection)?
            .iter()
            .any(|profile| profile.id == record.binding.profile_id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn update_evidence_freezes_only_submitted_fields_without_reusable_proxy_credentials() {
        let expected = json!({
            "proxyUserName":"fixture-user", "proxyPassword":"fixture-secret",
            "browserFingerPrint":{"timeZone":"America/New_York","language":"en-US"}
        });
        let evidence =
            UpdateEvidence::from_fields(BrowserProviderId::BitBrowser, &expected).unwrap();
        let text = serde_json::to_string(&evidence).unwrap();
        assert!(!text.contains("fixture-user"));
        assert!(!text.contains("fixture-secret"));
        assert!(evidence.matches_fields(BrowserProviderId::BitBrowser, &json!({
            "name":"unchanged vendor name",
            "proxyUserName":"fixture-user", "proxyPassword":"fixture-secret",
            "browserFingerPrint":{"timeZone":"America/New_York","language":"en-US","extra":"retained"}
        })).unwrap());
        let mut changed = expected.clone();
        changed["proxyPassword"] = json!("different-secret");
        assert!(
            !evidence
                .matches_fields(BrowserProviderId::BitBrowser, &changed)
                .unwrap()
        );
        changed = expected;
        changed["browserFingerPrint"]
            .as_object_mut()
            .unwrap()
            .remove("language");
        assert!(
            !evidence
                .matches_fields(BrowserProviderId::BitBrowser, &changed)
                .unwrap()
        );
    }

    #[test]
    fn update_evidence_rejects_other_providers_versions_and_malformed_digests() {
        let mut evidence =
            UpdateEvidence::from_fields(BrowserProviderId::BitBrowser, &json!({"a/b~c":true}))
                .unwrap();
        assert!(
            evidence
                .matches_fields(BrowserProviderId::BitBrowser, &json!({"a/b~c":true}))
                .unwrap()
        );
        assert!(evidence.validate(BrowserProviderId::AdsPower).is_err());
        evidence.schema_version = 2;
        assert!(evidence.validate(BrowserProviderId::BitBrowser).is_err());
        evidence.schema_version = 1;
        evidence.fields.insert("/invalid".into(), "short".into());
        assert!(evidence.validate(BrowserProviderId::BitBrowser).is_err());
    }
}
