// Entry wrapping and preset enrichment follow ProxyShard/ShardBrowser (MIT),
// src-tauri/src/fingerprints.rs and lib.rs at 99e780e2e685e5b3b5357c5baee8796e10b3ce1e.
use crate::core::browser::connection_store::{BrowserConnection, ConnectionStore};
use crate::core::browser::provider::{
    BrowserError, BrowserProviderId, BrowserResult, SHARDBROWSER_CONNECTION_ID,
};
use crate::core::window_service::WindowService;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::ffi::OsString;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::SystemTime;
use tauri::State;

const MAX_CONFIG_BYTES: u64 = 4 * 1024 * 1024;
static CUSTOM_WRITES: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, PartialEq, Eq)]
struct DirFileStamp {
    name: OsString,
    is_file: bool,
    len: u64,
    modified: Option<SystemTime>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct DirStamp {
    path: PathBuf,
    exists: bool,
    files: Vec<DirFileStamp>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct LibraryCacheKey {
    dirs: Vec<DirStamp>,
}

struct CachedLibrary {
    key: LibraryCacheKey,
    entries: Vec<FingerprintEntry>,
}

static LIST_CACHE: OnceLock<Mutex<HashMap<String, CachedLibrary>>> = OnceLock::new();

fn invalidate_list_cache(connection_id: &str) {
    if let Some(lock) = LIST_CACHE.get()
        && let Ok(mut cache) = lock.lock()
    {
        cache.remove(connection_id);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FingerprintLibrarySummary {
    pub official_count: usize,
    pub kernel_count: usize,
    pub custom_count: usize,
    pub total_count: usize,
    pub phase: &'static str,
    pub error: Option<String>,
    pub etag: Option<String>,
    pub checked_at: Option<u64>,
}

#[derive(Clone, Serialize)]
pub struct FingerprintEntry {
    pub id: String,
    pub label: String,
    pub platform: String,
    pub chrome: String,
    pub gpu: String,
    pub tag_color: String,
    pub builtin: bool,
    pub payload: Value,
}

fn invalid() -> BrowserError {
    BrowserError::new("invalid_config", "指纹 JSON 结构或文件标识无效")
}

fn storage() -> BrowserError {
    BrowserError::new("storage_failed", "无法读写本机指纹库")
}

fn interrupted(_: impl std::fmt::Display) -> BrowserError {
    BrowserError::new("task_interrupted", "指纹库任务中断")
}

pub(crate) fn connection(service: &WindowService, id: &str) -> BrowserResult<BrowserConnection> {
    if id != SHARDBROWSER_CONNECTION_ID {
        return Err(BrowserError::new(
            "scope_mismatch",
            "指纹库需要 ShardBrowser 接入",
        ));
    }
    let connection = ConnectionStore::new(service.store.database_path())?.get(id)?;
    if connection.provider_id != BrowserProviderId::ShardBrowser || !connection.enabled {
        return Err(BrowserError::new("unavailable", "ShardBrowser 接入未启用"));
    }
    Ok(connection)
}

fn safe_id(id: &str) -> BrowserResult<()> {
    let first = id.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric);
    let device = id.split('.').next().unwrap_or("").to_ascii_uppercase();
    if !first
        || id.len() > 96
        || id.contains("..")
        || id.ends_with('.')
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        || ["CON", "PRN", "AUX", "NUL"].contains(&device.as_str())
        || (device.len() == 4
            && (device.starts_with("COM") || device.starts_with("LPT"))
            && device.as_bytes()[3].is_ascii_digit())
    {
        return Err(invalid());
    }
    Ok(())
}

fn custom_dir(service: &WindowService, connection_id: &str) -> BrowserResult<PathBuf> {
    connection(service, connection_id)?;
    let root = service
        .store
        .root()
        .parent()
        .ok_or_else(storage)?
        .join("shardbrowser-fingerprints");
    let dir = root.join(connection_id);
    for path in [&root, &dir] {
        match fs::symlink_metadata(path) {
            Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {}
            Ok(_) => return Err(storage()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                match fs::create_dir(path) {
                    Ok(()) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                    Err(_) => return Err(storage()),
                }
                let metadata = fs::symlink_metadata(path).map_err(|_| storage())?;
                if !metadata.is_dir() || metadata.file_type().is_symlink() {
                    return Err(storage());
                }
            }
            Err(_) => return Err(storage()),
        }
    }
    Ok(dir)
}

fn official_dir(service: &WindowService) -> PathBuf {
    service.shard.kernels.official_fingerprints_dir()
}

fn entry(id: String, payload: Value, builtin: bool) -> FingerprintEntry {
    let string = |path: &str| {
        payload
            .pointer(path)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned()
    };
    let platform = string("/navigator/platform");
    let tag_color = match platform.as_str() {
        "macOS" => "#8b5cf6",
        "Windows" => "#5dade2",
        "Linux" => "#4ade80",
        p if p.starts_with("Android") || p.starts_with("Linux arm") => "#fb923c",
        _ => "#a78bfa",
    }
    .to_owned();
    FingerprintEntry {
        label: payload
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or(&id)
            .to_owned(),
        chrome: string("/client_hints/brand_version"),
        gpu: string("/webgl/renderer"),
        id,
        platform,
        tag_color,
        builtin,
        payload,
    }
}

fn decoded_entry(id: String, mut value: Value, builtin: bool) -> BrowserResult<FingerprintEntry> {
    let wrapper =
        (value.get("id").is_some() && value.get("payload").is_some()).then(|| value.clone());
    if wrapper.is_some() {
        value = value["payload"].take();
    }
    shardx::validate_fingerprint_config_fields(&value).map_err(|_| invalid())?;
    let mut result = entry(id, value, builtin);
    if let Some(wrapper) = wrapper {
        for (key, target) in [
            ("label", &mut result.label),
            ("platform", &mut result.platform),
            ("chrome", &mut result.chrome),
            ("gpu", &mut result.gpu),
            ("tag_color", &mut result.tag_color),
        ] {
            if let Some(text) = wrapper.get(key).and_then(Value::as_str) {
                *target = text.to_owned();
            }
        }
    }
    Ok(result)
}

fn directory_stamp(dir: &Path) -> BrowserResult<(DirStamp, bool)> {
    let meta = match fs::symlink_metadata(dir) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok((
                DirStamp {
                    path: dir.to_path_buf(),
                    exists: false,
                    files: Vec::new(),
                },
                true,
            ));
        }
        Err(_) => return Err(storage()),
    };
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Err(storage());
    }
    let mut files = Vec::new();
    let mut cacheable = true;
    for item in fs::read_dir(dir).map_err(|_| storage())? {
        let item = item.map_err(|_| storage())?;
        let path = item.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let is_file = item.file_type().map_err(|_| storage())?.is_file();
        let meta = item.metadata().map_err(|_| storage())?;
        let modified = meta.modified().ok();
        if is_file && modified.is_none() {
            cacheable = false;
        }
        files.push(DirFileStamp {
            name: item.file_name(),
            is_file,
            len: meta.len(),
            modified,
        });
    }
    files.sort_by(|a, b| a.name.cmp(&b.name));
    Ok((
        DirStamp {
            path: dir.to_path_buf(),
            exists: true,
            files,
        },
        cacheable,
    ))
}

fn read_directory(
    dir: &Path,
    builtin: bool,
    entries: &mut BTreeMap<String, FingerprintEntry>,
) -> BrowserResult<()> {
    let meta = match fs::symlink_metadata(dir) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err(storage()),
    };
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Err(storage());
    }
    for item in fs::read_dir(dir).map_err(|_| storage())? {
        let item = item.map_err(|_| storage())?;
        let path = item.path();
        let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if path.extension().and_then(|s| s.to_str()) != Some("json") || safe_id(id).is_err() {
            continue;
        }
        if builtin && shardx::retired_template_successor(id).is_some() {
            continue;
        }
        // Higher-precedence directories (official -> kernels -> custom) win on
        // duplicate IDs; skip reading and parsing files that would be discarded.
        if entries.contains_key(id) {
            continue;
        }
        let meta = item.metadata().map_err(|_| storage())?;
        if !item.file_type().map_err(|_| storage())?.is_file() || meta.len() > MAX_CONFIG_BYTES {
            continue;
        }
        let Ok(body) = fs::read(&path) else { continue };
        if body.len() as u64 > MAX_CONFIG_BYTES {
            continue;
        }
        let Ok(payload) = serde_json::from_slice::<Value>(&body) else {
            continue;
        };
        let Ok(entry) = decoded_entry(id.to_owned(), payload, builtin) else {
            continue;
        };
        entries.entry(id.to_owned()).or_insert(entry);
    }
    Ok(())
}

fn read_single_entry(
    dir: &Path,
    id: &str,
    builtin: bool,
) -> BrowserResult<Option<FingerprintEntry>> {
    if builtin && shardx::retired_template_successor(id).is_some() {
        return Ok(None);
    }
    let dir_meta = match fs::symlink_metadata(dir) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(storage()),
    };
    if !dir_meta.is_dir() || dir_meta.file_type().is_symlink() {
        return Err(storage());
    }
    let path = dir.join(format!("{id}.json"));
    let meta = match fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(storage()),
    };
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > MAX_CONFIG_BYTES {
        return Ok(None);
    }
    let Ok(body) = fs::read(&path) else {
        return Ok(None);
    };
    if body.len() as u64 > MAX_CONFIG_BYTES {
        return Ok(None);
    }
    let Ok(payload) = serde_json::from_slice::<Value>(&body) else {
        return Ok(None);
    };
    Ok(decoded_entry(id.to_owned(), payload, builtin).ok())
}

fn find_entry_by_id(
    service: &WindowService,
    connection_id: &str,
    id: &str,
) -> BrowserResult<Option<FingerprintEntry>> {
    let official = official_dir(service);
    if let Some(entry) = read_single_entry(&official, id, true)? {
        return Ok(Some(entry));
    }
    if shardx::retired_template_successor(id).is_none() {
        let installed = service.shard.kernels.installed().map_err(|_| storage())?;
        for kernel in &installed {
            let dir = service
                .shard
                .kernels
                .kernel_fingerprints_dir(&kernel.version)
                .map_err(|_| storage())?;
            if let Some(entry) = read_single_entry(&dir, id, true)? {
                return Ok(Some(entry));
            }
        }
    }
    let custom = custom_dir(service, connection_id)?;
    read_single_entry(&custom, id, false)
}

fn find_entry(
    service: &WindowService,
    connection_id: &str,
    preset_id: &str,
) -> BrowserResult<FingerprintEntry> {
    connection(service, connection_id)?;
    safe_id(preset_id)?;
    if let Some(entry) = find_entry_by_id(service, connection_id, preset_id)? {
        return Ok(entry);
    }
    if let Some(resolved) = shardx::retired_template_successor(preset_id)
        && resolved != preset_id
        && let Some(entry) = find_entry_by_id(service, connection_id, resolved)?
    {
        return Ok(entry);
    }
    Err(BrowserError::new("not_found", "指纹不存在"))
}

pub(crate) fn list(
    service: &WindowService,
    connection_id: &str,
) -> BrowserResult<Vec<FingerprintEntry>> {
    connection(service, connection_id)?;
    let installed = service.shard.kernels.installed().map_err(|_| storage())?;
    list_with_installed(service, connection_id, &installed)
}

fn list_with_installed(
    service: &WindowService,
    connection_id: &str,
    installed: &[crate::core::shardbrowser_kernels::ShardKernel],
) -> BrowserResult<Vec<FingerprintEntry>> {
    let official = official_dir(service);
    let custom = custom_dir(service, connection_id)?;
    let mut sources = Vec::with_capacity(installed.len() + 2);
    sources.push((official, true));
    // Pinned runtimes only. Calling SDK list_profiles would install resources.
    for kernel in installed {
        let dir = service
            .shard
            .kernels
            .kernel_fingerprints_dir(&kernel.version)
            .map_err(|_| storage())?;
        sources.push((dir, true));
    }
    sources.push((custom, false));

    let mut stamps = Vec::with_capacity(sources.len());
    let mut cacheable = true;
    for (dir, _) in &sources {
        let (stamp, dir_cacheable) = directory_stamp(dir)?;
        cacheable &= dir_cacheable;
        stamps.push(stamp);
    }
    let key = LibraryCacheKey { dirs: stamps };
    if cacheable
        && let Ok(cache) = LIST_CACHE.get_or_init(|| Mutex::new(HashMap::new())).lock()
        && let Some(cached) = cache.get(connection_id)
        && cached.key == key
    {
        return Ok(cached.entries.clone());
    }

    let mut entries = BTreeMap::new();
    for (dir, builtin) in &sources {
        read_directory(dir, *builtin, &mut entries)?;
    }
    let result = sorted(entries);
    if cacheable && let Ok(mut cache) = LIST_CACHE.get_or_init(|| Mutex::new(HashMap::new())).lock()
    {
        cache.insert(
            connection_id.to_owned(),
            CachedLibrary {
                key,
                entries: result.clone(),
            },
        );
    }
    Ok(result)
}

fn read_kernel(
    service: &WindowService,
    version: &str,
    entries: &mut BTreeMap<String, FingerprintEntry>,
) -> BrowserResult<()> {
    let dir = service
        .shard
        .kernels
        .kernel_fingerprints_dir(version)
        .map_err(|_| storage())?;
    read_directory(&dir, true, entries)
}

pub(crate) fn list_for_kernel(
    service: &WindowService,
    connection_id: &str,
    version: &str,
) -> BrowserResult<Vec<FingerprintEntry>> {
    connection(service, connection_id)?;
    let installed = service.shard.kernels.installed().map_err(|_| storage())?;
    if !installed.iter().any(|item| item.version == version) {
        return Err(BrowserError::new(
            "unavailable",
            "所选 ShardBrowser 内核尚未安装",
        ));
    }
    let mut entries = BTreeMap::new();
    read_directory(&official_dir(service), true, &mut entries)?;
    read_kernel(service, version, &mut entries)?;
    read_directory(&custom_dir(service, connection_id)?, false, &mut entries)?;
    Ok(sorted(entries))
}

fn count_directory(dir: &Path, builtin: bool) -> BrowserResult<usize> {
    let _ = builtin;
    let meta = match fs::symlink_metadata(dir) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(_) => return Err(storage()),
    };
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Err(storage());
    }
    Ok(fs::read_dir(dir)
        .map_err(|_| storage())?
        .flatten()
        .filter(|entry| entry.path().extension().and_then(|ext| ext.to_str()) == Some("json"))
        .count())
}

pub(crate) fn summary(
    service: &WindowService,
    connection_id: &str,
) -> BrowserResult<FingerprintLibrarySummary> {
    connection(service, connection_id)?;
    let official_count = count_directory(&official_dir(service), true)?;
    let installed = service.shard.kernels.installed().map_err(|_| storage())?;
    let kernel_count = if let Some(kernel) = installed.first() {
        let mut entries = BTreeMap::new();
        read_kernel(service, &kernel.version, &mut entries)?;
        entries.len()
    } else {
        0
    };
    let custom_count = count_directory(&custom_dir(service, connection_id)?, false)?;
    // The effective library is deduplicated by template id: official entries
    // first, installed kernels second, then connection-scoped custom entries.
    // Counting the directories separately would report duplicates as if they
    // were additional devices.
    let total_count = list_with_installed(service, connection_id, &installed)?.len();
    let sync = service
        .shard
        .kernels
        .fingerprint_status()
        .map_err(|_| storage())?;
    Ok(FingerprintLibrarySummary {
        official_count,
        kernel_count,
        custom_count,
        total_count,
        phase: sync.phase,
        error: sync.error,
        etag: sync.etag,
        checked_at: sync.checked_at,
    })
}

fn platform_matches(value: &str, requested: &str) -> bool {
    let requested = requested.trim().to_ascii_lowercase();
    let value = value.to_ascii_lowercase();
    match requested.as_str() {
        "win" | "windows" => value.contains("windows"),
        "osx" | "mac" | "macos" | "darwin" => {
            value.contains("macos") || value.contains("mac os") || value.contains("osx")
        }
        "linux" => value.contains("linux"),
        "phone" | "mobile" | "android" => {
            value.contains("android") || value.contains("phone") || value.contains("mobile")
        }
        _ => false,
    }
}

/// Return a fresh, unsaved fingerprint in the same shape as the official
/// launcher. `preset` keeps the template source; `platform` narrows a random
/// pick when no preset is given.
pub(crate) fn generate(
    service: &WindowService,
    connection_id: &str,
    platform: Option<&str>,
    preset: Option<&str>,
) -> BrowserResult<Value> {
    generate_with_source(service, connection_id, platform, preset).map(|(_, config)| config)
}

fn pick_uniform<'a>(candidates: &[&'a FingerprintEntry]) -> Option<&'a FingerprintEntry> {
    use ring::rand::{SecureRandom, SystemRandom};
    match candidates {
        [] => None,
        [only] => Some(*only),
        many => {
            let mut bytes = [0u8; 8];
            let index = if SystemRandom::new().fill(&mut bytes).is_ok() {
                (u64::from_le_bytes(bytes) % (many.len() as u64)) as usize
            } else {
                0
            };
            many.get(index).copied()
        }
    }
}

fn platform_source<'a>(
    entries: &'a [FingerprintEntry],
    platform: Option<&str>,
) -> Option<&'a FingerprintEntry> {
    let host = if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    };
    let wanted = platform.unwrap_or(host);
    let mobile = matches!(
        wanted.to_ascii_lowercase().as_str(),
        "phone" | "mobile" | "android"
    );
    let tier_one: Vec<&FingerprintEntry> = entries
        .iter()
        .filter(|entry| platform_matches(&entry.platform, wanted))
        .filter(|entry| {
            let touch = entry
                .payload
                .pointer("/navigator/max_touch_points")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            if mobile { touch > 0 } else { touch == 0 }
        })
        .collect();
    if let Some(chosen) = pick_uniform(&tier_one) {
        return Some(chosen);
    }
    let tier_two: Vec<&FingerprintEntry> = entries
        .iter()
        .filter(|entry| platform_matches(&entry.platform, wanted))
        .collect();
    if let Some(chosen) = pick_uniform(&tier_two) {
        return Some(chosen);
    }
    // The official template fallback also uses the whole library when no
    // entry matches the requested OS.
    let tier_three: Vec<&FingerprintEntry> = entries.iter().collect();
    pick_uniform(&tier_three)
}

fn select_source<'a>(
    entries: &'a [FingerprintEntry],
    platform: Option<&str>,
    preset: Option<&str>,
    allow_source_fallback: bool,
) -> BrowserResult<&'a FingerprintEntry> {
    if let Some(id) = preset {
        let resolved = shardx::retired_template_successor(id).unwrap_or(id);
        if let Some(entry) = entries
            .iter()
            .find(|entry| entry.id == id || entry.id == resolved)
        {
            return Ok(entry);
        }
        if !allow_source_fallback {
            return Err(BrowserError::new("not_found", "指纹不存在"));
        }
    }
    platform_source(entries, platform)
        .ok_or_else(|| BrowserError::new("not_found", "指纹库中没有可用指纹"))
}

fn generate_selected(
    service: &WindowService,
    connection_id: &str,
    platform: Option<&str>,
    preset: Option<&str>,
    allow_source_fallback: bool,
) -> BrowserResult<(String, Value)> {
    let entries = list(service, connection_id)?;
    let selected = select_source(&entries, platform, preset, allow_source_fallback)?;
    let source_id = selected.id.clone();
    let mut config = selected.payload.clone();
    if !config.is_object() {
        return Err(invalid());
    }
    shardx::randomize_platform_version(&mut config);
    shardx::randomize_hardware(&mut config, Some(&selected.id));
    if let Some(object) = config.as_object_mut() {
        object.remove("_meta");
    }
    Ok((source_id, config))
}

/// Generate a fingerprint and retain the library entry it came from. The
/// source id is safe public metadata; the generated payload is the profile's
/// frozen identity and is never shared between two creations.
pub(crate) fn generate_with_source(
    service: &WindowService,
    connection_id: &str,
    platform: Option<&str>,
    preset: Option<&str>,
) -> BrowserResult<(String, Value)> {
    generate_selected(service, connection_id, platform, preset, false)
}

/// Template creation follows the official launcher: an unavailable library
/// source falls back to the template OS, then to the whole library.
pub(crate) fn generate_with_source_fallback(
    service: &WindowService,
    connection_id: &str,
    platform: Option<&str>,
    preset: Option<&str>,
) -> BrowserResult<(String, Value)> {
    generate_selected(service, connection_id, platform, preset, true)
}

fn sorted(entries: BTreeMap<String, FingerprintEntry>) -> Vec<FingerprintEntry> {
    let mut entries: Vec<_> = entries.into_values().collect();
    entries.sort_by(|a, b| a.label.cmp(&b.label).then_with(|| a.id.cmp(&b.id)));
    entries
}

fn import(
    service: &WindowService,
    connection_id: &str,
    json_text: &str,
    id_hint: Option<String>,
) -> BrowserResult<FingerprintEntry> {
    connection(service, connection_id)?;
    if json_text.len() as u64 > MAX_CONFIG_BYTES {
        return Err(invalid());
    }
    let payload: Value = serde_json::from_str(json_text).map_err(|_| invalid())?;
    decoded_entry("import".into(), payload.clone(), false)?;
    let hint = id_hint.filter(|id| !id.trim().is_empty());
    let base = match hint {
        Some(id) => {
            safe_id(&id)?;
            id
        }
        None => uuid::Uuid::new_v4().to_string(),
    };
    let _guard = CUSTOM_WRITES.lock().map_err(|_| storage())?;
    let entries = list(service, connection_id)?;
    let id = if entries.iter().any(|item| item.id == base) {
        format!("{}-{}", &base[..base.len().min(48)], uuid::Uuid::new_v4())
    } else {
        base
    };
    safe_id(&id)?;
    let dir = custom_dir(service, connection_id)?;
    let path = dir.join(format!("{id}.json"));
    let temporary = dir.join(format!(".import-{}.json", uuid::Uuid::new_v4()));
    let result = (|| {
        let encoded = serde_json::to_vec(&payload).map_err(|_| invalid())?;
        if encoded.len() as u64 > MAX_CONFIG_BYTES {
            return Err(invalid());
        }
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temporary)
            .map_err(|_| storage())?;
        file.write_all(&encoded).map_err(|_| storage())?;
        file.sync_all().map_err(|_| storage())?;
        // Atomic publication without replacing another writer's file.
        fs::hard_link(&temporary, &path).map_err(|_| storage())?;
        sync_directory(&dir)
    })();
    let _ = fs::remove_file(&temporary);
    result?;
    invalidate_list_cache(connection_id);
    decoded_entry(id, payload, false)
}

fn sync_directory(path: &Path) -> BrowserResult<()> {
    #[cfg(unix)]
    fs::File::open(path)
        .and_then(|file| file.sync_all())
        .map_err(|_| storage())?;
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn delete(service: &WindowService, connection_id: &str, preset_id: &str) -> BrowserResult<()> {
    safe_id(preset_id)?;
    let _guard = CUSTOM_WRITES.lock().map_err(|_| storage())?;
    let entries = list(service, connection_id)?;
    let item = entries
        .iter()
        .find(|item| item.id == preset_id)
        .ok_or_else(|| BrowserError::new("not_found", "指纹不存在"))?;
    if item.builtin {
        return Err(BrowserError::unsupported("内核自带指纹不能删除"));
    }
    let dir = custom_dir(service, connection_id)?;
    let path = dir.join(format!("{preset_id}.json"));
    let meta = fs::symlink_metadata(&path).map_err(|_| storage())?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err(storage());
    }
    fs::remove_file(path).map_err(|_| storage())?;
    invalidate_list_cache(connection_id);
    sync_directory(&dir)
}

#[tauri::command]
pub async fn shardbrowser_fingerprint_list(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
) -> BrowserResult<Vec<FingerprintEntry>> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || list(&state, &connection_id))
        .await
        .map_err(interrupted)?
}

#[tauri::command]
pub async fn shardbrowser_fingerprint_library(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
) -> BrowserResult<FingerprintLibrarySummary> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || summary(&state, &connection_id))
        .await
        .map_err(interrupted)?
}

#[tauri::command]
pub async fn shardbrowser_fingerprint_import(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    json_text: String,
    id_hint: Option<String>,
) -> BrowserResult<FingerprintEntry> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        import(&state, &connection_id, &json_text, id_hint)
    })
    .await
    .map_err(interrupted)?
}

#[tauri::command]
pub async fn shardbrowser_fingerprint_delete(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    preset_id: String,
) -> BrowserResult<()> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || delete(&state, &connection_id, &preset_id))
        .await
        .map_err(interrupted)?
}

#[tauri::command]
pub async fn shardbrowser_fingerprint_dir(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
) -> BrowserResult<String> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        custom_dir(&state, &connection_id).map(|dir| dir.to_string_lossy().into_owned())
    })
    .await
    .map_err(interrupted)?
}

#[tauri::command]
pub async fn shardbrowser_fingerprint_reveal(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
) -> BrowserResult<()> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        let directory = custom_dir(&state, &connection_id)?;
        #[cfg(target_os = "macos")]
        let status = std::process::Command::new("/usr/bin/open")
            .arg("--")
            .arg(&directory)
            .status();
        #[cfg(target_os = "windows")]
        let status = {
            use std::os::windows::process::CommandExt;
            std::process::Command::new("explorer.exe")
                .arg(&directory)
                .creation_flags(0x0800_0000)
                .status()
        };
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let status = std::process::Command::new("xdg-open")
            .arg(&directory)
            .status();
        status
            .map_err(|_| storage())?
            .success()
            .then_some(())
            .ok_or_else(storage)
    })
    .await
    .map_err(interrupted)?
}

#[tauri::command]
pub async fn shardbrowser_fingerprint_enrich_picks(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    preset_id: String,
) -> BrowserResult<Value> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        let selected = find_entry(&state, &connection_id, &preset_id)?;
        let selected_id = selected.id.clone();
        let mut payload = selected.payload;
        shardx::randomize_platform_version(&mut payload);
        shardx::randomize_hardware(&mut payload, Some(&selected_id));
        let nav = &payload["navigator"];
        let mut picks = serde_json::Map::new();
        for key in ["hardware_concurrency", "device_memory", "platform_version"] {
            if let Some(value) = nav.get(key).filter(|value| !value.is_null()) {
                picks.insert(key.to_owned(), value.clone());
            }
        }
        Ok(Value::Object(picks))
    })
    .await
    .map_err(interrupted)?
}

#[tauri::command]
pub async fn shardbrowser_profile_config(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    id: String,
) -> BrowserResult<Value> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        let connection = connection(&state, &connection_id)?;
        let stored = state
            .store
            .get(&id)
            .map_err(|_| BrowserError::new("not_found", "Profile 不存在"))?;
        if stored.binding.connection_id != connection_id
            || stored.binding.provider_id != BrowserProviderId::ShardBrowser
        {
            return Err(BrowserError::new("scope_mismatch", "Profile 不属于此接入"));
        }
        let record = if stored.protected {
            state.require_unlocked(&id)?.record
        } else {
            stored
        };
        state
            .shard
            .editable_profile(&connection, &record)
            .map(|profile| profile.config)
    })
    .await
    .map_err(interrupted)?
}

#[tauri::command]
pub async fn shardbrowser_host_hardware(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
) -> BrowserResult<Value> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        connection(&state, &connection_id)?;
        let os = if cfg!(target_os = "macos") { "macOS" } else if cfg!(target_os = "windows") { "Windows" } else { "Linux" };
        Ok(json!({ "os": os, "cores": shardx::host_logical_cores(), "memory_gb": shardx::host_ram_bucket_gb() }))
    }).await.map_err(interrupted)?
}

#[tauri::command]
pub async fn shardbrowser_host_screen(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    window: tauri::WebviewWindow,
) -> BrowserResult<Option<(i64, i64, f64)>> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        connection(&state, &connection_id)?;
        let monitor = window
            .primary_monitor()
            .ok()
            .flatten()
            .or_else(|| window.current_monitor().ok().flatten());
        Ok(monitor.and_then(|monitor| {
            let scale = monitor.scale_factor();
            if !scale.is_finite() || scale <= 0.0 {
                return None;
            }
            let size = monitor.size();
            let width = (f64::from(size.width) / scale).round() as i64;
            let height = (f64::from(size.height) / scale).round() as i64;
            (width > 0 && height > 0).then_some((width, height, scale))
        }))
    })
    .await
    .map_err(interrupted)?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, platform: &str, touch_points: u64) -> FingerprintEntry {
        FingerprintEntry {
            id: id.into(),
            label: id.into(),
            platform: platform.into(),
            chrome: String::new(),
            gpu: String::new(),
            tag_color: String::new(),
            builtin: true,
            payload: json!({
                "navigator": {
                    "max_touch_points": touch_points
                }
            }),
        }
    }

    #[test]
    fn explicit_source_is_strict_unless_template_fallback_is_enabled() {
        let entries = vec![entry("mac-a", "macOS", 0), entry("win-a", "Windows", 0)];
        let error = match select_source(&entries, None, Some("missing"), false) {
            Ok(_) => panic!("a missing explicit source must fail"),
            Err(error) => error,
        };
        assert_eq!(error.code, "not_found");
        assert_eq!(
            select_source(&entries, Some("windows"), Some("missing"), true)
                .unwrap()
                .id,
            "win-a"
        );
        assert_eq!(
            select_source(&entries, None, Some("mac-a"), false)
                .unwrap()
                .id,
            "mac-a"
        );
    }

    #[test]
    fn template_fallback_uses_the_whole_library_after_os_matching() {
        let entries = vec![entry("win-a", "Windows", 0)];
        assert_eq!(
            select_source(&entries, Some("android"), Some("missing"), true)
                .unwrap()
                .id,
            "win-a"
        );
    }

    #[test]
    fn platform_source_samples_across_matching_tier_candidates() {
        let entries = vec![
            entry("mac-a", "macOS", 0),
            entry("mac-b", "macOS", 0),
            entry("mac-c", "macOS", 0),
            entry("mac-touch", "macOS", 5),
            entry("win-a", "Windows", 0),
        ];
        let mut seen = std::collections::BTreeSet::new();
        for _ in 0..64 {
            let picked = platform_source(&entries, Some("macos")).unwrap();
            assert!(matches!(picked.id.as_str(), "mac-a" | "mac-b" | "mac-c"));
            seen.insert(picked.id.clone());
        }
        assert!(
            seen.len() > 1,
            "expected uniform sampling across multiple candidates"
        );

        let touch_only = vec![
            entry("mac-touch-1", "macOS", 5),
            entry("mac-touch-2", "macOS", 5),
        ];
        let picked_tier_two = platform_source(&touch_only, Some("macos")).unwrap();
        assert!(matches!(
            picked_tier_two.id.as_str(),
            "mac-touch-1" | "mac-touch-2"
        ));
    }

    #[test]
    fn read_directory_skips_existing_ids_and_single_entry_reads_valid_json() {
        let dir = tempfile::tempdir().unwrap();
        let valid = r#"{"name":"Mac Preset","navigator":{"platform":"macOS"}}"#;
        fs::write(dir.path().join("mac-a.json"), valid).unwrap();
        fs::write(dir.path().join("mac-b.json"), valid).unwrap();

        let mut entries = BTreeMap::new();
        entries.insert("mac-a".to_owned(), entry("mac-a", "Windows", 0));
        read_directory(dir.path(), true, &mut entries).unwrap();
        // Existing higher-precedence entry must not be overwritten.
        assert_eq!(entries.get("mac-a").unwrap().platform, "Windows");
        assert_eq!(entries.get("mac-b").unwrap().platform, "macOS");

        let single = read_single_entry(dir.path(), "mac-b", true)
            .unwrap()
            .expect("expected single preset entry");
        assert_eq!(single.id, "mac-b");
        assert_eq!(single.platform, "macOS");
        assert!(
            read_single_entry(dir.path(), "missing", true)
                .unwrap()
                .is_none()
        );

        let (before, cacheable_before) = directory_stamp(dir.path()).unwrap();
        assert!(cacheable_before);
        fs::write(dir.path().join("mac-c.json"), valid).unwrap();
        let (after, cacheable_after) = directory_stamp(dir.path()).unwrap();
        assert!(cacheable_after);
        assert_ne!(before, after);
    }
}
