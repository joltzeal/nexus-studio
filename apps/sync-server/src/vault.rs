//! Server-side at-rest encryption vault (`server.key`).
//!
//! Every record payload, record summary envelope, and 512 KiB blob chunk stored in
//! `sync.sqlite` is sealed with AES-256-GCM using a 32-byte key stored separately in
//! `server.key` (`0600` permissions). Each ciphertext binds its exact database coordinate
//! (space, namespace, collection, record ID, or chunk body/sequence/end-marker) as AEAD
//! Associated Data (AAD), preventing cross-row or out-of-order chunk substitution.

use std::path::Path;

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use anyhow::{Context, Result, bail};

const NONCE_LEN: usize = 12;
const KEY_LEN: usize = 32;
const FORMAT_V1: u8 = 1;

pub struct Vault {
    cipher: Aes256Gcm,
}

impl Vault {
    /// Open an existing 32-byte `server.key` or atomically generate one with owner-only permissions.
    pub fn open_or_create(path: &Path) -> Result<Self> {
        let key = match std::fs::read(path) {
            Ok(bytes) => {
                if bytes.len() != KEY_LEN {
                    bail!(
                        "{} is {} bytes, expected {KEY_LEN}-byte server key",
                        path.display(),
                        bytes.len()
                    );
                }
                bytes
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                use rand::RngCore;
                let mut fresh = vec![0u8; KEY_LEN];
                rand::thread_rng().fill_bytes(&mut fresh);
                write_private(path, &fresh)?;
                fresh
            }
            Err(e) => return Err(e).with_context(|| format!("read {}", path.display())),
        };
        Ok(Vault::from_key(&key))
    }

    fn from_key(key: &[u8]) -> Self {
        Vault {
            cipher: Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(key)),
        }
    }

    #[cfg(test)]
    pub fn for_tests() -> Self {
        use rand::RngCore;
        let mut k = [0u8; KEY_LEN];
        rand::thread_rng().fill_bytes(&mut k);
        Vault::from_key(&k)
    }

    /// Seal `plain` with a random 96-bit nonce and `aad` bound into the GCM authentication tag.
    pub fn seal(&self, aad: &str, plain: &[u8]) -> Result<Vec<u8>> {
        use rand::RngCore;
        let mut nonce = [0u8; NONCE_LEN];
        rand::thread_rng().fill_bytes(&mut nonce);
        let ct = self
            .cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                aes_gcm::aead::Payload {
                    msg: plain,
                    aad: aad.as_bytes(),
                },
            )
            .map_err(|_| anyhow::anyhow!("failed to seal {aad}"))?;
        let mut out = Vec::with_capacity(1 + NONCE_LEN + ct.len());
        out.push(FORMAT_V1);
        out.extend_from_slice(&nonce);
        out.extend_from_slice(&ct);
        Ok(out)
    }

    /// Open and authenticate a ciphertext previously sealed with the exact `aad`.
    pub fn open(&self, aad: &str, sealed: &[u8]) -> Result<Vec<u8>> {
        if sealed.len() < 1 + NONCE_LEN {
            bail!("{aad}: ciphertext truncated");
        }
        if sealed[0] != FORMAT_V1 {
            bail!("{aad}: unsupported vault envelope version {}", sealed[0]);
        }
        let (nonce, ct) = sealed[1..].split_at(NONCE_LEN);
        self.cipher
            .decrypt(
                Nonce::from_slice(nonce),
                aes_gcm::aead::Payload {
                    msg: ct,
                    aad: aad.as_bytes(),
                },
            )
            .map_err(|_| anyhow::anyhow!("{aad}: vault authentication failed"))
    }
}

#[cfg(unix)]
fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .with_context(|| format!("create {}", path.display()))?;
    f.write_all(bytes)?;
    f.sync_all()?;
    Ok(())
}

#[cfg(not(unix))]
fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .with_context(|| format!("create {}", path.display()))?;
    f.write_all(bytes)?;
    f.sync_all()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sealed_payload_opens_only_with_matching_key_and_aad() {
        let v = Vault::for_tests();
        let ct = v
            .seal(
                "record:personal:m1:plugin:studio.products:products:p1",
                b"payload",
            )
            .unwrap();
        assert_eq!(
            v.open("record:personal:m1:plugin:studio.products:products:p1", &ct)
                .unwrap(),
            b"payload"
        );
        assert!(
            v.open("record:personal:m1:plugin:studio.products:products:p2", &ct)
                .is_err()
        );
        assert!(
            Vault::for_tests()
                .open("record:personal:m1:plugin:studio.products:products:p1", &ct)
                .is_err()
        );
    }
}
