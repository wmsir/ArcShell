use aes_gcm::{
    aead::{Aead, KeyInit, OsRng},
    Aes256Gcm, Nonce,
};
use anyhow::{anyhow, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rand::RngCore;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::Path;
use zeroize::{Zeroize, Zeroizing};

const PREFIX: &str = "enc:v1:";
const PW_PREFIX: &str = "pwenc:v1:";
const PW_KDF_ROUNDS: usize = 100_000;

fn derive_passphrase_key(passphrase: &str, salt: &[u8; 16]) -> [u8; 32] {
    let mut state = [0u8; 32];
    let mut hasher = Sha256::new();
    hasher.update(salt);
    hasher.update(passphrase.as_bytes());
    state.copy_from_slice(&hasher.finalize());
    for _ in 0..PW_KDF_ROUNDS {
        let mut round = Sha256::new();
        round.update(state);
        round.update(salt);
        state.copy_from_slice(&round.finalize());
    }
    state
}

pub fn encrypt_with_passphrase(plaintext: &str, passphrase: &str) -> Result<String> {
    if passphrase.trim().is_empty() {
        return Err(anyhow!("passphrase cannot be empty"));
    }
    let mut salt = [0u8; 16];
    let mut nonce_bytes = [0u8; 12];
    OsRng.fill_bytes(&mut salt);
    OsRng.fill_bytes(&mut nonce_bytes);

    let mut key = derive_passphrase_key(passphrase, &salt);
    let cipher = Aes256Gcm::new_from_slice(&key)
        .map_err(|e| anyhow!("cipher init failed: {e}"))?;
    key.zeroize();

    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .map_err(|e| anyhow!("bundle encrypt failed: {e}"))?;

    let mut payload = Vec::with_capacity(16 + 12 + ciphertext.len());
    payload.extend_from_slice(&salt);
    payload.extend_from_slice(&nonce_bytes);
    payload.extend_from_slice(&ciphertext);
    Ok(format!("{PW_PREFIX}{}", B64.encode(payload)))
}

pub fn decrypt_with_passphrase(stored: &str, passphrase: &str) -> Result<String> {
    if !stored.starts_with(PW_PREFIX) {
        return Err(anyhow!("unsupported encrypted bundle format"));
    }
    if passphrase.trim().is_empty() {
        return Err(anyhow!("passphrase required to decrypt bundle"));
    }
    let raw_b64 = &stored[PW_PREFIX.len()..];
    let payload = Zeroizing::new(
        B64.decode(raw_b64)
            .context("invalid encrypted bundle base64")?,
    );
    if payload.len() < 16 + 12 + 16 {
        return Err(anyhow!("encrypted bundle payload too short"));
    }
    let mut salt = [0u8; 16];
    salt.copy_from_slice(&payload[..16]);
    let nonce_bytes = &payload[16..28];
    let ciphertext = &payload[28..];

    let mut key = derive_passphrase_key(passphrase, &salt);
    let cipher = Aes256Gcm::new_from_slice(&key)
        .map_err(|e| anyhow!("cipher init failed: {e}"))?;
    key.zeroize();

    let nonce = Nonce::from_slice(nonce_bytes);
    let plaintext = cipher
        .decrypt(nonce, ciphertext)
        .map_err(|_| anyhow!("decryption failed: wrong passphrase or corrupted backup bundle"))?;
    match String::from_utf8(plaintext) {
        Ok(s) => Ok(s),
        Err(e) => {
            let mut bytes = e.into_bytes();
            bytes.zeroize();
            Err(anyhow!("decrypted bundle is not valid utf-8"))
        }
    }
}

#[derive(Clone)]
pub struct VaultCrypto {
    key: [u8; 32],
}

impl Drop for VaultCrypto {
    fn drop(&mut self) {
        self.key.zeroize();
    }
}

impl VaultCrypto {
    fn read_existing_key(key_path: &Path) -> Result<Self> {
        let raw = Zeroizing::new(
            fs::read_to_string(key_path)
                .with_context(|| format!("failed reading vault key at {}", key_path.display()))?,
        );
        let decoded = Zeroizing::new(
            B64.decode(raw.trim())
                .context("failed decoding vault master key")?,
        );
        if decoded.len() != 32 {
            return Err(anyhow!("invalid vault master key length"));
        }
        let mut key = [0u8; 32];
        key.copy_from_slice(&decoded);
        Ok(Self { key })
    }

    pub fn load_or_init(key_path: &Path) -> Result<Self> {
        if key_path.exists() {
            return Self::read_existing_key(key_path);
        }

        if let Some(parent) = key_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut key = [0u8; 32];
        OsRng.fill_bytes(&mut key);
        let encoded = Zeroizing::new(B64.encode(key));

        let mut opts = fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }

        match opts.open(key_path) {
            Ok(mut file) => {
                let write_res = (|| -> Result<()> {
                    file.write_all(encoded.as_bytes())?;
                    file.sync_all()?;
                    Ok(())
                })();
                if let Err(e) = write_res {
                    drop(file);
                    let _ = fs::remove_file(key_path);
                    key.zeroize();
                    return Err(e);
                }
                Ok(Self { key })
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                key.zeroize();
                Self::read_existing_key(key_path)
            }
            Err(e) => {
                key.zeroize();
                Err(e.into())
            }
        }
    }

    pub fn from_raw_key(key: [u8; 32]) -> Self {
        Self { key }
    }

    pub fn is_encrypted(stored: &str) -> bool {
        stored.starts_with(PREFIX)
    }

    pub fn encrypt(&self, plaintext: &str) -> Result<String> {
        if plaintext.is_empty() {
            return Ok(String::new());
        }
        let cipher = Aes256Gcm::new_from_slice(&self.key)
            .map_err(|e| anyhow!("cipher init failed: {e}"))?;
        let mut nonce_bytes = [0u8; 12];
        OsRng.fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::from_slice(&nonce_bytes);
        let ciphertext = cipher
            .encrypt(nonce, plaintext.as_bytes())
            .map_err(|e| anyhow!("encrypt failed: {e}"))?;

        let mut payload = Vec::with_capacity(12 + ciphertext.len());
        payload.extend_from_slice(&nonce_bytes);
        payload.extend_from_slice(&ciphertext);
        Ok(format!("{PREFIX}{}", B64.encode(payload)))
    }

    pub fn decrypt(&self, stored: &str) -> Result<String> {
        if stored.is_empty() {
            return Ok(String::new());
        }
        if !stored.starts_with(PREFIX) {
            // Legacy/plaintext fallback if user manually edited JSON
            return Ok(stored.to_string());
        }
        let raw_b64 = &stored[PREFIX.len()..];
        let payload = Zeroizing::new(
            B64.decode(raw_b64)
                .context("invalid encrypted payload base64")?,
        );
        if payload.len() < 13 {
            return Err(anyhow!("encrypted payload too short"));
        }
        let (nonce_bytes, ciphertext) = payload.split_at(12);
        let cipher = Aes256Gcm::new_from_slice(&self.key)
            .map_err(|e| anyhow!("cipher init failed: {e}"))?;
        let nonce = Nonce::from_slice(nonce_bytes);
        let plaintext = cipher
            .decrypt(nonce, ciphertext)
            .map_err(|_| anyhow!("decryption failed: vault key mismatch or tampered data"))?;
        match String::from_utf8(plaintext) {
            Ok(s) => Ok(s),
            Err(e) => {
                let mut bytes = e.into_bytes();
                bytes.zeroize();
                Err(anyhow!("decrypted secret is not utf-8"))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_encrypt_decrypt() {
        let vault = VaultCrypto::from_raw_key([42u8; 32]);
        let secret = "S3cur3#P@ssw0rd!";
        let enc = vault.encrypt(secret).unwrap();
        assert!(enc.starts_with(PREFIX));
        assert_ne!(enc, secret);
        let dec = vault.decrypt(&enc).unwrap();
        assert_eq!(dec, secret);
    }

    #[test]
    fn tamper_is_rejected() {
        let vault = VaultCrypto::from_raw_key([9u8; 32]);
        let mut enc = vault.encrypt("top-secret-key").unwrap();
        let last = enc.pop().unwrap();
        enc.push(if last == 'A' { 'B' } else { 'A' });
        assert!(vault.decrypt(&enc).is_err());
    }

    #[test]
    fn passphrase_bundle_roundtrip_and_wrong_password_rejected() {
        let payload = "{\"hosts\":[{\"host\":\"10.0.0.1\",\"password\":\"hunter2\"}]}";
        let enc = encrypt_with_passphrase(payload, "CorrectHorseBattery!").unwrap();
        assert!(enc.starts_with(PW_PREFIX));
        let dec = decrypt_with_passphrase(&enc, "CorrectHorseBattery!").unwrap();
        assert_eq!(dec, payload);
        assert!(decrypt_with_passphrase(&enc, "wrong-password").is_err());
        assert!(decrypt_with_passphrase(&enc, "").is_err());
    }
}
