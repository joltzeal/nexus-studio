use crate::core::browser::connection_store::BrowserConnection;
use crate::core::browser::provider::automation::AutomationSession;
use crate::core::browser::provider::{
    BrowserCapabilities, BrowserError, BrowserProvider, BrowserProviderId, BrowserResult,
    CAMOUFOX_CONNECTION_ID, CreatedProfile, ObservedProfiles, ProviderGroup, ProviderProbe,
    ProxyMode, RemoteProfile, ResolvedProxy, UpdateEvidence, WindowState,
};
use crate::core::browser::providers::aliasmode_proxy::ProxyRelay;
use crate::core::browser::providers::camoufox_identity::{
    FrozenIdentity, PropertySchema, ResolvedGeoIp, build_camou_config, generate_frozen_identity,
};
use crate::core::camoufox_kernels::CamoufoxKernelService;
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
const MANAGED_PREFS_BEGIN: &str = "// BEGIN RACCOON CAMOUFOX MANAGED PREFS";
const MANAGED_PREFS_END: &str = "// END RACCOON CAMOUFOX MANAGED PREFS";

pub(crate) fn validate_properties_file(path: &Path) -> Result<(), String> {
    PropertySchema::from_file(path).map(|_| ())
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateWitness {
    operation_id: String,
    window_id: String,
    name: String,
    version: String,
    binary_path: PathBuf,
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
    state: WindowState,
    _relay: Option<ProxyRelay>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SessionReceipt {
    pid: u32,
    profile_id: String,
}

#[derive(Default)]
struct ProcessTable(Option<Option<HashMap<u32, String>>>);

impl ProcessTable {
    fn snapshot(&mut self) -> Option<&HashMap<u32, String>> {
        self.0.get_or_insert_with(snapshot_processes).as_ref()
    }
}

pub struct CamoufoxProvider {
    root: PathBuf,
    pub kernels: Arc<CamoufoxKernelService>,
    sessions: Mutex<HashMap<String, Session>>,
    operations: Mutex<()>,
}

impl CamoufoxProvider {
    pub fn new(root: PathBuf, kernels: Arc<CamoufoxKernelService>) -> Self {
        Self {
            root,
            kernels,
            sessions: Mutex::new(HashMap::new()),
            operations: Mutex::new(()),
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
                    cleanup_firefox_locks(&profile.join("user-data"));
                }
            }
        }
    }

    fn check_connection(connection: &BrowserConnection) -> BrowserResult<()> {
        if connection.provider_id != BrowserProviderId::Camoufox
            || connection.id != CAMOUFOX_CONNECTION_ID
        {
            return Err(BrowserError::new(
                "scope_mismatch",
                "Camoufox 接入绑定不一致",
            ));
        }
        Ok(())
    }

    fn profile(&self, id: &str) -> BrowserResult<PathBuf> {
        uuid::Uuid::parse_str(id)
            .map_err(|_| BrowserError::new("invalid_config", "Profile 标识无效"))?;
        Ok(self.root.join(id))
    }

    fn witness_path(&self, operation_id: &str) -> BrowserResult<PathBuf> {
        uuid::Uuid::parse_str(operation_id)
            .map_err(|_| BrowserError::new("invalid_config", "操作标识无效"))?;
        Ok(self
            .root
            .join(".operations")
            .join(format!("{operation_id}.json")))
    }

    fn read_witness(&self, operation_id: &str) -> BrowserResult<Option<CreateWitness>> {
        let path = self.witness_path(operation_id)?;
        if !path.exists() {
            return Ok(None);
        }
        let meta = fs::symlink_metadata(&path).map_err(|_| uncertain())?;
        if !meta.is_file() || meta.len() > 32 * 1024 {
            return Err(uncertain());
        }
        let witness: CreateWitness =
            serde_json::from_slice(&fs::read(&path).map_err(|_| uncertain())?)
                .map_err(|_| uncertain())?;
        if witness.operation_id != operation_id
            || uuid::Uuid::parse_str(&witness.window_id).is_err()
            || !CamoufoxKernelService::valid_version(&witness.version)
            || serde_json::from_value::<FrozenIdentity>(
                witness.provider_config["frozenIdentity"].clone(),
            )
            .is_err()
        {
            return Err(uncertain());
        }
        let expected_binding = self
            .kernels
            .binding_path(&witness.version)
            .map_err(|_| uncertain())?;
        if !same_managed_binary_binding(&Some(expected_binding), &Some(witness.binary_path.clone()))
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

    fn extract_frozen_identity(record: &WindowRecord) -> BrowserResult<FrozenIdentity> {
        serde_json::from_value(record.provider_config["frozenIdentity"].clone())
            .map_err(|_| BrowserError::new("invalid_config", "Camoufox 窗口缺少固定身份快照"))
    }

    fn validate_record_binding(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        verify_binary: bool,
    ) -> BrowserResult<(PathBuf, FrozenIdentity)> {
        Self::check_connection(connection)?;
        if record.binding.provider_id != BrowserProviderId::Camoufox
            || record.binding.connection_id != connection.id
            || record.binding.profile_id != record.id
            || record.settings.fingerprint_seed.is_none()
        {
            return Err(BrowserError::new(
                "invalid_config",
                "Camoufox Profile 绑定不完整",
            ));
        }
        let version = record
            .kernel_version
            .as_deref()
            .ok_or_else(|| BrowserError::new("invalid_config", "Profile 缺少固定内核版本"))?;
        let expected = self
            .kernels
            .binding_path(version)
            .map_err(|err| BrowserError::new("invalid_config", err))?;
        if !same_managed_binary_binding(&Some(expected), &record.binary_path) {
            return Err(BrowserError::new(
                "invalid_config",
                "内核文件与 Profile 固定绑定不一致",
            ));
        }
        let identity = Self::extract_frozen_identity(record)?;
        if verify_binary {
            self.kernels
                .exact_kernel(version)
                .map_err(|err| BrowserError::new("invalid_config", err))?;
        }
        let profile = self.profile(&record.id)?;
        if fs::symlink_metadata(&profile)
            .is_ok_and(|meta| !meta.is_dir() || meta.file_type().is_symlink())
        {
            return Err(BrowserError::new("invalid_config", "Profile 环境目录无效"));
        }
        Ok((profile, identity))
    }

    fn observe(&self, id: &str) -> BrowserResult<WindowState> {
        self.observe_with_processes(id, None)
    }

    fn observe_with_processes(
        &self,
        id: &str,
        mut table: Option<&mut ProcessTable>,
    ) -> BrowserResult<WindowState> {
        {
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
        }

        let profile = self.profile(id)?;
        let data = profile.join("user-data");
        let receipt_path = profile.join(".raccoon-session.json");

        if fs::symlink_metadata(&receipt_path).is_ok() {
            let receipt: SessionReceipt =
                serde_json::from_slice(&fs::read(&receipt_path).map_err(|_| uncertain())?)
                    .map_err(|_| uncertain())?;
            if receipt.profile_id != id || receipt.pid == 0 {
                return Ok(WindowState::Unknown);
            }
            let (identity, confirmed_dead) = match table.as_deref_mut() {
                Some(proc_table) => match proc_table.snapshot() {
                    None => (None, false),
                    Some(processes) => match processes.get(&receipt.pid) {
                        Some(cmd) => (Some(command_matches(cmd, &data)), false),
                        None => process_absent_from_snapshot(receipt.pid, &data),
                    },
                },
                None => {
                    let matched = process_identity(receipt.pid, &data);
                    let dead = matched == Some(false) && pid_alive(receipt.pid) == Some(false);
                    (matched, dead)
                }
            };
            match identity {
                Some(true) => return Ok(WindowState::Running),
                None => return Ok(WindowState::Unknown),
                Some(false) if !confirmed_dead => return Ok(WindowState::Unknown),
                Some(false) => {}
            }
            if any_process_matches_profile(&data, table.as_deref_mut()) != Some(false) {
                return Ok(WindowState::Unknown);
            }
            cleanup_firefox_locks(&data);
            fs::remove_file(&receipt_path).map_err(|_| uncertain())?;
        }

        if has_firefox_lock_markers(&data) {
            match any_process_matches_profile(&data, table) {
                Some(false) => {
                    cleanup_firefox_locks(&data);
                }
                _ => return Ok(WindowState::Unknown),
            }
        }

        Ok(WindowState::Stopped)
    }

    fn require_stopped(&self, id: &str) -> BrowserResult<()> {
        match self.observe(id)? {
            WindowState::Stopped => Ok(()),
            WindowState::Unknown | WindowState::Missing => Err(uncertain()),
            _ => Err(BrowserError::new("profile_busy", "Profile 正在运行")),
        }
    }

    fn resolved_proxy(
        record: &WindowRecord,
        resolved: &ResolvedProxy,
    ) -> BrowserResult<Option<String>> {
        if resolved.mode != record.proxy_mode || resolved.mode == ProxyMode::Provider {
            return Err(BrowserError::new(
                "invalid_config",
                "代理模式与 Profile 绑定不一致",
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
        let host = url
            .host_str()
            .ok_or_else(missing_proxy)?
            .trim_matches(['[', ']']);
        let port = url.port().ok_or_else(missing_proxy)?;
        let addrs = (host, port).to_socket_addrs().map_err(|_| {
            BrowserError::new(
                "unavailable",
                "无法解析所选代理服务器地址，已阻止浏览器启动",
            )
        })?;
        for addr in addrs {
            if TcpStream::connect_timeout(&addr, Duration::from_secs(8)).is_ok() {
                return Ok(());
            }
        }
        Err(BrowserError::new(
            "unavailable",
            "无法连接所选窗口代理服务器，已阻止浏览器启动",
        ))
    }

    fn proxy_geoip(raw: &str) -> BrowserResult<ResolvedGeoIp> {
        let client = reqwest::blocking::Client::builder()
            .user_agent("Raccoon/0.2")
            .no_proxy()
            .proxy(reqwest::Proxy::all(raw).map_err(|_| missing_proxy())?)
            .timeout(Duration::from_secs(12))
            .build()
            .map_err(|_| missing_proxy())?;

        if let Ok(resolved) = Self::query_ipwhois(&client) {
            return Ok(resolved);
        }
        Self::query_ipsb(&client)
    }

    fn query_ipwhois(client: &reqwest::blocking::Client) -> BrowserResult<ResolvedGeoIp> {
        let response = client
            .get("https://ipwho.is/")
            .send()
            .map_err(|_| BrowserError::new("unavailable", "无法通过窗口代理查询出口 IP"))?;
        if !response.status().is_success() {
            return Err(BrowserError::new("unavailable", "代理出口 IP 查询失败"));
        }
        let mut bytes = Vec::new();
        response
            .take(16 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| unavailable())?;
        if bytes.len() > 16 * 1024 {
            return Err(unavailable());
        }
        let body: Value = serde_json::from_slice(&bytes).map_err(|_| unavailable())?;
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
            .filter(|lng| (-180.0..=180.0).contains(lng));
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
        let mut bytes = Vec::new();
        response
            .take(16 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| unavailable())?;
        if bytes.len() > 16 * 1024 {
            return Err(unavailable());
        }
        let body: Value = serde_json::from_slice(&bytes).map_err(|_| unavailable())?;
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
            .filter(|lng| (-180.0..=180.0).contains(lng));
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

    fn sync_ublock_addon(
        user_data: &Path,
        bundled_xpi: Option<&Path>,
        enabled: bool,
    ) -> BrowserResult<()> {
        let extensions_dir = user_data.join("extensions");
        let target_xpi = extensions_dir.join("uBlock0@raymondhill.net.xpi");
        if !enabled {
            if fs::symlink_metadata(&target_xpi).is_ok() {
                let _ = fs::remove_file(&target_xpi);
            }
            return Ok(());
        }
        if let Some(source) = bundled_xpi
            && source.is_file()
            && !target_xpi.is_file()
        {
            fs::create_dir_all(&extensions_dir)
                .map_err(|_| BrowserError::new("unavailable", "无法准备浏览器扩展目录"))?;
            fs::copy(source, &target_xpi)
                .map_err(|_| BrowserError::new("unavailable", "无法同步内置 uBlock Origin 扩展"))?;
        }
        Ok(())
    }

    fn launch(
        &self,
        record: &WindowRecord,
        identity: &FrozenIdentity,
        resolved: &ResolvedProxy,
        cancelled: &(dyn Fn() -> bool + Sync),
    ) -> BrowserResult<()> {
        let check_cancel = || -> BrowserResult<()> {
            if cancelled() {
                Err(BrowserError::new("launch_cancelled", "launch cancelled"))
            } else {
                Ok(())
            }
        };
        check_cancel()?;

        let profile = self.profile(&record.id)?;
        let user_data = profile.join("user-data");
        if !user_data.is_dir() {
            return Err(BrowserError::new(
                "invalid_config",
                "Profile 环境目录不存在",
            ));
        }
        let version = record
            .kernel_version
            .as_deref()
            .ok_or_else(|| BrowserError::new("invalid_config", "Profile 缺少固定内核版本"))?;
        let verified = self
            .kernels
            .exact_kernel(version)
            .map_err(|err| BrowserError::new("invalid_config", err))?;
        let schema = PropertySchema::from_file(&verified.properties_path)
            .map_err(|err| BrowserError::new("invalid_config", err))?;

        let proxy_raw = Self::resolved_proxy(record, resolved)?;
        check_cancel()?;

        let mut relay = None;
        let geo = if let Some(raw) = proxy_raw.as_deref() {
            let parsed_url = url::Url::parse(raw).map_err(|_| missing_proxy())?;
            let started = ProxyRelay::start(&parsed_url)
                .map_err(|msg| BrowserError::new("invalid_config", msg))?;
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

        let camou_config = build_camou_config(identity, &record.settings, geo.as_ref(), &schema)?;

        let camoufox_cfg = record.settings.camoufox.as_ref();
        let webrtc_mode = camoufox_cfg
            .and_then(|cfg| cfg.webrtc.as_deref())
            .unwrap_or("auto");
        let ublock_enabled = camoufox_cfg
            .and_then(|cfg| cfg.ublock_origin)
            .unwrap_or(true);
        Self::sync_ublock_addon(&user_data, verified.ublock_path.as_deref(), ublock_enabled)?;

        let mut prefs = json!({
            "browser.shell.checkDefaultBrowser": false,
            "browser.aboutwelcome.enabled": false,
            "browser.startup.homepage_override.mstone": "ignore",
            "datareporting.healthreport.uploadEnabled": false,
            "datareporting.policy.dataSubmissionEnabled": false,
            "toolkit.telemetry.enabled": false,
            "app.shield.optoutstudies.enabled": false,
            "extensions.InstallDistroAddons": ublock_enabled,
            "extensions.autoDisableScopes": if ublock_enabled { 0 } else { 15 },
            "privacy.donottrackheader.enabled": camoufox_cfg.and_then(|c| c.do_not_track).unwrap_or(false),
            "privacy.globalprivacycontrol.enabled": camoufox_cfg.and_then(|c| c.global_privacy_control).unwrap_or(false),
        });

        if let Some(started_relay) = &relay {
            let port = started_relay.port();
            prefs["network.proxy.type"] = json!(1);
            prefs["network.proxy.http"] = json!("127.0.0.1");
            prefs["network.proxy.http_port"] = json!(port);
            prefs["network.proxy.ssl"] = json!("127.0.0.1");
            prefs["network.proxy.ssl_port"] = json!(port);
            prefs["network.proxy.socks_remote_dns"] = json!(true);
            prefs["network.proxy.no_proxies_on"] = json!("");
            prefs["network.proxy.failover_direct"] = json!(false);
            prefs["network.trr.mode"] = json!(5);
            prefs["network.dns.disablePrefetch"] = json!(true);
            prefs["network.predictor.enabled"] = json!(false);
            prefs["network.prefetch-next"] = json!(false);
        } else {
            prefs["network.proxy.type"] = json!(0);
            prefs["network.proxy.http"] = json!("");
            prefs["network.proxy.http_port"] = json!(0);
            prefs["network.proxy.ssl"] = json!("");
            prefs["network.proxy.ssl_port"] = json!(0);
        }

        if webrtc_mode == "block" {
            prefs["media.peerconnection.enabled"] = json!(false);
            prefs["media.peerconnection.ice.proxy_only"] = json!(true);
            prefs["media.peerconnection.ice.default_address_only"] = json!(true);
            prefs["media.peerconnection.ice.no_host"] = json!(true);
        } else if relay.is_some() {
            prefs["media.peerconnection.enabled"] = json!(true);
            prefs["media.peerconnection.ice.proxy_only"] = json!(true);
            prefs["media.peerconnection.ice.default_address_only"] = json!(true);
            prefs["media.peerconnection.ice.no_host"] = json!(true);
        } else {
            prefs["media.peerconnection.enabled"] = json!(true);
            prefs["media.peerconnection.ice.proxy_only"] = json!(false);
            prefs["media.peerconnection.ice.default_address_only"] = json!(true);
            prefs["media.peerconnection.ice.no_host"] = json!(false);
        }

        if camou_config.get("geolocation:latitude").is_some() {
            prefs["geo.enabled"] = json!(true);
        }

        Self::write_managed_user_js(&user_data, &prefs)?;
        cleanup_firefox_locks(&user_data);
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
            .arg(&user_data)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if !record.settings.start_url.is_empty() {
            command.arg(&record.settings.start_url);
        }

        let mut child = command
            .spawn()
            .map_err(|_| BrowserError::new("unavailable", "无法启动 Camoufox 浏览器内核"))?;
        let started = Instant::now();
        loop {
            if cancelled() {
                let _ = child.kill();
                let _ = child.wait();
                cleanup_firefox_locks(&user_data);
                return Err(BrowserError::new("launch_cancelled", "launch cancelled"));
            }
            if let Some(status) = child.try_wait().map_err(|_| uncertain())? {
                return Err(BrowserError::new(
                    "unavailable",
                    format!(
                        "Camoufox 进程提前退出（退出码 {}）",
                        status
                            .code()
                            .map_or_else(|| "未知".into(), |code| code.to_string())
                    ),
                ));
            }
            if process_identity(child.id(), &user_data) == Some(true)
                && has_firefox_lock_markers(&user_data)
            {
                break;
            }
            if started.elapsed() >= START_TIMEOUT {
                let _ = child.kill();
                let _ = child.wait();
                cleanup_firefox_locks(&user_data);
                return Err(BrowserError::new("unavailable", "Camoufox 浏览器启动超时"));
            }
            std::thread::sleep(Duration::from_millis(150));
        }

        let receipt = SessionReceipt {
            pid: child.id(),
            profile_id: record.id.clone(),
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
            let _ = fs::remove_file(&pending);
            cleanup_firefox_locks(&user_data);
            return Err(error);
        }

        self.sessions.lock().map_err(|_| unavailable())?.insert(
            record.id.clone(),
            Session {
                child,
                state: WindowState::Running,
                _relay: relay,
            },
        );
        Ok(())
    }
}

impl BrowserProvider for CamoufoxProvider {
    fn id(&self) -> BrowserProviderId {
        BrowserProviderId::Camoufox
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
        }
    }

    fn probe(&self, connection: &BrowserConnection) -> BrowserResult<ProviderProbe> {
        Self::check_connection(connection)?;
        let status = self
            .kernels
            .status()
            .map_err(|err| BrowserError::new("unavailable", err))?;
        if status.platform == "unsupported" {
            let mut caps = self.capabilities();
            caps.create = false;
            return Ok(ProviderProbe {
                connected: false,
                message: "Camoufox 暂不支持当前系统架构".into(),
                scope_id: Some(CAMOUFOX_CONNECTION_ID.into()),
                capabilities: caps,
            });
        }
        let has_kernel = !status.installed.is_empty();
        Ok(ProviderProbe {
            connected: true,
            message: if has_kernel {
                "内核已就绪"
            } else {
                "尚未安装内核，仍可创建 Profile；后台会自动下载，启动前需完成安装"
            }
            .into(),
            scope_id: Some(CAMOUFOX_CONNECTION_ID.into()),
            capabilities: self.capabilities(),
        })
    }

    fn list_profiles(&self, connection: &BrowserConnection) -> BrowserResult<Vec<RemoteProfile>> {
        Self::check_connection(connection)?;
        Ok(Vec::new())
    }

    fn list_groups(&self, connection: &BrowserConnection) -> BrowserResult<Vec<ProviderGroup>> {
        Self::check_connection(connection)?;
        Ok(Vec::new())
    }

    fn create_profile(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        operation_id: &str,
    ) -> BrowserResult<CreatedProfile> {
        Self::check_connection(connection)?;
        let _lock = self
            .operations
            .try_lock()
            .map_err(|_| BrowserError::new("profile_busy", "另一个环境操作正在进行"))?;
        let witness_path = self.witness_path(operation_id)?;
        if let Some(witness) = self.read_witness(operation_id)? {
            if witness.window_id != record.id
                || witness.name != record.name
                || record
                    .kernel_version
                    .as_deref()
                    .is_some_and(|requested| requested != witness.version)
            {
                return Err(BrowserError::new(
                    "operation_conflict",
                    "该创建操作已用于另一个 Profile",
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
        {
            return Err(BrowserError::new(
                "invalid_config",
                "Camoufox Profile 配置绑定无效",
            ));
        }
        let seed = record
            .settings
            .fingerprint_seed
            .ok_or_else(|| BrowserError::new("invalid_config", "缺少指纹种子"))?;
        let version = if let Some(requested) = &record.kernel_version {
            requested.clone()
        } else {
            self.kernels
                .installed()
                .map_err(|err| BrowserError::new("unavailable", err))?
                .into_iter()
                .next()
                .ok_or_else(|| {
                    BrowserError::new("invalid_config", "请先在实验室下载或准备 Camoufox 内核")
                })?
                .version
        };
        let verified = self
            .kernels
            .exact_kernel(&version)
            .map_err(|err| BrowserError::new("invalid_config", err))?;
        let firefox_major = CamoufoxKernelService::firefox_major(&version)
            .ok_or_else(|| BrowserError::new("invalid_config", "无法识别 Camoufox 主版本号"))?;
        let schema = PropertySchema::from_file(&verified.properties_path)
            .map_err(|err| BrowserError::new("invalid_config", err))?;
        let frozen_identity = generate_frozen_identity(seed, firefox_major, &record.settings)?;
        // Validate configuration build against the kernel's property contract before committing.
        build_camou_config(&frozen_identity, &record.settings, None, &schema)?;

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
            "binaryPath": verified.binary_path,
            "frozenIdentity": frozen_identity,
        });
        let witness = CreateWitness {
            operation_id: operation_id.to_string(),
            window_id: record.id.clone(),
            name: record.name.clone(),
            version,
            binary_path: verified.binary_path,
            created_at: record.created_at,
            provider_config,
        };
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&witness_path)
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
        let (_, old_identity) = self.validate_record_binding(connection, old, false)?;
        let (_, new_identity) = self.validate_record_binding(connection, updated, false)?;
        let old_gpu = old
            .settings
            .camoufox
            .as_ref()
            .map(|c| (c.webgl_vendor.as_deref(), c.webgl_renderer.as_deref()));
        let new_gpu = updated
            .settings
            .camoufox
            .as_ref()
            .map(|c| (c.webgl_vendor.as_deref(), c.webgl_renderer.as_deref()));
        if old.binding != updated.binding
            || !same_managed_binary_binding(&old.binary_path, &updated.binary_path)
            || old.kernel_version != updated.kernel_version
            || old.settings.fingerprint_seed != updated.settings.fingerprint_seed
            || old.settings.operating_system != updated.settings.operating_system
            || old.settings.cpu_cores != updated.settings.cpu_cores
            || old_gpu != new_gpu
            || old_identity != new_identity
        {
            return Err(BrowserError::new(
                "invalid_config",
                "内核版本、操作系统、CPU 与 GPU 身份创建后不可修改",
            ));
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
        let (profile, _) = self.validate_record_binding(connection, record, false)?;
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
        self.start_profile_checked(connection, record, proxy, None, false, &|| false)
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
        if headless {
            return self.start_profile_headless(connection, record, proxy);
        }
        if let Some(group) = sync_group {
            return self.start_profile_synced(connection, record, proxy, group);
        }
        let (_, identity) = self.validate_record_binding(connection, record, true)?;
        self.require_stopped(&record.id)?;
        self.launch(record, &identity, proxy, cancelled)
    }

    fn stop_profile(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<()> {
        self.validate_record_binding(connection, record, false)?;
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
                        || process_identity(receipt.pid, &data) != Some(true)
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
                        cleanup_firefox_locks(&profile.join("user-data"));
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
                        cleanup_firefox_locks(&profile.join("user-data"));
                    }
                    return Ok(());
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            }
        }
    }

    fn observe_profiles(
        &self,
        connection: &BrowserConnection,
        records: &[WindowRecord],
    ) -> BrowserResult<ObservedProfiles> {
        Self::check_connection(connection)?;
        let mut states = HashMap::new();
        let mut processes = ProcessTable::default();
        for record in records {
            self.validate_record_binding(connection, record, false)?;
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
        Self::check_connection(connection)?;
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
        self.validate_record_binding(connection, record, false)?;
        Err(BrowserError::unsupported(
            "Camoufox 基于 Firefox 内核，不提供 CDP 自动化会话",
        ))
    }
}

fn unavailable() -> BrowserError {
    BrowserError::new("unavailable", "Camoufox 运行环境暂不可用")
}

fn uncertain() -> BrowserError {
    BrowserError::new(
        "operation_uncertain",
        "无法确认 Camoufox 浏览器进程或环境目录状态，请关闭浏览器后重试",
    )
}

fn missing_proxy() -> BrowserError {
    BrowserError::new("invalid_config", "所选窗口代理不可用，已阻止浏览器启动")
}

fn valid_timezone_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() < 128
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'/' | b'_' | b'-' | b'+'))
}

fn escape_ascii_json(value: &Value) -> BrowserResult<String> {
    let utf8 = serde_json::to_string(value).map_err(|_| unavailable())?;
    let mut ascii = String::with_capacity(utf8.len());
    for ch in utf8.chars() {
        if ch.is_ascii() {
            ascii.push(ch);
        } else {
            let mut buf = [0_u16; 2];
            for unit in ch.encode_utf16(&mut buf) {
                ascii.push_str(&format!("\\u{unit:04x}"));
            }
        }
    }
    Ok(ascii)
}

fn strip_managed_prefs_block(contents: &str) -> String {
    let mut kept = Vec::new();
    let mut inside = false;
    for line in contents.lines() {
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
            kept.push(line);
        }
    }
    kept.join("\n")
}

fn has_firefox_lock_markers(data: &Path) -> bool {
    fs::symlink_metadata(data.join("parent.lock")).is_ok()
        || fs::symlink_metadata(data.join(".parentlock")).is_ok()
        || fs::symlink_metadata(data.join("lock")).is_ok()
}

fn cleanup_firefox_locks(data: &Path) {
    for marker in ["lock", ".parentlock", "parent.lock"] {
        let path = data.join(marker);
        if fs::symlink_metadata(&path).is_ok() {
            let _ = fs::remove_file(path);
        }
    }
}

fn any_process_matches_profile(data: &Path, table: Option<&mut ProcessTable>) -> Option<bool> {
    match table {
        Some(proc_table) => proc_table
            .snapshot()
            .map(|map| map.values().any(|cmd| command_matches(cmd, data))),
        None => snapshot_processes().map(|map| map.values().any(|cmd| command_matches(cmd, data))),
    }
}

#[cfg(unix)]
fn command_matches(command: &str, data: &Path) -> bool {
    let lower = command.to_ascii_lowercase();
    lower.contains("camoufox")
        && command.contains("-profile")
        && command.contains(&data.display().to_string())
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
fn process_absent_from_snapshot(pid: u32, data: &Path) -> (Option<bool>, bool) {
    match pid_alive(pid) {
        Some(false) => (Some(false), true),
        Some(true) => (process_identity(pid, data), false),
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
fn process_identity(pid: u32, data: &Path) -> Option<bool> {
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
    Some(command_matches(&command, data))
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
fn command_matches(command: &str, data: &Path) -> bool {
    let lower = command.to_ascii_lowercase();
    lower.contains("camoufox.exe")
        && command.contains("-profile")
        && command.contains(&data.display().to_string())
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
fn process_absent_from_snapshot(_pid: u32, _data: &Path) -> (Option<bool>, bool) {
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
fn process_identity(pid: u32, data: &Path) -> Option<bool> {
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
    Some(command_matches(&command, data))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ascii_json_escapes_multibyte_chars_for_safe_chunking() {
        let val = json!({ "note": "测试🦊", "width": 1920 });
        let encoded = escape_ascii_json(&val).unwrap();
        assert!(encoded.is_ascii());
        let reparsed: Value = serde_json::from_str(&encoded).unwrap();
        assert_eq!(reparsed, val);
    }

    #[test]
    fn managed_prefs_block_preserves_unrelated_user_js_lines() {
        let original = "user_pref(\"custom.pref\", true);\n// BEGIN RACCOON CAMOUFOX MANAGED PREFS\nuser_pref(\"network.proxy.type\", 1);\n// END RACCOON CAMOUFOX MANAGED PREFS\n";
        let stripped = strip_managed_prefs_block(original);
        assert_eq!(stripped.trim(), "user_pref(\"custom.pref\", true);");
    }
}
