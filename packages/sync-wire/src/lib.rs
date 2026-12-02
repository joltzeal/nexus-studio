//! Zero-certificate encrypted wire link between Raccoon clients and `raccoon-sync-server`.
//!
//! Server addresses remain plain `http://host:port` (IP, LAN, Docker port, or tunnel)
//! with zero domain or X.509 certificate setup:
//! 1. Only [`HEALTH`] (`GET /health`) and [`PATH`] (`GET /wire` with `Upgrade: raccoon-tls/1`)
//!    are served in cleartext; any other plain HTTP request receives `426 Upgrade Required`.
//! 2. Once `101 Switching Protocols` is sent, TLS 1.3 runs on the upgraded socket using
//!    the server's Ed25519 signing key as an RFC 7250 Raw Public Key.
//! 3. Clients that already joined pin that 32-byte Ed25519 public key (`Pin::to`) and
//!    reject any other server key. Clients connecting for the first time learn the presented
//!    key (`Pin::learn`) and call [`VOUCH`] (`POST /wire/vouch`) to verify an HMAC proof bound
//!    to both the token's hash and the presented server public key *before* transmitting the
//!    bearer token itself.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::{digest, hmac};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{
    CryptoProvider, WebPkiSupportedAlgorithms, verify_tls13_signature_with_raw_key,
};
use rustls::pki_types::{
    CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName, SubjectPublicKeyInfoDer,
    UnixTime,
};
use rustls::server::AlwaysResolvesServerRawPublicKeys;
use rustls::sign::CertifiedKey;
use rustls::{CertificateError, DigitallySignedStruct, Error, SignatureScheme};
use serde::{Deserialize, Serialize};

/// HTTP path where clients request the TLS 1.3 raw-public-key protocol switch.
pub const PATH: &str = "/wire";
/// Value carried in the `Upgrade` header in both directions.
pub const UPGRADE: &str = "raccoon-tls/1";
/// Health probe path served both in cleartext and inside TLS.
pub const HEALTH: &str = "/health";
/// Inside TLS: challenge-response endpoint proving the server holds the token before the client sends it.
pub const VOUCH: &str = "/wire/vouch";
/// Machine-readable error code returned when a client speaks plain HTTP to a protected route.
pub const PLAIN_REFUSED: &str = "upgrade_required";
/// Machine-readable error code returned when `/wire/vouch` names an unknown token.
pub const UNKNOWN_TOKEN: &str = "unknown_token";

/// Raw 32-byte Ed25519 public key.
pub type Key = [u8; 32];

/// ASN.1 DER prefix of an Ed25519 `SubjectPublicKeyInfo` preceding the 32 key bytes.
const ED25519_SPKI: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];

/// Encode a raw 32-byte Ed25519 public key as a 44-byte DER `SubjectPublicKeyInfo`.
pub fn spki(key: &Key) -> Vec<u8> {
    let mut out = Vec::with_capacity(ED25519_SPKI.len() + key.len());
    out.extend_from_slice(&ED25519_SPKI);
    out.extend_from_slice(key);
    out
}

fn key_of(spki_der: &[u8]) -> Option<Key> {
    spki_der.strip_prefix(&ED25519_SPKI)?.try_into().ok()
}

/// Encode a raw 32-byte Ed25519 public key as unpadded base64url text.
pub fn key_text(key: &Key) -> String {
    URL_SAFE_NO_PAD.encode(key)
}

/// Parse an unpadded base64url Ed25519 public key string.
pub fn key_from_text(text: &str) -> Option<Key> {
    URL_SAFE_NO_PAD.decode(text.trim()).ok()?.try_into().ok()
}

fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/// Build the server's TLS 1.3 configuration using its PKCS#8 DER Ed25519 key as a raw public key,
/// returning both the `ServerConfig` and the 32-byte public half.
pub fn server_config(pkcs8: &[u8]) -> Result<(Arc<rustls::ServerConfig>, Key), Error> {
    let p = provider();
    let signer =
        p.key_provider
            .load_private_key(PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(
                pkcs8.to_vec(),
            )))?;
    let shown = signer
        .public_key()
        .ok_or_else(|| Error::General("signing key has no public half".into()))?;
    let key = key_of(shown.as_ref())
        .ok_or_else(|| Error::General("not an Ed25519 signing key".into()))?;
    let certified = Arc::new(CertifiedKey::new(
        vec![CertificateDer::from(spki(&key))],
        signer,
    ));
    let cfg = rustls::ServerConfig::builder_with_provider(p)
        .with_protocol_versions(&[&rustls::version::TLS13])?
        .with_no_client_auth()
        .with_cert_resolver(Arc::new(AlwaysResolvesServerRawPublicKeys::new(certified)));
    Ok((Arc::new(cfg), key))
}

/// Server public-key pin held by a client connection pool.
///
/// `Pin::to` enforces a known server key strictly; `Pin::learn` records the key shown on
/// the first handshake (for `/wire/vouch` verification) and holds every subsequent connection to it.
#[derive(Debug)]
pub struct Pin {
    key: Mutex<Option<Key>>,
    other: AtomicBool,
}

impl Pin {
    pub fn to(key: Key) -> Arc<Pin> {
        Arc::new(Pin {
            key: Mutex::new(Some(key)),
            other: AtomicBool::new(false),
        })
    }

    pub fn learn() -> Arc<Pin> {
        Arc::new(Pin {
            key: Mutex::new(None),
            other: AtomicBool::new(false),
        })
    }

    /// Return the pinned or learned server Ed25519 public key, if established.
    pub fn key(&self) -> Option<Key> {
        *self.key.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Whether a peer presented a different key than the pinned one and was rejected.
    pub fn saw_another(&self) -> bool {
        self.other.load(Ordering::SeqCst)
    }
}

/// Build the client's TLS 1.3 configuration pinned to `pin` using RFC 7250 raw public keys.
pub fn client_config(pin: Arc<Pin>) -> Arc<rustls::ClientConfig> {
    let p = provider();
    let algs = p.signature_verification_algorithms;
    let mut cfg = rustls::ClientConfig::builder_with_provider(p)
        .with_protocol_versions(&[&rustls::version::TLS13])
        .expect("ring provider supports TLS 1.3")
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(Held { pin, algs }))
        .with_no_client_auth();
    cfg.enable_sni = false;
    Arc::new(cfg)
}

#[derive(Debug)]
struct Held {
    pin: Arc<Pin>,
    algs: WebPkiSupportedAlgorithms,
}

impl ServerCertVerifier for Held {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        _name: &ServerName<'_>,
        _ocsp: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        let shown = key_of(end_entity.as_ref())
            .filter(|_| intermediates.is_empty())
            .ok_or(Error::InvalidCertificate(CertificateError::BadEncoding))?;
        let mut held = self.pin.key.lock().unwrap_or_else(|e| e.into_inner());
        match *held {
            Some(k) if k == shown => {}
            Some(_) => {
                self.pin.other.store(true, Ordering::SeqCst);
                return Err(Error::InvalidCertificate(
                    CertificateError::ApplicationVerificationFailure,
                ));
            }
            None => *held = Some(shown),
        }
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        Err(Error::General(
            "TLS 1.2 is not permitted on raccoon-tls/1".into(),
        ))
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        if dss.scheme != SignatureScheme::ED25519 {
            return Err(Error::General(
                "server handshake signature must use Ed25519".into(),
            ));
        }
        verify_tls13_signature_with_raw_key(
            message,
            &SubjectPublicKeyInfoDer::from(cert.as_ref()),
            dss,
            &self.algs,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        vec![SignatureScheme::ED25519]
    }

    fn requires_raw_public_keys(&self) -> bool {
        true
    }
}

// ---- Pre-authentication server token possession proof (/wire/vouch) ----

/// SHA-256 hex digest of an opaque member/admin token, matching what the server stores.
pub fn token_hash(token: &str) -> String {
    hex(digest::digest(&digest::SHA256, token.as_bytes()).as_ref())
}

/// Non-reversible identifier derived from `token_hash` so `/wire/vouch` can name a member token
/// without revealing either the raw token or the database's `token_hash` to an untrusted server.
pub fn key_id(token_hash: &str) -> String {
    let mut ctx = digest::Context::new(&digest::SHA256);
    ctx.update(b"raccoon-wire/1 key id\0");
    ctx.update(token_hash.as_bytes());
    hex(ctx.finish().as_ref())
}

fn proof_key(token_hash: &str) -> hmac::Key {
    let mut ctx = digest::Context::new(&digest::SHA256);
    ctx.update(b"raccoon-wire/1 proof key\0");
    ctx.update(token_hash.as_bytes());
    hmac::Key::new(hmac::HMAC_SHA256, ctx.finish().as_ref())
}

fn proof_message(challenge: &[u8], server_key: &Key) -> Vec<u8> {
    let mut m = b"raccoon-wire/1 vouch\0".to_vec();
    m.extend_from_slice(challenge);
    m.extend_from_slice(server_key);
    m
}

/// Compute the HMAC-SHA256 proof binding `token_hash`, `challenge`, and `server_key`.
pub fn proof(token_hash: &str, challenge: &[u8], server_key: &Key) -> Vec<u8> {
    hmac::sign(
        &proof_key(token_hash),
        &proof_message(challenge, server_key),
    )
    .as_ref()
    .to_vec()
}

/// Constant-time verification of a `/wire/vouch` proof.
pub fn proof_holds(token_hash: &str, challenge: &[u8], server_key: &Key, got: &[u8]) -> bool {
    hmac::verify(
        &proof_key(token_hash),
        &proof_message(challenge, server_key),
        got,
    )
    .is_ok()
}

/// Generate 32 fresh CSPRNG bytes for a `/wire/vouch` challenge.
pub fn challenge() -> [u8; 32] {
    use ring::rand::SecureRandom;
    let mut c = [0u8; 32];
    ring::rand::SystemRandom::new()
        .fill(&mut c)
        .expect("system random number generator unavailable");
    c
}

/// Client request body sent to [`VOUCH`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Vouch {
    /// Derived [`key_id`] when authenticating with an opaque member token (`rcn_...`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub member: Option<String>,
    /// Unsigned `<header>.<claims>` prefix when authenticating with an admin HS256 JWT.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub admin: Option<String>,
    /// Unpadded base64url of 32 random bytes.
    pub challenge: String,
}

impl Vouch {
    pub fn new(token: &str, challenge: &[u8]) -> Vouch {
        let challenge = URL_SAFE_NO_PAD.encode(challenge);
        match admin_signed_part(token) {
            Some(signed) => Vouch {
                member: None,
                admin: Some(signed.to_owned()),
                challenge,
            },
            None => Vouch {
                member: Some(key_id(&token_hash(token))),
                admin: None,
                challenge,
            },
        }
    }

    pub fn challenge_bytes(&self) -> Option<Vec<u8>> {
        URL_SAFE_NO_PAD
            .decode(&self.challenge)
            .ok()
            .filter(|c| c.len() == 32)
    }
}

fn admin_signed_part(token: &str) -> Option<&str> {
    let (signed, _) = token.rsplit_once('.')?;
    (signed.matches('.').count() == 1).then_some(signed)
}

/// Server response body returned from [`VOUCH`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Vouched {
    /// Unpadded base64url of [`proof`].
    pub proof: String,
}

impl Vouched {
    pub fn new(token_hash: &str, challenge: &[u8], server_key: &Key) -> Vouched {
        Vouched {
            proof: URL_SAFE_NO_PAD.encode(proof(token_hash, challenge, server_key)),
        }
    }

    /// Verify that this response proves knowledge of `token` bound to `server_key` for `challenge`.
    pub fn holds(&self, token: &str, challenge: &[u8], server_key: &Key) -> bool {
        let Ok(got) = URL_SAFE_NO_PAD.decode(&self.proof) else {
            return false;
        };
        proof_holds(&token_hash(token), challenge, server_key, &got)
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    fn server_keypair() -> (Vec<u8>, Key) {
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&ring::rand::SystemRandom::new()).unwrap();
        let pair = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap();
        (
            pkcs8.as_ref().to_vec(),
            pair.public_key().as_ref().try_into().unwrap(),
        )
    }

    fn handshake(
        client: Arc<rustls::ClientConfig>,
        server: Arc<rustls::ServerConfig>,
    ) -> Result<(), Error> {
        let name = ServerName::try_from("203.0.113.10").unwrap();
        let mut c = rustls::ClientConnection::new(client, name).unwrap();
        let mut s = rustls::ServerConnection::new(server).unwrap();
        for _ in 0..10 {
            let mut buf = Vec::new();
            while c.wants_write() {
                c.write_tls(&mut buf).unwrap();
            }
            let mut rd = &buf[..];
            while !rd.is_empty() {
                s.read_tls(&mut rd).unwrap();
            }
            let _ = s.process_new_packets();
            let mut buf = Vec::new();
            while s.wants_write() {
                s.write_tls(&mut buf).unwrap();
            }
            let mut rd = &buf[..];
            while !rd.is_empty() {
                c.read_tls(&mut rd).unwrap();
            }
            c.process_new_packets()?;
            if !c.is_handshaking() && !s.is_handshaking() {
                return Ok(());
            }
        }
        Err(Error::General("TLS 1.3 handshake did not settle".into()))
    }

    #[test]
    fn key_round_trips_through_spki_and_base64url() {
        let (_, key) = server_keypair();
        let der = spki(&key);
        assert_eq!(der.len(), 44);
        assert_eq!(key_of(&der), Some(key));
        assert_eq!(key_of(&der[..43]), None);
        assert_eq!(key_from_text(&key_text(&key)), Some(key));
        assert_eq!(key_from_text("invalid!!"), None);
        assert_eq!(key_from_text(&URL_SAFE_NO_PAD.encode([1u8; 16])), None);
    }

    #[test]
    fn pinned_client_accepts_matching_key_and_rejects_impostor() {
        let (pkcs8, key) = server_keypair();
        let (server, shown) = server_config(&pkcs8).unwrap();
        assert_eq!(shown, key);
        assert!(handshake(client_config(Pin::to(key)), server).is_ok());

        let (impostor_pkcs8, _) = server_keypair();
        let (impostor, _) = server_config(&impostor_pkcs8).unwrap();
        let pin = Pin::to(key);
        assert!(handshake(client_config(pin.clone()), impostor).is_err());
        assert!(pin.saw_another());
    }

    #[test]
    fn learning_pin_locks_onto_first_key_presented() {
        let (pkcs8, key) = server_keypair();
        let (server, _) = server_config(&pkcs8).unwrap();
        let pin = Pin::learn();
        let cfg = client_config(pin.clone());
        assert!(handshake(cfg.clone(), server.clone()).is_ok());
        assert_eq!(pin.key(), Some(key));

        let (other, _) = server_keypair();
        assert!(handshake(cfg.clone(), server_config(&other).unwrap().0).is_err());
        assert!(pin.saw_another());
        assert!(handshake(cfg, server).is_ok());
    }

    #[test]
    fn vouch_binds_token_hash_challenge_and_server_public_key() {
        let (_, key) = server_keypair();
        let (_, other_key) = server_keypair();
        let token = "rcn_secret_member_token";
        let c = challenge();
        let vouched = Vouched::new(&token_hash(token), &c, &key);
        assert!(vouched.holds(token, &c, &key));
        assert!(!vouched.holds(token, &c, &other_key));
        assert!(!vouched.holds("rcn_other", &c, &key));
        assert!(!vouched.holds(token, &challenge(), &key));
        assert!(!Vouched { proof: "!!".into() }.holds(token, &c, &key));
    }

    #[test]
    fn vouch_request_never_exposes_raw_token() {
        let c = [9u8; 32];
        let m = Vouch::new("rcn_sensitive_secret", &c);
        assert_eq!(
            m.member.as_deref(),
            Some(key_id(&token_hash("rcn_sensitive_secret")).as_str())
        );
        assert!(m.admin.is_none());
        assert!(
            !serde_json::to_string(&m)
                .unwrap()
                .contains("sensitive_secret")
        );
        assert_eq!(m.challenge_bytes().as_deref(), Some(&c[..]));

        let a = Vouch::new("eyJh.eyJz.c2ln", &c);
        assert_eq!((a.member, a.admin.as_deref()), (None, Some("eyJh.eyJz")));
    }
}
