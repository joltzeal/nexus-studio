use super::super::connection_store::BrowserConnection;
use super::super::provider::automation::{AutomationSession, CdpEndpoint};
use super::super::provider::{
    BrowserCapabilities, BrowserError, BrowserProvider, BrowserProviderId, BrowserResult,
    CreatedProfile, ObservedProfiles, ProviderGroup, ProviderProbe, ProxyMode, RemoteProfile,
    ResolvedProxy, SHARDBROWSER_CONNECTION_ID, UpdateEvidence, WindowState,
};
use crate::core::browser::proxy_library::ProxyLibrary;
use crate::core::shardbrowser_kernels::ShardKernelService;
use crate::core::window_store::{WindowRecord, WindowSettings, validate_settings};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use shardx::{BrowserSession, LaunchOptions, Profile, ScreenStrategy, WebRtcMode};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::SystemTime;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Receipt {
    window_id: String,
    operation_id: String,
    version: String,
    binary_path: PathBuf,
    profile_sha256: String,
    created_at: i64,
    name: String,
    #[serde(default)]
    fingerprint_seed: Option<u32>,
    #[serde(default)]
    cpu_cores: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    config_sha256: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateIntent {
    window_id: String,
    operation_id: String,
    version: String,
    binary_path: PathBuf,
    fingerprint_seed: u32,
    cpu_cores: Option<u8>,
    created_at: i64,
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    shardbrowser: Option<serde_json::Value>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RunningReceipt {
    pid: u32,
    profile_id: String,
    binary_path: PathBuf,
    port: u16,
    debugger_path: String,
}

pub struct ShardBrowserProvider {
    root: PathBuf,
    database: Option<PathBuf>,
    pub kernels: Arc<ShardKernelService>,
    sessions: Mutex<HashMap<String, BrowserSession>>,
    operations: Mutex<()>,
}

impl Drop for ShardBrowserProvider {
    fn drop(&mut self) {
        if let Ok(mut sessions) = self.sessions.lock() {
            for session in sessions.values_mut() {
                session.detach();
            }
        }
    }
}

impl ShardBrowserProvider {
    pub(crate) fn shutdown(&self) {
        let drained: Vec<(String, BrowserSession)> = match self.sessions.lock() {
            Ok(mut sessions) => sessions.drain().collect(),
            Err(_) => return,
        };
        if drained.is_empty() {
            return;
        }
        let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
        else {
            for (_, mut session) in drained {
                session.detach();
            }
            return;
        };
        for (id, mut session) in drained {
            let _ = runtime.block_on(session.stop());
            if let Ok(folder) = self.folder(&id)
                && !pid_alive_from_receipt(&folder)
            {
                let _ = fs::remove_file(folder.join("running.json"));
            }
        }
    }
}

fn unavailable() -> BrowserError {
    BrowserError::new("unavailable", "浏览器暂不可用，请检查内核与窗口状态")
}

fn launch_failure(error: impl std::fmt::Display) -> BrowserError {
    let message = error.to_string().to_ascii_lowercase();
    if message.contains("launch cancelled") {
        return BrowserError::new("launch_cancelled", "launch cancelled");
    }
    if message.contains("invalid proxy url")
        || message.contains("proxy url missing")
        || message.contains("proxy url must")
        || message.contains("unsupported proxy scheme")
        || message.contains("bad proxy url")
        || message.contains("required proxy is missing")
    {
        return BrowserError::new("invalid_config", "代理配置无效，请重新选择或编辑代理");
    }
    if message.contains("proxy authentication failed") || message.contains("http 407") {
        return BrowserError::new(
            "invalid_config",
            "窗口代理鉴权失败，请检查代理用户名或密码后重试",
        );
    }
    let proxy_network_failure = message.contains("error sending request")
        || message.contains("timed out")
        || message.contains("dns")
        || message.contains("connection refused")
        || message.contains("connection reset")
        || message.contains("host unreachable")
        || message.contains("connect failed")
        || message.contains("auth failed");
    if message.contains("proxy exit identity")
        || message.contains("every geo source failed")
        || message.contains("geo lookup timed out")
        || proxy_network_failure
            && (message.contains("proxy")
                || message.contains("ipwho.is")
                || message.contains("ip-api")
                || message.contains("ipapi.co")
                || message.contains("get.geojs.io")
                || message.contains("api.ip.sb"))
    {
        return BrowserError::new(
            "not_submitted",
            "代理出口检测失败，请检查代理地址、账号和网络后重试",
        );
    }
    if message.contains("invalid profile lock directory")
        || message.contains("invalid profile lock file")
    {
        return BrowserError::new(
            "unavailable",
            "Profile 锁记录损坏，请确认浏览器已退出后重新创建 Profile",
        );
    }
    if message.contains("profile is already")
        || message.contains("profile is busy")
        || message.contains("profile has unresolved runtime markers")
        || message.contains("singleton")
    {
        return BrowserError::new("profile_busy", "Profile 已在运行或被其他进程占用");
    }
    if message.contains("cdp endpoint") || message.contains("remote-debugging") {
        return BrowserError::new(
            "unavailable",
            "浏览器进程未能建立自动化连接，请检查内核与 Profile 指纹配置",
        );
    }
    if message.contains("permission denied")
        || message.contains("no such file")
        || message.contains("not found")
    {
        return BrowserError::new("unavailable", "浏览器内核不可执行，请重新安装当前内核");
    }
    BrowserError::new(
        "unavailable",
        "浏览器启动失败，请检查内核、Profile 配置和代理状态",
    )
}

fn uncertain() -> BrowserError {
    BrowserError::new("operation_uncertain", "窗口状态无法确认，请核对浏览器进程")
}

fn validate_supported_settings(settings: &WindowSettings) -> BrowserResult<()> {
    validate_settings(settings)
        .map_err(|_| BrowserError::new("invalid_config", "浏览器配置无效"))?;
    if settings.operating_system != "host" || settings.alias_engine.is_some() {
        return Err(BrowserError::unsupported(
            "ShardBrowser 目前仅支持本机操作系统，不支持 AliasMode 引擎选项",
        ));
    }
    // These strings enter fingerprint JSON and Chromium's locale switch.
    if !settings.timezone.is_empty()
        && (settings.timezone == "auto"
            || !settings
                .timezone
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"/_+-".contains(&b)))
    {
        return Err(BrowserError::new("invalid_config", "时区格式无效"));
    }
    if !settings.locale.is_empty()
        && (settings.locale == "auto"
            || !settings
                .locale
                .split('-')
                .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric())))
    {
        return Err(BrowserError::new("invalid_config", "语言格式无效"));
    }
    Ok(())
}

#[cfg(test)]
fn launch_profile(
    profile: Profile,
    settings: &WindowSettings,
) -> BrowserResult<(Profile, LaunchOptions)> {
    launch_profile_with_screen(profile, settings, false)
}

fn launch_profile_with_screen(
    mut profile: Profile,
    settings: &WindowSettings,
    real_screen: bool,
) -> BrowserResult<(Profile, LaunchOptions)> {
    validate_supported_settings(settings)?;
    if settings.shardbrowser.is_some() {
        let config = &profile.config;
        // The launcher's "real screen" switch excludes phones and profiles
        // whose screen the operator picked by hand. Raccoon has no global
        // screen mode yet, so it requests the host screen for every eligible
        // desktop profile without rewriting the frozen fingerprint.
        let screen_custom = config
            .pointer("/_meta/screen_custom")
            .and_then(serde_json::Value::as_bool)
            == Some(true);
        let start_url = (!settings.start_url.is_empty()).then(|| settings.start_url.clone());
        let mut options = LaunchOptions {
            randomize: false,
            // Keep the saved screen identity. The engine switch below asks the
            // running window for the host monitor without changing the
            // fingerprint that was frozen when this Profile was created.
            screen_mode: Some(ScreenStrategy::Profile),
            real_screen: real_screen && !profile.claims_mobile() && !screen_custom,
            prefer_raccoon_start_page: start_url.is_none(),
            start_url,
            android_media: config
                .pointer("/_meta/android_media")
                .and_then(serde_json::Value::as_bool)
                == Some(true),
            camera: !matches!(
                settings.shardbrowser_camera.as_deref(),
                Some("host" | "obs")
            ),
            hide_crash_restore_bubble: true,
            webrtc: match config
                .get("webrtc")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("auto")
            {
                "auto" => Some(WebRtcMode::Auto),
                "block" => Some(WebRtcMode::Block),
                "tcp_only" | "replace" => Some(WebRtcMode::TcpOnly),
                _ => return Err(BrowserError::new("invalid_config", "WebRTC 配置无效")),
            },
            ..Default::default()
        };
        if config
            .get("ui_language")
            .and_then(serde_json::Value::as_str)
            == Some("profile")
            && let Some(language) = config
                .pointer("/navigator/language")
                .and_then(serde_json::Value::as_str)
                .filter(|s| *s != "auto" && !s.is_empty())
        {
            options.extra_args.push(format!("--lang={language}"));
        }
        if let Some(color) = config
            .pointer("/_meta/color")
            .and_then(serde_json::Value::as_str)
            .filter(|s| !s.trim().is_empty())
        {
            options
                .extra_args
                .push(format!("--shardx-profile-pill-color={color}"));
        }
        return Ok((profile, options));
    }
    if !profile.config.is_object()
        || !profile
            .config
            .get("navigator")
            .is_some_and(|value| value.is_object())
    {
        return Err(uncertain());
    }
    profile.config["timezone"] = json!(if settings.timezone.is_empty() {
        if settings.geoip { "auto" } else { "UTC" }
    } else {
        &settings.timezone
    });
    let language = if settings.locale.is_empty() {
        if settings.geoip { "auto" } else { "en-US" }
    } else {
        &settings.locale
    };
    profile.config["navigator"]["language"] = json!(language);
    if language != "auto" {
        let base = language.split('-').next().unwrap_or(language);
        let languages = if base == language {
            vec![language]
        } else {
            vec![language, base]
        };
        profile.config["navigator"]["languages"] = json!(languages);
        profile.config["navigator"]["accept_language"] = json!(if base == language {
            language.to_string()
        } else {
            format!("{language},{base};q=0.9")
        });
        profile.config["icu_locale"] = json!(language);
    }
    if settings.geoip {
        profile.config["geolocation"] = json!({"mode":"auto"});
    } else {
        // An inherited auto field must not trigger an implicit direct geo request.
        profile
            .config
            .as_object_mut()
            .ok_or_else(uncertain)?
            .remove("geolocation");
    }
    if let Some(cores) = settings.cpu_cores {
        profile.config["navigator"]["hardware_concurrency"] = json!(cores);
    }
    let start_url = (!settings.start_url.is_empty()).then(|| settings.start_url.clone());
    let mut options = LaunchOptions {
        randomize: false,
        screen_mode: Some(ScreenStrategy::Profile),
        prefer_raccoon_start_page: start_url.is_none(),
        start_url,
        ..Default::default()
    };
    if !settings.locale.is_empty() {
        options
            .extra_args
            .push(format!("--lang={}", settings.locale));
    }
    if settings.viewport != "default" {
        let (width, height) = match settings.viewport.as_str() {
            "1440x900" => (1440, 900),
            "1920x1080" => (1920, 1080),
            _ => return Err(BrowserError::unsupported("不支持的视口尺寸")),
        };
        profile.config["screen"] =
            json!({"width":width,"height":height,"avail_width":width,"avail_height":height});
        profile.config["window"] = json!({"inner_width":width,"inner_height":height,"outer_width":width,"outer_height":height});
        options
            .extra_args
            .push(format!("--window-size={width},{height}"));
    }
    Ok((profile, options))
}

fn sync_error(message: impl Into<String>) -> BrowserError {
    BrowserError::new("invalid_config", message)
}

fn config_digest(config: Option<&serde_json::Value>) -> BrowserResult<Option<String>> {
    config
        .map(|value| {
            serde_json::to_vec(value)
                .map(|bytes| format!("{:x}", Sha256::digest(bytes)))
                .map_err(|_| uncertain())
        })
        .transpose()
}

// Apply only editor changes to the frozen identity. Values unchanged since creation
// keep their normalized/seeded form, including the operator's hardware choices.
fn overlay_config(
    frozen: &mut serde_json::Value,
    original: &serde_json::Value,
    edited: &serde_json::Value,
) {
    if original == edited {
        return;
    }
    if let (Some(base), Some(before), Some(after)) = (
        frozen.as_object_mut(),
        original.as_object(),
        edited.as_object(),
    ) {
        for key in before.keys() {
            if !after.contains_key(key) {
                base.remove(key);
            }
        }
        for (key, value) in after {
            match (base.get_mut(key), before.get(key)) {
                (Some(target), Some(previous)) => overlay_config(target, previous, value),
                _ => {
                    base.insert(key.clone(), value.clone());
                }
            }
        }
    } else {
        *frozen = edited.clone();
    }
}

fn sync_directory(path: &Path) -> BrowserResult<()> {
    #[cfg(unix)]
    fs::File::open(path)
        .and_then(|file| file.sync_all())
        .map_err(|_| uncertain())?;
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

struct CachedProfileDigest {
    len: u64,
    modified: SystemTime,
    digest: String,
}

const PROFILE_DIGEST_CACHE_MAX_ENTRIES: usize = 4096;

static PROFILE_DIGEST_CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedProfileDigest>>> =
    OnceLock::new();

fn profile_digest_cache() -> &'static Mutex<HashMap<PathBuf, CachedProfileDigest>> {
    PROFILE_DIGEST_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn profile_digest_cache_key(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn invalidate_profile_digest(path: &Path) {
    if let Ok(mut cache) = profile_digest_cache().lock() {
        cache.remove(path);
        if let Ok(canonical) = fs::canonicalize(path) {
            cache.remove(&canonical);
        } else {
            let mut current = path;
            let mut tail = Vec::new();
            while let Some(parent) = current.parent() {
                if let Some(name) = current.file_name() {
                    tail.push(name);
                }
                if let Ok(mut resolved) = fs::canonicalize(parent) {
                    for component in tail.into_iter().rev() {
                        resolved.push(component);
                    }
                    cache.remove(&resolved);
                    break;
                }
                current = parent;
            }
        }
    }
}

#[derive(Default)]
struct ProcessTable(Option<Option<HashMap<u32, String>>>);

impl ProcessTable {
    fn snapshot(&mut self) -> Option<&HashMap<u32, String>> {
        self.0.get_or_insert_with(snapshot_processes).as_ref()
    }
}

fn write_receipt(path: &Path, value: &impl Serialize) -> BrowserResult<()> {
    let temporary = path.with_file_name(format!(".receipt-{}.json", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .map_err(|_| uncertain())?;
        serde_json::to_writer(&mut file, value).map_err(|_| uncertain())?;
        file.flush().map_err(|_| uncertain())?;
        file.sync_all().map_err(|_| uncertain())?;
        fs::hard_link(&temporary, path).map_err(|_| uncertain())
    })();
    let _ = fs::remove_file(&temporary);
    result?;
    if path.file_name().is_some_and(|name| name == "profile.json") {
        invalidate_profile_digest(path);
    }
    sync_directory(path.parent().ok_or_else(uncertain)?)
}

fn marker_exists(path: &Path) -> BrowserResult<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err(uncertain()),
    }
}

impl ShardBrowserProvider {
    pub fn new(root: PathBuf, kernels: Arc<ShardKernelService>) -> Self {
        Self {
            root,
            database: None,
            kernels,
            sessions: Mutex::new(HashMap::new()),
            operations: Mutex::new(()),
        }
    }

    pub fn with_database(mut self, database: PathBuf) -> Self {
        self.database = Some(database);
        self
    }

    fn check(connection: &BrowserConnection) -> BrowserResult<()> {
        if connection.provider_id != BrowserProviderId::ShardBrowser
            || connection.id != SHARDBROWSER_CONNECTION_ID
        {
            return Err(BrowserError::new("scope_mismatch", "浏览器接入绑定不一致"));
        }
        Ok(())
    }

    fn intent_path(&self, operation_id: &str) -> BrowserResult<PathBuf> {
        uuid::Uuid::parse_str(operation_id)
            .map_err(|_| BrowserError::new("invalid_config", "操作 ID 无效"))?;
        Ok(self.root.join(format!(".create-{operation_id}.json")))
    }

    fn recover_create(&self, operation_id: &str) -> BrowserResult<Option<Receipt>> {
        let path = self.intent_path(operation_id)?;
        if !marker_exists(&path)? {
            return Ok(None);
        }
        let meta = fs::symlink_metadata(&path).map_err(|_| uncertain())?;
        if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > 4 * 1024 * 1024 + 4096 {
            return Err(uncertain());
        }
        let intent: CreateIntent =
            serde_json::from_slice(&fs::read(&path).map_err(|_| uncertain())?)
                .map_err(|_| uncertain())?;
        if intent.operation_id != operation_id
            || intent.fingerprint_seed == 0
            || intent.fingerprint_seed > 0x7fff_ffff
        {
            return Err(uncertain());
        }
        let folder = self.folder(&intent.window_id)?;
        if let Some(receipt) = self.receipt(&intent.window_id)? {
            if receipt.operation_id != operation_id
                || receipt.version != intent.version
                || receipt.binary_path != intent.binary_path
                || receipt.fingerprint_seed != Some(intent.fingerprint_seed)
                || receipt.cpu_cores != intent.cpu_cores
                || receipt.config_sha256 != config_digest(intent.shardbrowser.as_ref())?
                || receipt.profile_sha256 != self.profile_digest(&intent.window_id)?
            {
                return Err(uncertain());
            }
            if self
                .kernels
                .pinned(&receipt.version)
                .map_err(|_| uncertain())?
                .runtime
                .binary_path()
                != receipt.binary_path
            {
                return Err(uncertain());
            }
            return Ok(Some(receipt));
        }
        // Recovery accepts a fully written identity. Truncation stays uncertain.
        self.profile_digest(&intent.window_id)?;
        let profile = fs::read(folder.join("profile.json")).map_err(|_| uncertain())?;
        let config: serde_json::Value =
            serde_json::from_slice(&profile).map_err(|_| uncertain())?;
        if !config.is_object()
            || !config
                .get("navigator")
                .is_some_and(|value| value.is_object())
            || self
                .kernels
                .pinned(&intent.version)
                .map_err(|_| uncertain())?
                .runtime
                .binary_path()
                != intent.binary_path
        {
            return Err(uncertain());
        }
        let receipt = Receipt {
            window_id: intent.window_id,
            operation_id: intent.operation_id,
            version: intent.version,
            binary_path: intent.binary_path,
            fingerprint_seed: Some(intent.fingerprint_seed),
            cpu_cores: intent.cpu_cores,
            config_sha256: config_digest(intent.shardbrowser.as_ref())?,
            profile_sha256: format!("{:x}", Sha256::digest(&profile)),
            created_at: intent.created_at,
            name: intent.name,
        };
        write_receipt(&folder.join("create.json"), &receipt)?;
        Ok(Some(receipt))
    }

    fn folder(&self, id: &str) -> BrowserResult<PathBuf> {
        uuid::Uuid::parse_str(id)
            .map_err(|_| BrowserError::new("invalid_config", "窗口 ID 无效"))?;
        let folder = self.root.join(id);
        if marker_exists(&folder)? {
            let meta = fs::symlink_metadata(&folder).map_err(|_| uncertain())?;
            if !meta.is_dir() || meta.file_type().is_symlink() {
                return Err(uncertain());
            }
        }
        Ok(folder)
    }

    fn receipt(&self, id: &str) -> BrowserResult<Option<Receipt>> {
        let path = self.folder(id)?.join("create.json");
        match fs::symlink_metadata(&path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Ok(meta) if meta.is_file() && meta.len() <= 4096 => {
                let receipt: Receipt =
                    serde_json::from_slice(&fs::read(path).map_err(|_| uncertain())?)
                        .map_err(|_| uncertain())?;
                if receipt.window_id != id
                    || uuid::Uuid::parse_str(&receipt.operation_id).is_err()
                    || receipt.profile_sha256.len() != 64
                    || !receipt
                        .profile_sha256
                        .bytes()
                        .all(|byte| byte.is_ascii_hexdigit())
                {
                    return Err(uncertain());
                }
                Ok(Some(receipt))
            }
            _ => Err(uncertain()),
        }
    }

    fn profile_digest(&self, id: &str) -> BrowserResult<String> {
        let folder = self.folder(id)?;
        let path = folder.join("profile.json");
        let meta = fs::symlink_metadata(&path).map_err(|_| uncertain())?;
        if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > 4 * 1024 * 1024 {
            return Err(uncertain());
        }
        let len = meta.len();
        let modified = meta.modified().ok();
        let key = profile_digest_cache_key(&path);
        if let Some(modified) = modified
            && let Ok(cache) = profile_digest_cache().lock()
            && let Some(entry) = cache.get(&key)
            && entry.len == len
            && entry.modified == modified
        {
            return Ok(entry.digest.clone());
        }
        let digest = format!(
            "{:x}",
            Sha256::digest(fs::read(&path).map_err(|_| uncertain())?)
        );
        if let Some(modified) = modified
            && let Ok(mut cache) = profile_digest_cache().lock()
        {
            if cache.len() >= PROFILE_DIGEST_CACHE_MAX_ENTRIES && !cache.contains_key(&key) {
                cache.clear();
            }
            cache.insert(
                key,
                CachedProfileDigest {
                    len,
                    modified,
                    digest: digest.clone(),
                },
            );
        }
        Ok(digest)
    }

    fn remote(receipt: Receipt) -> RemoteProfile {
        RemoteProfile {
            id: receipt.window_id,
            name: receipt.name,
            kernel_version: Some(receipt.version),
            created_at: Some(receipt.created_at),
            provider_config: json!({"managed":true,"binaryPath":receipt.binary_path}),
        }
    }

    fn record(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<(PathBuf, String)> {
        Self::check(connection)?;
        validate_supported_settings(&record.settings)?;
        if record.binding.provider_id != BrowserProviderId::ShardBrowser
            || record.binding.connection_id != connection.id
            || record.binding.profile_id != record.id
            || record.settings.fingerprint_seed.is_none()
        {
            return Err(BrowserError::new("invalid_config", "窗口绑定无效"));
        }
        let version = record.kernel_version.as_deref().ok_or_else(unavailable)?;
        let sdk = self.kernels.pinned(version).map_err(|_| unavailable())?;
        let expected_binary = Some(sdk.runtime.binary_path());
        if !crate::core::window_store::same_managed_binary_binding(
            &expected_binary,
            &record.binary_path,
        ) {
            return Err(unavailable());
        }
        let folder = self.folder(&record.id)?;
        if !record.protected && !folder.exists() {
            let _ = self.materialize_absent_profile(version, &expected_binary, record);
        }
        let receipt = self.receipt(&record.id)?.ok_or_else(uncertain)?;
        if receipt.version != version
            || (receipt.config_sha256.is_some()
                && record.settings.shardbrowser.is_none()
                && !record.protected)
            || !crate::core::window_store::same_managed_binary_binding(
                &expected_binary,
                &Some(receipt.binary_path.clone()),
            )
            || receipt.profile_sha256 != self.profile_digest(&record.id)?
            || receipt
                .fingerprint_seed
                .is_some_and(|seed| Some(seed) != record.settings.fingerprint_seed)
            || receipt.cpu_cores != record.settings.cpu_cores
        {
            return Err(uncertain());
        }
        Ok((folder, version.to_string()))
    }

    fn materialize_absent_profile(
        &self,
        version: &str,
        expected_binary: &Option<PathBuf>,
        record: &WindowRecord,
    ) -> BrowserResult<()> {
        let Some(binary_path) = expected_binary.clone() else {
            return Err(unavailable());
        };
        let sdk = self
            .kernels
            .pinned_with_profiles(version, Some(self.root.clone()))
            .map_err(|_| unavailable())?;
        fs::create_dir_all(&self.root).map_err(|_| unavailable())?;
        let folder = self.folder(&record.id)?;
        let operation_id = format!("sync-{}", record.id);
        let seed = record.settings.fingerprint_seed.ok_or_else(unavailable)?;
        let intent = CreateIntent {
            window_id: record.id.clone(),
            operation_id: operation_id.clone(),
            version: version.to_owned(),
            binary_path: binary_path.clone(),
            fingerprint_seed: seed,
            cpu_cores: record.settings.cpu_cores,
            created_at: record.created_at,
            name: record.name.clone(),
            shardbrowser: record.settings.shardbrowser.clone(),
        };
        write_receipt(&self.intent_path(&operation_id)?, &intent)?;
        let profile_json = folder.join("profile.json");
        invalidate_profile_digest(&profile_json);
        match &record.settings.shardbrowser {
            Some(config) => sdk.create_pinned_profile_config(config.clone(), &record.id, seed),
            None => sdk.create_pinned_profile(None, &record.id, seed),
        }
        .map_err(|_| uncertain())?;
        invalidate_profile_digest(&profile_json);
        let receipt = Receipt {
            window_id: record.id.clone(),
            operation_id,
            version: version.to_owned(),
            binary_path,
            profile_sha256: self.profile_digest(&record.id)?,
            created_at: record.created_at,
            name: record.name.clone(),
            fingerprint_seed: record.settings.fingerprint_seed,
            cpu_cores: record.settings.cpu_cores,
            config_sha256: config_digest(record.settings.shardbrowser.as_ref())?,
        };
        write_receipt(&folder.join("create.json"), &receipt)
    }

    pub(crate) fn profile_config(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<serde_json::Value> {
        let (folder, _) = self.record(connection, record)?;
        let config = serde_json::from_slice(
            &fs::read(folder.join("profile.json")).map_err(|_| uncertain())?,
        )
        .map_err(|_| uncertain())?;
        shardx::validate_fingerprint_config(&config).map_err(|_| uncertain())?;
        Ok(config)
    }

    pub(crate) fn export_cookies(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<Vec<crate::core::shardbrowser_profiles::Cookie>> {
        let _guard = self.operations.lock().map_err(|_| unavailable())?;
        let (folder, _) = self.record(connection, record)?;
        if !matches!(
            self.state(&record.id)?,
            WindowState::Stopped | WindowState::Running
        ) {
            return Err(uncertain());
        }
        crate::core::shardbrowser_profiles::export(&folder)
    }

    pub(crate) fn with_profile_cdp<T>(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        access: impl FnOnce(crate::core::shardbrowser_profiles::CdpInfo) -> BrowserResult<T>,
    ) -> BrowserResult<T> {
        let _guard = self.operations.lock().map_err(|_| unavailable())?;
        let (folder, _) = self.record(connection, record)?;
        if self.state(&record.id)? != WindowState::Running {
            return Err(BrowserError::new("unavailable", "请先启动 Profile"));
        }
        let receipt: RunningReceipt = serde_json::from_slice(
            &fs::read(folder.join("running.json")).map_err(|_| uncertain())?,
        )
        .map_err(|_| uncertain())?;
        if receipt.port == 0 {
            return Err(BrowserError::new(
                "unavailable",
                "当前 Profile 以纯人工模式运行（未开启调试端口）；如需连接 CDP 或执行自动化，请先停止窗口后按需启动",
            ));
        }
        let endpoint = CdpEndpoint::from_port(receipt.port)?;
        if !endpoint.matches_debugger_path(&receipt.debugger_path) {
            return Err(uncertain());
        }
        access(crate::core::shardbrowser_profiles::CdpInfo {
            port: receipt.port,
            http_url: format!("http://127.0.0.1:{}", receipt.port),
            web_socket_debugger_url: format!(
                "ws://127.0.0.1:{}{}",
                receipt.port, receipt.debugger_path
            ),
        })
    }

    pub(crate) fn import_cookies(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        cookies: &[crate::core::shardbrowser_profiles::Cookie],
    ) -> BrowserResult<usize> {
        let _guard = self.operations.lock().map_err(|_| unavailable())?;
        let (folder, version) = self.record(connection, record)?;
        self.stopped(&record.id)?;
        let sdk = self
            .kernels
            .pinned_with_profiles(&version, Some(self.root.clone()))
            .map_err(|_| unavailable())?;
        let _profile_lock = sdk
            .lock_stopped_profile(&record.id)
            .map_err(|_| uncertain())?;
        crate::core::shardbrowser_profiles::import(&folder, cookies)
    }

    pub(crate) fn clear_local_data(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        options: &crate::core::shardbrowser_profiles::ClearLocalDataOptions,
    ) -> BrowserResult<crate::core::shardbrowser_profiles::ClearLocalDataResult> {
        options.validate()?;
        let _guard = self.operations.lock().map_err(|_| unavailable())?;
        let (folder, version) = self.record(connection, record)?;
        self.stopped(&record.id)?;
        let sdk = self
            .kernels
            .pinned_with_profiles(&version, Some(self.root.clone()))
            .map_err(|_| unavailable())?;
        let _profile_lock = sdk
            .lock_stopped_profile(&record.id)
            .map_err(|_| uncertain())?;
        crate::core::shardbrowser_profiles::clear_local_data(&folder, &record.id, options)
    }

    pub(crate) fn editable_profile(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<Profile> {
        let mut config = self.profile_config(connection, record)?;
        if let Some(edited) = &record.settings.shardbrowser {
            let receipt = self.receipt(&record.id)?.ok_or_else(uncertain)?;
            if let Some(expected) = &receipt.config_sha256 {
                let path = self.intent_path(&receipt.operation_id)?;
                let metadata = fs::symlink_metadata(&path).map_err(|_| uncertain())?;
                if !metadata.is_file()
                    || metadata.file_type().is_symlink()
                    || metadata.len() > 4 * 1024 * 1024 + 4096
                {
                    return Err(uncertain());
                }
                let intent: CreateIntent =
                    serde_json::from_slice(&fs::read(path).map_err(|_| uncertain())?)
                        .map_err(|_| uncertain())?;
                if intent.window_id != record.id
                    || intent.operation_id != receipt.operation_id
                    || config_digest(intent.shardbrowser.as_ref())?.as_ref() != Some(expected)
                {
                    return Err(uncertain());
                }
                overlay_config(
                    &mut config,
                    intent.shardbrowser.as_ref().ok_or_else(uncertain)?,
                    edited,
                );
            } else {
                // Profiles created before the full editor already have a frozen identity.
                let original = config.clone();
                overlay_config(&mut config, &original, edited);
            }
            let obj = config.as_object_mut().ok_or_else(uncertain)?;
            if !obj.get("_meta").is_some_and(serde_json::Value::is_object) {
                obj.insert("_meta".into(), json!({}));
            }
            config["_meta"]["id"] = json!(record.id);
            // Normalize changed snapshots only. An untouched identity is already frozen.
            let frozen = self.profile_config(connection, record)?;
            if config != frozen {
                let version = record.kernel_version.as_deref().ok_or_else(unavailable)?;
                let sdk = self.kernels.pinned(version).map_err(|_| unavailable())?;
                // Seed-0 sentinels resolve to the same identity on every edit. No hardware draws.
                config = sdk
                    .normalize_pinned_profile_config(config, &record.id)
                    .map_err(|_| BrowserError::new("invalid_config", "指纹配置无效"))?
                    .config;
            }
        }
        shardx::validate_fingerprint_config(&config)
            .map_err(|_| BrowserError::new("invalid_config", "指纹配置无效"))?;
        Ok(Profile::new(config, Some(record.id.clone())))
    }

    pub(crate) fn with_extension_library_lock<T>(
        &self,
        action: impl FnOnce() -> BrowserResult<T>,
    ) -> BrowserResult<T> {
        let _operations_guard = self.operations.lock().map_err(|_| unavailable())?;
        let _library_guard = crate::core::shardbrowser_extensions::library_launch_guard()?;
        action()
    }

    pub(crate) fn extension_profile_state_locked(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<WindowState> {
        self.record(connection, record)?;
        self.state(&record.id)
    }

    fn state(&self, id: &str) -> BrowserResult<WindowState> {
        self.state_with_processes(id, None)
    }

    fn state_with_processes(
        &self,
        id: &str,
        table: Option<&mut ProcessTable>,
    ) -> BrowserResult<WindowState> {
        let folder = self.folder(id)?;
        let running = folder.join("running.json");
        if !marker_exists(&running)? {
            if self
                .sessions
                .lock()
                .map_err(|_| unavailable())?
                .contains_key(id)
            {
                return Ok(WindowState::Unknown);
            }
            if marker_exists(&folder.join("DevToolsActivePort"))?
                || marker_exists(&folder.join("SingletonLock"))?
            {
                return Ok(WindowState::Unknown);
            }
            return Ok(WindowState::Stopped);
        }
        let meta = fs::symlink_metadata(&running).map_err(|_| uncertain())?;
        if !meta.is_file() || meta.len() > 4096 {
            return Ok(WindowState::Unknown);
        }
        let receipt: RunningReceipt =
            serde_json::from_slice(&fs::read(&running).map_err(|_| uncertain())?)
                .map_err(|_| uncertain())?;
        if receipt.profile_id != id
            || receipt.pid == 0
            || (receipt.port == 0 && !receipt.debugger_path.is_empty())
        {
            return Ok(WindowState::Unknown);
        }
        let created = self.receipt(id)?;
        if created
            .as_ref()
            .is_none_or(|created| created.binary_path != receipt.binary_path)
        {
            return Ok(WindowState::Unknown);
        }
        let exited = {
            let mut sessions = self.sessions.lock().map_err(|_| unavailable())?;
            match sessions.get_mut(id) {
                Some(session) => session.exited().map_err(|_| uncertain())?,
                None => None,
            }
        };
        let identity = match table {
            Some(table) => {
                if pid_alive(receipt.pid) != Some(true) {
                    Some(false)
                } else {
                    match table.snapshot() {
                        None => None,
                        Some(processes) => match processes.get(&receipt.pid) {
                            Some(cmd) => Some(command_matches(cmd, &folder, &receipt.binary_path)),
                            None => process_identity(receipt.pid, &folder, &receipt.binary_path),
                        },
                    }
                }
            }
            None => process_identity(receipt.pid, &folder, &receipt.binary_path),
        };
        match identity {
            Some(true) => {
                if receipt.port == 0 {
                    if shardx::singleton_lock_held(&folder, receipt.pid) {
                        return Ok(WindowState::Running);
                    }
                    return Ok(WindowState::Unknown);
                }
                let endpoint = CdpEndpoint::from_port(receipt.port);
                if endpoint
                    .is_ok_and(|endpoint| endpoint.matches_debugger_path(&receipt.debugger_path))
                {
                    return Ok(WindowState::Running);
                }
                Ok(WindowState::Unknown)
            }
            Some(false) if exited.unwrap_or(pid_alive(receipt.pid) == Some(false)) => {
                self.clear_stale_markers(&folder, receipt.pid)?;
                fs::remove_file(running).map_err(|_| uncertain())?;
                sync_directory(&folder)?;
                if let Some(mut session) =
                    self.sessions.lock().map_err(|_| unavailable())?.remove(id)
                {
                    session.detach();
                }
                Ok(WindowState::Stopped)
            }
            _ => Ok(WindowState::Unknown),
        }
    }

    fn stopped(&self, id: &str) -> BrowserResult<()> {
        match self.state(id)? {
            WindowState::Stopped => Ok(()),
            WindowState::Unknown => Err(uncertain()),
            _ => Err(BrowserError::new("profile_busy", "请先停止窗口")),
        }
    }

    fn clear_stale_markers(&self, folder: &Path, pid: u32) -> BrowserResult<()> {
        #[cfg(windows)]
        let _ = pid;
        #[cfg(unix)]
        match fs::symlink_metadata(folder.join("SingletonLock")) {
            Ok(meta) if meta.file_type().is_symlink() => {
                let link = fs::read_link(folder.join("SingletonLock")).map_err(|_| uncertain())?;
                if !link.to_string_lossy().ends_with(&format!("-{pid}")) {
                    return Err(uncertain());
                }
            }
            Ok(_) => return Err(uncertain()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(uncertain()),
        }
        #[cfg(windows)]
        if folder.join("SingletonLock").exists() {
            return Err(uncertain());
        }
        for name in ["SingletonLock", "DevToolsActivePort"] {
            match fs::remove_file(folder.join(name)) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err(uncertain()),
            }
        }
        Ok(())
    }

    fn validate_sync_group_inner(
        &self,
        connection: &BrowserConnection,
        records: &[WindowRecord],
    ) -> BrowserResult<()> {
        Self::check(connection)?;
        if records.len() < 2 {
            return Err(sync_error("同步组至少需要两个 Profile"));
        }
        let mut seen = std::collections::HashSet::new();
        if records.iter().any(|record| !seen.insert(&record.id)) {
            return Err(sync_error("同步组不能重复包含同一个 Profile"));
        }
        let mut mobile = Vec::new();
        let mut desktop = Vec::new();
        for record in records {
            let profile = self.editable_profile(connection, record)?;
            if profile.claims_mobile() {
                let screen = profile
                    .config
                    .get("screen")
                    .and_then(|screen| {
                        Some((
                            screen.get("width")?.as_i64()?,
                            screen.get("height")?.as_i64()?,
                        ))
                    })
                    .filter(|(width, height)| *width > 0 && *height > 0)
                    .map(|(width, height)| format!("{width}x{height}"))
                    .unwrap_or_else(|| "未知屏幕".into());
                mobile.push((record.name.clone(), screen));
            } else {
                desktop.push(record.name.clone());
            }
        }
        if !mobile.is_empty() && !desktop.is_empty() {
            return Err(sync_error(format!(
                "同步组不能混合手机与桌面 Profile。手机：{}；桌面：{}",
                mobile
                    .iter()
                    .map(|(name, _)| name.as_str())
                    .collect::<Vec<_>>()
                    .join("、"),
                desktop.join("、")
            )));
        }
        if !mobile.is_empty() {
            let sizes: std::collections::BTreeSet<&str> =
                mobile.iter().map(|(_, size)| size.as_str()).collect();
            if sizes.len() > 1 {
                return Err(sync_error(format!(
                    "手机同步组必须使用相同屏幕尺寸：{}",
                    mobile
                        .iter()
                        .map(|(name, size)| format!("{name} ({size})"))
                        .collect::<Vec<_>>()
                        .join("、")
                )));
            }
        }
        Ok(())
    }

    fn launch_with_sync(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        proxy: &ResolvedProxy,
        sync_group: Option<&str>,
        headless: bool,
        automation: bool,
    ) -> BrowserResult<()> {
        self.launch_with_sync_checked(
            connection, record, proxy, sync_group, headless, automation, None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn launch_with_sync_checked(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        proxy: &ResolvedProxy,
        sync_group: Option<&str>,
        headless: bool,
        automation: bool,
        cancelled: Option<&(dyn Fn() -> bool + Sync)>,
    ) -> BrowserResult<()> {
        if let Some(group) = sync_group {
            crate::core::automation::sync_bus::validate_group_name(group)?;
        }
        let _guard = self.operations.lock().map_err(|_| unavailable())?;
        let _library_guard = crate::core::shardbrowser_extensions::library_launch_guard()?;
        let (folder, version) = self.record(connection, record)?;
        self.stopped(&record.id)?;
        if proxy.mode != record.proxy_mode || proxy.mode == ProxyMode::Provider {
            return Err(BrowserError::new("invalid_config", "窗口代理来源无效"));
        }
        let address = match proxy.mode {
            ProxyMode::Direct if proxy.connection_url.is_none() => None,
            ProxyMode::Manual | ProxyMode::Plugin => Some(
                proxy
                    .connection_url
                    .clone()
                    .ok_or_else(|| BrowserError::new("invalid_config", "代理未就绪，已阻止启动"))?,
            ),
            _ => {
                return Err(BrowserError::new(
                    "invalid_config",
                    "代理未就绪，已阻止启动",
                ));
            }
        };
        let app_proxy = self.kernels.app_network_proxy_url();
        crate::core::browser::widevine::prepare_for_launch(
            &self.root,
            &folder,
            &version,
            app_proxy.as_deref(),
        );
        let change_ip_proxy_id = if proxy.mode == ProxyMode::Direct {
            None
        } else {
            record.proxy_id.as_deref().and_then(|id| {
                let database = self.database.as_ref()?;
                ProxyLibrary::new(database.clone())
                    .rotation_get(id)
                    .ok()
                    .flatten()
                    .map(|_| id.to_owned())
            })
        };
        let workbench = self
            .database
            .as_deref()
            .and_then(|database| crate::core::workbench_settings::load_from_path(database).ok());
        let change_ip_key = change_ip_proxy_id.as_ref().and_then(|_| {
            workbench
                .as_ref()
                .and_then(|settings| settings.change_ip_hotkey.clone())
        });
        let sdk = self
            .kernels
            .pinned_with_profiles(&version, Some(self.root.clone()))
            .map_err(|_| unavailable())?;
        let profile = self.editable_profile(connection, record)?;
        if let Some(database) = &self.database {
            let _profile_lock = sdk
                .lock_stopped_profile(&record.id)
                .map_err(|_| uncertain())?;
            crate::core::shardbrowser_bookmarks::apply_for_profile(
                database,
                &connection.id,
                &record.id,
                &folder,
            )?;
        }
        let real_screen = workbench
            .as_ref()
            .is_some_and(|settings| settings.screen_resolution_mode == "real");
        let (mut profile, mut options) =
            launch_profile_with_screen(profile, &record.settings, real_screen)?;
        options.headless = headless;
        // Older profiles keep their fingerprint without the full editor block.
        // Apply the launch-only switches here as well, so they do not silently
        // miss the camera, host-screen, crash-bubble or WebRTC settings.
        options.camera = match record.settings.shardbrowser_camera.as_deref() {
            Some("host" | "obs") => false,
            Some("virtual") => true,
            _ => workbench
                .as_ref()
                .is_none_or(|settings| settings.camera_enabled),
        };
        options.hide_profile_name = workbench
            .as_ref()
            .is_some_and(|settings| !settings.show_profile_name);
        options.hide_crash_restore_bubble = true;
        options.real_screen = real_screen
            && !profile.claims_mobile()
            && profile
                .config
                .pointer("/_meta/screen_custom")
                .and_then(serde_json::Value::as_bool)
                != Some(true);
        options.android_media = profile
            .config
            .pointer("/_meta/android_media")
            .and_then(serde_json::Value::as_bool)
            == Some(true);
        options.webrtc = Some(
            match profile
                .config
                .get("webrtc")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("auto")
            {
                "auto" => WebRtcMode::Auto,
                "block" => WebRtcMode::Block,
                "tcp_only" | "replace" => WebRtcMode::TcpOnly,
                _ => return Err(BrowserError::new("invalid_config", "WebRTC 配置无效")),
            },
        );
        // The Raccoon record owns the display name and pill color; keep the
        // engine config and generated icon in step with top-level metadata.
        profile.config["name"] = json!(record.name);
        options
            .extra_args
            .retain(|arg| !arg.starts_with("--shardx-profile-pill-color="));
        match record.effective_color() {
            Some(color) => {
                if !profile
                    .config
                    .get("_meta")
                    .is_some_and(serde_json::Value::is_object)
                {
                    profile.config["_meta"] = json!({});
                }
                profile.config["_meta"]["color"] = json!(color);
                options
                    .extra_args
                    .push(format!("--shardx-profile-pill-color={color}"));
            }
            None => {
                if let Some(meta) = profile
                    .config
                    .get_mut("_meta")
                    .and_then(serde_json::Value::as_object_mut)
                {
                    meta.remove("color");
                }
            }
        }
        match crate::core::browser::shardbrowser_icon::ensure_profile_icon(
            &self.root,
            &profile.config,
        ) {
            Ok(icon) => options.profile_icon = Some(icon),
            Err(error) => eprintln!("[raccoon] profile icon unavailable: {error}"),
        }
        if record.settings.shardbrowser_camera.as_deref() == Some("obs") {
            crate::core::browser::shardbrowser_obs_camera::prepare_obs_camera_launch(
                &self.root,
                &record.id,
                &mut profile.config,
                &mut options,
            )?;
        }
        let (extensions, extension_library) =
            crate::core::shardbrowser_extensions::launch_paths(&self.root, record)?;
        options.extensions = extensions;
        options.extension_library = Some(extension_library);
        if crate::core::shardbrowser_extensions::profile_has_companion_extension(record) {
            let companion_root = crate::core::shardbrowser_extensions::companion_extension_root(
                &self.root,
                &connection.id,
            )?;
            let companion_env = crate::core::companion_bridge::prepare_shardbrowser_launch(
                &connection.id,
                &record.id,
                &folder,
                &companion_root,
            )?;
            options.env.extend(companion_env);
        }
        options.change_ip = change_ip_proxy_id.is_some();
        options.change_ip_key = change_ip_key;
        options.geo_custom_url = workbench
            .as_ref()
            .and_then(|settings| settings.geo_custom_url.clone());
        options.stun_server = workbench
            .as_ref()
            .and_then(|settings| settings.stun_server.clone());
        options
            .extra_args
            .extend(crate::core::automation::sync_bus::launch_args(
                &connection.id,
                &record.id,
                sync_group,
                change_ip_proxy_id.as_deref(),
            )?);
        if let Some(settings) = &workbench {
            options.extra_args.extend(
                crate::core::launch_args::parse_with_allowlist(
                    &settings.extra_launch_args,
                    &settings.shardbrowser_launch_arg_allowlist,
                )
                .map_err(|message| BrowserError::new("invalid_config", message))?,
            );
        }
        let allowlist = workbench
            .as_ref()
            .map(|settings| settings.shardbrowser_launch_arg_allowlist.as_str())
            .unwrap_or_default();
        options.extra_args.extend(
            crate::core::launch_args::parse_with_allowlist(
                &record.settings.extra_launch_args,
                allowlist,
            )
            .map_err(|message| BrowserError::new("invalid_config", message))?,
        );
        options.proxy = address;
        options.require_proxy_geo = proxy.mode != ProxyMode::Direct;
        // QUIC and an automatic WebRTC policy follow a live SOCKS5 UDP check in
        // the SDK. Forcing either here would make a UDP-capable proxy look like
        // a TCP-only one and needlessly disable QUIC.
        options.user_data_dir = Some(self.root.clone());
        let enable_cdp = automation || headless || sync_group.is_some();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| unavailable())?;
        let mut session = match (enable_cdp, cancelled) {
            (true, Some(cancelled)) => {
                runtime.block_on(sdk.launch_pinned_cdp_checked(profile, options, cancelled))
            }
            (true, None) => runtime.block_on(sdk.launch_pinned_cdp(profile, options)),
            (false, Some(cancelled)) => {
                runtime.block_on(sdk.launch_pinned_checked(profile, options, cancelled))
            }
            (false, None) => runtime.block_on(sdk.launch_pinned(profile, options)),
        }
        .map_err(launch_failure)?;
        let persist = (|| {
            if session.user_data_dir != folder {
                return Err(uncertain());
            }
            let (port, debugger_path) = if enable_cdp {
                let url = url::Url::parse(session.cdp_url.as_deref().ok_or_else(unavailable)?)
                    .map_err(|_| unavailable())?;
                let port = url.port().ok_or_else(unavailable)?;
                let endpoint = CdpEndpoint::from_port(port)?;
                if !endpoint.matches_debugger_path(url.path()) {
                    return Err(unavailable());
                }
                (port, url.path().to_owned())
            } else {
                if !shardx::singleton_lock_held(&folder, session.pid) {
                    return Err(unavailable());
                }
                (0, String::new())
            };
            let receipt = RunningReceipt {
                pid: session.pid,
                profile_id: record.id.clone(),
                binary_path: record.binary_path.clone().ok_or_else(unavailable)?,
                port,
                debugger_path,
            };
            write_receipt(&folder.join("running.json"), &receipt)?;
            Ok(())
        })();
        if let Err(error) = persist {
            if runtime.block_on(session.stop()).is_ok() && pid_alive(session.pid) == Some(false) {
                let _ = fs::remove_file(folder.join("running.json"));
                let _ = self.clear_stale_markers(&folder, session.pid);
            }
            return Err(error);
        }
        self.sessions
            .lock()
            .map_err(|_| unavailable())?
            .insert(record.id.clone(), session);
        Ok(())
    }
}

impl BrowserProvider for ShardBrowserProvider {
    fn id(&self) -> BrowserProviderId {
        BrowserProviderId::ShardBrowser
    }
    fn capabilities(&self) -> BrowserCapabilities {
        BrowserCapabilities {
            create: true,
            update: true,
            delete_environment: true,
            attach: false,
            manual_proxy: true,
            proxy_plugin: true,
            geoip: true,
            fingerprint_seed: true,
            kernel_selection: true,
            transfer: false,
            bookmarks: true,
            extensions: true,
        }
    }
    fn probe(&self, connection: &BrowserConnection) -> BrowserResult<ProviderProbe> {
        Self::check(connection)?;
        let has_kernel = self
            .kernels
            .installed()
            .map(|installed| !installed.is_empty())
            .unwrap_or(false);
        Ok(ProviderProbe {
            connected: true,
            message: if has_kernel {
                "内核已就绪"
            } else {
                "尚未安装内核，仍可创建 Profile；后台会自动下载，启动前需完成安装"
            }
            .into(),
            scope_id: Some(SHARDBROWSER_CONNECTION_ID.into()),
            capabilities: self.capabilities(),
        })
    }
    fn list_profiles(&self, connection: &BrowserConnection) -> BrowserResult<Vec<RemoteProfile>> {
        Self::check(connection)?;
        Ok(Vec::new())
    }
    fn list_groups(&self, connection: &BrowserConnection) -> BrowserResult<Vec<ProviderGroup>> {
        Self::check(connection)?;
        Ok(Vec::new())
    }
    fn create_profile(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        operation_id: &str,
    ) -> BrowserResult<CreatedProfile> {
        Self::check(connection)?;
        validate_supported_settings(&record.settings)?;
        if record.settings.fingerprint_seed.is_none() {
            return Err(BrowserError::new("invalid_config", "缺少指纹种子"));
        }
        if record.binding.provider_id != self.id()
            || record.binding.connection_id != connection.id
            || record.binding.profile_id != record.id
            || record.proxy_mode == ProxyMode::Provider
        {
            return Err(BrowserError::new(
                "invalid_config",
                "窗口绑定或代理来源无效",
            ));
        }
        uuid::Uuid::parse_str(operation_id)
            .map_err(|_| BrowserError::new("invalid_config", "操作 ID 无效"))?;
        crate::core::shardbrowser_extensions::validate_profile_selection(&self.root, record)?;
        let _guard = self.operations.lock().map_err(|_| unavailable())?;
        let folder = self.folder(&record.id)?;
        if marker_exists(&self.intent_path(operation_id)?)? {
            let receipt = self.recover_create(operation_id)?.ok_or_else(uncertain)?;
            if receipt.window_id != record.id
                || receipt.fingerprint_seed != record.settings.fingerprint_seed
                || receipt.cpu_cores != record.settings.cpu_cores
                || receipt.config_sha256 != config_digest(record.settings.shardbrowser.as_ref())?
                || record
                    .kernel_version
                    .as_ref()
                    .is_some_and(|version| version != &receipt.version)
            {
                return Err(uncertain());
            }
            return Ok(CreatedProfile {
                profile_id: record.id.clone(),
                kernel_version: Some(receipt.version),
                binary_path: Some(receipt.binary_path),
                provider_config: json!({"managed":true}),
            });
        }
        if let Some(receipt) = self.receipt(&record.id)? {
            if receipt.operation_id == operation_id
                && receipt
                    .fingerprint_seed
                    .is_none_or(|seed| Some(seed) == record.settings.fingerprint_seed)
                && receipt.cpu_cores == record.settings.cpu_cores
                && receipt.config_sha256 == config_digest(record.settings.shardbrowser.as_ref())?
                && receipt.version == record.kernel_version.as_deref().unwrap_or(&receipt.version)
                && receipt.profile_sha256 == self.profile_digest(&record.id)?
                && receipt.binary_path
                    == self
                        .kernels
                        .pinned(&receipt.version)
                        .map_err(|_| uncertain())?
                        .runtime
                        .binary_path()
            {
                return Ok(CreatedProfile {
                    profile_id: record.id.clone(),
                    kernel_version: Some(receipt.version),
                    binary_path: Some(receipt.binary_path),
                    provider_config: json!({"managed":true}),
                });
            }
            return Err(uncertain());
        }
        if folder.exists() {
            return Err(uncertain());
        }
        let version = self
            .kernels
            .ensure_installed_foreground(record.kernel_version.as_deref())
            .map_err(|message| BrowserError::new("unavailable", message))?;
        let selected = self
            .kernels
            .installed()
            .map_err(|_| unavailable())?
            .into_iter()
            .find(|entry| entry.version == version)
            .ok_or_else(unavailable)?;
        let sdk = self
            .kernels
            .pinned_with_profiles(&selected.version, Some(self.root.clone()))
            .map_err(|_| unavailable())?;
        fs::create_dir_all(&self.root).map_err(|_| unavailable())?;
        let intent = CreateIntent {
            window_id: record.id.clone(),
            operation_id: operation_id.into(),
            version: selected.version.clone(),
            binary_path: selected.binary_path.clone(),
            fingerprint_seed: record.settings.fingerprint_seed.ok_or_else(unavailable)?,
            cpu_cores: record.settings.cpu_cores,
            created_at: record.created_at,
            name: record.name.clone(),
            shardbrowser: record.settings.shardbrowser.clone(),
        };
        // The intent survives a crash between freezing profile.json and writing create.json.
        write_receipt(&self.intent_path(operation_id)?, &intent)?;
        // SDK owns exclusive directory creation. A partial identity is never rerolled.
        let profile_json = folder.join("profile.json");
        invalidate_profile_digest(&profile_json);
        let seed = record.settings.fingerprint_seed.ok_or_else(unavailable)?;
        match &record.settings.shardbrowser {
            Some(config) => sdk.create_pinned_profile_config(config.clone(), &record.id, seed),
            None => sdk.create_pinned_profile(None, &record.id, seed),
        }
        .map_err(|_| uncertain())?;
        invalidate_profile_digest(&profile_json);
        let receipt = Receipt {
            window_id: record.id.clone(),
            operation_id: operation_id.into(),
            version: selected.version.clone(),
            binary_path: selected.binary_path.clone(),
            profile_sha256: self.profile_digest(&record.id)?,
            created_at: record.created_at,
            name: record.name.clone(),
            fingerprint_seed: record.settings.fingerprint_seed,
            cpu_cores: record.settings.cpu_cores,
            config_sha256: config_digest(record.settings.shardbrowser.as_ref())?,
        };
        write_receipt(&folder.join("create.json"), &receipt)?;
        Ok(CreatedProfile {
            profile_id: record.id.clone(),
            kernel_version: Some(selected.version),
            binary_path: Some(selected.binary_path),
            provider_config: json!({"managed":true}),
        })
    }
    fn update_profile(
        &self,
        connection: &BrowserConnection,
        before: &WindowRecord,
        after: &WindowRecord,
    ) -> BrowserResult<()> {
        crate::core::shardbrowser_extensions::validate_profile_selection(&self.root, after)?;
        let _guard = self.operations.lock().map_err(|_| unavailable())?;
        self.record(connection, before)?;
        self.record(connection, after)?;
        if before.settings.shardbrowser.is_some() && after.settings.shardbrowser.is_none() {
            return Err(BrowserError::new("invalid_config", "完整指纹配置不能移除"));
        }
        self.editable_profile(connection, after)?;
        if before.binding != after.binding
            || before.kernel_version != after.kernel_version
            || before.id != after.id
            || !crate::core::window_store::same_managed_binary_binding(
                &before.binary_path,
                &after.binary_path,
            )
            || before.settings.fingerprint_seed != after.settings.fingerprint_seed
            || before.settings.cpu_cores != after.settings.cpu_cores
            || before.settings.operating_system != after.settings.operating_system
            || before.settings.alias_engine != after.settings.alias_engine
        {
            return Err(BrowserError::new(
                "invalid_config",
                "浏览器身份创建后不可修改",
            ));
        }
        match self.state(&before.id)? {
            WindowState::Stopped | WindowState::Running => Ok(()),
            WindowState::Unknown => Err(uncertain()),
            _ => Err(BrowserError::new(
                "profile_busy",
                "请等待窗口完成启动或停止后再修改配置",
            )),
        }
    }
    fn prepare_update_evidence(
        &self,
        _: &WindowRecord,
        _: &WindowRecord,
    ) -> BrowserResult<UpdateEvidence> {
        UpdateEvidence::from_fields(self.id(), &json!({}))
    }
    fn delete_profile(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<()> {
        let _guard = self.operations.lock().map_err(|_| unavailable())?;
        let (folder, _) = self.record(connection, record)?;
        self.stopped(&record.id)?;
        let meta = fs::symlink_metadata(&folder).map_err(|_| uncertain())?;
        if !meta.is_dir() || meta.file_type().is_symlink() {
            return Err(uncertain());
        }
        let sdk = self
            .kernels
            .pinned_with_profiles(
                record.kernel_version.as_deref().ok_or_else(unavailable)?,
                Some(self.root.clone()),
            )
            .map_err(|_| unavailable())?;
        let profile_json = folder.join("profile.json");
        invalidate_profile_digest(&profile_json);
        sdk.delete_profile(&record.id).map_err(|_| uncertain())?;
        invalidate_profile_digest(&profile_json);
        sync_directory(&self.root)
    }
    fn start_profile(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        proxy: &ResolvedProxy,
    ) -> BrowserResult<()> {
        self.launch_with_sync(connection, record, proxy, None, false, false)
    }
    fn start_profile_checked(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        proxy: &ResolvedProxy,
        sync_group: Option<&str>,
        headless: bool,
        cancelled: &(dyn Fn() -> bool + Sync),
    ) -> BrowserResult<()> {
        let sync_group = if headless { None } else { sync_group };
        self.launch_with_sync_checked(
            connection,
            record,
            proxy,
            sync_group,
            headless,
            headless || sync_group.is_some(),
            Some(cancelled),
        )
    }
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
        let sync_group = if headless { None } else { sync_group };
        self.launch_with_sync_checked(
            connection,
            record,
            proxy,
            sync_group,
            headless,
            automation || headless || sync_group.is_some(),
            Some(cancelled),
        )
    }
    fn start_profile_headless(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        proxy: &ResolvedProxy,
    ) -> BrowserResult<()> {
        self.launch_with_sync(connection, record, proxy, None, true, true)
    }
    fn validate_sync_group(
        &self,
        connection: &BrowserConnection,
        records: &[WindowRecord],
    ) -> BrowserResult<()> {
        self.validate_sync_group_inner(connection, records)
    }
    fn start_profile_synced(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        proxy: &ResolvedProxy,
        sync_group: &str,
    ) -> BrowserResult<()> {
        self.launch_with_sync(connection, record, proxy, Some(sync_group), false, true)
    }
    fn stop_profile(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<()> {
        let _guard = self.operations.lock().map_err(|_| unavailable())?;
        let (folder, _) = self.record(connection, record)?;
        if self.state(&record.id)? == WindowState::Stopped {
            return Ok(());
        }
        if self.state(&record.id)? != WindowState::Running {
            return Err(uncertain());
        }
        let mut sessions = self.sessions.lock().map_err(|_| unavailable())?;
        if let Some(session) = sessions.get_mut(&record.id) {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|_| unavailable())?;
            runtime.block_on(session.stop()).map_err(|_| uncertain())?;
        } else {
            let receipt: RunningReceipt = serde_json::from_slice(
                &fs::read(folder.join("running.json")).map_err(|_| uncertain())?,
            )
            .map_err(|_| uncertain())?;
            if process_identity(receipt.pid, &folder, &receipt.binary_path) != Some(true) {
                return Err(uncertain());
            }
            if receipt.port > 0 && !receipt.debugger_path.is_empty() {
                let runtime = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .map_err(|_| unavailable())?;
                let websocket = format!("ws://127.0.0.1:{}{}", receipt.port, receipt.debugger_path);
                runtime.block_on(shardx::request_browser_close(&websocket));
                let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
                while pid_alive(receipt.pid) != Some(false) && std::time::Instant::now() < until {
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
            }
            if pid_alive(receipt.pid) != Some(false) {
                if process_identity(receipt.pid, &folder, &receipt.binary_path) != Some(true) {
                    return Err(uncertain());
                }
                stop_process(receipt.pid)?;
            }
        }
        drop(sessions);
        let until = std::time::Instant::now() + std::time::Duration::from_secs(12);
        while pid_alive_from_receipt(&folder) {
            if std::time::Instant::now() >= until {
                return Err(uncertain());
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        if self.state(&record.id)? == WindowState::Stopped {
            Ok(())
        } else {
            Err(uncertain())
        }
    }
    fn observe_profiles(
        &self,
        connection: &BrowserConnection,
        records: &[WindowRecord],
    ) -> BrowserResult<ObservedProfiles> {
        Self::check(connection)?;
        let _guard = self.operations.lock().map_err(|_| unavailable())?;
        let mut states = HashMap::new();
        let mut processes = ProcessTable::default();
        for record in records {
            if record.protected && !self.folder(&record.id).is_ok_and(|dir| dir.exists()) {
                states.insert(record.id.clone(), WindowState::Stopped);
                continue;
            }
            let state = match self
                .record(connection, record)
                .and_then(|_| self.state_with_processes(&record.id, Some(&mut processes)))
            {
                Ok(state) => state,
                Err(_) => WindowState::Unknown,
            };
            states.insert(record.id.clone(), state);
        }
        Ok(ObservedProfiles {
            states,
            profiles: Vec::new(),
        })
    }
    fn reconcile_create(
        &self,
        connection: &BrowserConnection,
        operation_id: &str,
    ) -> BrowserResult<Option<RemoteProfile>> {
        Self::check(connection)?;
        let _guard = self.operations.lock().map_err(|_| unavailable())?;
        if let Some(receipt) = self.recover_create(operation_id)? {
            return Ok(Some(Self::remote(receipt)));
        }
        if !self.root.try_exists().map_err(|_| uncertain())? {
            return Ok(None);
        }
        for entry in fs::read_dir(&self.root).map_err(|_| uncertain())? {
            let entry = entry.map_err(|_| uncertain())?;
            let id = entry.file_name().to_string_lossy().into_owned();
            if uuid::Uuid::parse_str(&id).is_err() {
                continue;
            }
            if let Some(receipt) = self.receipt(&id)?
                && receipt.operation_id == operation_id
            {
                if receipt.profile_sha256 != self.profile_digest(&receipt.window_id)?
                    || self
                        .kernels
                        .pinned(&receipt.version)
                        .map_err(|_| uncertain())?
                        .runtime
                        .binary_path()
                        != receipt.binary_path
                {
                    return Err(uncertain());
                }
                return Ok(Some(Self::remote(receipt)));
            }
        }
        Ok(None)
    }
    fn reconcile_update(
        &self,
        connection: &BrowserConnection,
        before: &WindowRecord,
        after: &WindowRecord,
        evidence: &UpdateEvidence,
    ) -> BrowserResult<bool> {
        evidence.validate(self.id())?;
        self.update_profile(connection, before, after)?;
        Ok(true)
    }
    fn reconcile_delete(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<bool> {
        Self::check(connection)?;
        let _guard = self.operations.lock().map_err(|_| unavailable())?;
        if record.binding.provider_id != self.id()
            || record.binding.connection_id != connection.id
            || record.binding.profile_id != record.id
        {
            return Err(BrowserError::new("scope_mismatch", "窗口绑定无效"));
        }
        Ok(!marker_exists(&self.folder(&record.id)?)?)
    }
    fn automation_session(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<AutomationSession> {
        let _guard = self.operations.lock().map_err(|_| unavailable())?;
        let (folder, _) = self.record(connection, record)?;
        if self.state(&record.id)? != WindowState::Running {
            return Err(unavailable());
        }
        let receipt: RunningReceipt = serde_json::from_slice(
            &fs::read(folder.join("running.json")).map_err(|_| unavailable())?,
        )
        .map_err(|_| unavailable())?;
        if receipt.port == 0 {
            return Err(BrowserError::new(
                "unavailable",
                "当前 Profile 以纯人工模式运行（未开启调试端口）；如需执行自动化任务，请先停止窗口后按需启动",
            ));
        }
        Ok(AutomationSession::Cdp(CdpEndpoint::from_port(
            receipt.port,
        )?))
    }
}

fn pid_alive_from_receipt(folder: &Path) -> bool {
    fs::read(folder.join("running.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<RunningReceipt>(&bytes).ok())
        .and_then(|receipt| pid_alive(receipt.pid))
        .unwrap_or(true)
}
fn pid_alive(pid: u32) -> Option<bool> {
    Some(shardx::process_alive(pid))
}
fn command_matches(line: &str, folder: &Path, binary: &Path) -> bool {
    let binary = binary.to_string_lossy();
    let line = line.trim();
    let executable = line
        .strip_prefix(binary.as_ref())
        .is_some_and(|tail| tail.starts_with(' '))
        || line
            .strip_prefix(&format!("\"{binary}\""))
            .is_some_and(|tail| tail.starts_with(' '));
    let argument = format!("--user-data-dir={}", folder.display());
    let directory = line.match_indices(&argument).any(|(offset, _)| {
        let prefix = &line[..offset];
        let tail = &line[offset + argument.len()..];
        (prefix.ends_with(' ') || prefix.ends_with('"'))
            && (tail.is_empty() || tail.starts_with(' ') || tail.starts_with('"'))
    });
    executable && directory
}

#[cfg(any(unix, test))]
fn parse_ps_snapshot(stdout: &str) -> HashMap<u32, String> {
    let mut processes = HashMap::new();
    for line in stdout.lines() {
        let trimmed = line.trim_start();
        if trimmed.is_empty() {
            continue;
        }
        match trimmed.find(char::is_whitespace) {
            Some(split_idx) => {
                if let Ok(pid) = trimmed[..split_idx].parse::<u32>()
                    && pid > 0
                {
                    let command = trimmed[split_idx..].trim_start().to_owned();
                    processes.insert(pid, command);
                }
            }
            None => {
                if let Ok(pid) = trimmed.parse::<u32>()
                    && pid > 0
                {
                    processes.insert(pid, String::new());
                }
            }
        }
    }
    processes
}

#[cfg(any(windows, test))]
fn parse_windows_process_json(stdout: &[u8]) -> Option<HashMap<u32, String>> {
    let stdout = stdout.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(stdout);
    let trimmed = stdout.trim_ascii();
    if trimmed.is_empty() {
        return Some(HashMap::new());
    }
    let value: serde_json::Value = serde_json::from_slice(trimmed).ok()?;
    let mut processes = HashMap::new();
    let mut insert_row = |row: &serde_json::Value| -> Option<()> {
        let obj = row.as_object()?;
        let pid_val = obj
            .get("ProcessId")
            .or_else(|| obj.get("processId"))?
            .as_u64()?;
        let pid = u32::try_from(pid_val).ok()?;
        let cmd = match obj.get("CommandLine").or_else(|| obj.get("commandLine")) {
            None | Some(serde_json::Value::Null) => String::new(),
            Some(serde_json::Value::String(s)) => s.clone(),
            _ => return None,
        };
        if pid > 0 {
            processes.insert(pid, cmd);
        }
        Some(())
    };
    match &value {
        serde_json::Value::Null => {}
        serde_json::Value::Object(_) => {
            insert_row(&value)?;
        }
        serde_json::Value::Array(rows) => {
            for row in rows {
                insert_row(row)?;
            }
        }
        _ => return None,
    }
    Some(processes)
}

#[cfg(unix)]
fn snapshot_processes() -> Option<HashMap<u32, String>> {
    let output = Command::new("/bin/ps")
        .args(["-axww", "-o", "pid=,command="])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    Some(parse_ps_snapshot(&stdout))
}

#[cfg(windows)]
fn snapshot_processes() -> Option<HashMap<u32, String>> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let output = Command::new("powershell")
        .creation_flags(CREATE_NO_WINDOW)
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; \
             $ErrorActionPreference = 'Stop'; \
             Get-CimInstance Win32_Process | Select-Object ProcessId, CommandLine | ConvertTo-Json -Compress",
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_windows_process_json(&output.stdout)
}

#[cfg(unix)]
fn process_identity(pid: u32, folder: &Path, binary: &Path) -> Option<bool> {
    if pid_alive(pid) != Some(true) {
        return Some(false);
    }
    let output = Command::new("/bin/ps")
        .args(["-ww", "-p", &pid.to_string(), "-o", "command="])
        .output()
        .ok()?;
    let line = String::from_utf8(output.stdout).ok()?;
    Some(output.status.success() && command_matches(&line, folder, binary))
}
#[cfg(windows)]
fn process_identity(pid: u32, folder: &Path, binary: &Path) -> Option<bool> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    if pid_alive(pid) != Some(true) {
        return Some(false);
    }
    let output = Command::new("powershell")
        .creation_flags(CREATE_NO_WINDOW)
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            &format!(
                "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; (Get-CimInstance Win32_Process -Filter 'ProcessId = {pid}').CommandLine"
            ),
        ])
        .output()
        .ok()?;
    let line = String::from_utf8(output.stdout).ok()?;
    Some(output.status.success() && command_matches(&line, folder, binary))
}
#[cfg(unix)]
fn stop_process(pid: u32) -> BrowserResult<()> {
    let status = Command::new("/bin/kill")
        .args(["-TERM", &pid.to_string()])
        .status()
        .map_err(|_| uncertain())?;
    if status.success() {
        Ok(())
    } else {
        Err(uncertain())
    }
}
#[cfg(windows)]
fn stop_process(pid: u32) -> BrowserResult<()> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let status = Command::new("taskkill")
        .creation_flags(CREATE_NO_WINDOW)
        .args(["/PID", &pid.to_string(), "/T"])
        .status()
        .map_err(|_| uncertain())?;
    if status.success() {
        Ok(())
    } else {
        Err(uncertain())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile() -> Profile {
        Profile::new(
            json!({"navigator":{"platform":"macOS","language":"auto"},"timezone":"auto","geolocation":{"mode":"auto"}}),
            Some("fixture".into()),
        )
    }

    #[test]
    fn launch_maps_supported_fields_without_changing_saved_identity() {
        let saved = profile();
        let settings = WindowSettings {
            geoip: false,
            timezone: "Europe/Paris".into(),
            locale: "fr-FR".into(),
            viewport: "1440x900".into(),
            cpu_cores: Some(12),
            start_url: "https://example.com/".into(),
            ..Default::default()
        };
        let (launched, options) = launch_profile(saved.clone(), &settings).unwrap();
        assert_eq!(saved.config["timezone"], "auto");
        assert_eq!(launched.config["timezone"], "Europe/Paris");
        assert_eq!(launched.config["navigator"]["language"], "fr-FR");
        assert_eq!(
            launched.config["navigator"]["languages"],
            json!(["fr-FR", "fr"])
        );
        assert_eq!(launched.config["navigator"]["hardware_concurrency"], 12);
        assert_eq!(launched.config["window"]["inner_width"], 1440);
        assert_eq!(launched.config["window"]["inner_height"], 900);
        assert!(launched.config.get("geolocation").is_none());
        assert_eq!(options.screen_mode, Some(ScreenStrategy::Profile));
        assert_eq!(options.start_url.as_deref(), Some("https://example.com/"));
        assert!(!options.prefer_raccoon_start_page);
        assert!(!options.randomize);
    }

    #[test]
    fn shardbrowser_launch_requests_real_screen_without_rewriting_identity() {
        let saved = Profile::new(
            json!({
                "name": "Dawn Badger",
                "window": {"outer_width": 1728, "outer_height": 1079},
                "navigator": {"platform": "macOS", "language": "auto"},
                "timezone": "auto",
                "_meta": {"color": "#336699"}
            }),
            Some("fixture".into()),
        );
        let (_, options) = launch_profile_with_screen(
            saved,
            &WindowSettings {
                shardbrowser: Some(json!({"navigator": {"platform": "macOS"}})),
                ..Default::default()
            },
            true,
        )
        .unwrap();
        assert_eq!(options.screen_mode, Some(ScreenStrategy::Profile));
        assert!(options.real_screen);
        assert!(options.camera);
        assert!(options.hide_crash_restore_bubble);
        assert!(!options.hide_profile_name);
        assert!(!options.change_ip);
        assert!(options.sync_group.is_none());
        assert!(options.prefer_raccoon_start_page);
        assert!(
            !options
                .extra_args
                .iter()
                .any(|argument| argument.starts_with("--window-size"))
        );
        assert!(
            !options
                .extra_args
                .iter()
                .any(|argument| argument == "--start-maximized")
        );
        assert!(
            options
                .extra_args
                .iter()
                .any(|argument| argument == "--shardx-profile-pill-color=#336699")
        );
    }

    #[test]
    fn automatic_matching_and_offline_defaults_are_explicit() {
        let (automatic, _) = launch_profile(profile(), &WindowSettings::default()).unwrap();
        assert_eq!(automatic.config["timezone"], "auto");
        assert_eq!(automatic.config["navigator"]["language"], "auto");
        let (offline, _) = launch_profile(
            profile(),
            &WindowSettings {
                geoip: false,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(offline.config["timezone"], "UTC");
        assert_eq!(offline.config["navigator"]["language"], "en-US");
    }

    #[test]
    fn real_screen_switch_excludes_phones_and_hand_picked_screens() {
        let phone = Profile::new(
            json!({
                "client_hints": {"mobile": true, "platform": "Android"},
                "navigator": {"platform": "Linux armv8l", "language": "auto"},
                "timezone": "auto"
            }),
            Some("phone".into()),
        );
        let (_, options) = launch_profile_with_screen(
            phone,
            &WindowSettings {
                shardbrowser: Some(json!({"navigator": {"platform": "Android"}})),
                ..Default::default()
            },
            true,
        )
        .unwrap();
        assert!(!options.real_screen);

        let picked = Profile::new(
            json!({
                "navigator": {"platform": "macOS", "language": "auto"},
                "timezone": "auto",
                "_meta": {"screen_custom": true}
            }),
            Some("picked".into()),
        );
        let (_, options) = launch_profile_with_screen(
            picked,
            &WindowSettings {
                shardbrowser: Some(json!({"navigator": {"platform": "macOS"}})),
                ..Default::default()
            },
            true,
        )
        .unwrap();
        assert!(!options.real_screen);
    }

    #[test]
    fn per_profile_camera_source_controls_the_virtual_camera_switch() {
        let base = WindowSettings {
            shardbrowser: Some(json!({"navigator": {"platform": "macOS"}})),
            ..Default::default()
        };
        let (_, virtual_camera) = launch_profile(
            profile(),
            &WindowSettings {
                shardbrowser_camera: Some("virtual".into()),
                ..base.clone()
            },
        )
        .unwrap();
        assert!(virtual_camera.camera);

        let (_, host_camera) = launch_profile(
            profile(),
            &WindowSettings {
                shardbrowser_camera: Some("host".into()),
                ..base.clone()
            },
        )
        .unwrap();
        assert!(!host_camera.camera);

        let (_, obs_camera) = launch_profile(
            profile(),
            &WindowSettings {
                shardbrowser_camera: Some("obs".into()),
                ..base
            },
        )
        .unwrap();
        assert!(!obs_camera.camera);
    }

    #[test]
    fn unsupported_and_invalid_settings_fail_before_launch() {
        for os in ["windows", "macos", "linux"] {
            assert_eq!(
                launch_profile(
                    profile(),
                    &WindowSettings {
                        operating_system: os.into(),
                        ..Default::default()
                    }
                )
                .err()
                .unwrap()
                .code,
                "unsupported"
            );
        }
        for settings in [
            WindowSettings {
                locale: "en-US --proxy-server=direct".into(),
                ..Default::default()
            },
            WindowSettings {
                start_url: "file:///private/secret".into(),
                ..Default::default()
            },
            WindowSettings {
                cpu_cores: Some(0),
                ..Default::default()
            },
            WindowSettings {
                alias_engine: Some("firefox".into()),
                ..Default::default()
            },
        ] {
            assert!(launch_profile(profile(), &settings).is_err());
        }
    }

    #[test]
    fn restart_identity_requires_executable_and_complete_profile_argument() {
        let binary = Path::new("/Applications/Shard Browser/browser");
        let folder = Path::new("/profiles/abc");
        assert!(command_matches(
            "/Applications/Shard Browser/browser --user-data-dir=/profiles/abc --no-first-run",
            folder,
            binary
        ));
        assert!(command_matches(
            "\"/Applications/Shard Browser/browser\" \"--user-data-dir=/profiles/abc\"",
            folder,
            binary
        ));
        assert!(!command_matches(
            "/other --text=/Applications/Shard Browser/browser --user-data-dir=/profiles/abc",
            folder,
            binary
        ));
        assert!(!command_matches(
            "/Applications/Shard Browser/browser --user-data-dir=/profiles/abcdef",
            folder,
            binary
        ));
    }

    #[cfg(unix)]
    #[test]
    fn confirmed_exit_clears_receipt_and_dangling_lock_but_missing_evidence_stays_unknown() {
        let root = std::env::temp_dir().join(format!("raccoon-state-{}", uuid::Uuid::new_v4()));
        let provider = ShardBrowserProvider::new(
            root.join("profiles"),
            Arc::new(ShardKernelService::new(root.join("kernels"), None)),
        );
        let id = uuid::Uuid::new_v4().to_string();
        let folder = provider.folder(&id).unwrap();
        fs::create_dir_all(&folder).unwrap();
        let mut child = Command::new("/usr/bin/true").spawn().unwrap();
        let pid = child.id();
        child.wait().unwrap();
        std::os::unix::fs::symlink(format!("host-{pid}"), folder.join("SingletonLock")).unwrap();
        assert_eq!(provider.state(&id).unwrap(), WindowState::Unknown);
        let binary = root.join("browser");
        write_receipt(
            &folder.join("create.json"),
            &Receipt {
                window_id: id.clone(),
                operation_id: uuid::Uuid::new_v4().to_string(),
                version: "157.0.8103.39".into(),
                binary_path: binary.clone(),
                profile_sha256: "a".repeat(64),
                created_at: 1,
                name: "fixture".into(),
                fingerprint_seed: Some(123),
                cpu_cores: None,
                config_sha256: None,
            },
        )
        .unwrap();
        write_receipt(
            &folder.join("running.json"),
            &RunningReceipt {
                pid,
                profile_id: id.clone(),
                binary_path: binary.clone(),
                port: 12345,
                debugger_path: "/devtools/browser/fixture".into(),
            },
        )
        .unwrap();
        assert_eq!(provider.state(&id).unwrap(), WindowState::Stopped);
        assert!(!marker_exists(&folder.join("SingletonLock")).unwrap());
        assert!(!marker_exists(&folder.join("running.json")).unwrap());

        // Pure manual mode receipt (`port: 0, debugger_path: ""`) also cleans up cleanly on confirmed exit,
        // while rejecting malformed `port: 0` with non-empty `debugger_path` as Unknown.
        std::os::unix::fs::symlink(format!("host-{pid}"), folder.join("SingletonLock")).unwrap();
        write_receipt(
            &folder.join("running.json"),
            &RunningReceipt {
                pid,
                profile_id: id.clone(),
                binary_path: binary.clone(),
                port: 0,
                debugger_path: String::new(),
            },
        )
        .unwrap();
        assert_eq!(provider.state(&id).unwrap(), WindowState::Stopped);
        assert!(!marker_exists(&folder.join("SingletonLock")).unwrap());
        assert!(!marker_exists(&folder.join("running.json")).unwrap());

        write_receipt(
            &folder.join("running.json"),
            &RunningReceipt {
                pid,
                profile_id: id.clone(),
                binary_path: binary,
                port: 0,
                debugger_path: "/devtools/browser/invalid".into(),
            },
        )
        .unwrap();
        assert_eq!(provider.state(&id).unwrap(), WindowState::Unknown);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn recovery_refuses_incomplete_or_mismatched_evidence() {
        let root = std::env::temp_dir().join(format!("raccoon-recovery-{}", uuid::Uuid::new_v4()));
        let kernels = Arc::new(ShardKernelService::new(root.join("kernels"), None));
        let provider = ShardBrowserProvider::new(root.join("profiles"), kernels);
        let id = uuid::Uuid::new_v4().to_string();
        let operation = uuid::Uuid::new_v4().to_string();
        fs::create_dir_all(provider.folder(&id).unwrap()).unwrap();
        assert!(provider.recover_create(&operation).unwrap().is_none());
        let intent = CreateIntent {
            window_id: id.clone(),
            operation_id: operation.clone(),
            version: "157.0.8103.39".into(),
            binary_path: root.join("browser"),
            fingerprint_seed: 123,
            cpu_cores: None,
            created_at: 1,
            name: "test".into(),
            shardbrowser: None,
        };
        write_receipt(&provider.intent_path(&operation).unwrap(), &intent).unwrap();
        assert!(provider.recover_create(&operation).is_err());
        fs::write(
            provider.folder(&id).unwrap().join("profile.json"),
            b"{truncated",
        )
        .unwrap();
        assert!(provider.recover_create(&operation).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn receipts_publish_complete_json_and_never_replace_evidence() {
        let root = std::env::temp_dir().join(format!("raccoon-receipt-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("create.json");
        write_receipt(&path, &json!({"operation":1})).unwrap();
        assert!(write_receipt(&path, &json!({"operation":2})).is_err());
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&fs::read(path).unwrap()).unwrap(),
            json!({"operation":1})
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn profile_digest_caches_unchanged_file_and_invalidates_on_update() {
        let root =
            std::env::temp_dir().join(format!("raccoon-digest-cache-{}", uuid::Uuid::new_v4()));
        let provider = ShardBrowserProvider::new(
            root.join("profiles"),
            Arc::new(ShardKernelService::new(root.join("kernels"), None)),
        );
        let id = uuid::Uuid::new_v4().to_string();
        let folder = provider.folder(&id).unwrap();
        fs::create_dir_all(&folder).unwrap();
        let profile_path = folder.join("profile.json");

        let initial_bytes = br#"{"navigator":{"platform":"macOS"}}"#;
        fs::write(&profile_path, initial_bytes).unwrap();
        let expected_initial = format!("{:x}", Sha256::digest(initial_bytes));

        let first = provider.profile_digest(&id).unwrap();
        assert_eq!(first, expected_initial);
        let cache_key = profile_digest_cache_key(&profile_path);
        assert!(
            profile_digest_cache()
                .lock()
                .unwrap()
                .contains_key(&cache_key)
        );
        assert_eq!(provider.profile_digest(&id).unwrap(), expected_initial);

        // Same-length rewrite within the same filesystem mtime tick must recompute once invalidated.
        let updated_bytes = br#"{"navigator":{"platform":"Win32"}}"#;
        assert_eq!(initial_bytes.len(), updated_bytes.len());
        fs::write(&profile_path, updated_bytes).unwrap();
        invalidate_profile_digest(&profile_path);
        assert!(
            !profile_digest_cache()
                .lock()
                .unwrap()
                .contains_key(&cache_key)
        );

        let expected_updated = format!("{:x}", Sha256::digest(updated_bytes));
        let second = provider.profile_digest(&id).unwrap();
        assert_eq!(second, expected_updated);
        assert_ne!(first, second);

        // Deleting the directory makes symlink_metadata fail-closed and post-delete invalidation still evicts.
        fs::remove_dir_all(&folder).unwrap();
        assert!(provider.profile_digest(&id).is_err());
        invalidate_profile_digest(&profile_path);
        assert!(
            !profile_digest_cache()
                .lock()
                .unwrap()
                .contains_key(&cache_key)
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn process_table_parses_ps_and_cim_snapshots_for_command_matching() {
        let unix_snapshot = "\
    1 /sbin/launchd
 4821   /Applications/Shard Browser/browser --user-data-dir=/profiles/abc --no-first-run
 9912 \"/Applications/Shard Browser/browser\" \"--user-data-dir=/profiles/def\"
   77
";
        let parsed_unix = parse_ps_snapshot(unix_snapshot);
        assert_eq!(
            parsed_unix.get(&1).map(String::as_str),
            Some("/sbin/launchd")
        );
        assert_eq!(parsed_unix.get(&77).map(String::as_str), Some(""));
        let unix_binary = Path::new("/Applications/Shard Browser/browser");
        assert!(command_matches(
            parsed_unix.get(&4821).unwrap(),
            Path::new("/profiles/abc"),
            unix_binary,
        ));
        assert!(!command_matches(
            parsed_unix.get(&4821).unwrap(),
            Path::new("/profiles/abcdef"),
            unix_binary,
        ));
        assert!(command_matches(
            parsed_unix.get(&9912).unwrap(),
            Path::new("/profiles/def"),
            unix_binary,
        ));
        assert!(!command_matches(
            parsed_unix.get(&77).unwrap(),
            Path::new("/profiles/abc"),
            unix_binary,
        ));

        let win_array = b"\xEF\xBB\xBF[{\"ProcessId\":0,\"CommandLine\":null},{\"ProcessId\":4,\"CommandLine\":null},{\"ProcessId\":6140,\"CommandLine\":\"\\\"C:\\\\Shard Browser\\\\chrome.exe\\\" \\\"--user-data-dir=C:\\\\profiles\\\\abc\\\" --no-first-run\"}]";
        let parsed_win = parse_windows_process_json(win_array).unwrap();
        assert!(!parsed_win.contains_key(&0));
        assert_eq!(parsed_win.get(&4).map(String::as_str), Some(""));
        assert!(command_matches(
            parsed_win.get(&6140).unwrap(),
            Path::new(r"C:\profiles\abc"),
            Path::new(r"C:\Shard Browser\chrome.exe"),
        ));

        let win_single = br#"{"ProcessId":4242,"CommandLine":"C:\\Shard Browser\\chrome.exe --user-data-dir=C:\\profiles\\single"}"#;
        let parsed_single = parse_windows_process_json(win_single).unwrap();
        assert!(command_matches(
            parsed_single.get(&4242).unwrap(),
            Path::new(r"C:\profiles\single"),
            Path::new(r"C:\Shard Browser\chrome.exe"),
        ));

        assert!(parse_windows_process_json(b"").unwrap().is_empty());
        assert!(parse_windows_process_json(b"{truncated").is_none());
    }
}
