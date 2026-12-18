//! ArcShell native update checker.
//!
//! Queries the authoritative primary feed `https://fwpt.cn/downloads/arcshell/latest.json?t=<unix_secs>`
//! directly from Rust (bypassing WebView CORS/CSP limits) and matches the installer asset for the
//! current OS, CPU architecture, portable/installed mode, and Linux distribution.
//! Any GitHub Releases fallback is strictly opt-in (`ARCSHELL_UPDATER_GITHUB_FALLBACK=1`) because
//! the upstream repository may be private and return unauthenticated 404 responses.

use serde::{Deserialize, Serialize};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const DOMESTIC_MANIFEST_URL: &str = "https://fwpt.cn/downloads/arcshell/latest.json";
const DOMESTIC_DOWNLOAD_PAGE: &str = "https://fwpt.cn/arcshell.html";
const GITHUB_RELEASES_API: &str = "https://api.github.com/repos/wmsir/ArcShell/releases/latest";
const GITHUB_RELEASES_ALL_API: &str =
    "https://api.github.com/repos/wmsir/ArcShell/releases?per_page=10";
const GITHUB_RELEASES_PAGE: &str = "https://github.com/wmsir/ArcShell/releases";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub mandatory_upgrade: bool,
    pub min_supported_version: Option<String>,
    pub release_url: String,
    pub release_name: String,
    pub release_notes: String,
    pub published_at: String,
    pub source: String,
    pub channel: String,
    pub asset_url: String,
    pub asset_name: String,
    pub asset_size: u64,
}

#[derive(Debug, Clone, Deserialize)]
struct RemoteAsset {
    name: String,
    #[serde(default)]
    browser_download_url: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    size: u64,
}

#[derive(Debug, Clone, Deserialize)]
struct DomesticManifest {
    #[serde(default)]
    version: Option<String>,
    #[serde(default)]
    tag_name: Option<String>,
    #[serde(default, rename = "betaVersion")]
    beta_version: Option<String>,
    #[serde(default, rename = "minSupportedVersion")]
    min_supported_version: Option<String>,
    #[serde(default, rename = "releaseUrl")]
    release_url: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default, rename = "betaReleaseUrl")]
    beta_release_url: Option<String>,
    #[serde(default, rename = "releaseName")]
    release_name: Option<String>,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default, rename = "publishedAt")]
    published_at: Option<String>,
    #[serde(default, rename = "published_at")]
    published_at_snake: Option<String>,
    #[serde(default)]
    assets: Vec<RemoteAsset>,
}

#[derive(Debug, Clone, Deserialize)]
struct GithubRelease {
    #[serde(default)]
    tag_name: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    assets: Vec<RemoteAsset>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedSemver {
    major: u64,
    minor: u64,
    patch: u64,
    pre: Vec<String>,
}

pub fn normalize_version(raw: &str) -> String {
    raw.trim().trim_start_matches(['v', 'V']).trim().to_string()
}

fn parse_semver(raw: &str) -> Option<ParsedSemver> {
    let clean = normalize_version(raw);
    let no_build = clean.split('+').next().unwrap_or("");
    let mut parts = no_build.splitn(2, '-');
    let core = parts.next().unwrap_or("");
    let pre_raw = parts.next().unwrap_or("").trim();
    let nums: Vec<&str> = core.split('.').collect();
    if nums.len() < 2 || nums.len() > 3 {
        return None;
    }
    let major = nums[0].parse::<u64>().ok()?;
    let minor = nums[1].parse::<u64>().ok()?;
    let patch = if nums.len() == 3 {
        nums[2].parse::<u64>().ok()?
    } else {
        0
    };
    let pre = if pre_raw.is_empty() {
        Vec::new()
    } else {
        pre_raw
            .split('.')
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .collect()
    };
    Some(ParsedSemver {
        major,
        minor,
        patch,
        pre,
    })
}

pub fn compare_semver(a: &str, b: &str) -> i32 {
    let (Some(pa), Some(pb)) = (parse_semver(a), parse_semver(b)) else {
        return match normalize_version(a).cmp(&normalize_version(b)) {
            std::cmp::Ordering::Greater => 1,
            std::cmp::Ordering::Less => -1,
            std::cmp::Ordering::Equal => 0,
        };
    };
    if pa.major != pb.major {
        return if pa.major > pb.major { 1 } else { -1 };
    }
    if pa.minor != pb.minor {
        return if pa.minor > pb.minor { 1 } else { -1 };
    }
    if pa.patch != pb.patch {
        return if pa.patch > pb.patch { 1 } else { -1 };
    }
    if pa.pre.is_empty() && pb.pre.is_empty() {
        return 0;
    }
    if pa.pre.is_empty() {
        return 1;
    }
    if pb.pre.is_empty() {
        return -1;
    }
    let max_len = pa.pre.len().max(pb.pre.len());
    for i in 0..max_len {
        let sa = pa.pre.get(i);
        let sb = pb.pre.get(i);
        match (sa, sb) {
            (None, Some(_)) => return -1,
            (Some(_), None) => return 1,
            (Some(a_seg), Some(b_seg)) => {
                let na = a_seg.parse::<u64>().ok();
                let nb = b_seg.parse::<u64>().ok();
                match (na, nb) {
                    (Some(x), Some(y)) if x != y => return if x > y { 1 } else { -1 },
                    (Some(_), None) => return -1,
                    (None, Some(_)) => return 1,
                    _ if a_seg != b_seg => return if a_seg > b_seg { 1 } else { -1 },
                    _ => {}
                }
            }
            (None, None) => {}
        }
    }
    0
}

pub fn sanitize_release_url(raw: Option<&str>, fallback: &str) -> String {
    if let Some(val) = raw {
        let trimmed = val.trim();
        if trimmed.starts_with("https://fwpt.cn/")
            || trimmed == "https://fwpt.cn"
            || trimmed.starts_with("https://github.com/wmsir/ArcShell/")
        {
            return trimmed.to_string();
        }
    }
    fallback.to_string()
}

pub fn cache_busted_url(base: &str, ts_secs: u64) -> String {
    let sep = if base.contains('?') { '&' } else { '?' };
    format!("{base}{sep}t={ts_secs}")
}

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinuxPkgPref {
    AppImage,
    Deb,
    Rpm,
}

fn arch_matches(lower_name: &str, arch: &str) -> bool {
    if arch == "aarch64" || arch == "arm64" {
        lower_name.contains("aarch64") || lower_name.contains("arm64")
    } else {
        lower_name.contains("amd64") || lower_name.contains("x86_64") || lower_name.contains("x64")
    }
}

fn detect_linux_pkg_pref() -> LinuxPkgPref {
    if std::env::var_os("APPIMAGE").is_some() {
        return LinuxPkgPref::AppImage;
    }
    #[cfg(target_os = "linux")]
    {
        let has_dpkg = std::path::Path::new("/usr/bin/dpkg").exists();
        let has_rpm = std::path::Path::new("/usr/bin/rpm").exists();
        if has_dpkg && !has_rpm {
            return LinuxPkgPref::Deb;
        }
        if has_rpm && !has_dpkg {
            return LinuxPkgPref::Rpm;
        }
        if let Ok(os_release) = std::fs::read_to_string("/etc/os-release") {
            let lower = os_release.to_ascii_lowercase();
            if lower.contains("kylin")
                || lower.contains("ubuntu")
                || lower.contains("debian")
                || lower.contains("uos")
                || lower.contains("uniontech")
                || lower.contains("deepin")
            {
                return if has_dpkg {
                    LinuxPkgPref::Deb
                } else {
                    LinuxPkgPref::Rpm
                };
            }
            if lower.contains("fedora")
                || lower.contains("rhel")
                || lower.contains("centos")
                || lower.contains("openeuler")
                || lower.contains("suse")
            {
                return LinuxPkgPref::Rpm;
            }
        }
    }
    LinuxPkgPref::AppImage
}

pub fn is_running_portable() -> bool {
    std::env::current_exe()
        .ok()
        .and_then(|p| {
            p.file_name()
                .map(|n| n.to_string_lossy().to_ascii_lowercase())
        })
        .is_some_and(|name| name.contains("portable"))
}

pub fn pick_asset_for_mode_and_linux<'a>(
    names: &'a [String],
    os: &str,
    arch: &str,
    prefer_portable: bool,
    linux_pref: LinuxPkgPref,
) -> Option<&'a String> {
    let find = |pred: &dyn Fn(&str) -> bool| names.iter().find(|n| pred(&n.to_lowercase()));
    match os {
        "windows" => {
            if prefer_portable {
                find(&|n| n.ends_with("-portable.exe") && arch_matches(n, arch))
                    .or_else(|| find(&|n| n.ends_with("-setup.exe") && arch_matches(n, arch)))
                    .or_else(|| find(&|n| n.ends_with(".msi") && arch_matches(n, arch)))
                    .or_else(|| find(&|n| n.ends_with("-portable.exe")))
                    .or_else(|| find(&|n| n.ends_with("-setup.exe")))
                    .or_else(|| find(&|n| n.ends_with(".exe")))
            } else {
                find(&|n| n.ends_with("-setup.exe") && arch_matches(n, arch))
                    .or_else(|| find(&|n| n.ends_with(".msi") && arch_matches(n, arch)))
                    .or_else(|| find(&|n| n.ends_with("-portable.exe") && arch_matches(n, arch)))
                    .or_else(|| find(&|n| n.ends_with("-setup.exe")))
                    .or_else(|| find(&|n| n.ends_with(".msi")))
                    .or_else(|| find(&|n| n.ends_with(".exe")))
            }
        }
        "macos" => {
            let is_arm = arch == "aarch64" || arch == "arm64";
            find(&|n| {
                n.ends_with(".dmg")
                    && if is_arm {
                        n.contains("arm64") || n.contains("aarch64")
                    } else {
                        n.contains("x64") || n.contains("x86_64")
                    }
            })
            .or_else(|| find(&|n| n.ends_with(".dmg")))
        }
        _ => {
            let exts: [&str; 3] = match linux_pref {
                LinuxPkgPref::AppImage => [".appimage", ".deb", ".rpm"],
                LinuxPkgPref::Deb => [".deb", ".appimage", ".rpm"],
                LinuxPkgPref::Rpm => [".rpm", ".appimage", ".deb"],
            };
            for ext in exts {
                if let Some(hit) = find(&|n| n.ends_with(ext) && arch_matches(n, arch)) {
                    return Some(hit);
                }
            }
            for ext in exts {
                if let Some(hit) = find(&|n| n.ends_with(ext)) {
                    return Some(hit);
                }
            }
            None
        }
    }
}

fn pick_asset_fields(assets: &[RemoteAsset], prefer_portable: bool) -> (String, String, u64) {
    let names: Vec<String> = assets.iter().map(|a| a.name.clone()).collect();
    let linux_pref = detect_linux_pkg_pref();
    let picked = pick_asset_for_mode_and_linux(
        &names,
        std::env::consts::OS,
        std::env::consts::ARCH,
        prefer_portable,
        linux_pref,
    )
    .and_then(|name| assets.iter().find(|a| &a.name == name));

    let Some(asset) = picked else {
        return (String::new(), String::new(), 0);
    };
    let raw_url = if !asset.browser_download_url.trim().is_empty() {
        asset.browser_download_url.as_str()
    } else {
        asset.url.as_str()
    };
    let asset_url = sanitize_release_url(Some(raw_url), "");
    if asset_url.is_empty() {
        return (String::new(), String::new(), 0);
    }
    (asset_url, asset.name.clone(), asset.size)
}

fn parse_domestic_manifest(
    data: DomesticManifest,
    current_version: &str,
    channel: &str,
    prefer_portable: bool,
) -> Option<UpdateCheckResult> {
    let stable_raw = data.version.or(data.tag_name).unwrap_or_default();
    let raw_ver = if channel == "beta" {
        if let Some(ref bv) = data.beta_version {
            if compare_semver(
                bv,
                if stable_raw.is_empty() {
                    "0.0.0"
                } else {
                    &stable_raw
                },
            ) >= 0
            {
                bv.clone()
            } else {
                stable_raw
            }
        } else {
            stable_raw
        }
    } else {
        stable_raw
    };
    let latest_version = normalize_version(&raw_ver);
    if latest_version.is_empty() {
        return None;
    }
    let current_norm = normalize_version(current_version);
    let min_supported = data
        .min_supported_version
        .map(|s| normalize_version(&s))
        .filter(|s| !s.is_empty());
    let mandatory_upgrade = min_supported
        .as_deref()
        .is_some_and(|min_v| compare_semver(min_v, &current_norm) > 0);

    let raw_url = if channel == "beta" {
        data.beta_release_url.or(data.release_url).or(data.html_url)
    } else {
        data.release_url.or(data.html_url)
    };
    let (asset_url, asset_name, asset_size) = pick_asset_fields(&data.assets, prefer_portable);

    Some(UpdateCheckResult {
        current_version: current_norm.clone(),
        has_update: compare_semver(&latest_version, &current_norm) > 0 || mandatory_upgrade,
        release_name: data
            .release_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("v{latest_version}")),
        latest_version,
        mandatory_upgrade,
        min_supported_version: min_supported,
        release_url: sanitize_release_url(raw_url.as_deref(), DOMESTIC_DOWNLOAD_PAGE),
        release_notes: data
            .notes
            .or(data.body)
            .unwrap_or_default()
            .trim()
            .to_string(),
        published_at: data
            .published_at
            .or(data.published_at_snake)
            .unwrap_or_default()
            .trim()
            .to_string(),
        source: "fwpt".to_string(),
        channel: channel.to_string(),
        asset_url,
        asset_name,
        asset_size,
    })
}

fn parse_github_release(
    data: GithubRelease,
    current_version: &str,
    channel: &str,
    prefer_portable: bool,
) -> Option<UpdateCheckResult> {
    let raw_ver = data
        .tag_name
        .or_else(|| data.name.clone())
        .unwrap_or_default();
    let latest_version = normalize_version(&raw_ver);
    if latest_version.is_empty() {
        return None;
    }
    let current_norm = normalize_version(current_version);
    let (asset_url, asset_name, asset_size) = pick_asset_fields(&data.assets, prefer_portable);

    Some(UpdateCheckResult {
        current_version: current_norm.clone(),
        has_update: compare_semver(&latest_version, &current_norm) > 0,
        mandatory_upgrade: false,
        min_supported_version: None,
        release_url: sanitize_release_url(data.html_url.as_deref(), GITHUB_RELEASES_PAGE),
        release_name: data
            .name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("v{latest_version}")),
        latest_version,
        release_notes: data.body.unwrap_or_default().trim().to_string(),
        published_at: data.published_at.unwrap_or_default().trim().to_string(),
        source: "github".to_string(),
        channel: channel.to_string(),
        asset_url,
        asset_name,
        asset_size,
    })
}

fn fetch_json_text(
    agent: &ureq::Agent,
    url: &str,
    current: &str,
    accept: &str,
) -> Result<String, String> {
    let resp = agent
        .get(url)
        .set("User-Agent", &format!("ArcShell/{current}"))
        .set("Accept", accept)
        .set("Cache-Control", "no-cache")
        .set("Pragma", "no-cache")
        .call();

    match resp {
        Ok(r) => r
            .into_string()
            .map_err(|e| format!("UPDATE_ERR_READ:{e}")),
        Err(ureq::Error::Status(403, _)) | Err(ureq::Error::Status(429, _)) => {
            Err("UPDATE_ERR_RATE_LIMITED".to_string())
        }
        Err(ureq::Error::Status(code, _)) => Err(format!("UPDATE_ERR_HTTP:{code}")),
        Err(_) => Err("UPDATE_ERR_NETWORK".to_string()),
    }
}

fn parse_bool_flag(raw: Option<&str>) -> bool {
    raw.is_some_and(|v| {
        matches!(
            v.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes"
        )
    })
}

fn github_fallback_enabled() -> bool {
    let val = std::env::var("ARCSHELL_UPDATER_GITHUB_FALLBACK").ok();
    parse_bool_flag(val.as_deref())
}

pub fn check(channel: &str, prefer_portable: bool) -> Result<UpdateCheckResult, String> {
    let current = env!("CARGO_PKG_VERSION");
    let ch = if channel == "beta" { "beta" } else { "stable" };
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(6))
        .timeout(Duration::from_secs(12))
        .build();

    let manifest_url = cache_busted_url(DOMESTIC_MANIFEST_URL, now_secs);
    let primary_err: String = match fetch_json_text(&agent, &manifest_url, current, "application/json") {
        Ok(text) => {
            if let Some(res) = serde_json::from_str::<DomesticManifest>(
                text.trim_start_matches('\u{feff}'),
            )
            .ok()
            .and_then(|m| parse_domestic_manifest(m, current, ch, prefer_portable))
            {
                // Primary fwpt.cn manifest succeeded: return immediately whether up-to-date or not.
                return Ok(res);
            }
            "UPDATE_ERR_INVALID_PAYLOAD".to_string()
        }
        Err(e) => e,
    };

    // Guarded opt-in fallback to GitHub Releases only if explicitly enabled and primary feed failed.
    if github_fallback_enabled() {
        let gh_agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(4))
            .timeout(Duration::from_secs(8))
            .build();
        let gh_result: Option<UpdateCheckResult> = if ch == "beta" {
            fetch_json_text(
                &gh_agent,
                GITHUB_RELEASES_ALL_API,
                current,
                "application/vnd.github+json",
            )
            .ok()
            .and_then(|text| {
                serde_json::from_str::<Vec<GithubRelease>>(text.trim_start_matches('\u{feff}')).ok()
            })
            .and_then(|list| list.into_iter().find(|r| !r.draft))
            .and_then(|r| parse_github_release(r, current, "beta", prefer_portable))
        } else {
            fetch_json_text(
                &gh_agent,
                GITHUB_RELEASES_API,
                current,
                "application/vnd.github+json",
            )
            .ok()
            .and_then(|text| {
                serde_json::from_str::<GithubRelease>(text.trim_start_matches('\u{feff}')).ok()
            })
            .filter(|r| !r.draft)
            .and_then(|r| parse_github_release(r, current, "stable", prefer_portable))
        };

        if let Some(gh) = gh_result {
            return Ok(gh);
        }
    }

    Err(primary_err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_ordering_matches_frontend() {
        assert!(compare_semver("0.8.1", "0.8.0") > 0);
        assert!(compare_semver("0.8.1-beta.2", "0.8.1-beta.1") > 0);
        assert!(compare_semver("0.8.1-beta.1", "0.8.1") < 0);
        assert_eq!(compare_semver("v0.8.1", "0.8.1"), 0);
    }

    #[test]
    fn picks_arcshell_assets_by_platform_and_mode() {
        let names: Vec<String> = [
            "SHA256SUMS.txt",
            "ArcShell_0.8.1_x64-setup.exe",
            "ArcShell_0.8.1_arm64-setup.exe",
            "ArcShell-0.8.1-windows-x64-portable.exe",
            "ArcShell-0.8.1-windows-arm64-portable.exe",
            "ArcShell_0.8.1_aarch64.dmg",
            "ArcShell_0.8.1_x64.dmg",
            "ArcShell_0.8.1_amd64.deb",
            "ArcShell_0.8.1_arm64.deb",
            "ArcShell_0.8.1_amd64.AppImage",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();

        assert_eq!(
            pick_asset_for_mode_and_linux(&names, "windows", "x86_64", false, LinuxPkgPref::Deb)
                .unwrap(),
            "ArcShell_0.8.1_x64-setup.exe"
        );
        assert_eq!(
            pick_asset_for_mode_and_linux(&names, "windows", "x86_64", true, LinuxPkgPref::Deb)
                .unwrap(),
            "ArcShell-0.8.1-windows-x64-portable.exe"
        );
        assert_eq!(
            pick_asset_for_mode_and_linux(&names, "macos", "aarch64", false, LinuxPkgPref::Deb)
                .unwrap(),
            "ArcShell_0.8.1_aarch64.dmg"
        );
        assert_eq!(
            pick_asset_for_mode_and_linux(&names, "linux", "x86_64", false, LinuxPkgPref::Deb)
                .unwrap(),
            "ArcShell_0.8.1_amd64.deb"
        );
    }

    #[test]
    fn cache_busted_url_appends_timestamp() {
        assert_eq!(
            cache_busted_url("https://fwpt.cn/downloads/arcshell/latest.json", 123),
            "https://fwpt.cn/downloads/arcshell/latest.json?t=123"
        );
    }

    #[test]
    fn github_fallback_flag_is_opt_in() {
        assert!(!parse_bool_flag(None));
        assert!(!parse_bool_flag(Some("")));
        assert!(!parse_bool_flag(Some("0")));
        assert!(!parse_bool_flag(Some("false")));
        assert!(parse_bool_flag(Some("1")));
        assert!(parse_bool_flag(Some("true")));
        assert!(parse_bool_flag(Some("YES")));
    }

    #[test]
    fn domestic_manifest_parses_primary_feed_cleanly() {
        let raw = r#"{
            "version": "0.9.2",
            "minSupportedVersion": "0.4.0",
            "releaseUrl": "https://fwpt.cn/arcshell.html#download",
            "notes": "Primary feed release",
            "assets": []
        }"#;
        let parsed: DomesticManifest = serde_json::from_str(raw).unwrap();
        let up_to_date = parse_domestic_manifest(parsed.clone(), "0.9.2", "stable", false).unwrap();
        assert!(!up_to_date.has_update);
        assert_eq!(up_to_date.source, "fwpt");
        assert_eq!(
            up_to_date.release_url,
            "https://fwpt.cn/arcshell.html#download"
        );

        let outdated = parse_domestic_manifest(parsed, "0.9.1", "stable", false).unwrap();
        assert!(outdated.has_update);
        assert_eq!(outdated.latest_version, "0.9.2");
    }
}
