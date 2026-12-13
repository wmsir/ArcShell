use crate::models::{CloudSyncResult, ConfigBundleExportOptions};
use crate::storage::StorageManager;
use anyhow::{anyhow, Context, Result};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Once};
use std::time::Duration;

static INIT_SYNC_RUSTLS_RING: Once = Once::new();

#[allow(deprecated)]
fn ensure_ring_provider() {
    INIT_SYNC_RUSTLS_RING.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

fn build_sync_client() -> Result<reqwest::Client> {
    ensure_ring_provider();
    reqwest::Client::builder()
        .timeout(Duration::from_secs(45))
        .connect_timeout(Duration::from_secs(12))
        .user_agent("ArcShell-CloudSync/0.7")
        .build()
        .context("failed initializing Cloud Sync HTTP client")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CloudSyncEnvelope {
    format: String,
    version: u32,
    revision: u64,
    updated_at: i64,
    device: String,
    e2ee_kdf: String,
    bundle: String,
}

/// Resolves the final remote object URL from an endpoint directory or direct file URL.
pub fn build_remote_file_url(endpoint_url: &str, remote_file_name: &str) -> Result<String> {
    let clean_ep = endpoint_url.trim();
    if clean_ep.is_empty() {
        return Err(anyhow!("请先填写 WebDAV 或自定义云同步端点地址 (Endpoint URL)"));
    }
    if !(clean_ep.starts_with("https://") || clean_ep.starts_with("http://")) {
        return Err(anyhow!("云同步端点必须以 https:// 或 http:// 开头"));
    }
    let fname = remote_file_name.trim().trim_start_matches('/');
    let safe_fname = if fname.is_empty() || fname.contains("..") {
        "arcshell-vault-e2ee.json"
    } else {
        fname
    };
    if clean_ep.ends_with(".json") {
        Ok(clean_ep.to_string())
    } else {
        Ok(format!("{}/{}", clean_ep.trim_end_matches('/'), safe_fname))
    }
}

fn apply_auth(
    req: reqwest::RequestBuilder,
    username: &str,
    password: Option<&str>,
) -> reqwest::RequestBuilder {
    let user = username.trim();
    let pass = password.map(str::trim).unwrap_or("");
    if !user.is_empty() {
        req.basic_auth(user, Some(pass))
    } else if !pass.is_empty() {
        req.bearer_auth(pass)
    } else {
        req
    }
}

/// Tests connectivity and credentials against a WebDAV / HTTP cloud sync endpoint.
pub async fn cloud_sync_test(storage: Arc<StorageManager>) -> Result<CloudSyncResult> {
    let settings = storage.get_settings().await;
    let cfg = settings.cloud_sync;
    let remote_url = build_remote_file_url(&cfg.endpoint_url, &cfg.remote_file_name)?;
    let (pw, _pp) = storage.get_cloud_sync_secrets_decrypted().await?;
    let client = build_sync_client()?;

    // Probe parent directory or target file via HEAD / OPTIONS
    let probe_url = cfg.endpoint_url.trim().to_string();
    let req = apply_auth(
        client.request(reqwest::Method::OPTIONS, &probe_url),
        &cfg.username,
        pw.as_deref().map(String::as_str),
    );
    let resp = req
        .send()
        .await
        .with_context(|| format!("无法连接云同步服务器 {probe_url}"))?;
    let code = resp.status().as_u16();
    if code == 401 || code == 403 {
        return Err(anyhow!(
            "云同步鉴权失败 (HTTP {code})，请检查用户名与 WebDAV 应用密码/Token"
        ));
    }
    if code >= 500 {
        return Err(anyhow!("云同步服务端返回错误 (HTTP {code})"));
    }

    // Check if an existing vault file is already present
    let head_resp = apply_auth(
        client.head(&remote_url),
        &cfg.username,
        pw.as_deref().map(String::as_str),
    )
    .send()
    .await;
    let exists_hint = match head_resp {
        Ok(r) if r.status().is_success() => "，检测到云端已有加密同步密库，可直接拉取或推送覆盖",
        _ => "，连接正常，可随时首次推送加密密库",
    };

    Ok(CloudSyncResult {
        action: "test".to_string(),
        ok: true,
        revision: cfg.last_revision,
        hosts_count: storage.list_hosts().await.len(),
        snippets_count: storage.list_snippets().await.len(),
        known_hosts_count: storage.list_known_hosts().await.len(),
        remote_url,
        timestamp_sec: Utc::now().timestamp(),
        message: format!("云同步连通性测试通过 (HTTP {code}){exists_hint}"),
    })
}

/// Encrypts local vault & configs with Argon2id + AES-256-GCM (pwenc:v2) and uploads to WebDAV/HTTP.
pub async fn cloud_sync_push(storage: Arc<StorageManager>) -> Result<CloudSyncResult> {
    let settings = storage.get_settings().await;
    let cfg = settings.cloud_sync;
    let remote_url = build_remote_file_url(&cfg.endpoint_url, &cfg.remote_file_name)?;
    let (pw, pp) = storage.get_cloud_sync_secrets_decrypted().await?;
    let passphrase = pp
        .as_deref()
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| s.len() >= 6)
        .ok_or_else(|| {
            anyhow!("请先设置至少 6 位的端到端加密同步口令 (E2EE Passphrase)，云端仅存储密文")
        })?;

    let bundle_json = storage
        .export_config_bundle(ConfigBundleExportOptions {
            include_secrets: cfg.sync_secrets,
            encrypt_passphrase: Some(passphrase.to_string()),
            include_hosts: true,
            include_snippets: true,
            include_settings: cfg.sync_settings,
            include_known_hosts: true,
        })
        .await?;

    let next_rev = cfg.last_revision.saturating_add(1);
    let now = Utc::now().timestamp();
    let device = format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH);
    let envelope = CloudSyncEnvelope {
        format: "arcshell.cloud.sync".to_string(),
        version: 1,
        revision: next_rev,
        updated_at: now,
        device,
        e2ee_kdf: "argon2id-aes256gcm-v2".to_string(),
        bundle: bundle_json,
    };
    let payload = serde_json::to_string_pretty(&envelope)?;

    let client = build_sync_client()?;
    let resp = apply_auth(
        client
            .put(&remote_url)
            .header("Content-Type", "application/json; charset=utf-8")
            .body(payload),
        &cfg.username,
        pw.as_deref().map(String::as_str),
    )
    .send()
    .await
    .with_context(|| format!("推送加密同步密库至 {remote_url} 失败"))?;

    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        let preview: String = body.chars().take(240).collect();
        return Err(anyhow!(
            "云端拒绝写入 (HTTP {status}): {preview}"
        ));
    }

    let _ = storage.record_cloud_sync_status("push", next_rev).await;
    let hosts_count = storage.list_hosts().await.len();
    let snippets_count = storage.list_snippets().await.len();
    let known_hosts_count = storage.list_known_hosts().await.len();

    Ok(CloudSyncResult {
        action: "push".to_string(),
        ok: true,
        revision: next_rev,
        hosts_count,
        snippets_count,
        known_hosts_count,
        remote_url,
        timestamp_sec: now,
        message: format!(
            "已端到端加密推送至云端 (Rev #{next_rev} · {hosts_count} 主机 / {snippets_count} 片段)"
        ),
    })
}

/// Downloads encrypted sync envelope from WebDAV/HTTP, decrypts with local E2EE passphrase, and merges.
pub async fn cloud_sync_pull(
    storage: Arc<StorageManager>,
    merge: bool,
) -> Result<CloudSyncResult> {
    let settings = storage.get_settings().await;
    let cfg = settings.cloud_sync;
    let remote_url = build_remote_file_url(&cfg.endpoint_url, &cfg.remote_file_name)?;
    let (pw, pp) = storage.get_cloud_sync_secrets_decrypted().await?;
    let passphrase = pp
        .as_deref()
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| s.len() >= 6)
        .ok_or_else(|| anyhow!("请先输入与推送端一致的端到端加密同步口令 (E2EE Passphrase)"))?;

    let client = build_sync_client()?;
    let resp = apply_auth(
        client.get(&remote_url),
        &cfg.username,
        pw.as_deref().map(String::as_str),
    )
    .send()
    .await
    .with_context(|| format!("从 {remote_url} 拉取云同步密库失败"))?;

    if resp.status().as_u16() == 404 {
        return Err(anyhow!(
            "云端尚未找到同步文件 ({remote_url})，请先在已有配置的设备上执行一次「推送到云端」"
        ));
    }
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        return Err(anyhow!("拉取云端密库失败 (HTTP {status})"));
    }

    let body = resp.text().await.context("读取云端同步密库内容失败")?;
    let (bundle_raw, remote_rev) =
        if let Ok(env) = serde_json::from_str::<CloudSyncEnvelope>(&body) {
            if env.format != "arcshell.cloud.sync" {
                return Err(anyhow!("云端文件格式不受支持: {}", env.format));
            }
            (env.bundle, env.revision)
        } else {
            // Also accept a raw encrypted `.arcshell.json` bundle uploaded directly
            (body, cfg.last_revision.saturating_add(1))
        };

    let import_res = storage
        .import_config_bundle(&bundle_raw, Some(passphrase), merge)
        .await
        .context("解密或合并云端同步密库失败（请确认 E2EE 同步口令是否正确）")?;

    let final_rev = remote_rev.max(cfg.last_revision);
    let _ = storage.record_cloud_sync_status("pull", final_rev).await;
    let now = Utc::now().timestamp();

    Ok(CloudSyncResult {
        action: "pull".to_string(),
        ok: true,
        revision: final_rev,
        hosts_count: import_res.hosts_imported,
        snippets_count: import_res.snippets_imported,
        known_hosts_count: import_res.known_hosts_imported,
        remote_url,
        timestamp_sec: now,
        message: format!(
            "已从云端解密{} (Rev #{final_rev} · {} 主机 / {} 片段 / {} KnownHosts)",
            if merge { "合并" } else { "覆盖恢复" },
            import_res.hosts_imported,
            import_res.snippets_imported,
            import_res.known_hosts_imported
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{AuthType, HostInput, HostProtocol};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::sync::Mutex;
    use uuid::Uuid;

    #[test]
    fn normalizes_webdav_file_urls_safely() {
        assert_eq!(
            build_remote_file_url("https://dav.jianguoyun.com/dav/ArcShell/", "vault.json").unwrap(),
            "https://dav.jianguoyun.com/dav/ArcShell/vault.json"
        );
        assert_eq!(
            build_remote_file_url("https://nas.local/webdav/custom.json", "ignored.json").unwrap(),
            "https://nas.local/webdav/custom.json"
        );
        assert!(build_remote_file_url("ftp://bad.host/dav", "vault.json").is_err());
    }

    #[tokio::test]
    async fn e2ee_cloud_sync_push_and_cross_vault_pull_over_http() {
        // Minimal in-memory WebDAV/HTTP mock server on loopback
        let store: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let srv_store = store.clone();
        let server_task = tokio::spawn(async move {
            for _ in 0..4 {
                let Ok((mut sock, _)) = listener.accept().await else { break };
                let mut buf = Vec::new();
                let mut tmp = [0u8; 4096];
                let header_end;
                loop {
                    let n = sock.read(&mut tmp).await.unwrap_or(0);
                    if n == 0 {
                        header_end = buf.len();
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = pos + 4;
                        break;
                    }
                }
                let head_str = String::from_utf8_lossy(&buf[..header_end]).to_string();
                let content_len: usize = head_str
                    .lines()
                    .find_map(|l| {
                        let (k, v) = l.split_once(':')?;
                        if k.eq_ignore_ascii_case("content-length") {
                            v.trim().parse().ok()
                        } else {
                            None
                        }
                    })
                    .unwrap_or(0);
                while buf.len() < header_end + content_len {
                    let n = sock.read(&mut tmp).await.unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                }
                let method = head_str.split_whitespace().next().unwrap_or("");
                if method == "PUT" {
                    let body = String::from_utf8_lossy(&buf[header_end..header_end + content_len]).to_string();
                    *srv_store.lock().await = Some(body);
                    let _ = sock.write_all(b"HTTP/1.1 201 Created\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
                } else if method == "GET" {
                    let guard = srv_store.lock().await;
                    if let Some(ref data) = *guard {
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            data.len(),
                            data
                        );
                        let _ = sock.write_all(resp.as_bytes()).await;
                    } else {
                        let _ = sock.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
                    }
                } else {
                    let _ = sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
                }
                let _ = sock.shutdown().await;
            }
        });

        let dir_a = std::env::temp_dir().join(format!("arcshell_sync_a_{}", Uuid::new_v4()));
        let dir_b = std::env::temp_dir().join(format!("arcshell_sync_b_{}", Uuid::new_v4()));
        let mgr_a = Arc::new(StorageManager::init(dir_a.clone()).unwrap());
        let mgr_b = Arc::new(StorageManager::init(dir_b.clone()).unwrap());

        mgr_a
            .upsert_host(HostInput {
                id: None,
                name: "SyncProd".into(),
                group: "Prod".into(),
                host: "10.88.1.9".into(),
                port: 22,
                username: "ops".into(),
                auth_type: AuthType::Password,
                password: Some("UltraSecretCloudPw!".into()),
                private_key_path: None,
                private_key_pem: None,
                passphrase: None,
                totp_secret: None,
                jump_host_id: None,
                color_tag: None,
                tags: Some(vec!["prod".into()]),
                keepalive_sec: None,
                notes: None,
                protocol: HostProtocol::Ssh,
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
            })
            .await
            .unwrap();

        let mut sa = mgr_a.get_settings().await;
        sa.cloud_sync.enabled = true;
        sa.cloud_sync.endpoint_url = format!("http://127.0.0.1:{port}/dav");
        sa.cloud_sync.username = "alice".into();
        mgr_a.save_settings(sa).await.unwrap();
        mgr_a
            .set_cloud_sync_secrets(Some("dav-pass"), Some("E2eePassphrase#2026"))
            .await
            .unwrap();

        let pushed = cloud_sync_push(mgr_a.clone()).await.unwrap();
        assert!(pushed.ok);
        assert_eq!(pushed.revision, 1);

        // Verify cloud blob NEVER contains plaintext server password or IP!
        let cloud_blob = store.lock().await.clone().unwrap();
        assert!(!cloud_blob.contains("UltraSecretCloudPw!"));
        assert!(!cloud_blob.contains("10.88.1.9"));
        assert!(cloud_blob.contains("pwenc:v2:"));

        // Configure device B with a completely different Vault key and pull
        let mut sb = mgr_b.get_settings().await;
        sb.cloud_sync.enabled = true;
        sb.cloud_sync.endpoint_url = format!("http://127.0.0.1:{port}/dav");
        sb.cloud_sync.username = "alice".into();
        mgr_b.save_settings(sb).await.unwrap();
        mgr_b
            .set_cloud_sync_secrets(Some("dav-pass"), Some("E2eePassphrase#2026"))
            .await
            .unwrap();

        let pulled = cloud_sync_pull(mgr_b.clone(), true).await.unwrap();
        assert!(pulled.ok);
        assert_eq!(pulled.hosts_count, 1);
        let hosts_b = mgr_b.list_hosts().await;
        let synced = hosts_b.iter().find(|h| h.name == "SyncProd").unwrap();
        let dec = mgr_b.get_host_decrypted(&synced.id).await.unwrap();
        assert_eq!(dec.password.as_deref(), Some("UltraSecretCloudPw!"));

        server_task.abort();
        let _ = std::fs::remove_dir_all(dir_a);
        let _ = std::fs::remove_dir_all(dir_b);
    }
}
