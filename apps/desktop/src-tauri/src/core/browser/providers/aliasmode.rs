use crate::core::aliasmode_fonts::{AliasModeFontPackService, required_pack_for_persona};
use crate::core::aliasmode_kernels::{AliasEngine, AliasModeKernelService};
use crate::core::browser::connection_store::BrowserConnection;
use crate::core::browser::provider::automation::{AutomationSession, CdpEndpoint};
use crate::core::browser::provider::{
    ALIASMODE_CONNECTION_ID, BrowserCapabilities, BrowserError, BrowserProvider, BrowserProviderId,
    BrowserResult, CreatedProfile, ObservedProfiles, ProviderGroup, ProviderProbe, ProxyMode,
    RemoteProfile, ResolvedProxy, UpdateEvidence, WindowState,
};
use crate::core::browser::providers::aliasmode_identity::{
    FrozenChromiumIdentity, FrozenFirefoxIdentity, PropertySchema, ResolvedGeoIp,
    build_aliasmode_firefox_config, build_aliasmode_firefox_prefs, chromium_gpu_args,
    chromium_has_exit_switches, chromium_media_args, effective_locale, effective_timezone,
    escape_ascii_json, generate_frozen_chromium_identity, generate_frozen_firefox_identity,
    host_cores, host_os, launch_window_size, profile_geolocation, resolve_screen_dimensions,
    resolve_target_os,
};
use crate::core::browser::providers::aliasmode_proxy::ProxyRelay;
use crate::core::window_store::{WindowRecord, same_managed_binary_binding};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const START_TIMEOUT: Duration = Duration::from_secs(75);
const STOP_TIMEOUT: Duration = Duration::from_secs(15);
const ENV_CHUNK_BYTES: usize = 2047;
const MANAGED_PREFS_BEGIN: &str = "// BEGIN RACCOON ALIASMODE MANAGED PREFS";
const MANAGED_PREFS_END: &str = "// END RACCOON ALIASMODE MANAGED PREFS";
const DEFAULT_DISABLED_FEATURES: &[&str] =
    &["DeviceBoundSessions", "EnableBoundSessionCredentials"];

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateWitness {
    operation_id: String,
    window_id: String,
    name: String,
    version: String,
    binary_path: PathBuf,
    engine: String,
    created_at: i64,
    provider_config: Value,
}

impl CreateWitness {
    fn profile(&self) -> RemoteProfile {
        RemoteProfile {
            id: self.window_id.clone(),
            name: self.name.clone(),
            kernel_version: Some(self.version.clone()),
            created_at: Some(self.created_at),
            provider_config: self.provider_config.clone(),
        }
    }
}

struct Session {
    child: Child,
    port: u16,
    engine: AliasEngine,
    state: WindowState,
    _relay: Option<ProxyRelay>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SessionReceipt {
    pid: u32,
    profile_id: String,
    port: u16,
    engine: String,
}

#[derive(Default)]
struct ProcessTable(Option<Option<HashMap<u32, String>>>);

impl ProcessTable {
    fn snapshot(&mut self) -> Option<&HashMap<u32, String>> {
        self.0.get_or_insert_with(snapshot_processes).as_ref()
    }
}

pub struct AliasModeProvider {
    root: PathBuf,
    pub kernels: Arc<AliasModeKernelService>,
    pub firefox_kernels: Arc<AliasModeKernelService>,
    pub font_packs: Arc<AliasModeFontPackService>,
    sessions: Mutex<HashMap<String, Session>>,
    operations: Mutex<()>,
}

impl AliasModeProvider {
    pub fn new(
        root: PathBuf,
        kernels: Arc<AliasModeKernelService>,
        firefox_kernels: Arc<AliasModeKernelService>,
        font_packs: Arc<AliasModeFontPackService>,
    ) -> Self {
        Self {
            root,
            kernels,
            firefox_kernels,
            font_packs,
            sessions: Mutex::new(HashMap::new()),
            operations: Mutex::new(()),
        }
    }

    pub fn kernel(&self, engine: AliasEngine) -> &Arc<AliasModeKernelService> {
        if engine == AliasEngine::Firefox {
            &self.firefox_kernels
        } else {
            &self.kernels
        }
    }

    pub(crate) fn shutdown(&self) {
        let Ok(mut sessions) = self.sessions.lock() else {
            return;
        };
        let ids: Vec<String> = sessions.keys().cloned().collect();
        for id in ids {
            if let Some(mut session) = sessions.remove(&id) {
                #[cfg(unix)]
                let _ = Command::new("/bin/kill")
                    .args(["-TERM", &session.child.id().to_string()])
                    .status();
                #[cfg(windows)]
                let _ = session.child.kill();
                let start = Instant::now();
                loop {
                    match session.child.try_wait() {
                        Ok(Some(_)) | Err(_) => break,
                        Ok(None) if start.elapsed() >= Duration::from_secs(4) => {
                            let _ = session.child.kill();
                            let _ = session.child.wait();
                            break;
                        }
                        Ok(None) => std::thread::sleep(Duration::from_millis(50)),
                    }
                }
                if let Ok(profile) = self.profile(&id) {
                    let _ = fs::remove_file(profile.join(".raccoon-session.json"));
                    let data = profile.join("user-data");
                    if session.engine == AliasEngine::Firefox {
                        cleanup_firefox_locks(&data);
                    } else {
                        let _ = fs::remove_file(data.join("SingletonLock"));
                        let _ = fs::remove_file(data.join("DevToolsActivePort"));
                    }
                }
            }
        }
    }

    fn engine(record: &WindowRecord) -> BrowserResult<AliasEngine> {
        AliasEngine::parse(record.settings.alias_engine.as_deref().unwrap_or(""))
            .map_err(|e| BrowserError::new("invalid_config", e))
    }

    fn connection(connection: &BrowserConnection) -> BrowserResult<()> {
        if connection.provider_id != BrowserProviderId::AliasMode
            || connection.id != ALIASMODE_CONNECTION_ID
        {
            return Err(BrowserError::new(
                "scope_mismatch",
                "AliasMode 接入绑定不一致",
            ));
        }
        Ok(())
    }

    fn profile(&self, id: &str) -> BrowserResult<PathBuf> {
        uuid::Uuid::parse_str(id)
            .map_err(|_| BrowserError::new("invalid_config", "窗口标识无效"))?;
        Ok(self.root.join(id))
    }

    fn witness(&self, operation_id: &str) -> BrowserResult<PathBuf> {
        uuid::Uuid::parse_str(operation_id)
            .map_err(|_| BrowserError::new("invalid_config", "操作标识无效"))?;
        Ok(self
            .root
            .join(".operations")
            .join(format!("{operation_id}.json")))
    }

    fn read_witness(&self, operation_id: &str) -> BrowserResult<Option<CreateWitness>> {
        let path = self.witness(operation_id)?;
        if !path.exists() {
            return Ok(None);
        }
        let meta = fs::symlink_metadata(&path).map_err(|_| uncertain())?;
        if !meta.is_file() || meta.len() > 64 * 1024 {
            return Err(uncertain());
        }
        let witness: CreateWitness =
            serde_json::from_slice(&fs::read(path).map_err(|_| uncertain())?)
                .map_err(|_| uncertain())?;
        let engine = AliasEngine::parse(&witness.engine).map_err(|_| uncertain())?;
        if witness.operation_id != operation_id
            || uuid::Uuid::parse_str(&witness.window_id).is_err()
            || witness
                .provider_config
                .get("engine")
                .and_then(Value::as_str)
                != Some(witness.engine.as_str())
            || witness
                .provider_config
                .get("binaryPath")
                .and_then(Value::as_str)
                != witness.binary_path.to_str()
            || self
                .kernel(engine)
                .exact_binary(&witness.version)
                .ok()
                .is_none_or(|binary| binary.binary_path != witness.binary_path)
        {
            return Err(uncertain());
        }
        Ok(Some(witness))
    }

    fn finish_create(&self, witness: &CreateWitness) -> BrowserResult<()> {
        let target = self.profile(&witness.window_id)?;
        let staging = self.root.join(".creating").join(&witness.operation_id);
        if target.exists() {
            if fs::symlink_metadata(&target)
                .is_ok_and(|meta| meta.is_dir() && !meta.file_type().is_symlink())
                && target.join("user-data").is_dir()
            {
                return Ok(());
            }
            return Err(uncertain());
        }
        if fs::symlink_metadata(&staging).is_err() {
            return Err(uncertain());
        }
        fs::rename(staging, target).map_err(|_| uncertain())
    }

    fn record(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        verify_binary: bool,
    ) -> BrowserResult<PathBuf> {
        Self::connection(connection)?;
        if record.binding.provider_id != BrowserProviderId::AliasMode
            || record.binding.connection_id != connection.id
            || record.binding.profile_id != record.id
            || record.settings.fingerprint_seed.is_none()
        {
            return Err(BrowserError::new(
                "invalid_config",
                "AliasMode 窗口绑定不完整",
            ));
        }
        let version = record
            .kernel_version
            .as_deref()
            .ok_or_else(|| BrowserError::new("invalid_config", "窗口缺少固定内核版本"))?;
        let engine = Self::engine(record)?;
        if record.provider_config["engine"] != record.settings.alias_engine.as_deref().unwrap_or("")
        {
            return Err(BrowserError::new(
                "invalid_config",
                "窗口浏览器类型绑定不一致",
            ));
        }
        let expected = self
            .kernel(engine)
            .binding_path(version)
            .map_err(|e| BrowserError::new("invalid_config", e))?;
        if !same_managed_binary_binding(&Some(expected), &record.binary_path) {
            return Err(BrowserError::new(
                "invalid_config",
                "内核文件与窗口固定绑定不一致",
            ));
        }
        if verify_binary {
            self.kernel(engine)
                .exact_binary(version)
                .map_err(|e| BrowserError::new("invalid_config", e))?;
        }
        let profile = self.profile(&record.id)?;
        if fs::symlink_metadata(&profile)
            .is_ok_and(|meta| !meta.is_dir() || meta.file_type().is_symlink())
        {
            return Err(BrowserError::new("invalid_config", "环境目录无效"));
        }
        Ok(profile)
    }

    fn chromium_identity(record: &WindowRecord) -> BrowserResult<FrozenChromiumIdentity> {
        if let Some(raw) = record.provider_config.get("frozenIdentity") {
            return serde_json::from_value(raw.clone()).map_err(|_| {
                BrowserError::new("invalid_config", "AliasMode Chromium 冻结身份记录损坏")
            });
        }
        // Backward compatibility for earlier records created without frozenIdentity.
        generate_frozen_chromium_identity(&record.settings)
    }

    fn firefox_identity(record: &WindowRecord) -> BrowserResult<FrozenFirefoxIdentity> {
        if let Some(raw) = record.provider_config.get("frozenIdentity") {
            return serde_json::from_value(raw.clone()).map_err(|_| {
                BrowserError::new("invalid_config", "AliasMode Firefox 冻结身份记录损坏")
            });
        }
        let seed = record.settings.fingerprint_seed.ok_or_else(unavailable)?;
        let major = record
            .kernel_version
            .as_deref()
            .and_then(AliasModeKernelService::firefox_major)
            .unwrap_or(159);
        generate_frozen_firefox_identity(seed, major, &record.settings)
    }

    fn observe(&self, id: &str) -> BrowserResult<WindowState> {
        self.observe_with_processes(id, None)
    }

    fn observe_with_processes(
        &self,
        id: &str,
        table: Option<&mut ProcessTable>,
    ) -> BrowserResult<WindowState> {
        let mut sessions = self.sessions.lock().map_err(|_| unavailable())?;
        if let Some(session) = sessions.get_mut(id) {
            match session.child.try_wait() {
                Ok(None) => return Ok(session.state),
                Err(_) => {
                    session.state = WindowState::Unknown;
                    return Ok(WindowState::Unknown);
                }
                Ok(Some(_)) => {
                    sessions.remove(id);
                }
            }
        }
        drop(sessions);
        let profile = self.profile(id)?;
        let data = profile.join("user-data");
        let receipt_path = profile.join(".raccoon-session.json");
        if fs::symlink_metadata(&receipt_path).is_ok() {
            let receipt: SessionReceipt =
                serde_json::from_slice(&fs::read(&receipt_path).map_err(|_| uncertain())?)
                    .map_err(|_| uncertain())?;
            let engine = AliasEngine::parse(&receipt.engine).map_err(|_| uncertain())?;
            if receipt.profile_id != id || receipt.pid == 0 {
                return Ok(WindowState::Unknown);
            }
            let (identity, confirmed_dead) = match table {
                Some(table) => match table.snapshot() {
                    None => (None, false),
                    Some(processes) => match processes.get(&receipt.pid) {
                        Some(cmd) => (Some(command_matches(cmd, &data, engine)), false),
                        None => process_absent_from_snapshot(receipt.pid, &data, engine),
                    },
                },
                None => {
                    let identity = process_identity(receipt.pid, &data, engine);
                    let dead = identity == Some(false) && pid_alive(receipt.pid) == Some(false);
                    (identity, dead)
                }
            };
            match identity {
                Some(true) => {
                    if engine == AliasEngine::Firefox {
                        return Ok(WindowState::Running);
                    }
                    if receipt.port == 0 {
                        if chromium_singleton_locked(&data, receipt.pid) {
                            return Ok(WindowState::Running);
                        }
                        return Ok(WindowState::Unknown);
                    }
                    let port_file = fs::read_to_string(data.join("DevToolsActivePort"))
                        .map_err(|_| uncertain())?;
                    let mut lines = port_file.lines();
                    let path = lines.next();
                    let debugger = lines.next().unwrap_or("").trim_end();
                    if path.and_then(|raw| raw.parse::<u16>().ok()) != Some(receipt.port)
                        || !CdpEndpoint::from_port(receipt.port)
                            .is_ok_and(|endpoint| endpoint.matches_debugger_path(debugger))
                    {
                        return Ok(WindowState::Unknown);
                    }
                    return Ok(WindowState::Running);
                }
                None => return Ok(WindowState::Unknown),
                Some(false) if !confirmed_dead => {
                    return Ok(WindowState::Unknown);
                }
                Some(false) => {}
            }
            if engine == AliasEngine::Chromium
                && let Ok(contents) = fs::read_to_string(data.join("DevToolsActivePort"))
                && let Some(port) = contents.lines().next().and_then(|s| s.parse::<u16>().ok())
                && CdpEndpoint::from_port(port).is_ok()
            {
                return Ok(WindowState::Unknown);
            }
            #[cfg(unix)]
            if engine == AliasEngine::Chromium
                && let Ok(link) = fs::read_link(data.join("SingletonLock"))
                && !link
                    .to_string_lossy()
                    .ends_with(&format!("-{}", receipt.pid))
            {
                return Ok(WindowState::Unknown);
            }
            #[cfg(windows)]
            if engine == AliasEngine::Chromium
                && fs::symlink_metadata(data.join("SingletonLock")).is_ok()
            {
                return Ok(WindowState::Unknown);
            }
            if engine == AliasEngine::Chromium {
                for name in ["SingletonLock", "DevToolsActivePort"] {
                    let path = data.join(name);
                    if fs::symlink_metadata(&path).is_ok() {
                        fs::remove_file(path).map_err(|_| uncertain())?;
                    }
                }
            } else {
                // Safe cleanup of stale Firefox lock markers only after process exit is confirmed.
                cleanup_firefox_locks(&data);
            }
            fs::remove_file(receipt_path).map_err(|_| uncertain())?;
        }
        if has_firefox_lock_markers(&data)
            || fs::symlink_metadata(data.join("SingletonLock")).is_ok()
            || data.join("DevToolsActivePort").exists()
        {
            return Ok(WindowState::Unknown);
        }
        Ok(WindowState::Stopped)
    }

    fn require_stopped(&self, id: &str) -> BrowserResult<()> {
        match self.observe(id)? {
            WindowState::Stopped => Ok(()),
            WindowState::Unknown => Err(uncertain()),
            _ => Err(BrowserError::new("profile_busy", "窗口正在运行")),
        }
    }

    fn resolved_proxy(
        record: &WindowRecord,
        resolved: &ResolvedProxy,
    ) -> BrowserResult<Option<String>> {
        if resolved.mode != record.proxy_mode || resolved.mode == ProxyMode::Provider {
            return Err(BrowserError::new(
                "invalid_config",
                "代理模式与窗口绑定不一致",
            ));
        }
        match resolved.mode {
            ProxyMode::Direct if resolved.connection_url.is_none() => Ok(None),
            ProxyMode::Manual | ProxyMode::Plugin => {
                let raw = resolved
                    .connection_url
                    .as_deref()
                    .ok_or_else(missing_proxy)?;
                let url = url::Url::parse(raw).map_err(|_| missing_proxy())?;
                if !matches!(url.scheme(), "http" | "https" | "socks5" | "socks5h")
                    || url.host().is_none()
                    || url.port().is_none()
                    || !matches!(url.path(), "" | "/")
                    || url.query().is_some()
                    || url.fragment().is_some()
                {
                    return Err(missing_proxy());
                }
                Ok(Some(raw.to_string()))
            }
            _ => Err(missing_proxy()),
        }
    }

    fn verify_upstream_tcp(url: &url::Url) -> BrowserResult<()> {
        let host = url.host_str().ok_or_else(missing_proxy)?;
        let port = url.port().ok_or_else(missing_proxy)?;
        let addrs: Vec<_> = (host, port)
            .to_socket_addrs()
            .map_err(|_| missing_proxy())?
            .collect();
        if addrs.is_empty() {
            return Err(missing_proxy());
        }
        for addr in addrs {
            if TcpStream::connect_timeout(&addr, Duration::from_secs(6)).is_ok() {
                return Ok(());
            }
        }
        Err(missing_proxy())
    }

    fn proxy_geoip(raw: &str) -> BrowserResult<ResolvedGeoIp> {
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .proxy(reqwest::Proxy::all(raw).map_err(|_| missing_proxy())?)
            .timeout(Duration::from_secs(12))
            .build()
            .map_err(|_| missing_proxy())?;
        Self::query_geojs(&client)
            .or_else(|_| Self::query_ipwho(&client))
            .or_else(|_| Self::query_ipsb(&client))
    }

    fn query_geojs(client: &reqwest::blocking::Client) -> BrowserResult<ResolvedGeoIp> {
        let response = client
            .get("https://get.geojs.io/v1/ip/geo.json")
            .send()
            .map_err(|_| BrowserError::new("unavailable", "无法通过窗口代理查询出口 IP"))?;
        if !response.status().is_success() {
            return Err(BrowserError::new("unavailable", "代理出口 IP 查询失败"));
        }
        let body = read_json_bounded(response)?;
        let ip = body["ip"]
            .as_str()
            .filter(|ip| ip.parse::<std::net::IpAddr>().is_ok())
            .ok_or_else(unavailable)?
            .to_string();
        let timezone = body["timezone"]
            .as_str()
            .filter(|tz| valid_timezone_id(tz))
            .ok_or_else(unavailable)?
            .to_string();
        let country_code = body["country_code"]
            .as_str()
            .filter(|cc| cc.len() == 2 && cc.bytes().all(|b| b.is_ascii_alphabetic()))
            .map(|cc| cc.to_ascii_uppercase());
        let latitude = body["latitude"]
            .as_str()
            .and_then(|s| s.parse::<f64>().ok())
            .or_else(|| body["latitude"].as_f64())
            .filter(|lat| (-90.0..=90.0).contains(lat));
        let longitude = body["longitude"]
            .as_str()
            .and_then(|s| s.parse::<f64>().ok())
            .or_else(|| body["longitude"].as_f64())
            .filter(|lon| (-180.0..=180.0).contains(lon));
        Ok(ResolvedGeoIp {
            ip,
            timezone,
            country_code,
            latitude,
            longitude,
        })
    }

    fn query_ipwho(client: &reqwest::blocking::Client) -> BrowserResult<ResolvedGeoIp> {
        let response = client
            .get("https://ipwho.is/")
            .send()
            .map_err(|_| BrowserError::new("unavailable", "无法通过窗口代理查询出口 IP"))?;
        if !response.status().is_success() {
            return Err(BrowserError::new("unavailable", "代理出口 IP 查询失败"));
        }
        let body = read_json_bounded(response)?;
        if body.get("success").and_then(Value::as_bool) == Some(false) {
            return Err(unavailable());
        }
        let ip = body["ip"]
            .as_str()
            .filter(|ip| ip.parse::<std::net::IpAddr>().is_ok())
            .ok_or_else(unavailable)?
            .to_string();
        let timezone = body["timezone"]["id"]
            .as_str()
            .filter(|tz| valid_timezone_id(tz))
            .ok_or_else(unavailable)?
            .to_string();
        let country_code = body["country_code"]
            .as_str()
            .filter(|cc| cc.len() == 2 && cc.bytes().all(|b| b.is_ascii_alphabetic()))
            .map(|cc| cc.to_ascii_uppercase());
        let latitude = body["latitude"]
            .as_f64()
            .filter(|lat| (-90.0..=90.0).contains(lat));
        let longitude = body["longitude"]
            .as_f64()
            .filter(|lon| (-180.0..=180.0).contains(lon));
        Ok(ResolvedGeoIp {
            ip,
            timezone,
            country_code,
            latitude,
            longitude,
        })
    }

    fn query_ipsb(client: &reqwest::blocking::Client) -> BrowserResult<ResolvedGeoIp> {
        let response = client.get("https://api.ip.sb/geoip").send().map_err(|_| {
            BrowserError::new(
                "unavailable",
                "无法通过窗口代理查询出口 IP，已阻止浏览器启动",
            )
        })?;
        if !response.status().is_success() {
            return Err(BrowserError::new(
                "unavailable",
                "代理出口 IP 查询失败，已阻止浏览器启动",
            ));
        }
        let body = read_json_bounded(response)?;
        let ip = body["ip"]
            .as_str()
            .filter(|ip| ip.parse::<std::net::IpAddr>().is_ok())
            .ok_or_else(unavailable)?
            .to_string();
        let timezone = body["timezone"]
            .as_str()
            .filter(|tz| valid_timezone_id(tz))
            .ok_or_else(unavailable)?
            .to_string();
        let country_code = body["country_code"]
            .as_str()
            .filter(|cc| cc.len() == 2 && cc.bytes().all(|b| b.is_ascii_alphabetic()))
            .map(|cc| cc.to_ascii_uppercase());
        let latitude = body["latitude"]
            .as_f64()
            .filter(|lat| (-90.0..=90.0).contains(lat));
        let longitude = body["longitude"]
            .as_f64()
            .filter(|lon| (-180.0..=180.0).contains(lon));
        Ok(ResolvedGeoIp {
            ip,
            timezone,
            country_code,
            latitude,
            longitude,
        })
    }

    fn write_managed_user_js(user_data: &Path, prefs: &Value) -> BrowserResult<()> {
        let path = user_data.join("user.js");
        let existing = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(_) => return Err(BrowserError::new("unavailable", "无法读取浏览器偏好文件")),
        };
        let preserved = strip_managed_prefs_block(&existing);
        let mut output = String::new();
        if !preserved.trim().is_empty() {
            output.push_str(preserved.trim_end());
            output.push_str("\n\n");
        }
        output.push_str(MANAGED_PREFS_BEGIN);
        output.push('\n');
        if let Some(map) = prefs.as_object() {
            for (key, value) in map {
                let encoded = serde_json::to_string(value).map_err(|_| unavailable())?;
                output.push_str(&format!("user_pref(\"{key}\", {encoded});\n"));
            }
        }
        output.push_str(MANAGED_PREFS_END);
        output.push('\n');

        let temp_path = user_data.join(".user.js.raccoon.tmp");
        let mut file = OpenOptions::new()
            .create(true)
            .truncate(true)
            .write(true)
            .open(&temp_path)
            .map_err(|_| BrowserError::new("unavailable", "无法写入浏览器偏好文件"))?;
        file.write_all(output.as_bytes())
            .map_err(|_| BrowserError::new("unavailable", "无法写入浏览器偏好文件"))?;
        file.sync_all()
            .map_err(|_| BrowserError::new("unavailable", "无法同步浏览器偏好文件"))?;
        fs::rename(&temp_path, &path)
            .map_err(|_| BrowserError::new("unavailable", "无法更新浏览器偏好文件"))
    }

    fn launch(
        &self,
        record: &WindowRecord,
        proxy: &ResolvedProxy,
        enable_cdp: bool,
        headless: bool,
        cancelled: Option<&(dyn Fn() -> bool + Sync)>,
    ) -> BrowserResult<()> {
        let check_cancel = || -> BrowserResult<()> {
            if cancelled.is_some_and(|cb| cb()) {
                Err(BrowserError::new("launch_cancelled", "launch cancelled"))
            } else {
                Ok(())
            }
        };
        check_cancel()?;
        if Self::engine(record)? == AliasEngine::Firefox {
            if headless {
                return Err(BrowserError::unsupported(
                    "AliasMode Firefox 暂不支持无头或自动化模式",
                ));
            }
            return self.launch_firefox(record, proxy, cancelled);
        }
        self.launch_chromium(record, proxy, enable_cdp, headless, cancelled)
    }

    fn launch_chromium(
        &self,
        record: &WindowRecord,
        proxy: &ResolvedProxy,
        enable_cdp: bool,
        headless: bool,
        cancelled: Option<&(dyn Fn() -> bool + Sync)>,
    ) -> BrowserResult<()> {
        let check_cancel = || -> BrowserResult<()> {
            if cancelled.is_some_and(|cb| cb()) {
                Err(BrowserError::new("launch_cancelled", "launch cancelled"))
            } else {
                Ok(())
            }
        };
        check_cancel()?;

        let profile = self.profile(&record.id)?;
        let executable = record.binary_path.as_ref().ok_or_else(unavailable)?;
        let user_data = profile.join("user-data");
        if !user_data.is_dir() {
            return Err(BrowserError::new("invalid_config", "窗口环境目录不存在"));
        }

        let frozen = Self::chromium_identity(record)?;
        if host_os() == "windows" && frozen.target_os == "macos" {
            return Err(BrowserError::new(
                "invalid_config",
                "Windows 主机上的 AliasMode Chromium 不支持启动 macOS 伪装配置",
            ));
        }

        let alias = record.settings.aliasmode.as_ref();
        let extra_args = crate::core::launch_args::parse(&record.settings.extra_launch_args)
            .map_err(|msg| BrowserError::new("invalid_config", msg))?;

        let proxy_raw = Self::resolved_proxy(record, proxy)?;
        check_cancel()?;

        let mut relay = None;
        let mut browser_proxy = None;
        let geo = if let Some(raw) = proxy_raw.as_deref() {
            let parsed = url::Url::parse(raw).map_err(|_| missing_proxy())?;
            let resolved_geo = if record.settings.geoip {
                Some(Self::proxy_geoip(raw)?)
            } else {
                Self::verify_upstream_tcp(&parsed)?;
                None
            };
            check_cancel()?;
            let endpoint = if matches!(parsed.scheme(), "socks5" | "socks5h")
                || !parsed.username().is_empty()
                || parsed.password().is_some()
            {
                let started = ProxyRelay::start(&parsed)
                    .map_err(|message| BrowserError::new("invalid_config", message))?;
                let address = started.address();
                relay = Some(started);
                address
            } else {
                let host = parsed.host_str().ok_or_else(missing_proxy)?;
                let formatted = if host.contains(':') && !host.starts_with('[') {
                    format!("[{host}]")
                } else {
                    host.to_string()
                };
                format!(
                    "{}://{formatted}:{}",
                    parsed.scheme(),
                    parsed.port().ok_or_else(missing_proxy)?
                )
            };
            browser_proxy = Some(endpoint);
            resolved_geo
        } else {
            None
        };
        check_cancel()?;

        // Validate unpacked extensions before spawning.
        let extensions: Vec<String> =
            if let Some(paths) = alias.and_then(|c| c.extension_paths.as_ref()) {
                let mut verified_exts = Vec::with_capacity(paths.len());
                for entry in paths {
                    let path = Path::new(entry);
                    if !path.is_dir() || !path.join("manifest.json").is_file() {
                        return Err(BrowserError::new(
                            "invalid_config",
                            format!("扩展目录无效或缺少 manifest.json：{entry}"),
                        ));
                    }
                    verified_exts.push(entry.clone());
                }
                verified_exts
            } else {
                Vec::new()
            };

        let _ = fs::remove_file(user_data.join("DevToolsActivePort"));
        #[cfg(windows)]
        let _ = fs::remove_file(user_data.join("lockfile"));

        let seed = record.settings.fingerprint_seed.ok_or_else(unavailable)?;
        let native_mode = alias.and_then(|c| c.native_fingerprint) == Some(true);
        let timezone = effective_timezone(&record.settings, geo.as_ref());

        let mut command = Command::new(executable);
        command.env("GOOGLE_API_KEY", "no");
        command.env("GOOGLE_DEFAULT_CLIENT_ID", "no");
        command.env("GOOGLE_DEFAULT_CLIENT_SECRET", "no");
        if let Some(tz) = &timezone {
            command.env("TZ", tz);
        }

        // Merge `--disable-features=...` so operator args never overwrite Apostate's required list.
        let mut disabled_features: Vec<String> = DEFAULT_DISABLED_FEATURES
            .iter()
            .map(|s| (*s).to_string())
            .collect();
        let mut passthrough_extra = Vec::new();
        for arg in extra_args {
            if let Some(rest) = arg.strip_prefix("--disable-features=") {
                for item in rest.split(',').map(str::trim).filter(|s| !s.is_empty()) {
                    if !disabled_features.iter().any(|existing| existing == item) {
                        disabled_features.push(item.to_string());
                    }
                }
            } else {
                passthrough_extra.push(arg);
            }
        }

        command
            .arg(format!("--user-data-dir={}", user_data.display()))
            .arg("--no-first-run")
            .arg("--no-default-browser-check")
            .arg("--disable-background-mode")
            .arg("--disable-renderer-backgrounding")
            .arg("--disk-cache-size=20971520")
            .arg("--allow-browser-signin=false")
            .arg(format!(
                "--disable-features={}",
                disabled_features.join(",")
            ))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());

        #[cfg(target_os = "macos")]
        command.arg("--use-mock-keychain");
        #[cfg(target_os = "windows")]
        command.arg("--ignore-gpu-blocklist");

        if headless {
            command.arg("--headless=new");
        }
        if enable_cdp || headless {
            command
                .arg("--remote-debugging-address=127.0.0.1")
                .arg("--remote-debugging-port=0");
        }

        if native_mode {
            // Host mode: MUST NOT combine with --fingerprint-platform, --fingerprint-anchor,
            // --fingerprint-gpu-host, or per-field fingerprint switches (kernel exits 1).
            command.arg("--fingerprint=host");
        } else {
            command.arg(format!("--fingerprint={seed}"));
            command.arg(format!("--fingerprint-platform={}", frozen.target_os));

            for flag in chromium_gpu_args(&frozen, &record.settings) {
                command.arg(flag);
            }
            for flag in chromium_media_args(&frozen) {
                command.arg(flag);
            }
            if let Some(vendor) = alias
                .and_then(|c| c.gpu_vendor.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                command.arg(format!("--fingerprint-gpu-vendor={vendor}"));
            }
            if let Some(renderer) = alias
                .and_then(|c| c.gpu_renderer.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                command.arg(format!("--fingerprint-gpu-renderer={renderer}"));
            }
            if let Some(memory) = alias.and_then(|c| c.device_memory) {
                command.arg(format!("--fingerprint-device-memory={memory}"));
            }
            if let Some(cores) = record.settings.cpu_cores {
                command.arg(format!(
                    "--fingerprint-hardware-concurrency={}",
                    cores.min(host_cores())
                ));
            }
            // Apostate checks only presence of --fingerprint-noise (never pass =false).
            if alias.and_then(|c| c.noise).unwrap_or(true) {
                command.arg("--fingerprint-noise");
            }
            let (screen_w, screen_h) = resolve_screen_dimensions(&record.settings);
            let explicit_screen = alias
                .is_some_and(|c| c.screen_width.is_some() && c.screen_height.is_some())
                || record.settings.viewport != "default";
            if explicit_screen {
                command.arg(format!("--fingerprint-screen-width={screen_w}"));
                command.arg(format!("--fingerprint-screen-height={screen_h}"));
                let (win_w, win_h) = launch_window_size(screen_w, screen_h);
                command.arg(format!("--window-size={win_w},{win_h}"));
            }
        }

        if let Some(endpoint) = &browser_proxy {
            command
                .arg(format!("--proxy-server={endpoint}"))
                .arg("--force-webrtc-ip-handling-policy=disable_non_proxied_udp");
        } else {
            command.arg("--force-webrtc-ip-handling-policy=default_public_interface_only");
        }

        if let Some(udp) = alias.and_then(|c| c.webrtc_udp.as_deref()) {
            command.arg(format!("--fingerprint-webrtc-udp={udp}"));
        }

        // WebRTC IP override: explicit IP beats GeoIP exit IP.
        if let Some(explicit_ip) = alias
            .and_then(|c| c.webrtc_ip.as_deref())
            .filter(|v| *v != "auto")
        {
            command.arg(format!("--fingerprint-webrtc-ip={explicit_ip}"));
        } else if let Some(g) = &geo {
            command.arg(format!("--fingerprint-webrtc-ip={}", g.ip));
        }

        if let Some(tz) = &timezone {
            command.arg(format!("--fingerprint-timezone={tz}"));
        }
        let locale = effective_locale(&record.settings, geo.as_ref());
        if !record.settings.locale.trim().is_empty()
            || geo.as_ref().and_then(|g| g.country_code.as_ref()).is_some()
        {
            command.arg(format!("--fingerprint-locale={locale}"));
        }

        // Exit switches available on Windows/Linux builds of AliasMode Chromium 159+.
        if chromium_has_exit_switches() {
            if let (Some(lat_raw), Some(lon_raw)) = (
                alias.and_then(|c| c.latitude.as_deref()),
                alias.and_then(|c| c.longitude.as_deref()),
            ) {
                let acc = alias.and_then(|c| c.accuracy).unwrap_or(50);
                command.arg(format!(
                    "--fingerprint-geolocation={lat_raw},{lon_raw},{acc}"
                ));
            } else if let Some(g) = &geo
                && let (Some(lat), Some(lon)) = (g.latitude, g.longitude)
            {
                let (jlat, jlon, jacc) = profile_geolocation(seed, lat, lon);
                command.arg(format!(
                    "--fingerprint-geolocation={jlat},{jlon},{}",
                    jacc as u32
                ));
            }
            if let Some(ports) = alias
                .and_then(|c| c.closed_loopback_ports.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                command.arg(format!("--aliasmode-closed-loopback-ports={ports}"));
            }
        }

        if let Some(label) = alias
            .and_then(|c| c.window_label.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            command.arg(format!("--aliasmode-window-label={label}"));
        }

        if !extensions.is_empty() {
            command.arg(format!("--load-extension={}", extensions.join(",")));
        }

        for arg in passthrough_extra {
            command.arg(arg);
        }

        if !record.settings.start_url.is_empty() {
            command.arg(&record.settings.start_url);
        }

        check_cancel()?;
        let mut child = command
            .spawn()
            .map_err(|_| BrowserError::new("unavailable", "无法启动 AliasMode Chromium 内核"))?;
        let started = Instant::now();
        let need_cdp = enable_cdp || headless;
        let port = loop {
            if cancelled.is_some_and(|cb| cb()) {
                let _ = child.kill();
                let _ = child.wait();
                return Err(BrowserError::new("launch_cancelled", "launch cancelled"));
            }
            if need_cdp {
                if let Ok(contents) = fs::read_to_string(user_data.join("DevToolsActivePort"))
                    && let Some((raw_port, debugger)) = contents.split_once('\n')
                    && let Ok(port) = raw_port.parse::<u16>()
                    && CdpEndpoint::from_port(port)
                        .is_ok_and(|endpoint| endpoint.matches_debugger_path(debugger.trim()))
                {
                    break port;
                }
            } else if chromium_singleton_locked(&user_data, child.id())
                && process_identity(child.id(), &user_data, AliasEngine::Chromium) == Some(true)
            {
                break 0;
            }
            match child.try_wait() {
                Ok(Some(status)) => {
                    return Err(BrowserError::new(
                        "unavailable",
                        format!(
                            "AliasMode Chromium 启动失败（退出码 {}）",
                            status
                                .code()
                                .map_or_else(|| "未知".into(), |code| code.to_string())
                        ),
                    ));
                }
                Err(_) => return Err(uncertain()),
                _ => {}
            }
            if started.elapsed() >= START_TIMEOUT {
                let _ = child.kill();
                let _ = child.wait();
                return Err(BrowserError::new("unavailable", "浏览器启动超时"));
            }
            std::thread::sleep(Duration::from_millis(150));
        };

        let receipt = SessionReceipt {
            pid: child.id(),
            profile_id: record.id.clone(),
            port,
            engine: "chromium".into(),
        };
        let pending = profile.join(format!(".raccoon-session-{}.tmp", child.id()));
        let persist = (|| -> BrowserResult<()> {
            let mut file = OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&pending)
                .map_err(|_| unavailable())?;
            serde_json::to_writer(&mut file, &receipt).map_err(|_| unavailable())?;
            file.sync_all().map_err(|_| unavailable())?;
            fs::rename(&pending, profile.join(".raccoon-session.json")).map_err(|_| unavailable())
        })();
        if let Err(error) = persist {
            let _ = child.kill();
            let _ = child.wait();
            let _ = fs::remove_file(pending);
            return Err(error);
        }
        self.sessions.lock().map_err(|_| unavailable())?.insert(
            record.id.clone(),
            Session {
                child,
                port,
                engine: AliasEngine::Chromium,
                state: WindowState::Running,
                _relay: relay,
            },
        );
        Ok(())
    }

    fn launch_firefox(
        &self,
        record: &WindowRecord,
        resolved: &ResolvedProxy,
        cancelled: Option<&(dyn Fn() -> bool + Sync)>,
    ) -> BrowserResult<()> {
        let check_cancel = || -> BrowserResult<()> {
            if cancelled.is_some_and(|cb| cb()) {
                Err(BrowserError::new("launch_cancelled", "launch cancelled"))
            } else {
                Ok(())
            }
        };
        check_cancel()?;

        let profile = self.profile(&record.id)?;
        let data = profile.join("user-data");
        if !data.is_dir() {
            return Err(BrowserError::new("invalid_config", "窗口环境目录不存在"));
        }
        let version = record
            .kernel_version
            .as_deref()
            .ok_or_else(|| BrowserError::new("invalid_config", "窗口缺少固定内核版本"))?;
        let verified = self
            .firefox_kernels
            .exact_kernel(version)
            .map_err(|err| BrowserError::new("invalid_config", err))?;
        let schema = match verified.properties_path.as_deref() {
            Some(path) => PropertySchema::from_file(path)
                .map_err(|err| BrowserError::new("invalid_config", err))?,
            None => PropertySchema::builtin_default(),
        };

        let identity = Self::firefox_identity(record)?;

        // Cross-OS Firefox font pack: ensure pinned pack on demand when target OS != host OS.
        let fonts_dir: Option<PathBuf> =
            if let Some(pack) = required_pack_for_persona(&identity.target_os) {
                if let Some(dir) = self.font_packs.fonts_dir_if_installed(pack.os) {
                    Some(dir)
                } else {
                    check_cancel()?;
                    let dir = self
                        .font_packs
                        .ensure_installed_foreground(pack.os)
                        .map_err(|msg| {
                            BrowserError::new(
                                "unavailable",
                                format!("跨系统 Firefox 字体包（{}）准备失败：{msg}", pack.os),
                            )
                        })?;
                    check_cancel()?;
                    Some(dir)
                }
            } else {
                None
            };

        let proxy_raw = Self::resolved_proxy(record, resolved)?;
        check_cancel()?;

        let mut relay = None;
        let geo = if let Some(raw) = proxy_raw.as_deref() {
            let parsed_url = url::Url::parse(raw).map_err(|_| missing_proxy())?;
            let started = ProxyRelay::start(&parsed_url)
                .map_err(|message| BrowserError::new("invalid_config", message))?;
            let resolved_geo = if record.settings.geoip {
                Some(Self::proxy_geoip(raw)?)
            } else {
                Self::verify_upstream_tcp(&parsed_url)?;
                None
            };
            relay = Some(started);
            resolved_geo
        } else {
            None
        };
        check_cancel()?;

        let camou_config = build_aliasmode_firefox_config(
            &identity,
            &record.settings,
            geo.as_ref(),
            fonts_dir.as_deref(),
            &schema,
        )?;
        let has_geo = camou_config.get("geolocation:latitude").is_some();
        let prefs = build_aliasmode_firefox_prefs(
            &identity,
            &record.settings,
            geo.as_ref(),
            relay.as_ref().map(ProxyRelay::port),
            fonts_dir.as_deref(),
            has_geo,
        );

        Self::write_managed_user_js(&data, &prefs)?;
        cleanup_firefox_locks(&data);
        check_cancel()?;

        let mut command = Command::new(&verified.binary_path);
        for (key, _) in std::env::vars_os() {
            if let Some(name) = key.to_str()
                && (name.starts_with("CAMOU_CONFIG_") || name.starts_with("CAMOU_PREFS_"))
            {
                command.env_remove(name);
            }
        }
        command.env("MOZ_NO_REMOTE", "1");
        command.env("MOZ_DISABLE_AUTO_SAFE_MODE", "1");

        let encoded_config = escape_ascii_json(&camou_config)?;
        for (index, chunk) in encoded_config
            .as_bytes()
            .chunks(ENV_CHUNK_BYTES)
            .enumerate()
        {
            let segment = std::str::from_utf8(chunk).map_err(|_| unavailable())?;
            command.env(format!("CAMOU_CONFIG_{}", index + 1), segment);
        }
        let encoded_prefs = escape_ascii_json(&prefs)?;
        for (index, chunk) in encoded_prefs.as_bytes().chunks(ENV_CHUNK_BYTES).enumerate() {
            let segment = std::str::from_utf8(chunk).map_err(|_| unavailable())?;
            command.env(format!("CAMOU_PREFS_{}", index + 1), segment);
        }

        command
            .arg("-no-remote")
            .arg("-new-instance")
            .arg("-profile")
            .arg(&data)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if !record.settings.start_url.is_empty() {
            command.arg(&record.settings.start_url);
        }

        let mut child = command
            .spawn()
            .map_err(|_| BrowserError::new("unavailable", "无法启动 AliasMode Firefox 内核"))?;
        let started = Instant::now();
        loop {
            if cancelled.is_some_and(|cb| cb()) {
                let _ = child.kill();
                let _ = child.wait();
                cleanup_firefox_locks(&data);
                return Err(BrowserError::new("launch_cancelled", "launch cancelled"));
            }
            if let Some(status) = child.try_wait().map_err(|_| uncertain())? {
                return Err(BrowserError::new(
                    "unavailable",
                    format!(
                        "AliasMode Firefox 进程提前退出（退出码 {}）",
                        status
                            .code()
                            .map_or_else(|| "未知".into(), |code| code.to_string())
                    ),
                ));
            }
            if process_identity(child.id(), &data, AliasEngine::Firefox) == Some(true)
                && has_firefox_lock_markers(&data)
            {
                break;
            }
            if started.elapsed() >= START_TIMEOUT {
                let _ = child.kill();
                let _ = child.wait();
                cleanup_firefox_locks(&data);
                return Err(BrowserError::new(
                    "unavailable",
                    "AliasMode Firefox 启动超时",
                ));
            }
            std::thread::sleep(Duration::from_millis(150));
        }

        let receipt = SessionReceipt {
            pid: child.id(),
            profile_id: record.id.clone(),
            port: 0,
            engine: "firefox".into(),
        };
        let pending = profile.join(format!(".raccoon-session-{}.tmp", child.id()));
        let persist = (|| -> BrowserResult<()> {
            let mut file = OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&pending)
                .map_err(|_| unavailable())?;
            serde_json::to_writer(&mut file, &receipt).map_err(|_| unavailable())?;
            file.sync_all().map_err(|_| unavailable())?;
            fs::rename(&pending, profile.join(".raccoon-session.json")).map_err(|_| unavailable())
        })();
        if let Err(error) = persist {
            let _ = child.kill();
            let _ = child.wait();
            let _ = fs::remove_file(pending);
            cleanup_firefox_locks(&data);
            return Err(error);
        }

        self.sessions.lock().map_err(|_| unavailable())?.insert(
            record.id.clone(),
            Session {
                child,
                port: 0,
                engine: AliasEngine::Firefox,
                state: WindowState::Running,
                _relay: relay,
            },
        );
        Ok(())
    }
}

fn read_json_bounded(response: reqwest::blocking::Response) -> BrowserResult<Value> {
    let mut bytes = Vec::new();
    response
        .take(16 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| unavailable())?;
    if bytes.len() > 16 * 1024 {
        return Err(unavailable());
    }
    serde_json::from_slice(&bytes).map_err(|_| unavailable())
}

fn valid_timezone_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() < 128
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'/' | b'_' | b'-' | b'+'))
}

fn strip_managed_prefs_block(source: &str) -> String {
    let mut result = String::with_capacity(source.len());
    let mut inside = false;
    for line in source.lines() {
        let trimmed = line.trim();
        if trimmed == MANAGED_PREFS_BEGIN {
            inside = true;
            continue;
        }
        if trimmed == MANAGED_PREFS_END {
            inside = false;
            continue;
        }
        if !inside {
            result.push_str(line);
            result.push('\n');
        }
    }
    result
}

fn has_firefox_lock_markers(user_data: &Path) -> bool {
    fs::symlink_metadata(user_data.join("parent.lock")).is_ok()
        || fs::symlink_metadata(user_data.join(".parentlock")).is_ok()
        || fs::symlink_metadata(user_data.join("lock")).is_ok()
}

fn cleanup_firefox_locks(user_data: &Path) {
    for marker in ["parent.lock", ".parentlock", "lock"] {
        let path = user_data.join(marker);
        if fs::symlink_metadata(&path).is_ok() {
            let _ = fs::remove_file(path);
        }
    }
}

impl BrowserProvider for AliasModeProvider {
    fn id(&self) -> BrowserProviderId {
        BrowserProviderId::AliasMode
    }

    fn capabilities(&self) -> BrowserCapabilities {
        BrowserCapabilities {
            create: self.kernels.is_supported() || self.firefox_kernels.is_supported(),
            update: true,
            delete_environment: true,
            attach: false,
            manual_proxy: true,
            proxy_plugin: true,
            geoip: true,
            fingerprint_seed: true,
            kernel_selection: true,
            transfer: false,
        }
    }

    fn probe(&self, connection: &BrowserConnection) -> BrowserResult<ProviderProbe> {
        Self::connection(connection)?;
        let supported = self.kernels.is_supported() || self.firefox_kernels.is_supported();
        if !supported {
            return Ok(ProviderProbe {
                connected: false,
                message: "当前系统架构暂不支持 AliasMode 受管内核".into(),
                scope_id: Some(ALIASMODE_CONNECTION_ID.into()),
                capabilities: BrowserCapabilities {
                    create: false,
                    ..self.capabilities()
                },
            });
        }
        let chromium_count = self
            .kernels
            .status()
            .map(|status| status.installed.len())
            .unwrap_or(0);
        let firefox_count = self
            .firefox_kernels
            .status()
            .map(|status| status.installed.len())
            .unwrap_or(0);
        let message = if chromium_count == 0 && firefox_count == 0 {
            "可在新建 Profile 时自动下载 AliasMode 内核，或在实验室预先下载"
        } else {
            "AliasMode 内核已就绪"
        };
        Ok(ProviderProbe {
            connected: true,
            message: message.into(),
            scope_id: Some(ALIASMODE_CONNECTION_ID.into()),
            capabilities: self.capabilities(),
        })
    }

    fn list_profiles(&self, connection: &BrowserConnection) -> BrowserResult<Vec<RemoteProfile>> {
        Self::connection(connection)?;
        Ok(Vec::new())
    }

    fn list_groups(&self, connection: &BrowserConnection) -> BrowserResult<Vec<ProviderGroup>> {
        Self::connection(connection)?;
        Ok(Vec::new())
    }

    fn create_profile(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        operation_id: &str,
    ) -> BrowserResult<CreatedProfile> {
        Self::connection(connection)?;
        let _lock = self
            .operations
            .try_lock()
            .map_err(|_| BrowserError::new("profile_busy", "另一个环境操作正在进行"))?;
        let witness_path = self.witness(operation_id)?;
        if let Some(witness) = self.read_witness(operation_id)? {
            if witness.window_id != record.id
                || witness.name != record.name
                || witness.engine != record.settings.alias_engine.as_deref().unwrap_or("")
                || record
                    .kernel_version
                    .as_deref()
                    .is_some_and(|v| v != witness.version)
            {
                return Err(BrowserError::new(
                    "operation_conflict",
                    "该创建操作已用于另一个窗口",
                ));
            }
            self.finish_create(&witness)?;
            return Ok(CreatedProfile {
                profile_id: witness.window_id,
                kernel_version: Some(witness.version),
                binary_path: Some(witness.binary_path),
                provider_config: witness.provider_config,
            });
        }
        if record.binding.connection_id != connection.id
            || record.binding.provider_id != self.id()
            || record.binding.profile_id != record.id
            || record.settings.fingerprint_seed.is_none()
        {
            return Err(BrowserError::new(
                "invalid_config",
                "AliasMode 窗口配置无效",
            ));
        }
        let engine = Self::engine(record)?;
        let kernels = self.kernel(engine);
        let version = if let Some(version) = &record.kernel_version {
            version.clone()
        } else {
            kernels
                .status()
                .map_err(|e| BrowserError::new("unavailable", e))?
                .installed
                .first()
                .ok_or_else(|| {
                    BrowserError::new("invalid_config", "请先在实验室下载所选浏览器内核")
                })?
                .version
                .clone()
        };
        let verified = kernels
            .exact_kernel(&version)
            .map_err(|e| BrowserError::new("invalid_config", e))?;

        let seed = record.settings.fingerprint_seed.ok_or_else(unavailable)?;
        let frozen_json = match engine {
            AliasEngine::Chromium => {
                let frozen = generate_frozen_chromium_identity(&record.settings)?;
                serde_json::to_value(&frozen).map_err(|_| unavailable())?
            }
            AliasEngine::Firefox => {
                let major = AliasModeKernelService::firefox_major(&version).unwrap_or(159);
                let frozen = generate_frozen_firefox_identity(seed, major, &record.settings)?;
                let schema = match verified.properties_path.as_deref() {
                    Some(path) => PropertySchema::from_file(path)
                        .map_err(|err| BrowserError::new("invalid_config", err))?,
                    None => PropertySchema::builtin_default(),
                };
                // Validate full config against the kernel schema before committing the Profile.
                build_aliasmode_firefox_config(&frozen, &record.settings, None, None, &schema)?;
                serde_json::to_value(&frozen).map_err(|_| unavailable())?
            }
        };

        let profile = self.profile(&record.id)?;
        if profile.exists() {
            return Err(uncertain());
        }
        fs::create_dir_all(self.root.join(".creating")).map_err(|_| unavailable())?;
        fs::create_dir_all(self.root.join(".operations")).map_err(|_| unavailable())?;
        let staging = self.root.join(".creating").join(operation_id);
        fs::create_dir(&staging).map_err(|_| uncertain())?;
        fs::create_dir(staging.join("user-data")).map_err(|_| uncertain())?;

        let provider_config = json!({
            "engine": engine.as_str(),
            "binaryPath": verified.binary_path,
            "frozenIdentity": frozen_json,
        });
        let witness = CreateWitness {
            operation_id: operation_id.into(),
            window_id: record.id.clone(),
            name: record.name.clone(),
            version,
            binary_path: verified.binary_path,
            engine: engine.as_str().into(),
            created_at: record.created_at,
            provider_config,
        };
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(witness_path)
            .map_err(|_| uncertain())?;
        serde_json::to_writer(&mut file, &witness).map_err(|_| uncertain())?;
        file.sync_all().map_err(|_| uncertain())?;
        self.finish_create(&witness)?;
        Ok(CreatedProfile {
            profile_id: record.id.clone(),
            kernel_version: Some(witness.version),
            binary_path: Some(witness.binary_path),
            provider_config: witness.provider_config,
        })
    }

    fn update_profile(
        &self,
        connection: &BrowserConnection,
        old: &WindowRecord,
        updated: &WindowRecord,
    ) -> BrowserResult<()> {
        self.record(connection, old, false)?;
        self.record(connection, updated, false)?;
        let old_alias = old.settings.aliasmode.as_ref();
        let new_alias = updated.settings.aliasmode.as_ref();
        let identity_changed = old.binding != updated.binding
            || old.binary_path != updated.binary_path
            || old.kernel_version != updated.kernel_version
            || old.settings.fingerprint_seed != updated.settings.fingerprint_seed
            || old.settings.alias_engine != updated.settings.alias_engine
            || old.settings.operating_system != updated.settings.operating_system
            || old.settings.cpu_cores != updated.settings.cpu_cores
            || old.provider_config.get("frozenIdentity")
                != updated.provider_config.get("frozenIdentity")
            || old_alias.and_then(|c| c.native_fingerprint)
                != new_alias.and_then(|c| c.native_fingerprint)
            || old_alias.and_then(|c| c.gpu_mode.as_deref())
                != new_alias.and_then(|c| c.gpu_mode.as_deref())
            || old_alias.and_then(|c| c.gpu_anchor.as_deref())
                != new_alias.and_then(|c| c.gpu_anchor.as_deref())
            || old_alias.and_then(|c| c.webgl_vendor.as_deref())
                != new_alias.and_then(|c| c.webgl_vendor.as_deref())
            || old_alias.and_then(|c| c.webgl_renderer.as_deref())
                != new_alias.and_then(|c| c.webgl_renderer.as_deref());
        if identity_changed {
            return Err(BrowserError::new(
                "invalid_config",
                "内核、引擎与冻结硬件身份创建后不可修改",
            ));
        }
        if Self::engine(updated)? == AliasEngine::Chromium {
            let target_os = resolve_target_os(&updated.settings.operating_system)?;
            if host_os() == "windows" && target_os == "macos" {
                return Err(BrowserError::new(
                    "invalid_config",
                    "Windows 主机上的 AliasMode Chromium 不支持 macOS 伪装配置",
                ));
            }
        } else if let Some(version) = updated.kernel_version.as_deref()
            && let Ok(verified) = self.firefox_kernels.exact_kernel(version)
        {
            let identity = Self::firefox_identity(updated)?;
            let schema = match verified.properties_path.as_deref() {
                Some(path) => PropertySchema::from_file(path)
                    .map_err(|err| BrowserError::new("invalid_config", err))?,
                None => PropertySchema::builtin_default(),
            };
            build_aliasmode_firefox_config(&identity, &updated.settings, None, None, &schema)?;
        }
        self.require_stopped(&old.id)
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
        let profile = self.record(connection, record, false)?;
        self.require_stopped(&record.id)?;
        match fs::symlink_metadata(&profile) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {
                fs::remove_dir_all(profile).map_err(|_| unavailable())
            }
            _ => Err(uncertain()),
        }
    }

    fn start_profile(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        proxy: &ResolvedProxy,
    ) -> BrowserResult<()> {
        self.record(connection, record, true)?;
        self.require_stopped(&record.id)?;
        self.launch(record, proxy, false, false, None)
    }

    fn start_profile_headless(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        proxy: &ResolvedProxy,
    ) -> BrowserResult<()> {
        self.record(connection, record, true)?;
        if Self::engine(record)? == AliasEngine::Firefox {
            return Err(BrowserError::unsupported(
                "AliasMode Firefox 暂不支持无头或自动化启动",
            ));
        }
        self.require_stopped(&record.id)?;
        self.launch(record, proxy, true, true, None)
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
        if let Some(group) = sync_group {
            return self.start_profile_synced(connection, record, proxy, group);
        }
        if cancelled() {
            return Err(BrowserError::new("launch_cancelled", "launch cancelled"));
        }
        self.record(connection, record, true)?;
        if Self::engine(record)? == AliasEngine::Firefox && (headless || automation) {
            return Err(BrowserError::unsupported(
                "AliasMode Firefox 暂不支持自动化或无头启动（预留接口）",
            ));
        }
        self.require_stopped(&record.id)?;
        self.launch(
            record,
            proxy,
            automation || headless,
            headless,
            Some(cancelled),
        )
    }

    fn stop_profile(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<()> {
        self.record(connection, record, false)?;
        let engine = Self::engine(record)?;
        let mut sessions = self.sessions.lock().map_err(|_| unavailable())?;
        let Some(session) = sessions.get_mut(&record.id) else {
            drop(sessions);
            match self.observe(&record.id)? {
                WindowState::Stopped => return Ok(()),
                WindowState::Running => {
                    let profile = self.profile(&record.id)?;
                    let receipt: SessionReceipt = serde_json::from_slice(
                        &fs::read(profile.join(".raccoon-session.json"))
                            .map_err(|_| uncertain())?,
                    )
                    .map_err(|_| uncertain())?;
                    let data = profile.join("user-data");
                    if receipt.profile_id != record.id
                        || process_identity(receipt.pid, &data, engine) != Some(true)
                    {
                        return Err(uncertain());
                    }
                    stop_process(receipt.pid)?;
                    let start = Instant::now();
                    loop {
                        if pid_alive(receipt.pid) == Some(false) {
                            return if self.observe(&record.id)? == WindowState::Stopped {
                                Ok(())
                            } else {
                                Err(uncertain())
                            };
                        }
                        if start.elapsed() >= STOP_TIMEOUT {
                            return Err(uncertain());
                        }
                        std::thread::sleep(Duration::from_millis(100));
                    }
                }
                _ => return Err(uncertain()),
            }
        };
        session.state = WindowState::Stopping;
        #[cfg(unix)]
        let _ = Command::new("/bin/kill")
            .args(["-TERM", &session.child.id().to_string()])
            .status();
        #[cfg(windows)]
        let _ = session.child.kill();
        let start = Instant::now();
        loop {
            match session.child.try_wait() {
                Ok(Some(_)) => {
                    sessions.remove(&record.id);
                    if let Ok(profile) = self.profile(&record.id) {
                        let _ = fs::remove_file(profile.join(".raccoon-session.json"));
                        let data = profile.join("user-data");
                        if engine == AliasEngine::Firefox {
                            cleanup_firefox_locks(&data);
                        } else {
                            let _ = fs::remove_file(data.join("SingletonLock"));
                            let _ = fs::remove_file(data.join("DevToolsActivePort"));
                        }
                    }
                    return Ok(());
                }
                Err(_) => return Err(uncertain()),
                Ok(None) if start.elapsed() >= STOP_TIMEOUT => {
                    session.child.kill().map_err(|_| uncertain())?;
                    session.child.wait().map_err(|_| uncertain())?;
                    sessions.remove(&record.id);
                    if let Ok(profile) = self.profile(&record.id) {
                        let _ = fs::remove_file(profile.join(".raccoon-session.json"));
                        let data = profile.join("user-data");
                        if engine == AliasEngine::Firefox {
                            cleanup_firefox_locks(&data);
                        } else {
                            let _ = fs::remove_file(data.join("SingletonLock"));
                            let _ = fs::remove_file(data.join("DevToolsActivePort"));
                        }
                    }
                    return Ok(());
                }
                _ => std::thread::sleep(Duration::from_millis(100)),
            }
        }
    }

    fn observe_profiles(
        &self,
        connection: &BrowserConnection,
        records: &[WindowRecord],
    ) -> BrowserResult<ObservedProfiles> {
        Self::connection(connection)?;
        let mut states = HashMap::new();
        let mut processes = ProcessTable::default();
        for record in records {
            self.record(connection, record, false)?;
            states.insert(
                record.binding.profile_id.clone(),
                self.observe_with_processes(&record.id, Some(&mut processes))?,
            );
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
        Self::connection(connection)?;
        let _lock = self.operations.try_lock().map_err(|_| uncertain())?;
        let Some(witness) = self.read_witness(operation_id)? else {
            return Ok(None);
        };
        self.finish_create(&witness)?;
        Ok(Some(witness.profile()))
    }

    fn reconcile_update(
        &self,
        connection: &BrowserConnection,
        old: &WindowRecord,
        updated: &WindowRecord,
        evidence: &UpdateEvidence,
    ) -> BrowserResult<bool> {
        evidence.validate(self.id())?;
        self.update_profile(connection, old, updated)?;
        Ok(true)
    }

    fn automation_session(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<AutomationSession> {
        self.record(connection, record, false)?;
        if Self::engine(record)? == AliasEngine::Firefox {
            return Err(BrowserError::unsupported(
                "AliasMode Firefox 暂不支持自动化（预留接口）",
            ));
        }
        if self.observe(&record.id)? != WindowState::Running {
            return Err(unavailable());
        }
        let port = if let Some(session) = self
            .sessions
            .lock()
            .map_err(|_| unavailable())?
            .get(&record.id)
        {
            session.port
        } else {
            let receipt: SessionReceipt = serde_json::from_slice(
                &fs::read(self.profile(&record.id)?.join(".raccoon-session.json"))
                    .map_err(|_| unavailable())?,
            )
            .map_err(|_| unavailable())?;
            receipt.port
        };
        if port == 0 {
            return Err(BrowserError::new(
                "unavailable",
                "当前 AliasMode Chromium Profile 以纯人工模式运行（未开启调试端口）；如需执行自动化任务，请先停止窗口后按需启动",
            ));
        }
        Ok(AutomationSession::Cdp(CdpEndpoint::from_port(port)?))
    }
}

fn chromium_singleton_locked(data: &Path, pid: u32) -> bool {
    #[cfg(unix)]
    {
        fs::read_link(data.join("SingletonLock"))
            .is_ok_and(|link| link.to_string_lossy().ends_with(&format!("-{pid}")))
    }
    #[cfg(windows)]
    {
        let _ = pid;
        data.join("lockfile").exists() || fs::symlink_metadata(data.join("SingletonLock")).is_ok()
    }
}

fn unavailable() -> BrowserError {
    BrowserError::new("unavailable", "AliasMode 运行环境暂不可用")
}

fn uncertain() -> BrowserError {
    BrowserError::new(
        "operation_uncertain",
        "无法确认浏览器进程或环境目录状态，请关闭浏览器后重试",
    )
}

fn missing_proxy() -> BrowserError {
    BrowserError::new("invalid_config", "所选窗口代理不可用，已阻止浏览器启动")
}

#[cfg(unix)]
fn command_matches(command: &str, data: &Path, engine: AliasEngine) -> bool {
    if engine == AliasEngine::Firefox {
        command.contains("aliasmode")
            && command.contains("-profile")
            && command.contains(&data.display().to_string())
    } else {
        command.contains("Chromium")
            && command.contains(&format!("--user-data-dir={}", data.display()))
    }
}

#[cfg(unix)]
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

#[cfg(unix)]
fn process_absent_from_snapshot(
    pid: u32,
    data: &Path,
    engine: AliasEngine,
) -> (Option<bool>, bool) {
    match pid_alive(pid) {
        Some(false) => (Some(false), true),
        Some(true) => (process_identity(pid, data, engine), false),
        None => (None, false),
    }
}

#[cfg(unix)]
fn pid_alive(pid: u32) -> Option<bool> {
    Command::new("/bin/kill")
        .args(["-0", &pid.to_string()])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .ok()
        .map(|status| status.success())
}

#[cfg(unix)]
fn process_identity(pid: u32, data: &Path, engine: AliasEngine) -> Option<bool> {
    if pid_alive(pid) != Some(true) {
        return Some(false);
    }
    let output = Command::new("/bin/ps")
        .args(["-ww", "-p", &pid.to_string(), "-o", "command="])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let command = String::from_utf8(output.stdout).ok()?;
    Some(command_matches(&command, data, engine))
}

#[cfg(unix)]
fn stop_process(pid: u32) -> BrowserResult<()> {
    Command::new("/bin/kill")
        .args(["-TERM", &pid.to_string()])
        .status()
        .map_err(|_| uncertain())
        .and_then(|status| {
            if status.success() {
                Ok(())
            } else {
                Err(uncertain())
            }
        })
}

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(windows)]
fn command_matches(command: &str, data: &Path, engine: AliasEngine) -> bool {
    if engine == AliasEngine::Firefox {
        command.contains("aliasmode.exe")
            && command.contains("-profile")
            && command.contains(&data.display().to_string())
    } else {
        command.contains("chrome.exe")
            && command.contains(&format!("--user-data-dir={}", data.display()))
    }
}

#[cfg(windows)]
fn parse_windows_process_json(stdout: &[u8]) -> Option<HashMap<u32, String>> {
    let stdout = stdout.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(stdout);
    let trimmed = stdout.trim_ascii();
    if trimmed.is_empty() {
        return Some(HashMap::new());
    }
    let value: Value = serde_json::from_slice(trimmed).ok()?;
    let mut processes = HashMap::new();
    let mut insert_row = |row: &Value| -> Option<()> {
        let obj = row.as_object()?;
        let pid_val = obj
            .get("ProcessId")
            .or_else(|| obj.get("processId"))?
            .as_u64()?;
        let pid = u32::try_from(pid_val).ok()?;
        let cmd = match obj.get("CommandLine").or_else(|| obj.get("commandLine")) {
            None | Some(Value::Null) => String::new(),
            Some(Value::String(s)) => s.clone(),
            _ => return None,
        };
        if pid > 0 {
            processes.insert(pid, cmd);
        }
        Some(())
    };
    match &value {
        Value::Null => {}
        Value::Object(_) => {
            insert_row(&value)?;
        }
        Value::Array(rows) => {
            for row in rows {
                insert_row(row)?;
            }
        }
        _ => return None,
    }
    Some(processes)
}

#[cfg(windows)]
fn snapshot_processes() -> Option<HashMap<u32, String>> {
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

#[cfg(windows)]
fn process_absent_from_snapshot(
    _pid: u32,
    _data: &Path,
    _engine: AliasEngine,
) -> (Option<bool>, bool) {
    (Some(false), true)
}

#[cfg(windows)]
fn pid_alive(pid: u32) -> Option<bool> {
    let output = Command::new("powershell")
        .creation_flags(CREATE_NO_WINDOW)
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            &format!(
                "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; (Get-Process -Id {pid} -ErrorAction SilentlyContinue).Id"
            ),
        ])
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).trim() == pid.to_string())
}

#[cfg(windows)]
fn process_identity(pid: u32, data: &Path, engine: AliasEngine) -> Option<bool> {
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
    if !output.status.success() {
        return None;
    }
    let command = String::from_utf8_lossy(&output.stdout);
    Some(command_matches(&command, data, engine))
}

#[cfg(windows)]
fn stop_process(pid: u32) -> BrowserResult<()> {
    Command::new("taskkill")
        .creation_flags(CREATE_NO_WINDOW)
        .args(["/PID", &pid.to_string(), "/T"])
        .status()
        .map_err(|_| uncertain())
        .and_then(|status| {
            if status.success() {
                Ok(())
            } else {
                Err(uncertain())
            }
        })
}
