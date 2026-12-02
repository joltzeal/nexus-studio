//! Machine-local `v2/teams.json` registry of joined teams, personal sync target,
//! device identity, and active space pointer.
//!
//! Tokens (`team_tokens` and `personal_sync.token`) are persisted exclusively inside
//! `<shared_root>/teams.json` (`0600` on Unix) and are NEVER serialized into any view
//! returned to the WebView.

use super::super::workspace_paths::{ActiveSpace, TEAMS_FILE, is_valid_team_vault_id};
use raccoon_sync_model::Grant;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

pub const DEFAULT_DEVICE_NAME: &str = "Raccoon Desktop";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginSyncToggle {
    pub data: bool,
    pub blobs: bool,
}

impl Default for PluginSyncToggle {
    fn default() -> Self {
        Self {
            data: true,
            blobs: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncKindsConfig {
    /// `"all"` | `"selected"`
    pub profiles: String,
    /// `"all"` | `"bound"`
    pub proxies: String,
    pub folders_tags: bool,
    pub bookmarks: bool,
    pub extensions: bool,
    pub automation: bool,
    #[serde(default)]
    pub plugins: HashMap<String, PluginSyncToggle>,
}

impl Default for SyncKindsConfig {
    fn default() -> Self {
        Self {
            profiles: "selected".into(),
            proxies: "bound".into(),
            folders_tags: true,
            bookmarks: true,
            extensions: true,
            automation: true,
            plugins: HashMap::new(),
        }
    }
}

/// Private saved link for `/me` personal multi-device sync.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PersonalSyncSaved {
    pub server: String,
    pub server_id: String,
    pub server_name: String,
    pub member_id: String,
    pub admin: bool,
    pub public_key: String,
    pub token: String,
}

/// Public, token-free projection of `PersonalSyncSaved` exposed to the UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalSyncView {
    pub server: String,
    pub server_id: String,
    pub server_name: String,
    pub member_id: String,
    pub admin: bool,
    pub public_key: String,
}

impl From<&PersonalSyncSaved> for PersonalSyncView {
    fn from(s: &PersonalSyncSaved) -> Self {
        Self {
            server: s.server.clone(),
            server_id: s.server_id.clone(),
            server_name: s.server_name.clone(),
            member_id: s.member_id.clone(),
            admin: s.admin,
            public_key: s.public_key.clone(),
        }
    }
}

/// Metadata of a joined team persisted in `teams.json` (token kept separately in `team_tokens`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedTeam {
    /// Deterministic vault directory key: `hex(sha256(server_pubkey_raw))[..32]`.
    pub id: String,
    pub server_id: String,
    pub name: String,
    pub server: String,
    pub public_key: String,
    pub member_id: String,
    pub member_name: String,
    #[serde(default)]
    pub admin: bool,
    #[serde(default)]
    pub revoked: bool,
    #[serde(default)]
    pub needs_invite: bool,
    #[serde(default)]
    pub floor_epoch: u64,
    #[serde(default)]
    pub floor_iat: u64,
    #[serde(default)]
    pub joined_at: u64,
    #[serde(default)]
    pub cached_grants: Vec<Grant>,
}

impl SavedTeam {
    pub fn usable(&self) -> bool {
        !self.revoked && !self.needs_invite
    }
}

/// Token-free team view sent to the frontend.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamView {
    pub id: String,
    pub server_id: String,
    pub name: String,
    pub server: String,
    pub public_key: String,
    pub member_id: String,
    pub member_name: String,
    pub admin: bool,
    pub revoked: bool,
    pub needs_invite: bool,
    pub joined_at: u64,
    /// Last verified permission grants, so the UI can pre-check writes (the server still decides).
    pub grants: Vec<Grant>,
}

impl From<&SavedTeam> for TeamView {
    fn from(t: &SavedTeam) -> Self {
        Self {
            id: t.id.clone(),
            server_id: t.server_id.clone(),
            name: t.name.clone(),
            server: t.server.clone(),
            public_key: t.public_key.clone(),
            member_id: t.member_id.clone(),
            member_name: t.member_name.clone(),
            admin: t.admin,
            revoked: t.revoked,
            needs_invite: t.needs_invite,
            joined_at: t.joined_at,
            grants: t.cached_grants.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SavedRegistry {
    #[serde(default)]
    pub active_space: ActiveSpace,
    #[serde(default)]
    pub device_id: String,
    #[serde(default)]
    pub device_name: String,
    #[serde(default)]
    pub machine: String,
    #[serde(default)]
    pub kinds: SyncKindsConfig,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub personal_sync: Option<PersonalSyncSaved>,
    #[serde(default)]
    pub teams: Vec<SavedTeam>,
    #[serde(default)]
    pub team_tokens: HashMap<String, String>,
}

pub struct TeamsRegistryStore {
    path: PathBuf,
    lock: Mutex<()>,
}

impl TeamsRegistryStore {
    pub fn new(shared_root: &Path) -> Self {
        Self {
            path: shared_root.join(TEAMS_FILE),
            lock: Mutex::new(()),
        }
    }

    pub fn load(&self) -> Result<SavedRegistry, String> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        self.load_unlocked()
    }

    pub fn update<T>(
        &self,
        f: impl FnOnce(&mut SavedRegistry) -> Result<T, String>,
    ) -> Result<T, String> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut reg = self.load_unlocked()?;
        let out = f(&mut reg)?;
        self.save_unlocked(&reg)?;
        Ok(out)
    }

    fn load_unlocked(&self) -> Result<SavedRegistry, String> {
        let mut reg: SavedRegistry = match fs::read(&self.path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|_| "teams.json 格式已损坏，无法读取团队配置".to_string())?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => SavedRegistry::default(),
            Err(_) => return Err("无法读取 teams.json 团队配置文件".into()),
        };

        let mut dirty = false;
        let here = machine_fingerprint(&self.path);
        if reg.device_id.is_empty() || (!reg.machine.is_empty() && reg.machine != here) {
            reg.device_id = Uuid::new_v4().to_string();
            dirty = true;
        }
        if reg.machine != here {
            reg.machine = here;
            dirty = true;
        }
        if reg.device_name.trim().is_empty() {
            reg.device_name = default_device_name();
            dirty = true;
        }
        if let ActiveSpace::Team { ref id } = reg.active_space {
            let valid = is_valid_team_vault_id(id)
                && reg
                    .teams
                    .iter()
                    .any(|t| &t.id == id && t.usable() && reg.team_tokens.contains_key(id));
            if !valid {
                reg.active_space = ActiveSpace::Personal;
                dirty = true;
            }
        }
        if dirty {
            self.save_unlocked(&reg)?;
        }
        Ok(reg)
    }

    fn save_unlocked(&self, reg: &SavedRegistry) -> Result<(), String> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|_| "无法创建团队配置目录")?;
        }
        let tmp = self.path.with_extension("json.tmp");
        let bytes = serde_json::to_vec_pretty(reg).map_err(|_| "无法序列化团队配置".to_string())?;
        {
            #[cfg(unix)]
            let mut file = {
                use std::os::unix::fs::OpenOptionsExt;
                fs::OpenOptions::new()
                    .create(true)
                    .truncate(true)
                    .write(true)
                    .mode(0o600)
                    .open(&tmp)
                    .map_err(|_| "无法写入团队配置临时文件")?
            };
            #[cfg(not(unix))]
            let mut file = fs::File::create(&tmp).map_err(|_| "无法写入团队配置临时文件")?;

            file.write_all(&bytes).map_err(|_| "无法写入团队配置内容")?;
            file.sync_all().map_err(|_| "无法刷盘团队配置")?;
        }
        if fs::rename(&tmp, &self.path).is_err() {
            let _ = fs::remove_file(&self.path);
            fs::rename(&tmp, &self.path).map_err(|_| "无法保存团队配置文件")?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&self.path, fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }
}

/// Derive a collision-free 32-hex-character vault directory ID from the server's verified
/// 32-byte Ed25519 public key (`hex(sha256(pubkey_raw))[..32]`).
pub fn derive_team_vault_id(public_key_b64: &str) -> Result<String, String> {
    let raw = raccoon_sync_wire::key_from_text(public_key_b64)
        .ok_or_else(|| "服务端 Ed25519 公钥无效".to_string())?;
    let digest = format!("{:x}", Sha256::digest(raw));
    Ok(digest[..32].to_owned())
}

/// Parse either `<server_url>#<token>` or `(server, token)` into normalized `(base_url, token)`.
pub fn parse_server_and_token(
    server_or_invite: &str,
    explicit_token: Option<&str>,
) -> Result<(String, String), String> {
    let trimmed = server_or_invite.trim();
    let (raw_server, raw_token) = match explicit_token.map(str::trim).filter(|s| !s.is_empty()) {
        Some(tok) => (trimmed.split('#').next().unwrap_or(trimmed), tok),
        None => trimmed.split_once('#').ok_or_else(|| {
            "请输入完整的服务端邀请串（形如 http://host:8787#<token>）".to_string()
        })?,
    };
    let server = normalize_server_url(raw_server)?;
    let token = raw_token.trim();
    if token.is_empty() || token.chars().any(char::is_whitespace) {
        return Err("访问令牌格式无效".into());
    }
    Ok((server, token.to_owned()))
}

pub fn normalize_server_url(raw: &str) -> Result<String, String> {
    let s = raw.trim().trim_end_matches('/');
    if s.is_empty() {
        return Err("服务端地址不能为空".into());
    }
    let with_scheme = if s.contains("://") {
        s.to_owned()
    } else {
        format!("http://{s}")
    };
    let parsed = url::Url::parse(&with_scheme).map_err(|_| "服务端地址格式无效".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("服务端地址仅支持 http:// 或 https://".into());
    }
    let Some(host) = parsed.host_str() else {
        return Err("服务端地址缺少主机名或 IP".into());
    };
    let port = parsed.port().unwrap_or(8787);
    let formatted_host = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_owned()
    };
    Ok(format!("{}://{formatted_host}:{port}", parsed.scheme()))
}

fn default_device_name() -> String {
    for var in ["COMPUTERNAME", "HOSTNAME"] {
        if let Ok(val) = std::env::var(var) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return trimmed.chars().take(64).collect();
            }
        }
    }
    DEFAULT_DEVICE_NAME.into()
}

fn machine_fingerprint(path: &Path) -> String {
    let mut h = Sha256::new();
    h.update(std::env::consts::OS.as_bytes());
    h.update(b":");
    h.update(std::env::consts::ARCH.as_bytes());
    h.update(b":");
    h.update(default_device_name().as_bytes());
    h.update(b":");
    h.update(path.to_string_lossy().as_bytes());
    let hex = format!("{:x}", h.finalize());
    hex[..24].to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vault_id_is_deterministic_per_ed25519_pubkey_and_views_omit_tokens() {
        let key_a = raccoon_sync_wire::key_text(&[7u8; 32]);
        let key_b = raccoon_sync_wire::key_text(&[9u8; 32]);
        let id_a1 = derive_team_vault_id(&key_a).unwrap();
        let id_a2 = derive_team_vault_id(&key_a).unwrap();
        let id_b = derive_team_vault_id(&key_b).unwrap();
        assert_eq!(id_a1, id_a2);
        assert_ne!(id_a1, id_b);
        assert!(is_valid_team_vault_id(&id_a1));

        let saved = PersonalSyncSaved {
            server: "http://203.0.113.10:8787".into(),
            server_id: "srv-1".into(),
            server_name: "Studio".into(),
            member_id: "admin".into(),
            admin: true,
            public_key: key_a,
            token: "rcn_super_secret_token".into(),
        };
        let json = serde_json::to_string(&PersonalSyncView::from(&saved)).unwrap();
        assert!(!json.contains("rcn_super_secret_token"));
        assert!(!json.contains("token"));
    }

    #[test]
    fn invite_parser_normalizes_host_and_default_port() {
        let (srv, tok) = parse_server_and_token("203.0.113.5:8787/#rcn_abc123", None).unwrap();
        assert_eq!(srv, "http://203.0.113.5:8787");
        assert_eq!(tok, "rcn_abc123");

        let (srv2, tok2) = parse_server_and_token("10.0.0.8", Some("rcn_xyz")).unwrap();
        assert_eq!(srv2, "http://10.0.0.8:8787");
        assert_eq!(tok2, "rcn_xyz");
    }
}
