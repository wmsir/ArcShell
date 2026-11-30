use crate::crypto::VaultCrypto;
use crate::models::{
    AppSettings, AuthType, HostConfig, HostInput, HostPublicView, KnownHostRecord, LocalFsEntry,
    Snippet,
};
use anyhow::{anyhow, Context, Result};
use chrono::Utc;
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tokio::sync::RwLock;
use uuid::Uuid;
use zeroize::Zeroize;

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
        let settings = if data_dir.join("settings.json").exists() {
            load_json_or_default::<AppSettings>(&data_dir.join("settings.json"))?
        } else {
            let def = AppSettings::default();
            save_json(&data_dir.join("settings.json"), &def)?;
            def
        };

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

    pub async fn list_hosts(&self) -> Vec<HostPublicView> {
        let guard = self.hosts.read().await;
        guard.iter().map(HostPublicView::from).collect()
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
        Ok(host)
    }

    pub async fn upsert_host(&self, mut input: HostInput) -> Result<HostPublicView> {
        let mut guard = self.hosts.write().await;
        let now = Utc::now().timestamp();
        let existing_idx = input
            .id
            .as_deref()
            .and_then(|id| guard.iter().position(|h| h.id == id));

        let record = if let Some(idx) = existing_idx {
            let mut prev = guard[idx].clone();
            prev.name = input.name.trim().to_string();
            prev.group = if input.group.trim().is_empty() {
                "Default".to_string()
            } else {
                input.group.trim().to_string()
            };
            prev.host = input.host.trim().to_string();
            prev.port = if input.port == 0 { 22 } else { input.port };
            prev.username = input.username.trim().to_string();
            prev.auth_type = input.auth_type.clone();
            if let Some(mut pw) = input.password.take() {
                if !pw.is_empty() {
                    prev.password = Some(self.vault.encrypt(&pw)?);
                }
                pw.zeroize();
            }
            if let Some(kp) = input.private_key_path.take() {
                prev.private_key_path = if kp.trim().is_empty() { None } else { Some(kp) };
            }
            if let Some(mut pem) = input.private_key_pem.take() {
                if !pem.is_empty() {
                    prev.private_key_pem = Some(self.vault.encrypt(&pem)?);
                }
                pem.zeroize();
            }
            if let Some(mut pp) = input.passphrase.take() {
                if !pp.is_empty() {
                    prev.passphrase = Some(self.vault.encrypt(&pp)?);
                }
                pp.zeroize();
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
                port: if input.port == 0 { 22 } else { input.port },
                username: input.username.trim().to_string(),
                auth_type: input.auth_type.clone(),
                password: enc_pw,
                private_key_path: input.private_key_path.take().filter(|s| !s.trim().is_empty()),
                private_key_pem: enc_pem,
                passphrase: enc_pp,
                jump_host_id: input.jump_host_id.take().filter(|s| !s.trim().is_empty()),
                color_tag: input
                    .color_tag
                    .take()
                    .unwrap_or_else(|| "#38BDF8".to_string()),
                tags: input.tags.take().unwrap_or_default(),
                keepalive_sec: input.keepalive_sec.unwrap_or(15),
                notes: input.notes.take(),
                created_at: now,
                last_connected_at: None,
            };
            guard.push(new_host.clone());
            new_host
        };

        save_json(&self.data_dir.join("hosts.json"), &*guard)?;
        Ok(HostPublicView::from(&record))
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

    pub async fn get_settings(&self) -> AppSettings {
        self.settings.read().await.clone()
    }

    pub async fn save_settings(&self, settings: AppSettings) -> Result<AppSettings> {
        let mut guard = self.settings.write().await;
        *guard = settings.clone();
        save_json(&self.data_dir.join("settings.json"), &*guard)?;
        Ok(settings)
    }

    pub async fn list_known_hosts(&self) -> Vec<KnownHostRecord> {
        let mut guard = self.known_hosts.read().await.clone();
        guard.sort_by(|a, b| b.trusted_at.cmp(&a.trusted_at));
        guard
    }

    pub async fn remove_known_host(&self, host: &str, port: u16) -> Result<()> {
        let mut guard = self.known_hosts.write().await;
        let before = guard.len();
        guard.retain(|k| !(k.host == host && k.port == port));
        if guard.len() != before {
            save_json(&self.data_dir.join("known_hosts.json"), &*guard)?;
        }
        Ok(())
    }

    pub async fn find_known_host(&self, host: &str, port: u16) -> Option<KnownHostRecord> {
        let guard = self.known_hosts.read().await;
        guard
            .iter()
            .find(|k| k.host == host && k.port == port)
            .cloned()
    }

    pub async fn save_known_host(
        &self,
        host: String,
        port: u16,
        algorithm: String,
        fingerprint: String,
    ) -> Result<()> {
        let mut guard = self.known_hosts.write().await;
        let rec = KnownHostRecord {
            host: host.clone(),
            port,
            algorithm,
            fingerprint,
            trusted_at: Utc::now().timestamp(),
        };
        if let Some(pos) = guard.iter().position(|k| k.host == host && k.port == port) {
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
            }
        })
        .collect()
}

fn expand_tilde(path: &str) -> String {
    if let Some(rest) = path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest).to_string_lossy().to_string();
        }
    }
    path.to_string()
}

pub fn list_local_dir(dir_path: Option<&str>) -> Result<(String, Vec<LocalFsEntry>)> {
    let target = match dir_path {
        Some(p) if !p.trim().is_empty() && p != "~" => PathBuf::from(p),
        _ => dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")),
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

fn strip_win_verbatim(p: &str) -> String {
    p.strip_prefix(r"\\?\").unwrap_or(p).to_string()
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
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .with_context(|| format!("failed creating temp file {}", tmp_path.display()))?;
        #[cfg(unix)]
        if restrict_permissions {
            use std::os::unix::fs::PermissionsExt;
            let _ = file.set_permissions(fs::Permissions::from_mode(0o600));
        }
        #[cfg(not(unix))]
        let _ = restrict_permissions;

        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp_path, path)
            .with_context(|| format!("failed renaming {} -> {}", tmp_path.display(), path.display()))?;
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
            })
            .await
            .unwrap();

        assert!(view.has_password);
        let raw_disk = fs::read_to_string(dir.join("hosts.json")).unwrap();
        assert!(!raw_disk.contains("my_secret_pw"));
        assert!(raw_disk.contains("enc:v1:"));

        let dec = mgr.get_host_decrypted(&view.id).await.unwrap();
        assert_eq!(dec.password.as_deref(), Some("my_secret_pw"));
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
}
