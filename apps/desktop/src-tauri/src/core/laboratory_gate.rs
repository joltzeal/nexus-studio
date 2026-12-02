use super::network_proxy::NetworkProxyStore;
use base64::{Engine, engine::general_purpose::STANDARD};
use ring::{
    rand::SystemRandom,
    signature::{ED25519, Ed25519KeyPair, KeyPair, UnparsedPublicKey},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::PathBuf;
use std::sync::{
    Arc, Mutex, TryLockError,
    atomic::{AtomicBool, Ordering},
};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const LAB_GATE_BASE_URL: &str = "https://lab.ca-cqt.cfd";
pub const LAB_GATE_ISSUER_ID: &str = "raccoon-lab";
pub const LAB_GATE_KEY_ID: &str = "lab-2026-12-01";
pub const LAB_GATE_PUBLIC_KEY: &str = "XgdHZyjjNixmOP0Vf5ZVVXyJ+Tp5TeVNHXprfjnDElM=";
pub const LAB_GATE_SCOPE: &str = "raccoon.laboratory";

fn lab_gate_base_url() -> &'static str {
    match option_env!("RACCOON_LAB_GATE_BASE_URL") {
        Some(value) if !value.trim().is_empty() => value.trim(),
        _ => LAB_GATE_BASE_URL,
    }
}

fn lab_gate_public_key() -> &'static str {
    match option_env!("RACCOON_LAB_GATE_PUBLIC_KEY") {
        Some(value) if !value.trim().is_empty() => value.trim(),
        _ => LAB_GATE_PUBLIC_KEY,
    }
}

const MAX_RESPONSE_BYTES: u64 = 16 * 1024;
const REFRESH_RETRY_INITIAL: Duration = Duration::from_secs(30);
const REFRESH_RETRY_MAX: Duration = Duration::from_secs(5 * 60);
const RENEWAL_WATCH_DELAY: Duration = Duration::from_secs(60);
const RENEWAL_WATCH_INTERVAL: Duration = Duration::from_secs(30 * 60);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LaboratoryGateError {
    NotActivated,
    InvalidCodeFormat,
    PluginCardRejected,
    Expired,
    Denied,
    Unavailable,
    Storage,
}

impl LaboratoryGateError {
    pub fn message(self) -> &'static str {
        match self {
            Self::NotActivated => "实验室尚未激活，请在「设置 → 实验室」输入 RLAB- 验证码",
            Self::InvalidCodeFormat => {
                "实验室验证码格式无效，请输入 RLAB- 开头、后接 16–32 位字母或数字的验证码"
            }
            Self::PluginCardRejected => {
                "检测到 RAC- 插件激活码；实验室门禁为独立系统，请输入 RLAB- 开头的实验室验证码"
            }
            Self::Expired => "实验室通行授权已到期，请在「设置 → 实验室」续期验证码",
            Self::Denied => "实验室验证码不可用，或该设备授权已被吊销",
            Self::Unavailable => "暂时无法连接实验室门禁核验服务，请检查网络连接后重试",
            Self::Storage => "实验室门禁授权资料无法读取或保存",
        }
    }

    pub fn browser_code(self) -> &'static str {
        match self {
            Self::Unavailable | Self::Storage => "unavailable",
            Self::NotActivated
            | Self::InvalidCodeFormat
            | Self::PluginCardRejected
            | Self::Expired
            | Self::Denied => "auth_required",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LaboratoryLicenseStatus {
    pub state: String,
    pub expires_at: Option<i64>,
    pub device_code: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SignedPassLease {
    payload: PassLeasePayload,
    signature: String,
}

/// Field declaration order MUST match `apps/lab-license-worker/src/index.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PassLeasePayload {
    v: u8,
    pass_id: String,
    scope: String,
    device_public_key: String,
    issued_at: i64,
    expires_at: i64,
    offline_until: i64,
    refresh_after: i64,
    revision: i64,
    key_id: String,
    issuer_id: String,
}

struct LabDevice {
    private_key: Vec<u8>,
    public_key: String,
    lease: Option<SignedPassLease>,
    last_seen_at: i64,
}

struct RefreshBackoff {
    delay: Duration,
    next_at: Instant,
}

pub struct LaboratoryGate {
    path: PathBuf,
    network: Option<NetworkProxyStore>,
    storage_lock: Mutex<()>,
    renewal_lock: Mutex<Option<RefreshBackoff>>,
    watching: AtomicBool,
    #[cfg(test)]
    test_signing_key: Mutex<Option<Vec<u8>>>,
}

impl LaboratoryGate {
    pub fn new(
        path: PathBuf,
        network: Option<NetworkProxyStore>,
    ) -> Result<Self, LaboratoryGateError> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|_| LaboratoryGateError::Storage)?;
        }
        let conn = Connection::open(&path).map_err(|_| LaboratoryGateError::Storage)?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS laboratory_gate_state (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                private_key BLOB NOT NULL,
                public_key TEXT NOT NULL,
                lease_json TEXT,
                last_seen_at INTEGER NOT NULL DEFAULT 0
            );",
        )
        .map_err(|_| LaboratoryGateError::Storage)?;
        Ok(Self {
            path,
            network,
            storage_lock: Mutex::new(()),
            renewal_lock: Mutex::new(None),
            watching: AtomicBool::new(false),
            #[cfg(test)]
            test_signing_key: Mutex::new(None),
        })
    }

    pub fn watch_renewal(self: &Arc<Self>) {
        if self.watching.swap(true, Ordering::SeqCst) {
            return;
        }
        let gate = Arc::clone(self);
        thread::spawn(move || {
            thread::sleep(RENEWAL_WATCH_DELAY);
            loop {
                if gate.status().is_ok_and(|status| status.state != "inactive") {
                    let _ = gate.require();
                }
                thread::sleep(RENEWAL_WATCH_INTERVAL);
            }
        });
    }

    pub fn status(&self) -> Result<LaboratoryLicenseStatus, LaboratoryGateError> {
        let _guard = self
            .storage_lock
            .lock()
            .map_err(|_| LaboratoryGateError::Storage)?;
        let conn = self.connection()?;
        let device = self.device(&conn)?;
        let at = now();
        let (state, expires_at) = match &device.lease {
            None => ("inactive", None),
            Some(lease) => match self.verify_lease(lease, &device, at) {
                Ok(()) if at >= lease.payload.expires_at => {
                    ("expired", Some(lease.payload.expires_at))
                }
                Ok(()) if at >= lease.payload.offline_until => {
                    ("needsConnection", Some(lease.payload.expires_at))
                }
                Ok(()) => ("active", Some(lease.payload.expires_at)),
                Err(_) => ("invalid", None),
            },
        };
        Ok(LaboratoryLicenseStatus {
            state: state.into(),
            expires_at,
            device_code: device.public_key,
        })
    }

    pub fn activate(&self, raw_code: &str) -> Result<LaboratoryLicenseStatus, LaboratoryGateError> {
        let code = normalize_lab_code(raw_code)?;
        let mut retry = self
            .renewal_lock
            .lock()
            .map_err(|_| LaboratoryGateError::Storage)?;
        let device = {
            let _guard = self
                .storage_lock
                .lock()
                .map_err(|_| LaboratoryGateError::Storage)?;
            let conn = self.connection()?;
            self.device(&conn)?
        };
        let reply = self.request(
            "/v1/pass/redeem",
            serde_json::json!({
                "code": code,
                "devicePublicKey": device.public_key,
            }),
            &device,
        )?;
        let _guard = self
            .storage_lock
            .lock()
            .map_err(|_| LaboratoryGateError::Storage)?;
        let conn = self.connection()?;
        let device = self.device(&conn)?;
        let at = now();
        self.verify_usable(&reply, &device, at)?;
        self.save(&conn, &reply, at)?;
        *retry = None;
        Ok(LaboratoryLicenseStatus {
            state: "active".into(),
            expires_at: Some(reply.payload.expires_at),
            device_code: device.public_key,
        })
    }

    pub fn require(&self) -> Result<(), LaboratoryGateError> {
        let mut retry = match self.renewal_lock.try_lock() {
            Ok(guard) => guard,
            Err(TryLockError::WouldBlock) => return self.require_local(),
            Err(TryLockError::Poisoned(_)) => return Err(LaboratoryGateError::Storage),
        };
        let (device, pass_id) = {
            let _guard = self
                .storage_lock
                .lock()
                .map_err(|_| LaboratoryGateError::Storage)?;
            let conn = self.connection()?;
            let device = self.device(&conn)?;
            let at = now();
            let lease = device
                .lease
                .as_ref()
                .ok_or(LaboratoryGateError::NotActivated)?;
            self.verify_unexpired(lease, &device, at)?;
            let refresh_due =
                at >= lease.payload.refresh_after || at >= lease.payload.offline_until;
            let retry_due = retry
                .as_ref()
                .is_none_or(|backoff| Instant::now() >= backoff.next_at);
            if !refresh_due || !retry_due {
                return self.use_local_lease(&conn, lease, at);
            }
            (device.clone_keys_and_lease(), lease.payload.pass_id.clone())
        };

        let refreshed = self
            .request(
                "/v1/pass/refresh",
                serde_json::json!({
                    "passId": pass_id,
                    "devicePublicKey": device.public_key,
                }),
                &device,
            )
            .and_then(|next| {
                self.verify_usable(&next, &device, now())
                    .map_err(|_| LaboratoryGateError::Unavailable)?;
                if next.payload.pass_id != pass_id
                    || device
                        .lease
                        .as_ref()
                        .is_some_and(|old| next.payload.revision < old.payload.revision)
                {
                    return Err(LaboratoryGateError::Unavailable);
                }
                Ok(next)
            });

        match refreshed {
            Ok(next) => {
                let _guard = self
                    .storage_lock
                    .lock()
                    .map_err(|_| LaboratoryGateError::Storage)?;
                let conn = self.connection()?;
                self.save(&conn, &next, now())?;
                *retry = None;
                Ok(())
            }
            Err(LaboratoryGateError::Denied) => {
                let _guard = self
                    .storage_lock
                    .lock()
                    .map_err(|_| LaboratoryGateError::Storage)?;
                self.connection()?
                    .execute(
                        "UPDATE laboratory_gate_state SET lease_json = NULL WHERE id = 1",
                        [],
                    )
                    .map_err(|_| LaboratoryGateError::Storage)?;
                *retry = None;
                Err(LaboratoryGateError::Denied)
            }
            Err(LaboratoryGateError::Unavailable) => {
                let delay = retry.as_ref().map_or(REFRESH_RETRY_INITIAL, |prev| {
                    (prev.delay * 2).min(REFRESH_RETRY_MAX)
                });
                *retry = Some(RefreshBackoff {
                    delay,
                    next_at: Instant::now() + delay,
                });
                self.require_local()
            }
            Err(error) => Err(error),
        }
    }

    pub fn require_local(&self) -> Result<(), LaboratoryGateError> {
        let _guard = self
            .storage_lock
            .lock()
            .map_err(|_| LaboratoryGateError::Storage)?;
        let conn = self.connection()?;
        let device = self.device(&conn)?;
        let lease = device
            .lease
            .as_ref()
            .ok_or(LaboratoryGateError::NotActivated)?;
        let at = now();
        self.verify_unexpired(lease, &device, at)?;
        self.use_local_lease(&conn, lease, at)
    }

    fn connection(&self) -> Result<Connection, LaboratoryGateError> {
        Connection::open(&self.path).map_err(|_| LaboratoryGateError::Storage)
    }

    fn device(&self, conn: &Connection) -> Result<LabDevice, LaboratoryGateError> {
        let stored: Option<(Vec<u8>, String, Option<String>, i64)> = conn
            .query_row(
                "SELECT private_key, public_key, lease_json, last_seen_at
                 FROM laboratory_gate_state WHERE id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()
            .map_err(|_| LaboratoryGateError::Storage)?;

        if let Some((private_key, public_key, lease_json, last_seen_at)) = stored {
            let lease = lease_json
                .map(|raw| serde_json::from_str(&raw).map_err(|_| LaboratoryGateError::Storage))
                .transpose()?;
            return Ok(LabDevice {
                private_key,
                public_key,
                lease,
                last_seen_at,
            });
        }

        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new())
            .map_err(|_| LaboratoryGateError::Storage)?;
        let pair =
            Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).map_err(|_| LaboratoryGateError::Storage)?;
        let public_key = STANDARD.encode(pair.public_key().as_ref());
        let private_key = pkcs8.as_ref().to_vec();
        conn.execute(
            "INSERT INTO laboratory_gate_state (id, private_key, public_key, last_seen_at)
             VALUES (1, ?1, ?2, 0)",
            params![&private_key, &public_key],
        )
        .map_err(|_| LaboratoryGateError::Storage)?;
        Ok(LabDevice {
            private_key,
            public_key,
            lease: None,
            last_seen_at: 0,
        })
    }

    fn save(
        &self,
        conn: &Connection,
        lease: &SignedPassLease,
        at: i64,
    ) -> Result<(), LaboratoryGateError> {
        let json = serde_json::to_string(lease).map_err(|_| LaboratoryGateError::Storage)?;
        conn.execute(
            "UPDATE laboratory_gate_state
             SET lease_json = ?1, last_seen_at = MAX(last_seen_at, ?2)
             WHERE id = 1",
            params![json, at],
        )
        .map_err(|_| LaboratoryGateError::Storage)?;
        Ok(())
    }

    fn use_local_lease(
        &self,
        conn: &Connection,
        lease: &SignedPassLease,
        at: i64,
    ) -> Result<(), LaboratoryGateError> {
        if at >= lease.payload.offline_until {
            return Err(LaboratoryGateError::Unavailable);
        }
        conn.execute(
            "UPDATE laboratory_gate_state SET last_seen_at = ?1
             WHERE id = 1 AND last_seen_at < ?1",
            params![at],
        )
        .map_err(|_| LaboratoryGateError::Storage)?;
        Ok(())
    }

    fn verify_lease(
        &self,
        lease: &SignedPassLease,
        device: &LabDevice,
        at: i64,
    ) -> Result<(), LaboratoryGateError> {
        #[cfg(test)]
        if let Some(pkcs8) = self
            .test_signing_key
            .lock()
            .map_err(|_| LaboratoryGateError::Storage)?
            .as_ref()
        {
            let pair =
                Ed25519KeyPair::from_pkcs8(pkcs8).map_err(|_| LaboratoryGateError::Storage)?;
            let public = STANDARD.encode(pair.public_key().as_ref());
            return verify_signed_payload(lease, device, at, "test-lab-key", &public);
        }
        verify_signed_payload(lease, device, at, LAB_GATE_KEY_ID, lab_gate_public_key())
    }

    fn verify_unexpired(
        &self,
        lease: &SignedPassLease,
        device: &LabDevice,
        at: i64,
    ) -> Result<(), LaboratoryGateError> {
        self.verify_lease(lease, device, at)?;
        if at >= lease.payload.expires_at {
            return Err(LaboratoryGateError::Expired);
        }
        Ok(())
    }

    fn verify_usable(
        &self,
        lease: &SignedPassLease,
        device: &LabDevice,
        at: i64,
    ) -> Result<(), LaboratoryGateError> {
        self.verify_unexpired(lease, device, at)?;
        if at >= lease.payload.offline_until {
            return Err(LaboratoryGateError::Unavailable);
        }
        Ok(())
    }

    fn request(
        &self,
        path: &str,
        input: serde_json::Value,
        device: &LabDevice,
    ) -> Result<SignedPassLease, LaboratoryGateError> {
        let base_url = lab_gate_base_url().trim_end_matches('/');
        let body = serde_json::to_string(&input).map_err(|_| LaboratoryGateError::Storage)?;
        let pair = Ed25519KeyPair::from_pkcs8(&device.private_key)
            .map_err(|_| LaboratoryGateError::Storage)?;
        let timestamp = now().to_string();
        let nonce = uuid::Uuid::new_v4().simple().to_string();
        let hash = format!("{:x}", Sha256::digest(body.as_bytes()));
        let message = format!("v1\nPOST\n{path}\n{timestamp}\n{nonce}\n{hash}");
        let signature = STANDARD.encode(pair.sign(message.as_bytes()).as_ref());

        let proxy = self
            .network
            .as_ref()
            .map(|store| store.get().map_err(|_| LaboratoryGateError::Unavailable))
            .transpose()?
            .unwrap_or_default();
        let endpoint = proxy
            .resolve()
            .map_err(|_| LaboratoryGateError::Unavailable)?;

        let url = format!("{base_url}{path}");
        let (sender, receiver) = std::sync::mpsc::channel();
        thread::spawn(move || {
            let _ = sender.send(post_signed_json(
                &url, body, &timestamp, &nonce, &signature, endpoint,
            ));
        });
        receiver
            .recv()
            .unwrap_or(Err(LaboratoryGateError::Unavailable))
    }

    #[cfg(test)]
    pub fn seed_test_pass(&self) -> Result<(), LaboratoryGateError> {
        let _guard = self
            .storage_lock
            .lock()
            .map_err(|_| LaboratoryGateError::Storage)?;
        let conn = self.connection()?;
        let device = self.device(&conn)?;
        let mut test_key = self
            .test_signing_key
            .lock()
            .map_err(|_| LaboratoryGateError::Storage)?;
        let pkcs8 = match test_key.as_ref() {
            Some(key) => key.clone(),
            None => {
                let key = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new())
                    .map_err(|_| LaboratoryGateError::Storage)?
                    .as_ref()
                    .to_vec();
                *test_key = Some(key.clone());
                key
            }
        };
        let pair = Ed25519KeyPair::from_pkcs8(&pkcs8).map_err(|_| LaboratoryGateError::Storage)?;
        let issued_at = now();
        let payload = PassLeasePayload {
            v: 1,
            pass_id: uuid::Uuid::new_v4().to_string(),
            scope: LAB_GATE_SCOPE.into(),
            device_public_key: device.public_key,
            issued_at,
            expires_at: issued_at + 86_400,
            offline_until: issued_at + 86_400,
            refresh_after: issued_at + 43_200,
            revision: 1,
            key_id: "test-lab-key".into(),
            issuer_id: LAB_GATE_ISSUER_ID.into(),
        };
        let signature = STANDARD.encode(
            pair.sign(&serde_json::to_vec(&payload).map_err(|_| LaboratoryGateError::Storage)?)
                .as_ref(),
        );
        drop(test_key);
        self.save(&conn, &SignedPassLease { payload, signature }, issued_at)
    }

    #[cfg(test)]
    pub fn clear_test_pass(&self) -> Result<(), LaboratoryGateError> {
        let _guard = self
            .storage_lock
            .lock()
            .map_err(|_| LaboratoryGateError::Storage)?;
        self.connection()?
            .execute(
                "UPDATE laboratory_gate_state SET lease_json = NULL WHERE id = 1",
                [],
            )
            .map_err(|_| LaboratoryGateError::Storage)?;
        Ok(())
    }
}

impl LabDevice {
    fn clone_keys_and_lease(&self) -> Self {
        Self {
            private_key: self.private_key.clone(),
            public_key: self.public_key.clone(),
            lease: self.lease.clone(),
            last_seen_at: self.last_seen_at,
        }
    }
}

pub fn normalize_lab_code(raw: &str) -> Result<String, LaboratoryGateError> {
    let trimmed = raw.trim().to_ascii_uppercase();
    if trimmed.starts_with("RAC-") {
        return Err(LaboratoryGateError::PluginCardRejected);
    }
    let Some(suffix) = trimmed.strip_prefix("RLAB-") else {
        return Err(LaboratoryGateError::InvalidCodeFormat);
    };
    if suffix.len() < 16
        || suffix.len() > 32
        || !suffix.bytes().all(|byte| byte.is_ascii_alphanumeric())
    {
        return Err(LaboratoryGateError::InvalidCodeFormat);
    }
    Ok(trimmed)
}

fn verify_signed_payload(
    lease: &SignedPassLease,
    device: &LabDevice,
    at: i64,
    expected_key_id: &str,
    expected_public_key: &str,
) -> Result<(), LaboratoryGateError> {
    let key = STANDARD
        .decode(expected_public_key)
        .map_err(|_| LaboratoryGateError::Storage)?;
    let signature = STANDARD
        .decode(&lease.signature)
        .map_err(|_| LaboratoryGateError::Denied)?;
    let bytes = serde_json::to_vec(&lease.payload).map_err(|_| LaboratoryGateError::Denied)?;
    UnparsedPublicKey::new(&ED25519, key)
        .verify(&bytes, &signature)
        .map_err(|_| LaboratoryGateError::Denied)?;

    let payload = &lease.payload;
    if payload.v != 1
        || payload.scope != LAB_GATE_SCOPE
        || payload.issuer_id != LAB_GATE_ISSUER_ID
        || payload.key_id != expected_key_id
        || payload.device_public_key != device.public_key
        || payload.pass_id.is_empty()
        || payload.revision < 1
        || payload.expires_at <= payload.issued_at
        || payload.offline_until < payload.issued_at
        || payload.offline_until > payload.expires_at
        || payload.refresh_after < payload.issued_at
        || payload.refresh_after > payload.expires_at
        || at + 300 < device.last_seen_at
        || at + 300 < payload.issued_at
    {
        return Err(LaboratoryGateError::Denied);
    }
    Ok(())
}

fn post_signed_json(
    url: &str,
    body: String,
    timestamp: &str,
    nonce: &str,
    signature: &str,
    endpoint: Option<String>,
) -> Result<SignedPassLease, LaboratoryGateError> {
    let mut client = reqwest::blocking::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15));
    if let Some(endpoint) = endpoint {
        let proxy_url = endpoint
            .strip_prefix("socks5://")
            .map(|authority| format!("socks5h://{authority}"))
            .unwrap_or(endpoint);
        client = client
            .proxy(reqwest::Proxy::all(proxy_url).map_err(|_| LaboratoryGateError::Unavailable)?);
    }
    let client = client
        .build()
        .map_err(|_| LaboratoryGateError::Unavailable)?;
    let response = client
        .post(url)
        .header("x-device-time", timestamp)
        .header("x-device-nonce", nonce)
        .header("x-device-signature", signature)
        .header("content-type", "application/json")
        .body(body)
        .send()
        .map_err(|_| LaboratoryGateError::Unavailable)?;

    if response.status().as_u16() == 403 {
        return Err(LaboratoryGateError::Denied);
    }
    if !response.status().is_success()
        || response
            .content_length()
            .is_some_and(|len| len > MAX_RESPONSE_BYTES)
    {
        return Err(LaboratoryGateError::Unavailable);
    }
    let mut bytes = Vec::new();
    response
        .take(MAX_RESPONSE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| LaboratoryGateError::Unavailable)?;
    if bytes.len() as u64 > MAX_RESPONSE_BYTES {
        return Err(LaboratoryGateError::Unavailable);
    }
    serde_json::from_slice(&bytes).map_err(|_| LaboratoryGateError::Unavailable)
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_rlab_codes_and_distinguishes_plugin_cards() {
        let valid = format!("rlab-{}", "a1".repeat(12));
        assert_eq!(
            normalize_lab_code(&valid).unwrap(),
            format!("RLAB-{}", "A1".repeat(12))
        );
        assert_eq!(
            normalize_lab_code("RAC-1234567890ABCDEF1234"),
            Err(LaboratoryGateError::PluginCardRejected)
        );
        assert_eq!(
            normalize_lab_code("RLAB-SHORT"),
            Err(LaboratoryGateError::InvalidCodeFormat)
        );
    }

    #[test]
    fn standalone_laboratory_gate_verifies_seed_and_revocation_without_plugin_store() {
        let dir = tempfile::tempdir().unwrap();
        let gate = LaboratoryGate::new(dir.path().join("raccoon.sqlite"), None).unwrap();
        assert_eq!(gate.status().unwrap().state, "inactive");
        assert_eq!(gate.require_local(), Err(LaboratoryGateError::NotActivated));

        gate.seed_test_pass().unwrap();
        let active = gate.status().unwrap();
        assert_eq!(active.state, "active");
        assert!(active.expires_at.is_some());
        assert!(gate.require_local().is_ok());

        gate.clear_test_pass().unwrap();
        assert_eq!(gate.status().unwrap().state, "inactive");
        assert_eq!(gate.require_local(), Err(LaboratoryGateError::NotActivated));
    }
}
