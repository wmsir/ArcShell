//! Unified FWPT platform fleet telemetry reporter for ArcShell.
//!
//! Sends minimal, non-PII device check-in heartbeats (app key, salted anonymous device ID,
//! app version, OS/arch, distribution channel, anonymized device alias) to the FWPT platform so
//! administrators can observe active installations and version distribution.
//!
//! Strictly gated behind BOTH explicit privacy consent (`privacy_consent_accepted == true`)
//! AND user opt-in (`anonymous_analytics == true`). Never sends plaintext computer hostnames,
//! never blocks startup, silently ignores network errors, and respects opt-out via
//! `ARCSHELL_TELEMETRY_OPT_OUT=1` or `FWPT_TELEMETRY_OPT_OUT=1`.

use crate::license::compute_machine_fingerprint;
use crate::ArcShellCore;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::sync::{Arc, Once};
use std::time::Duration;

pub const DEFAULT_PLATFORM_PING_URL: &str = "https://fwpt.cn/api/v1/inquiry/device-ping";
const INITIAL_DELAY_SECS: u64 = 5;
const CONSENT_POLL_INTERVAL_SECS: u64 = 60;
const HEARTBEAT_INTERVAL_SECS: u64 = 30 * 60;
const REQUEST_TIMEOUT_SECS: u64 = 6;

static INIT_RUSTLS_RING: Once = Once::new();

#[allow(deprecated)]
fn ensure_rustls_ring_provider() {
    INIT_RUSTLS_RING.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FleetDevicePing {
    pub app_key: &'static str,
    pub device_id: String,
    pub app_version: &'static str,
    pub os: &'static str,
    pub os_version: String,
    pub arch: &'static str,
    pub channel: &'static str,
    pub device_name: String,
    pub locale: String,
}

fn is_opted_out() -> bool {
    for key in ["ARCSHELL_TELEMETRY_OPT_OUT", "FWPT_TELEMETRY_OPT_OUT"] {
        if let Ok(val) = std::env::var(key) {
            let v = val.trim().to_ascii_lowercase();
            if matches!(v.as_str(), "1" | "true" | "yes" | "on") {
                return true;
            }
        }
    }
    if let Ok(url) = std::env::var("ARCSHELL_TELEMETRY_URL") {
        let v = url.trim().to_ascii_lowercase();
        if matches!(v.as_str(), "0" | "off" | "none" | "disabled") {
            return true;
        }
    }
    false
}

fn resolve_endpoint() -> String {
    std::env::var("ARCSHELL_TELEMETRY_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| s.starts_with("https://") || s.starts_with("http://127.0.0.1"))
        .unwrap_or_else(|| DEFAULT_PLATFORM_PING_URL.to_string())
}

pub fn compute_anonymous_device_id(machine_fp: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"arcshell-fleet-v1|");
    hasher.update(machine_fp.trim().as_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(32);
    for b in &digest[..16] {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn detect_os_name() -> &'static str {
    #[cfg(target_env = "ohos")]
    {
        "harmonyos"
    }
    #[cfg(not(target_env = "ohos"))]
    {
        std::env::consts::OS
    }
}

fn detect_channel(portable: bool) -> &'static str {
    #[cfg(target_env = "ohos")]
    {
        let _ = portable;
        "harmonyos"
    }
    #[cfg(not(target_env = "ohos"))]
    {
        if portable {
            return "portable";
        }
        match std::env::consts::OS {
            "windows" => "desktop-windows",
            "macos" => "desktop-macos",
            "linux" => "desktop-linux",
            _ => "desktop",
        }
    }
}

fn anonymized_device_label(device_id: &str) -> String {
    let short = &device_id[..device_id.len().min(8)];
    format!("arcshell-{}-{short}", detect_os_name())
}

pub fn build_device_ping_payload(portable: bool, locale: &str) -> FleetDevicePing {
    let fp = compute_machine_fingerprint();
    let device_id = compute_anonymous_device_id(&fp);
    let device_name = anonymized_device_label(&device_id);
    FleetDevicePing {
        app_key: "arcshell",
        device_id,
        app_version: env!("CARGO_PKG_VERSION"),
        os: detect_os_name(),
        os_version: String::new(),
        arch: std::env::consts::ARCH,
        channel: detect_channel(portable),
        device_name,
        locale: locale.trim().chars().take(24).collect(),
    }
}

fn build_http_client() -> Option<reqwest::Client> {
    ensure_rustls_ring_provider();
    reqwest::Client::builder()
        .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .connect_timeout(Duration::from_secs(4))
        .user_agent(format!("ArcShell/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .ok()
}

pub async fn send_once(client: &reqwest::Client, endpoint: &str, payload: &FleetDevicePing) {
    let _ = client.post(endpoint).json(payload).send().await;
}

/// Spawns inside an async runtime; sends a startup check-in ONLY after the user has
/// explicitly accepted the privacy policy AND enabled `anonymous_analytics`.
/// Refreshes every 30 minutes without blocking the UI or failing loudly.
pub async fn run_background_reporter(core: Arc<ArcShellCore>, portable: bool) {
    if is_opted_out() {
        return;
    }
    tokio::time::sleep(Duration::from_secs(INITIAL_DELAY_SECS)).await;

    let Some(client) = build_http_client() else {
        return;
    };
    let endpoint = resolve_endpoint();

    loop {
        if is_opted_out() {
            tokio::time::sleep(Duration::from_secs(HEARTBEAT_INTERVAL_SECS)).await;
            continue;
        }
        let settings = core.storage.get_settings().await;
        if settings.privacy_consent_accepted && settings.anonymous_analytics {
            let payload = build_device_ping_payload(portable, &settings.locale);
            send_once(&client, &endpoint, &payload).await;
            tokio::time::sleep(Duration::from_secs(HEARTBEAT_INTERVAL_SECS)).await;
        } else {
            tokio::time::sleep(Duration::from_secs(CONSENT_POLL_INTERVAL_SECS)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn anonymous_device_id_is_deterministic_32_hex() {
        let a = compute_anonymous_device_id("AS-1234-5678-9ABC-DEF0");
        let b = compute_anonymous_device_id("AS-1234-5678-9ABC-DEF0");
        let c = compute_anonymous_device_id("AS-0000-0000-0000-0001");
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert_eq!(a.len(), 32);
        assert!(a.chars().all(|ch| ch.is_ascii_hexdigit()));
    }

    #[test]
    fn payload_uses_canonical_app_key_and_channel() {
        let p = build_device_ping_payload(true, "zh-CN");
        assert_eq!(p.app_key, "arcshell");
        assert_eq!(p.device_id.len(), 32);
        assert_eq!(p.locale, "zh-CN");
        assert!(p.device_name.starts_with("arcshell-"));
        #[cfg(not(target_env = "ohos"))]
        assert_eq!(p.channel, "portable");
    }
}
