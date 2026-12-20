// Adapted from ProxyShard/ShardBrowser space/local/cookies.rs, commit
// 99e780e2e685e5b3b5357c5baee8796e10b3ce1e.
// MIT License
//
// Copyright (c) 2026 ShardBrowser
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

use crate::core::browser::provider::{BrowserError, BrowserProviderId, BrowserResult};
use crate::core::shardbrowser_fingerprints::connection;
use crate::core::window_service::WindowService;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tauri::State;

const MAX_COOKIES: usize = 50_000;
const MAX_BYTES: usize = 20 * 1024 * 1024;
const WIN_EPOCH_DELTA_SECS: f64 = 11_644_473_600.0;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cookie {
    pub domain: String,
    pub name: String,
    pub value: String,
    #[serde(default = "default_path")]
    pub path: String,
    #[serde(default, alias = "expirationDate")]
    pub expires: Option<f64>,
    #[serde(default)]
    pub secure: bool,
    #[serde(default, alias = "http_only")]
    pub http_only: bool,
    #[serde(default, alias = "same_site")]
    pub same_site: Option<String>,
}

fn default_path() -> String {
    "/".into()
}
fn storage() -> BrowserError {
    BrowserError::new("storage_failed", "无法读写 Profile Cookie 数据")
}
fn invalid() -> BrowserError {
    BrowserError::new("invalid_config", "Cookie 数据格式无效")
}
fn crypt_error() -> BrowserError {
    BrowserError::new("cookie_crypto_failed", "无法解密或加密 Profile Cookie")
}
fn clear_storage_error() -> BrowserError {
    BrowserError::new(
        "storage_failed",
        "无法清理 Profile 本地数据，请确认浏览器已完全关闭",
    )
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClearLocalDataOptions {
    #[serde(default)]
    pub cookies: bool,
    #[serde(default)]
    pub cache: bool,
    #[serde(default)]
    pub site_data: bool,
    #[serde(default)]
    pub history: bool,
}

impl ClearLocalDataOptions {
    pub fn validate(&self) -> BrowserResult<()> {
        if !self.cookies && !self.cache && !self.site_data && !self.history {
            return Err(BrowserError::new(
                "invalid_config",
                "请至少选择一项要清理的本地数据",
            ));
        }
        Ok(())
    }

    pub fn selected_scopes(&self) -> Vec<String> {
        let mut scopes = Vec::with_capacity(4);
        if self.cookies {
            scopes.push("cookies".into());
        }
        if self.cache {
            scopes.push("cache".into());
        }
        if self.site_data {
            scopes.push("siteData".into());
        }
        if self.history {
            scopes.push("history".into());
        }
        scopes
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearLocalDataResult {
    pub profile_id: String,
    pub removed_entries: usize,
    pub freed_bytes: u64,
    pub cleared_scopes: Vec<String>,
}

const COOKIE_SQLITE_BASES: &[&str] = &[
    "Default/Cookies",
    "Default/Network/Cookies",
    "Default/Network/Trust Tokens",
    "Default/Network/Reporting and NEL",
    "Default/Extension Cookies",
];

const COOKIE_PLAIN_FILES: &[&str] = &[
    "Default/Network/TransportSecurity",
    "Default/Network/Network Persistent State",
    "Default/Network/SCT Auditing Pending Reports",
];

const CACHE_TARGETS: &[&str] = &[
    "Cache",
    "Code Cache",
    "GPUCache",
    "DawnCache",
    "DawnGraphiteCache",
    "DawnWebGPUCache",
    "ShaderCache",
    "GraphiteDawnCache",
    "GrShaderCache",
    "GPUPersistentCache",
    "Media Cache",
    "Default/Cache",
    "Default/Code Cache",
    "Default/GPUCache",
    "Default/DawnCache",
    "Default/DawnGraphiteCache",
    "Default/DawnWebGPUCache",
    "Default/ShaderCache",
    "Default/GraphiteDawnCache",
    "Default/GrShaderCache",
    "Default/GPUPersistentCache",
    "Default/Media Cache",
    "Default/Shared Dictionary",
    "Default/Application Cache",
    "Default/Service Worker/CacheStorage",
    "Default/Service Worker/ScriptCache",
];

const SITE_DATA_DIRS: &[&str] = &[
    "Default/Local Storage",
    "Default/Session Storage",
    "Default/IndexedDB",
    "Default/WebStorage",
    "Default/File System",
    "Default/blob_storage",
    "Default/Databases",
    "Default/Service Worker/Database",
    "Default/Service Worker/CacheStorage",
    "Default/Service Worker/ScriptCache",
    "Default/SessionData",
];

const SITE_DATA_SQLITE_BASES: &[&str] = &[
    "Default/QuotaManager",
    "Default/SharedStorage",
    "Default/Shared Storage",
    "Default/DIPS",
    "Default/PrivateAggregation",
    "Default/InterestGroups",
    "Default/Topics",
    "Default/BrowsingTopicsSiteData",
];

const HISTORY_SQLITE_BASES: &[&str] = &[
    "Default/History",
    "Default/Archived History",
    "Default/Top Sites",
    "Default/Shortcuts",
    "Default/Favicons",
    "Default/Network Action Predictor",
];

const HISTORY_PLAIN_TARGETS: &[&str] = &[
    "Default/Visited Links",
    "Default/Sessions",
    "Default/Current Session",
    "Default/Current Tabs",
    "Default/Last Session",
    "Default/Last Tabs",
    "Default/DownloadMetadata",
];

fn insert_sqlite_targets(targets: &mut BTreeSet<String>, bases: &[&str]) {
    for base in bases {
        targets.insert((*base).to_owned());
        for suffix in ["-wal", "-shm", "-journal"] {
            targets.insert(format!("{base}{suffix}"));
        }
    }
}

fn dir_bytes_no_follow(dir: &Path) -> u64 {
    let mut total = 0u64;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(current) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&current) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = std::fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            if meta.is_file() {
                total = total.saturating_add(meta.len());
            } else if meta.is_dir() {
                stack.push(path);
            }
        }
    }
    total
}

/// Remove whitelisted Chromium local data entries inside a stopped Profile directory.
/// Identity receipts (`create.json`, `profile.json`, `fingerprint.json`), `Local State`,
/// bookmarks, preferences, extensions, and `Default/Storage` are never touched.
pub(crate) fn clear_local_data(
    root: &Path,
    profile_id: &str,
    options: &ClearLocalDataOptions,
) -> BrowserResult<ClearLocalDataResult> {
    options.validate()?;
    let cleared_scopes = options.selected_scopes();
    let root_meta = match std::fs::symlink_metadata(root) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(ClearLocalDataResult {
                profile_id: profile_id.to_owned(),
                removed_entries: 0,
                freed_bytes: 0,
                cleared_scopes,
            });
        }
        Err(_) => return Err(clear_storage_error()),
    };
    if !root_meta.is_dir() || root_meta.file_type().is_symlink() {
        return Err(clear_storage_error());
    }

    let mut targets = BTreeSet::new();
    if options.cookies {
        insert_sqlite_targets(&mut targets, COOKIE_SQLITE_BASES);
        for item in COOKIE_PLAIN_FILES {
            targets.insert((*item).to_owned());
        }
    }
    if options.cache {
        for item in CACHE_TARGETS {
            targets.insert((*item).to_owned());
        }
    }
    if options.site_data {
        for item in SITE_DATA_DIRS {
            targets.insert((*item).to_owned());
        }
        insert_sqlite_targets(&mut targets, SITE_DATA_SQLITE_BASES);
    }
    if options.history {
        insert_sqlite_targets(&mut targets, HISTORY_SQLITE_BASES);
        for item in HISTORY_PLAIN_TARGETS {
            targets.insert((*item).to_owned());
        }
    }

    let mut removed_entries = 0usize;
    let mut freed_bytes = 0u64;
    for relative in targets {
        let path = safe_path(root, &relative).map_err(|_| clear_storage_error())?;
        let meta = match std::fs::symlink_metadata(&path) {
            Ok(meta) => meta,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Err(clear_storage_error()),
        };
        if meta.file_type().is_symlink() {
            return Err(clear_storage_error());
        }
        if meta.is_file() {
            let len = meta.len();
            match std::fs::remove_file(&path) {
                Ok(()) => {
                    removed_entries += 1;
                    freed_bytes = freed_bytes.saturating_add(len);
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err(clear_storage_error()),
            }
        } else if meta.is_dir() {
            let bytes = dir_bytes_no_follow(&path);
            match std::fs::remove_dir_all(&path) {
                Ok(()) => {
                    removed_entries += 1;
                    freed_bytes = freed_bytes.saturating_add(bytes);
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err(clear_storage_error()),
            }
        }
    }

    Ok(ClearLocalDataResult {
        profile_id: profile_id.to_owned(),
        removed_entries,
        freed_bytes,
        cleared_scopes,
    })
}

pub(crate) fn validate(cookies: &[Cookie]) -> BrowserResult<()> {
    if cookies.len() > MAX_COOKIES {
        return Err(invalid());
    }
    let mut bytes = 0usize;
    for cookie in cookies {
        bytes = bytes.saturating_add(
            cookie.domain.len() + cookie.name.len() + cookie.value.len() + cookie.path.len(),
        );
        let host = cookie.domain.strip_prefix('.').unwrap_or(&cookie.domain);
        if bytes > MAX_BYTES
            || host.is_empty()
            || cookie.domain.len() > 254
            || !host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
            || cookie.name.is_empty()
            || cookie.name.len() + cookie.value.len() > 4096
            || cookie
                .name
                .bytes()
                .any(|b| b <= 0x20 || b"()<>@,;:\\\"/[]?={}".contains(&b))
            || cookie
                .value
                .bytes()
                .any(|b| b == 0 || b == b'\r' || b == b'\n')
            || !cookie.path.starts_with('/')
            || cookie.path.len() > 4096
            || cookie.path.contains('\0')
            || cookie
                .expires
                .is_some_and(|v| !v.is_finite() || !(-1.0..=253_402_300_799.0).contains(&v))
            || cookie.same_site.as_ref().is_some_and(|v| {
                !["strict", "lax", "none", "unspecified", "no_restriction"]
                    .contains(&v.to_ascii_lowercase().as_str())
            })
        {
            return Err(invalid());
        }
    }
    Ok(())
}

fn chromium_time(seconds: f64) -> i64 {
    ((seconds + WIN_EPOCH_DELTA_SECS) * 1_000_000.0) as i64
}

/// Reject symlinks along Chromium's known relative paths before SQLite opens
/// files or creates journals beneath the verified managed Profile directory.
fn safe_path(root: &Path, relative: &str) -> BrowserResult<PathBuf> {
    let mut path = root.to_path_buf();
    for part in Path::new(relative) {
        path.push(part);
        match std::fs::symlink_metadata(&path) {
            Ok(meta) if meta.file_type().is_symlink() => return Err(storage()),
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(storage()),
        }
    }
    Ok(path)
}

fn db_path(root: &Path) -> BrowserResult<PathBuf> {
    let primary = safe_path(root, "Default/Cookies")?;
    let alternate = safe_path(root, "Default/Network/Cookies")?;
    let path = if primary.exists() {
        primary
    } else if alternate.exists() {
        alternate
    } else {
        primary
    };
    for suffix in ["-wal", "-shm", "-journal"] {
        let name = format!(
            "{}{suffix}",
            path.file_name()
                .and_then(|s| s.to_str())
                .ok_or_else(storage)?
        );
        safe_path(path.parent().ok_or_else(storage)?, &name)?;
    }
    Ok(path)
}

#[cfg(not(windows))]
fn os_key(_: &Path, _: bool) -> BrowserResult<Vec<u8>> {
    let mut key = vec![0u8; 16];
    #[cfg(target_os = "macos")]
    let (password, rounds): (&[u8], u32) = (b"mock_password", 1003);
    #[cfg(not(target_os = "macos"))]
    let (password, rounds): (&[u8], u32) = (b"peanuts", 1);
    ring::pbkdf2::derive(
        ring::pbkdf2::PBKDF2_HMAC_SHA1,
        std::num::NonZeroU32::new(rounds).ok_or_else(crypt_error)?,
        b"saltysalt",
        password,
        &mut key,
    );
    Ok(key)
}

/// Core 158 b1 on macOS wrote `"v11"` cookies with salt `"pepper"` (`1003` rounds);
/// Linux basic store uses the same key for `"v10"` and `"v11"`. Read-only: writes stay `"v10"`.
#[cfg(target_os = "macos")]
fn v11_key(_v10_key: &[u8]) -> BrowserResult<Option<Vec<u8>>> {
    let mut key = vec![0u8; 16];
    ring::pbkdf2::derive(
        ring::pbkdf2::PBKDF2_HMAC_SHA1,
        std::num::NonZeroU32::new(1003).ok_or_else(crypt_error)?,
        b"pepper",
        b"mock_password",
        &mut key,
    );
    Ok(Some(key))
}

#[cfg(not(any(windows, target_os = "macos")))]
fn v11_key(v10_key: &[u8]) -> BrowserResult<Option<Vec<u8>>> {
    Ok(Some(v10_key.to_vec()))
}

#[cfg(windows)]
fn v11_key(_v10_key: &[u8]) -> BrowserResult<Option<Vec<u8>>> {
    Ok(None)
}

#[cfg(not(windows))]
fn encrypt(key: &[u8], host: &str, value: &str) -> BrowserResult<Vec<u8>> {
    use cbc::cipher::{BlockEncryptMut, KeyIvInit, block_padding::Pkcs7};
    let mut plain = Sha256::digest(host.as_bytes()).to_vec();
    plain.extend_from_slice(value.as_bytes());
    let cipher = cbc::Encryptor::<aes::Aes128>::new_from_slices(key, &[0x20; 16])
        .map_err(|_| crypt_error())?;
    let mut out = b"v10".to_vec();
    out.extend(cipher.encrypt_padded_vec_mut::<Pkcs7>(&plain));
    Ok(out)
}

fn checked_plain(host: &str, plain: Vec<u8>, version: i64) -> BrowserResult<String> {
    let value = if version >= 24 {
        if plain.len() < 32 || plain[..32] != Sha256::digest(host.as_bytes())[..] {
            return Err(crypt_error());
        }
        &plain[32..]
    } else {
        &plain[..]
    };
    String::from_utf8(value.to_vec()).map_err(|_| crypt_error())
}

#[cfg(not(windows))]
fn decrypt(
    key: &[u8],
    v11: Option<&[u8]>,
    host: &str,
    value: &[u8],
    plain: String,
    version: i64,
) -> BrowserResult<String> {
    use cbc::cipher::{BlockDecryptMut, KeyIvInit, block_padding::Pkcs7};
    if value.is_empty() {
        return Ok(plain);
    }
    let (chosen_key, body) = if let Some(body) = value.strip_prefix(b"v10") {
        (key, body)
    } else if let Some(body) = value.strip_prefix(b"v11") {
        (v11.ok_or_else(crypt_error)?, body)
    } else {
        return Err(crypt_error());
    };
    let cipher = cbc::Decryptor::<aes::Aes128>::new_from_slices(chosen_key, &[0x20; 16])
        .map_err(|_| crypt_error())?;
    let decrypted = cipher
        .decrypt_padded_vec_mut::<Pkcs7>(body)
        .map_err(|_| crypt_error())?;
    checked_plain(host, decrypted, version)
}

#[cfg(windows)]
fn dpapi(input: &[u8], protect: bool) -> BrowserResult<Vec<u8>> {
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{CRYPT_INTEGER_BLOB, CryptProtectData, CryptUnprotectData},
    };
    let source = CRYPT_INTEGER_BLOB {
        cbData: input.len().try_into().map_err(|_| crypt_error())?,
        pbData: input.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    // SAFETY: source remains alive for the call. Windows allocates output and
    // LocalFree releases it after copying the returned bytes.
    unsafe {
        let ok = if protect {
            CryptProtectData(
                &source,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                1,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &source,
                std::ptr::null_mut(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                1,
                &mut output,
            )
        };
        if ok == 0 {
            return Err(crypt_error());
        }
        let bytes = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData as _);
        Ok(bytes)
    }
}

#[cfg(windows)]
fn os_key(root: &Path, create: bool) -> BrowserResult<Vec<u8>> {
    use base64::Engine;
    let path = safe_path(root, "Local State")?;
    let mut state: serde_json::Value = if path.exists() {
        let meta = std::fs::metadata(&path).map_err(|_| storage())?;
        if meta.len() > MAX_BYTES as u64 {
            return Err(storage());
        }
        serde_json::from_slice(&std::fs::read(&path).map_err(|_| storage())?)
            .map_err(|_| storage())?
    } else {
        serde_json::json!({})
    };
    if let Some(encoded) = state
        .pointer("/os_crypt/encrypted_key")
        .and_then(serde_json::Value::as_str)
    {
        let wrapped = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .map_err(|_| crypt_error())?;
        let key = dpapi(
            wrapped.strip_prefix(b"DPAPI").ok_or_else(crypt_error)?,
            false,
        )?;
        if key.len() != 32 {
            return Err(crypt_error());
        }
        return Ok(key);
    }
    if !create {
        return Err(crypt_error());
    }
    let mut key = vec![0; 32];
    ring::rand::SecureRandom::fill(&ring::rand::SystemRandom::new(), &mut key)
        .map_err(|_| crypt_error())?;
    let mut wrapped = b"DPAPI".to_vec();
    wrapped.extend(dpapi(&key, true)?);
    if !state.is_object() || state.get("os_crypt").is_some_and(|v| !v.is_object()) {
        return Err(storage());
    }
    if state.get("os_crypt").is_none() {
        state["os_crypt"] = serde_json::json!({});
    }
    state["os_crypt"]["encrypted_key"] = base64::engine::general_purpose::STANDARD
        .encode(wrapped)
        .into();
    let mut file = tempfile::NamedTempFile::new_in(root).map_err(|_| storage())?;
    serde_json::to_writer(file.as_file_mut(), &state).map_err(|_| storage())?;
    file.as_file().sync_all().map_err(|_| storage())?;
    file.persist(path).map_err(|_| storage())?;
    Ok(key)
}

#[cfg(windows)]
fn encrypt(key: &[u8], host: &str, value: &str) -> BrowserResult<Vec<u8>> {
    let key = ring::aead::LessSafeKey::new(
        ring::aead::UnboundKey::new(&ring::aead::AES_256_GCM, key).map_err(|_| crypt_error())?,
    );
    let mut nonce = [0; 12];
    ring::rand::SecureRandom::fill(&ring::rand::SystemRandom::new(), &mut nonce)
        .map_err(|_| crypt_error())?;
    let mut body = Sha256::digest(host.as_bytes()).to_vec();
    body.extend_from_slice(value.as_bytes());
    key.seal_in_place_append_tag(
        ring::aead::Nonce::assume_unique_for_key(nonce),
        ring::aead::Aad::empty(),
        &mut body,
    )
    .map_err(|_| crypt_error())?;
    let mut out = b"v10".to_vec();
    out.extend(nonce);
    out.extend(body);
    Ok(out)
}

#[cfg(windows)]
fn decrypt(
    key: &[u8],
    _v11: Option<&[u8]>,
    host: &str,
    value: &[u8],
    plain: String,
    version: i64,
) -> BrowserResult<String> {
    if value.is_empty() {
        return Ok(plain);
    }
    let body = value.strip_prefix(b"v10").ok_or_else(crypt_error)?;
    if body.len() < 28 {
        return Err(crypt_error());
    }
    let nonce: [u8; 12] = body[..12].try_into().map_err(|_| crypt_error())?;
    let key = ring::aead::LessSafeKey::new(
        ring::aead::UnboundKey::new(&ring::aead::AES_256_GCM, key).map_err(|_| crypt_error())?,
    );
    let mut encrypted = body[12..].to_vec();
    let plain = key
        .open_in_place(
            ring::aead::Nonce::assume_unique_for_key(nonce),
            ring::aead::Aad::empty(),
            &mut encrypted,
        )
        .map_err(|_| crypt_error())?;
    checked_plain(host, plain.to_vec(), version)
}

pub(crate) fn export(root: &Path) -> BrowserResult<Vec<Cookie>> {
    let path = db_path(root)?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    let key = os_key(root, false)?;
    let v11 = v11_key(&key)?;
    let conn =
        rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|_| storage())?;
    conn.busy_timeout(Duration::from_secs(3))
        .map_err(|_| storage())?;
    let tx = conn.unchecked_transaction().map_err(|_| storage())?;
    let version: i64 = tx
        .query_row("SELECT value FROM meta WHERE key = 'version'", [], |r| {
            r.get::<_, String>(0)
        })
        .map_err(|_| storage())?
        .parse()
        .map_err(|_| storage())?;
    let mut statement = tx.prepare("SELECT host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, has_expires, samesite FROM cookies").map_err(|_| storage())?;
    let mut rows = statement.query([]).map_err(|_| storage())?;
    let mut cookies = Vec::new();
    while let Some(row) = rows.next().map_err(|_| storage())? {
        if cookies.len() >= MAX_COOKIES {
            return Err(storage());
        }
        let host: String = row.get(0).map_err(|_| storage())?;
        let encrypted: Vec<u8> = row.get(3).map_err(|_| storage())?;
        let plain = row.get(2).map_err(|_| storage())?;
        let expires: i64 = row.get(5).map_err(|_| storage())?;
        let persistent: bool = row.get(8).map_err(|_| storage())?;
        let same_site: i64 = row.get(9).map_err(|_| storage())?;
        cookies.push(Cookie {
            value: decrypt(&key, v11.as_deref(), &host, &encrypted, plain, version)?,
            domain: host,
            name: row.get(1).map_err(|_| storage())?,
            path: row.get(4).map_err(|_| storage())?,
            expires: persistent.then_some(expires as f64 / 1_000_000.0 - WIN_EPOCH_DELTA_SECS),
            secure: row.get(6).map_err(|_| storage())?,
            http_only: row.get(7).map_err(|_| storage())?,
            same_site: Some(
                match same_site {
                    0 => "None",
                    1 => "Lax",
                    2 => "Strict",
                    _ => "unspecified",
                }
                .into(),
            ),
        });
    }
    if serde_json::to_vec(&cookies).map_err(|_| storage())?.len() > MAX_BYTES {
        return Err(storage());
    }
    Ok(cookies)
}

pub(crate) fn import(root: &Path, cookies: &[Cookie]) -> BrowserResult<usize> {
    validate(cookies)?;
    if cookies.is_empty() {
        return Ok(0);
    }
    let path = db_path(root)?;
    let parent = path.parent().ok_or_else(storage)?;
    std::fs::create_dir_all(parent).map_err(|_| storage())?;
    let key = os_key(root, true)?;
    let conn = rusqlite::Connection::open(path).map_err(|_| storage())?;
    conn.busy_timeout(Duration::from_secs(3))
        .map_err(|_| storage())?;
    let tx = conn.unchecked_transaction().map_err(|_| storage())?;
    ensure_schema(&tx)?;
    let version: String = tx
        .query_row("SELECT value FROM meta WHERE key = 'version'", [], |row| {
            row.get(0)
        })
        .map_err(|_| storage())?;
    if version.parse::<i64>().map_err(|_| storage())? < 24 {
        return Err(BrowserError::unsupported("Cookie 数据库版本不支持直接导入"));
    }
    let now = chromium_time(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| storage())?
            .as_secs_f64(),
    );
    {
        let mut stmt = tx.prepare("INSERT OR REPLACE INTO cookies (creation_utc, host_key, top_frame_site_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, last_access_utc, has_expires, is_persistent, priority, samesite, source_scheme, source_port, last_update_utc, source_type, has_cross_site_ancestor) VALUES (?1, ?2, '', ?3, '', ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 1, ?12, ?13, ?14, ?15, 0, 1)").map_err(|_| storage())?;
        for cookie in cookies {
            let expires = cookie.expires.filter(|v| *v >= 0.0);
            let same_site = match cookie
                .same_site
                .as_ref()
                .map(|v| v.to_ascii_lowercase())
                .as_deref()
            {
                Some("none" | "no_restriction") => 0,
                Some("lax") => 1,
                Some("strict") => 2,
                _ => -1,
            };
            stmt.execute(rusqlite::params![
                now,
                cookie.domain,
                cookie.name,
                encrypt(&key, &cookie.domain, &cookie.value)?,
                cookie.path,
                expires.map(chromium_time).unwrap_or(0),
                cookie.secure,
                cookie.http_only,
                now,
                expires.is_some(),
                expires.is_some(),
                same_site,
                if cookie.secure { 2 } else { 1 },
                if cookie.secure { 443 } else { 80 },
                now
            ])
            .map_err(|_| storage())?;
        }
    }
    tx.commit().map_err(|_| storage())?;
    Ok(cookies.len())
}

fn ensure_schema(conn: &rusqlite::Connection) -> BrowserResult<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS meta (key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR);\
         INSERT OR IGNORE INTO meta (key, value) VALUES ('version', '24');\
         INSERT OR IGNORE INTO meta (key, value) VALUES ('last_compatible_version', '24');\
         CREATE TABLE IF NOT EXISTS cookies (\
            creation_utc INTEGER NOT NULL, host_key TEXT NOT NULL, \
            top_frame_site_key TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, \
            encrypted_value BLOB NOT NULL, path TEXT NOT NULL, expires_utc INTEGER NOT NULL, \
            is_secure INTEGER NOT NULL, is_httponly INTEGER NOT NULL, last_access_utc INTEGER NOT NULL, \
            has_expires INTEGER NOT NULL, is_persistent INTEGER NOT NULL, priority INTEGER NOT NULL, \
            samesite INTEGER NOT NULL, source_scheme INTEGER NOT NULL, source_port INTEGER NOT NULL, \
            last_update_utc INTEGER NOT NULL, source_type INTEGER NOT NULL, \
            has_cross_site_ancestor INTEGER NOT NULL);\
         CREATE UNIQUE INDEX IF NOT EXISTS cookies_unique_index ON cookies (\
            host_key, top_frame_site_key, has_cross_site_ancestor, name, path, source_scheme, source_port);",
    ).map_err(|_| storage())?;
    Ok(())
}

fn record(
    state: &WindowService,
    connection_id: &str,
    id: &str,
) -> BrowserResult<crate::core::window_store::WindowRecord> {
    uuid::Uuid::parse_str(id).map_err(|_| invalid())?;
    let record = state
        .store
        .get(id)
        .map_err(|_| BrowserError::new("not_found", "Profile 不存在"))?;
    if record.binding.connection_id != connection_id
        || record.binding.provider_id != BrowserProviderId::ShardBrowser
    {
        return Err(BrowserError::new(
            "scope_mismatch",
            "Profile 不属于此 ShardBrowser 接入",
        ));
    }
    Ok(record)
}

#[derive(Serialize)]
pub struct CdpInfo {
    pub port: u16,
    pub http_url: String,
    pub web_socket_debugger_url: String,
}

#[tauri::command]
pub async fn browser_window_set_pin(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    id: String,
    pinned: bool,
) -> BrowserResult<bool> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.set_pin(&connection_id, &id, pinned))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "Profile 置顶任务中断"))?
}

#[tauri::command]
pub async fn browser_window_set_color(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    id: String,
    color: Option<String>,
) -> BrowserResult<Option<String>> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        state.set_color(&connection_id, &id, color.as_deref())
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "Profile 颜色保存任务中断"))?
}

async fn focus(info: CdpInfo) -> BrowserResult<()> {
    use futures_util::{SinkExt, StreamExt};
    use serde_json::{Value, json};
    use tokio_tungstenite::tungstenite::Message;
    let unavailable = || BrowserError::new("unavailable", "无法显示 Profile 浏览器窗口");
    let (mut socket, _) = tokio_tungstenite::connect_async(&info.web_socket_debugger_url)
        .await
        .map_err(|_| unavailable())?;
    // CDP asks Chromium to restore and raise its own window. It requires no
    // cross-application Accessibility grant or scripting permissions.
    let mut target = String::new();
    let mut window_id = 0_i64;
    for id in 1..=4 {
        let (method, params) = match id {
            1 => ("Target.getTargets", json!({})),
            2 => ("Browser.getWindowForTarget", json!({"targetId": target})),
            3 => (
                "Browser.setWindowBounds",
                json!({"windowId": window_id, "bounds": {"windowState":"normal"}}),
            ),
            _ => ("Target.activateTarget", json!({"targetId": target})),
        };
        socket
            .send(Message::Text(
                json!({"id":id, "method":method,"params":params}).to_string(),
            ))
            .await
            .map_err(|_| unavailable())?;
        let reply = loop {
            let frame = socket
                .next()
                .await
                .ok_or_else(unavailable)?
                .map_err(|_| unavailable())?;
            match frame {
                Message::Text(text) => {
                    let value: Value = serde_json::from_str(&text).map_err(|_| unavailable())?;
                    if value["id"] == id {
                        break value;
                    }
                }
                Message::Close(_) => return Err(unavailable()),
                _ => {}
            }
        };
        if reply.get("error").is_some() {
            return Err(unavailable());
        }
        if id == 1 {
            target = reply["result"]["targetInfos"]
                .as_array()
                .ok_or_else(unavailable)?
                .iter()
                .find(|item| item["type"] == "page")
                .and_then(|item| item["targetId"].as_str())
                .ok_or_else(unavailable)?
                .to_owned();
        }
        if id == 2 {
            window_id = reply["result"]["windowId"]
                .as_i64()
                .ok_or_else(unavailable)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn shardbrowser_profile_cdp(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    profile_id: String,
) -> BrowserResult<CdpInfo> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.cdp_info(&connection_id, &profile_id))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "调试地址读取中断"))?
}

#[tauri::command]
pub async fn shardbrowser_profile_focus(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    profile_id: String,
) -> BrowserResult<()> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        let focus_cdp = |info: CdpInfo| -> BrowserResult<()> {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|_| BrowserError::new("unavailable", "无法初始化窗口显示操作"))?;
            runtime.block_on(async {
                tokio::time::timeout(Duration::from_secs(5), focus(info))
                    .await
                    .map_err(|_| BrowserError::new("unavailable", "显示窗口操作超时"))?
            })
        };
        let target = state
            .store
            .get(&profile_id)
            .map_err(|_| BrowserError::new("not_found", "Profile 不存在"))?;
        if matches!(
            target.binding.provider_id,
            BrowserProviderId::CloakBrowser
                | BrowserProviderId::BitBrowser
                | BrowserProviderId::AliasMode
        ) {
            let info = state.cdp_info(&connection_id, &profile_id)?;
            return focus_cdp(info);
        }
        state.with_profile_access(&profile_id, || {
            let connection = connection(&state, &connection_id)?;
            let record = record(&state, &connection_id, &profile_id)?;
            state
                .shard
                .with_profile_cdp(&connection, &record, focus_cdp)
        })
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "显示窗口任务中断"))?
}

#[tauri::command]
pub async fn shardbrowser_cookies_import(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    profile_id: String,
    cookies: Vec<Cookie>,
) -> BrowserResult<usize> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        state.import_profile_cookies(&connection_id, &profile_id, &cookies)
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "Cookie 导入任务中断"))?
}

#[tauri::command]
pub async fn shardbrowser_cookies_export_to_file(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    profile_id: String,
    path: PathBuf,
) -> BrowserResult<usize> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        let parent = path
            .parent()
            .filter(|_| path.is_absolute())
            .ok_or_else(invalid)?;
        let directory = std::fs::canonicalize(parent).map_err(|_| storage())?;
        // A JSON export must never replace managed databases, kernel files
        // or a Profile's receipts when the user chooses a destination.
        let managed = state.store.root().parent().ok_or_else(storage)?;
        let shared = state.shared_root();
        if directory.starts_with(std::fs::canonicalize(managed).map_err(|_| storage())?)
            || (shared != managed
                && std::fs::canonicalize(shared)
                    .is_ok_and(|shared_canon| directory.starts_with(shared_canon)))
        {
            return Err(BrowserError::new(
                "invalid_config",
                "请将 Cookie 导出到应用数据目录以外",
            ));
        }
        match std::fs::symlink_metadata(&path) {
            Ok(meta) if !meta.is_file() || meta.file_type().is_symlink() => {
                return Err(storage());
            }
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(storage()),
        }
        let cookies = state.export_profile_cookies(&connection_id, &profile_id)?;
        let mut file = tempfile::NamedTempFile::new_in(&directory).map_err(|_| storage())?;
        serde_json::to_writer_pretty(file.as_file_mut(), &cookies).map_err(|_| storage())?;
        file.flush().map_err(|_| storage())?;
        file.as_file().sync_all().map_err(|_| storage())?;
        file.persist(&path).map_err(|_| storage())?;
        #[cfg(unix)]
        std::fs::File::open(&directory)
            .and_then(|file| file.sync_all())
            .map_err(|_| storage())?;
        Ok(cookies.len())
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "Cookie 导出任务中断"))?
}

#[tauri::command]
pub async fn shardbrowser_profile_clear_local_data(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    profile_id: String,
    options: ClearLocalDataOptions,
) -> BrowserResult<ClearLocalDataResult> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        state.clear_profile_local_data(&connection_id, &profile_id, &options)
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "Profile 本地数据清理任务中断"))?
}

#[cfg(all(test, not(windows)))]
mod cookie_crypt_tests {
    use super::*;

    #[test]
    fn v10_round_trips_and_v11_uses_the_platform_v11_key() {
        let dummy = Path::new(".");
        let key = os_key(dummy, false).unwrap();
        let v11 = v11_key(&key).unwrap();
        let encrypted_v10 = encrypt(&key, ".example.com", "session=abc").unwrap();
        assert!(encrypted_v10.starts_with(b"v10"));
        assert_eq!(
            decrypt(
                &key,
                v11.as_deref(),
                ".example.com",
                &encrypted_v10,
                String::new(),
                24
            )
            .unwrap(),
            "session=abc"
        );
        assert!(
            decrypt(
                &key,
                v11.as_deref(),
                ".other.example",
                &encrypted_v10,
                String::new(),
                24
            )
            .is_err()
        );

        let v11_raw_key = v11.as_deref().unwrap();
        let mut encrypted_v11 = encrypt(v11_raw_key, ".example.com", "core158-b1").unwrap();
        encrypted_v11[..3].copy_from_slice(b"v11");
        assert_eq!(
            decrypt(
                &key,
                v11.as_deref(),
                ".example.com",
                &encrypted_v11,
                String::new(),
                24
            )
            .unwrap(),
            "core158-b1"
        );
        #[cfg(target_os = "macos")]
        assert!(
            decrypt(
                &key,
                Some(&key),
                ".example.com",
                &encrypted_v11,
                String::new(),
                24
            )
            .is_err()
        );
    }
}

#[cfg(test)]
mod clear_local_data_tests {
    use super::*;
    use std::fs;

    fn write_file(root: &Path, relative: &str, bytes: &[u8]) {
        let path = root.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, bytes).unwrap();
    }

    #[test]
    fn rejects_empty_options() {
        let dir = tempfile::tempdir().unwrap();
        let err = clear_local_data(dir.path(), "p1", &ClearLocalDataOptions::default())
            .expect_err("empty options must fail");
        assert_eq!(err.code, "invalid_config");
    }

    #[test]
    fn clears_only_selected_scopes_and_preserves_managed_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let preserved = [
            "create.json",
            "profile.json",
            "fingerprint.json",
            "Local State",
            "Default/Bookmarks",
            "Default/Preferences",
            "Default/Secure Preferences",
            "Default/Extensions/abc/manifest.json",
            "Default/Local Extension Settings/abc/000001.log",
            "Default/Storage/ext/abc/data",
        ];
        for rel in preserved {
            write_file(root, rel, b"keep");
        }
        write_file(root, "Default/Cookies", b"12345");
        write_file(root, "Default/Network/Cookies-wal", b"678");
        write_file(root, "Default/Cache/entry", b"cache-bytes");
        write_file(root, "Default/Service Worker/CacheStorage/h/i", b"sw-cache");
        write_file(root, "Default/Service Worker/ScriptCache/s", b"sw-script");
        write_file(root, "Default/Local Storage/leveldb/000003.log", b"ls");
        write_file(root, "Default/History", b"hist");

        let res = clear_local_data(
            root,
            "profile-a",
            &ClearLocalDataOptions {
                cookies: true,
                cache: true,
                site_data: false,
                history: false,
            },
        )
        .unwrap();
        assert_eq!(res.profile_id, "profile-a");
        assert_eq!(res.cleared_scopes, vec!["cookies", "cache"]);
        assert_eq!(res.removed_entries, 5);
        assert_eq!(
            res.freed_bytes,
            (5 + 3 + b"cache-bytes".len() + b"sw-cache".len() + b"sw-script".len()) as u64
        );
        assert!(!root.join("Default/Cookies").exists());
        assert!(!root.join("Default/Network/Cookies-wal").exists());
        assert!(!root.join("Default/Cache").exists());
        assert!(!root.join("Default/Service Worker/CacheStorage").exists());
        assert!(
            root.join("Default/Local Storage/leveldb/000003.log")
                .exists()
        );
        assert!(root.join("Default/History").exists());
        for rel in preserved {
            assert!(root.join(rel).exists(), "must preserve {rel}");
        }
    }

    #[test]
    fn deduplicates_overlapping_cache_and_site_data_and_is_idempotent() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write_file(root, "Default/Service Worker/CacheStorage/a", b"1234");
        write_file(root, "Default/Service Worker/ScriptCache/b", b"56");
        write_file(root, "Default/IndexedDB/db/0001", b"789");

        let opts = ClearLocalDataOptions {
            cookies: false,
            cache: true,
            site_data: true,
            history: false,
        };
        let first = clear_local_data(root, "profile-b", &opts).unwrap();
        assert_eq!(first.removed_entries, 3);
        assert_eq!(first.freed_bytes, 9);

        let second = clear_local_data(root, "profile-b", &opts).unwrap();
        assert_eq!(second.removed_entries, 0);
        assert_eq!(second.freed_bytes, 0);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_targets_without_removing_outside_file() {
        use std::os::unix::fs::symlink;
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let secret = outside.path().join("outside-cookie");
        fs::write(&secret, b"do-not-delete").unwrap();
        fs::create_dir_all(root.path().join("Default")).unwrap();
        symlink(&secret, root.path().join("Default/Cookies")).unwrap();

        let err = clear_local_data(
            root.path(),
            "profile-c",
            &ClearLocalDataOptions {
                cookies: true,
                cache: false,
                site_data: false,
                history: false,
            },
        )
        .expect_err("symlink target must be rejected");
        assert_eq!(err.code, "storage_failed");
        assert!(secret.exists());
    }
}
