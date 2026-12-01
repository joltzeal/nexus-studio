use crate::core::aliasmode_kernels::AliasEngine;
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
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::State;

const RELEASES_URL: &str = "https://api.github.com/repos/daijro/camoufox/releases?per_page=30";
const RELEASE_TAG_URL: &str = "https://api.github.com/repos/daijro/camoufox/releases/tags/";
const DOWNLOAD_PREFIX: &str = "https://github.com/daijro/camoufox/releases/download/";
const MAX_ARCHIVE_BYTES: u64 = 450 * 1024 * 1024;
const MAX_UNPACKED_BYTES: u64 = 1600 * 1024 * 1024;
const MANIFEST_FILE: &str = "raccoon-kernel.json";

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const PLATFORM: &str = "mac.arm64";
#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
const PLATFORM: &str = "mac.x86_64";
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
const PLATFORM: &str = "win.x86_64";
#[cfg(not(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "macos", target_arch = "x86_64"),
    all(target_os = "windows", target_arch = "x86_64")
)))]
const PLATFORM: &str = "unsupported";

#[cfg(target_os = "windows")]
const EXECUTABLE: &str = "camoufox.exe";
#[cfg(not(target_os = "windows"))]
const EXECUTABLE: &str = "Camoufox.app/Contents/MacOS/camoufox";

#[cfg(target_os = "windows")]
const PROPERTIES_CANDIDATES: &[&str] = &["properties.json", "resources/properties.json"];
#[cfg(not(target_os = "windows"))]
const PROPERTIES_CANDIDATES: &[&str] = &[
    "Camoufox.app/Contents/Resources/properties.json",
    "properties.json",
];

#[cfg(target_os = "windows")]
const UBLOCK_CANDIDATES: &[&str] = &[
    "distribution/extensions/uBlock0@raymondhill.net.xpi",
    "browser/extensions/uBlock0@raymondhill.net.xpi",
];
#[cfg(not(target_os = "windows"))]
const UBLOCK_CANDIDATES: &[&str] = &[
    "Camoufox.app/Contents/Resources/distribution/extensions/uBlock0@raymondhill.net.xpi",
    "Camoufox.app/Contents/Resources/browser/extensions/uBlock0@raymondhill.net.xpi",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CamoufoxPriority {
    Background,
    Foreground,
}

impl CamoufoxPriority {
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
pub struct CamoufoxKernel {
    pub version: String,
    pub binary_path: PathBuf,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CamoufoxStatus {
    pub platform: &'static str,
    pub installed: Vec<CamoufoxKernel>,
    pub downloading: bool,
    pub download: CamoufoxDownload,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CamoufoxRelease {
    pub version: String,
    pub platform: String,
    pub checked_at: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CamoufoxDownload {
    pub phase: &'static str,
    pub label: Option<String>,
    pub received_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: Option<f64>,
    pub error: Option<String>,
    pub priority: Option<&'static str>,
    pub queued: bool,
}

impl CamoufoxDownload {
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

    fn with_priority(phase: &'static str, priority: CamoufoxPriority) -> Self {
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

struct DownloadState {
    job: CamoufoxDownload,
    pending: Option<CamoufoxPriority>,
    target_version: Option<String>,
}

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
    archive_sha256: String,
    executable_sha256: String,
    properties_sha256: String,
    properties_rel_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ublock_rel_path: Option<String>,
}

#[derive(Debug, Clone)]
pub struct VerifiedCamoufoxKernel {
    pub version: String,
    pub binary_path: PathBuf,
    pub properties_path: PathBuf,
    pub ublock_path: Option<PathBuf>,
}

struct CachedDigest {
    len: u64,
    modified: Option<SystemTime>,
    sha256: String,
}

static DIGEST_CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedDigest>>> = OnceLock::new();

#[derive(Debug, PartialEq, Eq)]
enum PrereleasePart<'a> {
    Numeric(u32),
    Alpha(&'a str),
}

impl Ord for PrereleasePart<'_> {
    fn cmp(&self, other: &Self) -> CmpOrdering {
        match (self, other) {
            (Self::Numeric(left), Self::Numeric(right)) => left.cmp(right),
            (Self::Alpha(left), Self::Alpha(right)) => left.cmp(right),
            (Self::Numeric(_), Self::Alpha(_)) => CmpOrdering::Less,
            (Self::Alpha(_), Self::Numeric(_)) => CmpOrdering::Greater,
        }
    }
}

impl PartialOrd for PrereleasePart<'_> {
    fn partial_cmp(&self, other: &Self) -> Option<CmpOrdering> {
        Some(self.cmp(other))
    }
}

fn parse_version(version: &str) -> Option<([u32; 4], usize, Option<Vec<PrereleasePart<'_>>>)> {
    if version.is_empty()
        || version.len() > 64
        || !version
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-'))
    {
        return None;
    }
    let (core_raw, pre_raw) = match version.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (version, None),
    };
    let core_parts: Vec<&str> = core_raw.split('.').collect();
    if !(2..=4).contains(&core_parts.len()) {
        return None;
    }
    let mut core = [0_u32; 4];
    for (index, part) in core_parts.iter().enumerate() {
        if part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        if part.len() > 1 && part.starts_with('0') {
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
    Some((core, core_parts.len(), prerelease))
}

fn valid_hash(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub struct CamoufoxKernelService {
    root: PathBuf,
    network: Option<NetworkProxyStore>,
    download: Arc<Mutex<DownloadState>>,
    cancelled: Arc<AtomicBool>,
    worker: Arc<AtomicBool>,
}

impl CamoufoxKernelService {
    pub fn new(root: PathBuf, network: Option<NetworkProxyStore>) -> Self {
        Self {
            root,
            network,
            download: Arc::new(Mutex::new(DownloadState {
                job: CamoufoxDownload::phase("idle"),
                pending: None,
                target_version: None,
            })),
            cancelled: Arc::new(AtomicBool::new(false)),
            worker: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn valid_version(version: &str) -> bool {
        parse_version(version).is_some()
    }

    pub fn compare_versions(left: &str, right: &str) -> Option<CmpOrdering> {
        let (left_core, _, left_pre) = parse_version(left)?;
        let (right_core, _, right_pre) = parse_version(right)?;
        match left_core.cmp(&right_core) {
            CmpOrdering::Equal => match (left_pre, right_pre) {
                (None, None) => Some(CmpOrdering::Equal),
                (None, Some(_)) => Some(CmpOrdering::Greater),
                (Some(_), None) => Some(CmpOrdering::Less),
                (Some(left_parts), Some(right_parts)) => Some(left_parts.cmp(&right_parts)),
            },
            ordering => Some(ordering),
        }
    }

    pub fn firefox_major(version: &str) -> Option<u32> {
        parse_version(version).map(|(core, _, _)| core[0])
    }

    pub fn binding_path(&self, version: &str) -> Result<PathBuf, String> {
        if !Self::valid_version(version) {
            return Err("内核版本无效".into());
        }
        Ok(self.root.join(version).join(EXECUTABLE))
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
            // Fail closed when an application proxy is configured and unreachable.
            let setting = network.get()?;
            builder = builder.no_proxy();
            if let Some(proxy) = setting.resolve()? {
                builder = builder.proxy(reqwest::Proxy::all(proxy).map_err(|_| "应用代理无效")?);
            }
        }
        builder
            .build()
            .map_err(|_| "无法初始化 Camoufox 下载连接".into())
    }

    fn fetch_release_json<T: for<'de> Deserialize<'de>>(&self, url: &str) -> Result<T, String> {
        if PLATFORM == "unsupported" {
            return Err("Camoufox 暂不支持当前系统架构".into());
        }
        let response = self
            .client()?
            .get(url)
            .header("Accept", "application/vnd.github+json")
            .timeout(Duration::from_secs(20))
            .send()
            .map_err(|_| "无法连接 Camoufox 官方发行服务，请检查应用代理或网络")?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Err("官方没有发布该 Camoufox 内核版本".into());
        }
        if !response.status().is_success() {
            return Err("Camoufox 官方发行服务暂不可用，请稍后重试".into());
        }
        let mut body = Vec::new();
        response
            .take(1024 * 1024 + 1)
            .read_to_end(&mut body)
            .map_err(|_| "无法读取 Camoufox 发行信息")?;
        if body.len() > 1024 * 1024 {
            return Err("Camoufox 发行信息超出大小限制".into());
        }
        serde_json::from_slice(&body).map_err(|_| "无法解析 Camoufox 发行信息".into())
    }

    fn version_from_tag(tag: &str) -> Option<&str> {
        let stripped = tag.strip_prefix('v').unwrap_or(tag);
        Self::valid_version(stripped).then_some(stripped)
    }

    fn asset_name(version: &str) -> Option<String> {
        (PLATFORM != "unsupported" && Self::valid_version(version))
            .then(|| format!("camoufox-{version}-{PLATFORM}.zip"))
    }

    fn matching_archive<'a>(
        &self,
        release: &'a GithubRelease,
    ) -> Option<(&'a str, &'a ReleaseAsset)> {
        if release.draft {
            return None;
        }
        let version = Self::version_from_tag(&release.tag_name)?;
        let expected_name = Self::asset_name(version)?;
        let expected_url = format!("{DOWNLOAD_PREFIX}{}/{expected_name}", release.tag_name);
        let asset = release.assets.iter().find(|asset| {
            asset.name == expected_name
                && asset.size > 0
                && asset.size <= MAX_ARCHIVE_BYTES
                && asset.browser_download_url == expected_url
        })?;
        Some((version, asset))
    }

    fn resolve_archive_sha256(
        &self,
        client: &Client,
        release: &GithubRelease,
        archive: &ReleaseAsset,
    ) -> Result<String, String> {
        let api_digest = archive
            .digest
            .as_deref()
            .and_then(|raw| raw.strip_prefix("sha256:"))
            .filter(|hex| valid_hash(hex))
            .map(|hex| hex.to_ascii_lowercase());

        let prefix = format!("{DOWNLOAD_PREFIX}{}/", release.tag_name);
        let sums_asset = release.assets.iter().find(|asset| {
            matches!(asset.name.as_str(), "SHA256SUMS" | "SHA256SUMS.txt")
                && asset.size > 0
                && asset.size <= 64 * 1024
                && asset.browser_download_url == format!("{prefix}{}", asset.name)
        });

        let sums_digest = if let Some(sums_asset) = sums_asset {
            let response = client
                .get(&sums_asset.browser_download_url)
                .timeout(Duration::from_secs(20))
                .send()
                .map_err(|_| "无法下载 Camoufox 校验清单")?;
            if !response.status().is_success() {
                return Err("无法下载 Camoufox 校验清单".into());
            }
            let mut sums = String::new();
            response
                .take(64 * 1024 + 1)
                .read_to_string(&mut sums)
                .map_err(|_| "校验清单读取失败")?;
            if sums.len() > 64 * 1024 {
                return Err("校验清单超出大小限制".into());
            }
            sums.lines().find_map(|line| {
                let trimmed = line.trim();
                let (digest, rest) = trimmed
                    .split_once("  ")
                    .or_else(|| trimmed.split_once(" *"))?;
                (rest.trim() == archive.name && valid_hash(digest))
                    .then(|| digest.to_ascii_lowercase())
            })
        } else {
            None
        };

        match (sums_digest, api_digest) {
            (Some(from_sums), Some(from_api)) if from_sums != from_api => {
                Err("官方发行包校验值不一致，已阻止安装".into())
            }
            (Some(hash), _) | (None, Some(hash)) => Ok(hash),
            (None, None) => Err("官方发行包缺少有效的 SHA256 校验值".into()),
        }
    }

    pub fn exact_kernel(&self, version: &str) -> Result<VerifiedCamoufoxKernel, String> {
        if !Self::valid_version(version) {
            return Err("内核版本无效".into());
        }
        let directory = self.root.join(version);
        let meta = fs::symlink_metadata(&directory).map_err(|_| "固定内核目录不存在")?;
        if !meta.is_dir() || meta.file_type().is_symlink() {
            return Err("固定内核目录无效".into());
        }
        let manifest: KernelManifest = serde_json::from_slice(
            &fs::read(directory.join(MANIFEST_FILE)).map_err(|_| "固定内核缺少完整性记录")?,
        )
        .map_err(|_| "固定内核完整性记录损坏")?;
        if manifest.version != version
            || manifest.platform != PLATFORM
            || !valid_hash(&manifest.archive_sha256)
            || !valid_hash(&manifest.executable_sha256)
            || !valid_hash(&manifest.properties_sha256)
            || manifest.properties_rel_path.is_empty()
        {
            return Err("内核安装清单与当前版本或平台不一致".into());
        }
        let canonical_dir = directory.canonicalize().map_err(|_| "固定内核目录不可用")?;
        let binary = directory.join(EXECUTABLE);
        let binary_meta = fs::symlink_metadata(&binary).map_err(|_| "固定内核可执行文件缺失")?;
        if !binary_meta.is_file() || binary_meta.len() == 0 {
            return Err("固定内核可执行文件无效".into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if binary_meta.permissions().mode() & 0o111 == 0 {
                return Err("固定内核不可执行".into());
            }
        }
        let canonical_bin = binary
            .canonicalize()
            .map_err(|_| "固定内核可执行文件不可用")?;
        if !canonical_bin.starts_with(&canonical_dir) {
            return Err("内核路径不属于受管目录".into());
        }
        if Self::digest(&binary)? != manifest.executable_sha256 {
            return Err("固定内核文件已变化，请重新下载".into());
        }

        let properties = directory.join(&manifest.properties_rel_path);
        let prop_meta =
            fs::symlink_metadata(&properties).map_err(|_| "固定内核缺少 properties.json")?;
        if !prop_meta.is_file() || prop_meta.len() == 0 || prop_meta.len() > 2 * 1024 * 1024 {
            return Err("固定内核 properties.json 无效".into());
        }
        let canonical_prop = properties
            .canonicalize()
            .map_err(|_| "固定内核 properties.json 不可用")?;
        if !canonical_prop.starts_with(&canonical_dir) {
            return Err("固定内核属性文件路径越界".into());
        }
        if Self::digest(&properties)? != manifest.properties_sha256 {
            return Err("固定内核属性文件已变化，请重新下载".into());
        }

        let ublock_path = manifest.ublock_rel_path.as_deref().and_then(|rel| {
            let candidate = directory.join(rel);
            let canon = candidate.canonicalize().ok()?;
            (canon.starts_with(&canonical_dir) && candidate.is_file()).then_some(candidate)
        });

        Ok(VerifiedCamoufoxKernel {
            version: version.to_string(),
            binary_path: binary,
            properties_path: properties,
            ublock_path,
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

    pub fn installed(&self) -> Result<Vec<CamoufoxKernel>, String> {
        let mut installed = Vec::new();
        if !self.root.exists() {
            return Ok(installed);
        }
        self.cleanup_staging();
        for entry in fs::read_dir(&self.root).map_err(|_| "无法读取本机 Camoufox 内核")? {
            let entry = entry.map_err(|_| "无法读取本机 Camoufox 内核")?;
            let version = entry.file_name().to_string_lossy().into_owned();
            if !Self::valid_version(&version)
                || !entry
                    .file_type()
                    .map_err(|_| "无法读取本机 Camoufox 内核")?
                    .is_dir()
            {
                continue;
            }
            if let Ok(verified) = self.exact_kernel(&version) {
                installed.push(CamoufoxKernel {
                    version,
                    binary_path: verified.binary_path,
                });
            }
        }
        installed.sort_by(|left, right| {
            Self::compare_versions(&right.version, &left.version).unwrap_or(CmpOrdering::Equal)
        });
        Ok(installed)
    }

    pub fn status(&self) -> Result<CamoufoxStatus, String> {
        let platform = if PLATFORM != "unsupported" {
            "supported"
        } else {
            "unsupported"
        };
        let installed = self.installed()?;
        let download = self
            .download
            .lock()
            .map_err(|_| "内核状态不可用")?
            .job
            .clone();
        Ok(CamoufoxStatus {
            platform,
            installed,
            downloading: download.active(),
            download,
        })
    }

    pub fn check_latest(&self) -> Result<CamoufoxRelease, String> {
        let releases: Vec<GithubRelease> = self.fetch_release_json(RELEASES_URL)?;
        let mut best: Option<String> = None;
        for release in &releases {
            if let Some((version, _)) = self.matching_archive(release)
                && best.as_deref().is_none_or(|current| {
                    Self::compare_versions(version, current) == Some(CmpOrdering::Greater)
                })
            {
                best = Some(version.to_string());
            }
        }
        let version = best.ok_or("当前平台没有可下载的 Camoufox 官方内核")?;
        let checked_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or(1)
            .max(1);
        Ok(CamoufoxRelease {
            version,
            platform: PLATFORM.to_string(),
            checked_at,
        })
    }

    pub fn request_download(
        &self,
        priority: Option<&str>,
        version: Option<&str>,
    ) -> Result<(), String> {
        if PLATFORM == "unsupported" {
            return Err("Camoufox 暂不支持当前系统架构".into());
        }
        let priority = CamoufoxPriority::parse(priority)?;
        let requested_version = version
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| {
                if Self::valid_version(value) {
                    Ok(value.to_string())
                } else {
                    Err("内核版本无效".to_string())
                }
            })
            .transpose()?;
        let mut state = self.download.lock().map_err(|_| "下载状态不可用")?;
        if state.job.active() {
            let current = if state.job.priority == Some("foreground") {
                CamoufoxPriority::Foreground
            } else {
                CamoufoxPriority::Background
            };
            if priority == CamoufoxPriority::Foreground && current == CamoufoxPriority::Background {
                state.pending = Some(CamoufoxPriority::Foreground);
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
        state.job = CamoufoxDownload::with_priority("preparing", priority);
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
                state.job = CamoufoxDownload::with_priority("preparing", next);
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
            state.job = CamoufoxDownload {
                priority,
                ..CamoufoxDownload::phase(phase)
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
        if self.cancelled.load(Ordering::Relaxed) {
            return;
        }
        if let Ok(mut state) = self.download.lock() {
            let priority = state.job.priority;
            let queued = state.job.queued;
            let valid_total = total_bytes.filter(|total| *total > 0);
            let percent = (phase == "downloading")
                .then_some(valid_total)
                .flatten()
                .map(|total| (received_bytes as f64 / total as f64 * 100.0).clamp(0.0, 100.0));
            state.job = CamoufoxDownload {
                phase,
                label,
                received_bytes,
                total_bytes: if phase == "downloading" {
                    valid_total
                } else {
                    None
                },
                percent,
                error: None,
                priority,
                queued,
            };
        }
    }

    fn detect_strip_prefix(zip: &mut zip::ZipArchive<File>) -> Option<PathBuf> {
        let mut common_first: Option<PathBuf> = None;
        let mut has_direct_executable = false;
        let executable_path = Path::new(EXECUTABLE);

        for index in 0..zip.len() {
            let Ok(entry) = zip.by_index_raw(index) else {
                return None;
            };
            let path = Path::new(entry.name());
            if path == executable_path {
                has_direct_executable = true;
            }
            let mut components = path.components();
            let Some(Component::Normal(first)) = components.next() else {
                continue;
            };
            if components.next().is_none() && !entry.is_dir() {
                return None;
            }
            let first_buf = PathBuf::from(first);
            match &common_first {
                None => common_first = Some(first_buf),
                Some(existing) if existing != &first_buf => return None,
                Some(_) => {}
            }
        }
        if has_direct_executable {
            return None;
        }
        common_first.filter(|first| first != Path::new("Camoufox.app"))
    }

    fn download_inner(&self, selected: Option<&str>) -> Result<String, String> {
        self.check_cancelled()?;
        fs::create_dir_all(&self.root).map_err(|_| "无法创建 Camoufox 内核目录")?;

        let releases: Vec<GithubRelease> =
            if let Some(version) = selected {
                if !Self::valid_version(version) {
                    return Err("内核版本无效".into());
                }
                let by_v = self
                    .fetch_release_json::<GithubRelease>(&format!("{RELEASE_TAG_URL}v{version}"));
                match by_v {
                    Ok(release) => vec![release],
                    Err(_) => vec![self.fetch_release_json::<GithubRelease>(&format!(
                        "{RELEASE_TAG_URL}{version}"
                    ))?],
                }
            } else {
                self.fetch_release_json(RELEASES_URL)?
            };

        self.check_cancelled()?;
        let release = if let Some(wanted) = selected {
            releases
                .iter()
                .find(|item| {
                    self.matching_archive(item)
                        .is_some_and(|(version, _)| version == wanted)
                })
                .ok_or("找不到当前平台对应的 Camoufox 官方发行包")?
        } else {
            releases
                .iter()
                .filter_map(|item| {
                    self.matching_archive(item)
                        .map(|(version, _)| (version, item))
                })
                .max_by(|(left, _), (right, _)| {
                    Self::compare_versions(left, right).unwrap_or(CmpOrdering::Equal)
                })
                .map(|(_, item)| item)
                .ok_or("当前平台没有可下载的 Camoufox 官方内核")?
        };

        let (version_str, archive_asset) =
            self.matching_archive(release).ok_or("发行包清单无效")?;
        let version = version_str.to_string();
        if self.exact_kernel(&version).is_ok() {
            return Ok(version);
        }

        let client = self.client()?;
        let expected_sha256 = self.resolve_archive_sha256(&client, release, archive_asset)?;
        self.check_cancelled()?;

        let staging = self.root.join(format!(".install-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&staging).map_err(|_| "无法创建内核临时目录")?;

        let result = (|| -> Result<String, String> {
            let archive_path = staging.join("download.zip");
            let mut output = File::create(&archive_path).map_err(|_| "无法创建内核下载文件")?;
            let mut response = client
                .get(&archive_asset.browser_download_url)
                .send()
                .map_err(|_| "无法下载 Camoufox 内核文件，请检查网络或代理")?;
            if !response.status().is_success() {
                return Err("Camoufox 内核下载服务暂不可用".into());
            }

            let mut hasher = Sha256::new();
            let mut downloaded = 0_u64;
            let mut chunk = [0_u8; 128 * 1024];
            self.update_progress(
                "downloading",
                Some(version.clone()),
                0,
                Some(archive_asset.size),
            );
            loop {
                self.check_cancelled()?;
                let count = response.read(&mut chunk).map_err(|_| "内核下载中断")?;
                if count == 0 {
                    break;
                }
                downloaded = downloaded
                    .checked_add(count as u64)
                    .filter(|total| *total <= MAX_ARCHIVE_BYTES)
                    .ok_or("发行文件超出大小限制")?;
                hasher.update(&chunk[..count]);
                output
                    .write_all(&chunk[..count])
                    .map_err(|_| "内核下载文件写入失败")?;
                self.update_progress(
                    "downloading",
                    Some(version.clone()),
                    downloaded,
                    Some(archive_asset.size),
                );
            }
            output.flush().map_err(|_| "内核下载文件写入失败")?;
            self.check_cancelled()?;

            let actual_sha256 = format!("{:x}", hasher.finalize());
            if downloaded != archive_asset.size || actual_sha256 != expected_sha256 {
                return Err("Camoufox 发行文件大小或 SHA256 校验失败".into());
            }

            self.update_progress("extracting", Some(version.clone()), downloaded, None);
            let destination = staging.join("unpacked");
            fs::create_dir(&destination).map_err(|_| "无法准备解压目录")?;
            let mut zip = zip::ZipArchive::new(
                File::open(&archive_path).map_err(|_| "无法读取已下载的内核压缩包")?,
            )
            .map_err(|_| "Camoufox 内核压缩包无效")?;
            let strip_prefix = Self::detect_strip_prefix(&mut zip);

            let mut unpacked = 0_u64;
            let mut names = HashSet::new();
            #[cfg(unix)]
            let mut links = Vec::<(PathBuf, PathBuf)>::new();

            for index in 0..zip.len() {
                self.check_cancelled()?;
                let entry = zip.by_index(index).map_err(|_| "压缩包条目损坏")?;
                let mode = entry.unix_mode();
                let raw_name = Path::new(entry.name());
                let relative = match &strip_prefix {
                    Some(prefix) => match raw_name.strip_prefix(prefix) {
                        Ok(stripped) => stripped.to_path_buf(),
                        Err(_) => return Err("压缩包目录结构不一致".into()),
                    },
                    None => raw_name.to_path_buf(),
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
                if mode.is_some_and(|bits| bits & 0o170000 == 0o120000) {
                    let mut bytes = Vec::new();
                    let size = entry.size();
                    unpacked = unpacked
                        .checked_add(size)
                        .filter(|total| *total <= MAX_UNPACKED_BYTES)
                        .ok_or("解压内容超出大小限制")?;
                    let copied = entry
                        .take(4097)
                        .read_to_end(&mut bytes)
                        .map_err(|_| "符号链接目标读取失败")?;
                    if copied as u64 != size || bytes.len() > 4096 {
                        return Err("符号链接目标过长".into());
                    }
                    let link = std::str::from_utf8(&bytes).map_err(|_| "符号链接目标无效")?;
                    let parent = relative.parent().ok_or("符号链接路径无效")?;
                    let mut parts: Vec<_> = parent.components().collect();
                    for component in Path::new(link).components() {
                        match component {
                            Component::CurDir => {}
                            Component::Normal(_) => parts.push(component),
                            Component::ParentDir if !parts.is_empty() => {
                                parts.pop();
                            }
                            _ => return Err("符号链接指向内核目录之外".into()),
                        }
                    }
                    links.push((target, PathBuf::from(link)));
                    continue;
                }
                #[cfg(windows)]
                if mode.is_some_and(|bits| bits & 0o170000 == 0o120000) {
                    return Err("压缩包包含不支持的符号链接".into());
                }
                if entry.is_dir() {
                    fs::create_dir_all(&target).map_err(|_| "无法创建内核目录")?;
                    continue;
                }
                if mode.is_some_and(|bits| {
                    let kind = bits & 0o170000;
                    kind != 0 && kind != 0o100000
                }) {
                    return Err("压缩包包含不支持的文件类型".into());
                }
                let size = entry.size();
                unpacked = unpacked
                    .checked_add(size)
                    .filter(|total| *total <= MAX_UNPACKED_BYTES)
                    .ok_or("解压内容超出大小限制")?;
                fs::create_dir_all(target.parent().ok_or("压缩包路径无效")?)
                    .map_err(|_| "无法创建内核子目录")?;
                let mut file = File::create(&target).map_err(|_| "无法写入内核文件")?;
                let copied = std::io::copy(&mut entry.take(size + 1), &mut file)
                    .map_err(|_| "内核解压失败")?;
                if copied != size {
                    return Err("解压内容大小不一致".into());
                }
                #[cfg(unix)]
                if mode.is_some_and(|bits| bits & 0o111 != 0) || relative == Path::new(EXECUTABLE) {
                    use std::os::unix::fs::PermissionsExt;
                    fs::set_permissions(&target, fs::Permissions::from_mode(0o755))
                        .map_err(|_| "无法设置内核可执行权限")?;
                }
            }

            #[cfg(unix)]
            {
                use std::os::unix::fs::symlink;
                let canonical_dest = destination
                    .canonicalize()
                    .map_err(|_| "无法确认内核解压目录")?;
                for (path, link) in &links {
                    let parent = path.parent().ok_or("符号链接路径无效")?;
                    fs::create_dir_all(parent).map_err(|_| "无法创建符号链接父目录")?;
                    if !parent
                        .canonicalize()
                        .map_err(|_| "符号链接父目录不存在")?
                        .starts_with(&canonical_dest)
                    {
                        return Err("符号链接父目录越界".into());
                    }
                    symlink(link, path).map_err(|_| "无法恢复浏览器内部符号链接")?;
                }
                for (path, _) in links {
                    if !path
                        .canonicalize()
                        .map_err(|_| "浏览器内部符号链接目标缺失")?
                        .starts_with(&canonical_dest)
                    {
                        return Err("浏览器内部符号链接越界".into());
                    }
                }
            }

            self.check_cancelled()?;
            self.update_progress("verifying", Some(version.clone()), downloaded, None);

            let executable = destination.join(EXECUTABLE);
            if !executable.is_file() {
                return Err("Camoufox 发行包缺少可执行文件".into());
            }
            let properties_rel = PROPERTIES_CANDIDATES
                .iter()
                .copied()
                .find(|candidate| destination.join(candidate).is_file())
                .ok_or("Camoufox 发行包缺少 properties.json 契约文件")?;
            let properties_file = destination.join(properties_rel);
            crate::core::browser::providers::camoufox::validate_properties_file(&properties_file)?;

            let ublock_rel_path = UBLOCK_CANDIDATES
                .iter()
                .copied()
                .find(|candidate| destination.join(candidate).is_file())
                .map(str::to_owned);

            let executable_sha256 = Self::digest(&executable)?;
            let properties_sha256 = Self::digest(&properties_file)?;
            let manifest = KernelManifest {
                version: version.clone(),
                platform: PLATFORM.to_string(),
                archive_sha256: actual_sha256,
                executable_sha256,
                properties_sha256,
                properties_rel_path: properties_rel.to_string(),
                ublock_rel_path,
            };
            let mut manifest_out = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(destination.join(MANIFEST_FILE))
                .map_err(|_| "无法写入内核完整性记录")?;
            manifest_out
                .write_all(&serde_json::to_vec(&manifest).map_err(|_| "无法编码内核完整性记录")?)
                .map_err(|_| "无法写入内核完整性记录")?;
            manifest_out
                .sync_all()
                .map_err(|_| "无法同步内核完整性记录")?;

            let installed_dir = self.root.join(&version);
            if fs::symlink_metadata(&installed_dir).is_ok() {
                self.exact_kernel(&version)?;
                return Ok(version);
            }
            fs::rename(&destination, &installed_dir).map_err(|_| "无法提交已下载的内核")?;
            #[cfg(unix)]
            fs::File::open(&self.root)
                .and_then(|dir| dir.sync_all())
                .map_err(|_| "无法同步内核目录")?;
            Ok(version)
        })();

        if staging.exists() {
            let _ = fs::remove_dir_all(&staging);
        }
        result
    }

    pub fn remove(&self, version: &str) -> Result<(), String> {
        if !Self::valid_version(version) {
            return Err("内核版本无效".into());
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
}

#[tauri::command]
pub async fn camoufox_kernel_status(
    service: State<'_, Arc<CamoufoxKernelService>>,
) -> Result<CamoufoxStatus, String> {
    let service = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || service.status())
        .await
        .map_err(|_| "内核状态读取任务中断".to_string())?
}

#[tauri::command]
pub async fn camoufox_kernel_check_latest(
    windows: State<'_, Arc<WindowService>>,
    service: State<'_, Arc<CamoufoxKernelService>>,
) -> Result<CamoufoxRelease, String> {
    let windows = Arc::clone(&windows);
    let service = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || {
        windows
            .require_laboratory_license()
            .map_err(|error| error.message)?;
        service.check_latest()
    })
    .await
    .map_err(|_| "内核版本检查任务中断".to_string())?
}

#[tauri::command]
pub async fn camoufox_kernel_download(
    windows: State<'_, Arc<WindowService>>,
    service: State<'_, Arc<CamoufoxKernelService>>,
    priority: Option<String>,
    version: Option<String>,
) -> Result<(), String> {
    let windows = Arc::clone(&windows);
    let service = Arc::clone(&service);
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
pub async fn camoufox_kernel_ensure(
    windows: State<'_, Arc<WindowService>>,
    service: State<'_, Arc<CamoufoxKernelService>>,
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
pub async fn camoufox_kernel_cancel(
    service: State<'_, Arc<CamoufoxKernelService>>,
) -> Result<(), String> {
    service.cancel_download()
}

#[tauri::command]
pub async fn camoufox_kernel_delete(
    state: State<'_, Arc<WindowService>>,
    version: String,
) -> BrowserResult<()> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        state.remove_managed_kernel(BrowserProviderId::Camoufox, &version, AliasEngine::Firefox)
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "内核删除任务中断"))?
}

#[cfg(test)]
mod tests {
    use super::{CamoufoxKernelService, CamoufoxPriority};
    use std::cmp::Ordering as CmpOrdering;
    use std::sync::atomic::Ordering;

    #[test]
    fn validates_camoufox_release_versions_and_rejects_unsafe_strings() {
        for valid in [
            "135.0.1-beta.24",
            "135.0.1",
            "136.0-alpha.1",
            "135.0.1.2-rc.3",
        ] {
            assert!(CamoufoxKernelService::valid_version(valid), "{valid}");
        }
        for invalid in [
            "",
            "99.0.1",
            "v135.0.1-beta.24",
            "../135.0.1",
            "135.01.1",
            "135.0.1-beta.01",
            "135.0.1-",
            "135.0.1-beta..1",
            "135.0.1-beta.1-extra",
        ] {
            assert!(!CamoufoxKernelService::valid_version(invalid), "{invalid}");
        }
    }

    #[test]
    fn orders_numeric_prereleases_and_stable_releases_accurately() {
        assert_eq!(
            CamoufoxKernelService::compare_versions("135.0.1-beta.24", "135.0.1-beta.9"),
            Some(CmpOrdering::Greater)
        );
        assert_eq!(
            CamoufoxKernelService::compare_versions("135.0.1", "135.0.1-beta.24"),
            Some(CmpOrdering::Greater)
        );
        assert_eq!(
            CamoufoxKernelService::compare_versions("136.0-beta.1", "135.0.1"),
            Some(CmpOrdering::Greater)
        );
        assert_eq!(
            CamoufoxKernelService::firefox_major("135.0.1-beta.24"),
            Some(135)
        );
    }

    #[test]
    fn cancelling_active_download_and_foreground_preemption_work() {
        let root =
            std::env::temp_dir().join(format!("raccoon-camoufox-kernel-{}", uuid::Uuid::new_v4()));
        let service = CamoufoxKernelService::new(root, None);
        assert!(service.cancel_download().is_err());
        if super::PLATFORM != "unsupported" {
            service.request_download(Some("background"), None).unwrap();
            service.request_download(Some("foreground"), None).unwrap();
            {
                let state = service.download.lock().unwrap();
                assert_eq!(state.job.phase, "cancelling");
                assert!(state.job.queued);
                assert_eq!(state.pending, Some(CamoufoxPriority::Foreground));
                assert!(service.cancelled.load(Ordering::SeqCst));
            }
            service.cancel_download().unwrap();
            let state = service.download.lock().unwrap();
            assert_eq!(state.job.phase, "cancelling");
            assert!(!state.job.queued);
            assert_eq!(state.pending, None);
        }
    }
}
