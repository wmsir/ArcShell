use crate::storage::write_atomic_bytes;
use anyhow::{anyhow, Result};
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use chrono::Utc;
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;
#[cfg(any(target_os = "windows", target_os = "macos"))]
use std::process::Command;

pub const LICENSE_FILE_NAME: &str = "license.lic";
pub const LICENSE_TOKEN_PREFIX: &str = "ARCSHELL-LIC-V1";
pub const COMMERCIAL_CONTACT_EMAIL: &str = "admin@fwpt.cn";

/// Official ArcShell Commercial License Ed25519 public key (32 bytes, base64).
/// Override at release build time via `ARCSHELL_LICENSE_PUBKEY_B64` env var if rotating keys.
/// The matching private key is kept strictly offline outside git.
const OFFICIAL_LICENSE_PUBKEY_B64: &str = "aq3WOh6OYLkrptFEQdxxs3i1lgsWpuPOjt6A7i75MH4=";

/// Offline revocation list for refunded/compromised license IDs or order IDs.
const REVOKED_LICENSE_IDS: &[&str] = &[];

fn default_seats() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommercialLicensePayload {
    pub license_id: String,
    #[serde(default)]
    pub order_id: Option<String>,
    pub edition: String,
    pub licensee: String,
    #[serde(default)]
    pub email: String,
    #[serde(default = "default_seats")]
    pub seats: u32,
    pub issued_at: i64,
    #[serde(default)]
    pub expires_at: Option<i64>,
    #[serde(default)]
    pub machine_fingerprint: Option<String>,
    #[serde(default)]
    pub features: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseStatus {
    pub state: String,
    pub edition: String,
    pub commercial_allowed: bool,
    pub license_id: Option<String>,
    pub order_id: Option<String>,
    pub licensee: Option<String>,
    pub email: Option<String>,
    pub seats: Option<u32>,
    pub issued_at: Option<i64>,
    pub expires_at: Option<i64>,
    pub days_remaining: Option<i64>,
    pub features: Vec<String>,
    pub machine_fingerprint: String,
    pub bound_to_this_machine: bool,
    pub message: String,
}

pub fn embedded_public_key_bytes() -> Result<Vec<u8>> {
    let raw = option_env!("ARCSHELL_LICENSE_PUBKEY_B64")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(OFFICIAL_LICENSE_PUBKEY_B64);
    let bytes = STANDARD
        .decode(raw)
        .map_err(|e| anyhow!("invalid embedded Ed25519 public key base64: {e}"))?;
    if bytes.len() != 32 {
        return Err(anyhow!(
            "embedded Ed25519 public key must be 32 bytes, got {}",
            bytes.len()
        ));
    }
    Ok(bytes)
}

fn read_os_hardware_id() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let out = Command::new("reg")
            .args([
                "query",
                r"HKLM\SOFTWARE\Microsoft\Cryptography",
                "/v",
                "MachineGuid",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        for line in text.lines().filter(|l| l.contains("MachineGuid")) {
            if let Some(clean) = line
                .split_whitespace()
                .last()
                .map(str::trim)
                .filter(|s| s.len() >= 8)
            {
                return Some(clean.to_ascii_lowercase());
            }
        }
        None
    }

    #[cfg(target_os = "macos")]
    {
        let out = Command::new("ioreg")
            .args(["-rd1", "-c", "IOPlatformExpertDevice"])
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        for line in text.lines().filter(|l| l.contains("IOPlatformUUID")) {
            if let Some(clean) = line
                .split_once('=')
                .map(|(_, rhs)| rhs.trim().trim_matches('"').trim())
                .filter(|s| s.len() >= 8)
            {
                return Some(clean.to_ascii_lowercase());
            }
        }
        None
    }

    #[cfg(target_os = "linux")]
    {
        for p in ["/etc/machine-id", "/var/lib/dbus/machine-id"] {
            if let Ok(raw) = fs::read_to_string(p) {
                let clean = raw.trim();
                if clean.len() >= 8 {
                    return Some(clean.to_ascii_lowercase());
                }
            }
        }
        None
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        None
    }
}

fn format_digest_as_fp(digest: &[u8]) -> String {
    format!(
        "AS-{:02X}{:02X}-{:02X}{:02X}-{:02X}{:02X}-{:02X}{:02X}",
        digest[0], digest[1], digest[2], digest[3], digest[4], digest[5], digest[6], digest[7]
    )
}

/// Legacy v1 fingerprint based on host/user/home (kept for backward compatibility on existing licenses).
pub fn compute_legacy_machine_fingerprint() -> String {
    let host = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "unknown-host".to_string());
    let home = dirs::home_dir()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let user = std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_default();

    let mut hasher = Sha256::new();
    hasher.update(b"arcshell-machine-fp-v1|");
    hasher.update(std::env::consts::OS.as_bytes());
    hasher.update(b"|");
    hasher.update(std::env::consts::ARCH.as_bytes());
    hasher.update(b"|");
    hasher.update(host.to_ascii_lowercase().as_bytes());
    hasher.update(b"|");
    hasher.update(user.to_ascii_lowercase().as_bytes());
    hasher.update(b"|");
    hasher.update(home.as_bytes());
    let digest = hasher.finalize();
    format_digest_as_fp(&digest)
}

/// Hardware-backed deterministic machine fingerprint (`AS-XXXX-XXXX-XXXX-XXXX`).
/// Uses Windows MachineGuid / macOS IOPlatformUUID / Linux machine-id so renaming
/// hostname or username does not break commercial license activation.
pub fn compute_machine_fingerprint() -> String {
    if let Some(hw_id) = read_os_hardware_id() {
        let mut hasher = Sha256::new();
        hasher.update(b"arcshell-hw-fp-v2|");
        hasher.update(std::env::consts::OS.as_bytes());
        hasher.update(b"|");
        hasher.update(std::env::consts::ARCH.as_bytes());
        hasher.update(b"|");
        hasher.update(hw_id.as_bytes());
        let digest = hasher.finalize();
        return format_digest_as_fp(&digest);
    }
    compute_legacy_machine_fingerprint()
}

fn normalize_token(raw: &str) -> String {
    raw.chars().filter(|c| !c.is_whitespace()).collect()
}

fn normalize_edition(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "pro" | "personal_pro" | "personal-pro" => "pro".to_string(),
        "team" => "team".to_string(),
        "enterprise" | "site" => "enterprise".to_string(),
        other => other.to_string(),
    }
}

fn is_revoked_id(id: &str, revoked: &[&str]) -> bool {
    let clean = id.trim();
    !clean.is_empty() && revoked.iter().any(|r| r.eq_ignore_ascii_case(clean))
}

pub fn verify_license_token_with_pubkey(
    raw_token: &str,
    pubkey_bytes: &[u8],
    now_ts: i64,
    current_machine_fp: &str,
) -> Result<LicenseStatus> {
    verify_license_token_full(
        raw_token,
        pubkey_bytes,
        now_ts,
        &[current_machine_fp],
        REVOKED_LICENSE_IDS,
    )
}

pub fn verify_license_token_full(
    raw_token: &str,
    pubkey_bytes: &[u8],
    now_ts: i64,
    accepted_machine_fps: &[&str],
    revoked_ids: &[&str],
) -> Result<LicenseStatus> {
    let primary_fp = accepted_machine_fps.first().copied().unwrap_or("");
    let compact = normalize_token(raw_token);
    let mut parts = compact.split('.');
    let prefix = parts.next().unwrap_or("");
    let payload_b64 = parts
        .next()
        .ok_or_else(|| anyhow!("[LIC_ERR_MISSING_PAYLOAD] Invalid license key format: missing payload segment (must start with {LICENSE_TOKEN_PREFIX}.)"))?;
    let sig_b64 = parts
        .next()
        .ok_or_else(|| anyhow!("[LIC_ERR_MISSING_SIG] Invalid license key format: missing Ed25519 signature segment"))?;
    if parts.next().is_some() || prefix != LICENSE_TOKEN_PREFIX {
        return Err(anyhow!(
            "[LIC_ERR_INVALID_FORMAT] Invalid license key format: expected {LICENSE_TOKEN_PREFIX}.<payload>.<signature>"
        ));
    }

    let sig_bytes = URL_SAFE_NO_PAD
        .decode(sig_b64)
        .map_err(|e| anyhow!("[LIC_ERR_SIG_DECODE] Failed to decode license signature (Base64URL): {e}"))?;
    if sig_bytes.len() != 64 {
        return Err(anyhow!("[LIC_ERR_SIG_LENGTH] Invalid Ed25519 signature length (expected 64 bytes)"));
    }

    let signed_msg = format!("{LICENSE_TOKEN_PREFIX}.{payload_b64}");
    let verifier = UnparsedPublicKey::new(&ED25519, pubkey_bytes);
    verifier
        .verify(signed_msg.as_bytes(), &sig_bytes)
        .map_err(|_| anyhow!("[LIC_ERR_SIG_INVALID] Ed25519 signature verification failed: tampered or unofficial license key"))?;

    let payload_bytes = URL_SAFE_NO_PAD
        .decode(payload_b64)
        .map_err(|e| anyhow!("[LIC_ERR_PAYLOAD_DECODE] Failed to decode license payload: {e}"))?;
    let payload: CommercialLicensePayload = serde_json::from_slice(&payload_bytes)
        .map_err(|e| anyhow!("[LIC_ERR_PAYLOAD_JSON] Failed to parse license payload JSON: {e}"))?;

    if payload.license_id.trim().is_empty() || payload.licensee.trim().is_empty() {
        return Err(anyhow!("[LIC_ERR_MISSING_FIELDS] License key is missing required license_id or licensee"));
    }

    if is_revoked_id(&payload.license_id, revoked_ids)
        || payload
            .order_id
            .as_deref()
            .is_some_and(|oid| is_revoked_id(oid, revoked_ids))
    {
        return Err(anyhow!(
            "[LIC_ERR_REVOKED:{}] License {} has been revoked (contact {COMMERCIAL_CONTACT_EMAIL})",
            payload.license_id,
            payload.license_id
        ));
    }

    let edition = normalize_edition(&payload.edition);
    if !matches!(edition.as_str(), "pro" | "team" | "enterprise") {
        return Err(anyhow!(
            "[LIC_ERR_UNKNOWN_EDITION:{}] Unknown commercial license edition: '{}'",
            payload.edition,
            payload.edition
        ));
    }

    let bound_to_this_machine = match payload
        .machine_fingerprint
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(expected_fp) => {
            if !accepted_machine_fps
                .iter()
                .any(|fp| expected_fp.eq_ignore_ascii_case(fp))
            {
                return Err(anyhow!(
                    "[LIC_ERR_MACHINE_MISMATCH:{expected_fp}|{primary_fp}] Device fingerprint mismatch: bound to {expected_fp}, current device is {primary_fp}"
                ));
            }
            true
        }
        None => false,
    };

    if payload.issued_at > 0 && now_ts + 86_400 < payload.issued_at {
        return Err(anyhow!(
            "[LIC_ERR_CLOCK_SKEW] System clock error: device time is more than 24 hours earlier than license issue time"
        ));
    }

    let (expired, days_remaining) = match payload.expires_at {
        Some(exp) => {
            let rem_secs = exp - now_ts;
            if rem_secs < 0 {
                (true, Some(0))
            } else {
                (false, Some((rem_secs + 86_399) / 86_400))
            }
        }
        None => (false, None),
    };

    let state = if expired { "expired" } else { "active" }.to_string();
    let edition_label = match edition.as_str() {
        "enterprise" => "Enterprise License",
        "team" => "Team Commercial",
        _ => "Personal Commercial Pro",
    };
    let message = if expired {
        format!(
            "[LIC_ERR_EXPIRED] {edition_label} expired (licensed to: {}). Contact {COMMERCIAL_CONTACT_EMAIL} to renew.",
            payload.licensee
        )
    } else {
        match days_remaining {
            Some(days) => format!(
                "Activated {edition_label} (licensed to: {}, {days} days remaining)",
                payload.licensee
            ),
            None => format!(
                "Activated {edition_label} (licensed to: {}, perpetual)",
                payload.licensee
            ),
        }
    };

    Ok(LicenseStatus {
        state,
        edition,
        commercial_allowed: !expired,
        license_id: Some(payload.license_id),
        order_id: payload.order_id.filter(|s| !s.trim().is_empty()),
        licensee: Some(payload.licensee),
        email: if payload.email.trim().is_empty() {
            None
        } else {
            Some(payload.email)
        },
        seats: Some(payload.seats),
        issued_at: Some(payload.issued_at),
        expires_at: payload.expires_at,
        days_remaining,
        features: payload.features,
        machine_fingerprint: primary_fp.to_string(),
        bound_to_this_machine,
        message,
    })
}

pub fn community_status(machine_fp: String) -> LicenseStatus {
    LicenseStatus {
        state: "community_noncommercial".to_string(),
        edition: "community".to_string(),
        commercial_allowed: false,
        license_id: None,
        order_id: None,
        licensee: None,
        email: None,
        seats: None,
        issued_at: None,
        expires_at: None,
        days_remaining: None,
        features: Vec::new(),
        machine_fingerprint: machine_fp,
        bound_to_this_machine: false,
        message: format!(
            "Personal Non-Commercial Free Edition (PolyForm Noncommercial 1.0.0); commercial use requires a paid license ({COMMERCIAL_CONTACT_EMAIL})."
        ),
    }
}

pub fn load_license_status(data_dir: &Path) -> LicenseStatus {
    let machine_fp = compute_machine_fingerprint();
    let legacy_fp = compute_legacy_machine_fingerprint();
    let path = data_dir.join(LICENSE_FILE_NAME);
    let Ok(raw) = fs::read_to_string(&path) else {
        return community_status(machine_fp);
    };
    if raw.trim().is_empty() {
        return community_status(machine_fp);
    }
    let pubkey = match embedded_public_key_bytes() {
        Ok(pk) => pk,
        Err(err) => {
            return LicenseStatus {
                state: "invalid".to_string(),
                edition: "community".to_string(),
                commercial_allowed: false,
                license_id: None,
                order_id: None,
                licensee: None,
                email: None,
                seats: None,
                issued_at: None,
                expires_at: None,
                days_remaining: None,
                features: Vec::new(),
                machine_fingerprint: machine_fp,
                bound_to_this_machine: false,
                message: format!("[LIC_ERR_PUBKEY_CONFIG] License public key configuration error: {err}"),
            };
        }
    };
    let accepted = [machine_fp.as_str(), legacy_fp.as_str()];
    match verify_license_token_full(
        &raw,
        &pubkey,
        Utc::now().timestamp(),
        &accepted,
        REVOKED_LICENSE_IDS,
    ) {
        Ok(status) => status,
        Err(err) => LicenseStatus {
            state: "invalid".to_string(),
            edition: "community".to_string(),
            commercial_allowed: false,
            license_id: None,
            order_id: None,
            licensee: None,
            email: None,
            seats: None,
            issued_at: None,
            expires_at: None,
            days_remaining: None,
            features: Vec::new(),
            machine_fingerprint: machine_fp,
            bound_to_this_machine: false,
            message: format!("[LIC_ERR_LOCAL_FILE_INVALID] {err}"),
        },
    }
}

pub fn activate_license(data_dir: &Path, raw_token: &str) -> Result<LicenseStatus> {
    let machine_fp = compute_machine_fingerprint();
    let legacy_fp = compute_legacy_machine_fingerprint();
    let pubkey = embedded_public_key_bytes()?;
    let accepted = [machine_fp.as_str(), legacy_fp.as_str()];
    let status = verify_license_token_full(
        raw_token,
        &pubkey,
        Utc::now().timestamp(),
        &accepted,
        REVOKED_LICENSE_IDS,
    )?;
    if status.state == "expired" {
        return Err(anyhow!("{}", status.message));
    }
    let compact = normalize_token(raw_token);
    let path = data_dir.join(LICENSE_FILE_NAME);
    write_atomic_bytes(&path, compact.as_bytes(), true)?;
    Ok(status)
}

pub fn remove_license(data_dir: &Path) -> Result<LicenseStatus> {
    let path = data_dir.join(LICENSE_FILE_NAME);
    if path.exists() {
        fs::remove_file(&path)?;
    }
    Ok(community_status(compute_machine_fingerprint()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::rand::SystemRandom;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    fn sign_test_token(keypair: &Ed25519KeyPair, payload: &CommercialLicensePayload) -> String {
        let json = serde_json::to_vec(payload).unwrap();
        let payload_b64 = URL_SAFE_NO_PAD.encode(&json);
        let msg = format!("{LICENSE_TOKEN_PREFIX}.{payload_b64}");
        let sig = keypair.sign(msg.as_bytes());
        let sig_b64 = URL_SAFE_NO_PAD.encode(sig.as_ref());
        format!("{msg}.{sig_b64}")
    }

    #[test]
    fn ed25519_license_verification_valid_tampered_expired_revoked_and_machine_bound() {
        assert_eq!(embedded_public_key_bytes().unwrap().len(), 32);

        let rng = SystemRandom::new();
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).unwrap();
        let kp = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap();
        let pubkey = kp.public_key().as_ref();

        let now = 1_800_000_000i64;
        let fp = "AS-1122-3344-5566-7788";

        let payload = CommercialLicensePayload {
            license_id: "AS-2026-0001".into(),
            order_id: Some("ORD-20261210-001".into()),
            edition: "pro".into(),
            licensee: "Acme Corp".into(),
            email: "ops@acme.example".into(),
            seats: 5,
            issued_at: now - 3600,
            expires_at: Some(now + 86_400 * 30),
            machine_fingerprint: Some(fp.into()),
            features: vec!["commercial-use".into(), "mcp-pro".into()],
        };
        let token = sign_test_token(&kp, &payload);
        let ok = verify_license_token_with_pubkey(&token, pubkey, now, fp).unwrap();
        assert_eq!(ok.state, "active");
        assert_eq!(ok.edition, "pro");
        assert_eq!(ok.order_id.as_deref(), Some("ORD-20261210-001"));
        assert!(ok.commercial_allowed);
        assert!(ok.bound_to_this_machine);
        assert_eq!(ok.days_remaining, Some(30));

        // Legacy fingerprint fallback works cleanly when migrating from v1 to v2 hw fingerprint
        let compat = verify_license_token_full(&token, pubkey, now, &["AS-AAAA-BBBB-CCCC-DDDD", fp], &[]).unwrap();
        assert!(compat.commercial_allowed);

        // Revoked license ID or order ID rejected
        let revoked_by_lic = verify_license_token_full(&token, pubkey, now, &[fp], &["AS-2026-0001"]);
        assert!(revoked_by_lic.is_err());
        let revoked_by_ord = verify_license_token_full(&token, pubkey, now, &[fp], &["ORD-20261210-001"]);
        assert!(revoked_by_ord.is_err());

        // Wrong machine rejected
        let wrong_machine =
            verify_license_token_with_pubkey(&token, pubkey, now, "AS-9999-0000-0000-0000");
        assert!(wrong_machine.is_err());

        // Tampered payload rejected
        let mut tampered = token.clone();
        tampered.replace_range(18..20, "AA");
        assert!(verify_license_token_with_pubkey(&tampered, pubkey, now, fp).is_err());

        // Expired license detected cleanly
        let expired_status =
            verify_license_token_with_pubkey(&token, pubkey, now + 86_400 * 31, fp).unwrap();
        assert_eq!(expired_status.state, "expired");
        assert!(!expired_status.commercial_allowed);

        // Perpetual enterprise site license
        let site_payload = CommercialLicensePayload {
            license_id: "AS-ENT-009".into(),
            order_id: None,
            edition: "enterprise".into(),
            licensee: "Enterprise Inc.".into(),
            email: "it@ent.example".into(),
            seats: 0,
            issued_at: now,
            expires_at: None,
            machine_fingerprint: None,
            features: vec!["commercial-use".into(), "offline-site".into()],
        };
        let site_token = sign_test_token(&kp, &site_payload);
        let site_ok = verify_license_token_with_pubkey(&site_token, pubkey, now, fp).unwrap();
        assert_eq!(site_ok.state, "active");
        assert_eq!(site_ok.edition, "enterprise");
        assert!(site_ok.commercial_allowed);
        assert!(!site_ok.bound_to_this_machine);
        assert_eq!(site_ok.days_remaining, None);
    }
}
