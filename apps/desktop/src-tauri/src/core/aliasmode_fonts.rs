use crate::core::network_proxy::NetworkProxyStore;
use crate::core::window_service::WindowService;
use reqwest::blocking::Client;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::State;

const FONT_PACK_RELEASE: &str = "aliasmode-runtime-156.0.1-beta.36-r4";
const FONT_PACK_BASE: &str = "https://github.com/aliasmode/aliasmode-firefox/releases/download/aliasmode-runtime-156.0.1-beta.36-r4";
const STAMP_FILE: &str = "pack.sha256";
const MAX_PACK_ARCHIVE: u64 = 450 * 1024 * 1024;
const MAX_PACK_UNPACKED: u64 = 1200 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FirefoxFontPack {
    pub os: &'static str,
    pub asset: &'static str,
    pub size_bytes: u64,
    pub file_count: usize,
    pub sha256: &'static str,
}

impl FirefoxFontPack {
    pub fn url(&self) -> String {
        format!("{FONT_PACK_BASE}/{}", self.asset)
    }

    pub fn dir_name(&self) -> String {
        format!("{}-{}", self.os, &self.sha256[..16])
    }

    pub fn release_tag(&self) -> &'static str {
        FONT_PACK_RELEASE
    }
}

pub const FIREFOX_FONT_PACKS: &[FirefoxFontPack] = &[
    FirefoxFontPack {
        os: "windows",
        asset: "aliasmode-fonts-windows-1.zip",
        size_bytes: 189_218_542,
        file_count: 144,
        sha256: "e5ed1bea592a0bf8e43f4564c83ce418cc823d2f605454b806c1744df8215410",
    },
    FirefoxFontPack {
        os: "macos",
        asset: "aliasmode-fonts-macos-1.zip",
        size_bytes: 352_907_600,
        file_count: 355,
        sha256: "7edaf42dbdf4d32f23965ca3ac4170f9c268ee73d0f715c5d4045d991fc80cfb",
    },
    FirefoxFontPack {
        os: "linux",
        asset: "aliasmode-fonts-linux-1.zip",
        size_bytes: 29_123_241,
        file_count: 143,
        sha256: "09caec637ecba08ad267955db9903b0635d7c799b0c5a9157e274b6b812e1a62",
    },
];

pub fn host_os() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "windows"
    }
    #[cfg(target_os = "macos")]
    {
        "macos"
    }
    #[cfg(target_os = "linux")]
    {
        "linux"
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        "unknown"
    }
}

pub fn pack_for_os(os: &str) -> Result<&'static FirefoxFontPack, String> {
    FIREFOX_FONT_PACKS
        .iter()
        .find(|pack| pack.os == os)
        .ok_or_else(|| "不支持的字体包系统类型".to_string())
}

/// Returns the font pack required for a Firefox profile of `persona_os` on this host,
/// or `None` when the profile uses the host's own operating system.
pub fn required_pack_for_persona(persona_os: &str) -> Option<&'static FirefoxFontPack> {
    let host = host_os();
    if persona_os == "host" || persona_os == host {
        return None;
    }
    FIREFOX_FONT_PACKS.iter().find(|pack| pack.os == persona_os)
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AliasFontDownload {
    pub phase: &'static str,
    pub received_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: Option<u8>,
    pub error: Option<String>,
}

impl AliasFontDownload {
    fn phase(phase: &'static str) -> Self {
        Self {
            phase,
            received_bytes: 0,
            total_bytes: None,
            percent: None,
            error: None,
        }
    }

    fn active(&self) -> bool {
        matches!(
            self.phase,
            "preparing" | "downloading" | "extracting" | "verifying" | "cancelling"
        )
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AliasFontPackItem {
    pub os: &'static str,
    pub asset: &'static str,
    pub size_bytes: u64,
    pub file_count: usize,
    pub native_host: bool,
    pub installed: bool,
    pub downloading: bool,
    pub download: AliasFontDownload,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AliasFontPackStatus {
    pub host_os: &'static str,
    pub packs: Vec<AliasFontPackItem>,
}

struct PackRuntimeState {
    job: AliasFontDownload,
    cancelled: Arc<AtomicBool>,
    worker: Arc<AtomicBool>,
}

impl Default for PackRuntimeState {
    fn default() -> Self {
        Self {
            job: AliasFontDownload::phase("idle"),
            cancelled: Arc::new(AtomicBool::new(false)),
            worker: Arc::new(AtomicBool::new(false)),
        }
    }
}

pub struct AliasModeFontPackService {
    root: PathBuf,
    network: Option<NetworkProxyStore>,
    states: Mutex<HashMap<&'static str, PackRuntimeState>>,
}

impl AliasModeFontPackService {
    pub fn new(root: PathBuf, network: Option<NetworkProxyStore>) -> Self {
        let mut states = HashMap::new();
        for pack in FIREFOX_FONT_PACKS {
            states.insert(pack.os, PackRuntimeState::default());
        }
        Self {
            root,
            network,
            states: Mutex::new(states),
        }
    }

    fn pack_dir(&self, pack: &FirefoxFontPack) -> PathBuf {
        self.root.join(pack.dir_name())
    }

    fn fonts_dir(&self, pack: &FirefoxFontPack) -> PathBuf {
        self.pack_dir(pack).join("fonts")
    }

    pub fn is_installed(&self, pack: &FirefoxFontPack) -> bool {
        let dir = self.pack_dir(pack);
        let stamp = match fs::read_to_string(dir.join(STAMP_FILE)) {
            Ok(text) => text,
            Err(_) => return false,
        };
        if stamp.trim() != pack.sha256 {
            return false;
        }
        let fonts = self.fonts_dir(pack);
        fs::read_dir(&fonts)
            .ok()
            .map(|iter| iter.filter_map(Result::ok).count())
            .is_some_and(|count| count >= pack.file_count)
    }

    pub fn fonts_dir_if_installed(&self, os: &str) -> Option<PathBuf> {
        let pack = pack_for_os(os).ok()?;
        self.is_installed(pack).then(|| self.fonts_dir(pack))
    }

    pub fn status(&self) -> Result<AliasFontPackStatus, String> {
        let host = host_os();
        let states = self.states.lock().map_err(|_| "字体包状态不可用")?;
        let packs = FIREFOX_FONT_PACKS
            .iter()
            .map(|pack| {
                let job = states
                    .get(pack.os)
                    .map(|state| state.job.clone())
                    .unwrap_or_else(|| AliasFontDownload::phase("idle"));
                AliasFontPackItem {
                    os: pack.os,
                    asset: pack.asset,
                    size_bytes: pack.size_bytes,
                    file_count: pack.file_count,
                    native_host: pack.os == host,
                    installed: self.is_installed(pack),
                    downloading: job.active(),
                    download: job,
                }
            })
            .collect();
        Ok(AliasFontPackStatus {
            host_os: host,
            packs,
        })
    }

    fn client(&self) -> Result<Client, String> {
        let mut builder = Client::builder()
            .user_agent("Raccoon/0.2")
            .timeout(Duration::from_secs(20 * 60));
        if let Some(network) = &self.network {
            let setting = network.get()?;
            builder = builder.no_proxy();
            if let Some(proxy) = setting.resolve()? {
                builder = builder.proxy(reqwest::Proxy::all(proxy).map_err(|_| "应用代理无效")?);
            }
        }
        builder
            .build()
            .map_err(|_| "无法初始化字体包下载连接".into())
    }

    pub fn request_download(&self, os: &str) -> Result<&'static FirefoxFontPack, String> {
        let pack = pack_for_os(os)?;
        if self.is_installed(pack) {
            return Ok(pack);
        }
        let mut states = self.states.lock().map_err(|_| "字体包状态不可用")?;
        let state = states.entry(pack.os).or_default();
        if state.job.active() {
            return Ok(pack);
        }
        state.cancelled.store(false, Ordering::SeqCst);
        state.job = AliasFontDownload::phase("preparing");
        Ok(pack)
    }

    pub fn cancel_download(&self, os: &str) -> Result<(), String> {
        let pack = pack_for_os(os)?;
        let mut states = self.states.lock().map_err(|_| "字体包状态不可用")?;
        let state = states.entry(pack.os).or_default();
        if !state.job.active() {
            return Err("该字体包没有正在进行的下载".into());
        }
        state.cancelled.store(true, Ordering::SeqCst);
        state.job.phase = "cancelling";
        state.job.percent = None;
        state.job.total_bytes = None;
        state.job.error = None;
        Ok(())
    }

    pub fn run_download(&self, os: &str) {
        let Ok(pack) = pack_for_os(os) else {
            return;
        };
        let (cancelled, worker) = {
            let Ok(states) = self.states.lock() else {
                return;
            };
            let Some(state) = states.get(pack.os) else {
                return;
            };
            if !state.job.active() {
                return;
            }
            (Arc::clone(&state.cancelled), Arc::clone(&state.worker))
        };
        if worker.swap(true, Ordering::SeqCst) {
            return;
        }
        let result = self.download_inner(pack, &cancelled);
        if let Ok(mut states) = self.states.lock()
            && let Some(state) = states.get_mut(pack.os)
        {
            let was_cancelled = cancelled.load(Ordering::SeqCst);
            let phase = match (&result, was_cancelled) {
                (Err(_), true) => "cancelled",
                (Ok(_), _) => "ready",
                _ => "failed",
            };
            state.job = AliasFontDownload::phase(phase);
            if phase == "failed" {
                state.job.error = result.err();
            }
        }
        worker.store(false, Ordering::SeqCst);
    }

    pub fn ensure_installed_foreground(&self, os: &str) -> Result<PathBuf, String> {
        let pack = pack_for_os(os)?;
        if let Some(dir) = self.fonts_dir_if_installed(pack.os) {
            return Ok(dir);
        }
        self.request_download(pack.os)?;
        self.run_download(pack.os);
        let deadline = Instant::now() + Duration::from_secs(30 * 60);
        loop {
            if let Some(dir) = self.fonts_dir_if_installed(pack.os) {
                return Ok(dir);
            }
            let (active, phase, error) = {
                let states = self.states.lock().map_err(|_| "字体包状态不可用")?;
                let job = states
                    .get(pack.os)
                    .map(|s| &s.job)
                    .ok_or("字体包状态不可用")?;
                (job.active(), job.phase, job.error.clone())
            };
            if !active {
                if let Some(dir) = self.fonts_dir_if_installed(pack.os) {
                    return Ok(dir);
                }
                return Err(error.unwrap_or_else(|| {
                    if phase == "cancelled" {
                        "字体包下载已取消".into()
                    } else {
                        "跨系统字体包下载失败，请检查网络或应用代理".into()
                    }
                }));
            }
            if Instant::now() >= deadline {
                return Err("等待跨系统字体包准备超时".into());
            }
            std::thread::sleep(Duration::from_millis(250));
        }
    }

    fn update_progress(
        &self,
        os: &'static str,
        phase: &'static str,
        received_bytes: u64,
        total_bytes: Option<u64>,
    ) {
        if let Ok(mut states) = self.states.lock()
            && let Some(state) = states.get_mut(os)
        {
            if state.job.phase == "cancelling" {
                return;
            }
            state.job.phase = phase;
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

    fn download_inner(
        &self,
        pack: &'static FirefoxFontPack,
        cancelled: &AtomicBool,
    ) -> Result<PathBuf, String> {
        if self.is_installed(pack) {
            return Ok(self.fonts_dir(pack));
        }
        let check_cancel = || {
            if cancelled.load(Ordering::Relaxed) {
                Err("字体包下载已取消".to_string())
            } else {
                Ok(())
            }
        };
        check_cancel()?;
        fs::create_dir_all(&self.root).map_err(|_| "无法创建字体包目录")?;
        let staging = self.root.join(format!(
            ".tmp-{}-{}-{}",
            pack.os,
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(&staging).map_err(|_| "无法准备字体包临时目录")?;

        let result = (|| -> Result<PathBuf, String> {
            let archive_path = staging.join(pack.asset);
            let mut output = File::create(&archive_path).map_err(|_| "无法写入字体包文件")?;
            let client = self.client()?;
            let total = Some(pack.size_bytes);
            self.update_progress(pack.os, "downloading", 0, total);

            let mut response = client
                .get(pack.url())
                .send()
                .map_err(|_| "无法下载 AliasMode 跨系统字体包，请检查网络或应用代理")?;
            if !response.status().is_success() {
                return Err("AliasMode 字体包下载服务暂不可用".into());
            }
            let mut digest = Sha256::new();
            let mut downloaded = 0_u64;
            let mut chunk = [0_u8; 128 * 1024];
            let mut last_tick = Instant::now();
            loop {
                check_cancel()?;
                let count = response.read(&mut chunk).map_err(|_| "字体包下载中断")?;
                if count == 0 {
                    break;
                }
                downloaded += count as u64;
                if downloaded > MAX_PACK_ARCHIVE {
                    return Err("字体包文件超出大小限制".into());
                }
                digest.update(&chunk[..count]);
                output
                    .write_all(&chunk[..count])
                    .map_err(|_| "字体包文件写入失败")?;
                if last_tick.elapsed() >= Duration::from_millis(120)
                    || downloaded == pack.size_bytes
                {
                    self.update_progress(pack.os, "downloading", downloaded, total);
                    last_tick = Instant::now();
                }
            }
            output.flush().map_err(|_| "字体包文件写入失败")?;
            let actual_sha = format!("{:x}", digest.finalize());
            if downloaded != pack.size_bytes || actual_sha != pack.sha256 {
                return Err("字体包大小或 SHA-256 校验失败".into());
            }

            check_cancel()?;
            self.update_progress(pack.os, "extracting", downloaded, None);
            let target_staging = staging.join("pack");
            let fonts_staging = target_staging.join("fonts");
            fs::create_dir_all(&fonts_staging).map_err(|_| "无法准备字体解压目录")?;

            let mut zip =
                zip::ZipArchive::new(File::open(&archive_path).map_err(|_| "无法读取字体压缩包")?)
                    .map_err(|_| "字体压缩包无效")?;
            let mut unpacked = 0_u64;
            let mut names = HashSet::new();
            let mut extracted_files = 0_usize;
            for index in 0..zip.len() {
                check_cancel()?;
                let entry = zip.by_index(index).map_err(|_| "字体压缩包条目损坏")?;
                if entry.is_dir() {
                    continue;
                }
                if let Some(mode) = entry.unix_mode() {
                    let kind = mode & 0o170000;
                    if kind == 0o120000 || (kind != 0 && kind != 0o100000) {
                        return Err("字体压缩包包含不支持的文件类型".into());
                    }
                }
                let relative = Path::new(entry.name());
                let mut components = relative.components();
                let Some(Component::Normal(file_name)) = components.next() else {
                    return Err("字体压缩包路径结构无效".into());
                };
                if components.next().is_some() {
                    return Err("字体压缩包包含嵌套路径".into());
                }
                let file_name = file_name.to_os_string();
                if !names.insert(file_name.clone()) {
                    return Err("字体压缩包包含重复文件".into());
                }
                let size = entry.size();
                unpacked = unpacked
                    .checked_add(size)
                    .filter(|n| *n <= MAX_PACK_UNPACKED)
                    .ok_or("字体解压内容超出大小限制")?;
                let out_path = fonts_staging.join(&file_name);
                let mut out_file = File::create(&out_path).map_err(|_| "无法写入字体文件")?;
                let copied = std::io::copy(&mut entry.take(size + 1), &mut out_file)
                    .map_err(|_| "字体文件解压失败")?;
                if copied != size {
                    return Err("字体文件解压大小不一致".into());
                }
                extracted_files += 1;
            }

            check_cancel()?;
            self.update_progress(pack.os, "verifying", downloaded, None);
            if extracted_files != pack.file_count {
                return Err(format!(
                    "字体包解压文件数量不匹配（预期 {}，实际 {}）",
                    pack.file_count, extracted_files
                ));
            }
            let mut stamp = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(target_staging.join(STAMP_FILE))
                .map_err(|_| "无法写入字体包校验标记")?;
            stamp
                .write_all(pack.sha256.as_bytes())
                .map_err(|_| "无法写入字体包校验标记")?;
            stamp.sync_all().map_err(|_| "无法同步字体包校验标记")?;

            let final_dir = self.pack_dir(pack);
            if final_dir.exists() {
                if self.is_installed(pack) {
                    return Ok(self.fonts_dir(pack));
                }
                let _ = fs::remove_dir_all(&final_dir);
            }
            fs::rename(&target_staging, &final_dir).map_err(|_| "无法提交字体包安装")?;
            Ok(self.fonts_dir(pack))
        })();

        if staging.exists() {
            let _ = fs::remove_dir_all(&staging);
        }
        result
    }

    pub fn remove(&self, os: &str) -> Result<(), String> {
        let pack = pack_for_os(os)?;
        {
            let states = self.states.lock().map_err(|_| "字体包状态不可用")?;
            if states.get(pack.os).is_some_and(|s| s.job.active()) {
                return Err("该字体包正在下载，请稍后再试".into());
            }
        }
        let dir = self.pack_dir(pack);
        if !dir.exists() {
            return Ok(());
        }
        let root = self.root.canonicalize().map_err(|_| "字体包目录不可用")?;
        if dir
            .canonicalize()
            .ok()
            .and_then(|path| path.parent().map(Path::to_path_buf))
            != Some(root)
        {
            return Err("字体包路径异常，已阻止删除".into());
        }
        fs::remove_dir_all(dir).map_err(|_| "无法删除字体包，请确认 Firefox 窗口已关闭".into())
    }
}

#[tauri::command]
pub async fn aliasmode_font_pack_status(
    fonts: State<'_, Arc<AliasModeFontPackService>>,
) -> Result<AliasFontPackStatus, String> {
    let fonts = Arc::clone(&fonts);
    tauri::async_runtime::spawn_blocking(move || fonts.status())
        .await
        .map_err(|_| "字体包状态读取中断".to_string())?
}

#[tauri::command]
pub async fn aliasmode_font_pack_download(
    windows: State<'_, Arc<WindowService>>,
    fonts: State<'_, Arc<AliasModeFontPackService>>,
    os: String,
) -> Result<(), String> {
    let windows = Arc::clone(&windows);
    let fonts = Arc::clone(&fonts);
    let runner = Arc::clone(&fonts);
    let run_os = os.clone();
    tauri::async_runtime::spawn_blocking(move || {
        windows
            .require_laboratory_license()
            .map_err(|error| error.message)?;
        fonts.request_download(&os).map(|_| ())
    })
    .await
    .map_err(|_| "字体包下载任务中断".to_string())??;
    std::mem::drop(tauri::async_runtime::spawn_blocking(move || {
        runner.run_download(&run_os)
    }));
    Ok(())
}

#[tauri::command]
pub async fn aliasmode_font_pack_ensure(
    windows: State<'_, Arc<WindowService>>,
    fonts: State<'_, Arc<AliasModeFontPackService>>,
    os: String,
) -> Result<String, String> {
    let windows = Arc::clone(&windows);
    let fonts = Arc::clone(&fonts);
    tauri::async_runtime::spawn_blocking(move || {
        windows
            .require_laboratory_license()
            .map_err(|error| error.message)?;
        fonts
            .ensure_installed_foreground(&os)
            .map(|path| path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|_| "字体包准备任务中断".to_string())?
}

#[tauri::command]
pub async fn aliasmode_font_pack_cancel(
    fonts: State<'_, Arc<AliasModeFontPackService>>,
    os: String,
) -> Result<(), String> {
    fonts.cancel_download(&os)
}

#[tauri::command]
pub async fn aliasmode_font_pack_delete(
    windows: State<'_, Arc<WindowService>>,
    fonts: State<'_, Arc<AliasModeFontPackService>>,
    os: String,
) -> Result<(), String> {
    let windows = Arc::clone(&windows);
    let fonts = Arc::clone(&fonts);
    tauri::async_runtime::spawn_blocking(move || {
        windows
            .require_laboratory_license()
            .map_err(|error| error.message)?;
        fonts.remove(&os)
    })
    .await
    .map_err(|_| "字体包删除任务中断".to_string())?
}

#[cfg(test)]
mod tests {
    use super::{AliasModeFontPackService, host_os, pack_for_os, required_pack_for_persona};

    #[test]
    fn resolves_pinned_packs_and_skips_host_os() {
        let host = host_os();
        assert!(required_pack_for_persona("host").is_none());
        assert!(required_pack_for_persona(host).is_none());
        let other = if host == "windows" {
            "macos"
        } else {
            "windows"
        };
        let needed = required_pack_for_persona(other).expect("cross-OS pack expected");
        assert_eq!(needed.os, other);
        assert!(needed.url().ends_with(".zip"));
        assert!(pack_for_os("unknown").is_err());
    }

    #[test]
    fn reports_uninstalled_packs_in_empty_root() {
        let dir = tempfile::tempdir().unwrap();
        let service = AliasModeFontPackService::new(dir.path().to_path_buf(), None);
        let status = service.status().unwrap();
        assert_eq!(status.packs.len(), 3);
        assert!(status.packs.iter().all(|pack| !pack.installed));
        assert!(service.fonts_dir_if_installed("windows").is_none());
    }
}
