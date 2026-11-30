use aes_gcm::{
    aead::{Aead, KeyInit, OsRng},
    Aes256Gcm, Nonce,
};
use anyhow::{anyhow, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rand::RngCore;
use std::fs;
use std::path::Path;

const PREFIX: &str = "enc:v1:";

#[derive(Clone)]
pub struct VaultCrypto {
    key: [u8; 32],
}

impl VaultCrypto {
    pub fn load_or_init(key_path: &Path) -> Result<Self> {
        if key_path.exists() {
            let raw = fs::read_to_string(key_path)
                .with_context(|| format!("failed reading vault key at {}", key_path.display()))?;
            let decoded = B64
                .decode(raw.trim())
                .context("failed decoding vault master key")?;
            if decoded.len() != 32 {
                return Err(anyhow!("invalid vault master key length"));
            }
            let mut key = [0u8; 32];
            key.copy_from_slice(&decoded);
            return Ok(Self { key });
        }

        if let Some(parent) = key_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut key = [0u8; 32];
        OsRng.fill_bytes(&mut key);
        let encoded = B64.encode(key);
        fs::write(key_path, encoded)?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(key_path, fs::Permissions::from_mode(0o600));
        }

        Ok(Self { key })
    }

    pub fn from_raw_key(key: [u8; 32]) -> Self {
        Self { key }
    }

    pub fn encrypt(&self, plaintext: &str) -> Result<String> {
        if plaintext.is_empty() {
            return Ok(String::new());
        }
        if plaintext.starts_with(PREFIX) {
            return Ok(plaintext.to_string());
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
        let payload = B64
            .decode(raw_b64)
            .context("invalid encrypted payload base64")?;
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
        String::from_utf8(plaintext).context("decrypted secret is not utf-8")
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
}
