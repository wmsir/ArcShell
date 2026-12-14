pub mod account;
pub mod ai;
pub mod batch;
pub mod bridge_runtime;
pub mod crypto;
pub mod diagnostics;
pub mod encoding;
pub mod fleet_telemetry;
pub mod flow;
pub mod keygen;
pub mod license;
pub mod mcp;
pub mod mcp_http;
pub mod mcp_policy;
pub mod models;
pub mod ops;
pub mod recorder;
pub mod serial;
pub mod sftp;
pub mod ssh;
pub mod storage;
pub mod sync;
pub mod telemetry;
pub mod telnet;
pub mod trigger;
pub mod tunnel;
pub mod zmodem;

use crate::batch::BatchProgressCallback;
use crate::models::{
    AiChatRequest, AiChatResponse, BatchExecRequest, BatchExecSummary, CloudSyncResult,
    ConnectResult, CreateTunnelRequest, CrontabJob, DockerContainerInfo, GenerateKeyRequest,
    HostConfig, HostProbeResult, HostProtocol, RemoteSearchMatch, ServerMetrics, SshKeyInfo,
    SystemdServiceInfo,
};
use crate::recorder::SessionRecorderManager;
use crate::serial::SerialManager;
use crate::sftp::SftpManager;
use crate::ssh::{HostKeyPromptCallback, SshManager, TerminalCloseCallback, TerminalDataCallback};
use crate::storage::StorageManager;
use crate::telemetry::{parse_telemetry_output, telemetry_probe_command, NetSnapshot};
use crate::telnet::TelnetManager;
use crate::trigger::TriggerRuntime;
use crate::tunnel::TunnelManager;
use anyhow::{anyhow, Result};
use chrono::Utc;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::Arc;
use tokio::sync::Mutex;

pub struct ArcShellCore {
    pub storage: Arc<StorageManager>,
    pub ssh: Arc<SshManager>,
    pub telnet: Arc<TelnetManager>,
    pub serial: Arc<SerialManager>,
    pub sftp: Arc<SftpManager>,
    pub tunnels: Arc<TunnelManager>,
    pub recorder: Arc<SessionRecorderManager>,
    pub triggers: Arc<TriggerRuntime>,
    net_snapshots: Arc<Mutex<HashMap<String, NetSnapshot>>>,
    vault_locked: AtomicBool,
    last_activity_ms: AtomicI64,
}

impl ArcShellCore {
    pub fn new(data_dir: PathBuf) -> Result<Self> {
        log::info!("Initializing ArcShellCore storage");
        let storage = Arc::new(StorageManager::init(data_dir)?);
        let initial_locked = storage.has_app_lock_pin_sync();
        let ssh = Arc::new(SshManager::new(storage.clone()));
        let telnet = Arc::new(TelnetManager::new());
        let serial = Arc::new(SerialManager::new());
        let sftp = Arc::new(SftpManager::new(ssh.clone(), storage.clone()));
        let tunnels = Arc::new(TunnelManager::new(ssh.clone()));
        let recorder = Arc::new(SessionRecorderManager::new(storage.data_dir()));
        let triggers = TriggerRuntime::new();
        Ok(Self {
            storage,
            ssh,
            telnet,
            serial,
            sftp,
            tunnels,
            recorder,
            triggers,
            net_snapshots: Arc::new(Mutex::new(HashMap::new())),
            vault_locked: AtomicBool::new(initial_locked),
            last_activity_ms: AtomicI64::new(Utc::now().timestamp_millis()),
        })
    }

    pub fn touch_activity(&self) {
        self.last_activity_ms
            .store(Utc::now().timestamp_millis(), Ordering::Relaxed);
    }

    pub fn lock_vault(&self) {
        if self.storage.has_app_lock_pin_sync() {
            self.vault_locked.store(true, Ordering::SeqCst);
        }
    }

    pub fn force_unlock_if_no_pin(&self) {
        if !self.storage.has_app_lock_pin_sync() {
            self.vault_locked.store(false, Ordering::SeqCst);
        }
        self.touch_activity();
    }

    pub async fn is_vault_locked(&self) -> bool {
        if self.vault_locked.load(Ordering::SeqCst) {
            return true;
        }
        let settings = self.storage.get_settings().await;
        if settings.app_lock_pin_hash.is_some() && settings.vault_lock_timeout_min > 0 {
            let now = Utc::now().timestamp_millis();
            let last = self.last_activity_ms.load(Ordering::Relaxed);
            let timeout_ms = i64::from(settings.vault_lock_timeout_min).saturating_mul(60_000);
            if now.saturating_sub(last) >= timeout_ms {
                self.vault_locked.store(true, Ordering::SeqCst);
                return true;
            }
        }
        false
    }

    pub async fn unlock_vault(&self, pin: &str) -> bool {
        let ok = self.storage.verify_app_lock_pin(pin).await;
        if ok {
            self.vault_locked.store(false, Ordering::SeqCst);
            self.touch_activity();
        }
        ok
    }

    pub async fn ensure_vault_unlocked(&self) -> Result<()> {
        if self.is_vault_locked().await {
            return Err(anyhow!(
                "VAULT_LOCKED: ArcShell vault is locked; unlock with PIN first"
            ));
        }
        self.touch_activity();
        Ok(())
    }

    pub async fn connect_saved_host(
        &self,
        host_id: &str,
        on_host_key_prompt: Option<HostKeyPromptCallback>,
    ) -> Result<ConnectResult> {
        let host = self.storage.get_host_decrypted(host_id).await?;
        let res = self.connect_config(&host, on_host_key_prompt).await?;
        let _ = self.storage.mark_host_connected(host_id).await;
        Ok(res)
    }

    pub async fn connect_config(
        &self,
        host: &HostConfig,
        on_host_key_prompt: Option<HostKeyPromptCallback>,
    ) -> Result<ConnectResult> {
        log::info!(
            "Connecting session (protocol={:?}, port={}, jump={})",
            host.protocol,
            host.port,
            host.jump_host_id.is_some()
        );
        let res = match host.protocol {
            HostProtocol::Telnet => self.telnet.connect_config(host).await,
            HostProtocol::Serial => self.serial.connect_config(host).await,
            HostProtocol::Ssh => self.ssh.connect_config(host, on_host_key_prompt).await,
        };
        if let Ok(ref conn) = res {
            self.triggers.register_session(&conn.session_id, host);
            if host.protocol == HostProtocol::Ssh && !host.auto_tunnels.is_empty() {
                for spec in host.auto_tunnels.iter().filter(|t| t.enabled) {
                    let req = CreateTunnelRequest {
                        session_id: conn.session_id.clone(),
                        name: spec.name.clone(),
                        kind: spec.kind.clone(),
                        local_host: spec.local_host.clone(),
                        local_port: spec.local_port,
                        remote_host: spec.remote_host.clone(),
                        remote_port: spec.remote_port,
                    };
                    if let Err(err) = self.tunnels.create_tunnel(req, None).await {
                        log::warn!(
                            "Auto-tunnel '{}' failed on session {}: {err:#}",
                            spec.name.as_deref().unwrap_or("unnamed"),
                            conn.session_id
                        );
                    }
                }
            }
        }
        if let Err(ref err) = res {
            log::warn!("Session connect failed (protocol={:?}): {err:#}", host.protocol);
        }
        res
    }

    pub async fn open_shell(
        &self,
        session_id: &str,
        pane_id: &str,
        cols: u32,
        rows: u32,
        on_data: TerminalDataCallback,
        on_close: TerminalCloseCallback,
    ) -> Result<()> {
        let settings = self.storage.get_settings().await;
        if settings.auto_record_sessions {
            let title = self
                .ssh
                .get_session(session_id)
                .await
                .map(|s| s.host_label.clone())
                .unwrap_or_else(|_| session_id.to_string());
            let _ = self.recorder.start_recording(pane_id, &title, cols, rows);
        }

        let has_triggers = self.triggers.attach_pane(session_id, pane_id);
        let rec_data = self.recorder.clone();
        let triggers_data = self.triggers.clone();
        let ssh_ref = self.ssh.clone();
        let telnet_ref = self.telnet.clone();
        let serial_ref = self.serial.clone();
        let wrapped_data: TerminalDataCallback = Arc::new(move |pid, bytes| {
            rec_data.record_output(&pid, &bytes);
            if has_triggers {
                let payloads = triggers_data.process_output(&pid, &bytes);
                if !payloads.is_empty() {
                    let pid_send = pid.clone();
                    let ssh_w = ssh_ref.clone();
                    let telnet_w = telnet_ref.clone();
                    let serial_w = serial_ref.clone();
                    tokio::spawn(async move {
                        for p in payloads {
                            let raw = p.as_bytes();
                            if telnet_w.has_pane(&pid_send).await {
                                let _ = telnet_w.write_shell(&pid_send, raw).await;
                            } else if serial_w.has_pane(&pid_send).await {
                                let _ = serial_w.write_shell(&pid_send, raw).await;
                            } else {
                                let _ = ssh_w.write_shell(&pid_send, raw).await;
                            }
                        }
                    });
                }
            }
            on_data(pid, bytes);
        });
        let rec_close = self.recorder.clone();
        let triggers_close = self.triggers.clone();
        let wrapped_close: TerminalCloseCallback = Arc::new(move |pid, reason| {
            rec_close.stop_recording(&pid);
            triggers_close.detach_pane(&pid);
            on_close(pid, reason);
        });

        if self.telnet.has_session(session_id).await {
            self.telnet
                .open_shell(session_id, pane_id, cols, rows, wrapped_data, wrapped_close)
                .await
        } else if self.serial.has_session(session_id).await {
            self.serial
                .open_shell(session_id, pane_id, wrapped_data, wrapped_close)
                .await
        } else {
            self.ssh
                .open_shell(session_id, pane_id, cols, rows, wrapped_data, wrapped_close)
                .await
        }
    }

    pub async fn write_shell(&self, pane_id: &str, data: &[u8]) -> Result<()> {
        if self.telnet.has_pane(pane_id).await {
            self.telnet.write_shell(pane_id, data).await
        } else if self.serial.has_pane(pane_id).await {
            self.serial.write_shell(pane_id, data).await
        } else {
            self.ssh.write_shell(pane_id, data).await
        }
    }

    pub async fn write_shell_encoded(
        &self,
        pane_id: &str,
        text: &str,
        encoding: Option<&str>,
    ) -> Result<()> {
        self.recorder.record_input(pane_id, text);
        let bytes = encoding::encode_text_for_terminal(text, encoding);
        self.write_shell(pane_id, &bytes).await
    }

    pub async fn zmodem_send_file(&self, pane_id: &str, local_path: &str) -> Result<(String, u64)> {
        let path = PathBuf::from(local_path);
        let (file_name, file_size, wire) = tokio::task::spawn_blocking(move || {
            zmodem::build_zmodem_file_stream(&path)
        })
        .await
        .map_err(|e| anyhow::anyhow!("ZMODEM encode task failed: {e}"))??;
        for chunk in wire.chunks(8192) {
            self.write_shell(pane_id, chunk).await?;
        }
        Ok((file_name, file_size))
    }

    pub async fn zmodem_abort(&self, pane_id: &str) -> Result<()> {
        self.write_shell(pane_id, zmodem::ZMODEM_ABORT_SEQ).await
    }

    pub async fn resize_shell(&self, pane_id: &str, cols: u32, rows: u32) -> Result<()> {
        self.recorder.record_resize(pane_id, cols, rows);
        if self.telnet.has_pane(pane_id).await {
            self.telnet.resize_shell(pane_id, cols, rows).await
        } else if self.serial.has_pane(pane_id).await {
            Ok(())
        } else {
            self.ssh.resize_shell(pane_id, cols, rows).await
        }
    }

    pub async fn close_shell(&self, pane_id: &str) -> Result<()> {
        if self.telnet.has_pane(pane_id).await {
            self.telnet.close_shell(pane_id).await
        } else if self.serial.has_pane(pane_id).await {
            self.serial.close_shell(pane_id).await
        } else {
            self.ssh.close_shell(pane_id).await
        }
    }

    pub fn list_ssh_keys(&self) -> Result<Vec<SshKeyInfo>> {
        keygen::list_ssh_keys(self.storage.data_dir())
    }

    pub fn generate_ssh_key(&self, req: GenerateKeyRequest) -> Result<SshKeyInfo> {
        keygen::generate_ssh_key(self.storage.data_dir(), req)
    }

    pub fn delete_ssh_key(&self, path: &str) -> Result<()> {
        keygen::delete_ssh_key(self.storage.data_dir(), path)
    }

    pub async fn deploy_ssh_key(&self, session_id: &str, public_key: &str) -> Result<()> {
        keygen::deploy_ssh_key(&self.ssh, session_id, public_key).await
    }

    pub async fn poll_telemetry(&self, session_id: &str) -> Result<ServerMetrics> {
        let exec_res = self
            .ssh
            .exec_command(session_id, telemetry_probe_command())
            .await?;
        let now_ms = Utc::now().timestamp_millis();
        let prev = {
            let guard = self.net_snapshots.lock().await;
            guard.get(session_id).cloned()
        };
        let (metrics, next_snap) = parse_telemetry_output(
            session_id,
            &exec_res.stdout,
            prev.as_ref(),
            now_ms,
            exec_res.rtt_ms,
        );
        self.net_snapshots
            .lock()
            .await
            .insert(session_id.to_string(), next_snap);
        Ok(metrics)
    }

    pub async fn clear_telemetry_state(&self, session_id: &str) {
        self.net_snapshots.lock().await.remove(session_id);
        self.triggers.remove_session(session_id);
    }

    pub async fn ai_chat(&self, req: AiChatRequest) -> Result<AiChatResponse> {
        self.ai_chat_stream(req, None).await
    }

    pub async fn ai_chat_stream(
        &self,
        req: AiChatRequest,
        on_chunk: Option<ai::AiStreamCallback>,
    ) -> Result<AiChatResponse> {
        let settings = self.storage.get_settings().await;
        let key = self.storage.get_ai_api_key_decrypted().await?;
        ai::run_ai_chat_with_stream(&settings.ai, key.as_deref().map(|s| s.as_str()), req, on_chunk)
            .await
    }

    pub async fn batch_exec(
        &self,
        req: BatchExecRequest,
        on_host_key_prompt: Option<HostKeyPromptCallback>,
        on_progress: Option<BatchProgressCallback>,
    ) -> Result<BatchExecSummary> {
        batch::run_batch_exec(
            self.storage.clone(),
            self.ssh.clone(),
            req,
            on_host_key_prompt,
            on_progress,
        )
        .await
    }

    pub async fn probe_hosts_tcp(
        &self,
        host_ids: Option<Vec<String>>,
        timeout_ms: u64,
    ) -> Result<Vec<HostProbeResult>> {
        batch::probe_hosts_tcp(self.storage.clone(), host_ids, timeout_ms).await
    }

    pub async fn list_docker_containers(&self, session_id: &str) -> Result<Vec<DockerContainerInfo>> {
        ops::list_docker_containers(&self.ssh, session_id).await
    }

    pub async fn docker_container_action(
        &self,
        session_id: &str,
        container_id: &str,
        action: &str,
    ) -> Result<String> {
        ops::docker_container_action(&self.ssh, session_id, container_id, action).await
    }

    pub async fn list_systemd_services(&self, session_id: &str) -> Result<Vec<SystemdServiceInfo>> {
        ops::list_systemd_services(&self.ssh, session_id).await
    }

    pub async fn systemd_service_action(
        &self,
        session_id: &str,
        unit: &str,
        action: &str,
    ) -> Result<String> {
        ops::systemd_service_action(&self.ssh, session_id, unit, action).await
    }

    pub async fn sftp_search_remote(
        &self,
        session_id: &str,
        base_dir: &str,
        query: &str,
        search_content: bool,
        max_results: usize,
    ) -> Result<Vec<RemoteSearchMatch>> {
        ops::search_remote_files(&self.ssh, session_id, base_dir, query, search_content, max_results)
            .await
    }

    pub async fn list_crontab_jobs(&self, session_id: &str) -> Result<Vec<CrontabJob>> {
        ops::list_crontab_jobs(&self.ssh, session_id).await
    }

    pub async fn save_crontab_jobs(
        &self,
        session_id: &str,
        jobs: &[CrontabJob],
    ) -> Result<Vec<CrontabJob>> {
        ops::save_crontab_jobs(&self.ssh, session_id, jobs).await
    }

    pub async fn cloud_sync_test(&self) -> Result<CloudSyncResult> {
        sync::cloud_sync_test(self.storage.clone()).await
    }

    pub async fn cloud_sync_push(&self) -> Result<CloudSyncResult> {
        sync::cloud_sync_push(self.storage.clone()).await
    }

    pub async fn cloud_sync_pull(&self, merge: bool) -> Result<CloudSyncResult> {
        sync::cloud_sync_pull(self.storage.clone(), merge).await
    }

    pub async fn disconnect_session(&self, session_id: &str) -> Result<()> {
        self.triggers.remove_session(session_id);
        if self.telnet.has_session(session_id).await {
            return self.telnet.disconnect_session(session_id).await;
        }
        if self.serial.has_session(session_id).await {
            return self.serial.disconnect_session(session_id).await;
        }
        self.sftp.cancel_session_transfers(session_id).await;
        self.clear_telemetry_state(session_id).await;
        self.tunnels.stop_session_tunnels(session_id).await;
        self.ssh.disconnect_session(session_id).await
    }

    pub async fn active_session_count(&self) -> usize {
        self.ssh.list_active_sessions().await.len()
            + self.telnet.active_session_count().await
            + self.serial.active_session_count().await
    }

    pub async fn shutdown_all(&self) {
        let ssh_ids: Vec<String> = self
            .ssh
            .list_active_sessions()
            .await
            .into_iter()
            .map(|s| s.session_id)
            .collect();
        for sid in ssh_ids {
            let _ = self.disconnect_session(&sid).await;
        }
        self.telnet.disconnect_all().await;
        self.serial.disconnect_all().await;
        self.recorder.flush_all();
    }
}
