use crate::models::{AuthType, ConnectResult, ExecResult, HostConfig, HostKeyPromptEvent};
use crate::storage::StorageManager;
use anyhow::{anyhow, Context, Result};
use base64::{engine::general_purpose::STANDARD_NO_PAD as B64_NOPAD, Engine};
use russh::client::{self, AuthResult, KeyboardInteractiveAuthResponse, Msg};
use russh::keys::{decode_secret_key, load_secret_key, PrivateKeyWithHashAlg, PublicKeyBase64, PublicKeyOrCertificate};
use russh::{ChannelMsg, ChannelWriteHalf, Disconnect};
use russh_sftp::client::SftpSession;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{oneshot, Mutex, RwLock};
use uuid::Uuid;
use zeroize::Zeroize;

const TERMINAL_COALESCE_BYTES: usize = 16 * 1024;
const TERMINAL_COALESCE_MS: u64 = 12;

pub type TerminalDataCallback = Arc<dyn Fn(String, Vec<u8>) + Send + Sync>;
pub type TerminalCloseCallback = Arc<dyn Fn(String, Option<String>) + Send + Sync>;
pub type HostKeyPromptCallback = Arc<dyn Fn(HostKeyPromptEvent) + Send + Sync>;

pub struct SshSessionState {
    pub session_id: String,
    pub host_label: String,
    pub host_addr: String,
    pub port: u16,
    pub username: String,
    pub handle: Arc<Mutex<client::Handle<ClientHandler>>>,
    pub _jump_handles: Vec<client::Handle<ClientHandler>>,
    pub sftp: Arc<Mutex<Option<Arc<SftpSession>>>>,
    pub home_dir: Mutex<Option<String>>,
}

struct ShellPaneHandle {
    session_id: String,
    writer: Arc<ChannelWriteHalf<Msg>>,
}

pub struct ClientHandler {
    host: String,
    port: u16,
    storage: Arc<StorageManager>,
    pending_prompts: Arc<Mutex<HashMap<String, oneshot::Sender<bool>>>>,
    on_host_key_prompt: Option<HostKeyPromptCallback>,
}

impl client::Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKeyOrCertificate,
    ) -> std::result::Result<bool, Self::Error> {
        let pub_key = server_public_key.public_key();
        let digest = Sha256::digest(pub_key.public_key_bytes());
        let fingerprint = format!("SHA256:{}", B64_NOPAD.encode(digest));
        let algorithm = pub_key.algorithm().as_str().to_string();

        if let Some(known) = self.storage.find_known_host(&self.host, self.port).await {
            if known.fingerprint == fingerprint {
                return Ok(true);
            }
            // Key mismatch — always prompt if UI callback available
            if let Some(cb) = &self.on_host_key_prompt {
                let prompt_id = Uuid::new_v4().to_string();
                let (tx, rx) = oneshot::channel();
                {
                    let mut map = self.pending_prompts.lock().await;
                    map.insert(prompt_id.clone(), tx);
                }
                cb(HostKeyPromptEvent {
                    prompt_id: prompt_id.clone(),
                    host: self.host.clone(),
                    port: self.port,
                    algorithm: algorithm.clone(),
                    fingerprint: fingerprint.clone(),
                    mismatch: true,
                    previous_fingerprint: Some(known.fingerprint),
                });
                let trusted = rx.await.unwrap_or(false);
                if trusted {
                    let _ = self
                        .storage
                        .save_known_host(self.host.clone(), self.port, algorithm, fingerprint)
                        .await;
                }
                return Ok(trusted);
            }
            return Ok(false);
        }

        let settings = self.storage.get_settings().await;
        if settings.auto_accept_unknown_host_key {
            let _ = self
                .storage
                .save_known_host(self.host.clone(), self.port, algorithm, fingerprint)
                .await;
            return Ok(true);
        }

        if let Some(cb) = &self.on_host_key_prompt {
            let prompt_id = Uuid::new_v4().to_string();
            let (tx, rx) = oneshot::channel();
            {
                let mut map = self.pending_prompts.lock().await;
                map.insert(prompt_id.clone(), tx);
            }
            cb(HostKeyPromptEvent {
                prompt_id,
                host: self.host.clone(),
                port: self.port,
                algorithm: algorithm.clone(),
                fingerprint: fingerprint.clone(),
                mismatch: false,
                previous_fingerprint: None,
            });
            let trusted = rx.await.unwrap_or(false);
            if trusted {
                let _ = self
                    .storage
                    .save_known_host(self.host.clone(), self.port, algorithm, fingerprint)
                    .await;
            }
            return Ok(trusted);
        }

        Ok(false)
    }
}

pub struct SshManager {
    storage: Arc<StorageManager>,
    sessions: Arc<RwLock<HashMap<String, Arc<SshSessionState>>>>,
    shells: Arc<RwLock<HashMap<String, ShellPaneHandle>>>,
    pending_prompts: Arc<Mutex<HashMap<String, oneshot::Sender<bool>>>>,
}

impl SshManager {
    pub fn new(storage: Arc<StorageManager>) -> Self {
        Self {
            storage,
            sessions: Arc::new(RwLock::new(HashMap::new())),
            shells: Arc::new(RwLock::new(HashMap::new())),
            pending_prompts: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub async fn resolve_host_key_prompt(&self, prompt_id: &str, trust: bool) {
        let tx = {
            let mut map = self.pending_prompts.lock().await;
            map.remove(prompt_id)
        };
        if let Some(tx) = tx {
            let _ = tx.send(trust);
        }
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
        let mut chain_guard = Vec::new();
        let (handle, jump_handles) = self
            .connect_recursive(host, on_host_key_prompt, &mut chain_guard)
            .await?;

        let session_id = Uuid::new_v4().to_string();
        let state = Arc::new(SshSessionState {
            session_id: session_id.clone(),
            host_label: if host.name.is_empty() {
                format!("{}@{}", host.username, host.host)
            } else {
                host.name.clone()
            },
            host_addr: host.host.clone(),
            port: host.port,
            username: host.username.clone(),
            handle: Arc::new(Mutex::new(handle)),
            _jump_handles: jump_handles,
            sftp: Arc::new(Mutex::new(None)),
            home_dir: Mutex::new(None),
        });

        self.sessions.write().await.insert(session_id.clone(), state.clone());

        // Resolve initial home directory best-effort
        let home_dir = match self.exec_command(&session_id, "pwd").await {
            Ok(out) => {
                let trimmed = out.stdout.trim().to_string();
                if trimmed.is_empty() {
                    "/".to_string()
                } else {
                    trimmed
                }
            }
            Err(_) => "/".to_string(),
        };
        *state.home_dir.lock().await = Some(home_dir.clone());

        Ok(ConnectResult {
            session_id,
            host_label: state.host_label.clone(),
            home_dir,
        })
    }

    fn connect_recursive<'a>(
        &'a self,
        host: &'a HostConfig,
        on_host_key_prompt: Option<HostKeyPromptCallback>,
        visited: &'a mut Vec<String>,
    ) -> Pin<Box<dyn Future<Output = Result<(client::Handle<ClientHandler>, Vec<client::Handle<ClientHandler>>)>> + Send + 'a>>
    {
        Box::pin(async move {
            if visited.contains(&host.id) {
                return Err(anyhow!("cyclic ProxyJump detected for host {}", host.name));
            }
            visited.push(host.id.clone());

            let keepalive = if host.keepalive_sec > 0 {
                Some(Duration::from_secs(host.keepalive_sec))
            } else {
                Some(Duration::from_secs(15))
            };
            let config = Arc::new(client::Config {
                keepalive_interval: keepalive,
                keepalive_max: 4,
                nodelay: true,
                ..Default::default()
            });

            let handler = ClientHandler {
                host: host.host.clone(),
                port: host.port,
                storage: self.storage.clone(),
                pending_prompts: self.pending_prompts.clone(),
                on_host_key_prompt: on_host_key_prompt.clone(),
            };

            let mut kept_jumps = Vec::new();
            let mut handle = if let Some(jump_id) = &host.jump_host_id {
                let jump_cfg = self.storage.get_host_decrypted(jump_id).await?;
                let (jump_handle, mut nested) =
                    self.connect_recursive(&jump_cfg, on_host_key_prompt, visited).await?;
                let tcp_chan = jump_handle
                    .channel_open_direct_tcpip(&host.host, host.port as u32, "127.0.0.1", 0)
                    .await
                    .with_context(|| {
                        format!(
                            "bastion {} failed forwarding to {}:{}",
                            jump_cfg.host, host.host, host.port
                        )
                    })?;
                let stream = tcp_chan.into_stream();
                let h = tokio::time::timeout(
                    Duration::from_secs(20),
                    client::connect_stream(config, stream, handler),
                )
                .await
                .map_err(|_| anyhow!("SSH handshake timed out via bastion"))??;
                kept_jumps.append(&mut nested);
                kept_jumps.push(jump_handle);
                h
            } else {
                let addr = format!("{}:{}", host.host, host.port);
                tokio::time::timeout(
                    Duration::from_secs(20),
                    client::connect(config, addr.as_str(), handler),
                )
                .await
                .map_err(|_| anyhow!("connection timed out to {}:{}", host.host, host.port))??
            };

            authenticate_handle(&mut handle, host).await?;
            Ok((handle, kept_jumps))
        })
    }

    pub async fn get_session(&self, session_id: &str) -> Result<Arc<SshSessionState>> {
        self.sessions
            .read()
            .await
            .get(session_id)
            .cloned()
            .ok_or_else(|| anyhow!("SSH session not found: {session_id}"))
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
        let session = self.get_session(session_id).await?;
        let channel = {
            let guard = session.handle.lock().await;
            guard.channel_open_session().await?
        };

        channel
            .request_pty(
                true,
                "xterm-256color",
                cols.max(20),
                rows.max(5),
                0,
                0,
                &[],
            )
            .await?;
        channel.request_shell(true).await?;

        let (mut read_half, write_half) = channel.split();
        let writer = Arc::new(write_half);

        self.shells.write().await.insert(
            pane_id.to_string(),
            ShellPaneHandle {
                session_id: session_id.to_string(),
                writer,
            },
        );

        let pane_key = pane_id.to_string();
        let shells_ref = self.shells.clone();
        tokio::spawn(async move {
            let mut close_reason: Option<String> = None;
            let mut pending: Vec<u8> = Vec::with_capacity(TERMINAL_COALESCE_BYTES);
            let mut flush_deadline: Option<tokio::time::Instant> = None;

            loop {
                tokio::select! {
                    biased;
                    _ = async {
                        if let Some(deadline) = flush_deadline {
                            tokio::time::sleep_until(deadline).await;
                        } else {
                            std::future::pending::<()>().await;
                        }
                    } => {
                        if !pending.is_empty() {
                            on_data(pane_key.clone(), std::mem::take(&mut pending));
                        }
                        flush_deadline = None;
                    }
                    msg_opt = read_half.wait() => {
                        match msg_opt {
                            Some(ChannelMsg::Data { data }) | Some(ChannelMsg::ExtendedData { data, .. }) => {
                                pending.extend_from_slice(&data);
                                if pending.len() >= TERMINAL_COALESCE_BYTES {
                                    on_data(pane_key.clone(), std::mem::take(&mut pending));
                                    flush_deadline = None;
                                } else if flush_deadline.is_none() {
                                    flush_deadline = Some(
                                        tokio::time::Instant::now()
                                            + Duration::from_millis(TERMINAL_COALESCE_MS),
                                    );
                                }
                            }
                            Some(ChannelMsg::ExitStatus { exit_status }) => {
                                if exit_status != 0 {
                                    close_reason = Some(format!("exited with status {exit_status}"));
                                }
                            }
                            Some(ChannelMsg::Close | ChannelMsg::Eof) | None => {
                                break;
                            }
                            _ => {}
                        }
                    }
                }
            }
            if !pending.is_empty() {
                on_data(pane_key.clone(), pending);
            }
            shells_ref.write().await.remove(&pane_key);
            on_close(pane_key, close_reason);
        });

        Ok(())
    }

    pub async fn write_shell(&self, pane_id: &str, data: &[u8]) -> Result<()> {
        let writer = {
            let guard = self.shells.read().await;
            guard
                .get(pane_id)
                .map(|s| s.writer.clone())
                .ok_or_else(|| anyhow!("terminal pane not found: {pane_id}"))?
        };
        writer.data(data).await?;
        Ok(())
    }

    pub async fn resize_shell(&self, pane_id: &str, cols: u32, rows: u32) -> Result<()> {
        let writer = {
            let guard = self.shells.read().await;
            guard.get(pane_id).map(|s| s.writer.clone())
        };
        if let Some(writer) = writer {
            writer
                .window_change(cols.max(20), rows.max(5), 0, 0)
                .await?;
        }
        Ok(())
    }

    pub async fn close_shell(&self, pane_id: &str) -> Result<()> {
        let removed = self.shells.write().await.remove(pane_id);
        if let Some(pane) = removed {
            let _ = pane.writer.eof().await;
            let _ = pane.writer.close().await;
        }
        Ok(())
    }

    pub async fn exec_command(&self, session_id: &str, command: &str) -> Result<ExecResult> {
        let session = self.get_session(session_id).await?;
        let started = Instant::now();
        let mut channel = {
            let guard = session.handle.lock().await;
            guard.channel_open_session().await?
        };
        channel.exec(true, command.as_bytes()).await?;

        let mut stdout = Vec::new();
        let mut stderr = Vec::new();
        let mut exit_code = 0u32;

        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } => stdout.extend_from_slice(&data),
                ChannelMsg::ExtendedData { data, ext } => {
                    if ext == 1 {
                        stderr.extend_from_slice(&data);
                    }
                }
                ChannelMsg::ExitStatus { exit_status } => {
                    exit_code = exit_status;
                }
                ChannelMsg::Close => break,
                _ => {}
            }
        }

        let rtt_ms = started.elapsed().as_millis() as u64;
        Ok(ExecResult {
            stdout: String::from_utf8_lossy(&stdout).to_string(),
            stderr: String::from_utf8_lossy(&stderr).to_string(),
            exit_code,
            rtt_ms,
        })
    }

    pub async fn disconnect_session(&self, session_id: &str) -> Result<()> {
        let pane_ids: Vec<String> = {
            let guard = self.shells.read().await;
            guard
                .iter()
                .filter(|(_, h)| h.session_id == session_id)
                .map(|(k, _)| k.clone())
                .collect()
        };
        for pid in pane_ids {
            let _ = self.close_shell(&pid).await;
        }

        if let Some(session) = self.sessions.write().await.remove(session_id) {
            if let Some(sftp) = session.sftp.lock().await.take() {
                let _ = sftp.close().await;
            }
            let handle = session.handle.lock().await;
            let _ = handle
                .disconnect(Disconnect::ByApplication, "Disconnected by user", "en")
                .await;
        }
        Ok(())
    }
}

async fn authenticate_handle(
    handle: &mut client::Handle<ClientHandler>,
    host: &HostConfig,
) -> Result<()> {
    match host.auth_type {
        AuthType::Password => {
            let mut pw = host.password.clone().unwrap_or_default();
            let res = handle.authenticate_password(&host.username, &pw).await?;
            if res.success() {
                pw.zeroize();
                return Ok(());
            }
            // Fallback to keyboard-interactive for servers disabling plain password
            if let Ok(mut ki) = handle
                .authenticate_keyboard_interactive_start(&host.username, None::<String>)
                .await
            {
                for _ in 0..4 {
                    match ki {
                        KeyboardInteractiveAuthResponse::Success => {
                            pw.zeroize();
                            return Ok(());
                        }
                        KeyboardInteractiveAuthResponse::InfoRequest { prompts, .. } => {
                            let responses: Vec<String> =
                                prompts.iter().map(|_| pw.clone()).collect();
                            ki = handle
                                .authenticate_keyboard_interactive_respond(responses)
                                .await?;
                        }
                        KeyboardInteractiveAuthResponse::Failure { .. } => break,
                    }
                }
            }
            pw.zeroize();
            Err(anyhow!(
                "authentication failed for {}@{}",
                host.username,
                host.host
            ))
        }
        AuthType::PrivateKey => {
            let pass = host
                .passphrase
                .as_deref()
                .filter(|s| !s.is_empty());
            let key = if let Some(pem) = host.private_key_pem.as_deref().filter(|s| !s.trim().is_empty()) {
                decode_secret_key(pem, pass).context("failed decoding private key PEM")?
            } else if let Some(path) = host.private_key_path.as_deref().filter(|s| !s.trim().is_empty()) {
                load_secret_key(path, pass)
                    .with_context(|| format!("failed loading private key file {path}"))?
            } else {
                return Err(anyhow!("private key path or PEM is required"));
            };

            let hash_alg = if key.algorithm().is_rsa() {
                handle.best_supported_rsa_hash().await.ok().flatten().flatten()
            } else {
                None
            };
            let key_with_hash = PrivateKeyWithHashAlg::new(Arc::new(key), hash_alg);
            let res = handle
                .authenticate_publickey(&host.username, key_with_hash)
                .await?;
            match res {
                AuthResult::Success => Ok(()),
                AuthResult::Failure { .. } => Err(anyhow!(
                    "public key authentication rejected for {}@{}",
                    host.username,
                    host.host
                )),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use russh::client::Handler;
    use russh::keys::ssh_key::public::{Ed25519PublicKey, KeyData};
    use russh::keys::PublicKey;

    #[tokio::test]
    async fn tofu_strict_default_rejects_unknown_key_without_prompt_and_detects_mismatch() {
        let dir = std::env::temp_dir().join(format!("arcshell_tofu_{}", Uuid::new_v4()));
        let storage = Arc::new(StorageManager::init(dir.clone()).unwrap());
        let pub1 = PublicKeyOrCertificate::from(PublicKey::new(
            KeyData::Ed25519(Ed25519PublicKey([1u8; 32])),
            "test1",
        ));

        // Without callback and default auto_accept_unknown_host_key=false, unknown key is rejected
        let mut handler = ClientHandler {
            host: "192.168.1.50".into(),
            port: 22,
            storage: storage.clone(),
            pending_prompts: Arc::new(Mutex::new(HashMap::new())),
            on_host_key_prompt: None,
        };
        assert!(!handler.check_server_key(&pub1).await.unwrap());

        // With callback accepting prompt, key is saved and subsequent match succeeds
        let prompts = handler.pending_prompts.clone();
        let mgr_prompts = prompts.clone();
        handler.on_host_key_prompt = Some(Arc::new(move |evt| {
            let p = mgr_prompts.clone();
            tokio::spawn(async move {
                if let Some(tx) = p.lock().await.remove(&evt.prompt_id) {
                    let _ = tx.send(true);
                }
            });
        }));
        assert!(handler.check_server_key(&pub1).await.unwrap());
        assert!(storage.find_known_host("192.168.1.50", 22).await.is_some());

        // Different key triggers mismatch and fails if no callback
        let pub2 = PublicKeyOrCertificate::from(PublicKey::new(
            KeyData::Ed25519(Ed25519PublicKey([2u8; 32])),
            "test2",
        ));
        handler.on_host_key_prompt = None;
        assert!(!handler.check_server_key(&pub2).await.unwrap());

        let _ = std::fs::remove_dir_all(dir);
    }
}
