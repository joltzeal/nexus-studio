use crate::core::browser::provider::{BrowserError, BrowserProviderId, BrowserResult};
use crate::core::network_proxy::NetworkProxyStore;
use crate::core::window_service::WindowService;
use crate::core::window_store::PreparedBinary;
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::cmp::Ordering as CmpOrdering;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
#[cfg(windows)]
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::State;

const RELEASES: &str =
    "https://api.github.com/repos/aliasmode/aliasmode-chromium/releases?per_page=30";
const RELEASE_TAG: &str =
    "https://api.github.com/repos/aliasmode/aliasmode-chromium/releases/tags/";
const FIREFOX_RELEASES: &str =
    "https://api.github.com/repos/aliasmode/aliasmode-firefox/releases?per_page=30";
const FIREFOX_RELEASE_TAG: &str =
    "https://api.github.com/repos/aliasmode/aliasmode-firefox/releases/tags/";
const MAX_ARCHIVE: u64 = 450 * 1024 * 1024;
const MAX_UNPACKED: u64 = 1600 * 1024 * 1024;
const MANIFEST: &str = "raccoon-kernel.json";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AliasEngine {
    Chromium,
    Firefox,
}

impl AliasEngine {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "chromium" => Ok(Self::Chromium),
            "firefox" => Ok(Self::Firefox),
            _ => Err("浏览器引擎类型无效".into()),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Chromium => "chromium",
            Self::Firefox => "firefox",
        }
    }

    fn repository(self) -> &'static str {
        match self {
            Self::Chromium => "aliasmode-chromium",
            Self::Firefox => "aliasmode-firefox",
        }
    }

    fn releases(self) -> &'static str {
        match self {
            Self::Chromium => RELEASES,
            Self::Firefox => FIREFOX_RELEASES,
        }
    }

    fn release_tag(self) -> &'static str {
        match self {
            Self::Chromium => RELEASE_TAG,
            Self::Firefox => FIREFOX_RELEASE_TAG,
        }
    }

    fn executable(self) -> &'static str {
        match self {
            Self::Chromium => EXECUTABLE,
            Self::Firefox => FIREFOX_EXECUTABLE,
        }
    }
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const PLATFORM: &str = "macos-arm64";
#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
const PLATFORM: &str = "macos-x64";
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
const PLATFORM: &str = "windows-x64";
#[cfg(not(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "macos", target_arch = "x86_64"),
    all(target_os = "windows", target_arch = "x86_64")
)))]
const PLATFORM: &str = "unsupported";

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const FIREFOX_PLATFORM: &str = "mac.arm64";
#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
const FIREFOX_PLATFORM: &str = "mac.x86_64";
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
const FIREFOX_PLATFORM: &str = "win.x86_64";
#[cfg(not(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "macos", target_arch = "x86_64"),
    all(target_os = "windows", target_arch = "x86_64")
)))]
const FIREFOX_PLATFORM: &str = "unsupported";

#[cfg(target_os = "windows")]
const EXECUTABLE: &str = "chrome.exe";
#[cfg(not(target_os = "windows"))]
const EXECUTABLE: &str = "Chromium.app/Contents/MacOS/Chromium";

#[cfg(target_os = "windows")]
const FIREFOX_EXECUTABLE: &str = "aliasmode.exe";
#[cfg(not(target_os = "windows"))]
const FIREFOX_EXECUTABLE: &str = "AliasMode.app/Contents/MacOS/aliasmode";

#[cfg(target_os = "windows")]
const FIREFOX_PROPERTIES_CANDIDATES: &[&str] = &["properties.json", "resources/properties.json"];
#[cfg(not(target_os = "windows"))]
const FIREFOX_PROPERTIES_CANDIDATES: &[&str] = &[
    "AliasMode.app/Contents/Resources/properties.json",
    "properties.json",
];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AliasKernel {
    pub version: String,
    pub binary_path: PathBuf,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VerifiedAliasKernel {
    pub version: String,
    pub binary_path: PathBuf,
    pub properties_path: Option<PathBuf>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AliasRelease {
    pub version: String,
    pub platform: String,
    pub checked_at: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AliasPriority {
    Background,
    Foreground,
}

impl AliasPriority {
    fn as_str(self) -> &'static str {
        match self {
            Self::Background => "background",
            Self::Foreground => "foreground",
        }
    }

    fn parse(raw: Option<&str>) -> Result<Self, String> {
        match raw.map(str::trim) {
            None | Some("") | Some("foreground") => Ok(Self::Foreground),
            Some("background") => Ok(Self::Background),
            Some(_) => Err("内核下载优先级无效".into()),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AliasDownload {
    pub phase: &'static str,
    pub label: Option<String>,
    pub received_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: Option<u8>,
    pub error: Option<String>,
    pub priority: Option<&'static str>,
    pub queued: bool,
}

impl AliasDownload {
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

    fn with_priority(phase: &'static str, priority: AliasPriority) -> Self {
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

impl Default for AliasDownload {
    fn default() -> Self {
        Self::phase("idle")
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AliasStatus {
    pub platform: &'static str,
    pub installed: Vec<AliasKernel>,
    pub downloading: bool,
    pub download: AliasDownload,
}

#[derive(Clone)]
struct DownloadState {
    job: AliasDownload,
    pending: Option<AliasPriority>,
    target_version: Option<String>,
}

#[derive(Clone)]
struct CachedDigest {
    len: u64,
    modified: Option<SystemTime>,
    sha256: String,
}

static DIGEST_CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedDigest>>> = OnceLock::new();

#[derive(Deserialize)]
struct ReleaseAsset {
    name: String,
    size: u64,
    browser_download_url: String,
    #[serde(default)]
    digest: Option<String>,
}

#[derive(Deserialize)]
struct GithubRelease {
    tag_name: String,
    draft: bool,
    assets: Vec<ReleaseAsset>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct KernelManifest {
    version: String,
    platform: String,
    #[serde(default)]
    engine: Option<String>,
    archive_sha256: String,
    executable_sha256: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    properties_rel_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    properties_sha256: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
enum PrereleasePart<'a> {
    Numeric(u32),
    Alpha(&'a str),
}

impl Ord for PrereleasePart<'_> {
    fn cmp(&self, other: &Self) -> CmpOrdering {
        match (self, other) {
            (Self::Numeric(a), Self::Numeric(b)) => a.cmp(b),
            (Self::Numeric(_), Self::Alpha(_)) => CmpOrdering::Less,
            (Self::Alpha(_), Self::Numeric(_)) => CmpOrdering::Greater,
            (Self::Alpha(a), Self::Alpha(b)) => a.cmp(b),
        }
    }
}

impl PartialOrd for PrereleasePart<'_> {
    fn partial_cmp(&self, other: &Self) -> Option<CmpOrdering> {
        Some(self.cmp(other))
    }
}

fn parse_chromium_version(version: &str) -> Option<([u32; 4], u32)> {
    if version.is_empty() || version.len() > 64 {
        return None;
    }
    let (core_raw, rev_raw) = version.split_once("-aliasmode.")?;
    if rev_raw.is_empty() || rev_raw.len() > 9 || !rev_raw.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let rev = rev_raw.parse::<u32>().ok()?;
    let parts: Vec<&str> = core_raw.split('.').collect();
    if parts.len() != 4 {
        return None;
    }
    let mut core = [0_u32; 4];
    for (idx, part) in parts.iter().enumerate() {
        if part.is_empty() || part.len() > 9 || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        core[idx] = part.parse::<u32>().ok()?;
    }
    if core[0] < 100 {
        return None;
    }
    Some((core, rev))
}

fn parse_firefox_version(
    version: &str,
) -> Option<([u32; 4], Option<Vec<PrereleasePart<'_>>>, u32)> {
    if version.is_empty() || version.len() > 80 {
        return None;
    }
    let body = version.strip_prefix("aliasmode-runtime-")?;
    let (core_and_pre, rev_raw) = body.rsplit_once("-r")?;
    if core_and_pre.is_empty()
        || core_and_pre.len() > 48
        || !core_and_pre
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-'))
        || rev_raw.is_empty()
        || rev_raw.len() > 9
        || !rev_raw.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    let rev = rev_raw.parse::<u32>().ok()?;
    let (core_raw, pre_raw) = match core_and_pre.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (core_and_pre, None),
    };
    let core_parts: Vec<&str> = core_raw.split('.').collect();
    if core_parts.len() < 2 || core_parts.len() > 4 {
        return None;
    }
    let mut core = [0_u32; 4];
    for (index, part) in core_parts.iter().enumerate() {
        if part.is_empty()
            || part.len() > 9
            || !part.bytes().all(|byte| byte.is_ascii_digit())
            || (part.len() > 1 && part.starts_with('0'))
        {
            return None;
        }
        core[index] = part.parse::<u32>().ok()?;
    }
    if core[0] < 100 {
        return None;
    }
    let prerelease = match pre_raw {
        None => None,
        Some(raw) => {
            if raw.is_empty() || raw.contains('-') {
                return None;
            }
            let parts: Vec<&str> = raw.split('.').collect();
            if parts.is_empty() || parts.len() > 4 {
                return None;
            }
            let mut parsed = Vec::with_capacity(parts.len());
            for part in parts {
                if part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
                    return None;
                }
                if part.bytes().all(|byte| byte.is_ascii_digit()) {
                    if part.len() > 1 && part.starts_with('0') {
                        return None;
                    }
                    parsed.push(PrereleasePart::Numeric(part.parse::<u32>().ok()?));
                } else {
                    parsed.push(PrereleasePart::Alpha(part));
                }
            }
            Some(parsed)
        }
    };
    Some((core, prerelease, rev))
}

fn valid_hash(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub struct AliasModeKernelService {
    root: PathBuf,
    engine: AliasEngine,
    network: Option<NetworkProxyStore>,
    download: Arc<Mutex<DownloadState>>,
    cancelled: Arc<AtomicBool>,
    worker: Arc<AtomicBool>,
}

impl AliasModeKernelService {
    pub fn new(root: PathBuf, network: Option<NetworkProxyStore>) -> Self {
        Self::for_engine(root, network, AliasEngine::Chromium)
    }

    pub fn for_engine(
        root: PathBuf,
        network: Option<NetworkProxyStore>,
        engine: AliasEngine,
    ) -> Self {
        Self {
            root,
            engine,
            network,
            download: Arc::new(Mutex::new(DownloadState {
                job: AliasDownload::phase("idle"),
                pending: None,
                target_version: None,
            })),
            cancelled: Arc::new(AtomicBool::new(false)),
            worker: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn engine(&self) -> AliasEngine {
        self.engine
    }

    pub fn platform(&self) -> &'static str {
        if self.engine == AliasEngine::Firefox {
            FIREFOX_PLATFORM
        } else {
            PLATFORM
        }
    }

    pub fn is_supported(&self) -> bool {
        self.platform() != "unsupported"
    }

    pub fn valid_version(version: &str) -> bool {
        parse_chromium_version(version).is_some()
    }

    pub fn valid_firefox_version(version: &str) -> bool {
        parse_firefox_version(version).is_some()
    }

    pub fn valid_version_for(engine: AliasEngine, version: &str) -> bool {
        match engine {
            AliasEngine::Chromium => Self::valid_version(version),
            AliasEngine::Firefox => Self::valid_firefox_version(version),
        }
    }

    pub fn compare_chromium_versions(left: &str, right: &str) -> Option<CmpOrdering> {
        let a = parse_chromium_version(left)?;
        let b = parse_chromium_version(right)?;
        Some(a.cmp(&b))
    }

    pub fn compare_firefox_versions(left: &str, right: &str) -> Option<CmpOrdering> {
        let (lc, lp, lr) = parse_firefox_version(left)?;
        let (rc, rp, rr) = parse_firefox_version(right)?;
        match lc.cmp(&rc) {
            CmpOrdering::Equal => match (lp, rp) {
                (None, None) => Some(lr.cmp(&rr)),
                (None, Some(_)) => Some(CmpOrdering::Greater),
                (Some(_), None) => Some(CmpOrdering::Less),
                (Some(a), Some(b)) => match a.cmp(&b) {
                    CmpOrdering::Equal => Some(lr.cmp(&rr)),
                    ord => Some(ord),
                },
            },
            ord => Some(ord),
        }
    }

    pub fn compare_versions(&self, left: &str, right: &str) -> Option<CmpOrdering> {
        match self.engine {
            AliasEngine::Chromium => Self::compare_chromium_versions(left, right),
            AliasEngine::Firefox => Self::compare_firefox_versions(left, right),
        }
    }

    pub fn firefox_major(version: &str) -> Option<u32> {
        parse_firefox_version(version).map(|(core, _, _)| core[0])
    }

    pub fn binding_path(&self, version: &str) -> Result<PathBuf, String> {
        if !Self::valid_version_for(self.engine, version) {
            return Err("无效的内核版本".into());
        }
        Ok(self.root.join(version).join(self.engine.executable()))
    }

    fn asset_for_version(&self, version: &str) -> Option<String> {
        match self.engine {
            AliasEngine::Chromium => {
                parse_chromium_version(version)?;
                let core = version.split("-aliasmode.").next()?;
                Some(format!("aliasmode-chromium-{core}-{}.zip", self.platform()))
            }
            AliasEngine::Firefox => {
                parse_firefox_version(version)?;
                let body = version.strip_prefix("aliasmode-runtime-")?;
                let (core, _) = body.rsplit_once("-r")?;
                Some(format!("aliasmode-{core}-{}.zip", self.platform()))
            }
        }
    }

    fn digest(path: &Path) -> Result<String, String> {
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
        let mut file = File::open(path).map_err(|_| "无法读取内核文件")?;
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

    fn client(&self) -> Result<Client, String> {
        let mut builder = Client::builder()
            .user_agent("Raccoon/0.2")
            .timeout(Duration::from_secs(15 * 60));
        if let Some(network) = &self.network {
            // An unavailable selected proxy must not silently become a direct download.
            let setting = network.get()?;
            builder = builder.no_proxy();
            if let Some(proxy) = setting.resolve()? {
                builder = builder.proxy(reqwest::Proxy::all(proxy).map_err(|_| "应用代理无效")?);
            }
        }
        builder.build().map_err(|_| "无法初始化内核下载连接".into())
    }

    fn release_response<T: for<'de> Deserialize<'de>>(&self, url: &str) -> Result<T, String> {
        if !self.is_supported() {
            return Err("AliasMode 暂不支持当前系统架构".into());
        }
        let response = self
            .client()?
            .get(url)
            .header("Accept", "application/vnd.github+json")
            .timeout(Duration::from_secs(20))
            .send()
            .map_err(|_| "无法连接 AliasMode 官方发行服务，请检查应用代理或网络")?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Err("官方没有发布该内核版本".into());
        }
        if !response.status().is_success() {
            return Err("AliasMode 官方发行服务暂不可用，请稍后重试".into());
        }
        let mut body = Vec::new();
        response
            .take(1024 * 1024 + 1)
            .read_to_end(&mut body)
            .map_err(|_| "无法读取发行信息")?;
        if body.len() > 1024 * 1024 {
            return Err("发行信息超出大小限制".into());
        }
        serde_json::from_slice(&body).map_err(|_| "无法识别发行信息".into())
    }

    fn releases(&self) -> Result<Vec<GithubRelease>, String> {
        self.release_response(self.engine.releases())
    }

    fn asset<'a>(
        &self,
        release: &'a GithubRelease,
    ) -> Option<(&'a ReleaseAsset, &'a ReleaseAsset)> {
        if release.draft || !self.is_supported() {
            return None;
        }
        let version = self.version_from_tag(&release.tag_name);
        let name = self.asset_for_version(&version)?;
        let prefix = format!(
            "https://github.com/aliasmode/{}/releases/download/{}/",
            self.engine.repository(),
            release.tag_name
        );
        let archive = release.assets.iter().find(|asset| {
            asset.name == name
                && asset.size > 0
                && asset.size <= MAX_ARCHIVE
                && asset.browser_download_url == format!("{prefix}{name}")
        })?;
        let sums_name = if self.engine == AliasEngine::Firefox {
            "SHA256SUMS"
        } else {
            "SHA256SUMS.txt"
        };
        let checksums = release.assets.iter().find(|asset| {
            asset.name == sums_name
                && asset.size <= 32 * 1024
                && asset.browser_download_url == format!("{prefix}{}", asset.name)
        })?;
        Some((archive, checksums))
    }

    pub fn exact_kernel(&self, version: &str) -> Result<VerifiedAliasKernel, String> {
        if !Self::valid_version_for(self.engine, version) {
            return Err("无效的内核版本".into());
        }
        let directory = self.root.join(version);
        let meta = fs::symlink_metadata(&directory).map_err(|_| "该内核未安装或安装不完整")?;
        if !meta.is_dir() || meta.file_type().is_symlink() {
            return Err("该内核未安装或安装不完整".into());
        }
        let canonical_dir = directory.canonicalize().map_err(|_| "内核目录不可用")?;
        let manifest: KernelManifest = serde_json::from_slice(
            &fs::read(directory.join(MANIFEST)).map_err(|_| "该内核未安装或安装不完整")?,
        )
        .map_err(|_| "内核安装清单损坏")?;
        let engine_ok = match self.engine {
            AliasEngine::Chromium => matches!(manifest.engine.as_deref(), None | Some("chromium")),
            AliasEngine::Firefox => manifest.engine.as_deref() == Some("firefox"),
        };
        if manifest.version != version
            || manifest.platform != self.platform()
            || !engine_ok
            || !valid_hash(&manifest.archive_sha256)
            || !valid_hash(&manifest.executable_sha256)
        {
            return Err("内核安装清单与当前版本或平台不一致".into());
        }
        let binary = directory.join(self.engine.executable());
        let canonical_binary = binary.canonicalize().map_err(|_| "内核可执行文件不存在")?;
        if !canonical_binary.starts_with(&canonical_dir) {
            return Err("内核路径不属于受管目录".into());
        }
        if Self::digest(&binary)? != manifest.executable_sha256 {
            return Err("本机内核文件校验失败，请重新下载".into());
        }

        let properties_path = if self.engine == AliasEngine::Firefox {
            if let (Some(rel), Some(expected_sha)) = (
                manifest.properties_rel_path.as_deref(),
                manifest.properties_sha256.as_deref(),
            ) {
                if !valid_hash(expected_sha) || rel.is_empty() {
                    return Err("内核 properties.json 清单字段损坏".into());
                }
                let path = directory.join(rel);
                let canon = path
                    .canonicalize()
                    .map_err(|_| "Firefox 内核 properties.json 缺失")?;
                if !canon.starts_with(&canonical_dir) {
                    return Err("Firefox properties.json 路径越界".into());
                }
                if Self::digest(&path)? != expected_sha {
                    return Err("Firefox properties.json 校验失败，请重新下载内核".into());
                }
                Some(path)
            } else {
                FIREFOX_PROPERTIES_CANDIDATES
                    .iter()
                    .map(|rel| directory.join(rel))
                    .find(|candidate| {
                        candidate.canonicalize().is_ok_and(|canon| {
                            canon.starts_with(&canonical_dir) && candidate.is_file()
                        })
                    })
            }
        } else {
            None
        };

        Ok(VerifiedAliasKernel {
            version: version.into(),
            binary_path: binary,
            properties_path,
        })
    }

    pub fn exact_binary(&self, version: &str) -> Result<PreparedBinary, String> {
        let verified = self.exact_kernel(version)?;
        Ok(PreparedBinary {
            version: verified.version,
            binary_path: verified.binary_path,
        })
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

    pub fn installed(&self) -> Result<Vec<AliasKernel>, String> {
        let mut installed = Vec::new();
        if !self.root.exists() {
            return Ok(installed);
        }
        self.cleanup_staging();
        for entry in fs::read_dir(&self.root).map_err(|_| "无法读取本机 AliasMode 内核")? {
            let entry = entry.map_err(|_| "无法读取本机 AliasMode 内核")?;
            let version = entry.file_name().to_string_lossy().into_owned();
            if !Self::valid_version_for(self.engine, &version)
                || !entry
                    .file_type()
                    .map_err(|_| "无法读取本机 AliasMode 内核")?
                    .is_dir()
            {
                continue;
            }
            if let Ok(verified) = self.exact_kernel(&version) {
                installed.push(AliasKernel {
                    version,
                    binary_path: verified.binary_path,
                });
            }
        }
        installed.sort_by(|left, right| {
            self.compare_versions(&right.version, &left.version)
                .unwrap_or(CmpOrdering::Equal)
        });
        Ok(installed)
    }

    pub fn status(&self) -> Result<AliasStatus, String> {
        let installed = self.installed()?;
        let download = self
            .download
            .lock()
            .map_err(|_| "内核状态不可用")?
            .job
            .clone();
        Ok(AliasStatus {
            platform: if self.is_supported() {
                "supported"
            } else {
                "unsupported"
            },
            installed,
            downloading: download.active(),
            download,
        })
    }

    pub fn job(&self) -> Result<AliasDownload, String> {
        self.download
            .lock()
            .map(|state| state.job.clone())
            .map_err(|_| "内核状态不可用".into())
    }

    pub fn check_latest(&self) -> Result<AliasRelease, String> {
        let releases = self.releases()?;
        let mut best: Option<String> = None;
        for release in &releases {
            if self.asset(release).is_some() {
                let candidate = self.version_from_tag(&release.tag_name);
                if best.as_deref().is_none_or(|current| {
                    self.compare_versions(&candidate, current) == Some(CmpOrdering::Greater)
                }) {
                    best = Some(candidate);
                }
            }
        }
        let version = best.ok_or("当前平台没有可下载的 AliasMode 官方内核")?;
        let checked_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or(1)
            .max(1);
        Ok(AliasRelease {
            version,
            platform: self.platform().into(),
            checked_at,
        })
    }

    pub fn request_download(
        &self,
        priority: Option<&str>,
        version: Option<&str>,
    ) -> Result<(), String> {
        if !self.is_supported() {
            return Err("AliasMode 暂不支持当前系统架构".into());
        }
        let priority = AliasPriority::parse(priority)?;
        let requested_version = version
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| {
                if Self::valid_version_for(self.engine, value) {
                    Ok(value.to_string())
                } else {
                    Err("内核版本无效".to_string())
                }
            })
            .transpose()?;
        let mut state = self.download.lock().map_err(|_| "下载状态不可用")?;
        if state.job.active() {
            let current = if state.job.priority == Some("foreground") {
                AliasPriority::Foreground
            } else {
                AliasPriority::Background
            };
            if priority == AliasPriority::Foreground && current == AliasPriority::Background {
                state.pending = Some(AliasPriority::Foreground);
                state.target_version = requested_version;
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
        state.target_version = requested_version;
        state.job = AliasDownload::with_priority("preparing", priority);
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

    pub fn ensure_installed_foreground(&self, requested: Option<&str>) -> Result<String, String> {
        let requested = requested.map(str::trim).filter(|value| !value.is_empty());
        if let Some(version) = requested {
            if !Self::valid_version_for(self.engine, version) {
                return Err("内核版本无效".into());
            }
            if self.installed()?.iter().any(|item| item.version == version) {
                return Ok(version.to_string());
            }
            return Err("所选 AliasMode 浏览器内核未安装，请重新选择或下载".into());
        }
        if let Some(installed) = self.installed()?.into_iter().next() {
            return Ok(installed.version);
        }

        self.request_download(Some("foreground"), None)?;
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
            let (active, target_version) = self
                .download
                .lock()
                .map(|state| (state.job.active(), state.target_version.clone()))
                .unwrap_or((false, None));
            if !active {
                break;
            }
            let result = self.download_inner(target_version.as_deref());
            let mut state = match self.download.lock() {
                Ok(state) => state,
                Err(_) => break,
            };
            if let Some(next) = state.pending.take() {
                self.cancelled.store(false, Ordering::SeqCst);
                state.job = AliasDownload::with_priority("preparing", next);
                drop(state);
                continue;
            }
            state.target_version = None;
            let cancelled = self.cancelled.load(Ordering::SeqCst);
            let phase = match (&result, cancelled) {
                (Err(_), true) => "cancelled",
                (Ok(_), _) => "ready",
                _ => "failed",
            };
            let priority = state.job.priority;
            state.job = AliasDownload {
                priority,
                ..AliasDownload::phase(phase)
            };
            if phase == "failed" {
                state.job.error = result.err();
            }
            break;
        }
        self.worker.store(false, Ordering::SeqCst);
        if self
            .download
            .lock()
            .map(|state| state.job.active())
            .unwrap_or(false)
        {
            self.run_downloads();
        }
    }

    fn check_cancelled(&self) -> Result<(), String> {
        if self.cancelled.load(Ordering::Relaxed) {
            Err("内核下载已取消".into())
        } else {
            Ok(())
        }
    }

    fn update_progress(
        &self,
        phase: &'static str,
        label: Option<String>,
        received_bytes: u64,
        total_bytes: Option<u64>,
    ) {
        if let Ok(mut state) = self.download.lock() {
            if state.job.phase == "cancelling" {
                return;
            }
            state.job.phase = phase;
            state.job.label = label;
            state.job.received_bytes = received_bytes;
            state.job.total_bytes = total_bytes;
            state.job.percent = if phase == "downloading" {
                total_bytes
                    .filter(|total| *total > 0)
                    .map(|total| ((received_bytes.saturating_mul(100)) / total).min(100) as u8)
            } else {
                None
            };
            state.job.error = None;
        }
    }

    fn download_inner(&self, selected: Option<&str>) -> Result<String, String> {
        self.check_cancelled()?;
        let releases = if let Some(version) = selected {
            if !Self::valid_version_for(self.engine, version) {
                return Err("发行版本无效".into());
            }
            let tag = self.tag_from_version(version);
            vec![self.release_response::<GithubRelease>(&format!(
                "{}{tag}",
                self.engine.release_tag()
            ))?]
        } else {
            self.releases()?
        };
        let wanted = selected.map(|s| self.tag_from_version(s));
        let mut chosen: Option<(&GithubRelease, String)> = None;
        for release in &releases {
            if wanted.as_ref().is_some_and(|tag| &release.tag_name != tag) {
                continue;
            }
            if self.asset(release).is_some() {
                let candidate = self.version_from_tag(&release.tag_name);
                if chosen.as_ref().is_none_or(|(_, current)| {
                    self.compare_versions(&candidate, current) == Some(CmpOrdering::Greater)
                }) {
                    chosen = Some((release, candidate));
                }
            }
        }
        let (release, version) = chosen.ok_or("找不到当前平台对应的官方发行包")?;
        if self.exact_kernel(&version).is_ok() {
            return Ok(version);
        }
        let (archive_asset, sums_asset) = self.asset(release).ok_or("发行包清单无效")?;
        let client = self.client()?;
        self.check_cancelled()?;
        let response = client
            .get(&sums_asset.browser_download_url)
            .timeout(Duration::from_secs(20))
            .send()
            .map_err(|_| "无法下载校验清单")?;
        if !response.status().is_success() {
            return Err("无法下载校验清单".into());
        }
        let mut sums = String::new();
        response
            .take(32 * 1024 + 1)
            .read_to_string(&mut sums)
            .map_err(|_| "校验清单读取失败")?;
        if sums.len() > 32 * 1024 {
            return Err("校验清单过大".into());
        }
        let hash = sums
            .lines()
            .find_map(|line| {
                let (digest, name) = line.split_once("  ")?;
                (name.trim() == archive_asset.name && valid_hash(digest))
                    .then(|| digest.to_ascii_lowercase())
            })
            .ok_or("官方校验清单缺少该平台的校验值")?;
        if let Some(asset_digest) = archive_asset
            .digest
            .as_deref()
            .and_then(|raw| raw.strip_prefix("sha256:"))
            && (!valid_hash(asset_digest) || asset_digest.to_ascii_lowercase() != hash)
        {
            return Err("发行包官方摘要与校验清单不一致".into());
        }

        fs::create_dir_all(&self.root).map_err(|_| "无法创建内核目录")?;
        let staging = self.root.join(format!(
            ".install-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(&staging).map_err(|_| "无法准备内核临时目录")?;

        let result = (|| -> Result<String, String> {
            let archive_path = staging.join("download.zip");
            let mut output = File::create(&archive_path).map_err(|_| "无法保存内核下载文件")?;
            let total = (archive_asset.size > 0).then_some(archive_asset.size);
            self.update_progress("downloading", Some(version.clone()), 0, total);

            let mut response = client
                .get(&archive_asset.browser_download_url)
                .send()
                .map_err(|_| "无法下载内核文件")?;
            if !response.status().is_success() {
                return Err("内核下载服务暂不可用".into());
            }
            let mut digest = Sha256::new();
            let mut downloaded = 0_u64;
            let mut chunk = [0_u8; 128 * 1024];
            let mut last_tick = Instant::now();
            loop {
                self.check_cancelled()?;
                let count = response.read(&mut chunk).map_err(|_| "内核下载中断")?;
                if count == 0 {
                    break;
                }
                downloaded += count as u64;
                if downloaded > MAX_ARCHIVE {
                    return Err("发行文件超出大小限制".into());
                }
                digest.update(&chunk[..count]);
                output
                    .write_all(&chunk[..count])
                    .map_err(|_| "内核文件写入失败")?;
                if last_tick.elapsed() >= Duration::from_millis(120)
                    || downloaded == archive_asset.size
                {
                    self.update_progress("downloading", Some(version.clone()), downloaded, total);
                    last_tick = Instant::now();
                }
            }
            output.flush().map_err(|_| "内核文件写入失败")?;
            let actual_hash = format!("{:x}", digest.finalize());
            if downloaded != archive_asset.size || actual_hash != hash {
                return Err("发行文件大小或 SHA256 校验失败".into());
            }

            self.check_cancelled()?;
            self.update_progress("extracting", Some(version.clone()), downloaded, None);
            let destination = staging.join("unpacked");
            fs::create_dir(&destination).map_err(|_| "无法准备解压目录")?;
            let mut zip =
                zip::ZipArchive::new(File::open(&archive_path).map_err(|_| "无法读取内核文件")?)
                    .map_err(|_| "内核压缩包无效")?;
            let prefix = archive_asset.name.trim_end_matches(".zip");
            let strip_wrapper = self.engine == AliasEngine::Chromium
                && (0..zip.len())
                    .filter_map(|i| zip.by_index(i).ok().map(|e| e.name().to_string()))
                    .all(|n| Path::new(&n).starts_with(prefix));

            let mut unpacked = 0_u64;
            let mut names = HashSet::new();
            #[cfg(unix)]
            let mut links = Vec::<(PathBuf, PathBuf)>::new();
            for index in 0..zip.len() {
                self.check_cancelled()?;
                let entry = zip.by_index(index).map_err(|_| "压缩包条目损坏")?;
                let mode = entry.unix_mode();
                let name = Path::new(entry.name());
                let relative = if strip_wrapper {
                    name.strip_prefix(prefix)
                        .map_err(|_| "压缩包目录结构无效")?
                        .to_path_buf()
                } else {
                    name.to_path_buf()
                };
                if relative.as_os_str().is_empty() {
                    if entry.is_dir() {
                        continue;
                    }
                    return Err("压缩包目录结构无效".into());
                }
                if relative
                    .components()
                    .any(|part| !matches!(part, Component::Normal(_)))
                {
                    return Err("压缩包包含不安全路径".into());
                }
                if !names.insert(relative.clone()) {
                    return Err("压缩包包含重复路径".into());
                }
                let target = destination.join(&relative);
                #[cfg(unix)]
                if mode.is_some_and(|mode| mode & 0o170000 == 0o120000) {
                    let mut bytes = Vec::new();
                    let size = entry.size();
                    unpacked = unpacked
                        .checked_add(size)
                        .filter(|n| *n <= MAX_UNPACKED)
                        .ok_or("解压内容超出大小限制")?;
                    let copied = entry
                        .take(4097)
                        .read_to_end(&mut bytes)
                        .map_err(|_| "链接目标读取失败")?;
                    if copied as u64 != size || bytes.len() > 4096 {
                        return Err("链接目标过长".into());
                    }
                    let link = std::str::from_utf8(&bytes).map_err(|_| "链接目标无效")?;
                    let parent = relative.parent().ok_or("链接路径无效")?;
                    let mut parts: Vec<_> = parent.components().collect();
                    for component in Path::new(link).components() {
                        match component {
                            Component::CurDir => {}
                            Component::Normal(_) => parts.push(component),
                            Component::ParentDir if !parts.is_empty() => {
                                parts.pop();
                            }
                            _ => return Err("链接指向内核目录之外".into()),
                        }
                    }
                    links.push((target, PathBuf::from(link)));
                    continue;
                }
                #[cfg(windows)]
                if mode.is_some_and(|mode| mode & 0o170000 == 0o120000) {
                    return Err("压缩包包含不支持的链接".into());
                }
                if entry.is_dir() {
                    fs::create_dir_all(&target).map_err(|_| "无法创建内核目录")?;
                    continue;
                }
                if mode.is_some_and(|mode| {
                    let kind = mode & 0o170000;
                    kind != 0 && kind != 0o100000
                }) {
                    return Err("压缩包包含不支持的文件类型".into());
                }
                let size = entry.size();
                unpacked = unpacked
                    .checked_add(size)
                    .filter(|n| *n <= MAX_UNPACKED)
                    .ok_or("解压内容超出大小限制")?;
                fs::create_dir_all(target.parent().ok_or("压缩包路径无效")?)
                    .map_err(|_| "无法创建内核目录")?;
                let mut file = File::create(&target).map_err(|_| "无法写入内核文件")?;
                let copied = std::io::copy(&mut entry.take(size + 1), &mut file)
                    .map_err(|_| "内核解压失败")?;
                if copied != size {
                    return Err("解压内容大小不一致".into());
                }
                #[cfg(unix)]
                if mode.is_some_and(|mode| mode & 0o111 != 0) {
                    use std::os::unix::fs::PermissionsExt;
                    fs::set_permissions(&target, fs::Permissions::from_mode(0o755))
                        .map_err(|_| "无法设置内核执行权限")?;
                }
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::symlink;
                let canonical_dest = destination
                    .canonicalize()
                    .map_err(|_| "无法确认内核解压目录")?;
                for (path, link) in &links {
                    let parent = path.parent().ok_or("链接路径无效")?;
                    fs::create_dir_all(parent).map_err(|_| "无法创建链接目录")?;
                    if !parent
                        .canonicalize()
                        .map_err(|_| "链接父目录不存在")?
                        .starts_with(&canonical_dest)
                    {
                        return Err("链接父目录不属于内核".into());
                    }
                    symlink(link, path).map_err(|_| "无法恢复浏览器内部链接")?;
                }
                for (path, _) in links {
                    if !path
                        .canonicalize()
                        .map_err(|_| "浏览器内部链接无效")?
                        .starts_with(&canonical_dest)
                    {
                        return Err("浏览器内部链接越界".into());
                    }
                }
            }

            self.check_cancelled()?;
            self.update_progress("verifying", Some(version.clone()), downloaded, None);

            let executable = destination.join(self.engine.executable());
            if !executable.is_file() {
                return Err("发行包缺少浏览器可执行文件".into());
            }
            let executable_sha256 = Self::digest(&executable)?;

            let (properties_rel_path, properties_sha256) = if self.engine == AliasEngine::Firefox {
                if let Some(rel) = FIREFOX_PROPERTIES_CANDIDATES
                    .iter()
                    .copied()
                    .find(|candidate| destination.join(candidate).is_file())
                {
                    let prop_file = destination.join(rel);
                    crate::core::browser::providers::aliasmode_identity::validate_properties_file(
                        &prop_file,
                    )?;
                    (Some(rel.to_string()), Some(Self::digest(&prop_file)?))
                } else {
                    (None, None)
                }
            } else {
                (None, None)
            };

            let manifest = KernelManifest {
                version: version.clone(),
                platform: self.platform().into(),
                engine: (self.engine == AliasEngine::Firefox).then(|| "firefox".into()),
                archive_sha256: actual_hash,
                executable_sha256,
                properties_rel_path,
                properties_sha256,
            };
            let mut manifest_out = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(destination.join(MANIFEST))
                .map_err(|_| "无法保存内核清单")?;
            manifest_out
                .write_all(&serde_json::to_vec(&manifest).map_err(|_| "无法编码内核清单")?)
                .map_err(|_| "无法保存内核清单")?;
            manifest_out.sync_all().map_err(|_| "无法同步内核清单")?;

            let installed = self.root.join(&version);
            if fs::symlink_metadata(&installed).is_ok() {
                if self.exact_kernel(&version).is_ok() {
                    return Ok(version);
                }
                return Err("本机同版本内核已存在但校验失败，请检查安装目录".into());
            }
            fs::rename(&destination, &installed).map_err(|_| "无法提交内核安装")?;
            #[cfg(unix)]
            let _ = fs::File::open(&self.root).and_then(|dir| dir.sync_all());
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                // Chromium AppContainer helpers need read/execute on the verified runtime.
                let _ = Command::new("icacls.exe")
                    .creation_flags(0x0800_0000)
                    .arg(&installed)
                    .args([
                        "/grant",
                        "*S-1-15-2-1:(OI)(CI)(RX)",
                        "*S-1-15-2-2:(OI)(CI)(RX)",
                        "/T",
                        "/Q",
                    ])
                    .status();
            }
            Ok(version)
        })();

        if staging.exists() {
            let _ = fs::remove_dir_all(&staging);
        }
        result
    }

    pub fn remove(&self, version: &str) -> Result<(), String> {
        if !Self::valid_version_for(self.engine, version) {
            return Err("无效的内核版本".into());
        }
        let download = self.download.lock().map_err(|_| "内核状态不可用")?;
        if download.job.active() {
            return Err("内核正在下载，请稍后重试".into());
        }
        drop(download);
        let root = self.root.canonicalize().map_err(|_| "内核目录不可用")?;
        let directory = self.root.join(version);
        let meta = fs::symlink_metadata(&directory).map_err(|_| "内核不存在")?;
        if !meta.is_dir() || meta.file_type().is_symlink() {
            return Err("内核目录无效".into());
        }
        if directory
            .canonicalize()
            .ok()
            .and_then(|path| path.parent().map(Path::to_path_buf))
            != Some(root)
        {
            return Err("内核目录路径异常，已阻止删除".into());
        }
        fs::remove_dir_all(directory).map_err(|_| "无法删除内核文件，请确认浏览器已关闭".into())
    }

    fn version_from_tag(&self, tag: &str) -> String {
        if self.engine == AliasEngine::Firefox {
            tag.into()
        } else {
            tag.trim_start_matches('v').into()
        }
    }

    fn tag_from_version(&self, version: &str) -> String {
        if self.engine == AliasEngine::Firefox {
            version.into()
        } else {
            format!("v{version}")
        }
    }
}

pub struct FirefoxKernelService(pub Arc<AliasModeKernelService>);

fn select_kernel(
    chromium: &State<'_, Arc<AliasModeKernelService>>,
    firefox: &State<'_, FirefoxKernelService>,
    engine: &str,
) -> Result<Arc<AliasModeKernelService>, String> {
    match AliasEngine::parse(engine)? {
        AliasEngine::Chromium => Ok(Arc::clone(chromium.inner())),
        AliasEngine::Firefox => Ok(Arc::clone(&firefox.inner().0)),
    }
}

#[tauri::command]
pub async fn aliasmode_kernel_status(
    state: State<'_, Arc<AliasModeKernelService>>,
    firefox: State<'_, FirefoxKernelService>,
    engine: String,
) -> Result<AliasStatus, String> {
    let service = select_kernel(&state, &firefox, &engine)?;
    tauri::async_runtime::spawn_blocking(move || service.status())
        .await
        .map_err(|_| "内核状态读取中断".to_string())?
}

#[tauri::command]
pub fn aliasmode_kernel_job(
    state: State<'_, Arc<AliasModeKernelService>>,
    firefox: State<'_, FirefoxKernelService>,
    engine: String,
) -> Result<AliasDownload, String> {
    select_kernel(&state, &firefox, &engine)?.job()
}

#[tauri::command]
pub async fn aliasmode_kernel_check_latest(
    windows: State<'_, Arc<WindowService>>,
    state: State<'_, Arc<AliasModeKernelService>>,
    firefox: State<'_, FirefoxKernelService>,
    engine: String,
) -> Result<AliasRelease, String> {
    let windows = Arc::clone(&windows);
    let service = select_kernel(&state, &firefox, &engine)?;
    tauri::async_runtime::spawn_blocking(move || {
        windows
            .require_laboratory_license()
            .map_err(|error| error.message)?;
        service.check_latest()
    })
    .await
    .map_err(|_| "版本查询中断".to_string())?
}

#[tauri::command]
pub async fn aliasmode_kernel_download(
    windows: State<'_, Arc<WindowService>>,
    state: State<'_, Arc<AliasModeKernelService>>,
    firefox: State<'_, FirefoxKernelService>,
    engine: String,
    priority: Option<String>,
    version: Option<String>,
) -> Result<(), String> {
    let windows = Arc::clone(&windows);
    let service = select_kernel(&state, &firefox, &engine)?;
    let runner = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || {
        windows
            .require_laboratory_license()
            .map_err(|error| error.message)?;
        service.request_download(priority.as_deref(), version.as_deref())
    })
    .await
    .map_err(|_| "内核下载任务中断".to_string())??;
    std::mem::drop(tauri::async_runtime::spawn_blocking(move || {
        runner.run_downloads()
    }));
    Ok(())
}

#[tauri::command]
pub async fn aliasmode_kernel_ensure(
    windows: State<'_, Arc<WindowService>>,
    state: State<'_, Arc<AliasModeKernelService>>,
    firefox: State<'_, FirefoxKernelService>,
    engine: String,
    version: Option<String>,
) -> Result<String, String> {
    let windows = Arc::clone(&windows);
    let service = select_kernel(&state, &firefox, &engine)?;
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
pub async fn aliasmode_kernel_cancel(
    state: State<'_, Arc<AliasModeKernelService>>,
    firefox: State<'_, FirefoxKernelService>,
    engine: String,
) -> Result<(), String> {
    select_kernel(&state, &firefox, &engine)?.cancel_download()
}

#[tauri::command]
pub async fn aliasmode_kernel_delete(
    state: State<'_, Arc<WindowService>>,
    version: String,
    engine: String,
) -> BrowserResult<()> {
    let engine = AliasEngine::parse(&engine).map_err(|e| BrowserError::new("invalid_config", e))?;
    let service = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        service.remove_managed_kernel(BrowserProviderId::AliasMode, &version, engine)
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "内核删除中断"))?
}

#[cfg(test)]
mod tests {
    use super::{AliasEngine, AliasModeKernelService};
    use std::cmp::Ordering as CmpOrdering;

    #[test]
    fn validates_and_compares_chromium_versions() {
        assert!(AliasModeKernelService::valid_version(
            "159.0.8154.34-aliasmode.1"
        ));
        assert!(AliasModeKernelService::valid_version(
            "159.0.8154.34-aliasmode.12"
        ));
        assert!(!AliasModeKernelService::valid_version(
            "159.0.8154-aliasmode.1"
        ));
        assert!(!AliasModeKernelService::valid_version(
            "v159.0.8154.34-aliasmode.1"
        ));
        assert!(!AliasModeKernelService::valid_version(
            "99.0.1.2-aliasmode.1"
        ));

        assert_eq!(
            AliasModeKernelService::compare_chromium_versions(
                "159.0.8154.34-aliasmode.10",
                "159.0.8154.34-aliasmode.2"
            ),
            Some(CmpOrdering::Greater)
        );
        assert_eq!(
            AliasModeKernelService::compare_chromium_versions(
                "160.0.0.1-aliasmode.1",
                "159.0.8154.34-aliasmode.99"
            ),
            Some(CmpOrdering::Greater)
        );
    }

    #[test]
    fn validates_and_compares_firefox_versions() {
        assert!(AliasModeKernelService::valid_firefox_version(
            "aliasmode-runtime-159.0-beta.43-r1"
        ));
        assert!(AliasModeKernelService::valid_firefox_version(
            "aliasmode-runtime-156.0.1-beta.36-r14"
        ));
        assert!(AliasModeKernelService::valid_firefox_version(
            "aliasmode-runtime-159.0.1-r1"
        ));
        assert!(!AliasModeKernelService::valid_firefox_version(
            "159.0-beta.43"
        ));
        assert!(!AliasModeKernelService::valid_firefox_version(
            "aliasmode-runtime-159.0-beta.43"
        ));

        assert_eq!(
            AliasModeKernelService::compare_firefox_versions(
                "aliasmode-runtime-159.0-beta.43-r2",
                "aliasmode-runtime-159.0-beta.43-r1"
            ),
            Some(CmpOrdering::Greater)
        );
        assert_eq!(
            AliasModeKernelService::compare_firefox_versions(
                "aliasmode-runtime-159.0-beta.10-r1",
                "aliasmode-runtime-159.0-beta.2-r9"
            ),
            Some(CmpOrdering::Greater)
        );
        assert_eq!(
            AliasModeKernelService::compare_firefox_versions(
                "aliasmode-runtime-159.0-r1",
                "aliasmode-runtime-159.0-beta.43-r1"
            ),
            Some(CmpOrdering::Greater)
        );
        assert_eq!(
            AliasModeKernelService::firefox_major("aliasmode-runtime-159.0-beta.43-r1"),
            Some(159)
        );
        assert_eq!(
            AliasEngine::parse("chromium").unwrap(),
            AliasEngine::Chromium
        );
        assert_eq!(AliasEngine::parse("firefox").unwrap(), AliasEngine::Firefox);
    }
}
