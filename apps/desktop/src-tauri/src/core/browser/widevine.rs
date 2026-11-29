//! Widevine CDM provisioning through Chrome's component updater protocol.
//!
//! A signed package is kept in one Raccoon-owned cache. Only verified CRX3
//! packages populate the shared cache; unverified profile directories are never
//! harvested across profiles. Google's update service is consulted only when
//! the cache is stale; a missing CDM waits at most 5 seconds, while a cached
//! CDM refreshes in the background. A failed update still records a check
//! timestamp and never blocks a browser launch.

use anyhow::{Context, Result, anyhow, bail};
use ring::signature::{self, UnparsedPublicKey, VerificationAlgorithm};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};

/// SHA-256 of Widevine's signing key, spelled a..p as Chrome does.
pub(crate) const WIDEVINE_ID: &str = "oimompecagnajdejgnnjijobebaeigek";
const UPDATE_URL: &str = "https://update.googleapis.com/service/update2/json";
const MAX_PACKAGE: u64 = 64 << 20;
const MAX_FILES: usize = 64;
const RECHECK: Duration = Duration::from_secs(5 * 3600);
const FIRST_WAIT: Duration = Duration::from_secs(5);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(4);
const BACKGROUND_TIMEOUT: Duration = Duration::from_secs(180);
const MAX_HEADER: usize = 1 << 20;
const SIGNATURE_CONTEXT: &[u8] = b"CRX3 SignedData\x00";
/// ZIP end-of-directory markers must not be hidden inside a CRX header.
const ZIP_TOKENS: [&[u8]; 3] = [b"PK\x05\x06", b"PK\x06\x07", b"PK\x06\x06"];

static UPDATE_IN_FLIGHT: AtomicBool = AtomicBool::new(false);
static CACHE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn cache_lock() -> &'static Mutex<()> {
    CACHE_LOCK.get_or_init(|| Mutex::new(()))
}

/// `<v2>/widevine-cdm`, beside `profiles/` rather than inside one Profile.
fn cache_dir(provider_root: &Path) -> PathBuf {
    provider_root
        .parent()
        .unwrap_or(provider_root)
        .join("widevine-cdm")
}

fn stamp_path(cache: &Path) -> PathBuf {
    cache.with_extension("checked")
}

fn checked_recently(cache: &Path) -> bool {
    fs::metadata(stamp_path(cache))
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|modified| SystemTime::now().duration_since(modified).ok())
        .is_some_and(|age| age < RECHECK)
}

fn mark_checked(cache: &Path) {
    if let Some(parent) = stamp_path(cache).parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(stamp_path(cache), b"");
}

/// Called before a ShardBrowser process is spawned. It never returns an error
/// to the launch path: no Widevine is worse than losing the Profile itself.
pub(crate) fn prepare_for_launch(
    provider_root: &Path,
    profile_dir: &Path,
    chrome: &str,
    proxy: Option<&str>,
) {
    let cache = cache_dir(provider_root);
    // A background refresh owns the cache lock for its network call. A launch
    // must not wait on it: the SDK still seeds the pinned engine's CDM.
    let Ok(_guard) = cache_lock().try_lock() else {
        return;
    };
    let have = cdm_version(&cache);
    if let Err(error) = install_into_profile(&cache, profile_dir) {
        eprintln!("[raccoon] Widevine profile install skipped: {error:#}");
    }
    let recent = checked_recently(&cache);
    if recent {
        return;
    }
    if cfg!(test) {
        return;
    }
    if have.is_some() {
        if UPDATE_IN_FLIGHT.swap(true, Ordering::AcqRel) {
            return;
        }
        let cache = cache.clone();
        let chrome = chrome.to_string();
        let proxy = proxy.map(str::to_owned);
        std::thread::spawn(move || {
            if let Ok(_guard) = cache_lock().lock() {
                let have = cdm_version(&cache);
                if !checked_recently(&cache) {
                    if let Err(error) = update_cache(
                        &cache,
                        &chrome,
                        proxy.as_deref(),
                        have.as_deref(),
                        BACKGROUND_TIMEOUT,
                    ) {
                        mark_checked(&cache);
                        eprintln!("[raccoon] Widevine background update failed: {error:#}");
                    }
                }
            }
            UPDATE_IN_FLIGHT.store(false, Ordering::Release);
        });
        return;
    }
    match update_cache(&cache, chrome, proxy, None, FIRST_WAIT) {
        Ok(Some(version)) => {
            eprintln!("[raccoon] Widevine {version} downloaded from Google");
            if let Err(error) = install_into_profile(&cache, profile_dir) {
                eprintln!("[raccoon] Widevine first install skipped: {error:#}");
            }
        }
        Ok(None) => {}
        Err(error) => {
            mark_checked(&cache);
            eprintln!("[raccoon] Widevine update skipped: {error:#}");
        }
    }
}

fn valid_cdm_version(version: &str) -> bool {
    !version.is_empty()
        && version
            .bytes()
            .all(|byte| byte.is_ascii_digit() || byte == b'.')
        && version.split('.').all(|part| !part.is_empty())
}

fn version_key(version: &str) -> Vec<u64> {
    version
        .split('.')
        .map(|part| part.parse().unwrap_or(0))
        .collect()
}

fn newer(left: &str, right: &str) -> bool {
    version_key(left) > version_key(right)
}

fn cdm_version(dir: &Path) -> Option<String> {
    let bytes = fs::read(dir.join("manifest.json")).ok()?;
    let manifest: Value = serde_json::from_slice(&bytes).ok()?;
    let version = manifest.get("version")?.as_str()?;
    valid_cdm_version(version).then(|| version.to_string())
}

fn versioned_cdm(dir: &Path) -> Option<(String, PathBuf)> {
    if !dir.is_dir() {
        return None;
    }
    let name = dir.file_name()?.to_str()?;
    if !valid_cdm_version(name) {
        return None;
    }
    let version = cdm_version(dir)?;
    (version == name).then(|| (version, dir.to_path_buf()))
}

fn newest_versioned_cdm(root: &Path) -> Option<(String, PathBuf)> {
    let mut newest: Option<(String, PathBuf)> = None;
    for entry in fs::read_dir(root).ok()?.flatten() {
        let Some((version, dir)) = versioned_cdm(&entry.path()) else {
            continue;
        };
        if newest
            .as_ref()
            .is_none_or(|(best, _)| newer(&version, best))
        {
            newest = Some((version, dir));
        }
    }
    newest
}

fn install_into_profile(cache: &Path, profile_dir: &Path) -> Result<()> {
    let Some(version) = cdm_version(cache) else {
        return Ok(());
    };
    let root = profile_dir.join("WidevineCdm");
    if let Some((installed, path)) = newest_versioned_cdm(&root)
        && !newer(&version, &installed)
    {
        return write_hint(&root, &path);
    }
    fs::create_dir_all(&root)?;
    remove_flat_cdm(&root)?;
    let destination = root.join(&version);
    if destination.exists() {
        fs::remove_dir_all(&destination)?;
    }
    let staging = root.join(format!(
        ".{version}.incoming-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let copied = copy_dir_recursive(cache, &staging).and_then(|()| {
        if cdm_version(&staging).as_deref() != Some(version.as_str()) {
            bail!("staged CDM manifest does not name {version}");
        }
        fs::rename(&staging, &destination)?;
        Ok(())
    });
    if let Err(error) = copied {
        let _ = fs::remove_dir_all(&staging);
        return Err(error);
    }
    write_hint(&root, &destination)?;
    eprintln!(
        "[raccoon] Widevine {version} installed into {}",
        profile_dir.display()
    );
    Ok(())
}

fn remove_flat_cdm(root: &Path) -> Result<()> {
    for name in ["manifest.json", "LICENSE", "_platform_specific"] {
        let path = root.join(name);
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            continue;
        };
        if metadata.is_dir() && !metadata.file_type().is_symlink() {
            fs::remove_dir_all(path)?;
        } else {
            fs::remove_file(path)?;
        }
    }
    Ok(())
}

fn write_hint(root: &Path, versioned: &Path) -> Result<()> {
    fs::create_dir_all(root)?;
    let hint = root.join("latest-component-updated-widevine-cdm");
    let body = json!({ "Path": versioned.to_string_lossy() }).to_string();
    if fs::read_to_string(&hint).ok().as_deref() != Some(body.as_str()) {
        fs::write(hint, body)?;
    }
    Ok(())
}

fn publish_staging(staging: &Path, cache: &Path) -> Result<()> {
    let Some(version) = cdm_version(staging) else {
        let _ = fs::remove_dir_all(staging);
        bail!("downloaded CDM has no valid manifest version");
    };
    if let Some(current) = cdm_version(cache)
        && !newer(&version, &current)
    {
        let _ = fs::remove_dir_all(staging);
        return Ok(());
    }
    let previous = cache.with_extension("previous");
    let _ = fs::remove_dir_all(&previous);
    let had_cache = cache.exists();
    if had_cache {
        fs::rename(cache, &previous)
            .with_context(|| format!("set aside Widevine cache {}", cache.display()))?;
    }
    if let Err(error) = fs::rename(staging, cache) {
        if had_cache {
            let _ = fs::rename(&previous, cache);
        }
        return Err(error).with_context(|| {
            format!(
                "publish Widevine cache {} -> {}",
                staging.display(),
                cache.display()
            )
        });
    }
    let _ = fs::remove_dir_all(previous);
    Ok(())
}

fn copy_dir_recursive(source: &Path, destination: &Path) -> Result<()> {
    fs::create_dir_all(destination)?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let from = entry.path();
        let to = destination.join(entry.file_name());
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            bail!("Widevine package contains a symbolic link");
        }
        if kind.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else if kind.is_file() {
            fs::copy(from, to)?;
        } else {
            bail!("Widevine package contains an unsupported file");
        }
    }
    Ok(())
}

fn update_cache(
    cache: &Path,
    chrome: &str,
    proxy: Option<&str>,
    have: Option<&str>,
    timeout: Duration,
) -> Result<Option<String>> {
    let client = client(proxy, chrome, timeout)?;
    let request = request_body(chrome, have, have.is_some())?;
    let response = client
        .post(UPDATE_URL)
        .header("Content-Type", "application/json")
        .header("X-Goog-Update-AppId", WIDEVINE_ID)
        .header(
            "X-Goog-Update-Interactivity",
            if have.is_some() { "bg" } else { "fg" },
        )
        .header("X-Goog-Update-Updater", format!("chrome-{chrome}"))
        .body(request.to_string())
        .send()
        .context("Google's component update service could not be reached")?;
    if !response.status().is_success() {
        bail!(
            "Google component update answered HTTP {}",
            response.status()
        );
    }
    let text = response.text()?;
    let Some(offer) = parse_offer(&text)? else {
        mark_checked(cache);
        return Ok(None);
    };
    if offer.size > MAX_PACKAGE {
        bail!(
            "offered Widevine package is larger than {} MB",
            MAX_PACKAGE >> 20
        );
    }
    if let Some(current) = have
        && !newer(&offer.version, current)
    {
        mark_checked(cache);
        return Ok(None);
    }
    let mut last = None;
    for url in &offer.urls {
        match download_and_install(&client, url, &offer, cache) {
            Ok(()) => {
                mark_checked(cache);
                return Ok(Some(offer.version));
            }
            Err(error) => last = Some(error),
        }
    }
    Err(last.unwrap_or_else(|| anyhow!("no Widevine download worked")))
}

fn client(
    proxy: Option<&str>,
    chrome: &str,
    timeout: Duration,
) -> Result<reqwest::blocking::Client> {
    let major = chrome.split('.').next().unwrap_or("158");
    let mut builder = reqwest::blocking::Client::builder()
        .no_proxy()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(timeout)
        .user_agent(format!("Mozilla/5.0 Chrome/{major}.0.0.0"));
    if let Some(proxy) = proxy.filter(|proxy| !proxy.trim().is_empty()) {
        builder = builder.proxy(reqwest::Proxy::all(proxy)?);
    }
    Ok(builder.build()?)
}

fn request_body(chrome: &str, have: Option<&str>, background: bool) -> Result<Value> {
    if chrome.trim().is_empty() {
        bail!("browser version is missing");
    }
    let (os, platform, arch, os_arch) = platform();
    let id = || format!("{{{}}}", uuid::Uuid::new_v4());
    Ok(json!({ "request": {
        "@os": os,
        "@updater": "chrome",
        "acceptformat": "crx3,download,puff,run,xz,zucc",
        "apps": [{
            "appid": WIDEVINE_ID,
            "enabled": true,
            "installsource": if background { "" } else { "ondemand" },
            "ping": { "r": -2 },
            "updatecheck": {},
            "version": have.unwrap_or("0.0.0.0"),
        }],
        "arch": arch,
        "dedup": "cr",
        "ismachine": false,
        "os": { "arch": os_arch, "platform": platform, "version": os_release() },
        "prodchannel": "stable",
        "prodversion": chrome,
        "protocol": "4.0",
        "requestid": id(),
        "sessionid": id(),
        "updaterchannel": "stable",
        "updaterversion": chrome,
    }}))
}

fn platform() -> (&'static str, &'static str, &'static str, &'static str) {
    let arm = cfg!(target_arch = "aarch64");
    if cfg!(target_os = "macos") {
        (
            "mac",
            "Mac OS X",
            if arm { "arm64" } else { "x64" },
            if arm { "arm64" } else { "x86_64" },
        )
    } else if cfg!(windows) {
        (
            "win",
            "Windows",
            if arm { "arm64" } else { "x64" },
            if arm { "arm64" } else { "x86_64" },
        )
    } else {
        (
            "linux",
            "Linux",
            if arm { "arm64" } else { "x64" },
            if arm { "aarch64" } else { "x86_64" },
        )
    }
}

#[cfg(target_os = "macos")]
fn os_release() -> String {
    std::process::Command::new("sw_vers")
        .arg("-productVersion")
        .output()
        .ok()
        .filter(|output| output.status.success())
        .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
        .filter(|version| !version.is_empty())
        .map(|version| {
            if version.matches('.').count() == 1 {
                format!("{version}.0")
            } else {
                version
            }
        })
        .unwrap_or_else(|| "15.0".into())
}

#[cfg(target_os = "linux")]
fn os_release() -> String {
    fs::read_to_string("/proc/sys/kernel/osrelease")
        .ok()
        .and_then(|release| {
            release
                .split(|character: char| !(character.is_ascii_digit() || character == '.'))
                .find(|part| !part.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "6.0.0".into())
}

#[cfg(windows)]
fn os_release() -> String {
    use windows_sys::Win32::System::Registry::{
        HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RRF_RT_REG_SZ, RRF_SUBKEY_WOW6464KEY, RegGetValueW,
    };
    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }
    let key = wide(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
    let dword = |name: &str| -> Option<u32> {
        let name = wide(name);
        let mut value = 0u32;
        let mut size = 4u32;
        let status = unsafe {
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                key.as_ptr(),
                name.as_ptr(),
                RRF_RT_REG_DWORD | RRF_SUBKEY_WOW6464KEY,
                std::ptr::null_mut(),
                (&mut value as *mut u32).cast(),
                &mut size,
            )
        };
        (status == 0).then_some(value)
    };
    let build = {
        let name = wide("CurrentBuildNumber");
        let mut buffer = [0u16; 32];
        let mut size = std::mem::size_of_val(&buffer) as u32;
        let status = unsafe {
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                key.as_ptr(),
                name.as_ptr(),
                RRF_RT_REG_SZ | RRF_SUBKEY_WOW6464KEY,
                std::ptr::null_mut(),
                buffer.as_mut_ptr().cast(),
                &mut size,
            )
        };
        let length = (size as usize / 2).min(buffer.len());
        (status == 0)
            .then(|| String::from_utf16_lossy(&buffer[..length]))
            .map(|value| value.trim_end_matches('\0').to_string())
    };
    format!(
        "{}.{}.{}.{}",
        dword("CurrentMajorVersionNumber").unwrap_or(10),
        dword("CurrentMinorVersionNumber").unwrap_or(0),
        build.unwrap_or_else(|| "19045".into()),
        dword("UBR").unwrap_or(0)
    )
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn os_release() -> String {
    "0.0.0".into()
}

#[derive(Debug, Clone, PartialEq)]
struct Offer {
    version: String,
    urls: Vec<String>,
    sha256: String,
    size: u64,
}

fn parse_offer(text: &str) -> Result<Option<Offer>> {
    let body: Value = serde_json::from_str(text.trim_start_matches(")]}'").trim())
        .context("Google component update answer is not JSON")?;
    let app = &body["response"]["apps"][0];
    let check = &app["updatecheck"];
    match check["status"].as_str() {
        Some("ok") => {}
        Some("noupdate") => return Ok(None),
        other => bail!(
            "Google component update answered {}",
            other
                .or_else(|| app["status"].as_str())
                .unwrap_or("nothing")
        ),
    }
    let version = check["nextversion"]
        .as_str()
        .filter(|version| valid_cdm_version(version))
        .context("offer has no valid CDM version")?
        .to_string();
    let operations = check["pipelines"][0]["operations"]
        .as_array()
        .context("offer has no pipeline operations")?;
    let download = operations
        .iter()
        .find(|operation| operation["type"] == "download")
        .context("offer has no download operation")?;
    let urls: Vec<String> = download["urls"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|url| url["url"].as_str())
        .filter(|url| url.starts_with("https://"))
        .map(str::to_string)
        .collect();
    if urls.is_empty() {
        bail!("offer has no HTTPS download");
    }
    let sha256 = download["out"]["sha256"]
        .as_str()
        .filter(|hash| hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .context("offer has no valid SHA-256")?
        .to_string();
    let size = download["size"].as_u64().context("offer has no size")?;
    Ok(Some(Offer {
        version,
        urls,
        sha256,
        size,
    }))
}

fn download_and_install(
    client: &reqwest::blocking::Client,
    url: &str,
    offer: &Offer,
    cache: &Path,
) -> Result<()> {
    let mut response = client.get(url).send()?;
    if !response.status().is_success() {
        bail!("HTTP {} from {url}", response.status());
    }
    let mut bytes = Vec::new();
    response
        .by_ref()
        .take(MAX_PACKAGE + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_PACKAGE {
        bail!("Widevine download is larger than the package limit");
    }
    let archive_offset = verify_crx3(&bytes, offer, WIDEVINE_ID)?;
    let staging = cache.with_extension("incoming");
    let _ = fs::remove_dir_all(&staging);
    let result = (|| {
        unzip_within(&bytes[archive_offset..], &staging)?;
        if cdm_version(&staging).as_deref() != Some(offer.version.as_str()) {
            bail!("package manifest does not name the offered version");
        }
        publish_staging(&staging, cache)
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&staging);
    }
    result
}

fn unzip_within(archive: &[u8], destination: &Path) -> Result<()> {
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(archive))
        .context("Widevine CRX payload is not a zip")?;
    if zip.len() > MAX_FILES {
        bail!("Widevine package has more than {MAX_FILES} files");
    }
    let declared = (0..zip.len())
        .filter_map(|index| zip.by_index_raw(index).ok().map(|entry| entry.size()))
        .fold(0u64, u64::saturating_add);
    if declared > MAX_PACKAGE {
        bail!("Widevine package expands beyond the package limit");
    }
    fs::create_dir_all(destination)?;
    let mut total = 0u64;
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index)?;
        let Some(relative) = entry.enclosed_name() else {
            continue;
        };
        if let Some(mode) = entry.unix_mode() {
            let kind = mode & 0o170000;
            if kind != 0 && kind != 0o100000 && kind != 0o040000 {
                bail!("Widevine package contains a symlink or special file");
            }
        }
        let output = destination.join(relative);
        if entry.is_dir() {
            fs::create_dir_all(output)?;
            continue;
        }
        if let Some(parent) = output.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut file =
            fs::File::create(&output).with_context(|| format!("create {}", output.display()))?;
        total = total.saturating_add(std::io::copy(
            &mut entry.by_ref().take(MAX_PACKAGE - total + 1),
            &mut file,
        )?);
        if total > MAX_PACKAGE {
            bail!("Widevine package expands beyond the package limit");
        }
    }
    Ok(())
}

/// Checks the size and hash from Google's offer, then CRX3's signatures and
/// signing id. Returns where the zip payload starts.
fn verify_crx3(bytes: &[u8], offer: &Offer, expected_id: &str) -> Result<usize> {
    if bytes.len() as u64 != offer.size {
        bail!(
            "Widevine package is {} bytes, Google offered {}",
            bytes.len(),
            offer.size
        );
    }
    let digest: [u8; 32] = Sha256::digest(bytes).into();
    let actual = digest
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    if !actual.eq_ignore_ascii_case(&offer.sha256) {
        bail!("Widevine package SHA-256 does not match Google's offer");
    }
    if bytes.len() < 12 || &bytes[..4] != b"Cr24" || bytes[4..8] != 3u32.to_le_bytes() {
        bail!("Widevine download is not a CRX3 package");
    }
    let header_size = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
    if header_size > MAX_HEADER || bytes.len() - 12 < header_size {
        bail!("Widevine CRX3 header size is invalid");
    }
    let header = &bytes[12..12 + header_size];
    let archive_offset = 12 + header_size;
    if ZIP_TOKENS
        .iter()
        .any(|token| header.windows(token.len()).any(|window| window == *token))
    {
        bail!("Widevine CRX3 header contains a ZIP marker");
    }
    let (mut proofs, mut signed) = (Vec::new(), &[][..]);
    for (field, data) in protobuf_fields(header).context("CRX3 header is malformed")? {
        match field {
            2 | 3 => {
                let (mut key, mut signature_bytes) = (&[][..], &[][..]);
                for (inner, value) in protobuf_fields(data).context("CRX3 proof is malformed")? {
                    match inner {
                        1 => key = value,
                        2 => signature_bytes = value,
                        _ => {}
                    }
                }
                proofs.push((field == 2, key, signature_bytes));
            }
            10000 => signed = data,
            _ => {}
        }
    }
    let declared = protobuf_fields(signed)
        .context("CRX3 signed header is malformed")?
        .into_iter()
        .find_map(|(field, value)| (field == 1 && value.len() == 16).then_some(value))
        .map(id_from_hash);
    let Some(declared) = declared else {
        bail!("CRX3 package does not declare its extension id");
    };
    if declared != expected_id {
        bail!("CRX3 package is {declared}, not {expected_id}");
    }
    let mut developer = false;
    let mut checks = Vec::new();
    for (rsa, key, signature_bytes) in proofs {
        if id_from_key(key) == declared {
            developer = true;
        }
        let (algorithm, raw) = spki(key, rsa).context("CRX3 proof key is invalid")?;
        checks.push((algorithm, raw, signature_bytes));
    }
    if !developer {
        bail!("CRX3 package has no proof for Widevine's signing key");
    }
    let archive = &bytes[archive_offset..];
    let mut message =
        Vec::with_capacity(SIGNATURE_CONTEXT.len() + 4 + signed.len() + archive.len());
    message.extend_from_slice(SIGNATURE_CONTEXT);
    message.extend_from_slice(&(signed.len() as u32).to_le_bytes());
    message.extend_from_slice(signed);
    message.extend_from_slice(archive);
    for (algorithm, raw, signature_bytes) in checks {
        UnparsedPublicKey::new(algorithm, raw)
            .verify(&message, signature_bytes)
            .map_err(|_| anyhow!("CRX3 signature does not match its contents"))?;
    }
    Ok(archive_offset)
}

fn protobuf_fields(mut bytes: &[u8]) -> Option<Vec<(u64, &[u8])>> {
    fn varint(bytes: &mut &[u8]) -> Option<u64> {
        let mut value = 0u64;
        for shift in (0..64).step_by(7) {
            let (&byte, rest) = bytes.split_first()?;
            *bytes = rest;
            value |= u64::from(byte & 0x7f) << shift;
            if byte & 0x80 == 0 {
                return Some(value);
            }
        }
        None
    }
    let mut fields = Vec::new();
    while !bytes.is_empty() {
        let tag = varint(&mut bytes)?;
        if tag >> 3 == 0 {
            return None;
        }
        let skip = match tag & 7 {
            0 => {
                varint(&mut bytes)?;
                0
            }
            1 => 8,
            2 => {
                let length = usize::try_from(varint(&mut bytes)?).ok()?;
                fields.push((tag >> 3, bytes.get(..length)?));
                length
            }
            5 => 4,
            _ => return None,
        };
        bytes = bytes.get(skip..)?;
    }
    Some(fields)
}

fn id_from_hash(hash: &[u8]) -> String {
    hash.iter()
        .take(16)
        .flat_map(|byte| [byte >> 4, byte & 0x0f])
        .map(|nibble| char::from(b'a' + nibble))
        .collect()
}

fn id_from_key(key: &[u8]) -> String {
    id_from_hash(&Sha256::digest(key))
}

fn der(bytes: &[u8]) -> Option<(u8, &[u8], &[u8])> {
    let (&tag, bytes) = bytes.split_first()?;
    let (&first, mut bytes) = bytes.split_first()?;
    let length = if first < 0x80 {
        usize::from(first)
    } else {
        let count = usize::from(first & 0x7f);
        if count == 0 || count > 4 || *bytes.first()? == 0 {
            return None;
        }
        let mut length = 0usize;
        for &byte in bytes.get(..count)? {
            length = length << 8 | usize::from(byte);
        }
        bytes = &bytes[count..];
        if length < 0x80 {
            return None;
        }
        length
    };
    Some((tag, bytes.get(..length)?, &bytes[length..]))
}

const OID_RSA: &[u8] = &[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01];
const OID_EC: &[u8] = &[0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01];
const OID_P256: &[u8] = &[0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07];
const OID_P384: &[u8] = &[0x2b, 0x81, 0x04, 0x00, 0x22];

fn spki(key: &[u8], rsa: bool) -> Option<(&'static dyn VerificationAlgorithm, &[u8])> {
    let (0x30, body, []) = der(key)? else {
        return None;
    };
    let (0x30, algorithm, rest) = der(body)? else {
        return None;
    };
    let (0x03, bits, []) = der(rest)? else {
        return None;
    };
    let (0x06, oid, parameters) = der(algorithm)? else {
        return None;
    };
    let ([0], raw) = bits.split_at_checked(1)? else {
        return None;
    };
    match (rsa, oid) {
        (true, OID_RSA) if parameters == [0x05, 0x00] => Some((
            &signature::RSA_PKCS1_1024_8192_SHA256_FOR_LEGACY_USE_ONLY,
            raw,
        )),
        (false, OID_EC) => match der(parameters)? {
            (0x06, OID_P256, []) => Some((&signature::ECDSA_P256_SHA256_ASN1, raw)),
            (0x06, OID_P384, []) => Some((&signature::ECDSA_P384_SHA256_ASN1, raw)),
            _ => None,
        },
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::rand::SystemRandom;
    use ring::signature::{ECDSA_P256_SHA256_ASN1_SIGNING, EcdsaKeyPair, KeyPair};

    struct TestKey {
        pair: EcdsaKeyPair,
        spki: Vec<u8>,
    }

    impl TestKey {
        fn new() -> Self {
            let rng = SystemRandom::new();
            let pkcs8 =
                EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, &rng).unwrap();
            let pair =
                EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, pkcs8.as_ref(), &rng)
                    .unwrap();
            let mut spki = vec![
                0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06,
                0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
            ];
            spki.extend_from_slice(pair.public_key().as_ref());
            Self { pair, spki }
        }

        fn sign(&self, message: &[u8]) -> Vec<u8> {
            self.pair
                .sign(&SystemRandom::new(), message)
                .unwrap()
                .as_ref()
                .to_vec()
        }

        fn id(&self) -> String {
            id_from_key(&self.spki)
        }
    }

    fn field(number: u64, data: &[u8]) -> Vec<u8> {
        fn varint(mut value: u64, output: &mut Vec<u8>) {
            while value >= 0x80 {
                output.push((value as u8) | 0x80);
                value >>= 7;
            }
            output.push(value as u8);
        }
        let mut output = Vec::new();
        varint(number << 3 | 2, &mut output);
        varint(data.len() as u64, &mut output);
        output.extend_from_slice(data);
        output
    }

    fn signed_package(key: &TestKey, archive: &[u8], extra: &[u8]) -> Vec<u8> {
        let signed = field(1, &Sha256::digest(&key.spki)[..16]);
        let mut message = SIGNATURE_CONTEXT.to_vec();
        message.extend_from_slice(&(signed.len() as u32).to_le_bytes());
        message.extend_from_slice(&signed);
        message.extend_from_slice(archive);
        let proof = [field(1, &key.spki), field(2, &key.sign(&message))].concat();
        let mut header = field(3, &proof);
        header.extend_from_slice(extra);
        header.extend_from_slice(&field(10000, &signed));
        let mut package = b"Cr24".to_vec();
        package.extend_from_slice(&3u32.to_le_bytes());
        package.extend_from_slice(&(header.len() as u32).to_le_bytes());
        package.extend_from_slice(&header);
        package.extend_from_slice(archive);
        package
    }

    fn make_offer(bytes: &[u8]) -> Offer {
        Offer {
            version: "4.10.3112.0".into(),
            urls: vec!["https://example.test/a.crx3".into()],
            sha256: Sha256::digest(bytes)
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect(),
            size: bytes.len() as u64,
        }
    }

    #[test]
    fn shared_cache_lives_beside_the_shardbrowser_profiles() {
        assert_eq!(
            cache_dir(Path::new("/data/v2/shardbrowser")),
            Path::new("/data/v2/widevine-cdm")
        );
    }

    #[test]
    fn crx3_checks_identity_hash_size_and_signature() {
        let key = TestKey::new();
        let archive = b"PK\x03\x04fixture-payload";
        let bytes = signed_package(&key, archive, &[]);
        let offer = make_offer(&bytes);
        assert_eq!(
            verify_crx3(&bytes, &offer, &key.id()).unwrap(),
            bytes.len() - archive.len()
        );

        assert!(
            verify_crx3(&bytes, &offer, "anotherapplicationid")
                .unwrap_err()
                .to_string()
                .contains("not anotherapplicationid")
        );
        let wrong_hash = Offer {
            sha256: "0".repeat(64),
            ..offer.clone()
        };
        assert!(
            verify_crx3(&bytes, &wrong_hash, &key.id())
                .unwrap_err()
                .to_string()
                .contains("SHA-256")
        );
        let wrong_size = Offer {
            size: offer.size + 1,
            ..offer.clone()
        };
        assert!(
            verify_crx3(&bytes, &wrong_size, &key.id())
                .unwrap_err()
                .to_string()
                .contains("bytes")
        );

        let mut tampered = bytes;
        *tampered.last_mut().unwrap() ^= 1;
        assert!(
            verify_crx3(&tampered, &make_offer(&tampered), &key.id())
                .unwrap_err()
                .to_string()
                .contains("signature")
        );
    }

    #[test]
    fn crx3_header_cannot_hide_a_zip_marker() {
        let key = TestKey::new();
        for token in ZIP_TOKENS {
            let archive = b"PK\x03\x04fixture-payload";
            let bytes = signed_package(&key, archive, &field(7, token));
            assert!(
                verify_crx3(&bytes, &make_offer(&bytes), &key.id())
                    .unwrap_err()
                    .to_string()
                    .contains("ZIP marker")
            );
        }
    }

    #[test]
    fn offer_parser_reads_the_current_download_and_rejects_untrusted_urls() {
        let body = r#")]}'
{"response":{"apps":[{"status":"ok","updatecheck":{"status":"ok","nextversion":"4.10.3112.0","pipelines":[{"pipeline_id":"1:full","operations":[{"size":20423379,"type":"download","out":{"sha256":"6bf3"},"urls":[{"url":"http://example.test/a.crx3"},{"url":"https://example.test/a.crx3"}]},{"type":"crx3"}]}]}}]}}"#;
        assert!(parse_offer(body).is_err(), "invalid hash is refused");
        let hash = "6bf3".repeat(16);
        let body = body.replace("6bf3", &hash);
        assert_eq!(
            parse_offer(&body).unwrap(),
            Some(Offer {
                version: "4.10.3112.0".into(),
                urls: vec!["https://example.test/a.crx3".into()],
                sha256: hash,
                size: 20_423_379,
            })
        );
        assert_eq!(
            parse_offer(
                r#"{"response":{"apps":[{"status":"ok","updatecheck":{"status":"noupdate"}}]}}"#
            )
            .unwrap(),
            None
        );
    }

    #[test]
    fn version_order_is_numeric_not_lexical() {
        assert!(newer("4.10.3112.0", "4.9.9999.0"));
        assert!(newer("4.10.3200.0", "4.10.3112.0"));
        assert!(!newer("4.10.3112.0", "4.10.3112.0"));
    }

    #[test]
    fn higher_cached_cdm_is_not_downgraded_and_failed_checks_record_stamp() {
        let root = tempfile::tempdir().unwrap();
        let cache = root.path().join("widevine-cdm");
        let high = root.path().join("high");
        let low = root.path().join("low");
        fs::create_dir_all(&high).unwrap();
        fs::create_dir_all(&low).unwrap();
        fs::write(high.join("manifest.json"), r#"{"version":"4.10.3112.0"}"#).unwrap();
        fs::write(low.join("manifest.json"), r#"{"version":"4.9.9999.0"}"#).unwrap();

        publish_staging(&high, &cache).unwrap();
        publish_staging(&low, &cache).unwrap();
        assert_eq!(cdm_version(&cache).as_deref(), Some("4.10.3112.0"));

        let empty_cache = root.path().join("offline/widevine-cdm");
        assert!(!checked_recently(&empty_cache));
        mark_checked(&empty_cache);
        assert!(checked_recently(&empty_cache));
    }
}
