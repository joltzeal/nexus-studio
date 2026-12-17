//! Password-sealed Profile records and local browser data.
//!
//! The business record stays readable for list, folder and plugin ownership.
//! Its fingerprint, proxy binding, extensions, notes and start URL move into
//! an AES-256-GCM blob. The browser data directory is sealed with a separate
//! random key stored inside that blob, so changing the password never rewrites
//! the (potentially very large) archive.

use super::browser::provider::{BrowserError, BrowserResult, ProxyMode};
use super::transfer_archive;
use super::window_store::{WindowRecord, WindowSettings};
use base64::{Engine, engine::general_purpose};
use ring::{
    aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey},
    pbkdf2,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::num::NonZeroU32;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub const MIN_PASSWORD_CHARS: usize = 8;
const MAX_PASSWORD_BYTES: usize = 1024;
const SALT_BYTES: usize = 32;
const NONCE_BYTES: usize = 12;
const KEY_BYTES: usize = 32;
const VERSION: u32 = 1;
const AAD_PREFIX: &[u8] = b"raccoon-profile-vault-v1";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Envelope {
    version: u32,
    salt: String,
    nonce: String,
    ciphertext: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Secret {
    record: WindowRecord,
    data_key: String,
}

pub struct SealedData {
    pub key: Vec<u8>,
    quarantine: PathBuf,
}

pub struct ProfileVault {
    workspace_root: PathBuf,
}

impl ProfileVault {
    pub fn new(workspace_root: PathBuf) -> Self {
        Self { workspace_root }
    }

    fn protected_dir(&self) -> PathBuf {
        self.workspace_root.join("protected")
    }

    pub fn archive_path(&self, id: &str) -> BrowserResult<PathBuf> {
        Uuid::parse_str(id).map_err(|_| BrowserError::new("invalid_config", "Profile 标识无效"))?;
        Ok(self.protected_dir().join(format!("{id}.data")))
    }

    fn quarantine_path(&self, id: &str) -> BrowserResult<PathBuf> {
        Ok(self.protected_dir().join(format!("{id}.plain")))
    }

    pub fn has_archive(&self, id: &str) -> bool {
        self.archive_path(id).is_ok_and(|path| path.is_file())
    }

    /// Encrypt the browser directory and move the plaintext aside. The caller
    /// commits the sealed record and then calls `finalize_protect`, or rolls
    /// back if the database write fails.
    pub fn protect_data(&self, id: &str, data_dir: &Path) -> BrowserResult<SealedData> {
        if !data_dir.exists() {
            fs::create_dir_all(data_dir).map_err(|_| sealed_io("无法创建 Profile 数据目录"))?;
        }
        let meta = fs::symlink_metadata(data_dir)
            .map_err(|_| BrowserError::new("profile_data_missing", "Profile 数据目录不存在"))?;
        if !meta.is_dir() || meta.file_type().is_symlink() {
            return Err(BrowserError::new(
                "invalid_config",
                "Profile 数据目录不是普通目录",
            ));
        }
        fs::create_dir_all(self.protected_dir()).map_err(|_| sealed_io("无法创建密封目录"))?;
        let archive = self.archive_path(id)?;
        let quarantine = self.quarantine_path(id)?;
        if archive.exists() || quarantine.exists() {
            return Err(BrowserError::new(
                "profile_busy",
                "Profile 已有密封数据，请先完成上一次操作",
            ));
        }
        let key = random_bytes(KEY_BYTES)?;
        let temp = archive.with_extension("data.tmp");
        let _ = fs::remove_file(&temp);
        clean_chromium_singleton_artifacts(data_dir);
        transfer_archive::pack(data_dir, &temp, &archive_password(&key))
            .map_err(|_| sealed_io("无法密封 Profile 浏览器数据"))?;
        if fs::rename(&temp, &archive).is_err() {
            let _ = fs::remove_file(&temp);
            return Err(sealed_io("无法保存 Profile 密封数据"));
        }
        if fs::rename(data_dir, &quarantine).is_err() {
            let _ = fs::remove_file(&archive);
            return Err(sealed_io("无法移走 Profile 明文数据"));
        }
        Ok(SealedData { key, quarantine })
    }

    pub fn finalize_protect(&self, sealed: SealedData) {
        let _ = fs::remove_dir_all(sealed.quarantine);
    }

    pub fn rollback_protect(&self, id: &str, sealed: SealedData, data_dir: &Path) {
        let _ = self
            .archive_path(id)
            .and_then(|archive| fs::remove_file(archive).map_err(|_| sealed_io("回滚失败")));
        let _ = fs::rename(sealed.quarantine, data_dir);
    }

    /// Restore the browser directory for one launch/edit session. A valid
    /// directory already present (`create.json` intact) is a crash leftover
    /// and is reused so it can be cleanly resealed without losing data.
    pub fn unseal_data(&self, id: &str, data_dir: &Path, key: &[u8]) -> BrowserResult<()> {
        let archive = self.archive_path(id)?;
        if data_dir.exists() {
            if data_dir.join("create.json").is_file() {
                return Ok(());
            }
            if !archive.is_file() {
                return Err(BrowserError::new(
                    "profile_data_missing",
                    "Profile 明文目录不完整且浏览器数据归档缺失",
                ));
            }
            let meta = fs::symlink_metadata(data_dir)
                .map_err(|_| sealed_io("无法检查残留 Profile 数据目录"))?;
            if meta.file_type().is_symlink() || meta.is_file() {
                fs::remove_file(data_dir)
                    .map_err(|_| sealed_io("无法清理残留 Profile 数据文件"))?;
            } else {
                fs::remove_dir_all(data_dir)
                    .map_err(|_| sealed_io("无法清理不完整的残留 Profile 数据目录"))?;
            }
        }
        if !archive.is_file() {
            return Err(BrowserError::new(
                "profile_data_missing",
                "Profile 密码记录存在，但浏览器数据归档缺失",
            ));
        }
        let parent = data_dir
            .parent()
            .ok_or_else(|| sealed_io("Profile 数据目录无效"))?;
        fs::create_dir_all(parent).map_err(|_| sealed_io("无法创建 Profile 数据目录"))?;
        let opening = data_dir.with_extension(format!("opening-{}", Uuid::new_v4().simple()));
        let _ = fs::remove_dir_all(&opening);
        transfer_archive::unpack(&archive, &opening, &archive_password(key))
            .map_err(|_| sealed_io("无法解压 Profile 密封数据"))?;
        if fs::rename(&opening, data_dir).is_err() {
            let _ = fs::remove_dir_all(&opening);
            return Err(sealed_io("无法恢复 Profile 浏览器数据"));
        }
        Ok(())
    }

    /// Seal the live browser directory again and remove the plaintext.
    pub fn seal_data(&self, id: &str, data_dir: &Path, key: &[u8]) -> BrowserResult<()> {
        if !data_dir.exists() {
            return Ok(());
        }
        let archive = self.archive_path(id)?;
        let temp = archive.with_extension("data.tmp");
        let backup = archive.with_extension("data.bak");
        let quarantine = self.quarantine_path(id)?;
        let _ = fs::remove_file(&temp);
        let _ = fs::remove_file(&backup);
        let _ = fs::remove_dir_all(&quarantine);
        clean_chromium_singleton_artifacts(data_dir);
        transfer_archive::pack(data_dir, &temp, &archive_password(key))
            .map_err(|_| sealed_io("无法重新密封 Profile 浏览器数据"))?;
        if fs::rename(data_dir, &quarantine).is_err() {
            let _ = fs::remove_file(&temp);
            return Err(sealed_io("无法移走 Profile 明文数据"));
        }
        let had_archive = archive.is_file();
        if had_archive && fs::rename(&archive, &backup).is_err() {
            let _ = fs::rename(&quarantine, data_dir);
            let _ = fs::remove_file(&temp);
            return Err(sealed_io("无法保留旧的 Profile 密封数据"));
        }
        if fs::rename(&temp, &archive).is_err() {
            if had_archive {
                let _ = fs::rename(&backup, &archive);
            }
            let _ = fs::rename(&quarantine, data_dir);
            let _ = fs::remove_file(&temp);
            return Err(sealed_io("无法保存 Profile 密封数据"));
        }
        if had_archive {
            let _ = fs::remove_file(&backup);
        }
        if fs::remove_dir_all(&quarantine).is_err() {
            return Err(BrowserError::new(
                "sealed_cleanup_failed",
                "数据已重新密封，但旧明文目录未能完全删除",
            ));
        }
        Ok(())
    }

    pub fn remove_data(&self, id: &str) {
        if let Ok(path) = self.archive_path(id) {
            let _ = fs::remove_file(path);
        }
        if let Ok(path) = self.quarantine_path(id) {
            let _ = fs::remove_dir_all(path);
        }
    }
}

pub fn seal_record(
    record: &WindowRecord,
    data_key: &[u8],
    password: &str,
) -> BrowserResult<String> {
    check_password(password)?;
    if data_key.len() != KEY_BYTES {
        return Err(sealed_io("Profile 数据密钥无效"));
    }
    let mut salt = [0u8; SALT_BYTES];
    let mut nonce = [0u8; NONCE_BYTES];
    let random = SystemRandom::new();
    random
        .fill(&mut salt)
        .and_then(|_| random.fill(&mut nonce))
        .map_err(|_| sealed_io("无法生成 Profile 密封随机数"))?;
    let mut secret = serde_json::to_vec(&Secret {
        record: record.clone(),
        data_key: general_purpose::URL_SAFE_NO_PAD.encode(data_key),
    })
    .map_err(|_| sealed_io("无法编码 Profile 密封数据"))?;
    key(password, &salt)?
        .seal_in_place_append_tag(
            Nonce::assume_unique_for_key(nonce),
            Aad::from(aad(&record.id)),
            &mut secret,
        )
        .map_err(|_| sealed_io("无法加密 Profile 密封数据"))?;
    serde_json::to_string(&Envelope {
        version: VERSION,
        salt: general_purpose::STANDARD.encode(salt),
        nonce: general_purpose::STANDARD.encode(nonce),
        ciphertext: general_purpose::STANDARD.encode(secret),
    })
    .map_err(|_| sealed_io("无法保存 Profile 密封数据"))
}

pub fn open_record(
    sealed: &str,
    password: &str,
    profile_id: &str,
) -> BrowserResult<(WindowRecord, Vec<u8>)> {
    check_password(password)?;
    if sealed.len() > 16 * 1024 * 1024 {
        return Err(invalid_password());
    }
    let envelope: Envelope = serde_json::from_str(sealed).map_err(|_| invalid_password())?;
    if envelope.version != VERSION {
        return Err(BrowserError::new(
            "unsupported",
            "Profile 密封数据版本不受支持",
        ));
    }
    let salt = general_purpose::STANDARD
        .decode(envelope.salt)
        .map_err(|_| invalid_password())?;
    let nonce = general_purpose::STANDARD
        .decode(envelope.nonce)
        .map_err(|_| invalid_password())?;
    let mut ciphertext = general_purpose::STANDARD
        .decode(envelope.ciphertext)
        .map_err(|_| invalid_password())?;
    if salt.len() != SALT_BYTES || nonce.len() != NONCE_BYTES {
        return Err(invalid_password());
    }
    let nonce: [u8; NONCE_BYTES] = nonce.try_into().map_err(|_| invalid_password())?;
    let plain = key(password, &salt)?
        .open_in_place(
            Nonce::assume_unique_for_key(nonce),
            Aad::from(aad(profile_id)),
            &mut ciphertext,
        )
        .map_err(|_| invalid_password())?;
    let mut secret: Secret = serde_json::from_slice(plain).map_err(|_| invalid_password())?;
    if secret.record.id != profile_id || secret.record.binding.profile_id != profile_id {
        return Err(invalid_password());
    }
    let data_key = general_purpose::URL_SAFE_NO_PAD
        .decode(secret.data_key)
        .map_err(|_| invalid_password())?;
    if data_key.len() != KEY_BYTES {
        return Err(invalid_password());
    }
    secret.record.protected = true;
    Ok((secret.record, data_key))
}

fn clean_chromium_singleton_artifacts(data_dir: &Path) {
    const TRANSIENT_LOCKS: &[&str] = &[
        "SingletonLock",
        "SingletonCookie",
        "SingletonSocket",
        "RunningChromeVersion",
    ];
    for dir in [data_dir.to_path_buf(), data_dir.join("user-data")] {
        for name in TRANSIENT_LOCKS {
            let path = dir.join(name);
            if let Ok(meta) = fs::symlink_metadata(&path)
                && !meta.is_dir()
            {
                let _ = fs::remove_file(&path);
            }
        }
    }
}

pub fn stub_of(record: &WindowRecord) -> WindowRecord {
    let mut stub = record.clone();
    stub.protected = true;
    stub.color = record.effective_color();
    stub.pinned = record.effective_pinned();
    stub.tag_ids = record.tag_ids.clone().or_else(|| record.legacy_tag_ids());
    stub.extension_ids = None;
    stub.proxy = None;
    stub.proxy_id = None;
    stub.proxy_plugin = None;
    stub.proxy_endpoint = None;
    stub.proxy_mode = ProxyMode::Direct;
    stub.settings = WindowSettings {
        platform: record.settings.platform.clone(),
        note: String::new(),
        geoip: false,
        timezone: String::new(),
        locale: String::new(),
        viewport: "default".into(),
        fingerprint_seed: record.settings.fingerprint_seed,
        alias_engine: record.settings.alias_engine.clone(),
        operating_system: record.settings.operating_system.clone(),
        cpu_cores: record.settings.cpu_cores,
        start_url: String::new(),
        extra_launch_args: String::new(),
        shardbrowser_camera: None,
        shardbrowser: None,
        cloakbrowser: None,
        bitbrowser: None,
        camoufox: None,
        aliasmode: None,
    };
    stub
}

fn check_password(password: &str) -> BrowserResult<()> {
    if password.chars().count() < MIN_PASSWORD_CHARS {
        return Err(BrowserError::new(
            "password_too_short",
            "Profile 密码至少需要 8 个字符",
        ));
    }
    if password.len() > MAX_PASSWORD_BYTES {
        return Err(BrowserError::new("invalid_config", "Profile 密码过长"));
    }
    Ok(())
}

fn key(password: &str, salt: &[u8]) -> BrowserResult<LessSafeKey> {
    let mut bytes = [0u8; KEY_BYTES];
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        NonZeroU32::new(600_000).ok_or_else(invalid_password)?,
        salt,
        password.as_bytes(),
        &mut bytes,
    );
    let result = UnboundKey::new(&AES_256_GCM, &bytes).map_err(|_| invalid_password());
    bytes.fill(0);
    result.map(LessSafeKey::new).map_err(|_| invalid_password())
}

fn aad(profile_id: &str) -> Vec<u8> {
    let mut value = AAD_PREFIX.to_vec();
    value.push(0);
    value.extend_from_slice(profile_id.as_bytes());
    value
}

fn random_bytes(length: usize) -> BrowserResult<Vec<u8>> {
    let mut value = vec![0u8; length];
    SystemRandom::new()
        .fill(&mut value)
        .map_err(|_| sealed_io("无法生成 Profile 数据密钥"))?;
    Ok(value)
}

fn archive_password(key: &[u8]) -> String {
    general_purpose::URL_SAFE_NO_PAD.encode(key)
}

fn invalid_password() -> BrowserError {
    BrowserError::new("invalid_password", "密码错误或 Profile 密封数据损坏")
}

fn sealed_io(message: &str) -> BrowserError {
    BrowserError::new("storage_failed", message)
}
