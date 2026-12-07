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

pub const LICENSE_FILE_NAME: &str = "license.lic";
pub const LICENSE_TOKEN_PREFIX: &str = "ARCSHELL-LIC-V1";
pub const COMMERCIAL_CONTACT_EMAIL: &str = "admin@fwpt.cn";

/// Fallback 32-byte Ed25519 public key (base64).
/// Production releases should inject the copyright holder's official Ed25519 public key at build time
/// via the `ARCSHELL_LICENSE_PUBKEY_B64` environment variable (GitHub Actions Secret/Variable).
/// The corresponding private signing key MUST NEVER be committed to git.
const FALLBACK_LICENSE_PUBKEY_B64: &str = "r0wL9F1fM9J0lL2d7nG4b9R3tZ8xV2pK6cM1wQ5yN8E=";

fn default_seats() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommercialLicensePayload {
    pub license_id: String,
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
        .unwrap_or(FALLBACK_LICENSE_PUBKEY_B64);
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

/// Deterministic, privacy-preserving machine fingerprint (`AS-XXXX-XXXX-XXXX-XXXX`)
/// derived from OS, architecture, host identifier, and user profile path.
pub fn compute_machine_fingerprint() -> String {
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

    format!(
        "AS-{:02X}{:02X}-{:02X}{:02X}-{:02X}{:02X}-{:02X}{:02X}",
        digest[0], digest[1], digest[2], digest[3], digest[4], digest[5], digest[6], digest[7]
    )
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

pub fn verify_license_token_with_pubkey(
    raw_token: &str,
    pubkey_bytes: &[u8],
    now_ts: i64,
    current_machine_fp: &str,
) -> Result<LicenseStatus> {
    let compact = normalize_token(raw_token);
    let mut parts = compact.split('.');
    let prefix = parts.next().unwrap_or("");
    let payload_b64 = parts
        .next()
        .ok_or_else(|| anyhow!("授权码格式无效：缺少载荷段（应以 {LICENSE_TOKEN_PREFIX}. 开头）"))?;
    let sig_b64 = parts
        .next()
        .ok_or_else(|| anyhow!("授权码格式无效：缺少 Ed25519 签名段"))?;
    if parts.next().is_some() || prefix != LICENSE_TOKEN_PREFIX {
        return Err(anyhow!(
            "授权码格式无效：必须为 {LICENSE_TOKEN_PREFIX}.<payload>.<signature>"
        ));
    }

    let sig_bytes = URL_SAFE_NO_PAD
        .decode(sig_b64)
        .map_err(|e| anyhow!("授权码签名 Base64URL 解码失败: {e}"))?;
    if sig_bytes.len() != 64 {
        return Err(anyhow!("授权码 Ed25519 签名长度错误（应为 64 字节）"));
    }

    let signed_msg = format!("{LICENSE_TOKEN_PREFIX}.{payload_b64}");
    let verifier = UnparsedPublicKey::new(&ED25519, pubkey_bytes);
    verifier
        .verify(signed_msg.as_bytes(), &sig_bytes)
        .map_err(|_| anyhow!("Ed25519 签名校验失败：授权码被篡改或非官方签发"))?;

    let payload_bytes = URL_SAFE_NO_PAD
        .decode(payload_b64)
        .map_err(|e| anyhow!("授权码载荷解码失败: {e}"))?;
    let payload: CommercialLicensePayload = serde_json::from_slice(&payload_bytes)
        .map_err(|e| anyhow!("授权码 JSON 解析失败: {e}"))?;

    if payload.license_id.trim().is_empty() || payload.licensee.trim().is_empty() {
        return Err(anyhow!("授权码缺少授权编号或被授权主体信息"));
    }

    let edition = normalize_edition(&payload.edition);
    if !matches!(edition.as_str(), "pro" | "team" | "enterprise") {
        return Err(anyhow!("未知商业授权版本：'{}'", payload.edition));
    }

    let bound_to_this_machine = match payload
        .machine_fingerprint
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(expected_fp) => {
            if !expected_fp.eq_ignore_ascii_case(current_machine_fp) {
                return Err(anyhow!(
                    "设备指纹不匹配：该授权仅限设备 {expected_fp}，当前设备为 {current_machine_fp}"
                ));
            }
            true
        }
        None => false,
    };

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
        "enterprise" => "企业站点授权",
        "team" => "团队商业版",
        _ => "个人商业 Pro 版",
    };
    let message = if expired {
        format!(
            "{edition_label}已到期（被授权方：{}）。继续商用请联系 {COMMERCIAL_CONTACT_EMAIL} 续期。",
            payload.licensee
        )
    } else {
        match days_remaining {
            Some(days) => format!(
                "已激活 {edition_label}（被授权方：{}，剩余 {days} 天）",
                payload.licensee
            ),
            None => format!("已激活 {edition_label}（被授权方：{}，永久授权）", payload.licensee),
        }
    };

    Ok(LicenseStatus {
        state,
        edition,
        commercial_allowed: !expired,
        license_id: Some(payload.license_id),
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
        machine_fingerprint: current_machine_fp.to_string(),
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
            "当前为个人非商业免费版（PolyForm Noncommercial 1.0.0）；企业内部运维或任何商业用途须付费购买商业授权（{COMMERCIAL_CONTACT_EMAIL}）。"
        ),
    }
}

pub fn load_license_status(data_dir: &Path) -> LicenseStatus {
    let machine_fp = compute_machine_fingerprint();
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
                licensee: None,
                email: None,
                seats: None,
                issued_at: None,
                expires_at: None,
                days_remaining: None,
                features: Vec::new(),
                machine_fingerprint: machine_fp,
                bound_to_this_machine: false,
                message: format!("授权公钥配置异常：{err}"),
            };
        }
    };
    match verify_license_token_with_pubkey(&raw, &pubkey, Utc::now().timestamp(), &machine_fp) {
        Ok(status) => status,
        Err(err) => LicenseStatus {
            state: "invalid".to_string(),
            edition: "community".to_string(),
            commercial_allowed: false,
            license_id: None,
            licensee: None,
            email: None,
            seats: None,
            issued_at: None,
            expires_at: None,
            days_remaining: None,
            features: Vec::new(),
            machine_fingerprint: machine_fp,
            bound_to_this_machine: false,
            message: format!("本地授权文件校验未通过：{err}"),
        },
    }
}

pub fn activate_license(data_dir: &Path, raw_token: &str) -> Result<LicenseStatus> {
    let machine_fp = compute_machine_fingerprint();
    let pubkey = embedded_public_key_bytes()?;
    let status =
        verify_license_token_with_pubkey(raw_token, &pubkey, Utc::now().timestamp(), &machine_fp)?;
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
    fn ed25519_license_verification_valid_tampered_expired_and_machine_bound() {
        assert_eq!(embedded_public_key_bytes().unwrap().len(), 32);

        let rng = SystemRandom::new();
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).unwrap();
        let kp = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap();
        let pubkey = kp.public_key().as_ref();

        let now = 1_800_000_000i64;
        let fp = "AS-1122-3344-5566-7788";

        // 1. Valid machine-bound Pro license
        let payload = CommercialLicensePayload {
            license_id: "AS-2026-0001".into(),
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
        assert!(ok.commercial_allowed);
        assert!(ok.bound_to_this_machine);
        assert_eq!(ok.days_remaining, Some(30));

        // 2. Wrong machine rejected
        let wrong_machine = verify_license_token_with_pubkey(&token, pubkey, now, "AS-9999-0000-0000-0000");
        assert!(wrong_machine.is_err());

        // 3. Tampered payload rejected
        let mut tampered = token.clone();
        tampered.replace_range(18..20, "AA");
        assert!(verify_license_token_with_pubkey(&tampered, pubkey, now, fp).is_err());

        // 4. Expired license detected cleanly
        let expired_status =
            verify_license_token_with_pubkey(&token, pubkey, now + 86_400 * 31, fp).unwrap();
        assert_eq!(expired_status.state, "expired");
        assert!(!expired_status.commercial_allowed);

        // 5. Perpetual enterprise site license (no machine binding, no expiry)
        let site_payload = CommercialLicensePayload {
            license_id: "AS-ENT-009".into(),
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
