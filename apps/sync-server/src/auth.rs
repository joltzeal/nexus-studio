//! Authentication and offline-verifiable capability credentials:
//! 1. **Admin JWT** (HS256): proves ownership of the server (`sub = "admin"`).
//! 2. **Member Token** (`rcn_<base64url>`): shown once on creation/re-issue; only its SHA-256
//!    hex digest is persisted in `sync.sqlite`.
//! 3. **Permission JWT** (EdDSA / Ed25519): short-lived signed capability document (`15m` TTL)
//!    carrying the member's `epoch` and visible `Grant`s, verifiable by clients using the
//!    server's pinned Ed25519 public key.

use anyhow::{Context, Result, bail};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use ed25519_dalek::SigningKey;
use ed25519_dalek::pkcs8::{DecodePrivateKey, EncodePrivateKey};
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::model::Grant;

/// Offline validity window of a signed [`Permission`] document.
pub const PERMISSION_TTL_SECS: u64 = 15 * 60;

pub fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

// ---- Member tokens ----

/// Mint a fresh 256-bit opaque member token prefixed with `rcn_`.
pub fn new_member_token() -> String {
    use rand::RngCore;
    let mut raw = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut raw);
    format!("rcn_{}", URL_SAFE_NO_PAD.encode(raw))
}

/// SHA-256 lowercase hex digest stored in `members.token_hash`.
pub fn token_hash(token: &str) -> String {
    let mut h = Sha256::new();
    h.update(token.as_bytes());
    format!("{:x}", h.finalize())
}

// ---- Admin HS256 JWT ----

#[derive(Serialize, Deserialize)]
struct AdminClaims {
    sub: String,
    iat: u64,
    exp: u64,
}

/// Generate a 256-bit secret persisted in `meta(admin_secret)`.
pub fn new_admin_secret() -> String {
    use rand::RngCore;
    let mut raw = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut raw);
    URL_SAFE_NO_PAD.encode(raw)
}

pub fn mint_admin(secret: &str, ttl_secs: u64) -> Result<String> {
    let now = unix_now();
    let claims = AdminClaims {
        sub: "admin".into(),
        iat: now,
        exp: now.saturating_add(ttl_secs),
    };
    jsonwebtoken::encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(secret.as_bytes()),
    )
    .context("sign admin JWT")
}

/// Reconstruct and validate the admin JWT from its `<header>.<claims>` prefix during `/wire/vouch`.
pub fn admin_token_of(secret: &str, signed: &str) -> Option<String> {
    let sig = jsonwebtoken::crypto::sign(
        signed.as_bytes(),
        &EncodingKey::from_secret(secret.as_bytes()),
        Algorithm::HS256,
    )
    .ok()?;
    let token = format!("{signed}.{sig}");
    is_admin(secret, &token).then_some(token)
}

pub fn is_admin(secret: &str, token: &str) -> bool {
    let mut v = Validation::new(Algorithm::HS256);
    v.set_required_spec_claims(&["exp"]);
    jsonwebtoken::decode::<AdminClaims>(token, &DecodingKey::from_secret(secret.as_bytes()), &v)
        .map(|d| d.claims.sub == "admin")
        .unwrap_or(false)
}

// ---- Ed25519 Permission JWT ----

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Permission {
    pub sub: String,
    pub server_id: String,
    pub epoch: u64,
    pub iat: u64,
    pub exp: u64,
    pub grants: Vec<Grant>,
}

pub struct PermissionKey {
    signing: SigningKey,
}

impl PermissionKey {
    pub fn generate() -> Self {
        let mut csprng = rand::rngs::OsRng;
        PermissionKey {
            signing: SigningKey::generate(&mut csprng),
        }
    }

    pub fn to_pem(&self) -> Result<String> {
        Ok(self
            .signing
            .to_pkcs8_pem(ed25519_dalek::pkcs8::spki::der::pem::LineEnding::LF)
            .context("encode Ed25519 signing key as PEM")?
            .to_string())
    }

    pub fn from_pem(pem: &str) -> Result<Self> {
        let signing = SigningKey::from_pkcs8_pem(pem).context("decode Ed25519 signing key PEM")?;
        Ok(PermissionKey { signing })
    }

    pub fn to_pkcs8_der(&self) -> Result<Vec<u8>> {
        Ok(self
            .signing
            .to_pkcs8_der()
            .context("encode Ed25519 signing key DER")?
            .as_bytes()
            .to_vec())
    }

    pub fn public_raw(&self) -> [u8; 32] {
        self.signing.verifying_key().to_bytes()
    }

    pub fn public_b64(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.signing.verifying_key().to_bytes())
    }

    pub fn sign(&self, p: &Permission) -> Result<String> {
        let pem = self.to_pem()?;
        let key = EncodingKey::from_ed_pem(pem.as_bytes()).context("load EdDSA encoding key")?;
        jsonwebtoken::encode(&Header::new(Algorithm::EdDSA), p, &key).context("sign permission JWT")
    }
}

/// Reference verifier matching client-side Ed25519 verification.
#[cfg_attr(not(test), allow(dead_code))]
pub fn verify_permission(public_b64: &str, token: &str) -> Result<Permission> {
    let raw = URL_SAFE_NO_PAD
        .decode(public_b64.as_bytes())
        .context("public key is not valid base64url")?;
    if raw.len() != 32 {
        bail!("Ed25519 public key must be 32 bytes, got {}", raw.len());
    }
    let key = DecodingKey::from_ed_der(&raw);
    let mut v = Validation::new(Algorithm::EdDSA);
    v.set_required_spec_claims(&["exp"]);
    v.validate_aud = false;
    let data = jsonwebtoken::decode::<Permission>(token, &key, &v)
        .context("permission signature or expiry invalid")?;
    Ok(data.claims)
}

pub fn permission_for(
    member_id: &str,
    server_id: &str,
    epoch: u64,
    grants: Vec<Grant>,
    ttl_secs: u64,
) -> Permission {
    let now = unix_now();
    Permission {
        sub: member_id.into(),
        server_id: server_id.into(),
        epoch,
        iat: now,
        exp: now.saturating_add(ttl_secs),
        grants,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Action, Scope};

    #[test]
    fn member_token_and_wire_hash_agree() {
        let t = new_member_token();
        assert!(t.starts_with("rcn_"));
        assert_eq!(token_hash(&t), raccoon_sync_wire::token_hash(&t));
    }

    #[test]
    fn permission_round_trips_with_ed25519_public_key() {
        let key = PermissionKey::generate();
        let grants = vec![Grant {
            scope: Scope::Namespace {
                namespace: "plugin:studio.account-pool".into(),
            },
            action: Action::Read,
            allow: true,
        }];
        let p = permission_for("m-1", "srv-1", 3, grants, PERMISSION_TTL_SECS);
        let jwt = key.sign(&p).unwrap();
        let decoded = verify_permission(&key.public_b64(), &jwt).unwrap();
        assert_eq!(decoded, p);
        assert!(verify_permission(&PermissionKey::generate().public_b64(), &jwt).is_err());
    }
}
