use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use anyhow::{anyhow, Context, Result};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rand::{rngs::OsRng, RngCore};
use ring::hmac;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::Path;
use zeroize::{Zeroize, Zeroizing};

const PREFIX: &str = "enc:v1:";
const PW_PREFIX_V1: &str = "pwenc:v1:";
const PW_PREFIX_V2: &str = "pwenc:v2:";
const PW_KDF_V1_ROUNDS: usize = 100_000;

const DPAPI_KEY_PREFIX: &str = "dpapi:v1:";
const KEYCHAIN_KEY_PREFIX: &str = "keychain:v1:";
const PIN_HASH_PREFIX: &str = "argon2pin:v1:";

fn derive_passphrase_key_v1(passphrase: &str, salt: &[u8; 16]) -> [u8; 32] {
    let mut state = [0u8; 32];
    let mut hasher = Sha256::new();
    hasher.update(salt);
    hasher.update(passphrase.as_bytes());
    state.copy_from_slice(&hasher.finalize());
    for _ in 0..PW_KDF_V1_ROUNDS {
        let mut round = Sha256::new();
        round.update(state);
        round.update(salt);
        state.copy_from_slice(&round.finalize());
    }
    state
}

fn derive_passphrase_key_v2_argon2id(passphrase: &str, salt: &[u8; 16]) -> Result<[u8; 32]> {
    let mut out = [0u8; 32];
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, Params::DEFAULT);
    argon
        .hash_password_into(passphrase.as_bytes(), salt, &mut out)
        .map_err(|e| anyhow!("Argon2id key derivation failed: {e}"))?;
    Ok(out)
}

/// Encrypts a backup bundle with Argon2id (pwenc:v2) + AES-256-GCM.
pub fn encrypt_with_passphrase(plaintext: &str, passphrase: &str) -> Result<String> {
    if passphrase.trim().is_empty() {
        return Err(anyhow!("passphrase cannot be empty"));
    }
    let mut salt = [0u8; 16];
    let mut nonce_bytes = [0u8; 12];
    OsRng.fill_bytes(&mut salt);
    OsRng.fill_bytes(&mut nonce_bytes);

    let mut key = derive_passphrase_key_v2_argon2id(passphrase, &salt)?;
    let cipher =
        Aes256Gcm::new_from_slice(&key).map_err(|e| anyhow!("cipher init failed: {e}"))?;
    key.zeroize();

    let nonce = Nonce::from(nonce_bytes);
    let ciphertext = cipher
        .encrypt(&nonce, plaintext.as_bytes())
        .map_err(|e| anyhow!("bundle encrypt failed: {e}"))?;

    let mut payload = Vec::with_capacity(16 + 12 + ciphertext.len());
    payload.extend_from_slice(&salt);
    payload.extend_from_slice(&nonce_bytes);
    payload.extend_from_slice(&ciphertext);
    Ok(format!("{PW_PREFIX_V2}{}", B64.encode(payload)))
}

/// Decrypts both modern `pwenc:v2:` (Argon2id) and legacy `pwenc:v1:` (100k SHA-256) backup bundles.
pub fn decrypt_with_passphrase(stored: &str, passphrase: &str) -> Result<String> {
    let (is_v2, raw_b64) = if let Some(rest) = stored.strip_prefix(PW_PREFIX_V2) {
        (true, rest)
    } else if let Some(rest) = stored.strip_prefix(PW_PREFIX_V1) {
        (false, rest)
    } else {
        return Err(anyhow!("unsupported encrypted bundle format"));
    };

    if passphrase.trim().is_empty() {
        return Err(anyhow!("passphrase required to decrypt bundle"));
    }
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

    let mut key = if is_v2 {
        derive_passphrase_key_v2_argon2id(passphrase, &salt)?
    } else {
        derive_passphrase_key_v1(passphrase, &salt)
    };
    let cipher =
        Aes256Gcm::new_from_slice(&key).map_err(|e| anyhow!("cipher init failed: {e}"))?;
    key.zeroize();

    let nonce_arr: [u8; 12] = nonce_bytes
        .try_into()
        .map_err(|_| anyhow!("invalid encrypted bundle nonce length"))?;
    let nonce = Nonce::from(nonce_arr);
    let plaintext = cipher
        .decrypt(&nonce, ciphertext)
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

/// Hashes an app-lock PIN / master unlock passphrase with Argon2id for idle lock screen verification.
pub fn hash_app_pin(pin: &str) -> Result<String> {
    if pin.trim().is_empty() {
        return Err(anyhow!("unlock PIN/passphrase cannot be empty"));
    }
    let mut salt = [0u8; 16];
    OsRng.fill_bytes(&mut salt);
    let mut hash = derive_passphrase_key_v2_argon2id(pin, &salt)?;
    let out = format!("{PIN_HASH_PREFIX}{}:{}", B64.encode(salt), B64.encode(hash));
    hash.zeroize();
    Ok(out)
}

pub fn verify_app_pin(pin: &str, stored_hash: &str) -> bool {
    let Some(rest) = stored_hash.strip_prefix(PIN_HASH_PREFIX) else {
        return false;
    };
    let Some((salt_b64, expected_b64)) = rest.split_once(':') else {
        return false;
    };
    let Ok(salt_vec) = B64.decode(salt_b64) else {
        return false;
    };
    let Ok(expected) = B64.decode(expected_b64) else {
        return false;
    };
    if salt_vec.len() != 16 || expected.len() != 32 {
        return false;
    }
    let mut salt = [0u8; 16];
    salt.copy_from_slice(&salt_vec);
    let Ok(mut actual) = derive_passphrase_key_v2_argon2id(pin, &salt) else {
        return false;
    };
    let mut diff = 0u8;
    for (a, b) in actual.iter().zip(expected.iter()) {
        diff |= a ^ b;
    }
    actual.zeroize();
    diff == 0
}

fn decode_base32_secret(input: &str) -> Result<Vec<u8>> {
    // Support pasting full otpauth://totp/... ?secret=BASE32&... URIs
    let raw = if let Some(idx) = input.to_ascii_lowercase().find("secret=") {
        let after = &input[idx + 7..];
        after.split('&').next().unwrap_or(after)
    } else {
        input
    };

    let mut out = Vec::new();
    let mut buffer: u32 = 0;
    let mut bits_left: u8 = 0;

    for ch in raw.chars() {
        if ch.is_whitespace() || ch == '-' || ch == '=' {
            continue;
        }
        let val = match ch.to_ascii_uppercase() {
            'A'..='Z' => (ch.to_ascii_uppercase() as u8) - b'A',
            '2'..='7' => (ch as u8) - b'2' + 26,
            other => return Err(anyhow!("invalid Base32 character '{other}' in TOTP secret")),
        };
        buffer = (buffer << 5) | (val as u32);
        bits_left += 5;
        if bits_left >= 8 {
            bits_left -= 8;
            out.push(((buffer >> bits_left) & 0xff) as u8);
        }
    }
    if out.is_empty() {
        return Err(anyhow!("TOTP secret decoded to empty bytes"));
    }
    Ok(out)
}

/// Generates an RFC 6238 6-digit TOTP verification code (HMAC-SHA1, 30-second window).
pub fn generate_totp_code(secret_b32: &str, unix_secs: u64) -> Result<String> {
    let key_bytes = Zeroizing::new(decode_base32_secret(secret_b32)?);
    let counter = (unix_secs / 30).to_be_bytes();
    let key = hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, &key_bytes);
    let tag = hmac::sign(&key, &counter);
    let digest = tag.as_ref();
    let offset = (digest[digest.len() - 1] & 0x0f) as usize;
    let code_u32 = (((digest[offset] & 0x7f) as u32) << 24)
        | ((digest[offset + 1] as u32) << 16)
        | ((digest[offset + 2] as u32) << 8)
        | (digest[offset + 3] as u32);
    Ok(format!("{:06}", code_u32 % 1_000_000))
}

fn should_use_os_keychain(key_path: &Path) -> bool {
    if std::env::var_os("CI").is_some()
        || std::env::var_os("ARCSHELL_DISABLE_OS_KEYCHAIN").is_some()
    {
        return false;
    }
    let tmp = std::env::temp_dir();
    !key_path.starts_with(&tmp)
}

fn keychain_account_for(key_path: &Path) -> String {
    let mut hasher = Sha256::new();
    hasher.update(key_path.to_string_lossy().as_bytes());
    let d = hasher.finalize();
    format!(
        "vault-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        d[0], d[1], d[2], d[3], d[4], d[5]
    )
}

#[cfg(target_os = "windows")]
mod win_dpapi {
    use anyhow::{anyhow, Result};
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use std::ffi::c_void;
    use std::ptr;

    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;

    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            p_data_in: *const DataBlob,
            sz_data_descr: *const u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut c_void,
            p_prompt_struct: *mut c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;

        fn CryptUnprotectData(
            p_data_in: *const DataBlob,
            ppsz_data_descr: *mut *mut u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut c_void,
            p_prompt_struct: *mut c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(h_mem: *mut c_void) -> *mut c_void;
    }

    pub fn protect_b64(plain_b64: &str) -> Result<String> {
        let mut raw = B64
            .decode(plain_b64.trim())
            .map_err(|e| anyhow!("invalid base64 input for Windows DPAPI: {e}"))?;
        let in_blob = DataBlob {
            cb_data: u32::try_from(raw.len()).map_err(|_| anyhow!("DPAPI input too large"))?,
            pb_data: raw.as_mut_ptr(),
        };
        let mut out_blob = DataBlob {
            cb_data: 0,
            pb_data: ptr::null_mut(),
        };
        let ok = unsafe {
            CryptProtectData(
                &in_blob,
                ptr::null(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };
        raw.fill(0);
        if ok == 0 || out_blob.pb_data.is_null() || out_blob.cb_data == 0 {
            return Err(anyhow!("Windows CryptProtectData failed"));
        }
        let sealed = unsafe {
            let slice = std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize);
            let encoded = B64.encode(slice);
            LocalFree(out_blob.pb_data as *mut c_void);
            encoded
        };
        Ok(sealed)
    }

    pub fn unprotect_b64(sealed_b64: &str) -> Result<String> {
        let mut enc = B64
            .decode(sealed_b64.trim())
            .map_err(|e| anyhow!("invalid base64 DPAPI blob: {e}"))?;
        let in_blob = DataBlob {
            cb_data: u32::try_from(enc.len()).map_err(|_| anyhow!("DPAPI blob too large"))?,
            pb_data: enc.as_mut_ptr(),
        };
        let mut out_blob = DataBlob {
            cb_data: 0,
            pb_data: ptr::null_mut(),
        };
        let ok = unsafe {
            CryptUnprotectData(
                &in_blob,
                ptr::null_mut(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };
        if ok == 0 || out_blob.pb_data.is_null() || out_blob.cb_data == 0 {
            return Err(anyhow!(
                "Windows DPAPI Unprotect failed (vault key belongs to another user/machine)"
            ));
        }
        let plain = unsafe {
            let slice = std::slice::from_raw_parts_mut(out_blob.pb_data, out_blob.cb_data as usize);
            let encoded = B64.encode(&*slice);
            for b in slice {
                *b = 0;
            }
            LocalFree(out_blob.pb_data as *mut c_void);
            encoded
        };
        Ok(plain)
    }
}

#[cfg(target_os = "windows")]
fn dpapi_protect_b64(plain_b64: &str) -> Result<String> {
    win_dpapi::protect_b64(plain_b64)
}

#[cfg(target_os = "windows")]
fn dpapi_unprotect_b64(sealed_b64: &str) -> Result<String> {
    win_dpapi::unprotect_b64(sealed_b64)
}

#[cfg(target_os = "macos")]
fn os_keychain_store(account: &str, secret_b64: &str) -> Result<()> {
    use std::process::{Command, Stdio};
    // Pass secret via `security -i` stdin so the master key never appears in process argv (`ps`).
    let mut child = Command::new("security")
        .arg("-i")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .context("failed invoking macOS security CLI")?;
    if let Some(mut stdin) = child.stdin.take() {
        let cmd_line = format!(
            "add-generic-password -U -s \"cn.fwpt.arcshell\" -a \"{account}\" -w \"{secret_b64}\"\n"
        );
        stdin.write_all(cmd_line.as_bytes())?;
    }
    let out = child.wait_with_output()?;
    if !out.status.success() {
        return Err(anyhow!(
            "macOS Keychain store failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn os_keychain_lookup(account: &str) -> Result<String> {
    use std::process::Command;
    let out = Command::new("security")
        .args([
            "find-generic-password",
            "-s",
            "cn.fwpt.arcshell",
            "-a",
            account,
            "-w",
        ])
        .output()
        .context("failed invoking macOS security CLI")?;
    if !out.status.success() {
        return Err(anyhow!(
            "macOS Keychain lookup failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

#[cfg(target_os = "linux")]
fn os_keychain_store(account: &str, secret_b64: &str) -> Result<()> {
    use std::process::{Command, Stdio};
    let mut child = Command::new("secret-tool")
        .args([
            "store",
            "--label=ArcShell Vault Master Key",
            "service",
            "cn.fwpt.arcshell",
            "account",
            account,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .context("secret-tool unavailable")?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(secret_b64.as_bytes())?;
    }
    let out = child.wait_with_output()?;
    if !out.status.success() {
        return Err(anyhow!(
            "Linux Secret Service store failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn os_keychain_lookup(account: &str) -> Result<String> {
    use std::process::Command;
    let out = Command::new("secret-tool")
        .args(["lookup", "service", "cn.fwpt.arcshell", "account", account])
        .output()
        .context("secret-tool unavailable")?;
    if !out.status.success() {
        return Err(anyhow!("Linux Secret Service lookup failed"));
    }
    let val = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if val.is_empty() {
        return Err(anyhow!("Linux Secret Service returned empty key"));
    }
    Ok(val)
}

fn try_seal_key_for_disk(key_path: &Path, plain_b64: &str) -> String {
    if !should_use_os_keychain(key_path) {
        return plain_b64.to_string();
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(sealed) = dpapi_protect_b64(plain_b64) {
            return format!("{DPAPI_KEY_PREFIX}{sealed}");
        }
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        let account = keychain_account_for(key_path);
        if os_keychain_store(&account, plain_b64).is_ok() {
            return format!("{KEYCHAIN_KEY_PREFIX}{account}");
        }
    }
    let _ = keychain_account_for;
    plain_b64.to_string()
}

pub fn detect_vault_protection_mode(data_dir: &Path) -> String {
    let key_path = data_dir.join(".vault.key");
    let Ok(raw) = fs::read_to_string(&key_path) else {
        return "uninitialized".to_string();
    };
    let trimmed = raw.trim();
    if trimmed.starts_with(DPAPI_KEY_PREFIX) {
        "windows-dpapi".to_string()
    } else if trimmed.starts_with(KEYCHAIN_KEY_PREFIX) {
        #[cfg(target_os = "macos")]
        {
            "macos-keychain".to_string()
        }
        #[cfg(target_os = "linux")]
        {
            "linux-secret-service".to_string()
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        {
            "os-keychain".to_string()
        }
    } else {
        "file-0600".to_string()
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
    fn decode_raw_b64_key(b64_str: &str) -> Result<Self> {
        let decoded = Zeroizing::new(
            B64.decode(b64_str.trim())
                .context("failed decoding vault master key")?,
        );
        if decoded.len() != 32 {
            return Err(anyhow!("invalid vault master key length"));
        }
        let mut key = [0u8; 32];
        key.copy_from_slice(&decoded);
        Ok(Self { key })
    }

    fn read_existing_key(key_path: &Path) -> Result<Self> {
        let raw = Zeroizing::new(
            fs::read_to_string(key_path)
                .with_context(|| format!("failed reading vault key at {}", key_path.display()))?,
        );
        let trimmed = raw.trim();

        if let Some(dpapi_b64) = trimmed.strip_prefix(DPAPI_KEY_PREFIX) {
            #[cfg(target_os = "windows")]
            {
                let plain_b64 = Zeroizing::new(dpapi_unprotect_b64(dpapi_b64)?);
                return Self::decode_raw_b64_key(&plain_b64);
            }
            #[cfg(not(target_os = "windows"))]
            {
                let _ = dpapi_b64;
                return Err(anyhow!(
                    "vault key is protected with Windows DPAPI and cannot be opened on this OS"
                ));
            }
        }

        if let Some(account) = trimmed.strip_prefix(KEYCHAIN_KEY_PREFIX) {
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            {
                let plain_b64 = Zeroizing::new(os_keychain_lookup(account)?);
                return Self::decode_raw_b64_key(&plain_b64);
            }
            #[cfg(not(any(target_os = "macos", target_os = "linux")))]
            {
                let _ = account;
                return Err(anyhow!(
                    "vault key is stored in OS keychain and cannot be opened on this OS"
                ));
            }
        }

        // Legacy plaintext base64 key: load and transparently upgrade into OS DPAPI / Keychain.
        let crypto = Self::decode_raw_b64_key(trimmed)?;
        let sealed = try_seal_key_for_disk(key_path, trimmed);
        if sealed != trimmed {
            if let Err(e) = crate::storage::write_atomic_bytes(key_path, sealed.as_bytes(), true) {
                log::warn!("Vault key OS keychain migration write skipped: {e}");
            } else {
                log::info!("Migrated legacy .vault.key into OS-protected storage");
            }
        }
        Ok(crypto)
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
        let plain_b64 = Zeroizing::new(B64.encode(key));
        let disk_repr = Zeroizing::new(try_seal_key_for_disk(key_path, &plain_b64));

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
                    file.write_all(disk_repr.as_bytes())?;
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
        let nonce = Nonce::from(nonce_bytes);
        let ciphertext = cipher
            .encrypt(&nonce, plaintext.as_bytes())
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
        let nonce_arr: [u8; 12] = nonce_bytes
            .try_into()
            .map_err(|_| anyhow!("invalid encrypted payload nonce length"))?;
        let nonce = Nonce::from(nonce_arr);
        let plaintext = cipher
            .decrypt(&nonce, ciphertext)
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
    fn passphrase_bundle_argon2id_v2_and_legacy_v1_compat() {
        let payload = "{\"hosts\":[{\"host\":\"10.0.0.1\",\"password\":\"hunter2\"}]}";
        let enc_v2 = encrypt_with_passphrase(payload, "CorrectHorseBattery!").unwrap();
        assert!(enc_v2.starts_with(PW_PREFIX_V2));
        let dec_v2 = decrypt_with_passphrase(&enc_v2, "CorrectHorseBattery!").unwrap();
        assert_eq!(dec_v2, payload);
        assert!(decrypt_with_passphrase(&enc_v2, "wrong-password").is_err());
        assert!(decrypt_with_passphrase(&enc_v2, "").is_err());

        // Verify backward compatibility with legacy pwenc:v1 (100k SHA-256)
        let salt = [7u8; 16];
        let nonce_bytes = [3u8; 12];
        let key_v1 = derive_passphrase_key_v1("LegacyPass!", &salt);
        let cipher = Aes256Gcm::new_from_slice(&key_v1).unwrap();
        let nonce = Nonce::from(nonce_bytes);
        let ct = cipher
            .encrypt(&nonce, payload.as_bytes())
            .unwrap();
        let mut raw = Vec::new();
        raw.extend_from_slice(&salt);
        raw.extend_from_slice(&nonce_bytes);
        raw.extend_from_slice(&ct);
        let enc_v1 = format!("{PW_PREFIX_V1}{}", B64.encode(raw));
        assert_eq!(
            decrypt_with_passphrase(&enc_v1, "LegacyPass!").unwrap(),
            payload
        );
    }

    #[test]
    fn rfc6238_totp_and_pin_hash_verification() {
        // Official RFC 6238 SHA1 test vector: secret = "12345678901234567890" (Base32)
        // At t = 59s, 8-digit TOTP is 94287082 -> 6-digit TOTP is 287082
        let code = generate_totp_code("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59).unwrap();
        assert_eq!(code, "287082");

        // otpauth:// URI format supported
        let uri_code = generate_totp_code(
            "otpauth://totp/ArcShell:ops?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=ArcShell",
            59,
        )
        .unwrap();
        assert_eq!(uri_code, "287082");

        let hashed = hash_app_pin("246810").unwrap();
        assert!(hashed.starts_with(PIN_HASH_PREFIX));
        assert!(verify_app_pin("246810", &hashed));
        assert!(!verify_app_pin("000000", &hashed));
    }
}
