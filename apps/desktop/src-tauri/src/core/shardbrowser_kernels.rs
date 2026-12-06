use crate::core::browser::provider::{BrowserError, BrowserProviderId, BrowserResult};
use crate::core::network_proxy::NetworkProxyStore;
use crate::core::window_service::WindowService;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use shardx::{ShardX, ShardXOptions};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::State;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShardPriority {
    Background,
    Foreground,
}

impl ShardPriority {
    fn as_str(self) -> &'static str {
        match self {
            Self::Background => "background",
            Self::Foreground => "foreground",
        }
    }

    fn parse(value: Option<&str>) -> Result<Self, String> {
        match value.unwrap_or("background") {
            "background" => Ok(Self::Background),
            "foreground" => Ok(Self::Foreground),
            _ => Err("内核下载优先级无效".into()),
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShardKernel {
    pub version: String,
    pub binary_path: PathBuf,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShardStatus {
    pub platform: &'static str,
    pub installed: Vec<ShardKernel>,
    pub downloading: bool,
    pub download: ShardDownload,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShardRelease {
    pub version: String,
    pub platform: String,
    pub checked_at: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShardDownload {
    pub phase: &'static str,
    pub label: Option<String>,
    pub received_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: Option<f64>,
    pub error: Option<String>,
    pub priority: Option<&'static str>,
    pub queued: bool,
}

impl ShardDownload {
    fn phase(phase: &'static str) -> Self {
        Self {
            phase,
            label: None,
            received_bytes: 0,
            total_bytes: None,
            percent: None,
            error: None,
            priority: None,
            queued: false,
        }
    }

    fn with_priority(phase: &'static str, priority: ShardPriority) -> Self {
        Self {
            priority: Some(priority.as_str()),
            ..Self::phase(phase)
        }
    }

    fn active(&self) -> bool {
        matches!(
            self.phase,
            "preparing" | "downloading" | "extracting" | "verifying" | "cancelling"
        )
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShardFingerprintStatus {
    pub phase: &'static str,
    pub label: Option<String>,
    pub received_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: Option<f64>,
    pub error: Option<String>,
    pub etag: Option<String>,
    pub checked_at: Option<u64>,
    pub official_count: usize,
    pub ready: bool,
}

impl ShardFingerprintStatus {
    fn phase(phase: &'static str) -> Self {
        Self {
            phase,
            label: None,
            received_bytes: 0,
            total_bytes: None,
            percent: None,
            error: None,
            etag: None,
            checked_at: None,
            official_count: 0,
            ready: false,
        }
    }

    fn active(&self) -> bool {
        matches!(
            self.phase,
            "checking" | "preparing" | "downloading" | "extracting" | "verifying"
        )
    }
}

struct DownloadState {
    job: ShardDownload,
    pending: Option<ShardPriority>,
}

#[derive(Deserialize)]
struct Manifest {
    installed_chromium_version: Option<String>,
    fingerprints_etag: Option<String>,
}

pub struct ShardKernelService {
    root: PathBuf,
    network: Option<NetworkProxyStore>,
    download: Arc<Mutex<DownloadState>>,
    cancelled: Arc<AtomicBool>,
    worker: Arc<AtomicBool>,
    fingerprint_root: PathBuf,
    fingerprint: Arc<Mutex<ShardFingerprintStatus>>,
    fingerprint_cancelled: Arc<AtomicBool>,
    fingerprint_worker: Arc<AtomicBool>,
}

struct CachedDigest {
    len: u64,
    modified: Option<SystemTime>,
    sha256: String,
}

static DIGEST_CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedDigest>>> = OnceLock::new();

impl ShardKernelService {
    fn digest(path: &std::path::Path) -> Result<String, String> {
        let metadata = fs::metadata(path).map_err(|_| "无法读取内核文件")?;
        let len = metadata.len();
        let modified = metadata.modified().ok();
        let key = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        if modified.is_some()
            && let Ok(cache) = DIGEST_CACHE
                .get_or_init(|| Mutex::new(HashMap::new()))
                .lock()
            && let Some(entry) = cache.get(&key)
            && entry.len == len
            && entry.modified == modified
        {
            return Ok(entry.sha256.clone());
        }
        let mut file = fs::File::open(path).map_err(|_| "无法读取内核文件")?;
        let mut sha = Sha256::new();
        let mut chunk = [0_u8; 128 * 1024];
        loop {
            let count = file.read(&mut chunk).map_err(|_| "无法校验内核文件")?;
            if count == 0 {
                break;
            }
            sha.update(&chunk[..count]);
        }
        let sha256 = format!("{:x}", sha.finalize());
        if let Ok(mut cache) = DIGEST_CACHE
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
        {
            cache.insert(
                key,
                CachedDigest {
                    len,
                    modified,
                    sha256: sha256.clone(),
                },
            );
        }
        Ok(sha256)
    }
    pub fn new(root: PathBuf, network: Option<NetworkProxyStore>) -> Self {
        let fingerprint_root = root
            .parent()
            .unwrap_or(&root)
            .join("shardbrowser-fingerprints")
            .join("official");
        Self {
            root,
            network,
            download: Arc::new(Mutex::new(DownloadState {
                job: ShardDownload::phase("idle"),
                pending: None,
            })),
            cancelled: Arc::new(AtomicBool::new(false)),
            worker: Arc::new(AtomicBool::new(false)),
            fingerprint_root,
            fingerprint: Arc::new(Mutex::new(ShardFingerprintStatus::phase("idle"))),
            fingerprint_cancelled: Arc::new(AtomicBool::new(false)),
            fingerprint_worker: Arc::new(AtomicBool::new(false)),
        }
    }

    pub(crate) fn app_network_proxy_url(&self) -> Option<String> {
        self.network
            .as_ref()
            .and_then(|store| store.get().ok())
            .and_then(|proxy| proxy.resolve().ok())
            .flatten()
    }

    pub fn valid_version(version: &str) -> bool {
        version.len() <= 48
            && version.split('.').count() == 4
            && version.split('.').all(|part| {
                !part.is_empty()
                    && part.bytes().all(|byte| byte.is_ascii_digit())
                    && part.parse::<u32>().is_ok()
            })
    }

    fn sdk(&self, root: PathBuf) -> Result<ShardX, String> {
        let download = Arc::clone(&self.download);
        let progress_cancelled = Arc::clone(&self.cancelled);
        let sdk = ShardX::new(ShardXOptions {
            cache_dir: Some(root),
            progress: Some(Arc::new(move |label, received, total| {
                if progress_cancelled.load(Ordering::Relaxed) {
                    return;
                }
                if let Ok(mut state) = download.lock() {
                    let (phase, label) = if let Some(label) = label.strip_prefix("extracting:") {
                        ("extracting", label)
                    } else if let Some(label) = label.strip_prefix("verifying:") {
                        ("verifying", label)
                    } else {
                        ("downloading", label)
                    };
                    let priority = state.job.priority;
                    let queued = state.job.queued;
                    state.job = ShardDownload {
                        phase,
                        label: Some(label.to_string()),
                        received_bytes: received,
                        total_bytes: (total > 0).then_some(total),
                        percent: (total > 0)
                            .then(|| (received as f64 / total as f64 * 100.0).clamp(0.0, 100.0)),
                        error: None,
                        priority,
                        queued,
                    };
                }
            })),
            ..Default::default()
        })
        .map_err(|_| "当前系统无法运行 ShardBrowser 内核".to_string())?;
        let cancelled = Arc::clone(&self.cancelled);
        sdk.runtime
            .set_cancel_check(Arc::new(move || cancelled.load(Ordering::Relaxed)));
        Ok(sdk)
    }

    fn fingerprint_sdk(&self) -> Result<ShardX, String> {
        let fingerprint = Arc::clone(&self.fingerprint);
        let cancelled = Arc::clone(&self.fingerprint_cancelled);
        let sdk = ShardX::new(ShardXOptions {
            cache_dir: Some(self.fingerprint_root.clone()),
            progress: Some(Arc::new(move |label, received, total| {
                if cancelled.load(Ordering::Relaxed) {
                    return;
                }
                if let Ok(mut job) = fingerprint.lock() {
                    let (phase, label) = if let Some(label) = label.strip_prefix("extracting:") {
                        ("extracting", label)
                    } else if let Some(label) = label.strip_prefix("verifying:") {
                        ("verifying", label)
                    } else {
                        ("downloading", label)
                    };
                    job.phase = phase;
                    job.label = Some(label.to_string());
                    job.received_bytes = received;
                    job.total_bytes = (total > 0).then_some(total);
                    job.percent = (total > 0)
                        .then(|| (received as f64 / total as f64 * 100.0).clamp(0.0, 100.0));
                    job.error = None;
                }
            })),
            ..Default::default()
        })
        .map_err(|_| "当前系统无法运行 ShardBrowser 内核".to_string())?;
        let cancelled = Arc::clone(&self.fingerprint_cancelled);
        sdk.runtime
            .set_cancel_check(Arc::new(move || cancelled.load(Ordering::Relaxed)));
        Ok(sdk)
    }

    pub fn pinned(&self, version: &str) -> Result<ShardX, String> {
        self.pinned_with_profiles(version, None)
    }

    pub fn pinned_with_profiles(
        &self,
        version: &str,
        profiles: Option<PathBuf>,
    ) -> Result<ShardX, String> {
        if !Self::valid_version(version) {
            return Err("内核版本无效".into());
        }
        let root = self.root.join(version);
        let meta = fs::symlink_metadata(&root).map_err(|_| "固定内核目录不存在")?;
        if !meta.is_dir() || meta.file_type().is_symlink() {
            return Err("固定内核目录无效".into());
        }
        let sdk = ShardX::new(ShardXOptions {
            cache_dir: Some(root),
            profiles_dir: profiles,
            ..Default::default()
        })
        .map_err(|_| "当前系统无法运行 ShardBrowser 内核".to_string())?;
        sdk.runtime
            .use_installed(version)
            .map_err(|_| "固定内核缺失或已变化，请重新下载".to_string())?;
        let binary = sdk.runtime.binary_path();
        let binary_meta = fs::symlink_metadata(&binary).map_err(|_| "固定内核文件缺失")?;
        if !binary_meta.is_file() || binary_meta.len() == 0 {
            return Err("固定内核文件无效".into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if binary_meta.permissions().mode() & 0o111 == 0 {
                return Err("固定内核不可执行".into());
            }
        }
        let hash_path = sdk.runtime.root.join("raccoon.sha256");
        let hash_meta = fs::symlink_metadata(&hash_path).map_err(|_| "固定内核缺少完整性记录")?;
        if !hash_meta.is_file() || hash_meta.len() != 64 {
            return Err("固定内核完整性记录无效".into());
        }
        let expected =
            fs::read_to_string(hash_path).map_err(|_| "固定内核缺少完整性记录".to_string())?;
        if expected.len() != 64
            || !expected.bytes().all(|byte| byte.is_ascii_hexdigit())
            || Self::digest(&sdk.runtime.binary_path())? != expected
        {
            return Err("固定内核文件已变化，请重新下载".into());
        }
        Ok(sdk)
    }

    pub fn installed(&self) -> Result<Vec<ShardKernel>, String> {
        let mut installed = Vec::new();
        if !self.root.exists() {
            return Ok(installed);
        }
        self.cleanup_staging();
        for entry in fs::read_dir(&self.root).map_err(|_| "无法读取本机内核")? {
            let entry = entry.map_err(|_| "无法读取本机内核")?;
            let version = entry.file_name().to_string_lossy().into_owned();
            if !Self::valid_version(&version)
                || !entry.file_type().map_err(|_| "无法读取本机内核")?.is_dir()
            {
                continue;
            }
            if let Ok(sdk) = self.pinned(&version) {
                installed.push(ShardKernel {
                    version,
                    binary_path: sdk.runtime.binary_path(),
                });
            }
        }
        installed.sort_by(|a, b| {
            let numeric = |version: &str| {
                version
                    .split('.')
                    .map(|part| part.parse::<u64>().unwrap_or(0))
                    .collect::<Vec<_>>()
            };
            numeric(&b.version).cmp(&numeric(&a.version))
        });
        Ok(installed)
    }

    fn cleanup_staging(&self) {
        if self
            .download
            .lock()
            .map(|state| state.job.active())
            .unwrap_or(true)
        {
            return;
        }
        let Ok(entries) = fs::read_dir(&self.root) else {
            return;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            if !name.to_string_lossy().starts_with(".install-") {
                continue;
            }
            if entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }

    pub fn status(&self) -> Result<ShardStatus, String> {
        let platform = if shardx::host_spec().is_ok() {
            "supported"
        } else {
            "unsupported"
        };
        // Inventory verification can take time. Read the job afterwards so a
        // completed inventory read cannot replace newer progress with a snapshot.
        let installed = self.installed()?;
        let download = self
            .download
            .lock()
            .map_err(|_| "内核状态不可用")?
            .job
            .clone();
        Ok(ShardStatus {
            platform,
            installed,
            downloading: download.active(),
            download,
        })
    }

    pub fn check_latest(&self) -> Result<ShardRelease, String> {
        let sdk = self.sdk(self.root.clone())?;
        if let Some(network) = &self.network {
            let proxy = network.get()?.resolve()?;
            sdk.runtime
                .set_download_proxy(proxy.as_deref())
                .map_err(|_| "下载代理配置无效")?;
        }
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| "无法启动内核版本检查")?;
        let version = runtime
            .block_on(sdk.runtime.latest_chromium_version())
            .map_err(|_| "无法检查最新内核，请检查应用代理或网络后重试")?;
        if !Self::valid_version(&version) {
            return Err("最新内核版本信息无效，请稍后重试".into());
        }
        let checked_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or(0);
        Ok(ShardRelease {
            version,
            platform: format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH),
            checked_at,
        })
    }

    pub fn official_fingerprints_dir(&self) -> PathBuf {
        self.fingerprint_root.join("fingerprints")
    }

    pub(crate) fn kernel_fingerprints_dir(&self, version: &str) -> Result<PathBuf, String> {
        if !Self::valid_version(version) {
            return Err("内核版本无效".into());
        }
        Ok(self.root.join(version).join("fingerprints"))
    }

    fn official_fingerprint_count(&self) -> usize {
        let dir = self.official_fingerprints_dir();
        fs::read_dir(dir)
            .map(|entries| {
                entries
                    .flatten()
                    .filter(|entry| {
                        entry.path().extension().and_then(|ext| ext.to_str()) == Some("json")
                    })
                    .count()
            })
            .unwrap_or(0)
    }

    fn official_manifest(&self) -> Option<Manifest> {
        fs::read(self.fingerprint_root.join("manifest.json"))
            .ok()
            .and_then(|body| serde_json::from_slice(&body).ok())
    }

    fn official_checked_at(&self) -> Option<u64> {
        fs::metadata(self.fingerprint_root.join("manifest.json"))
            .ok()
            .and_then(|meta| meta.modified().ok())
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as u64)
    }

    pub fn fingerprint_status(&self) -> Result<ShardFingerprintStatus, String> {
        let mut status = self
            .fingerprint
            .lock()
            .map_err(|_| "指纹库状态不可用")?
            .clone();
        status.official_count = self.official_fingerprint_count();
        status.ready = status.official_count > 0;
        if status.phase == "idle" && status.ready {
            status.phase = "ready";
        }
        if let Some(manifest) = self.official_manifest() {
            status.etag = manifest.fingerprints_etag;
        }
        status.checked_at = self.official_checked_at();
        Ok(status)
    }

    pub fn begin_fingerprint_sync(&self) -> Result<bool, String> {
        if self
            .download
            .lock()
            .map(|state| state.job.active())
            .unwrap_or(true)
        {
            return Ok(false);
        }
        let mut job = self.fingerprint.lock().map_err(|_| "指纹库状态不可用")?;
        if job.active() {
            return Ok(false);
        }
        self.fingerprint_cancelled.store(false, Ordering::SeqCst);
        *job = ShardFingerprintStatus::phase("checking");
        Ok(true)
    }

    fn sync_fingerprints_inner(&self) -> Result<(), String> {
        let sdk = self.fingerprint_sdk()?;
        if let Some(network) = &self.network {
            let proxy = network.get()?.resolve()?;
            sdk.runtime
                .set_download_proxy(proxy.as_deref())
                .map_err(|_| "下载代理配置无效")?;
        }
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| "无法启动指纹库同步")?;
        runtime
            .block_on(sdk.runtime.sync_fingerprints())
            .map(|_| ())
            .map_err(|_| "指纹库同步失败，请检查网络后重试".to_string())
    }

    pub fn sync_fingerprints(&self) {
        if self.fingerprint_worker.swap(true, Ordering::SeqCst) {
            return;
        }
        if self
            .download
            .lock()
            .map(|state| state.job.active())
            .unwrap_or(true)
        {
            self.fingerprint_worker.store(false, Ordering::SeqCst);
            return;
        }
        let result = self.sync_fingerprints_inner();
        if let Ok(mut job) = self.fingerprint.lock() {
            let phase = if result.is_ok() { "ready" } else { "failed" };
            *job = ShardFingerprintStatus::phase(phase);
            job.error = result.err();
            job.official_count = self.official_fingerprint_count();
            job.ready = job.official_count > 0;
            if let Some(manifest) = self.official_manifest() {
                job.etag = manifest.fingerprints_etag;
            }
            job.checked_at = self.official_checked_at();
        }
        self.fingerprint_worker.store(false, Ordering::SeqCst);
    }

    /// Repair support assets on an installed, pinned release without changing
    /// the engine build. Safe to call repeatedly; current assets are a no-op.
    pub fn sync_runtime_assets(&self, version: &str) -> Result<(), String> {
        let sdk = self.pinned(version)?;
        if let Some(network) = &self.network {
            let proxy = network.get()?.resolve()?;
            sdk.runtime
                .set_download_proxy(proxy.as_deref())
                .map_err(|_| "下载代理配置无效")?;
        }
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| "无法启动运行时资源检查")?;
        runtime
            .block_on(sdk.runtime.sync_assets())
            .map(|_| ())
            .map_err(|_| "运行时资源检查失败，请稍后重试".to_string())
    }

    /// Queue a download. A foreground request preempts a silent background
    /// update; the worker keeps the old staging tree untouched until it has
    /// stopped and then starts the foreground download.
    pub fn request_download(&self, priority: Option<&str>) -> Result<(), String> {
        let priority = ShardPriority::parse(priority)?;
        let mut state = self.download.lock().map_err(|_| "下载状态不可用")?;
        if state.job.active() {
            let current = if state.job.priority == Some("foreground") {
                ShardPriority::Foreground
            } else {
                ShardPriority::Background
            };
            if priority == ShardPriority::Foreground && current == ShardPriority::Background {
                state.pending = Some(ShardPriority::Foreground);
                state.job.phase = "cancelling";
                state.job.label = Some("正在为前台任务让路".into());
                state.job.percent = None;
                state.job.total_bytes = None;
                state.job.error = None;
                state.job.queued = true;
                self.cancelled.store(true, Ordering::SeqCst);
            }
            return Ok(());
        }
        self.cancelled.store(false, Ordering::SeqCst);
        state.pending = None;
        state.job = ShardDownload::with_priority("preparing", priority);
        Ok(())
    }

    pub fn cancel_download(&self) -> Result<(), String> {
        let mut state = self.download.lock().map_err(|_| "下载状态不可用")?;
        if !state.job.active() {
            return Err("没有正在进行的下载".into());
        }
        state.pending = None;
        self.cancelled.store(true, Ordering::SeqCst);
        state.job.phase = "cancelling";
        state.job.label = Some("正在取消".into());
        state.job.percent = None;
        state.job.total_bytes = None;
        state.job.error = None;
        state.job.queued = false;
        Ok(())
    }

    /// Resolve a kernel for a foreground operation. An explicitly selected
    /// version must already be installed: silently downloading a different
    /// build would create a Profile against an engine the operator did not
    /// choose. With no selection, the newest installed build is reused; an
    /// empty machine requests a foreground download and waits for it.
    pub fn ensure_installed_foreground(&self, requested: Option<&str>) -> Result<String, String> {
        let requested = requested.map(str::trim).filter(|value| !value.is_empty());
        if let Some(version) = requested {
            if !Self::valid_version(version) {
                return Err("内核版本无效".into());
            }
            if self.installed()?.iter().any(|item| item.version == version) {
                return Ok(version.to_string());
            }
            return Err("所选浏览器内核未安装，请重新选择或下载".into());
        }
        if let Some(installed) = self.installed()?.into_iter().next() {
            return Ok(installed.version);
        }

        self.request_download(Some("foreground"))?;
        // If another task already owns the worker, this returns immediately
        // and the loop below follows its foreground job.
        self.run_downloads();
        let deadline = Instant::now() + Duration::from_secs(30 * 60);
        loop {
            let (active, phase, error) = {
                let state = self.download.lock().map_err(|_| "下载状态不可用")?;
                (state.job.active(), state.job.phase, state.job.error.clone())
            };
            if !active {
                if let Some(installed) = self.installed()?.into_iter().next() {
                    return Ok(installed.version);
                }
                return Err(error.unwrap_or_else(|| {
                    if phase == "cancelled" {
                        "内核下载已取消".into()
                    } else {
                        "内核下载失败，请检查网络与磁盘空间".into()
                    }
                }));
            }
            if Instant::now() >= deadline {
                return Err("等待浏览器内核准备超时，请稍后重试".into());
            }
            std::thread::sleep(Duration::from_millis(250));
        }
    }

    pub fn run_downloads(&self) {
        if self.worker.swap(true, Ordering::SeqCst) {
            return;
        }
        loop {
            let active = self
                .download
                .lock()
                .map(|state| state.job.active())
                .unwrap_or(false);
            if !active {
                break;
            }
            let result = self.download_inner();
            let mut state = match self.download.lock() {
                Ok(state) => state,
                Err(_) => break,
            };
            if let Some(next) = state.pending.take() {
                self.cancelled.store(false, Ordering::SeqCst);
                state.job = ShardDownload::with_priority("preparing", next);
                drop(state);
                continue;
            }
            let cancelled = self.cancelled.load(Ordering::SeqCst);
            let phase = match (&result, cancelled) {
                (Err(_), true) => "cancelled",
                (Ok(_), _) => "ready",
                _ => "failed",
            };
            let priority = state.job.priority;
            state.job = ShardDownload {
                priority,
                ..ShardDownload::phase(phase)
            };
            if phase == "failed" {
                state.job.error = result.err();
            }
            break;
        }
        self.worker.store(false, Ordering::SeqCst);
        // A request can land between the loop's final check and the flag.
        if self
            .download
            .lock()
            .map(|state| state.job.active())
            .unwrap_or(false)
        {
            self.run_downloads();
        }
    }

    fn download_inner(&self) -> Result<String, String> {
        fs::create_dir_all(&self.root).map_err(|_| "无法创建内核目录")?;
        let staging = self.root.join(format!(".install-{}", uuid::Uuid::new_v4()));
        let result = (|| {
            let sdk = self.sdk(staging.clone())?;
            if let Some(network) = &self.network {
                let proxy = network.get()?.resolve()?;
                sdk.runtime
                    .set_download_proxy(proxy.as_deref())
                    .map_err(|_| "下载代理配置无效")?;
            }
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|_| "无法启动内核下载任务")?;
            runtime.block_on(sdk.runtime.install(false)).map_err(|_| {
                if self.cancelled.load(Ordering::SeqCst) {
                    "内核下载已取消".to_string()
                } else {
                    "内核下载失败，请检查网络与磁盘空间".to_string()
                }
            })?;
            if self.cancelled.load(Ordering::SeqCst) {
                return Err("内核下载已取消".into());
            }
            {
                let mut state = self.download.lock().map_err(|_| "下载状态不可用")?;
                let priority = state.job.priority;
                state.job = ShardDownload {
                    priority,
                    ..ShardDownload::phase("verifying")
                };
            }
            let manifest: Manifest = serde_json::from_slice(
                &fs::read(sdk.runtime.manifest_path()).map_err(|_| "内核清单缺失")?,
            )
            .map_err(|_| "内核清单损坏")?;
            let version = manifest.installed_chromium_version.ok_or("内核版本缺失")?;
            if !Self::valid_version(&version) || !sdk.runtime.installed() {
                return Err("下载的内核版本无效".into());
            }
            sdk.runtime
                .use_installed(&version)
                .map_err(|_| "下载的内核不完整")?;
            let dest = self.root.join(&version);
            if dest.exists() {
                self.pinned(&version)?;
                return Ok(version);
            }
            let digest = Self::digest(&sdk.runtime.binary_path())?;
            let mut hash = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(staging.join("raccoon.sha256"))
                .map_err(|_| "无法写入内核完整性记录")?;
            hash.write_all(digest.as_bytes())
                .map_err(|_| "无法写入内核完整性记录")?;
            hash.sync_all().map_err(|_| "无法写入内核完整性记录")?;
            fs::rename(&staging, dest).map_err(|_| "无法保存已下载内核")?;
            #[cfg(unix)]
            fs::File::open(&self.root)
                .and_then(|dir| dir.sync_all())
                .map_err(|_| "无法保存内核目录")?;
            Ok(version)
        })();
        if staging.exists() {
            let _ = fs::remove_dir_all(staging);
        }
        result
    }

    pub fn remove(&self, version: &str) -> Result<(), String> {
        if !Self::valid_version(version) {
            return Err("内核版本无效".into());
        }
        let download = self.download.lock().map_err(|_| "内核状态不可用")?;
        if download.job.active() {
            return Err("内核正在下载".into());
        }
        let root = self.root.join(version);
        let meta = fs::symlink_metadata(&root).map_err(|_| "内核不存在")?;
        if !meta.is_dir() || meta.file_type().is_symlink() {
            return Err("内核目录无效".into());
        }
        fs::remove_dir_all(root).map_err(|_| "无法删除内核".into())
    }
}

#[tauri::command]
pub async fn shardbrowser_kernel_status(
    service: State<'_, Arc<ShardKernelService>>,
) -> Result<ShardStatus, String> {
    let service = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || service.status())
        .await
        .map_err(|_| "内核任务中断".to_string())?
}

#[tauri::command]
pub async fn shardbrowser_kernel_check_latest(
    windows: State<'_, Arc<WindowService>>,
    service: State<'_, Arc<ShardKernelService>>,
) -> Result<ShardRelease, String> {
    let windows = Arc::clone(&windows);
    let service = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || {
        windows
            .require_laboratory_license()
            .map_err(|error| error.message)?;
        service.check_latest()
    })
    .await
    .map_err(|_| "内核版本检查中断".to_string())?
}

#[tauri::command]
pub async fn shardbrowser_kernel_download(
    windows: State<'_, Arc<WindowService>>,
    service: State<'_, Arc<ShardKernelService>>,
    priority: Option<String>,
) -> Result<(), String> {
    let windows = Arc::clone(&windows);
    let runner = Arc::clone(&windows.shard.kernels);
    let service = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || {
        windows
            .require_laboratory_license()
            .map_err(|error| error.message)?;
        service.request_download(priority.as_deref())
    })
    .await
    .map_err(|_| "内核任务中断".to_string())??;
    std::mem::drop(tauri::async_runtime::spawn_blocking(move || {
        runner.run_downloads()
    }));
    Ok(())
}

#[tauri::command]
pub async fn shardbrowser_kernel_ensure(
    windows: State<'_, Arc<WindowService>>,
    service: State<'_, Arc<ShardKernelService>>,
    version: Option<String>,
) -> Result<String, String> {
    let windows = Arc::clone(&windows);
    let service = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || {
        windows
            .require_laboratory_license()
            .map_err(|error| error.message)?;
        service.ensure_installed_foreground(version.as_deref())
    })
    .await
    .map_err(|_| "内核准备任务中断".to_string())?
}

#[tauri::command]
pub async fn shardbrowser_kernel_cancel(
    service: State<'_, Arc<ShardKernelService>>,
) -> Result<(), String> {
    service.cancel_download()
}

#[tauri::command]
pub async fn shardbrowser_kernel_repair(
    windows: State<'_, Arc<WindowService>>,
    service: State<'_, Arc<ShardKernelService>>,
    version: String,
) -> Result<(), String> {
    let windows = Arc::clone(&windows);
    let service = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || {
        windows
            .require_laboratory_license()
            .map_err(|error| error.message)?;
        service.sync_runtime_assets(&version)
    })
    .await
    .map_err(|_| "运行时资源检查中断".to_string())?
}

#[tauri::command]
pub async fn shardbrowser_fingerprint_status(
    service: State<'_, Arc<ShardKernelService>>,
) -> Result<ShardFingerprintStatus, String> {
    service.fingerprint_status()
}

#[tauri::command]
pub async fn shardbrowser_fingerprint_sync(
    windows: State<'_, Arc<WindowService>>,
    service: State<'_, Arc<ShardKernelService>>,
) -> Result<(), String> {
    let windows = Arc::clone(&windows);
    let runner = Arc::clone(&windows.shard.kernels);
    let service = Arc::clone(&service);
    let started = tauri::async_runtime::spawn_blocking(move || -> Result<bool, String> {
        windows
            .require_laboratory_license()
            .map_err(|error| error.message)?;
        service.begin_fingerprint_sync()
    })
    .await
    .map_err(|_| "指纹库同步检查中断".to_string())??;
    if !started {
        return Ok(());
    }
    std::mem::drop(tauri::async_runtime::spawn_blocking(move || {
        runner.sync_fingerprints()
    }));
    Ok(())
}

#[tauri::command]
pub async fn shardbrowser_kernel_delete(
    state: State<'_, Arc<WindowService>>,
    version: String,
) -> BrowserResult<()> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        state.remove_managed_kernel(
            BrowserProviderId::ShardBrowser,
            &version,
            crate::core::aliasmode_kernels::AliasEngine::Chromium,
        )
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "内核删除任务中断"))?
}

#[cfg(test)]
mod tests {
    use super::ShardKernelService;
    use std::sync::atomic::Ordering;

    #[test]
    fn versions_require_four_bounded_numeric_components() {
        assert!(ShardKernelService::valid_version("157.0.8103.39"));
        for version in [
            "",
            "157.0.8103",
            "157.0.8103.39.1",
            "../157.0.8103.39",
            "157.0.8103.4294967296",
        ] {
            assert!(!ShardKernelService::valid_version(version), "{version}");
        }
    }

    #[test]
    fn cancelling_an_active_download_marks_the_worker_to_stop() {
        let root = std::env::temp_dir().join(format!(
            "raccoon-shard-kernel-cancel-{}",
            uuid::Uuid::new_v4()
        ));
        let service = ShardKernelService::new(root, None);
        assert!(service.cancel_download().is_err());
        service.request_download(Some("background")).unwrap();
        service.cancel_download().unwrap();
        assert!(service.cancelled.load(Ordering::SeqCst));
        let state = service.download.lock().unwrap();
        assert_eq!(state.job.phase, "cancelling");
        assert!(state.job.active());
    }

    #[test]
    fn foreground_download_preempts_a_background_update() {
        let root = std::env::temp_dir().join(format!(
            "raccoon-shard-kernel-priority-{}",
            uuid::Uuid::new_v4()
        ));
        let service = ShardKernelService::new(root, None);
        service.request_download(Some("background")).unwrap();
        service.request_download(Some("foreground")).unwrap();
        let state = service.download.lock().unwrap();
        assert_eq!(state.job.phase, "cancelling");
        assert!(state.job.queued);
        assert_eq!(state.pending, Some(super::ShardPriority::Foreground));
        assert!(service.cancelled.load(Ordering::SeqCst));
    }
}
