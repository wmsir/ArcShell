use crate::crypto::{decrypt_with_passphrase, encrypt_with_passphrase, VaultCrypto};
use crate::models::{
    AppSettings, AuthType, ConfigBundleExportOptions, ConfigBundleImportResult, HostConfig,
    HostInput, HostProtocol, HostPublicView, KnownHostRecord, LocalFsEntry, LocalRootItem,
    Snippet, TunnelKind,
};
use anyhow::{anyhow, Context, Result};
use chrono::Utc;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tokio::sync::RwLock;
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};

pub const PORTABLE_CONFIG_DIR_NAME: &str = "config";

fn is_inside_macos_app_bundle(dir: &Path) -> bool {
    let parts: Vec<String> = dir
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_string())
        .collect();
    parts
        .windows(2)
        .any(|w| w[0].eq_ignore_ascii_case("Contents") && w[1].eq_ignore_ascii_case("MacOS"))
}

fn dir_is_writable_or_creatable(dir: &Path) -> bool {
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(format!(".arcshell_probe_{}", Uuid::new_v4()));
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
    {
        Ok(f) => {
            drop(f);
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

fn copy_dir_files_if_missing(src_dir: &Path, dst_dir: &Path, restrict_unix: bool) {
    if !src_dir.is_dir() {
        return;
    }
    if fs::create_dir_all(dst_dir).is_err() {
        return;
    }
    #[cfg(unix)]
    if restrict_unix {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dst_dir, fs::Permissions::from_mode(0o700));
    }
    #[cfg(not(unix))]
    let _ = restrict_unix;

    if let Ok(entries) = fs::read_dir(src_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() {
                if let Some(fname) = p.file_name() {
                    let dst_file = dst_dir.join(fname);
                    if !dst_file.exists() && fs::copy(&p, &dst_file).is_ok() {
                        #[cfg(unix)]
                        if restrict_unix {
                            use std::os::unix::fs::PermissionsExt;
                            let _ = fs::set_permissions(&dst_file, fs::Permissions::from_mode(0o600));
                        }
                    }
                }
            }
        }
    }
}

fn migrate_legacy_configs_if_needed(sources: &[PathBuf], target: &Path) {
    // Only migrate into an uninitialized target directory so we never mix files
    // from different legacy vaults or overwrite active configuration.
    let target_initialized = [".vault.key", "hosts.json", "settings.json"]
        .iter()
        .any(|name| target.join(name).is_file());
    if target_initialized {
        return;
    }

    let core_files = [
        ".vault.key",
        "hosts.json",
        "snippets.json",
        "known_hosts.json",
        "settings.json",
        "mcp_audit.jsonl",
    ];
    let norm_target = fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf());

    // Pick ONE winning source directory: prefer a directory having both hosts.json & .vault.key.
    let mut best_src: Option<PathBuf> = None;
    for src in sources {
        if !src.is_dir() {
            continue;
        }
        let norm_src = fs::canonicalize(src).unwrap_or_else(|_| src.clone());
        if norm_src == norm_target {
            continue;
        }
        let has_hosts_and_key = src.join("hosts.json").is_file() && src.join(".vault.key").is_file();
        let has_any = ["hosts.json", "settings.json", "snippets.json", "known_hosts.json", ".vault.key"]
            .iter()
            .any(|name| src.join(name).is_file());
        if has_hosts_and_key {
            best_src = Some(src.clone());
            break;
        }
        if has_any && best_src.is_none() {
            best_src = Some(src.clone());
        }
    }

    let Some(src) = best_src else {
        return;
    };

    if fs::create_dir_all(target).is_err() {
        return;
    }
    for file in core_files {
        let src_file = src.join(file);
        let dst_file = target.join(file);
        if src_file.is_file() && !dst_file.exists() && fs::copy(&src_file, &dst_file).is_ok() {
            #[cfg(unix)]
            if matches!(file, ".vault.key" | "hosts.json" | "settings.json" | "known_hosts.json") {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(&dst_file, fs::Permissions::from_mode(0o600));
            }
        }
    }

    // keygen.rs stores managed keys in data_dir/keys; also migrate ssh_keys fallback if present.
    copy_dir_files_if_missing(&src.join("keys"), &target.join("keys"), true);
    copy_dir_files_if_missing(&src.join("ssh_keys"), &target.join("ssh_keys"), true);
}

pub const PORTABLE_MARKER_FILE: &str = ".arcshell-portable";
pub const APP_IDENTIFIER: &str = "cn.fwpt.arcshell";
pub const LEGACY_APP_IDENTIFIER: &str = "com.arcshell.workbench";

fn has_initialized_config(dir: &Path) -> bool {
    [".vault.key", "hosts.json", "settings.json"]
        .iter()
        .any(|name| dir.join(name).is_file())
}

fn is_portable_exe_name(exe_path: Option<&Path>) -> bool {
    exe_path
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .is_some_and(|name| name.to_ascii_lowercase().contains("portable"))
}

pub fn is_portable_data_dir(data_dir: &Path) -> bool {
    let Some(exe_dir) = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
    else {
        return false;
    };
    let portable = exe_dir.join(PORTABLE_CONFIG_DIR_NAME);
    let norm_data = fs::canonicalize(data_dir).unwrap_or_else(|_| data_dir.to_path_buf());
    let norm_portable = fs::canonicalize(&portable).unwrap_or(portable);
    norm_data == norm_portable
}

pub fn resolve_data_dir_with(exe_dir: Option<&Path>, fallback_app_data: Option<PathBuf>) -> PathBuf {
    resolve_data_dir_with_mode(exe_dir, fallback_app_data, false)
}

pub fn resolve_data_dir_with_mode(
    exe_dir: Option<&Path>,
    fallback_app_data: Option<PathBuf>,
    force_portable: bool,
) -> PathBuf {
    let mut legacy_sources = Vec::new();
    if let Some(ed) = exe_dir {
        legacy_sources.push(ed.to_path_buf());
    }
    if let Some(ref fb) = fallback_app_data {
        legacy_sources.push(fb.clone());
    }
    resolve_data_dir_internal(exe_dir, fallback_app_data, &legacy_sources, force_portable)
}

pub fn resolve_data_dir(fallback_app_data: Option<PathBuf>) -> PathBuf {
    let exe_path = std::env::current_exe().ok();
    let exe_dir = exe_path
        .as_deref()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let force_portable = is_portable_exe_name(exe_path.as_deref());
    let mut legacy_sources = Vec::new();
    if let Some(ref ed) = exe_dir {
        legacy_sources.push(ed.clone());
    }
    if let Some(ref fb) = fallback_app_data {
        legacy_sources.push(fb.clone());
    }
    if let Some(d) = dirs::data_dir() {
        legacy_sources.push(d.join(APP_IDENTIFIER));
        legacy_sources.push(d.join(LEGACY_APP_IDENTIFIER));
    }
    if let Some(d) = dirs::data_local_dir() {
        legacy_sources.push(d.join(APP_IDENTIFIER));
        legacy_sources.push(d.join(LEGACY_APP_IDENTIFIER));
        legacy_sources.push(d.join("ArcShell"));
    }
    resolve_data_dir_internal(
        exe_dir.as_deref(),
        fallback_app_data,
        &legacy_sources,
        force_portable,
    )
}

fn resolve_data_dir_internal(
    exe_dir: Option<&Path>,
    fallback_app_data: Option<PathBuf>,
    legacy_sources: &[PathBuf],
    force_portable: bool,
) -> PathBuf {
    let target = if let Some(ed) = exe_dir {
        if !is_inside_macos_app_bundle(ed) {
            let portable = ed.join(PORTABLE_CONFIG_DIR_NAME);
            let wants_portable = force_portable
                || ed.join(PORTABLE_MARKER_FILE).is_file()
                || has_initialized_config(&portable);
            if wants_portable && dir_is_writable_or_creatable(&portable) {
                Some(portable)
            } else {
                None
            }
        } else {
            None
        }
    } else {
        None
    }
    .or(fallback_app_data)
    .or_else(|| dirs::data_dir().map(|p| p.join(APP_IDENTIFIER)))
    .or_else(|| dirs::data_local_dir().map(|p| p.join("ArcShell")))
    .unwrap_or_else(|| PathBuf::from(PORTABLE_CONFIG_DIR_NAME));

    migrate_legacy_configs_if_needed(legacy_sources, &target);
    target
}

pub struct StorageManager {
    data_dir: PathBuf,
    vault: VaultCrypto,
    hosts: RwLock<Vec<HostConfig>>,
    snippets: RwLock<Vec<Snippet>>,
    known_hosts: RwLock<Vec<KnownHostRecord>>,
    settings: RwLock<AppSettings>,
}

impl StorageManager {
    pub fn init(data_dir: PathBuf) -> Result<Self> {
        fs::create_dir_all(&data_dir)
            .with_context(|| format!("failed creating data dir {}", data_dir.display()))?;
        let vault = VaultCrypto::load_or_init(&data_dir.join(".vault.key"))?;

        let hosts = load_json_or_default::<Vec<HostConfig>>(&data_dir.join("hosts.json"))?;
        let mut snippets = load_json_or_default::<Vec<Snippet>>(&data_dir.join("snippets.json"))?;
        if snippets.is_empty() && !data_dir.join("snippets.json").exists() {
            snippets = default_snippets();
            save_json(&data_dir.join("snippets.json"), &snippets)?;
        }
        let known_hosts =
            load_json_or_default::<Vec<KnownHostRecord>>(&data_dir.join("known_hosts.json"))?;
        let settings_path = data_dir.join("settings.json");
        let mut settings = if settings_path.exists() {
            load_json_or_default::<AppSettings>(&settings_path)?
        } else {
            AppSettings::default()
        };
        let mut settings_dirty = !settings_path.exists();
        if settings.mcp.auth_token.trim().is_empty() {
            settings.mcp.auth_token = generate_mcp_token();
            settings_dirty = true;
        }
        if settings.default_download_dir.trim().is_empty()
            || settings.default_download_dir.trim() == "."
        {
            let dl = data_dir.join("downloads");
            let _ = fs::create_dir_all(&dl);
            settings.default_download_dir = strip_win_verbatim(&dl.to_string_lossy());
            settings_dirty = true;
        }
        if settings_dirty {
            save_json(&settings_path, &settings)?;
        }

        Ok(Self {
            data_dir,
            vault,
            hosts: RwLock::new(hosts),
            snippets: RwLock::new(snippets),
            known_hosts: RwLock::new(known_hosts),
            settings: RwLock::new(settings),
        })
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn encrypt_secret(&self, plain: &str) -> Result<String> {
        self.vault.encrypt(plain)
    }

    pub fn decrypt_secret(&self, cipher: &str) -> Result<String> {
        self.vault.decrypt(cipher)
    }

    pub fn has_app_lock_pin_sync(&self) -> bool {
        self.settings
            .try_read()
            .ok()
            .is_some_and(|s| s.app_lock_pin_hash.is_some())
    }

    fn to_public_view(&self, h: &HostConfig) -> HostPublicView {
        let mut view = HostPublicView::from(h);
        if let Some(p) = &view.proxy_url {
            match self.vault.decrypt(p) {
                Ok(dec) => {
                    let dec_zero = Zeroizing::new(dec);
                    let trimmed = dec_zero.trim();
                    if trimmed.is_empty() {
                        view.proxy_url = None;
                        view.has_proxy_credentials = false;
                    } else {
                        view.has_proxy_credentials = proxy_has_credentials(trimmed);
                        view.proxy_url = redact_proxy_credentials(trimmed);
                    }
                }
                Err(_) => {
                    view.has_proxy_credentials = true;
                    view.proxy_url = None;
                }
            }
        }
        view
    }

    pub async fn list_hosts(&self) -> Vec<HostPublicView> {
        let guard = self.hosts.read().await;
        guard.iter().map(|h| self.to_public_view(h)).collect()
    }

    pub async fn get_host_decrypted(&self, id: &str) -> Result<HostConfig> {
        let guard = self.hosts.read().await;
        let host = guard
            .iter()
            .find(|h| h.id == id)
            .cloned()
            .ok_or_else(|| anyhow!("host not found: {id}"))?;
        self.decrypt_host(host)
    }

    fn decrypt_host(&self, mut host: HostConfig) -> Result<HostConfig> {
        if let Some(p) = &host.password {
            host.password = Some(self.vault.decrypt(p)?);
        }
        if let Some(k) = &host.private_key_pem {
            host.private_key_pem = Some(self.vault.decrypt(k)?);
        }
        if let Some(pp) = &host.passphrase {
            host.passphrase = Some(self.vault.decrypt(pp)?);
        }
        if let Some(totp) = &host.totp_secret {
            host.totp_secret = Some(self.vault.decrypt(totp)?);
        }
        if let Some(proxy) = &host.proxy_url {
            host.proxy_url = Some(self.vault.decrypt(proxy)?);
        }
        for trig in &mut host.login_triggers {
            if trig.mask_secret && !trig.send.is_empty() && VaultCrypto::is_encrypted(&trig.send) {
                trig.send = self.vault.decrypt(&trig.send)?;
            }
        }
        Ok(host)
    }

    fn normalize_and_encrypt_triggers(
        &self,
        incoming: Vec<crate::models::LoginTriggerRule>,
        existing: &[crate::models::LoginTriggerRule],
    ) -> Result<Vec<crate::models::LoginTriggerRule>> {
        let mut out = Vec::with_capacity(incoming.len());
        for mut rule in incoming {
            let id = if rule.id.trim().is_empty() {
                Uuid::new_v4().to_string()
            } else {
                rule.id.trim().to_string()
            };
            rule.id = id.clone();
            rule.name = rule.name.trim().to_string();
            rule.expect = rule.expect.trim().to_string();
            if rule.expect.is_empty() {
                continue;
            }
            if rule.mask_secret {
                if rule.send.is_empty() {
                    if let Some(prev) = existing.iter().find(|r| r.id == id && r.mask_secret) {
                        rule.send = prev.send.clone();
                    }
                } else if !VaultCrypto::is_encrypted(&rule.send) {
                    let enc = self.vault.encrypt(&rule.send)?;
                    rule.send.zeroize();
                    rule.send = enc;
                }
            }
            out.push(rule);
        }
        Ok(out)
    }

    pub async fn upsert_host(&self, mut input: HostInput) -> Result<HostPublicView> {
        let mut guard = self.hosts.write().await;
        let now = Utc::now().timestamp();
        let existing_idx = input
            .id
            .as_deref()
            .and_then(|id| guard.iter().position(|h| h.id == id));

        let default_port = match input.protocol {
            HostProtocol::Telnet => 23,
            HostProtocol::Ssh => 22,
            HostProtocol::Serial => 0,
        };

        let record = if let Some(idx) = existing_idx {
            let mut prev = guard[idx].clone();
            prev.name = input.name.trim().to_string();
            prev.group = if input.group.trim().is_empty() {
                "Default".to_string()
            } else {
                input.group.trim().to_string()
            };
            prev.host = input.host.trim().to_string();
            prev.port = if input.port == 0 {
                default_port
            } else {
                input.port
            };
            prev.username = input.username.trim().to_string();
            prev.auth_type = input.auth_type.clone();
            if let Some(mut pw) = input.password.take() {
                if pw.trim() == "__CLEAR__" {
                    prev.password = None;
                } else if !pw.is_empty() {
                    prev.password = Some(self.vault.encrypt(&pw)?);
                }
                pw.zeroize();
            }
            if let Some(kp) = input.private_key_path.take() {
                prev.private_key_path = if kp.trim().is_empty() { None } else { Some(kp) };
            }
            if let Some(mut pem) = input.private_key_pem.take() {
                if pem.trim() == "__CLEAR__" {
                    prev.private_key_pem = None;
                } else if !pem.is_empty() {
                    prev.private_key_pem = Some(self.vault.encrypt(&pem)?);
                }
                pem.zeroize();
            }
            if let Some(mut pp) = input.passphrase.take() {
                if pp.trim() == "__CLEAR__" {
                    prev.passphrase = None;
                } else if !pp.is_empty() {
                    prev.passphrase = Some(self.vault.encrypt(&pp)?);
                }
                pp.zeroize();
            }
            if let Some(mut totp) = input.totp_secret.take() {
                let trimmed = totp.trim().to_string();
                if trimmed == "__CLEAR__" {
                    prev.totp_secret = None;
                } else if !trimmed.is_empty() {
                    prev.totp_secret = Some(self.vault.encrypt(&trimmed)?);
                }
                totp.zeroize();
            }
            prev.jump_host_id = input.jump_host_id.take().filter(|s| !s.trim().is_empty());
            if let Some(c) = input.color_tag.take() {
                prev.color_tag = c;
            }
            if let Some(tags) = input.tags.take() {
                prev.tags = tags;
            }
            if let Some(ka) = input.keepalive_sec {
                prev.keepalive_sec = ka;
            }
            prev.notes = input.notes.take();
            prev.protocol = input.protocol.clone();
            if let Some(mut proxy) = input.proxy_url.take() {
                let mut trimmed = Zeroizing::new(proxy.trim().to_string());
                if trimmed.is_empty() {
                    prev.proxy_url = None;
                } else {
                    let keep_existing = prev
                        .proxy_url
                        .as_deref()
                        .and_then(|enc| self.vault.decrypt(enc).ok())
                        .and_then(|dec| redact_proxy_credentials(&dec))
                        .is_some_and(|redacted| redacted == *trimmed);
                    if !keep_existing {
                        prev.proxy_url = Some(self.vault.encrypt(&trimmed)?);
                    }
                }
                trimmed.zeroize();
                proxy.zeroize();
            }
            prev.startup_command = input
                .startup_command
                .take()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            prev.term_type = input
                .term_type
                .take()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            prev.encoding = input
                .encoding
                .take()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            prev.legacy_compat = input.legacy_compat;
            prev.forward_agent = input.forward_agent;
            prev.serial_baud = input.serial_baud;
            prev.serial_data_bits = input.serial_data_bits;
            prev.serial_parity = input
                .serial_parity
                .take()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            prev.serial_stop_bits = input.serial_stop_bits;
            prev.serial_flow_control = input
                .serial_flow_control
                .take()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            prev.auto_tunnels = std::mem::take(&mut input.auto_tunnels);
            let incoming_triggers = std::mem::take(&mut input.login_triggers);
            prev.login_triggers =
                self.normalize_and_encrypt_triggers(incoming_triggers, &prev.login_triggers)?;
            guard[idx] = prev.clone();
            prev
        } else {
            let enc_pw = match input.password.take() {
                Some(mut pw) if !pw.is_empty() => {
                    let res = self.vault.encrypt(&pw)?;
                    pw.zeroize();
                    Some(res)
                }
                _ => None,
            };
            let enc_pem = match input.private_key_pem.take() {
                Some(mut pem) if !pem.is_empty() => {
                    let res = self.vault.encrypt(&pem)?;
                    pem.zeroize();
                    Some(res)
                }
                _ => None,
            };
            let enc_pp = match input.passphrase.take() {
                Some(mut pp) if !pp.is_empty() => {
                    let res = self.vault.encrypt(&pp)?;
                    pp.zeroize();
                    Some(res)
                }
                _ => None,
            };
            let enc_totp = match input.totp_secret.take() {
                Some(mut totp) if !totp.trim().is_empty() && totp.trim() != "__CLEAR__" => {
                    let res = self.vault.encrypt(totp.trim())?;
                    totp.zeroize();
                    Some(res)
                }
                _ => None,
            };
            let enc_proxy = match input.proxy_url.take() {
                Some(mut proxy) if !proxy.trim().is_empty() => {
                    let res = self.vault.encrypt(proxy.trim())?;
                    proxy.zeroize();
                    Some(res)
                }
                _ => None,
            };
            let new_host = HostConfig {
                id: input
                    .id
                    .take()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| Uuid::new_v4().to_string()),
                name: input.name.trim().to_string(),
                group: if input.group.trim().is_empty() {
                    "Default".to_string()
                } else {
                    input.group.trim().to_string()
                },
                host: input.host.trim().to_string(),
                port: if input.port == 0 {
                    default_port
                } else {
                    input.port
                },
                username: input.username.trim().to_string(),
                auth_type: input.auth_type.clone(),
                password: enc_pw,
                private_key_path: input.private_key_path.take().filter(|s| !s.trim().is_empty()),
                private_key_pem: enc_pem,
                passphrase: enc_pp,
                totp_secret: enc_totp,
                jump_host_id: input.jump_host_id.take().filter(|s| !s.trim().is_empty()),
                color_tag: input
                    .color_tag
                    .take()
                    .unwrap_or_else(|| "#38BDF8".to_string()),
                tags: input.tags.take().unwrap_or_default(),
                keepalive_sec: input.keepalive_sec.unwrap_or(15),
                notes: input.notes.take(),
                protocol: input.protocol.clone(),
                proxy_url: enc_proxy,
                startup_command: input
                    .startup_command
                    .take()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty()),
                term_type: input
                    .term_type
                    .take()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty()),
                encoding: input
                    .encoding
                    .take()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty()),
                legacy_compat: input.legacy_compat,
                forward_agent: input.forward_agent,
                serial_baud: input.serial_baud,
                serial_data_bits: input.serial_data_bits,
                serial_parity: input
                    .serial_parity
                    .take()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty()),
                serial_stop_bits: input.serial_stop_bits,
                serial_flow_control: input
                    .serial_flow_control
                    .take()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty()),
                auto_tunnels: std::mem::take(&mut input.auto_tunnels),
                login_triggers: self
                    .normalize_and_encrypt_triggers(std::mem::take(&mut input.login_triggers), &[])?,
                created_at: now,
                last_connected_at: None,
            };
            guard.push(new_host.clone());
            new_host
        };

        save_json(&self.data_dir.join("hosts.json"), &*guard)?;
        Ok(self.to_public_view(&record))
    }

    pub async fn mark_host_connected(&self, id: &str) -> Result<()> {
        let mut guard = self.hosts.write().await;
        if let Some(h) = guard.iter_mut().find(|h| h.id == id) {
            h.last_connected_at = Some(Utc::now().timestamp());
            save_json(&self.data_dir.join("hosts.json"), &*guard)?;
        }
        Ok(())
    }

    pub async fn delete_host(&self, id: &str) -> Result<()> {
        let mut guard = self.hosts.write().await;
        guard.retain(|h| h.id != id);
        save_json(&self.data_dir.join("hosts.json"), &*guard)?;
        Ok(())
    }

    pub async fn list_snippets(&self) -> Vec<Snippet> {
        self.snippets.read().await.clone()
    }

    pub async fn upsert_snippet(&self, mut snippet: Snippet) -> Result<Snippet> {
        let mut guard = self.snippets.write().await;
        if snippet.id.trim().is_empty() {
            snippet.id = Uuid::new_v4().to_string();
        }
        if let Some(pos) = guard.iter().position(|s| s.id == snippet.id) {
            guard[pos] = snippet.clone();
        } else {
            guard.push(snippet.clone());
        }
        save_json(&self.data_dir.join("snippets.json"), &*guard)?;
        Ok(snippet)
    }

    pub async fn delete_snippet(&self, id: &str) -> Result<()> {
        let mut guard = self.snippets.write().await;
        guard.retain(|s| s.id != id);
        save_json(&self.data_dir.join("snippets.json"), &*guard)?;
        Ok(())
    }

    pub async fn export_snippets_json(&self) -> Result<String> {
        let guard = self.snippets.read().await;
        Ok(serde_json::to_string_pretty(&*guard)?)
    }

    pub async fn import_snippets_json(&self, json_str: &str, merge: bool) -> Result<Vec<Snippet>> {
        let raw_items: Vec<Snippet> = serde_json::from_str(json_str)
            .context("invalid snippets JSON: expected an array of Snippet objects")?;

        let mut normalized = Vec::with_capacity(raw_items.len());
        for mut item in raw_items {
            item.title = item.title.trim().to_string();
            item.command = item.command.trim().to_string();
            if item.title.is_empty() || item.command.is_empty() {
                return Err(anyhow!(
                    "each imported snippet must have non-empty title and command"
                ));
            }
            if item.id.trim().is_empty() {
                item.id = Uuid::new_v4().to_string();
            }
            if item.category.trim().is_empty() {
                item.category = "General".to_string();
            }
            normalized.push(item);
        }

        let mut guard = self.snippets.write().await;
        if merge {
            for item in normalized {
                if let Some(pos) = guard.iter().position(|s| s.id == item.id) {
                    guard[pos] = item;
                } else {
                    guard.push(item);
                }
            }
        } else {
            *guard = normalized;
        }
        save_json(&self.data_dir.join("snippets.json"), &*guard)?;
        Ok(guard.clone())
    }

    fn sanitize_settings_for_public(mut s: AppSettings) -> AppSettings {
        s.ai.has_api_key = s
            .ai
            .api_key_enc
            .as_deref()
            .is_some_and(|v| !v.trim().is_empty());
        s.ai.api_key_enc = None;
        s.cloud_sync.has_password = s
            .cloud_sync
            .password_enc
            .as_deref()
            .is_some_and(|v| !v.trim().is_empty());
        s.cloud_sync.password_enc = None;
        s.cloud_sync.has_passphrase = s
            .cloud_sync
            .passphrase_enc
            .as_deref()
            .is_some_and(|v| !v.trim().is_empty());
        s.cloud_sync.passphrase_enc = None;
        s
    }

    pub async fn get_settings(&self) -> AppSettings {
        Self::sanitize_settings_for_public(self.settings.read().await.clone())
    }

    pub async fn save_settings(&self, mut settings: AppSettings) -> Result<AppSettings> {
        if settings.mcp.auth_token.trim().is_empty() {
            settings.mcp.auth_token = generate_mcp_token();
        }
        settings.terminal_scrollback = if settings.terminal_scrollback == 0 {
            10_000
        } else {
            settings.terminal_scrollback.clamp(1_000, 100_000)
        };
        let mut guard = self.settings.write().await;
        // Preserve Argon2id PIN hash & Vault-encrypted AI / Cloud Sync secrets; mutations use dedicated setters.
        settings.app_lock_pin_hash = guard.app_lock_pin_hash.clone();
        settings.ai.api_key_enc = guard.ai.api_key_enc.clone();
        settings.ai.has_api_key = settings
            .ai
            .api_key_enc
            .as_deref()
            .is_some_and(|v| !v.trim().is_empty());
        settings.cloud_sync.password_enc = guard.cloud_sync.password_enc.clone();
        settings.cloud_sync.has_password = settings
            .cloud_sync
            .password_enc
            .as_deref()
            .is_some_and(|v| !v.trim().is_empty());
        settings.cloud_sync.passphrase_enc = guard.cloud_sync.passphrase_enc.clone();
        settings.cloud_sync.has_passphrase = settings
            .cloud_sync
            .passphrase_enc
            .as_deref()
            .is_some_and(|v| !v.trim().is_empty());
        *guard = settings.clone();
        save_json(&self.data_dir.join("settings.json"), &*guard)?;
        Ok(Self::sanitize_settings_for_public(settings))
    }

    pub async fn set_cloud_sync_secrets(
        &self,
        password: Option<&str>,
        passphrase: Option<&str>,
    ) -> Result<AppSettings> {
        let mut guard = self.settings.write().await;
        if let Some(raw_pw) = password {
            let trimmed = raw_pw.trim();
            if trimmed == "__CLEAR__" || trimmed.is_empty() {
                guard.cloud_sync.password_enc = None;
            } else {
                guard.cloud_sync.password_enc = Some(self.vault.encrypt(trimmed)?);
            }
        }
        if let Some(raw_pp) = passphrase {
            let trimmed = raw_pp.trim();
            if trimmed == "__CLEAR__" || trimmed.is_empty() {
                guard.cloud_sync.passphrase_enc = None;
            } else {
                guard.cloud_sync.passphrase_enc = Some(self.vault.encrypt(trimmed)?);
            }
        }
        guard.cloud_sync.has_password = guard.cloud_sync.password_enc.is_some();
        guard.cloud_sync.has_passphrase = guard.cloud_sync.passphrase_enc.is_some();
        let next = guard.clone();
        save_json(&self.data_dir.join("settings.json"), &next)?;
        Ok(Self::sanitize_settings_for_public(next))
    }

    pub async fn get_cloud_sync_secrets_decrypted(
        &self,
    ) -> Result<(Option<Zeroizing<String>>, Option<Zeroizing<String>>)> {
        let (pw_enc, pp_enc) = {
            let guard = self.settings.read().await;
            (
                guard.cloud_sync.password_enc.clone(),
                guard.cloud_sync.passphrase_enc.clone(),
            )
        };
        let pw = match pw_enc.as_deref().filter(|s| !s.trim().is_empty()) {
            Some(v) => Some(Zeroizing::new(self.vault.decrypt(v)?)),
            None => None,
        };
        let pp = match pp_enc.as_deref().filter(|s| !s.trim().is_empty()) {
            Some(v) => Some(Zeroizing::new(self.vault.decrypt(v)?)),
            None => None,
        };
        Ok((pw, pp))
    }

    pub async fn record_cloud_sync_status(&self, direction: &str, revision: u64) -> Result<AppSettings> {
        let mut guard = self.settings.write().await;
        guard.cloud_sync.last_sync_at = Some(Utc::now().timestamp());
        guard.cloud_sync.last_sync_direction = Some(direction.to_string());
        guard.cloud_sync.last_revision = revision;
        let next = guard.clone();
        save_json(&self.data_dir.join("settings.json"), &next)?;
        Ok(Self::sanitize_settings_for_public(next))
    }

    pub async fn set_ai_api_key(&self, api_key: Option<&str>) -> Result<AppSettings> {
        let mut guard = self.settings.write().await;
        guard.ai.api_key_enc = match api_key.map(str::trim).filter(|s| !s.is_empty()) {
            Some(key) => Some(self.vault.encrypt(key)?),
            None => None,
        };
        guard.ai.has_api_key = guard.ai.api_key_enc.is_some();
        let next = guard.clone();
        save_json(&self.data_dir.join("settings.json"), &next)?;
        Ok(Self::sanitize_settings_for_public(next))
    }

    pub async fn get_ai_api_key_decrypted(&self) -> Result<Option<Zeroizing<String>>> {
        let enc = {
            let guard = self.settings.read().await;
            guard.ai.api_key_enc.clone()
        };
        match enc.as_deref().filter(|s| !s.trim().is_empty()) {
            Some(v) => Ok(Some(Zeroizing::new(self.vault.decrypt(v)?))),
            None => Ok(None),
        }
    }

    pub async fn set_app_lock_pin(
        &self,
        new_pin: Option<&str>,
        current_pin: Option<&str>,
    ) -> Result<AppSettings> {
        let mut guard = self.settings.write().await;
        if let Some(ref existing_hash) = guard.app_lock_pin_hash {
            let provided = current_pin.unwrap_or("");
            if !crate::crypto::verify_app_pin(provided, existing_hash) {
                return Err(anyhow!("current lock PIN is incorrect"));
            }
        }
        guard.app_lock_pin_hash = match new_pin.map(str::trim).filter(|s| !s.is_empty()) {
            Some(pin) => Some(crate::crypto::hash_app_pin(pin)?),
            None => None,
        };
        let next = guard.clone();
        save_json(&self.data_dir.join("settings.json"), &next)?;
        Ok(Self::sanitize_settings_for_public(next))
    }

    pub async fn verify_app_lock_pin(&self, pin: &str) -> bool {
        let guard = self.settings.read().await;
        match guard.app_lock_pin_hash.as_deref() {
            Some(hash) => crate::crypto::verify_app_pin(pin, hash),
            None => true,
        }
    }

    pub async fn regenerate_mcp_token(&self) -> Result<AppSettings> {
        let mut guard = self.settings.write().await;
        guard.mcp.auth_token = generate_mcp_token();
        let next = guard.clone();
        save_json(&self.data_dir.join("settings.json"), &next)?;
        Ok(Self::sanitize_settings_for_public(next))
    }

    pub async fn list_known_hosts(&self) -> Vec<KnownHostRecord> {
        let mut guard = self.known_hosts.read().await.clone();
        guard.sort_by_key(|a| std::cmp::Reverse(a.trusted_at));
        guard
    }

    pub async fn remove_known_host(&self, host: &str, port: u16) -> Result<()> {
        let needle = normalize_known_host(host);
        let mut guard = self.known_hosts.write().await;
        let before = guard.len();
        guard.retain(|k| !(normalize_known_host(&k.host) == needle && k.port == port));
        if guard.len() != before {
            save_json(&self.data_dir.join("known_hosts.json"), &*guard)?;
        }
        Ok(())
    }

    pub async fn find_known_host(&self, host: &str, port: u16) -> Option<KnownHostRecord> {
        let needle = normalize_known_host(host);
        let guard = self.known_hosts.read().await;
        guard
            .iter()
            .find(|k| normalize_known_host(&k.host) == needle && k.port == port)
            .cloned()
    }

    pub async fn save_known_host(
        &self,
        host: String,
        port: u16,
        algorithm: String,
        fingerprint: String,
    ) -> Result<()> {
        let normalized = normalize_known_host(&host);
        let mut guard = self.known_hosts.write().await;
        let rec = KnownHostRecord {
            host: normalized.clone(),
            port,
            algorithm,
            fingerprint,
            trusted_at: Utc::now().timestamp(),
        };
        if let Some(pos) = guard
            .iter()
            .position(|k| normalize_known_host(&k.host) == normalized && k.port == port)
        {
            guard[pos] = rec;
        } else {
            guard.push(rec);
        }
        save_json(&self.data_dir.join("known_hosts.json"), &*guard)?;
        Ok(())
    }

    pub async fn import_ssh_config_file(&self, custom_path: Option<PathBuf>) -> Result<Vec<HostPublicView>> {
        let path = custom_path.unwrap_or_else(|| {
            dirs::home_dir()
                .unwrap_or_else(|| PathBuf::from("."))
                .join(".ssh")
                .join("config")
        });
        if !path.exists() {
            return Err(anyhow!("SSH config not found at {}", path.display()));
        }
        let content = fs::read_to_string(&path)?;
        let parsed = parse_ssh_config(&content);
        let mut added = Vec::new();
        for item in parsed {
            let view = self.upsert_host(item).await?;
            added.push(view);
        }
        Ok(added)
    }

    pub async fn import_xshell_sessions(&self, paths: Vec<String>) -> Result<Vec<HostPublicView>> {
        if paths.is_empty() {
            return Err(anyhow!("no .xsh file paths provided"));
        }
        let mut added = Vec::new();
        for raw_path in paths {
            let trimmed = raw_path.trim();
            if trimmed.is_empty() {
                continue;
            }
            let pb = PathBuf::from(trimmed);
            let stem = pb
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("xshell-session")
                .to_string();
            let bytes = fs::read(&pb)
                .with_context(|| format!("failed reading Xshell session file {}", pb.display()))?;
            let input = parse_xshell_xsh(&bytes, &stem)
                .with_context(|| format!("failed parsing Xshell session file {}", pb.display()))?;
            let view = self.upsert_host(input).await?;
            added.push(view);
        }
        Ok(added)
    }

    pub async fn export_hosts_json(&self, include_secrets: bool) -> Result<String> {
        let guard = self.hosts.read().await;
        let mut out = Vec::with_capacity(guard.len());
        for h in guard.iter() {
            if include_secrets {
                out.push(self.decrypt_host(h.clone())?);
            } else {
                let mut sanitized = h.clone();
                sanitized.password = None;
                sanitized.private_key_pem = None;
                sanitized.passphrase = None;
                sanitized.totp_secret = None;
                for trig in &mut sanitized.login_triggers {
                    if trig.mask_secret {
                        trig.send.clear();
                    }
                }
                if let Some(proxy) = &sanitized.proxy_url {
                    if let Ok(dec) = self.vault.decrypt(proxy) {
                        sanitized.proxy_url = redact_proxy_credentials(&dec);
                    } else {
                        sanitized.proxy_url = redact_proxy_credentials(proxy);
                    }
                }
                out.push(sanitized);
            }
        }
        let json = serde_json::to_string_pretty(&out)?;
        Ok(json)
    }

    pub async fn import_hosts_json(&self, json_str: &str, merge: bool) -> Result<Vec<HostPublicView>> {
        let raw_items: Vec<HostConfig> = serde_json::from_str(json_str)
            .context("invalid hosts JSON: expected an array of Host objects")?;
        let now = Utc::now().timestamp();
        let mut normalized = Vec::with_capacity(raw_items.len());

        for mut item in raw_items {
            item.host = item.host.trim().to_string();
            if item.host.is_empty() {
                return Err(anyhow!("each imported host must have a non-empty host address"));
            }
            item.name = item.name.trim().to_string();
            if item.name.is_empty() {
                item.name = item.host.clone();
            }
            if item.id.trim().is_empty() {
                item.id = Uuid::new_v4().to_string();
            }
            if item.group.trim().is_empty() {
                item.group = "Default".to_string();
            }
            if item.port == 0 {
                item.port = match item.protocol {
                    HostProtocol::Telnet => 23,
                    HostProtocol::Ssh => 22,
                    HostProtocol::Serial => 0,
                };
            }
            if item.created_at == 0 {
                item.created_at = now;
            }
            if let Some(mut pw) = item.password.take() {
                if !pw.is_empty() {
                    if VaultCrypto::is_encrypted(&pw) {
                        let dec = Zeroizing::new(self.vault.decrypt(&pw).map_err(|_| {
                            anyhow!(
                                "cannot import encrypted secret from another vault; export an encrypted .arcshell.json backup bundle instead"
                            )
                        })?);
                        item.password = Some(self.vault.encrypt(&dec)?);
                    } else {
                        item.password = Some(self.vault.encrypt(&pw)?);
                    }
                }
                pw.zeroize();
            }
            if let Some(mut pem) = item.private_key_pem.take() {
                if !pem.is_empty() {
                    if VaultCrypto::is_encrypted(&pem) {
                        let dec = Zeroizing::new(self.vault.decrypt(&pem).map_err(|_| {
                            anyhow!(
                                "cannot import encrypted private key from another vault; export an encrypted .arcshell.json backup bundle instead"
                            )
                        })?);
                        item.private_key_pem = Some(self.vault.encrypt(&dec)?);
                    } else {
                        item.private_key_pem = Some(self.vault.encrypt(&pem)?);
                    }
                }
                pem.zeroize();
            }
            if let Some(mut pp) = item.passphrase.take() {
                if !pp.is_empty() {
                    if VaultCrypto::is_encrypted(&pp) {
                        let dec = Zeroizing::new(self.vault.decrypt(&pp).map_err(|_| {
                            anyhow!(
                                "cannot import encrypted key passphrase from another vault; export an encrypted .arcshell.json backup bundle instead"
                            )
                        })?);
                        item.passphrase = Some(self.vault.encrypt(&dec)?);
                    } else {
                        item.passphrase = Some(self.vault.encrypt(&pp)?);
                    }
                }
                pp.zeroize();
            }
            if let Some(mut totp) = item.totp_secret.take() {
                let trimmed = Zeroizing::new(totp.trim().to_string());
                if !trimmed.is_empty() {
                    if VaultCrypto::is_encrypted(&trimmed) {
                        let dec = Zeroizing::new(self.vault.decrypt(&trimmed).map_err(|_| {
                            anyhow!(
                                "cannot import encrypted TOTP secret from another vault; export an encrypted .arcshell.json backup bundle instead"
                            )
                        })?);
                        item.totp_secret = Some(self.vault.encrypt(&dec)?);
                    } else {
                        item.totp_secret = Some(self.vault.encrypt(&trimmed)?);
                    }
                }
                totp.zeroize();
            }
            if let Some(mut proxy) = item.proxy_url.take() {
                let trimmed = Zeroizing::new(proxy.trim().to_string());
                if !trimmed.is_empty() {
                    if VaultCrypto::is_encrypted(&trimmed) {
                        let dec = Zeroizing::new(self.vault.decrypt(&trimmed).map_err(|_| {
                            anyhow!(
                                "cannot import encrypted proxy URL from another vault; export an encrypted .arcshell.json backup bundle instead"
                            )
                        })?);
                        item.proxy_url = Some(self.vault.encrypt(&dec)?);
                    } else {
                        item.proxy_url = Some(self.vault.encrypt(&trimmed)?);
                    }
                }
                proxy.zeroize();
            }
            for trig in &mut item.login_triggers {
                if trig.mask_secret && !trig.send.is_empty() {
                    if VaultCrypto::is_encrypted(&trig.send) {
                        let dec = Zeroizing::new(self.vault.decrypt(&trig.send).map_err(|_| {
                            anyhow!(
                                "cannot import encrypted login trigger secret from another vault; export an encrypted .arcshell.json backup bundle instead"
                            )
                        })?);
                        trig.send = self.vault.encrypt(&dec)?;
                    } else {
                        let enc = self.vault.encrypt(&trig.send)?;
                        trig.send.zeroize();
                        trig.send = enc;
                    }
                }
            }
            normalized.push(item);
        }

        let mut guard = self.hosts.write().await;
        if merge {
            for item in normalized {
                if let Some(pos) = guard.iter().position(|h| h.id == item.id) {
                    guard[pos] = item;
                } else {
                    guard.push(item);
                }
            }
        } else {
            *guard = normalized;
        }
        save_json(&self.data_dir.join("hosts.json"), &*guard)?;
        Ok(guard.iter().map(|h| self.to_public_view(h)).collect())
    }

    pub async fn import_competitor_hosts(
        &self,
        format: &str,
        content: &str,
    ) -> Result<Vec<HostPublicView>> {
        let parsed = parse_competitor_hosts(format, content)?;
        if parsed.is_empty() {
            return Err(anyhow!(
                "no valid host entries found in the provided {format} import content"
            ));
        }
        let mut imported = Vec::with_capacity(parsed.len());
        for item in parsed {
            imported.push(self.upsert_host(item).await?);
        }
        Ok(imported)
    }

    pub async fn export_ssh_config(
        &self,
        host_ids: Option<Vec<String>>,
        include_notes: bool,
    ) -> Result<String> {
        let guard = self.hosts.read().await;
        let id_to_host: HashMap<&str, &HostConfig> =
            guard.iter().map(|h| (h.id.as_str(), h)).collect();
        let selected: Vec<&HostConfig> = match host_ids {
            Some(ids) if !ids.is_empty() => {
                let mut wanted: HashSet<String> = ids.into_iter().collect();
                // Include transitive jump hosts so ProxyJump references resolve cleanly.
                let mut added = true;
                while added {
                    added = false;
                    let cur: Vec<String> = wanted.iter().cloned().collect();
                    for wid in cur {
                        if let Some(h) = id_to_host.get(wid.as_str()) {
                            if let Some(ref jid) = h.jump_host_id {
                                if id_to_host.contains_key(jid.as_str()) && wanted.insert(jid.clone()) {
                                    added = true;
                                }
                            }
                        }
                    }
                }
                guard.iter().filter(|h| wanted.contains(&h.id)).collect()
            }
            _ => guard.iter().collect(),
        };

        let mut out = String::from("# Exported by ArcShell SSH Workbench\n\n");
        for h in selected {
            if h.protocol != HostProtocol::Ssh {
                out.push_str(&format!(
                    "# Skipped {:?} session: {} ({}:{})\n\n",
                    h.protocol,
                    strip_ctl_newlines(&h.name),
                    strip_ctl_newlines(&h.host),
                    h.port
                ));
                continue;
            }
            let alias = sanitize_ssh_alias(&h.name, &h.host);
            let clean_host = strip_ctl_newlines(h.host.trim());
            let clean_user = strip_ctl_newlines(h.username.trim());
            if include_notes {
                out.push_str(&format!(
                    "# {} [{}]\n",
                    strip_ctl_newlines(&h.name),
                    strip_ctl_newlines(&h.group)
                ));
                if let Some(notes) = &h.notes {
                    let trimmed = notes.trim();
                    if !trimmed.is_empty() {
                        for line in trimmed.lines() {
                            out.push_str(&format!("# {line}\n"));
                        }
                    }
                }
            }
            out.push_str(&format!("Host {alias}\n"));
            out.push_str(&format!("    HostName {clean_host}\n"));
            if h.port != 22 {
                out.push_str(&format!("    Port {}\n", h.port));
            }
            if !clean_user.is_empty() {
                out.push_str(&format!("    User {clean_user}\n"));
            }
            if let Some(key_path) = &h.private_key_path {
                let trimmed = strip_ctl_newlines(key_path.trim());
                if !trimmed.is_empty() {
                    out.push_str(&format!("    IdentityFile {}\n", format_ssh_path(&trimmed)));
                    out.push_str("    IdentitiesOnly yes\n");
                }
            }
            if h.keepalive_sec > 0 {
                out.push_str(&format!("    ServerAliveInterval {}\n", h.keepalive_sec));
            }
            if h.forward_agent {
                out.push_str("    ForwardAgent yes\n");
            }
            if let Some(jump_id) = &h.jump_host_id {
                if let Some(jump) = id_to_host.get(jump_id.as_str()) {
                    let jump_alias = sanitize_ssh_alias(&jump.name, &jump.host);
                    out.push_str(&format!("    ProxyJump {jump_alias}\n"));
                }
            }
            for t in h.auto_tunnels.iter().filter(|t| t.enabled) {
                let lhost = strip_ctl_newlines(t.local_host.trim());
                let rhost = strip_ctl_newlines(t.remote_host.trim());
                match t.kind {
                    TunnelKind::Local => {
                        out.push_str(&format!(
                            "    LocalForward {}:{} {}:{}\n",
                            lhost, t.local_port, rhost, t.remote_port
                        ));
                    }
                    TunnelKind::Remote => {
                        let bind = if rhost.is_empty() || rhost == "*" {
                            t.remote_port.to_string()
                        } else {
                            format!("{rhost}:{}", t.remote_port)
                        };
                        out.push_str(&format!(
                            "    RemoteForward {} {}:{}\n",
                            bind, lhost, t.local_port
                        ));
                    }
                    TunnelKind::Dynamic => {
                        out.push_str(&format!("    DynamicForward {}:{}\n", lhost, t.local_port));
                    }
                }
            }
            out.push('\n');
        }
        Ok(out)
    }

    pub async fn export_xshell_xsh(&self, host_id: &str) -> Result<String> {
        let guard = self.hosts.read().await;
        let h = guard
            .iter()
            .find(|item| item.id == host_id)
            .ok_or_else(|| anyhow!("host not found: {host_id}"))?;

        let protocol = match h.protocol {
            HostProtocol::Ssh => "SSH",
            HostProtocol::Telnet => "TELNET",
            HostProtocol::Serial => "SERIAL",
        };
        let auth_method = match h.auth_type {
            AuthType::Password => "Password",
            AuthType::PrivateKey => "Public Key",
            AuthType::Agent => "Public Key",
        };
        let desc = strip_ctl_newlines(h.notes.as_deref().unwrap_or(""));
        let clean_host = strip_ctl_newlines(h.host.trim());
        let clean_user = strip_ctl_newlines(h.username.trim());
        let mut ini = String::new();
        ini.push_str("[SessionInfo]\nVersion=7.0\n\n");
        ini.push_str("[CONNECTION]\n");
        ini.push_str(&format!("Host={clean_host}\n"));
        ini.push_str(&format!("Port={}\n", h.port));
        ini.push_str(&format!("Protocol={protocol}\n"));
        ini.push_str(&format!("Description={desc}\n\n"));
        ini.push_str(&format!("[CONNECTION:{protocol}]\n"));
        ini.push_str(&format!("KeepAliveInterval={}\n\n", h.keepalive_sec));
        ini.push_str("[CONNECTION:AUTHENTICATION]\n");
        ini.push_str(&format!("UserName={clean_user}\n"));
        ini.push_str(&format!("Method={auth_method}\n"));
        if let Some(key_path) = &h.private_key_path {
            let clean_key = strip_ctl_newlines(key_path.trim());
            if !clean_key.is_empty() {
                ini.push_str(&format!("UserKey={clean_key}\n"));
            }
        }
        ini.push_str("\n[TERMINAL]\n");
        ini.push_str(&format!(
            "Type={}\n",
            strip_ctl_newlines(h.term_type.as_deref().unwrap_or("xterm-256color"))
        ));
        Ok(ini)
    }

    pub async fn export_config_bundle(&self, opts: ConfigBundleExportOptions) -> Result<String> {
        let passphrase = opts
            .encrypt_passphrase
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| Zeroizing::new(s.to_string()));
        let reveal_secrets = opts.include_secrets;

        let hosts = if opts.include_hosts {
            let guard = self.hosts.read().await;
            let mut out = Vec::with_capacity(guard.len());
            for h in guard.iter() {
                if reveal_secrets {
                    out.push(self.decrypt_host(h.clone())?);
                } else {
                    let mut sanitized = h.clone();
                    sanitized.password = None;
                    sanitized.private_key_pem = None;
                    sanitized.passphrase = None;
                    sanitized.totp_secret = None;
                    for trig in &mut sanitized.login_triggers {
                        if trig.mask_secret {
                            trig.send.clear();
                        }
                    }
                    if let Some(proxy) = &sanitized.proxy_url {
                        if let Ok(dec) = self.vault.decrypt(proxy) {
                            sanitized.proxy_url = redact_proxy_credentials(&dec);
                        } else {
                            sanitized.proxy_url = redact_proxy_credentials(proxy);
                        }
                    }
                    out.push(sanitized);
                }
            }
            Some(out)
        } else {
            None
        };

        let snippets = if opts.include_snippets {
            Some(self.snippets.read().await.clone())
        } else {
            None
        };

        let settings = if opts.include_settings {
            let mut s = self.settings.read().await.clone();
            // Device-local vault-encrypted secrets must never leave the originating device
            s.ai.api_key_enc = None;
            s.cloud_sync.password_enc = None;
            s.cloud_sync.passphrase_enc = None;
            if !reveal_secrets {
                s.mcp.auth_token = String::new();
                s.app_lock_pin_hash = None;
            }
            Some(s)
        } else {
            None
        };

        let known_hosts = if opts.include_known_hosts {
            Some(self.known_hosts.read().await.clone())
        } else {
            None
        };

        let payload = ConfigBundlePayload {
            hosts,
            snippets,
            settings,
            known_hosts,
        };

        let envelope = if let Some(pp) = passphrase {
            let mut raw = Zeroizing::new(serde_json::to_string(&payload)?);
            let encrypted_payload = encrypt_with_passphrase(&raw, &pp)?;
            raw.zeroize();
            ConfigBundleEnvelope {
                format: BUNDLE_FORMAT_ID.to_string(),
                version: 1,
                config_version: 1,
                exported_at: Utc::now().timestamp(),
                encrypted: true,
                includes_secrets: reveal_secrets,
                encrypted_payload: Some(encrypted_payload),
                payload: None,
            }
        } else {
            ConfigBundleEnvelope {
                format: BUNDLE_FORMAT_ID.to_string(),
                version: 1,
                config_version: 1,
                exported_at: Utc::now().timestamp(),
                encrypted: false,
                includes_secrets: reveal_secrets,
                encrypted_payload: None,
                payload: Some(payload),
            }
        };

        Ok(serde_json::to_string_pretty(&envelope)?)
    }

    pub async fn import_config_bundle(
        &self,
        raw_json: &str,
        passphrase: Option<&str>,
        merge: bool,
    ) -> Result<ConfigBundleImportResult> {
        let trimmed = raw_json.trim();
        if trimmed.is_empty() {
            return Err(anyhow!("import content is empty"));
        }

        // Backward compatibility: allow importing a raw hosts.json array directly
        if trimmed.starts_with('[') {
            let raw_items: Vec<HostConfig> = serde_json::from_str(trimmed)
                .context("invalid hosts JSON: expected an array of Host objects")?;
            let count = raw_items.len();
            let _ = self.import_hosts_json(trimmed, merge).await?;
            return Ok(ConfigBundleImportResult {
                hosts_imported: count,
                snippets_imported: 0,
                known_hosts_imported: 0,
                settings_updated: false,
                merge,
            });
        }

        let env: ConfigBundleEnvelope = serde_json::from_str(trimmed)
            .context("invalid ArcShell config bundle JSON")?;
        if env.format != BUNDLE_FORMAT_ID {
            return Err(anyhow!("unsupported config bundle format: {}", env.format));
        }
        if env.version > 1 {
            return Err(anyhow!("unsupported config bundle version: {}", env.version));
        }

        let payload = if env.encrypted {
            let cipher_str = env
                .encrypted_payload
                .as_deref()
                .ok_or_else(|| anyhow!("encrypted bundle is missing encryptedPayload"))?;
            let pp = passphrase
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| anyhow!("passphrase required to decrypt backup bundle"))?;
            let plain = Zeroizing::new(decrypt_with_passphrase(cipher_str, pp)?);
            serde_json::from_str::<ConfigBundlePayload>(&plain)
                .context("failed parsing decrypted backup bundle payload")?
        } else {
            env.payload
                .ok_or_else(|| anyhow!("bundle is missing payload"))?
        };

        // Pre-validate all sections before mutating any persisted files.
        if let Some(ref hosts) = payload.hosts {
            for h in hosts {
                if h.host.trim().is_empty() {
                    return Err(anyhow!("each imported host must have a non-empty host address"));
                }
            }
        }
        if let Some(ref snippets) = payload.snippets {
            for s in snippets {
                if s.title.trim().is_empty() || s.command.trim().is_empty() {
                    return Err(anyhow!(
                        "each imported snippet must have non-empty title and command"
                    ));
                }
            }
        }

        let mut hosts_imported = 0usize;
        if let Some(hosts) = payload.hosts {
            let count = hosts.len();
            let json = Zeroizing::new(serde_json::to_string(&hosts)?);
            let _ = self.import_hosts_json(&json, merge).await?;
            hosts_imported = count;
        }

        let mut snippets_imported = 0usize;
        if let Some(snippets) = payload.snippets {
            let count = snippets.len();
            let json = serde_json::to_string(&snippets)?;
            let _ = self.import_snippets_json(&json, merge).await?;
            snippets_imported = count;
        }

        let mut known_hosts_imported = 0usize;
        if let Some(known_hosts) = payload.known_hosts {
            known_hosts_imported = known_hosts.len();
            let mut guard = self.known_hosts.write().await;
            if merge {
                for mut rec in known_hosts {
                    rec.host = normalize_known_host(&rec.host);
                    if let Some(pos) = guard
                        .iter()
                        .position(|k| normalize_known_host(&k.host) == rec.host && k.port == rec.port)
                    {
                        guard[pos] = rec;
                    } else {
                        guard.push(rec);
                    }
                }
            } else {
                *guard = known_hosts
                    .into_iter()
                    .map(|mut rec| {
                        rec.host = normalize_known_host(&rec.host);
                        rec
                    })
                    .collect();
            }
            save_json(&self.data_dir.join("known_hosts.json"), &*guard)?;
        }

        let mut settings_updated = false;
        if let Some(mut next_settings) = payload.settings {
            let current_token = self.settings.read().await.mcp.auth_token.clone();
            if next_settings.mcp.auth_token.trim().is_empty()
                || next_settings.mcp.auth_token.trim() == "<REDACTED>"
            {
                next_settings.mcp.auth_token = current_token;
            }
            let _ = self.save_settings(next_settings).await?;
            settings_updated = true;
        }

        Ok(ConfigBundleImportResult {
            hosts_imported,
            snippets_imported,
            known_hosts_imported,
            settings_updated,
            merge,
        })
    }
}

const BUNDLE_FORMAT_ID: &str = "arcshell.config.bundle";

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConfigBundlePayload {
    #[serde(default)]
    hosts: Option<Vec<HostConfig>>,
    #[serde(default)]
    snippets: Option<Vec<Snippet>>,
    #[serde(default)]
    settings: Option<AppSettings>,
    #[serde(default)]
    known_hosts: Option<Vec<KnownHostRecord>>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConfigBundleEnvelope {
    format: String,
    #[serde(default)]
    version: u32,
    #[serde(default)]
    config_version: u32,
    #[serde(default)]
    exported_at: i64,
    #[serde(default)]
    encrypted: bool,
    #[serde(default)]
    includes_secrets: bool,
    #[serde(default)]
    encrypted_payload: Option<String>,
    #[serde(default)]
    payload: Option<ConfigBundlePayload>,
}

fn normalize_known_host(host: &str) -> String {
    host.trim().to_ascii_lowercase()
}

fn strip_ctl_newlines(s: &str) -> String {
    s.chars().filter(|c| !matches!(c, '\r' | '\n' | '\0')).collect()
}

fn proxy_has_credentials(raw: &str) -> bool {
    raw.split_once("://")
        .map(|(_, rest)| rest.contains('@'))
        .unwrap_or(false)
}

fn sanitize_ssh_alias(name: &str, host: &str) -> String {
    let raw = if name.trim().is_empty() {
        host.trim()
    } else {
        name.trim()
    };
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '.' {
            out.push(ch);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "arcshell-host".to_string()
    } else {
        trimmed
    }
}

fn format_ssh_path(p: &str) -> String {
    if p.contains(' ') {
        format!("\"{p}\"")
    } else {
        p.to_string()
    }
}

pub fn render_ssh_config_for_ad_hoc(
    alias: &str,
    host: &str,
    port: u16,
    username: &str,
    identity_file: Option<&str>,
) -> String {
    let clean_alias = sanitize_ssh_alias(alias, host);
    let mut out = format!("# Exported active SSH session by ArcShell\nHost {clean_alias}\n    HostName {host}\n");
    if port != 22 {
        out.push_str(&format!("    Port {port}\n"));
    }
    if !username.trim().is_empty() {
        out.push_str(&format!("    User {}\n", username.trim()));
    }
    if let Some(key) = identity_file.map(str::trim).filter(|s| !s.is_empty()) {
        out.push_str(&format!("    IdentityFile {}\n", format_ssh_path(key)));
    }
    out.push_str("    ServerAliveInterval 15\n");
    out
}

fn redact_proxy_credentials(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some((scheme, rest)) = trimmed.split_once("://") {
        if let Some((_, host_part)) = rest.rsplit_once('@') {
            return Some(format!("{scheme}://{host_part}"));
        }
    }
    Some(trimmed.to_string())
}

pub fn decode_xsh_bytes(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let words: Vec<u16> = bytes[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_le_bytes(*c))
            .collect();
        return String::from_utf16_lossy(&words);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let words: Vec<u16> = bytes[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_be_bytes(*c))
            .collect();
        return String::from_utf16_lossy(&words);
    }
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(&bytes[3..]).to_string();
    }
    // Heuristic for BOM-less UTF-16LE ASCII INI files
    if bytes.len() >= 4 && bytes.len().is_multiple_of(2) && bytes[1] == 0 && bytes[3] == 0 {
        let words: Vec<u16> = bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_le_bytes(*c))
            .collect();
        return String::from_utf16_lossy(&words);
    }
    String::from_utf8_lossy(bytes).to_string()
}

pub fn parse_xshell_xsh(bytes: &[u8], file_stem: &str) -> Result<HostInput> {
    let text = decode_xsh_bytes(bytes);
    let mut section = String::new();
    let mut host = String::new();
    let mut port: Option<u16> = None;
    let mut protocol = HostProtocol::Ssh;
    let mut username = String::new();
    let mut auth_type = AuthType::Password;
    let mut private_key_path: Option<String> = None;
    let mut keepalive_sec: Option<u64> = None;
    let mut notes: Option<String> = None;
    let mut term_type: Option<String> = None;
    let mut startup_command: Option<String> = None;
    let mut proxy_type = String::new();
    let mut proxy_host = String::new();
    let mut proxy_port = String::new();
    let mut proxy_user = String::new();

    for raw_line in text.lines() {
        let line = raw_line.trim().trim_start_matches('\u{feff}');
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            section = line[1..line.len() - 1].trim().to_ascii_uppercase();
            continue;
        }
        let Some((k_raw, v_raw)) = line.split_once('=') else {
            continue;
        };
        let key = k_raw.trim().to_ascii_lowercase();
        let val = v_raw.trim().to_string();
        if val.is_empty() {
            continue;
        }

        match section.as_str() {
            "CONNECTION" => match key.as_str() {
                "host" => host = val,
                "port" => port = val.parse::<u16>().ok(),
                "protocol" => {
                    if val.eq_ignore_ascii_case("TELNET") {
                        protocol = HostProtocol::Telnet;
                    } else {
                        protocol = HostProtocol::Ssh;
                    }
                }
                "description" => notes = Some(val),
                _ => {}
            },
            "CONNECTION:AUTHENTICATION" => match key.as_str() {
                "username" => username = val,
                "method" => {
                    if val.to_ascii_lowercase().contains("public") {
                        auth_type = AuthType::PrivateKey;
                    }
                }
                "userkey" => {
                    auth_type = AuthType::PrivateKey;
                    if val.contains('/') || val.contains('\\') {
                        private_key_path = Some(val);
                    }
                }
                _ => {}
            },
            "CONNECTION:SSH" | "CONNECTION:TELNET" => match key.as_str() {
                "keepalive" | "keepaliveinterval" => {
                    keepalive_sec = val.parse::<u64>().ok();
                }
                _ => {}
            },
            "CONNECTION:PROXY" => match key.as_str() {
                "type" | "proxytype" => proxy_type = val,
                "hostname" | "host" => proxy_host = val,
                "port" => proxy_port = val,
                "username" => proxy_user = val,
                _ => {}
            },
            "TERMINAL" => {
                if key.as_str() == "type" {
                    term_type = Some(val);
                }
            }
            "CONNECTION:LOGIN_SCRIPTS" if key.starts_with("send") && startup_command.is_none() => {
                startup_command = Some(val);
            }
            _ => {}
        }
    }

    if host.is_empty() {
        return Err(anyhow!("Xshell .xsh file is missing [CONNECTION] Host"));
    }
    let resolved_port = port.unwrap_or(match protocol {
        HostProtocol::Telnet => 23,
        HostProtocol::Ssh => 22,
        HostProtocol::Serial => 0,
    });
    let name = if file_stem.trim().is_empty() {
        host.clone()
    } else {
        file_stem.trim().to_string()
    };
    let resolved_user = if username.is_empty() {
        match protocol {
            HostProtocol::Telnet | HostProtocol::Serial => String::new(),
            HostProtocol::Ssh => "root".to_string(),
        }
    } else {
        username
    };

    let proxy_url = if !proxy_host.is_empty() && !proxy_port.is_empty() {
        let scheme = if proxy_type.to_ascii_lowercase().contains("socks") {
            "socks5"
        } else {
            "http"
        };
        if proxy_user.is_empty() {
            Some(format!("{scheme}://{proxy_host}:{proxy_port}"))
        } else {
            Some(format!("{scheme}://{proxy_user}@{proxy_host}:{proxy_port}"))
        }
    } else {
        None
    };

    Ok(HostInput {
        id: None,
        name,
        group: "Xshell Import".to_string(),
        host,
        port: resolved_port,
        username: resolved_user,
        auth_type,
        password: None,
        private_key_path,
        private_key_pem: None,
        passphrase: None,
        jump_host_id: None,
        color_tag: Some("#38BDF8".to_string()),
        tags: Some(vec!["xshell".to_string(), "imported".to_string()]),
        keepalive_sec: Some(keepalive_sec.unwrap_or(15)),
        notes,
        protocol,
        proxy_url,
        startup_command,
        term_type,
        auto_tunnels: Vec::new(),
        totp_secret: None,
        encoding: None,
        legacy_compat: false,
        forward_agent: false,
        serial_baud: None,
        serial_data_bits: None,
        serial_parity: None,
        serial_stop_bits: None,
        serial_flow_control: None,
        login_triggers: Vec::new(),
    })
}

pub fn parse_competitor_hosts(format: &str, content: &str) -> Result<Vec<HostInput>> {
    let trimmed = content.trim_start_matches('\u{feff}').trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let fmt = format.trim().to_ascii_lowercase();
    let detected = if fmt.is_empty() || fmt == "auto" {
        if trimmed.contains("[Bookmarks") || trimmed.contains("#109#") {
            "mobaxterm"
        } else if trimmed.starts_with('{') || trimmed.starts_with('[') {
            "finalshell"
        } else if trimmed.lines().any(|l| l.trim_start().to_ascii_lowercase().starts_with("host ")) {
            "ssh_config"
        } else {
            "csv"
        }
    } else {
        fmt.as_str()
    };

    match detected {
        "mobaxterm" | "mxtsessions" => Ok(parse_mobaxterm_sessions(trimmed)),
        "finalshell" => parse_finalshell_json(trimmed),
        "csv" | "termius" => Ok(parse_csv_hosts(trimmed)),
        "ssh_config" | "ssh" => Ok(parse_ssh_config(trimmed)),
        other => Err(anyhow!(
            "unsupported import format '{other}'; expected auto, mobaxterm, finalshell, csv, or ssh_config"
        )),
    }
}

/// Parses MobaXterm `.mxtsessions` INI exports.
/// Format example:
/// ```ini
/// [Bookmarks_1]
/// SubRep=Production\Web
/// ImgNum=41
/// web-01=#109#0%10.0.1.10%22%root%%-1%-1%%%%%0%0%0%%%-1%0%0%0%%1080%%0%0%1#MobaFont...
/// ```
pub fn parse_mobaxterm_sessions(content: &str) -> Vec<HostInput> {
    let mut out = Vec::new();
    let mut current_group = "MobaXterm Import".to_string();

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            current_group = "MobaXterm Import".to_string();
            continue;
        }
        let Some((lhs, rhs)) = line.split_once('=') else {
            continue;
        };
        let key = lhs.trim();
        let val = rhs.trim();
        if key.eq_ignore_ascii_case("SubRep") {
            if !val.is_empty() {
                current_group = val.replace('\\', "/");
            }
            continue;
        }
        if key.eq_ignore_ascii_case("ImgNum") {
            continue;
        }
        // MobaXterm session lines look like `#109#0%host%port%user%...` (0=SSH, 1=Telnet, 8=Serial)
        let Some(rest) = val.strip_prefix('#') else {
            continue;
        };
        let Some((_, body)) = rest.split_once('#') else {
            continue;
        };
        let fields_block = body.split('#').next().unwrap_or("");
        let parts: Vec<&str> = fields_block.split('%').collect();
        if parts.len() < 4 {
            continue;
        }
        let proto_code = parts[0].trim();
        let (protocol, default_port) = match proto_code {
            "0" => (HostProtocol::Ssh, 22u16),
            "1" => (HostProtocol::Telnet, 23u16),
            _ => continue,
        };
        let host = parts[1].trim().to_string();
        if host.is_empty() {
            continue;
        }
        let port = parts[2].trim().parse::<u16>().ok().filter(|p| *p > 0).unwrap_or(default_port);
        let username = parts[3].trim().to_string();
        let resolved_user = if username.is_empty() && protocol == HostProtocol::Ssh {
            "root".to_string()
        } else {
            username
        };
        out.push(HostInput {
            id: None,
            name: key.to_string(),
            group: current_group.clone(),
            host,
            port,
            username: resolved_user,
            auth_type: AuthType::Password,
            password: None,
            private_key_path: None,
            private_key_pem: None,
            passphrase: None,
            totp_secret: None,
            jump_host_id: None,
            color_tag: Some("#10B981".to_string()),
            tags: Some(vec!["mobaxterm".to_string(), "imported".to_string()]),
            keepalive_sec: Some(15),
            notes: Some("Imported from MobaXterm .mxtsessions".to_string()),
            protocol,
            proxy_url: None,
            startup_command: None,
            term_type: None,
            encoding: None,
            legacy_compat: false,
            forward_agent: false,
            serial_baud: None,
            serial_data_bits: None,
            serial_parity: None,
            serial_stop_bits: None,
            serial_flow_control: None,
            auto_tunnels: Vec::new(),
            login_triggers: Vec::new(),
        });
    }
    out
}

/// Parses FinalShell `*_connect_config.json` (single object or JSON array).
pub fn parse_finalshell_json(content: &str) -> Result<Vec<HostInput>> {
    let val: serde_json::Value =
        serde_json::from_str(content).context("invalid FinalShell JSON")?;
    let items: Vec<&serde_json::Value> = match &val {
        serde_json::Value::Array(arr) => arr.iter().collect(),
        serde_json::Value::Object(_) => vec![&val],
        _ => return Ok(Vec::new()),
    };
    let mut out = Vec::new();
    for item in items {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let host = obj
            .get("host")
            .or_else(|| obj.get("hostname"))
            .or_else(|| obj.get("ip"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        if host.is_empty() {
            continue;
        }
        let name = obj
            .get("name")
            .or_else(|| obj.get("label"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&host)
            .to_string();
        let port = obj
            .get("port")
            .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())))
            .and_then(|p| u16::try_from(p).ok())
            .filter(|p| *p > 0)
            .unwrap_or(22);
        let username = obj
            .get("user_name")
            .or_else(|| obj.get("username"))
            .or_else(|| obj.get("user"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("root")
            .to_string();
        let group = obj
            .get("group")
            .or_else(|| obj.get("folder"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("FinalShell Import")
            .to_string();
        let notes = obj
            .get("description")
            .or_else(|| obj.get("notes"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let encoding = obj
            .get("charset")
            .or_else(|| obj.get("encoding"))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| matches!(s.as_str(), "utf-8" | "gbk" | "gb18030" | "big5"));
        let auth_type = if obj
            .get("authentication_type")
            .and_then(|v| v.as_i64())
            .is_some_and(|t| t == 2)
        {
            AuthType::PrivateKey
        } else {
            AuthType::Password
        };
        out.push(HostInput {
            id: None,
            name,
            group,
            host,
            port,
            username,
            auth_type,
            password: None,
            private_key_path: None,
            private_key_pem: None,
            passphrase: None,
            totp_secret: None,
            jump_host_id: None,
            color_tag: Some("#F59E0B".to_string()),
            tags: Some(vec!["finalshell".to_string(), "imported".to_string()]),
            keepalive_sec: Some(15),
            notes,
            protocol: HostProtocol::Ssh,
            proxy_url: None,
            startup_command: None,
            term_type: None,
            encoding,
            legacy_compat: false,
            forward_agent: false,
            serial_baud: None,
            serial_data_bits: None,
            serial_parity: None,
            serial_stop_bits: None,
            serial_flow_control: None,
            auto_tunnels: Vec::new(),
            login_triggers: Vec::new(),
        });
    }
    Ok(out)
}

fn split_csv_line(line: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' => {
                if in_quotes && chars.peek() == Some(&'"') {
                    chars.next();
                    cur.push('"');
                } else {
                    in_quotes = !in_quotes;
                }
            }
            ',' if !in_quotes => {
                fields.push(cur.trim().to_string());
                cur.clear();
            }
            _ => cur.push(c),
        }
    }
    fields.push(cur.trim().to_string());
    fields
}

/// Parses Termius / generic CSV exports (`Groups,Label,Tags,Hostname/IP,Protocol,Port,Username,...`).
pub fn parse_csv_hosts(content: &str) -> Vec<HostInput> {
    let mut lines = content
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'));
    let Some(first_line) = lines.next() else {
        return Vec::new();
    };
    let header_cells: Vec<String> = split_csv_line(first_line)
        .into_iter()
        .map(|s| s.to_ascii_lowercase())
        .collect();

    let find_col = |names: &[&str]| -> Option<usize> {
        header_cells
            .iter()
            .position(|h| names.iter().any(|n| h == n || h.contains(n)))
    };

    let has_header = find_col(&["host", "hostname", "address", "ip"]).is_some();
    let (idx_name, idx_host, idx_port, idx_user, idx_group, idx_tags, idx_notes, idx_proto) =
        if has_header {
            (
                find_col(&["label", "name", "alias", "title"]),
                find_col(&["hostname/ip", "hostname", "host", "address", "ip"]),
                find_col(&["port"]),
                find_col(&["username", "user"]),
                find_col(&["groups", "group", "folder"]),
                find_col(&["tags", "tag"]),
                find_col(&["notes", "description", "comment"]),
                find_col(&["protocol", "proto"]),
            )
        } else {
            (Some(0), Some(1), Some(2), Some(3), Some(4), None, None, None)
        };

    let mut rows: Vec<Vec<String>> = Vec::new();
    if !has_header {
        rows.push(split_csv_line(first_line));
    }
    for l in lines {
        rows.push(split_csv_line(l));
    }

    let mut out = Vec::new();
    for row in rows {
        let get = |idx: Option<usize>| -> String {
            idx.and_then(|i| row.get(i))
                .map(|s| s.trim().to_string())
                .unwrap_or_default()
        };
        let host = get(idx_host);
        if host.is_empty() {
            continue;
        }
        let name = {
            let n = get(idx_name);
            if n.is_empty() { host.clone() } else { n }
        };
        let proto_raw = get(idx_proto).to_ascii_lowercase();
        let protocol = if proto_raw.contains("telnet") {
            HostProtocol::Telnet
        } else {
            HostProtocol::Ssh
        };
        let default_port = if protocol == HostProtocol::Telnet { 23 } else { 22 };
        let port = get(idx_port)
            .parse::<u16>()
            .ok()
            .filter(|p| *p > 0)
            .unwrap_or(default_port);
        let username = {
            let u = get(idx_user);
            if u.is_empty() && protocol == HostProtocol::Ssh {
                "root".to_string()
            } else {
                u
            }
        };
        let group = {
            let g = get(idx_group);
            if g.is_empty() { "CSV Import".to_string() } else { g }
        };
        let mut tags: Vec<String> = get(idx_tags)
            .split([';', '|'])
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect();
        if !tags.iter().any(|t| t == "imported") {
            tags.push("imported".to_string());
        }
        let notes = {
            let n = get(idx_notes);
            if n.is_empty() { None } else { Some(n) }
        };

        out.push(HostInput {
            id: None,
            name,
            group,
            host,
            port,
            username,
            auth_type: AuthType::Password,
            password: None,
            private_key_path: None,
            private_key_pem: None,
            passphrase: None,
            totp_secret: None,
            jump_host_id: None,
            color_tag: Some("#38BDF8".to_string()),
            tags: Some(tags),
            keepalive_sec: Some(15),
            notes,
            protocol,
            proxy_url: None,
            startup_command: None,
            term_type: None,
            encoding: None,
            legacy_compat: false,
            forward_agent: false,
            serial_baud: None,
            serial_data_bits: None,
            serial_parity: None,
            serial_stop_bits: None,
            serial_flow_control: None,
            auto_tunnels: Vec::new(),
            login_triggers: Vec::new(),
        });
    }
    out
}

pub fn parse_ssh_config(content: &str) -> Vec<HostInput> {
    #[derive(Default)]
    struct Block {
        alias: String,
        hostname: Option<String>,
        user: Option<String>,
        port: Option<u16>,
        identity_file: Option<String>,
        proxy_jump: Option<String>,
        forward_agent: bool,
    }

    let mut blocks: Vec<Block> = Vec::new();
    let mut current: Option<Block> = None;

    for raw_line in content.lines() {
        let line = raw_line.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        let mut parts = line.splitn(2, |c: char| c.is_whitespace() || c == '=');
        let key = parts.next().unwrap_or("").trim().to_ascii_lowercase();
        let val = parts.next().unwrap_or("").trim().trim_matches('"').to_string();
        if val.is_empty() {
            continue;
        }

        if key == "host" {
            if let Some(b) = current.take() {
                blocks.push(b);
            }
            if val.contains('*') || val.contains('?') {
                current = None;
            } else {
                let first_alias = val.split_whitespace().next().unwrap_or(&val).to_string();
                current = Some(Block {
                    alias: first_alias,
                    ..Default::default()
                });
            }
        } else if let Some(b) = current.as_mut() {
            match key.as_str() {
                "hostname" => b.hostname = Some(val),
                "user" => b.user = Some(val),
                "port" => b.port = val.parse::<u16>().ok(),
                "identityfile" => b.identity_file = Some(expand_tilde(&val)),
                "proxyjump" => b.proxy_jump = Some(val),
                "forwardagent" => {
                    b.forward_agent = matches!(
                        val.to_ascii_lowercase().as_str(),
                        "yes" | "true" | "1" | "on"
                    );
                }
                _ => {}
            }
        }
    }
    if let Some(b) = current.take() {
        blocks.push(b);
    }

    // Build alias -> generated id map to resolve ProxyJump if present in same file
    let mut alias_ids: HashMap<String, String> = HashMap::new();
    for b in &blocks {
        alias_ids.insert(b.alias.clone(), Uuid::new_v4().to_string());
    }

    blocks
        .into_iter()
        .filter(|b| !b.alias.is_empty())
        .map(|b| {
            let id = alias_ids.get(&b.alias).cloned();
            let jump_host_id = b.proxy_jump.and_then(|j| alias_ids.get(&j).cloned());
            let has_key = b.identity_file.is_some();
            HostInput {
                id,
                name: b.alias.clone(),
                group: "SSH Config".to_string(),
                host: b.hostname.unwrap_or_else(|| b.alias.clone()),
                port: b.port.unwrap_or(22),
                username: b.user.unwrap_or_else(|| "root".to_string()),
                auth_type: if has_key {
                    AuthType::PrivateKey
                } else {
                    AuthType::Password
                },
                password: None,
                private_key_path: b.identity_file,
                private_key_pem: None,
                passphrase: None,
                jump_host_id,
                color_tag: Some("#A78BFA".to_string()),
                tags: Some(vec!["imported".to_string()]),
                keepalive_sec: Some(15),
                notes: None,
                protocol: HostProtocol::Ssh,
                proxy_url: None,
                startup_command: None,
                term_type: None,
                auto_tunnels: Vec::new(),
                totp_secret: None,
                encoding: None,
                legacy_compat: false,
                forward_agent: b.forward_agent,
                serial_baud: None,
            serial_data_bits: None,
            serial_parity: None,
            serial_stop_bits: None,
            serial_flow_control: None,
                login_triggers: Vec::new(),
            }
        })
        .collect()
}

fn expand_tilde_with_fallback(path: &str, fallback_root: Option<&Path>) -> String {
    if let Some(rest) = path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        if let Some(base) = dirs::home_dir().or_else(|| fallback_root.map(Path::to_path_buf)) {
            return base.join(rest).to_string_lossy().to_string();
        }
    }
    path.to_string()
}

fn expand_tilde(path: &str) -> String {
    expand_tilde_with_fallback(path, None)
}

pub fn list_local_dir(dir_path: Option<&str>) -> Result<(String, Vec<LocalFsEntry>)> {
    list_local_dir_with_fallback(dir_path, None)
}

pub fn list_local_dir_with_fallback(
    dir_path: Option<&str>,
    fallback_root: Option<&Path>,
) -> Result<(String, Vec<LocalFsEntry>)> {
    let target = match dir_path {
        Some(p) if !p.trim().is_empty() && p.trim() != "~" => {
            PathBuf::from(expand_tilde_with_fallback(p.trim(), fallback_root))
        }
        _ => fallback_root
            .filter(|p| p.exists())
            .map(Path::to_path_buf)
            .or_else(dirs::home_dir)
            .unwrap_or_else(|| PathBuf::from(".")),
    };
    let canonical = fs::canonicalize(&target).unwrap_or_else(|_| target.clone());
    // Strip Windows \\?\ extended path prefix for clean display
    let clean_root = strip_win_verbatim(&canonical.to_string_lossy());

    let mut entries = Vec::new();
    for entry in fs::read_dir(&canonical)
        .with_context(|| format!("failed reading local directory {}", canonical.display()))?
    {
        let Ok(entry) = entry else { continue };
        let name = entry.file_name().to_string_lossy().to_string();
        let Ok(meta) = entry.metadata() else { continue };
        let is_dir = meta.is_dir();
        let size = if is_dir { 0 } else { meta.len() };
        let modified_ts = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let full_path = strip_win_verbatim(&entry.path().to_string_lossy());
        entries.push(LocalFsEntry {
            name,
            path: full_path,
            is_dir,
            size,
            modified_ts,
        });
    }

    entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });

    Ok((clean_root, entries))
}

pub fn strip_win_verbatim(p: &str) -> String {
    if let Some(unc) = p.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else if let Some(stripped) = p.strip_prefix(r"\\?\") {
        stripped.to_string()
    } else {
        p.to_string()
    }
}

pub fn generate_mcp_token() -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    let mut out = String::with_capacity(64);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

pub fn list_local_roots() -> Vec<LocalRootItem> {
    list_local_roots_with_extra(&[])
}

pub fn list_local_roots_with_extra(extra_roots: &[(String, PathBuf, String)]) -> Vec<LocalRootItem> {
    let mut roots = Vec::new();
    let mut seen = std::collections::HashSet::new();

    let mut push_if_exists = |label: String, pb: PathBuf, kind: &str| {
        if !pb.exists() {
            return;
        }
        let canonical = fs::canonicalize(&pb).unwrap_or(pb);
        let p = strip_win_verbatim(&canonical.to_string_lossy());
        if seen.insert(p.clone()) {
            roots.push(LocalRootItem {
                label,
                path: p,
                kind: kind.to_string(),
            });
        }
    };

    for (label, pb, kind) in extra_roots {
        push_if_exists(label.clone(), pb.clone(), kind);
    }

    if let Some(home) = dirs::home_dir() {
        push_if_exists("主目录 (Home)".to_string(), home, "home");
    }
    if let Some(desktop) = dirs::desktop_dir() {
        push_if_exists("桌面 (Desktop)".to_string(), desktop, "desktop");
    }
    if let Some(download) = dirs::download_dir() {
        push_if_exists("下载 (Downloads)".to_string(), download, "downloads");
    }

    #[cfg(target_os = "windows")]
    {
        for letter in b'A'..=b'Z' {
            let ch = letter as char;
            let raw = format!("{ch}:\\");
            let pb = PathBuf::from(&raw);
            if pb.exists() && seen.insert(raw.clone()) {
                roots.push(LocalRootItem {
                    label: format!("本地磁盘 ({ch}:)"),
                    path: raw,
                    kind: "drive".to_string(),
                });
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        push_if_exists("根目录 (/)".to_string(), PathBuf::from("/"), "root");
        push_if_exists("临时目录 (/tmp)".to_string(), PathBuf::from("/tmp"), "root");
    }

    roots
}

pub fn local_create_dir(path: &str) -> Result<()> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(anyhow!("invalid local directory path"));
    }
    fs::create_dir_all(trimmed)
        .with_context(|| format!("failed creating local directory '{trimmed}'"))
}

pub fn local_rename(old_path: &str, new_path: &str) -> Result<()> {
    let old_trimmed = old_path.trim();
    let new_trimmed = new_path.trim();
    if old_trimmed.is_empty()
        || new_trimmed.is_empty()
        || old_trimmed.contains('\0')
        || new_trimmed.contains('\0')
    {
        return Err(anyhow!("invalid local rename path"));
    }
    fs::rename(old_trimmed, new_trimmed)
        .with_context(|| format!("failed renaming '{old_trimmed}' to '{new_trimmed}'"))
}

fn normalize_lexically(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Prefix(_) | Component::RootDir | Component::Normal(_) => out.push(comp),
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
        }
    }
    out
}

fn is_protected_local_root(path: &Path) -> bool {
    let raw = strip_win_verbatim(&path.to_string_lossy());
    let raw_norm = raw.trim().trim_end_matches(['/', '\\']);
    if raw_norm.is_empty()
        || raw_norm == "."
        || raw_norm == ".."
        || (raw_norm.len() == 2
            && raw_norm.as_bytes()[0].is_ascii_alphabetic()
            && raw_norm.as_bytes()[1] == b':')
    {
        return true;
    }
    let resolved = fs::canonicalize(path).unwrap_or_else(|_| normalize_lexically(path));
    if resolved.parent().is_none() {
        return true;
    }
    let clean = strip_win_verbatim(&resolved.to_string_lossy());
    let norm = clean.trim().trim_end_matches(['/', '\\']);
    if norm.is_empty() {
        return true;
    }
    // Windows drive root such as "C:" or UNC share root "\\server\share"
    if norm.len() == 2 && norm.as_bytes()[0].is_ascii_alphabetic() && norm.as_bytes()[1] == b':' {
        return true;
    }
    if let Some(rest) = norm.strip_prefix(r"\\") {
        if rest.split('\\').filter(|s| !s.is_empty()).count() <= 2 {
            return true;
        }
    }
    let protected_exact = [
        "/bin",
        "/boot",
        "/dev",
        "/etc",
        "/home",
        "/lib",
        "/lib64",
        "/opt",
        "/proc",
        "/root",
        "/sbin",
        "/sys",
        "/tmp",
        "/usr",
        "/var",
        "/System",
        "/Applications",
        "/Library",
        "/Users",
        "/private",
        "/private/etc",
        "/private/tmp",
        "/private/var",
        "/data",
        "/data/storage",
        "/data/storage/el1",
        "/data/storage/el2",
        "/storage",
        "/storage/Users",
        "/system",
        "/vendor",
        r"C:\Windows",
        r"C:\Program Files",
        r"C:\Program Files (x86)",
        r"C:\Users",
    ];
    if protected_exact.iter().any(|p| norm.eq_ignore_ascii_case(p)) {
        return true;
    }
    if let Some(home) = dirs::home_dir() {
        let canonical_home = fs::canonicalize(&home).unwrap_or(home);
        let home_str = strip_win_verbatim(&canonical_home.to_string_lossy());
        if home_str.trim_end_matches(['/', '\\']).eq_ignore_ascii_case(norm) {
            return true;
        }
    }
    false
}

pub fn local_delete(path: &str, is_dir: bool) -> Result<()> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(anyhow!("invalid local path"));
    }
    let target = Path::new(trimmed);
    if is_protected_local_root(target) {
        return Err(anyhow!("refusing to delete protected system or home root path"));
    }
    if is_dir {
        fs::remove_dir_all(target)
            .with_context(|| format!("failed deleting local directory '{trimmed}'"))?;
    } else {
        fs::remove_file(target)
            .with_context(|| format!("failed deleting local file '{trimmed}'"))?;
    }
    Ok(())
}

fn load_json_or_default<T: serde::de::DeserializeOwned + Default>(path: &Path) -> Result<T> {
    if !path.exists() {
        return Ok(T::default());
    }
    let content = fs::read_to_string(path)?;
    if content.trim().is_empty() {
        return Ok(T::default());
    }
    let parsed = serde_json::from_str(&content)
        .with_context(|| format!("failed parsing {}", path.display()))?;
    Ok(parsed)
}

fn save_json<T: serde::Serialize>(path: &Path, data: &T) -> Result<()> {
    let mut json = serde_json::to_string_pretty(data)?;
    let res = write_atomic_bytes(path, json.as_bytes(), true);
    json.zeroize();
    res
}

pub fn save_text_atomic(path: &Path, content: &str) -> Result<()> {
    if path.as_os_str().is_empty() {
        return Err(anyhow!("target path cannot be empty"));
    }
    write_atomic_bytes(path, content.as_bytes(), false)
}

pub(crate) fn write_atomic_bytes(path: &Path, bytes: &[u8], restrict_permissions: bool) -> Result<()> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("arcshell");
    let tmp_path = parent.join(format!(".{}.{}.tmp", file_name, Uuid::new_v4()));

    let write_res = (|| -> Result<()> {
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        if restrict_permissions {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        #[cfg(not(unix))]
        let _ = restrict_permissions;

        let mut file = opts
            .open(&tmp_path)
            .with_context(|| format!("failed creating temp file {}", tmp_path.display()))?;

        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);

        let mut last_err = None;
        for attempt in 0..5 {
            match fs::rename(&tmp_path, path) {
                Ok(()) => {
                    last_err = None;
                    break;
                }
                Err(e) => {
                    let retryable = cfg!(target_os = "windows") && attempt < 4;
                    last_err = Some(e);
                    if retryable {
                        std::thread::sleep(std::time::Duration::from_millis(25));
                    } else {
                        break;
                    }
                }
            }
        }
        if let Some(e) = last_err {
            return Err(e).with_context(|| {
                format!("failed renaming {} -> {}", tmp_path.display(), path.display())
            });
        }
        Ok(())
    })();

    if write_res.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    write_res
}

fn default_snippets() -> Vec<Snippet> {
    vec![
        Snippet {
            id: "snp-sys-top".into(),
            title: "系统资源全景 (CPU/内存/IO)".into(),
            category: "System".into(),
            command: "echo '=== UPTIME & LOAD ===' && uptime && echo '=== MEMORY ===' && free -h && echo '=== DISK ===' && df -hT -x tmpfs -x devtmpfs".into(),
            description: "一屏查看负载、内存和真实磁盘挂载使用率".into(),
            auto_enter: true,
            tags: vec!["ops".into(), "health".into()],
            shortcut: None,
            favorite: true,
        },
        Snippet {
            id: "snp-net-ports".into(),
            title: "监听端口与进程排查".into(),
            category: "Network".into(),
            command: "ss -tulnp | grep -E 'LISTEN|{{port:80}}'".into(),
            description: "快速排查端口占用和监听状态".into(),
            auto_enter: true,
            tags: vec!["network".into(), "ports".into()],
            shortcut: None,
            favorite: true,
        },
        Snippet {
            id: "snp-docker-ps".into(),
            title: "Docker 容器状态与资源".into(),
            category: "Docker".into(),
            command: "docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}' && docker stats --no-stream".into(),
            description: "查看运行中容器状态及实时 CPU/MEM 占用".into(),
            auto_enter: true,
            tags: vec!["docker".into(), "containers".into()],
            shortcut: None,
            favorite: true,
        },
        Snippet {
            id: "snp-docker-logs".into(),
            title: "追踪容器实时日志".into(),
            category: "Docker".into(),
            command: "docker logs -f --tail {{lines:200}} {{container:api-gateway}}".into(),
            description: "带参数追踪指定 Docker 容器末尾日志".into(),
            auto_enter: true,
            tags: vec!["docker".into(), "logs".into()],
            shortcut: None,
            favorite: false,
        },
        Snippet {
            id: "snp-systemd-log".into(),
            title: "Systemd 服务日志追踪".into(),
            category: "System".into(),
            command: "journalctl -u {{service:nginx}} -n {{lines:150}} -f --no-pager".into(),
            description: "实时滚动查看 systemd 单元日志".into(),
            auto_enter: true,
            tags: vec!["systemd".into(), "logs".into()],
            shortcut: None,
            favorite: false,
        },
        Snippet {
            id: "snp-disk-hog".into(),
            title: "定位大文件/目录 Top 15".into(),
            category: "Storage".into(),
            command: "du -xhd1 {{path:/var/log}} | sort -hr | head -n 15".into(),
            description: "磁盘告警时快速定位占用最高的子目录".into(),
            auto_enter: true,
            tags: vec!["disk".into(), "cleanup".into()],
            shortcut: None,
            favorite: true,
        },
        Snippet {
            id: "snp-k8s-pods".into(),
            title: "K8s 非 Running Pod 排查".into(),
            category: "Kubernetes".into(),
            command: "kubectl get pods -A --field-selector=status.phase!=Running -o wide".into(),
            description: "快速列出所有异常或 Pending 的 Pod".into(),
            auto_enter: true,
            tags: vec!["k8s".into(), "debug".into()],
            shortcut: None,
            favorite: false,
        },
        Snippet {
            id: "snp-nginx-reload".into(),
            title: "Nginx 校验配置并平滑重载".into(),
            category: "Web".into(),
            command: "nginx -t && systemctl reload nginx".into(),
            description: "先语法检查再 reload，防止配置出错断流".into(),
            auto_enter: true,
            tags: vec!["nginx".into(), "deploy".into()],
            shortcut: None,
            favorite: false,
        },
        Snippet {
            id: "snp-tcp-states".into(),
            title: "TCP 连接状态统计".into(),
            category: "Network".into(),
            command: "ss -tan | awk 'NR>1 {++S[$1]} END {for(a in S) print a, S[a]}' | sort -k2 -nr".into(),
            description: "统计 ESTABLISHED / TIME_WAIT 等连接数分布".into(),
            auto_enter: true,
            tags: vec!["network".into(), "tcp".into()],
            shortcut: None,
            favorite: false,
        },
        Snippet {
            id: "snp-deploy-git".into(),
            title: "拉取代码并查看最近提交".into(),
            category: "Deploy".into(),
            command: "cd {{dir:/var/www/app}} && git pull --ff-only && git log -n 5 --oneline".into(),
            description: "快速发布或检查生产目录代码版本".into(),
            auto_enter: true,
            tags: vec!["git".into(), "deploy".into()],
            shortcut: None,
            favorite: false,
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ssh_config_with_proxy_jump() {
        let cfg = r#"
# Bastion
Host bastion
    HostName 10.0.0.1
    User ops
    Port 2222
    IdentityFile ~/.ssh/id_ed25519

Host prod-db
    HostName 192.168.10.50
    User postgres
    ProxyJump bastion

Host *
    ServerAliveInterval 60
"#;
        let parsed = parse_ssh_config(cfg);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].name, "bastion");
        assert_eq!(parsed[0].port, 2222);
        assert_eq!(parsed[0].auth_type, AuthType::PrivateKey);
        assert_eq!(parsed[1].name, "prod-db");
        assert_eq!(parsed[1].jump_host_id, parsed[0].id);
    }

    #[tokio::test]
    async fn storage_encrypts_host_password_on_disk() {
        let dir = std::env::temp_dir().join(format!("arcshell_test_{}", Uuid::new_v4()));
        let mgr = StorageManager::init(dir.clone()).unwrap();
        let view = mgr
            .upsert_host(HostInput {
                id: None,
                name: "Prod".into(),
                group: "Production".into(),
                host: "1.2.3.4".into(),
                port: 22,
                username: "root".into(),
                auth_type: AuthType::Password,
                password: Some("my_secret_pw".into()),
                private_key_path: None,
                private_key_pem: None,
                passphrase: None,
                jump_host_id: None,
                color_tag: None,
                tags: None,
                keepalive_sec: None,
                notes: None,
                protocol: HostProtocol::Ssh,
                proxy_url: Some("socks5://user:pass@127.0.0.1:1080".into()),
                startup_command: None,
                term_type: Some("xterm-256color".into()),
                auto_tunnels: Vec::new(),
                totp_secret: None,
                encoding: None,
                legacy_compat: false,
                forward_agent: false,
                serial_baud: None,
            serial_data_bits: None,
            serial_parity: None,
            serial_stop_bits: None,
            serial_flow_control: None,
                login_triggers: Vec::new(),
            })
            .await
            .unwrap();

        assert!(view.has_password);
        assert!(view.has_proxy_credentials);
        assert_eq!(view.proxy_url.as_deref(), Some("socks5://127.0.0.1:1080"));
        let raw_disk = fs::read_to_string(dir.join("hosts.json")).unwrap();
        assert!(!raw_disk.contains("my_secret_pw"));
        assert!(!raw_disk.contains("socks5://user:pass@127.0.0.1:1080"));
        assert!(raw_disk.contains("enc:v1:"));

        let dec = mgr.get_host_decrypted(&view.id).await.unwrap();
        assert_eq!(dec.password.as_deref(), Some("my_secret_pw"));
        assert_eq!(
            dec.proxy_url.as_deref(),
            Some("socks5://user:pass@127.0.0.1:1080")
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn atomic_write_replaces_cleanly_without_leftover_tmp() {
        let dir = std::env::temp_dir().join(format!("arcshell_atomic_{}", Uuid::new_v4()));
        let target = dir.join("config.json");
        save_text_atomic(&target, r#"{"v":1}"#).unwrap();
        save_text_atomic(&target, r#"{"v":2}"#).unwrap();

        let content = fs::read_to_string(&target).unwrap();
        assert_eq!(content, r#"{"v":2}"#);
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
        let _ = fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn known_hosts_list_and_remove_roundtrip() {
        let dir = std::env::temp_dir().join(format!("arcshell_kh_{}", Uuid::new_v4()));
        let mgr = StorageManager::init(dir.clone()).unwrap();
        mgr.save_known_host(
            "10.0.0.5".into(),
            22,
            "ssh-ed25519".into(),
            "SHA256:abc".into(),
        )
        .await
        .unwrap();
        assert_eq!(mgr.list_known_hosts().await.len(), 1);
        assert!(mgr.find_known_host("10.0.0.5", 22).await.is_some());

        mgr.remove_known_host("10.0.0.5", 22).await.unwrap();
        assert!(mgr.list_known_hosts().await.is_empty());
        assert!(mgr.find_known_host("10.0.0.5", 22).await.is_none());
        let _ = fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn snippets_json_export_and_import_validation() {
        let dir = std::env::temp_dir().join(format!("arcshell_snp_{}", Uuid::new_v4()));
        let mgr = StorageManager::init(dir.clone()).unwrap();
        let initial_count = mgr.list_snippets().await.len();
        assert!(initial_count > 0);

        let exported = mgr.export_snippets_json().await.unwrap();
        let import_payload = r#"[
          {
            "id": "custom-1",
            "title": "Check Memory",
            "category": "System",
            "command": "free -m",
            "description": "Memory in MB",
            "autoEnter": true,
            "tags": ["mem"],
            "favorite": false
          }
        ]"#;
        let merged = mgr.import_snippets_json(import_payload, true).await.unwrap();
        assert_eq!(merged.len(), initial_count + 1);
        assert!(merged.iter().any(|s| s.id == "custom-1"));

        // Invalid JSON or missing command is rejected without corrupting state
        assert!(mgr.import_snippets_json("{bad json", true).await.is_err());
        assert!(mgr
            .import_snippets_json(
                r#"[{"id":"x","title":"NoCmd","category":"Ops","command":"  "}]"#,
                true
            )
            .await
            .is_err());
        assert_eq!(mgr.list_snippets().await.len(), initial_count + 1);

        // Replace mode
        let replaced = mgr.import_snippets_json(&exported, false).await.unwrap();
        assert_eq!(replaced.len(), initial_count);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn parses_xshell_xsh_utf8_and_utf16le_bom() {
        let utf8_ini = "[CONNECTION]\nProtocol=SSH\nHost=10.20.30.40\nPort=2222\nDescription=Core API\n[CONNECTION:AUTHENTICATION]\nUserName=deploy\nMethod=Public Key\nUserKey=/home/ops/.ssh/id_ed25519\n[TERMINAL]\nType=xterm-256color\n";
        let parsed_utf8 = parse_xshell_xsh(utf8_ini.as_bytes(), "prod-api").unwrap();
        assert_eq!(parsed_utf8.name, "prod-api");
        assert_eq!(parsed_utf8.group, "Xshell Import");
        assert_eq!(parsed_utf8.host, "10.20.30.40");
        assert_eq!(parsed_utf8.port, 2222);
        assert_eq!(parsed_utf8.username, "deploy");
        assert_eq!(parsed_utf8.protocol, HostProtocol::Ssh);
        assert_eq!(parsed_utf8.auth_type, AuthType::PrivateKey);
        assert_eq!(
            parsed_utf8.private_key_path.as_deref(),
            Some("/home/ops/.ssh/id_ed25519")
        );
        assert_eq!(parsed_utf8.term_type.as_deref(), Some("xterm-256color"));
        assert_eq!(parsed_utf8.notes.as_deref(), Some("Core API"));

        let utf16_ini = "[CONNECTION]\r\nProtocol=TELNET\r\nHost=192.168.1.1\r\nPort=2323\r\n[CONNECTION:AUTHENTICATION]\r\nUserName=admin\r\n";
        let mut utf16le_bytes = vec![0xFFu8, 0xFEu8];
        for unit in utf16_ini.encode_utf16() {
            utf16le_bytes.extend_from_slice(&unit.to_le_bytes());
        }
        let parsed_utf16 = parse_xshell_xsh(&utf16le_bytes, "switch-core").unwrap();
        assert_eq!(parsed_utf16.name, "switch-core");
        assert_eq!(parsed_utf16.protocol, HostProtocol::Telnet);
        assert_eq!(parsed_utf16.host, "192.168.1.1");
        assert_eq!(parsed_utf16.port, 2323);
        assert_eq!(parsed_utf16.username, "admin");
    }

    #[tokio::test]
    async fn hosts_json_export_and_import_respects_include_secrets() {
        let dir = std::env::temp_dir().join(format!("arcshell_hosts_io_{}", Uuid::new_v4()));
        let mgr = StorageManager::init(dir.clone()).unwrap();
        mgr.upsert_host(HostInput {
            id: Some("h1".into()),
            name: "Web01".into(),
            group: "Prod".into(),
            host: "10.0.0.10".into(),
            port: 22,
            username: "ops".into(),
            auth_type: AuthType::Password,
            password: Some("super-secret-pw".into()),
            private_key_path: None,
            private_key_pem: None,
            passphrase: None,
            jump_host_id: None,
            color_tag: None,
            tags: None,
            keepalive_sec: None,
            notes: None,
            protocol: HostProtocol::Ssh,
            proxy_url: Some("socks5://alice:bobpass@127.0.0.1:1080".into()),
            startup_command: Some("cd /srv".into()),
            term_type: Some("xterm-256color".into()),
            auto_tunnels: Vec::new(),
            totp_secret: None,
        encoding: None,
        legacy_compat: false,
        forward_agent: false,
        serial_baud: None,
        serial_data_bits: None,
        serial_parity: None,
        serial_stop_bits: None,
        serial_flow_control: None,
        login_triggers: Vec::new(),
        })
        .await
        .unwrap();

        let safe_export = mgr.export_hosts_json(false).await.unwrap();
        assert!(!safe_export.contains("super-secret-pw"));
        assert!(!safe_export.contains("bobpass"));
        assert!(safe_export.contains("socks5://127.0.0.1:1080"));

        let secret_export = mgr.export_hosts_json(true).await.unwrap();
        assert!(secret_export.contains("super-secret-pw"));
        assert!(secret_export.contains("alice:bobpass"));

        let dir2 = std::env::temp_dir().join(format!("arcshell_hosts_io2_{}", Uuid::new_v4()));
        let mgr2 = StorageManager::init(dir2.clone()).unwrap();
        let imported = mgr2.import_hosts_json(&secret_export, false).await.unwrap();
        assert_eq!(imported.len(), 1);
        assert!(imported[0].has_password);
        let dec = mgr2.get_host_decrypted("h1").await.unwrap();
        assert_eq!(dec.password.as_deref(), Some("super-secret-pw"));
        assert_eq!(
            dec.proxy_url.as_deref(),
            Some("socks5://alice:bobpass@127.0.0.1:1080")
        );

        let _ = fs::remove_dir_all(dir);
        let _ = fs::remove_dir_all(dir2);
    }

    #[tokio::test]
    async fn edit_host_preserves_proxy_credentials_and_allows_clear() {
        let dir = std::env::temp_dir().join(format!("arcshell_proxy_edit_{}", Uuid::new_v4()));
        let mgr = StorageManager::init(dir.clone()).unwrap();

        let created = mgr
            .upsert_host(HostInput {
                id: None,
                name: "ProxyHost".into(),
                group: "Prod".into(),
                host: "10.0.0.99".into(),
                port: 22,
                username: "ops".into(),
                auth_type: AuthType::Password,
                password: Some("pw".into()),
                private_key_path: None,
                private_key_pem: None,
                passphrase: None,
                jump_host_id: None,
                color_tag: None,
                tags: None,
                keepalive_sec: None,
                notes: None,
                protocol: HostProtocol::Ssh,
                proxy_url: Some("socks5://alice:secret99@127.0.0.1:1080".into()),
                startup_command: None,
                term_type: None,
                auto_tunnels: Vec::new(),
                totp_secret: None,
                encoding: None,
                legacy_compat: false,
                forward_agent: false,
                serial_baud: None,
            serial_data_bits: None,
            serial_parity: None,
            serial_stop_bits: None,
            serial_flow_control: None,
                login_triggers: Vec::new(),
            })
            .await
            .unwrap();

        // Simulate HostModal submitting back the redacted proxy URL when editing notes
        let edited_redacted = mgr
            .upsert_host(HostInput {
                id: Some(created.id.clone()),
                name: "ProxyHost-Renamed".into(),
                group: "Prod".into(),
                host: "10.0.0.99".into(),
                port: 22,
                username: "ops".into(),
                auth_type: AuthType::Password,
                password: None,
                private_key_path: None,
                private_key_pem: None,
                passphrase: None,
                jump_host_id: None,
                color_tag: None,
                tags: None,
                keepalive_sec: None,
                notes: Some("updated".into()),
                protocol: HostProtocol::Ssh,
                proxy_url: Some("socks5://127.0.0.1:1080".into()),
                startup_command: None,
                term_type: None,
                auto_tunnels: Vec::new(),
                totp_secret: None,
                encoding: None,
                legacy_compat: false,
                forward_agent: false,
                serial_baud: None,
            serial_data_bits: None,
            serial_parity: None,
            serial_stop_bits: None,
            serial_flow_control: None,
                login_triggers: Vec::new(),
            })
            .await
            .unwrap();
        assert_eq!(edited_redacted.name, "ProxyHost-Renamed");
        let dec = mgr.get_host_decrypted(&created.id).await.unwrap();
        assert_eq!(
            dec.proxy_url.as_deref(),
            Some("socks5://alice:secret99@127.0.0.1:1080")
        );

        // Explicitly submitting "" clears proxy_url
        let cleared = mgr
            .upsert_host(HostInput {
                id: Some(created.id.clone()),
                name: "ProxyHost-Renamed".into(),
                group: "Prod".into(),
                host: "10.0.0.99".into(),
                port: 22,
                username: "ops".into(),
                auth_type: AuthType::Password,
                password: None,
                private_key_path: None,
                private_key_pem: None,
                passphrase: None,
                jump_host_id: None,
                color_tag: None,
                tags: None,
                keepalive_sec: None,
                notes: None,
                protocol: HostProtocol::Ssh,
                proxy_url: Some("".into()),
                startup_command: None,
                term_type: None,
                auto_tunnels: Vec::new(),
                totp_secret: None,
                encoding: None,
                legacy_compat: false,
                forward_agent: false,
                serial_baud: None,
            serial_data_bits: None,
            serial_parity: None,
            serial_stop_bits: None,
            serial_flow_control: None,
                login_triggers: Vec::new(),
            })
            .await
            .unwrap();
        assert!(cleared.proxy_url.is_none());
        let dec2 = mgr.get_host_decrypted(&created.id).await.unwrap();
        assert!(dec2.proxy_url.is_none());

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn local_fs_helpers_create_rename_delete_and_guard_roots() {
        for blocked in ["/", "C:\\", "C:", ".", ".."] {
            let err = local_delete(blocked, true).unwrap_err();
            assert!(
                err.to_string().contains("refusing to delete protected"),
                "expected protected-root error for {blocked:?}, got: {err}"
            );
        }
        if let Some(home) = dirs::home_dir() {
            let err = local_delete(&home.to_string_lossy(), true).unwrap_err();
            assert!(err.to_string().contains("refusing to delete protected"));
        }

        let roots = list_local_roots();
        assert!(!roots.is_empty());

        let base = std::env::temp_dir().join(format!("arcshell_local_fs_{}", Uuid::new_v4()));
        let sub = base.join("alpha");
        let renamed = base.join("beta");
        local_create_dir(&sub.to_string_lossy()).unwrap();
        assert!(sub.is_dir());

        let file_a = sub.join("hello.txt");
        let file_b = sub.join("world.txt");
        fs::write(&file_a, b"arcshell").unwrap();
        local_rename(&file_a.to_string_lossy(), &file_b.to_string_lossy()).unwrap();
        assert!(!file_a.exists() && file_b.is_file());

        local_rename(&sub.to_string_lossy(), &renamed.to_string_lossy()).unwrap();
        assert!(renamed.join("world.txt").is_file());

        local_delete(&renamed.join("world.txt").to_string_lossy(), false).unwrap();
        local_delete(&renamed.to_string_lossy(), true).unwrap();
        local_delete(&base.to_string_lossy(), true).unwrap();
        assert!(!base.exists());
    }

    #[tokio::test]
    async fn portable_dir_migrates_legacy_v010_configs_and_decrypts_vault() {
        let root = std::env::temp_dir().join(format!("arcshell_portable_{}", Uuid::new_v4()));
        let exe_dir = root.join("bin");
        let legacy_dir = root.join("legacy_appdata");
        fs::create_dir_all(&exe_dir).unwrap();
        fs::create_dir_all(&legacy_dir).unwrap();

        // Populate legacy v0.1.0-style data directory with encrypted host + custom settings
        let legacy_mgr = StorageManager::init(legacy_dir.clone()).unwrap();
        legacy_mgr
            .upsert_host(HostInput {
                id: None,
                name: "LegacyProd".into(),
                group: "Prod".into(),
                host: "10.9.8.7".into(),
                port: 2222,
                username: "deploy".into(),
                auth_type: AuthType::Password,
                password: Some("legacy-secret-pw".into()),
                private_key_path: None,
                private_key_pem: None,
                passphrase: None,
                jump_host_id: None,
                color_tag: None,
                tags: None,
                keepalive_sec: None,
                notes: None,
                protocol: HostProtocol::Ssh,
                proxy_url: None,
                startup_command: None,
                term_type: None,
                auto_tunnels: Vec::new(),
                totp_secret: None,
                encoding: None,
                legacy_compat: false,
                forward_agent: false,
                serial_baud: None,
            serial_data_bits: None,
            serial_parity: None,
            serial_stop_bits: None,
            serial_flow_control: None,
                login_triggers: Vec::new(),
            })
            .await
            .unwrap();
        let mut legacy_settings = legacy_mgr.get_settings().await;
        legacy_settings.font_size = 16;
        legacy_mgr.save_settings(legacy_settings).await.unwrap();
        drop(legacy_mgr);

        // 1. Fresh installed app (no portable marker / no existing exe-sibling config) uses system AppData
        let installed_target = resolve_data_dir_with(Some(&exe_dir), Some(legacy_dir.clone()));
        assert_eq!(installed_target, legacy_dir);

        // 2. Explicit portable mode (.arcshell-portable marker) resolves <exe_dir>/config and migrates non-destructively
        fs::write(exe_dir.join(PORTABLE_MARKER_FILE), b"").unwrap();
        let target = resolve_data_dir_with(Some(&exe_dir), Some(legacy_dir.clone()));
        assert_eq!(target, exe_dir.join(PORTABLE_CONFIG_DIR_NAME));
        assert!(target.join("hosts.json").is_file());
        assert!(target.join(".vault.key").is_file());

        let new_mgr = StorageManager::init(target.clone()).unwrap();
        let hosts = new_mgr.list_hosts().await;
        assert_eq!(hosts.len(), 1);
        let dec = new_mgr.get_host_decrypted(&hosts[0].id).await.unwrap();
        assert_eq!(dec.password.as_deref(), Some("legacy-secret-pw"));
        assert_eq!(new_mgr.get_settings().await.font_size, 16);

        let _ = fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn exports_openssh_config_and_xshell_xsh_cleanly() {
        let dir = std::env::temp_dir().join(format!("arcshell_export_{}", Uuid::new_v4()));
        let mgr = StorageManager::init(dir.clone()).unwrap();
        let bastion = mgr
            .upsert_host(HostInput {
                id: None,
                name: "Prod Bastion".into(),
                group: "Prod".into(),
                host: "bastion.example.com".into(),
                port: 22,
                username: "ops".into(),
                auth_type: AuthType::PrivateKey,
                password: None,
                private_key_path: Some("C:/Users/demo/.ssh/id_ed25519".into()),
                private_key_pem: None,
                passphrase: None,
                jump_host_id: None,
                color_tag: None,
                tags: None,
                keepalive_sec: Some(20),
                notes: Some("Primary gateway".into()),
                protocol: HostProtocol::Ssh,
                proxy_url: None,
                startup_command: None,
                term_type: None,
                auto_tunnels: Vec::new(),
                totp_secret: None,
                encoding: None,
                legacy_compat: false,
                forward_agent: false,
                serial_baud: None,
            serial_data_bits: None,
            serial_parity: None,
            serial_stop_bits: None,
            serial_flow_control: None,
                login_triggers: Vec::new(),
            })
            .await
            .unwrap();

        let web = mgr
            .upsert_host(HostInput {
                id: None,
                name: "Web App 01".into(),
                group: "Prod".into(),
                host: "10.0.2.15".into(),
                port: 2200,
                username: "root".into(),
                auth_type: AuthType::Password,
                password: Some("super-secret-do-not-export-in-xsh".into()),
                private_key_path: None,
                private_key_pem: None,
                passphrase: None,
                jump_host_id: Some(bastion.id.clone()),
                color_tag: None,
                tags: None,
                keepalive_sec: Some(15),
                notes: Some("Internal node".into()),
                protocol: HostProtocol::Ssh,
                proxy_url: None,
                startup_command: None,
                term_type: Some("xterm-256color".into()),
                auto_tunnels: vec![crate::models::SavedTunnelSpec {
                    id: "t1".into(),
                    name: Some("pg".into()),
                    kind: TunnelKind::Local,
                    local_host: "127.0.0.1".into(),
                    local_port: 15432,
                    remote_host: "127.0.0.1".into(),
                    remote_port: 5432,
                    enabled: true,
                }],
                totp_secret: None,
                encoding: None,
                legacy_compat: false,
                forward_agent: false,
                serial_baud: None,
            serial_data_bits: None,
            serial_parity: None,
            serial_stop_bits: None,
            serial_flow_control: None,
                login_triggers: Vec::new(),
            })
            .await
            .unwrap();

        let ssh_cfg = mgr.export_ssh_config(None, true).await.unwrap();
        assert!(ssh_cfg.contains("Host Prod-Bastion"));
        assert!(ssh_cfg.contains("Host Web-App-01"));
        assert!(ssh_cfg.contains("HostName 10.0.2.15"));
        assert!(ssh_cfg.contains("Port 2200"));
        assert!(ssh_cfg.contains("ProxyJump Prod-Bastion"));
        assert!(ssh_cfg.contains("LocalForward 127.0.0.1:15432 127.0.0.1:5432"));

        let xsh = mgr.export_xshell_xsh(&web.id).await.unwrap();
        assert!(xsh.contains("Host=10.0.2.15"));
        assert!(xsh.contains("Port=2200"));
        assert!(xsh.contains("UserName=root"));
        assert!(!xsh.contains("super-secret-do-not-export-in-xsh"));

        let _ = fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn config_bundle_encrypted_export_and_cross_vault_import_restores_secrets() {
        let src_dir = std::env::temp_dir().join(format!("arcshell_src_vault_{}", Uuid::new_v4()));
        let dst_dir = std::env::temp_dir().join(format!("arcshell_dst_vault_{}", Uuid::new_v4()));
        let src_mgr = StorageManager::init(src_dir.clone()).unwrap();
        src_mgr
            .upsert_host(HostInput {
                id: None,
                name: "MigratedBox".into(),
                group: "Cloud".into(),
                host: "203.0.113.5".into(),
                port: 22,
                username: "admin".into(),
                auth_type: AuthType::Password,
                password: Some("MigrateMe!2026".into()),
                private_key_path: None,
                private_key_pem: None,
                passphrase: None,
                jump_host_id: None,
                color_tag: None,
                tags: None,
                keepalive_sec: None,
                notes: None,
                protocol: HostProtocol::Ssh,
                proxy_url: None,
                startup_command: None,
                term_type: None,
                auto_tunnels: Vec::new(),
                totp_secret: None,
                encoding: None,
                legacy_compat: false,
                forward_agent: false,
                serial_baud: None,
            serial_data_bits: None,
            serial_parity: None,
            serial_stop_bits: None,
            serial_flow_control: None,
                login_triggers: Vec::new(),
            })
            .await
            .unwrap();
        let mut settings = src_mgr.get_settings().await;
        settings.theme = "obsidian".into();
        src_mgr.save_settings(settings).await.unwrap();

        let encrypted_bundle = src_mgr
            .export_config_bundle(ConfigBundleExportOptions {
                include_secrets: true,
                encrypt_passphrase: Some("BundleKey#99".into()),
                include_hosts: true,
                include_snippets: true,
                include_settings: true,
                include_known_hosts: true,
            })
            .await
            .unwrap();
        assert!(!encrypted_bundle.contains("MigrateMe!2026"));

        let dst_mgr = StorageManager::init(dst_dir.clone()).unwrap();
        assert!(dst_mgr
            .import_config_bundle(&encrypted_bundle, Some("wrong-pw"), true)
            .await
            .is_err());

        let summary = dst_mgr
            .import_config_bundle(&encrypted_bundle, Some("BundleKey#99"), false)
            .await
            .unwrap();
        assert_eq!(summary.hosts_imported, 1);
        assert!(summary.settings_updated);

        let dst_hosts = dst_mgr.list_hosts().await;
        assert_eq!(dst_hosts.len(), 1);
        let dec = dst_mgr.get_host_decrypted(&dst_hosts[0].id).await.unwrap();
        assert_eq!(dec.password.as_deref(), Some("MigrateMe!2026"));
        assert_eq!(dst_mgr.get_settings().await.theme, "obsidian");

        let _ = fs::remove_dir_all(src_dir);
        let _ = fs::remove_dir_all(dst_dir);
    }

    #[tokio::test]
    async fn redacts_proxy_credentials_rejects_foreign_secret_and_exports_transitive_jump() {
        let dir = std::env::temp_dir().join(format!("arcshell_sec_v042_{}", Uuid::new_v4()));
        let mgr = StorageManager::init(dir.clone()).unwrap();

        let jump = mgr
            .upsert_host(HostInput {
                id: None,
                name: "BastionGateway".into(),
                group: "Sec".into(),
                host: "jump.internal".into(),
                port: 22,
                username: "jumpuser".into(),
                auth_type: AuthType::Password,
                password: Some("jump-pass".into()),
                private_key_path: None,
                private_key_pem: None,
                passphrase: None,
                jump_host_id: None,
                color_tag: None,
                tags: None,
                keepalive_sec: None,
                notes: None,
                protocol: HostProtocol::Ssh,
                proxy_url: Some("socks5://proxyuser:proxypass@127.0.0.1:1080".into()),
                startup_command: None,
                term_type: None,
                auto_tunnels: Vec::new(),
                totp_secret: None,
                encoding: None,
                legacy_compat: false,
                forward_agent: false,
                serial_baud: None,
            serial_data_bits: None,
            serial_parity: None,
            serial_stop_bits: None,
            serial_flow_control: None,
                login_triggers: Vec::new(),
            })
            .await
            .unwrap();

        assert!(jump.has_proxy_credentials);
        assert_eq!(jump.proxy_url.as_deref(), Some("socks5://127.0.0.1:1080"));
        assert!(!jump.proxy_url.as_deref().unwrap().contains("proxypass"));

        let dec_jump = mgr.get_host_decrypted(&jump.id).await.unwrap();
        assert_eq!(
            dec_jump.proxy_url.as_deref(),
            Some("socks5://proxyuser:proxypass@127.0.0.1:1080")
        );

        let target = mgr
            .upsert_host(HostInput {
                id: None,
                name: "InnerDB".into(),
                group: "Sec".into(),
                host: "10.0.5.9".into(),
                port: 22,
                username: "dbadmin".into(),
                auth_type: AuthType::Password,
                password: Some("db-pass".into()),
                private_key_path: None,
                private_key_pem: None,
                passphrase: None,
                jump_host_id: Some(jump.id.clone()),
                color_tag: None,
                tags: None,
                keepalive_sec: None,
                notes: None,
                protocol: HostProtocol::Ssh,
                proxy_url: None,
                startup_command: None,
                term_type: None,
                auto_tunnels: Vec::new(),
                totp_secret: None,
                encoding: None,
                legacy_compat: false,
                forward_agent: false,
                serial_baud: None,
            serial_data_bits: None,
            serial_parity: None,
            serial_stop_bits: None,
            serial_flow_control: None,
                login_triggers: Vec::new(),
            })
            .await
            .unwrap();

        // Exporting only `target.id` must transitively include `jump` (`BastionGateway`)
        let ssh_cfg = mgr
            .export_ssh_config(Some(vec![target.id.clone()]), true)
            .await
            .unwrap();
        assert!(ssh_cfg.contains("Host InnerDB"));
        assert!(ssh_cfg.contains("Host BastionGateway"));
        assert!(ssh_cfg.contains("ProxyJump BastionGateway"));

        // Reject undecryptable foreign encrypted secret in import_hosts_json
        let foreign = serde_json::json!([{
            "id": "foreign-1",
            "name": "ForeignHost",
            "group": "Default",
            "host": "10.1.1.2",
            "port": 22,
            "username": "root",
            "authType": "password",
            "password": "enc:v1:not-valid-for-this-vault"
        }]);
        assert!(mgr
            .import_hosts_json(&foreign.to_string(), true)
            .await
            .is_err());

        // Reject future config bundle version > 1
        let future_bundle = serde_json::json!({
            "format": "arcshell.config.bundle",
            "version": 2,
            "encrypted": false,
            "includesSecrets": false,
            "payload": {}
        });
        assert!(mgr
            .import_config_bundle(&future_bundle.to_string(), None, true)
            .await
            .is_err());

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn protected_local_root_blocks_os_roots_and_unc_shares() {
        assert!(is_protected_local_root(Path::new("/")));
        assert!(is_protected_local_root(Path::new(r"C:\Windows")));
        assert!(is_protected_local_root(Path::new(r"C:\")));
        assert!(is_protected_local_root(Path::new(r"\\fileserver\share")));
        #[cfg(unix)]
        assert!(is_protected_local_root(Path::new("/etc")));
        assert!(!is_protected_local_root(Path::new("/var/www/arcshell-user-app")));
    }

    #[tokio::test]
    async fn competitor_imports_and_encrypted_ai_key_and_triggers_work() {
        let dir = std::env::temp_dir().join(format!("arcshell_v06_{}", Uuid::new_v4()));
        let mgr = StorageManager::init(dir.clone()).unwrap();

        // 1. MobaXterm import
        let moba = "[Bookmarks_1]\nSubRep=Prod\\Edge\nImgNum=41\nedge-01=#109#0%10.10.0.1%2222%ops%%-1%-1%%%%%0%0#MobaFont\n";
        let imported_moba = mgr.import_competitor_hosts("auto", moba).await.unwrap();
        assert_eq!(imported_moba.len(), 1);
        assert_eq!(imported_moba[0].name, "edge-01");
        assert_eq!(imported_moba[0].group, "Prod/Edge");
        assert_eq!(imported_moba[0].port, 2222);

        // 2. FinalShell JSON import
        let fs_json = r#"[{"name":"fs-db","host":"10.20.0.5","port":22,"user_name":"admin","charset":"GBK"}]"#;
        let imported_fs = mgr.import_competitor_hosts("finalshell", fs_json).await.unwrap();
        assert_eq!(imported_fs.len(), 1);
        assert_eq!(imported_fs[0].encoding.as_deref(), Some("gbk"));

        // 3. Termius / CSV import
        let csv = "Groups,Label,Tags,Hostname/IP,Port,Username\nCloud,api-01,prod;web,192.168.1.9,2200,deploy\n";
        let imported_csv = mgr.import_competitor_hosts("csv", csv).await.unwrap();
        assert_eq!(imported_csv.len(), 1);
        assert_eq!(imported_csv[0].name, "api-01");
        assert_eq!(imported_csv[0].port, 2200);

        // 4. Encrypted AI API Key stays out of public settings view
        let s = mgr.set_ai_api_key(Some("sk-secret-key-999")).await.unwrap();
        assert!(s.ai.has_api_key);
        assert!(s.ai.api_key_enc.is_none());
        let saved_settings = mgr.save_settings(s).await.unwrap();
        assert!(saved_settings.ai.has_api_key);
        let raw_on_disk = fs::read_to_string(dir.join("settings.json")).unwrap();
        assert!(!raw_on_disk.contains("sk-secret-key-999"));
        let dec = mgr.get_ai_api_key_decrypted().await.unwrap().unwrap();
        assert_eq!(dec.as_str(), "sk-secret-key-999");

        // 5. Masked login trigger encrypted at rest and hidden in public view
        let host = mgr
            .upsert_host(HostInput {
                id: None,
                name: "AutoSudo".into(),
                group: "Prod".into(),
                host: "10.0.0.8".into(),
                port: 22,
                username: "ops".into(),
                auth_type: AuthType::Password,
                password: None,
                private_key_path: None,
                private_key_pem: None,
                passphrase: None,
                totp_secret: None,
                jump_host_id: None,
                color_tag: None,
                tags: None,
                keepalive_sec: None,
                notes: None,
                protocol: HostProtocol::Ssh,
                proxy_url: None,
                startup_command: None,
                term_type: None,
                encoding: None,
                legacy_compat: false,
                forward_agent: true,
                serial_baud: None,
            serial_data_bits: None,
            serial_parity: None,
            serial_stop_bits: None,
            serial_flow_control: None,
                auto_tunnels: Vec::new(),
                login_triggers: vec![crate::models::LoginTriggerRule {
                    id: "trig-1".into(),
                    name: "Enable".into(),
                    expect: "Password:".into(),
                    send: "EnableSecret888".into(),
                    is_regex: false,
                    auto_enter: true,
                    once: true,
                    mask_secret: true,
                    enabled: true,
                }],
            })
            .await
            .unwrap();
        assert!(host.forward_agent);
        assert_eq!(host.login_triggers.len(), 1);
        assert!(host.login_triggers[0].send.is_empty());
        let hosts_disk = fs::read_to_string(dir.join("hosts.json")).unwrap();
        assert!(!hosts_disk.contains("EnableSecret888"));
        let dec_host = mgr.get_host_decrypted(&host.id).await.unwrap();
        assert_eq!(dec_host.login_triggers[0].send, "EnableSecret888");

        let _ = fs::remove_dir_all(dir);
    }
}
