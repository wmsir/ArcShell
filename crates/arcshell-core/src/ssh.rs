use crate::models::{
    ActiveSessionSummary, AuthPromptEvent, AuthPromptItem, AuthType, ConnectResult, ExecResult,
    HostConfig, HostKeyPromptEvent,
};
use crate::storage::StorageManager;
use anyhow::{anyhow, Context, Result};
use base64::{
    engine::general_purpose::{STANDARD as B64_STD, STANDARD_NO_PAD as B64_NOPAD},
    Engine,
};
use russh::client::{self, AuthResult, KeyboardInteractiveAuthResponse, Msg};
use russh::keys::{
    decode_secret_key, load_openssh_certificate, load_secret_key, Certificate, PrivateKey,
    PrivateKeyWithHashAlg, PublicKeyBase64, PublicKeyOrCertificate,
};
use russh::{ChannelMsg, ChannelWriteHalf, Disconnect};
use russh_sftp::client::SftpSession;
use sha2::{Digest, Sha256};
use std::borrow::Cow;
use std::collections::HashMap;
use std::future::Future;
use std::net::IpAddr;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{oneshot, Mutex, RwLock};
use uuid::Uuid;
use zeroize::Zeroize;

const MAX_EXEC_OUTPUT_BYTES: usize = 10 * 1024 * 1024;
const TERMINAL_COALESCE_BYTES: usize = 16 * 1024;
const TERMINAL_COALESCE_MS: u64 = 12;

#[derive(Debug, Clone)]
pub struct SessionExportMeta {
    pub source_host_id: Option<String>,
    pub host_label: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub private_key_path: Option<String>,
    pub keepalive_sec: u64,
}

type ConnectHandleFuture<'a> = Pin<
    Box<
        dyn Future<
                Output = Result<(
                    client::Handle<ClientHandler>,
                    Vec<client::Handle<ClientHandler>>,
                )>,
            > + Send
            + 'a,
    >,
>;

pub type TerminalDataCallback = Arc<dyn Fn(String, Vec<u8>) + Send + Sync>;
pub type TerminalCloseCallback = Arc<dyn Fn(String, Option<String>) + Send + Sync>;
pub type HostKeyPromptCallback = Arc<dyn Fn(HostKeyPromptEvent) + Send + Sync>;
pub type AuthPromptCallback = Arc<dyn Fn(AuthPromptEvent) + Send + Sync>;
pub type RemoteForwardHandler = Arc<dyn Fn(russh::Channel<Msg>) + Send + Sync>;

type PendingAuthMap = Arc<std::sync::Mutex<HashMap<String, oneshot::Sender<Option<Vec<String>>>>>>;

#[derive(Clone)]
pub struct RemoteForwardTarget {
    pub tunnel_id: String,
    pub bind_addr: String,
    pub remote_port: u16,
    pub on_channel: RemoteForwardHandler,
}

pub type RemoteForwardRegistry = Arc<RwLock<HashMap<(String, u16), RemoteForwardTarget>>>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProxyKind {
    HttpConnect,
    Socks5,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProxyConfig {
    pub kind: ProxyKind,
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    pub password: Option<String>,
}

impl Drop for ProxyConfig {
    fn drop(&mut self) {
        if let Some(u) = self.username.as_mut() {
            u.zeroize();
        }
        if let Some(p) = self.password.as_mut() {
            p.zeroize();
        }
    }
}

pub struct SshSessionState {
    pub session_id: String,
    pub source_host_id: Option<String>,
    pub host_label: String,
    pub host_addr: String,
    pub port: u16,
    pub username: String,
    pub private_key_path: Option<String>,
    pub keepalive_sec: u64,
    pub term_type: String,
    pub encoding: Option<String>,
    pub startup_command: Option<String>,
    pub startup_sent: AtomicBool,
    pub forward_agent: bool,
    pub handle: Arc<client::Handle<ClientHandler>>,
    pub _jump_handles: Vec<client::Handle<ClientHandler>>,
    pub sftp: Arc<Mutex<Option<Arc<SftpSession>>>>,
    pub home_dir: Mutex<Option<String>>,
    pub remote_forwards: RemoteForwardRegistry,
}

struct ShellPaneHandle {
    instance_id: Uuid,
    session_id: String,
    writer: Arc<ChannelWriteHalf<Msg>>,
}

struct PromptCleanupGuard {
    map: Arc<std::sync::Mutex<HashMap<String, oneshot::Sender<bool>>>>,
    id: String,
}

impl PromptCleanupGuard {
    fn disarm(&mut self) {
        self.id.clear();
    }
}

impl Drop for PromptCleanupGuard {
    fn drop(&mut self) {
        let id = std::mem::take(&mut self.id);
        if !id.is_empty() {
            if let Ok(mut guard) = self.map.lock() {
                guard.remove(&id);
            }
        }
    }
}

pub struct ClientHandler {
    host: String,
    port: u16,
    storage: Arc<StorageManager>,
    pending_prompts: Arc<std::sync::Mutex<HashMap<String, oneshot::Sender<bool>>>>,
    on_host_key_prompt: Option<HostKeyPromptCallback>,
    remote_forwards: RemoteForwardRegistry,
    forward_agent: bool,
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
                if let Ok(mut map) = self.pending_prompts.lock() {
                    map.insert(prompt_id.clone(), tx);
                }
                let mut guard = PromptCleanupGuard {
                    map: self.pending_prompts.clone(),
                    id: prompt_id.clone(),
                };
                cb(HostKeyPromptEvent {
                    prompt_id: prompt_id.clone(),
                    host: self.host.clone(),
                    port: self.port,
                    algorithm: algorithm.clone(),
                    fingerprint: fingerprint.clone(),
                    mismatch: true,
                    previous_fingerprint: Some(known.fingerprint),
                });
                let trusted = tokio::time::timeout(Duration::from_secs(120), rx)
                    .await
                    .ok()
                    .and_then(|r| r.ok())
                    .unwrap_or(false);
                guard.disarm();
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
            if let Ok(mut map) = self.pending_prompts.lock() {
                map.insert(prompt_id.clone(), tx);
            }
            let mut guard = PromptCleanupGuard {
                map: self.pending_prompts.clone(),
                id: prompt_id.clone(),
            };
            cb(HostKeyPromptEvent {
                prompt_id,
                host: self.host.clone(),
                port: self.port,
                algorithm: algorithm.clone(),
                fingerprint: fingerprint.clone(),
                mismatch: false,
                previous_fingerprint: None,
            });
            let trusted = tokio::time::timeout(Duration::from_secs(120), rx)
                .await
                .ok()
                .and_then(|r| r.ok())
                .unwrap_or(false);
            guard.disarm();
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

    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: russh::Channel<Msg>,
        connected_address: &str,
        connected_port: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: russh::client::ChannelOpenHandle,
        _session: &mut russh::client::Session,
    ) -> std::result::Result<(), Self::Error> {
        let port = u16::try_from(connected_port).unwrap_or(0);
        let target = {
            let guard = self.remote_forwards.read().await;
            guard
                .get(&(connected_address.to_string(), port))
                .or_else(|| guard.get(&("0.0.0.0".to_string(), port)))
                .or_else(|| guard.get(&(String::new(), port)))
                .or_else(|| guard.iter().find(|((_, p), _)| *p == port).map(|(_, v)| v))
                .cloned()
        };
        let Some(target) = target else {
            reply
                .reject(russh::ChannelOpenFailure::AdministrativelyProhibited)
                .await;
            return Ok(());
        };

        reply.accept().await;
        (target.on_channel)(channel);
        Ok(())
    }

    async fn server_channel_open_agent_forward(
        &mut self,
        channel: russh::Channel<Msg>,
        reply: russh::client::ChannelOpenHandle,
        _session: &mut russh::client::Session,
    ) -> std::result::Result<(), Self::Error> {
        if !self.forward_agent {
            reply
                .reject(russh::ChannelOpenFailure::AdministrativelyProhibited)
                .await;
            return Ok(());
        }
        reply.accept().await;
        tokio::spawn(async move {
            let mut chan_stream = channel.into_stream();
            #[cfg(unix)]
            {
                if let Ok(sock_path) = std::env::var("SSH_AUTH_SOCK") {
                    if !sock_path.trim().is_empty() {
                        if let Ok(mut agent) = tokio::net::UnixStream::connect(&sock_path).await {
                            let _ = tokio::io::copy_bidirectional(&mut chan_stream, &mut agent).await;
                        }
                    }
                }
            }
            #[cfg(windows)]
            {
                let pipe_name = std::env::var("SSH_AUTH_SOCK")
                    .ok()
                    .filter(|s| s.starts_with(r"\\.\pipe\"))
                    .unwrap_or_else(|| r"\\.\pipe\openssh-ssh-agent".to_string());
                if let Ok(mut agent) =
                    tokio::net::windows::named_pipe::ClientOptions::new().open(&pipe_name)
                {
                    let _ = tokio::io::copy_bidirectional(&mut chan_stream, &mut agent).await;
                }
            }
            let _ = &mut chan_stream;
        });
        Ok(())
    }
}

struct AuthPromptCleanupGuard {
    map: PendingAuthMap,
    id: String,
}

impl AuthPromptCleanupGuard {
    fn disarm(&mut self) {
        self.id.clear();
    }
}

impl Drop for AuthPromptCleanupGuard {
    fn drop(&mut self) {
        let id = std::mem::take(&mut self.id);
        if id.is_empty() {
            return;
        }
        if let Ok(mut guard) = self.map.lock() {
            guard.remove(&id);
        }
    }
}

pub struct SshManager {
    storage: Arc<StorageManager>,
    sessions: Arc<RwLock<HashMap<String, Arc<SshSessionState>>>>,
    shells: Arc<RwLock<HashMap<String, ShellPaneHandle>>>,
    pending_prompts: Arc<std::sync::Mutex<HashMap<String, oneshot::Sender<bool>>>>,
    pending_auth_prompts: PendingAuthMap,
    auth_prompt_cb: Arc<std::sync::Mutex<Option<AuthPromptCallback>>>,
}

impl SshManager {
    pub fn new(storage: Arc<StorageManager>) -> Self {
        Self {
            storage,
            sessions: Arc::new(RwLock::new(HashMap::new())),
            shells: Arc::new(RwLock::new(HashMap::new())),
            pending_prompts: Arc::new(std::sync::Mutex::new(HashMap::new())),
            pending_auth_prompts: Arc::new(std::sync::Mutex::new(HashMap::new())),
            auth_prompt_cb: Arc::new(std::sync::Mutex::new(None)),
        }
    }

    pub fn set_auth_prompt_callback(&self, cb: AuthPromptCallback) {
        if let Ok(mut guard) = self.auth_prompt_cb.lock() {
            *guard = Some(cb);
        }
    }

    pub async fn resolve_auth_prompt(&self, prompt_id: &str, responses: Option<Vec<String>>) {
        let tx = self
            .pending_auth_prompts
            .lock()
            .ok()
            .and_then(|mut map| map.remove(prompt_id));
        if let Some(tx) = tx {
            let _ = tx.send(responses);
        }
    }

    pub async fn resolve_host_key_prompt(&self, prompt_id: &str, trust: bool) {
        let tx = self
            .pending_prompts
            .lock()
            .ok()
            .and_then(|mut map| map.remove(prompt_id));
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
        let remote_forwards: RemoteForwardRegistry = Arc::new(RwLock::new(HashMap::new()));
        let mut chain_guard = Vec::new();
        let (handle, jump_handles) = self
            .connect_recursive(
                host,
                on_host_key_prompt,
                remote_forwards.clone(),
                &mut chain_guard,
            )
            .await?;

        let term_type = host
            .term_type
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("xterm-256color")
            .to_string();
        let startup_command = host
            .startup_command
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        let session_id = Uuid::new_v4().to_string();
        let source_host_id = Some(host.id.trim().to_string()).filter(|s| !s.is_empty());
        let private_key_path = host
            .private_key_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let state = Arc::new(SshSessionState {
            session_id: session_id.clone(),
            source_host_id,
            host_label: if host.name.is_empty() {
                format!("{}@{}", host.username, host.host)
            } else {
                host.name.clone()
            },
            host_addr: host.host.clone(),
            port: host.port,
            username: host.username.clone(),
            private_key_path,
            keepalive_sec: host.keepalive_sec,
            term_type,
            encoding: host.encoding.clone(),
            startup_command,
            startup_sent: AtomicBool::new(false),
            forward_agent: host.forward_agent,
            handle: Arc::new(handle),
            _jump_handles: jump_handles,
            sftp: Arc::new(Mutex::new(None)),
            home_dir: Mutex::new(None),
            remote_forwards,
        });

        self.sessions.write().await.insert(session_id.clone(), state.clone());

        // Resolve initial home directory best-effort with a short 3s timeout so network
        // switches or interactive bastions never stall connection startup for 60s.
        let home_dir = match self
            .exec_command_with_timeout(&session_id, "pwd", Duration::from_secs(3))
            .await
        {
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

    pub async fn get_session_encoding(&self, session_id: &str) -> Option<String> {
        self.sessions
            .read()
            .await
            .get(session_id)
            .and_then(|s| s.encoding.clone())
    }

    fn connect_recursive<'a>(
        &'a self,
        host: &'a HostConfig,
        on_host_key_prompt: Option<HostKeyPromptCallback>,
        remote_forwards: RemoteForwardRegistry,
        visited: &'a mut Vec<String>,
    ) -> ConnectHandleFuture<'a> {
        Box::pin(async move {
            if visited.contains(&host.id) {
                return Err(anyhow!("cyclic ProxyJump detected for host {}", host.name));
            }
            visited.push(host.id.clone());

            let keepalive = if host.keepalive_sec > 0 {
                Some(Duration::from_secs(host.keepalive_sec))
            } else {
                None
            };
            let config = Arc::new(client::Config {
                keepalive_interval: keepalive,
                keepalive_max: 4,
                nodelay: true,
                preferred: build_preferred(host.legacy_compat),
                ..Default::default()
            });

            let handler = ClientHandler {
                host: host.host.clone(),
                port: host.port,
                storage: self.storage.clone(),
                pending_prompts: self.pending_prompts.clone(),
                on_host_key_prompt: on_host_key_prompt.clone(),
                remote_forwards,
                forward_agent: host.forward_agent,
            };

            let mut kept_jumps = Vec::new();
            let mut handle = if let Some(jump_id) = &host.jump_host_id {
                let jump_cfg = self.storage.get_host_decrypted(jump_id).await?;
                if jump_cfg.protocol != crate::models::HostProtocol::Ssh {
                    return Err(anyhow!(
                        "jump host '{}' must use SSH protocol",
                        jump_cfg.name
                    ));
                }
                let jump_forwards = Arc::new(RwLock::new(HashMap::new()));
                let (jump_handle, mut nested) = self
                    .connect_recursive(&jump_cfg, on_host_key_prompt, jump_forwards, visited)
                    .await?;
                let tcp_chan = tokio::time::timeout(
                    Duration::from_secs(20),
                    jump_handle.channel_open_direct_tcpip(&host.host, host.port as u32, "127.0.0.1", 0),
                )
                .await
                .map_err(|_| anyhow!("bastion forward timed out to {}:{}", host.host, host.port))?
                .with_context(|| {
                    format!(
                        "bastion {} failed forwarding to {}:{}",
                        jump_cfg.host, host.host, host.port
                    )
                })?;
                let stream = tcp_chan.into_stream();
                let h = tokio::time::timeout(
                    Duration::from_secs(140),
                    client::connect_stream(config, stream, handler),
                )
                .await
                .map_err(|_| anyhow!("SSH handshake timed out via bastion"))??;
                kept_jumps.append(&mut nested);
                kept_jumps.push(jump_handle);
                h
            } else if let Some(proxy_url) = host.proxy_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                let stream = connect_via_proxy(proxy_url, &host.host, host.port).await?;
                tokio::time::timeout(
                    Duration::from_secs(140),
                    client::connect_stream(config, stream, handler),
                )
                .await
                .map_err(|_| anyhow!("SSH handshake timed out via proxy"))??
            } else {
                let tcp = tokio::time::timeout(
                    Duration::from_secs(20),
                    TcpStream::connect((host.host.as_str(), host.port)),
                )
                .await
                .map_err(|_| anyhow!("connection timed out to {}:{}", host.host, host.port))?
                .with_context(|| format!("failed connecting to {}:{}", host.host, host.port))?;
                let _ = tcp.set_nodelay(true);
                tokio::time::timeout(
                    Duration::from_secs(140),
                    client::connect_stream(config, tcp, handler),
                )
                .await
                .map_err(|_| anyhow!("SSH handshake timed out to {}:{}", host.host, host.port))??
            };

            let auth_cb = self.auth_prompt_cb.lock().ok().and_then(|g| g.clone());
            if let Err(e) = authenticate_handle(
                &mut handle,
                host,
                auth_cb,
                self.pending_auth_prompts.clone(),
            )
            .await
            {
                let _ = handle.disconnect(Disconnect::ByApplication, "Auth failed", "en").await;
                for jh in kept_jumps {
                    let _ = jh.disconnect(Disconnect::ByApplication, "Auth failed", "en").await;
                }
                return Err(e);
            }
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

    pub async fn has_session(&self, session_id: &str) -> bool {
        self.sessions.read().await.contains_key(session_id)
    }

    pub async fn has_pane(&self, pane_id: &str) -> bool {
        self.shells.read().await.contains_key(pane_id)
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
        let channel = tokio::time::timeout(
            Duration::from_secs(20),
            session.handle.channel_open_session(),
        )
        .await
        .map_err(|_| anyhow!("opening shell channel timed out"))??;

        channel
            .request_pty(
                true,
                &session.term_type,
                cols.max(20),
                rows.max(5),
                0,
                0,
                &[],
            )
            .await?;
        if session.forward_agent {
            if let Err(err) = channel.agent_forward(true).await {
                log::warn!("SSH agent forwarding request rejected/failed: {err}");
            }
        }
        channel.request_shell(true).await?;

        let (mut read_half, write_half) = channel.split();
        let writer = Arc::new(write_half);
        let instance_id = Uuid::new_v4();

        if let Some(prev) = self.shells.write().await.insert(
            pane_id.to_string(),
            ShellPaneHandle {
                instance_id,
                session_id: session_id.to_string(),
                writer: writer.clone(),
            },
        ) {
            let _ = prev.writer.eof().await;
            let _ = prev.writer.close().await;
        }

        if let Some(cmd) = session.startup_command.clone() {
            if !cmd.is_empty() && !session.startup_sent.swap(true, Ordering::SeqCst) {
                let startup_writer = writer;
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(350)).await;
                    let payload = if cmd.ends_with('\n') {
                        cmd
                    } else {
                        format!("{cmd}\n")
                    };
                    let _ = startup_writer.data(payload.as_bytes()).await;
                });
            }
        }

        let pane_key = pane_id.to_string();
        let shells_ref = self.shells.clone();
        tokio::spawn(async move {
            let mut close_reason: Option<String> = None;
            let mut pending: Vec<u8> = Vec::with_capacity(TERMINAL_COALESCE_BYTES);
            let mut flush_deadline: Option<tokio::time::Instant> = None;
            let mut flow = crate::flow::PaneFlow::register(&pane_key);

            loop {
                // While the UI is paused, stop pulling from the channel (backpressure);
                // the flush timer keeps delivering what is already buffered.
                let paused = flow.is_paused();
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
                    _ = flow.wait_resumed(), if paused => {}
                    msg_opt = read_half.wait(), if !paused => {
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
            {
                let mut guard = shells_ref.write().await;
                if guard.get(&pane_key).is_some_and(|h| h.instance_id == instance_id) {
                    guard.remove(&pane_key);
                }
            }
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
        self.exec_command_with_timeout(session_id, command, Duration::from_secs(60))
            .await
    }

    pub async fn exec_command_with_timeout(
        &self,
        session_id: &str,
        command: &str,
        timeout: Duration,
    ) -> Result<ExecResult> {
        let session = self.get_session(session_id).await?;
        let started = Instant::now();
        let mut channel = tokio::time::timeout(
            Duration::from_secs(20),
            session.handle.channel_open_session(),
        )
        .await
        .map_err(|_| anyhow!("opening exec channel timed out"))??;
        channel.exec(true, command.as_bytes()).await?;

        let mut stdout = Vec::new();
        let mut stderr = Vec::new();
        let mut exit_code = 0u32;
        let mut truncated = false;

        let read_fut = async {
            while let Some(msg) = channel.wait().await {
                match msg {
                    ChannelMsg::Data { data } => {
                        let rem = MAX_EXEC_OUTPUT_BYTES.saturating_sub(stdout.len());
                        if rem > 0 {
                            let take = data.len().min(rem);
                            stdout.extend_from_slice(&data[..take]);
                            if take < data.len() {
                                truncated = true;
                            }
                        } else {
                            truncated = true;
                        }
                    }
                    ChannelMsg::ExtendedData { data, ext } => {
                        if ext == 1 {
                            let rem = MAX_EXEC_OUTPUT_BYTES.saturating_sub(stderr.len());
                            if rem > 0 {
                                let take = data.len().min(rem);
                                stderr.extend_from_slice(&data[..take]);
                                if take < data.len() {
                                    truncated = true;
                                }
                            } else {
                                truncated = true;
                            }
                        }
                    }
                    ChannelMsg::ExitStatus { exit_status } => {
                        exit_code = exit_status;
                    }
                    ChannelMsg::Close => break,
                    _ => {}
                }
            }
        };

        if tokio::time::timeout(timeout, read_fut).await.is_err() {
            let _ = channel.close().await;
            return Err(anyhow!("remote command timed out after {}s", timeout.as_secs()));
        }

        let rtt_ms = started.elapsed().as_millis() as u64;
        let mut out_str = String::from_utf8_lossy(&stdout).to_string();
        if truncated {
            out_str.push_str("\n[output truncated at 10 MiB limit]");
        }
        Ok(ExecResult {
            stdout: out_str,
            stderr: String::from_utf8_lossy(&stderr).to_string(),
            exit_code,
            rtt_ms,
        })
    }

    pub async fn exec_script(
        &self,
        session_id: &str,
        interpreter: &str,
        script: &str,
        cwd: Option<&str>,
        env: Option<&HashMap<String, String>>,
        timeout: Duration,
    ) -> Result<ExecResult> {
        let interp = interpreter.trim();
        let interp = if interp.is_empty() { "bash -s" } else { interp };
        if interp.contains('\0') || interp.contains('\n') || interp.contains('\r') {
            return Err(anyhow!("invalid script interpreter"));
        }

        let mut prefix = String::new();
        if let Some(dir) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
            if dir.contains('\0') {
                return Err(anyhow!("invalid cwd"));
            }
            prefix.push_str(&format!("cd {} && ", quote_posix_single(dir)));
        }
        if let Some(vars) = env {
            for (k, v) in vars {
                if k.is_empty()
                    || !k
                        .chars()
                        .enumerate()
                        .all(|(idx, c)| (idx == 0 && (c.is_ascii_alphabetic() || c == '_')) || (idx > 0 && (c.is_ascii_alphanumeric() || c == '_')))
                {
                    return Err(anyhow!("invalid environment variable name: '{k}'"));
                }
                if v.contains('\0') {
                    return Err(anyhow!("invalid NUL byte in env value for '{k}'"));
                }
                prefix.push_str(&format!("{k}={} ", quote_posix_single(v)));
            }
        }
        let remote_cmd = format!("{prefix}{interp}");

        let session = self.get_session(session_id).await?;
        let started = Instant::now();
        let channel = tokio::time::timeout(
            Duration::from_secs(20),
            session.handle.channel_open_session(),
        )
        .await
        .map_err(|_| anyhow!("opening script channel timed out"))??;
        channel.exec(true, remote_cmd.as_bytes()).await?;

        let (mut r_half, w_half) = channel.split();
        let script_bytes = script.as_bytes();
        let write_fut = async {
            w_half.data(script_bytes).await?;
            w_half.eof().await?;
            Ok::<(), russh::Error>(())
        };
        let read_fut = async {
            let mut stdout = Vec::new();
            let mut stderr = Vec::new();
            let mut exit_code = 0u32;
            let mut truncated = false;

            while let Some(msg) = r_half.wait().await {
                match msg {
                    ChannelMsg::Data { data } => {
                        let rem = MAX_EXEC_OUTPUT_BYTES.saturating_sub(stdout.len());
                        if rem > 0 {
                            let take = data.len().min(rem);
                            stdout.extend_from_slice(&data[..take]);
                            if take < data.len() {
                                truncated = true;
                            }
                        } else {
                            truncated = true;
                        }
                    }
                    ChannelMsg::ExtendedData { data, ext } => {
                        if ext == 1 {
                            let rem = MAX_EXEC_OUTPUT_BYTES.saturating_sub(stderr.len());
                            if rem > 0 {
                                let take = data.len().min(rem);
                                stderr.extend_from_slice(&data[..take]);
                                if take < data.len() {
                                    truncated = true;
                                }
                            } else {
                                truncated = true;
                            }
                        }
                    }
                    ChannelMsg::ExitStatus { exit_status } => {
                        exit_code = exit_status;
                    }
                    ChannelMsg::Close => break,
                    _ => {}
                }
            }
            Ok::<(Vec<u8>, Vec<u8>, u32, bool), russh::Error>((stdout, stderr, exit_code, truncated))
        };

        let joined = tokio::time::timeout(timeout, async { tokio::try_join!(write_fut, read_fut) }).await;
        let ((), (stdout, stderr, exit_code, truncated)) = match joined {
            Ok(Ok(res)) => res,
            Ok(Err(e)) => {
                let _ = w_half.close().await;
                return Err(e.into());
            }
            Err(_) => {
                let _ = w_half.close().await;
                return Err(anyhow!("remote script timed out after {}s", timeout.as_secs()));
            }
        };

        let rtt_ms = started.elapsed().as_millis() as u64;
        let mut out_str = String::from_utf8_lossy(&stdout).to_string();
        if truncated {
            out_str.push_str("\n[output truncated at 10 MiB limit]");
        }
        Ok(ExecResult {
            stdout: out_str,
            stderr: String::from_utf8_lossy(&stderr).to_string(),
            exit_code,
            rtt_ms,
        })
    }

    pub async fn list_active_sessions(&self) -> Vec<ActiveSessionSummary> {
        let guard = self.sessions.read().await;
        let mut out = Vec::with_capacity(guard.len());
        for s in guard.values() {
            let home_dir = s
                .home_dir
                .lock()
                .await
                .clone()
                .unwrap_or_else(|| "/".to_string());
            out.push(ActiveSessionSummary {
                session_id: s.session_id.clone(),
                host_label: s.host_label.clone(),
                host: s.host_addr.clone(),
                port: s.port,
                username: s.username.clone(),
                home_dir,
                source_host_id: s.source_host_id.clone(),
            });
        }
        out.sort_by(|a, b| a.host_label.cmp(&b.host_label));
        out
    }

    pub async fn get_session_export_meta(&self, session_id: &str) -> Option<SessionExportMeta> {
        let guard = self.sessions.read().await;
        guard.get(session_id).map(|s| SessionExportMeta {
            source_host_id: s.source_host_id.clone(),
            host_label: s.host_label.clone(),
            host: s.host_addr.clone(),
            port: s.port,
            username: s.username.clone(),
            private_key_path: s.private_key_path.clone(),
            keepalive_sec: s.keepalive_sec,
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
            let forwards: Vec<RemoteForwardTarget> = {
                let mut rf = session.remote_forwards.write().await;
                rf.drain().map(|(_, v)| v).collect()
            };
            if let Some(sftp) = session.sftp.lock().await.take() {
                let _ = sftp.close().await;
            }
            for target in forwards {
                let _ = tokio::time::timeout(
                    Duration::from_secs(5),
                    session
                        .handle
                        .cancel_tcpip_forward(&target.bind_addr, target.remote_port as u32),
                )
                .await;
            }
            let _ = tokio::time::timeout(
                Duration::from_secs(5),
                session
                    .handle
                    .disconnect(Disconnect::ByApplication, "Disconnected by user", "en"),
            )
            .await;
            for jh in &session._jump_handles {
                let _ = tokio::time::timeout(
                    Duration::from_secs(3),
                    jh.disconnect(Disconnect::ByApplication, "Disconnected by user", "en"),
                )
                .await;
            }
        }
        Ok(())
    }
}

pub fn quote_posix_single(raw: &str) -> String {
    format!("'{}'", raw.replace('\'', "'\\''"))
}

pub fn substitute_snippet_vars(template: &str, vars: &HashMap<String, String>) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after_start = &rest[start + 2..];
        if let Some(end) = after_start.find("}}") {
            let inner = after_start[..end].trim();
            if inner.starts_with('.') {
                // Keep Go/Docker format placeholders such as {{.Names}}
                out.push_str(&rest[start..start + 2 + end + 2]);
            } else {
                let (key, default_val) = if let Some((k, d)) = inner.split_once(':') {
                    (k.trim(), d.trim())
                } else {
                    (inner, "")
                };
                if let Some(v) = vars.get(key) {
                    out.push_str(v);
                } else {
                    out.push_str(default_val);
                }
            }
            rest = &after_start[end + 2..];
        } else {
            out.push_str(&rest[start..]);
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out
}

pub fn parse_proxy_url(raw: &str) -> Result<ProxyConfig> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("proxy URL cannot be empty"));
    }
    let (scheme, rest) = trimmed
        .split_once("://")
        .ok_or_else(|| anyhow!("proxy URL must include scheme (http:// or socks5://)"))?;
    let kind = match scheme.to_ascii_lowercase().as_str() {
        "http" => ProxyKind::HttpConnect,
        "https" => {
            return Err(anyhow!(
                "https:// TLS proxy is not supported yet; use http:// or socks5://"
            ))
        }
        "socks5" | "socks5h" => ProxyKind::Socks5,
        other => return Err(anyhow!("unsupported proxy scheme: {other}")),
    };

    let rest = rest.split('/').next().unwrap_or(rest).trim();
    if rest.is_empty() {
        return Err(anyhow!("proxy URL missing host:port"));
    }

    let (auth_part, host_port) = if let Some((auth, hp)) = rest.rsplit_once('@') {
        (Some(auth), hp)
    } else {
        (None, rest)
    };

    let (username, password) = if let Some(auth) = auth_part {
        if let Some((u, p)) = auth.split_once(':') {
            (
                Some(percent_decode(u)),
                if p.is_empty() {
                    None
                } else {
                    Some(percent_decode(p))
                },
            )
        } else {
            (Some(percent_decode(auth)), None)
        }
    } else {
        (None, None)
    };

    let (host, port_str) = if host_port.starts_with('[') {
        let end = host_port
            .find(']')
            .ok_or_else(|| anyhow!("invalid IPv6 proxy host in '{host_port}'"))?;
        let h = &host_port[1..end];
        let after = &host_port[end + 1..];
        let p = after
            .strip_prefix(':')
            .ok_or_else(|| anyhow!("proxy URL missing port"))?;
        (h.to_string(), p)
    } else {
        let (h, p) = host_port
            .rsplit_once(':')
            .ok_or_else(|| anyhow!("proxy URL missing port"))?;
        (h.to_string(), p)
    };

    let host = host.trim().to_string();
    if host.is_empty() || host.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(anyhow!("invalid proxy host"));
    }
    let port: u16 = port_str
        .trim()
        .parse()
        .map_err(|_| anyhow!("invalid proxy port '{port_str}'"))?;
    if port == 0 {
        return Err(anyhow!("proxy port must be between 1 and 65535"));
    }

    Ok(ProxyConfig {
        kind,
        host,
        port,
        username,
        password,
    })
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

pub(crate) async fn connect_via_proxy(
    proxy_url: &str,
    target_host: &str,
    target_port: u16,
) -> Result<TcpStream> {
    let target_host = target_host.trim();
    if target_host.is_empty()
        || target_host
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(anyhow!("invalid target host"));
    }
    let proxy = parse_proxy_url(proxy_url)?;
    let mut stream = tokio::time::timeout(
        Duration::from_secs(15),
        TcpStream::connect((proxy.host.as_str(), proxy.port)),
    )
    .await
    .map_err(|_| anyhow!("proxy TCP connect timed out to {}:{}", proxy.host, proxy.port))?
    .with_context(|| format!("failed connecting to proxy {}:{}", proxy.host, proxy.port))?;
    let _ = stream.set_nodelay(true);

    match proxy.kind {
        ProxyKind::HttpConnect => {
            let bracketed_target = if target_host.contains(':') && !target_host.starts_with('[') {
                format!("[{target_host}]")
            } else {
                target_host.to_string()
            };
            let mut req = zeroize::Zeroizing::new(format!(
                "CONNECT {bracketed_target}:{target_port} HTTP/1.1\r\nHost: {bracketed_target}:{target_port}\r\n"
            ));
            if let Some(user) = &proxy.username {
                let creds = zeroize::Zeroizing::new(format!(
                    "{user}:{}",
                    proxy.password.as_deref().unwrap_or("")
                ));
                let encoded = zeroize::Zeroizing::new(B64_STD.encode(creds.as_bytes()));
                req.push_str(&format!("Proxy-Authorization: Basic {}\r\n", encoded.as_str()));
            }
            req.push_str("\r\n");
            tokio::time::timeout(Duration::from_secs(10), stream.write_all(req.as_bytes()))
                .await
                .map_err(|_| anyhow!("proxy HTTP CONNECT write timed out"))??;

            let mut resp_buf = Vec::with_capacity(512);
            let mut byte = [0u8; 1];
            tokio::time::timeout(Duration::from_secs(15), async {
                loop {
                    let n = stream.read(&mut byte).await?;
                    if n == 0 {
                        return Err(anyhow!("proxy closed connection during HTTP CONNECT"));
                    }
                    resp_buf.push(byte[0]);
                    if resp_buf.ends_with(b"\r\n\r\n") {
                        break;
                    }
                    if resp_buf.len() >= 8192 {
                        return Err(anyhow!("proxy HTTP CONNECT response header too large"));
                    }
                }
                Ok(())
            })
            .await
            .map_err(|_| anyhow!("proxy HTTP CONNECT timed out"))??;

            let resp_text = String::from_utf8_lossy(&resp_buf);
            let status_line = resp_text.lines().next().unwrap_or("");
            let code = status_line
                .split_whitespace()
                .nth(1)
                .and_then(|s| s.parse::<u16>().ok())
                .unwrap_or(0);
            if !(200..300).contains(&code) {
                return Err(anyhow!("HTTP CONNECT proxy rejected tunnel: {status_line}"));
            }
        }
        ProxyKind::Socks5 => {
            tokio::time::timeout(Duration::from_secs(20), async {
                let has_auth = proxy.username.is_some();
                let greeting: Vec<u8> = if has_auth {
                    vec![0x05, 0x02, 0x00, 0x02]
                } else {
                    vec![0x05, 0x01, 0x00]
                };
                stream.write_all(&greeting).await?;

                let mut method_rep = [0u8; 2];
                stream.read_exact(&mut method_rep).await?;
                if method_rep[0] != 0x05 {
                    return Err(anyhow!("unexpected SOCKS5 version {}", method_rep[0]));
                }
                match method_rep[1] {
                    0x00 => {}
                    0x02 => {
                        let user = proxy.username.as_deref().unwrap_or("").as_bytes();
                        let pass = proxy.password.as_deref().unwrap_or("").as_bytes();
                        if user.len() > 255 || pass.len() > 255 {
                            return Err(anyhow!("SOCKS5 username/password exceeds 255 bytes"));
                        }
                        let mut auth_pkt =
                            zeroize::Zeroizing::new(Vec::with_capacity(3 + user.len() + pass.len()));
                        auth_pkt.push(0x01);
                        auth_pkt.push(user.len() as u8);
                        auth_pkt.extend_from_slice(user);
                        auth_pkt.push(pass.len() as u8);
                        auth_pkt.extend_from_slice(pass);
                        stream.write_all(&auth_pkt).await?;

                        let mut auth_rep = [0u8; 2];
                        stream.read_exact(&mut auth_rep).await?;
                        if auth_rep[1] != 0x00 {
                            return Err(anyhow!("SOCKS5 proxy authentication failed"));
                        }
                    }
                    0xFF => return Err(anyhow!("SOCKS5 proxy rejected authentication methods")),
                    other => return Err(anyhow!("unsupported SOCKS5 auth method {other}")),
                }

                let mut connect_req = Vec::with_capacity(64);
                connect_req.extend_from_slice(&[0x05, 0x01, 0x00]);
                if let Ok(ip) = target_host.parse::<IpAddr>() {
                    match ip {
                        IpAddr::V4(v4) => {
                            connect_req.push(0x01);
                            connect_req.extend_from_slice(&v4.octets());
                        }
                        IpAddr::V6(v6) => {
                            connect_req.push(0x04);
                            connect_req.extend_from_slice(&v6.octets());
                        }
                    }
                } else {
                    let host_bytes = target_host.as_bytes();
                    if host_bytes.is_empty() || host_bytes.len() > 255 {
                        return Err(anyhow!("invalid target host length for SOCKS5"));
                    }
                    connect_req.push(0x03);
                    connect_req.push(host_bytes.len() as u8);
                    connect_req.extend_from_slice(host_bytes);
                }
                connect_req.extend_from_slice(&target_port.to_be_bytes());
                stream.write_all(&connect_req).await?;

                let mut rep_hdr = [0u8; 4];
                stream.read_exact(&mut rep_hdr).await?;
                if rep_hdr[0] != 0x05 || rep_hdr[1] != 0x00 {
                    return Err(anyhow!("SOCKS5 proxy connect failed with code {}", rep_hdr[1]));
                }
                match rep_hdr[3] {
                    0x01 => {
                        let mut rest = [0u8; 6];
                        stream.read_exact(&mut rest).await?;
                    }
                    0x03 => {
                        let mut len_buf = [0u8; 1];
                        stream.read_exact(&mut len_buf).await?;
                        let mut rest = vec![0u8; len_buf[0] as usize + 2];
                        stream.read_exact(&mut rest).await?;
                    }
                    0x04 => {
                        let mut rest = [0u8; 18];
                        stream.read_exact(&mut rest).await?;
                    }
                    other => return Err(anyhow!("invalid SOCKS5 reply ATYP {other}")),
                }
                Ok::<(), anyhow::Error>(())
            })
            .await
            .map_err(|_| anyhow!("SOCKS5 proxy handshake/connect timed out"))??;
        }
    }

    Ok(stream)
}

pub fn expand_tilde_path(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        return dirs::home_dir().unwrap_or_else(|| PathBuf::from(trimmed));
    }
    if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        if let Some(home) = dirs::home_dir() {
            let mut out = home;
            for part in rest.split(['/', '\\']).filter(|s| !s.is_empty()) {
                out.push(part);
            }
            return out;
        }
    }
    PathBuf::from(trimmed)
}

fn build_preferred(legacy_compat: bool) -> russh::Preferred {
    if !legacy_compat {
        return russh::Preferred::DEFAULT;
    }
    let mut pref = russh::Preferred::DEFAULT;
    let mut kex_list = pref.kex.to_vec();
    for alg in [
        russh::kex::DH_G14_SHA1,
        russh::kex::DH_GEX_SHA1,
        russh::kex::DH_G1_SHA1,
    ] {
        if !kex_list.contains(&alg) {
            kex_list.push(alg);
        }
    }
    let mut cipher_list = pref.cipher.to_vec();
    for alg in [
        russh::cipher::AES_256_CBC,
        russh::cipher::AES_192_CBC,
        russh::cipher::AES_128_CBC,
    ] {
        if !cipher_list.contains(&alg) {
            cipher_list.push(alg);
        }
    }
    let mut mac_list = pref.mac.to_vec();
    for alg in [russh::mac::HMAC_SHA1_ETM, russh::mac::HMAC_SHA1] {
        if !mac_list.contains(&alg) {
            mac_list.push(alg);
        }
    }
    pref.kex = Cow::Owned(kex_list);
    pref.cipher = Cow::Owned(cipher_list);
    pref.mac = Cow::Owned(mac_list);
    pref
}

fn prompt_looks_like_otp(prompt: &str) -> bool {
    let lower = prompt.to_ascii_lowercase();
    [
        "otp",
        "totp",
        "verification code",
        "authenticator",
        "2fa",
        "mfa",
        "one-time",
        "one time",
        "passcode",
        "dynamic",
        "token",
        "duo",
        "google",
        "验证码",
        "动态口令",
        "动态码",
        "令牌",
        "二次验证",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
}

fn prompt_looks_like_password(prompt: &str, echo: bool) -> bool {
    if echo || prompt_looks_like_otp(prompt) {
        return false;
    }
    let lower = prompt.to_ascii_lowercase();
    ["password", "passphrase", "passwd", "密码", "口令"]
        .iter()
        .any(|kw| lower.contains(kw))
}

enum AuthStepOutcome {
    Success,
    PartialSuccess,
    Failed,
}

/// Resolves companion OpenSSH user certificate paths (`<key>-cert.pub`, or `<stem>-cert.pub` for `.pem`/`.key`).
pub fn companion_certificate_candidates(key_path: &std::path::Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let raw = key_path.as_os_str().to_string_lossy();
    out.push(PathBuf::from(format!("{raw}-cert.pub")));
    if let (Some(parent), Some(stem), Some(ext)) = (
        key_path.parent(),
        key_path.file_stem().and_then(|s| s.to_str()),
        key_path.extension().and_then(|s| s.to_str()),
    ) {
        if ext.eq_ignore_ascii_case("pem") || ext.eq_ignore_ascii_case("key") {
            let alt = parent.join(format!("{stem}-cert.pub"));
            if !out.contains(&alt) {
                out.push(alt);
            }
        }
    }
    out
}

fn try_load_companion_certificate(key_path: &std::path::Path) -> Option<Certificate> {
    for cand in companion_certificate_candidates(key_path) {
        if cand.is_file() {
            match load_openssh_certificate(&cand) {
                Ok(cert) => {
                    log::info!(
                        "Loaded companion OpenSSH user certificate {}",
                        cand.display()
                    );
                    return Some(cert);
                }
                Err(err) => {
                    log::warn!(
                        "Ignoring unreadable OpenSSH certificate {}: {err}",
                        cand.display()
                    );
                }
            }
        }
    }
    None
}

async fn authenticate_key_with_optional_cert(
    handle: &mut client::Handle<ClientHandler>,
    username: &str,
    key: Arc<PrivateKey>,
    key_path: Option<&std::path::Path>,
) -> Result<AuthStepOutcome> {
    // 1. If a companion OpenSSH certificate (`<key>-cert.pub`) exists, try CA certificate auth first
    if let Some(cert) = key_path.and_then(try_load_companion_certificate) {
        match handle
            .authenticate_openssh_cert(username, key.clone(), cert)
            .await
        {
            Ok(AuthResult::Success) => return Ok(AuthStepOutcome::Success),
            Ok(AuthResult::Failure {
                partial_success: true,
                ..
            }) => return Ok(AuthStepOutcome::PartialSuccess),
            Ok(AuthResult::Failure { .. }) => {
                log::info!("OpenSSH certificate rejected by server; falling back to plain public key");
            }
            Err(err) => {
                log::warn!("OpenSSH certificate auth error ({err}); falling back to plain public key");
            }
        }
    }

    // 2. Standard public key auth
    let hash_alg = if key.algorithm().is_rsa() {
        handle
            .best_supported_rsa_hash()
            .await
            .ok()
            .flatten()
            .flatten()
    } else {
        None
    };
    let key_with_hash = PrivateKeyWithHashAlg::new(key, hash_alg);
    match handle.authenticate_publickey(username, key_with_hash).await? {
        AuthResult::Success => Ok(AuthStepOutcome::Success),
        AuthResult::Failure {
            partial_success: true,
            ..
        } => Ok(AuthStepOutcome::PartialSuccess),
        AuthResult::Failure { .. } => Ok(AuthStepOutcome::Failed),
    }
}

async fn try_default_ssh_keys(
    handle: &mut client::Handle<ClientHandler>,
    username: &str,
    passphrase: Option<&str>,
) -> AuthStepOutcome {
    let Some(home) = dirs::home_dir() else {
        return AuthStepOutcome::Failed;
    };
    let ssh_dir = home.join(".ssh");
    for candidate in ["id_ed25519", "id_rsa", "id_ecdsa"] {
        let path = ssh_dir.join(candidate);
        if !path.is_file() {
            continue;
        }
        let Ok(key) = load_secret_key(&path, passphrase) else {
            continue;
        };
        match authenticate_key_with_optional_cert(handle, username, Arc::new(key), Some(&path))
            .await
        {
            Ok(AuthStepOutcome::Success) => return AuthStepOutcome::Success,
            Ok(AuthStepOutcome::PartialSuccess) => return AuthStepOutcome::PartialSuccess,
            _ => {}
        }
    }
    AuthStepOutcome::Failed
}

#[cfg(any(unix, windows))]
async fn authenticate_with_agent_client<S>(
    handle: &mut client::Handle<ClientHandler>,
    username: &str,
    agent: &mut russh::keys::agent::client::AgentClient<S>,
) -> Result<AuthStepOutcome>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send,
{
    let identities = agent
        .request_identities()
        .await
        .map_err(|e| anyhow!("failed listing SSH agent identities: {e}"))?;
    if identities.is_empty() {
        return Err(anyhow!(
            "SSH agent is running but has no loaded keys (run `ssh-add` first)"
        ));
    }
    let rsa_hash = handle
        .best_supported_rsa_hash()
        .await
        .ok()
        .flatten()
        .flatten();
    for identity in identities {
        let res = match identity {
            russh::keys::agent::AgentIdentity::PublicKey { key, .. } => {
                let hash_alg = if key.algorithm().is_rsa() {
                    rsa_hash
                } else {
                    None
                };
                handle
                    .authenticate_publickey_with(username, key, hash_alg, agent)
                    .await
            }
            russh::keys::agent::AgentIdentity::Certificate { certificate, .. } => {
                let hash_alg = if certificate.algorithm().is_rsa() {
                    rsa_hash
                } else {
                    None
                };
                handle
                    .authenticate_certificate_with(username, certificate, hash_alg, agent)
                    .await
            }
        };
        match res {
            Ok(AuthResult::Success) => return Ok(AuthStepOutcome::Success),
            Ok(AuthResult::Failure {
                partial_success: true,
                ..
            }) => return Ok(AuthStepOutcome::PartialSuccess),
            Ok(AuthResult::Failure { .. }) => continue,
            Err(e) => {
                log::warn!("SSH agent key signing attempt failed: {e}");
                continue;
            }
        }
    }
    Ok(AuthStepOutcome::Failed)
}

async fn try_ssh_agent_auth(
    handle: &mut client::Handle<ClientHandler>,
    username: &str,
) -> Result<AuthStepOutcome> {
    #[cfg(unix)]
    {
        let mut agent = russh::keys::agent::client::AgentClient::connect_env()
            .await
            .map_err(|e| {
                anyhow!("failed connecting to SSH agent via SSH_AUTH_SOCK: {e}")
            })?;
        return authenticate_with_agent_client(handle, username, &mut agent).await;
    }

    #[cfg(windows)]
    {
        if let Ok(mut agent) = russh::keys::agent::client::AgentClient::connect_named_pipe(
            r"\\.\pipe\openssh-ssh-agent",
        )
        .await
        {
            return authenticate_with_agent_client(handle, username, &mut agent).await;
        }
        if let Ok(mut pageant) = russh::keys::agent::client::AgentClient::connect_pageant().await {
            return authenticate_with_agent_client(handle, username, &mut pageant).await;
        }
        Err(anyhow!(
            "no running Windows OpenSSH Agent (\\\\.\\pipe\\openssh-ssh-agent), 1Password SSH Agent, or Pageant found"
        ))
    }

    #[cfg(not(any(unix, windows)))]
    {
        let _ = (handle, username);
        Err(anyhow!("SSH agent authentication is not supported on this platform"))
    }
}

async fn run_keyboard_interactive(
    handle: &mut client::Handle<ClientHandler>,
    host: &HostConfig,
    saved_password: Option<&str>,
    auth_prompt_cb: Option<AuthPromptCallback>,
    pending_auth_prompts: PendingAuthMap,
) -> Result<bool> {
    let mut ki = match handle
        .authenticate_keyboard_interactive_start(&host.username, None::<String>)
        .await
    {
        Ok(resp) => resp,
        Err(_) => return Ok(false),
    };

    let mut password_sent = false;
    let mut totp_sent = false;

    for _ in 0..8 {
        match ki {
            KeyboardInteractiveAuthResponse::Success => return Ok(true),
            KeyboardInteractiveAuthResponse::Failure { .. } => return Ok(false),
            KeyboardInteractiveAuthResponse::InfoRequest {
                name,
                instructions,
                prompts,
            } => {
                if prompts.is_empty() {
                    ki = handle
                        .authenticate_keyboard_interactive_respond(Vec::new())
                        .await?;
                    continue;
                }

                // Only auto-answer a round if EVERY prompt unambiguously matches a saved credential
                // (never send saved password to OTP/MFA/JumpServer prompts!).
                let mut auto_answers: Vec<String> = Vec::with_capacity(prompts.len());
                let mut can_auto_answer = true;
                let mut used_pw_this_round = false;
                let mut used_totp_this_round = false;

                for item in &prompts {
                    if prompt_looks_like_otp(&item.prompt)
                        && !totp_sent
                        && !used_totp_this_round
                    {
                        let maybe_code = host
                            .totp_secret
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .and_then(|secret| {
                                crate::crypto::generate_totp_code(
                                    secret,
                                    chrono::Utc::now().timestamp().max(0) as u64,
                                )
                                .ok()
                            });
                        if let Some(code) = maybe_code {
                            auto_answers.push(code);
                            used_totp_this_round = true;
                            continue;
                        }
                    } else if prompt_looks_like_password(&item.prompt, item.echo)
                        && !password_sent
                        && !used_pw_this_round
                    {
                        let maybe_pw = saved_password.filter(|s| !s.is_empty());
                        if let Some(pw) = maybe_pw {
                            auto_answers.push(pw.to_string());
                            used_pw_this_round = true;
                            continue;
                        }
                    }
                    can_auto_answer = false;
                    break;
                }

                let mut responses = if can_auto_answer {
                    if used_pw_this_round {
                        password_sent = true;
                    }
                    if used_totp_this_round {
                        totp_sent = true;
                    }
                    auto_answers
                } else {
                    for s in &mut auto_answers {
                        s.zeroize();
                    }
                    let Some(cb) = auth_prompt_cb.as_ref() else {
                        return Err(anyhow!(
                            "interactive 2FA/OTP authentication required by {}@{} (configure host TOTP secret or connect interactively in ArcShell desktop)",
                            host.username,
                            host.host
                        ));
                    };

                    let prompt_id = Uuid::new_v4().to_string();
                    let (tx, rx) = oneshot::channel();
                    if let Ok(mut map) = pending_auth_prompts.lock() {
                        map.insert(prompt_id.clone(), tx);
                    }
                    let mut guard = AuthPromptCleanupGuard {
                        map: pending_auth_prompts.clone(),
                        id: prompt_id.clone(),
                    };

                    cb(AuthPromptEvent {
                        prompt_id,
                        host: host.host.clone(),
                        port: host.port,
                        username: host.username.clone(),
                        name,
                        instructions,
                        prompts: prompts
                            .iter()
                            .map(|p| AuthPromptItem {
                                prompt: p.prompt.clone(),
                                echo: p.echo,
                            })
                            .collect(),
                    });

                    let answer = tokio::time::timeout(Duration::from_secs(120), rx)
                        .await
                        .ok()
                        .and_then(|r| r.ok())
                        .flatten();
                    guard.disarm();

                    match answer {
                        Some(vals) => vals,
                        None => {
                            return Err(anyhow!(
                                "interactive authentication cancelled or timed out for {}@{}",
                                host.username,
                                host.host
                            ));
                        }
                    }
                };

                let next = handle
                    .authenticate_keyboard_interactive_respond(responses.clone())
                    .await;
                for s in &mut responses {
                    s.zeroize();
                }
                ki = next?;
            }
        }
    }
    Ok(false)
}

async fn authenticate_handle(
    handle: &mut client::Handle<ClientHandler>,
    host: &HostConfig,
    auth_prompt_cb: Option<AuthPromptCallback>,
    pending_auth_prompts: PendingAuthMap,
) -> Result<()> {
    match host.auth_type {
        AuthType::Password => {
            let mut pw = host.password.clone().unwrap_or_default();
            if pw.is_empty() {
                match try_default_ssh_keys(handle, &host.username, None).await {
                    AuthStepOutcome::Success => {
                        pw.zeroize();
                        return Ok(());
                    }
                    AuthStepOutcome::PartialSuccess => {
                        let ok = run_keyboard_interactive(
                            handle,
                            host,
                            None,
                            auth_prompt_cb,
                            pending_auth_prompts,
                        )
                        .await?;
                        pw.zeroize();
                        if ok {
                            return Ok(());
                        }
                        return Err(anyhow!(
                            "multi-factor authentication failed for {}@{}",
                            host.username,
                            host.host
                        ));
                    }
                    AuthStepOutcome::Failed => {}
                }
            }
            if !pw.is_empty() {
                match handle.authenticate_password(&host.username, &pw).await? {
                    AuthResult::Success => {
                        pw.zeroize();
                        return Ok(());
                    }
                    AuthResult::Failure {
                        partial_success: true,
                        ..
                    } => {
                        // Password accepted, server demands second factor (OTP/MFA).
                        // Never resend the password into the 2FA prompt.
                        let ok = run_keyboard_interactive(
                            handle,
                            host,
                            None,
                            auth_prompt_cb,
                            pending_auth_prompts,
                        )
                        .await?;
                        pw.zeroize();
                        if ok {
                            return Ok(());
                        }
                        return Err(anyhow!(
                            "2FA/OTP verification failed for {}@{}",
                            host.username,
                            host.host
                        ));
                    }
                    AuthResult::Failure { .. } => {}
                }
            }

            // Fallback to keyboard-interactive (PAM, JumpServer, 2FA/OTP)
            let saved_pw = if pw.is_empty() {
                None
            } else {
                Some(pw.as_str())
            };
            let ki_res = run_keyboard_interactive(
                handle,
                host,
                saved_pw,
                auth_prompt_cb,
                pending_auth_prompts,
            )
            .await;
            pw.zeroize();
            match ki_res {
                Ok(true) => Ok(()),
                Ok(false) => Err(anyhow!(
                    "authentication failed for {}@{}",
                    host.username,
                    host.host
                )),
                Err(e) => Err(e),
            }
        }
        AuthType::PrivateKey => {
            let pass = host
                .passphrase
                .as_deref()
                .filter(|s| !s.is_empty());
            let step = if let Some(pem) = host
                .private_key_pem
                .as_deref()
                .filter(|s| !s.trim().is_empty())
            {
                let key =
                    decode_secret_key(pem, pass).context("failed decoding private key PEM")?;
                let hash_alg = if key.algorithm().is_rsa() {
                    handle
                        .best_supported_rsa_hash()
                        .await
                        .ok()
                        .flatten()
                        .flatten()
                } else {
                    None
                };
                let key_with_hash = PrivateKeyWithHashAlg::new(Arc::new(key), hash_alg);
                match handle
                    .authenticate_publickey(&host.username, key_with_hash)
                    .await?
                {
                    AuthResult::Success => AuthStepOutcome::Success,
                    AuthResult::Failure {
                        partial_success: true,
                        ..
                    } => AuthStepOutcome::PartialSuccess,
                    AuthResult::Failure { .. } => AuthStepOutcome::Failed,
                }
            } else if let Some(path) = host
                .private_key_path
                .as_deref()
                .filter(|s| !s.trim().is_empty())
            {
                let resolved = expand_tilde_path(path);
                let key = load_secret_key(&resolved, pass).with_context(|| {
                    format!("failed loading private key file {}", resolved.display())
                })?;
                authenticate_key_with_optional_cert(
                    handle,
                    &host.username,
                    Arc::new(key),
                    Some(&resolved),
                )
                .await?
            } else {
                match try_default_ssh_keys(handle, &host.username, pass).await {
                    AuthStepOutcome::Success => AuthStepOutcome::Success,
                    AuthStepOutcome::PartialSuccess => AuthStepOutcome::PartialSuccess,
                    AuthStepOutcome::Failed => {
                        return Err(anyhow!(
                            "private key path, PEM, or readable ~/.ssh default key is required"
                        ));
                    }
                }
            };

            match step {
                AuthStepOutcome::Success => Ok(()),
                AuthStepOutcome::PartialSuccess => {
                    // Key accepted; continue into 2FA / OTP keyboard-interactive round.
                    if run_keyboard_interactive(
                        handle,
                        host,
                        host.password.as_deref(),
                        auth_prompt_cb,
                        pending_auth_prompts,
                    )
                    .await?
                    {
                        Ok(())
                    } else {
                        Err(anyhow!(
                            "public key accepted, but 2FA/OTP verification failed for {}@{}",
                            host.username,
                            host.host
                        ))
                    }
                }
                AuthStepOutcome::Failed => Err(anyhow!(
                    "public key authentication rejected for {}@{}",
                    host.username,
                    host.host
                )),
            }
        }
        AuthType::Agent => {
            match try_ssh_agent_auth(handle, &host.username).await? {
                AuthStepOutcome::Success => Ok(()),
                AuthStepOutcome::PartialSuccess => {
                    if run_keyboard_interactive(
                        handle,
                        host,
                        host.password.as_deref(),
                        auth_prompt_cb,
                        pending_auth_prompts,
                    )
                    .await?
                    {
                        Ok(())
                    } else {
                        Err(anyhow!(
                            "SSH agent key accepted, but 2FA/OTP verification failed for {}@{}",
                            host.username,
                            host.host
                        ))
                    }
                }
                AuthStepOutcome::Failed => Err(anyhow!(
                    "SSH agent authentication rejected for {}@{}",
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
            pending_prompts: Arc::new(std::sync::Mutex::new(HashMap::new())),
            on_host_key_prompt: None,
            remote_forwards: Arc::new(RwLock::new(HashMap::new())),
            forward_agent: false,
        };
        assert!(!handler.check_server_key(&pub1).await.unwrap());

        // With callback accepting prompt, key is saved and subsequent match succeeds
        let prompts = handler.pending_prompts.clone();
        let mgr_prompts = prompts.clone();
        handler.on_host_key_prompt = Some(Arc::new(move |evt| {
            let p = mgr_prompts.clone();
            tokio::spawn(async move {
                if let Ok(mut g) = p.lock() {
                    if let Some(tx) = g.remove(&evt.prompt_id) {
                        let _ = tx.send(true);
                    }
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

    #[test]
    fn parses_http_and_socks5_proxy_urls() {
        let http = parse_proxy_url("http://127.0.0.1:7890").unwrap();
        assert_eq!(http.kind, ProxyKind::HttpConnect);
        assert_eq!(http.host, "127.0.0.1");
        assert_eq!(http.port, 7890);
        assert!(http.username.is_none());

        let socks = parse_proxy_url("socks5h://alice:s%40cret@proxy.internal:1080/").unwrap();
        assert_eq!(socks.kind, ProxyKind::Socks5);
        assert_eq!(socks.host, "proxy.internal");
        assert_eq!(socks.port, 1080);
        assert_eq!(socks.username.as_deref(), Some("alice"));
        assert_eq!(socks.password.as_deref(), Some("s@cret"));

        let ipv6 = parse_proxy_url("socks5://[::1]:10808").unwrap();
        assert_eq!(ipv6.host, "::1");
        assert_eq!(ipv6.port, 10808);

        assert!(parse_proxy_url("ftp://1.2.3.4:21").is_err());
        assert!(parse_proxy_url("http://127.0.0.1").is_err());
        assert!(parse_proxy_url("socks5://127.0.0.1:0").is_err());
    }

    #[test]
    fn expands_tilde_paths() {
        let p = expand_tilde_path("~/.ssh/id_ed25519");
        if let Some(home) = dirs::home_dir() {
            assert_eq!(p, home.join(".ssh").join("id_ed25519"));
            assert_eq!(expand_tilde_path("~"), home);
        }
        assert_eq!(
            expand_tilde_path("/etc/ssh/key"),
            PathBuf::from("/etc/ssh/key")
        );
    }

    #[tokio::test]
    async fn pending_prompt_cleaned_up_on_timeout() {
        let dir = std::env::temp_dir().join(format!("arcshell_prompt_drop_{}", Uuid::new_v4()));
        let storage = Arc::new(StorageManager::init(dir.clone()).unwrap());
        let pub1 = PublicKeyOrCertificate::from(PublicKey::new(
            KeyData::Ed25519(Ed25519PublicKey([9u8; 32])),
            "timeout-test",
        ));

        let pending_prompts = Arc::new(std::sync::Mutex::new(HashMap::new()));
        let mut handler = ClientHandler {
            host: "10.9.9.9".into(),
            port: 22,
            storage,
            pending_prompts: pending_prompts.clone(),
            on_host_key_prompt: Some(Arc::new(|_evt| {
                // Intentionally never resolve
            })),
            remote_forwards: Arc::new(RwLock::new(HashMap::new())),
            forward_agent: false,
        };

        let timed = tokio::time::timeout(
            Duration::from_millis(40),
            handler.check_server_key(&pub1),
        )
        .await;
        assert!(timed.is_err());
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(pending_prompts.lock().unwrap().is_empty());

        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn substitutes_snippet_variables_without_touching_docker_templates() {
        let mut vars = HashMap::new();
        vars.insert("service".into(), "nginx".into());
        let cmd = "docker ps --format '{{.Names}}' && journalctl -u {{service:app}} -n {{lines:150}}";
        let rendered = substitute_snippet_vars(cmd, &vars);
        assert_eq!(
            rendered,
            "docker ps --format '{{.Names}}' && journalctl -u nginx -n 150"
        );
    }

    #[test]
    fn distinguishes_otp_and_password_prompts_and_legacy_preferred() {
        assert!(prompt_looks_like_otp("Verification code: "));
        assert!(prompt_looks_like_otp("请输入动态口令 (OTP):"));
        assert!(!prompt_looks_like_password("请输入动态口令 (OTP):", false));
        assert!(prompt_looks_like_password("Password: ", false));
        assert!(!prompt_looks_like_password("Password: ", true));

        let modern = build_preferred(false);
        assert!(!modern.kex.contains(&russh::kex::DH_G14_SHA1));
        let legacy = build_preferred(true);
        assert!(legacy.kex.contains(&russh::kex::DH_G14_SHA1));
        assert!(legacy.cipher.contains(&russh::cipher::AES_128_CBC));
        assert!(legacy.mac.contains(&russh::mac::HMAC_SHA1));
    }

    #[test]
    fn resolves_openssh_companion_certificate_candidates() {
        let c1 = companion_certificate_candidates(std::path::Path::new("/home/ops/.ssh/id_ed25519"));
        assert_eq!(c1, vec![PathBuf::from("/home/ops/.ssh/id_ed25519-cert.pub")]);

        let c2 = companion_certificate_candidates(std::path::Path::new("/home/ops/.ssh/prod.pem"));
        assert_eq!(c2.len(), 2);
        assert!(c2.iter().any(|p| p.ends_with("prod.pem-cert.pub")));
        assert!(c2.iter().any(|p| p.ends_with("prod-cert.pub")));
    }
}
