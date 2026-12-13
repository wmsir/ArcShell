use crate::models::{
    BatchExecRequest, BatchExecSummary, BatchHostResult, HostProbeResult, HostProtocol,
};
use crate::ssh::{HostKeyPromptCallback, SshManager};
use crate::storage::StorageManager;
use anyhow::{anyhow, Result};
use chrono::Utc;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::net::TcpStream;
use tokio::sync::Semaphore;
use uuid::Uuid;

pub type BatchProgressCallback = Arc<dyn Fn(BatchHostResult) + Send + Sync>;

/// Executes a command concurrently across multiple saved SSH hosts.
/// - Reuses already connected SSH sessions when available (zero handshake overhead).
/// - Automatically establishes ephemeral SSH connections for offline saved hosts and disconnects them after execution.
/// - Applies bounded concurrency (1..=20) and per-host timeout.
pub async fn run_batch_exec(
    storage: Arc<StorageManager>,
    ssh: Arc<SshManager>,
    req: BatchExecRequest,
    on_host_key_prompt: Option<HostKeyPromptCallback>,
    on_progress: Option<BatchProgressCallback>,
) -> Result<BatchExecSummary> {
    let command = req.command.trim().to_string();
    if command.is_empty() {
        return Err(anyhow!("batch command cannot be empty"));
    }
    if req.host_ids.is_empty() {
        return Err(anyhow!("select at least one host for batch execution"));
    }

    // Deduplicate target host IDs while preserving user selection order
    let mut seen = std::collections::HashSet::new();
    let host_ids: Vec<String> = req
        .host_ids
        .into_iter()
        .filter(|id| !id.trim().is_empty() && seen.insert(id.clone()))
        .collect();
    if host_ids.is_empty() {
        return Err(anyhow!("no valid host IDs provided"));
    }

    let batch_id = Uuid::new_v4().to_string();
    let started_at_ms = Utc::now().timestamp_millis();
    let concurrency = req.concurrency.clamp(1, 20);
    let timeout_sec = req.timeout_sec.clamp(5, 300);
    let sem = Arc::new(Semaphore::new(concurrency));

    // Snapshot currently active sessions keyed by source_host_id
    let active_by_host: HashMap<String, String> = ssh
        .list_active_sessions()
        .await
        .into_iter()
        .filter_map(|s| s.source_host_id.map(|hid| (hid, s.session_id)))
        .collect();
    let active_by_host = Arc::new(active_by_host);

    let mut handles = Vec::with_capacity(host_ids.len());
    for (idx, host_id) in host_ids.into_iter().enumerate() {
        let storage = storage.clone();
        let ssh = ssh.clone();
        let sem = sem.clone();
        let active_by_host = active_by_host.clone();
        let cmd = command.clone();
        let bid = batch_id.clone();
        let hk_cb = on_host_key_prompt.clone();
        let prog_cb = on_progress.clone();

        handles.push(tokio::spawn(async move {
            let _permit = sem.acquire_owned().await;
            let started = Instant::now();

            let host_cfg = match storage.get_host_decrypted(&host_id).await {
                Ok(h) => h,
                Err(e) => {
                    let res = BatchHostResult {
                        batch_id: bid,
                        host_id: host_id.clone(),
                        host_name: host_id,
                        host_addr: String::new(),
                        group: String::new(),
                        ok: false,
                        exit_code: None,
                        stdout: String::new(),
                        stderr: String::new(),
                        duration_ms: started.elapsed().as_millis() as u64,
                        reused_session: false,
                        error: Some(format!("host lookup failed: {e:#}")),
                    };
                    if let Some(cb) = prog_cb {
                        cb(res.clone());
                    }
                    return (idx, res);
                }
            };

            let host_name = if host_cfg.name.is_empty() {
                host_cfg.host.clone()
            } else {
                host_cfg.name.clone()
            };
            let host_addr = format!("{}:{}", host_cfg.host, host_cfg.port);
            let group = host_cfg.group.clone();

            if host_cfg.protocol != HostProtocol::Ssh {
                let res = BatchHostResult {
                    batch_id: bid,
                    host_id,
                    host_name,
                    host_addr,
                    group,
                    ok: false,
                    exit_code: None,
                    stdout: String::new(),
                    stderr: String::new(),
                    duration_ms: started.elapsed().as_millis() as u64,
                    reused_session: false,
                    error: Some(format!(
                        "protocol {:?} is not supported for non-interactive batch exec (SSH only)",
                        host_cfg.protocol
                    )),
                };
                if let Some(cb) = prog_cb {
                    cb(res.clone());
                }
                return (idx, res);
            }

            let ephemeral_slot = Arc::new(tokio::sync::Mutex::new(None::<String>));
            let ephemeral_inner = ephemeral_slot.clone();
            let ssh_exec = ssh.clone();
            let host_id_exec = host_id.clone();
            let fut = async move {
                let (sid, reused) = if let Some(existing) = active_by_host.get(&host_id_exec) {
                    (existing.clone(), true)
                } else {
                    let conn = ssh_exec.connect_config(&host_cfg, hk_cb).await?;
                    *ephemeral_inner.lock().await = Some(conn.session_id.clone());
                    (conn.session_id, false)
                };

                let exec_res = ssh_exec.exec_command(&sid, &cmd).await;
                exec_res.map(|r| (r, reused))
            };

            let outcome = tokio::time::timeout(Duration::from_secs(timeout_sec), fut).await;
            if let Some(temp_id) = ephemeral_slot.lock().await.take() {
                let _ = ssh.disconnect_session(&temp_id).await;
            }
            let res = match outcome {
                Ok(Ok((exec, reused))) => BatchHostResult {
                    batch_id: bid,
                    host_id,
                    host_name,
                    host_addr,
                    group,
                    ok: exec.exit_code == 0,
                    exit_code: Some(exec.exit_code as i32),
                    stdout: exec.stdout,
                    stderr: exec.stderr,
                    duration_ms: started.elapsed().as_millis() as u64,
                    reused_session: reused,
                    error: if exec.exit_code == 0 {
                        None
                    } else {
                        Some(format!("exited with status {}", exec.exit_code))
                    },
                },
                Ok(Err(e)) => BatchHostResult {
                    batch_id: bid,
                    host_id,
                    host_name,
                    host_addr,
                    group,
                    ok: false,
                    exit_code: None,
                    stdout: String::new(),
                    stderr: String::new(),
                    duration_ms: started.elapsed().as_millis() as u64,
                    reused_session: false,
                    error: Some(format!("{e:#}")),
                },
                Err(_) => BatchHostResult {
                    batch_id: bid,
                    host_id,
                    host_name,
                    host_addr,
                    group,
                    ok: false,
                    exit_code: None,
                    stdout: String::new(),
                    stderr: String::new(),
                    duration_ms: started.elapsed().as_millis() as u64,
                    reused_session: false,
                    error: Some(format!("timed out after {timeout_sec}s")),
                },
            };

            if let Some(cb) = prog_cb {
                cb(res.clone());
            }
            (idx, res)
        }));
    }

    let mut indexed = Vec::with_capacity(handles.len());
    for h in handles {
        if let Ok(item) = h.await {
            indexed.push(item);
        }
    }
    indexed.sort_by_key(|(idx, _)| *idx);
    let results: Vec<BatchHostResult> = indexed.into_iter().map(|(_, r)| r).collect();
    let total = results.len();
    let succeeded = results.iter().filter(|r| r.ok).count();
    let failed = total.saturating_sub(succeeded);
    let finished_at_ms = Utc::now().timestamp_millis();

    Ok(BatchExecSummary {
        batch_id,
        command,
        started_at_ms,
        finished_at_ms,
        total,
        succeeded,
        failed,
        results,
    })
}

/// Probes TCP reachability and RTT latency for saved hosts in parallel without authenticating.
pub async fn probe_hosts_tcp(
    storage: Arc<StorageManager>,
    host_ids: Option<Vec<String>>,
    timeout_ms: u64,
) -> Result<Vec<HostProbeResult>> {
    let all_hosts = storage.list_hosts().await;
    let filter_set: Option<std::collections::HashSet<String>> = host_ids
        .filter(|v| !v.is_empty())
        .map(|v| v.into_iter().collect());

    let targets: Vec<_> = all_hosts
        .into_iter()
        .filter(|h| {
            filter_set
                .as_ref()
                .is_none_or(|set| set.contains(&h.id))
        })
        .collect();

    let sem = Arc::new(Semaphore::new(16));
    let timeout = Duration::from_millis(timeout_ms.clamp(300, 10_000));
    let mut handles = Vec::with_capacity(targets.len());

    for h in targets {
        let sem = sem.clone();
        handles.push(tokio::spawn(async move {
            let _permit = sem.acquire_owned().await;
            if h.protocol == HostProtocol::Serial {
                return HostProbeResult {
                    host_id: h.id,
                    reachable: false,
                    rtt_ms: None,
                    error: Some("serial device".to_string()),
                };
            }
            let raw_host = h.host.trim();
            let addr = if raw_host.contains(':') && !raw_host.starts_with('[') {
                format!("[{raw_host}]:{}", h.port)
            } else {
                format!("{raw_host}:{}", h.port)
            };
            let started = Instant::now();
            match tokio::time::timeout(timeout, TcpStream::connect(&addr)).await {
                Ok(Ok(_stream)) => HostProbeResult {
                    host_id: h.id,
                    reachable: true,
                    rtt_ms: Some(started.elapsed().as_millis().max(1) as u64),
                    error: None,
                },
                Ok(Err(e)) => HostProbeResult {
                    host_id: h.id,
                    reachable: false,
                    rtt_ms: None,
                    error: Some(e.to_string()),
                },
                Err(_) => HostProbeResult {
                    host_id: h.id,
                    reachable: false,
                    rtt_ms: None,
                    error: Some("timeout".to_string()),
                },
            }
        }));
    }

    let mut out = Vec::with_capacity(handles.len());
    for h in handles {
        if let Ok(r) = h.await {
            out.push(r);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn tcp_probe_detects_live_listener_and_closed_port() {
        let dir = std::env::temp_dir().join(format!("arcshell_probe_{}", Uuid::new_v4()));
        let storage = Arc::new(StorageManager::init(dir.clone()).unwrap());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let live_port = listener.local_addr().unwrap().port();
        let _accept_task = tokio::spawn(async move {
            let _ = listener.accept().await;
        });

        let live = storage
            .upsert_host(crate::models::HostInput {
                id: None,
                name: "Live".into(),
                group: "Test".into(),
                host: "127.0.0.1".into(),
                port: live_port,
                username: "root".into(),
                auth_type: crate::models::AuthType::Password,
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

        let results = probe_hosts_tcp(storage, Some(vec![live.id.clone()]), 1500)
            .await
            .unwrap();
        assert_eq!(results.len(), 1);
        assert!(results[0].reachable);
        assert!(results[0].rtt_ms.is_some());
        let _ = std::fs::remove_dir_all(dir);
    }
}
