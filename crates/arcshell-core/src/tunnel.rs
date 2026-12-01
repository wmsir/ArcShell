use crate::models::{CreateTunnelRequest, TunnelInfo, TunnelKind, TunnelStatus};
use crate::ssh::{RemoteForwardHandler, RemoteForwardTarget, SshManager};
use anyhow::{anyhow, Context, Result};
use chrono::Utc;
use std::collections::HashMap;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::atomic::{AtomicU16, AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, RwLock};
use uuid::Uuid;

pub type TunnelUpdateCallback = Arc<dyn Fn(TunnelInfo) + Send + Sync>;

struct TunnelEntry {
    id: String,
    session_id: String,
    name: String,
    kind: TunnelKind,
    local_host: String,
    local_port: u16,
    remote_host: String,
    remote_port: AtomicU16,
    created_at: i64,
    active_connections: AtomicU32,
    bytes_tx: AtomicU64,
    bytes_rx: AtomicU64,
    status: RwLock<TunnelStatus>,
    error: RwLock<Option<String>>,
    shutdown_tx: watch::Sender<bool>,
    on_update: Option<TunnelUpdateCallback>,
}

impl TunnelEntry {
    async fn snapshot(&self) -> TunnelInfo {
        TunnelInfo {
            id: self.id.clone(),
            session_id: self.session_id.clone(),
            name: self.name.clone(),
            kind: self.kind.clone(),
            local_host: self.local_host.clone(),
            local_port: self.local_port,
            remote_host: self.remote_host.clone(),
            remote_port: self.remote_port.load(Ordering::Relaxed),
            active_connections: self.active_connections.load(Ordering::Relaxed),
            bytes_tx: self.bytes_tx.load(Ordering::Relaxed),
            bytes_rx: self.bytes_rx.load(Ordering::Relaxed),
            status: self.status.read().await.clone(),
            error: self.error.read().await.clone(),
            created_at: self.created_at,
        }
    }

    async fn emit(&self) {
        if let Some(cb) = &self.on_update {
            cb(self.snapshot().await);
        }
    }
}

pub struct TunnelManager {
    ssh: Arc<SshManager>,
    tunnels: Arc<RwLock<HashMap<String, Arc<TunnelEntry>>>>,
}

impl TunnelManager {
    pub fn new(ssh: Arc<SshManager>) -> Self {
        Self {
            ssh,
            tunnels: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub async fn list_tunnels(&self, session_id: Option<&str>) -> Vec<TunnelInfo> {
        let entries: Vec<Arc<TunnelEntry>> = {
            let guard = self.tunnels.read().await;
            guard
                .values()
                .filter(|e| session_id.is_none_or(|sid| e.session_id == sid))
                .cloned()
                .collect()
        };
        let mut out = Vec::with_capacity(entries.len());
        for entry in entries {
            out.push(entry.snapshot().await);
        }
        out.sort_by_key(|a| a.created_at);
        out
    }

    pub async fn create_tunnel(
        &self,
        req: CreateTunnelRequest,
        on_update: Option<TunnelUpdateCallback>,
    ) -> Result<TunnelInfo> {
        let validated = validate_tunnel_request(&req)?;
        let session = self.ssh.get_session(&req.session_id).await?;
        let id = Uuid::new_v4().to_string();
        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

        let default_name = match validated.kind {
            TunnelKind::Local => format!(
                "{}:{} -> {}:{}",
                validated.local_host,
                validated.local_port,
                validated.remote_host,
                validated.remote_port
            ),
            TunnelKind::Remote => format!(
                "R {}:{} -> {}:{}",
                validated.remote_host,
                validated.remote_port,
                validated.local_host,
                validated.local_port
            ),
            TunnelKind::Dynamic => format!(
                "SOCKS5 {}:{}",
                validated.local_host, validated.local_port
            ),
        };
        let name = req
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or(default_name);

        let entry = Arc::new(TunnelEntry {
            id: id.clone(),
            session_id: req.session_id.clone(),
            name,
            kind: validated.kind.clone(),
            local_host: validated.local_host.clone(),
            local_port: validated.local_port,
            remote_host: validated.remote_host.clone(),
            remote_port: AtomicU16::new(validated.remote_port),
            created_at: Utc::now().timestamp(),
            active_connections: AtomicU32::new(0),
            bytes_tx: AtomicU64::new(0),
            bytes_rx: AtomicU64::new(0),
            status: RwLock::new(TunnelStatus::Active),
            error: RwLock::new(None),
            shutdown_tx,
            on_update,
        });

        match validated.kind {
            TunnelKind::Local | TunnelKind::Dynamic => {
                {
                    let guard = self.tunnels.read().await;
                    for existing in guard.values() {
                        if matches!(existing.kind, TunnelKind::Local | TunnelKind::Dynamic)
                            && existing.local_host == validated.local_host
                            && existing.local_port == validated.local_port
                        {
                            return Err(anyhow!(
                                "local endpoint {}:{} is already forwarded",
                                validated.local_host,
                                validated.local_port
                            ));
                        }
                    }
                }

                let listener =
                    TcpListener::bind((validated.local_host.as_str(), validated.local_port))
                        .await
                        .with_context(|| {
                            format!(
                                "failed binding local port {}:{}",
                                validated.local_host, validated.local_port
                            )
                        })?;

                self.tunnels.write().await.insert(id, entry.clone());
                let info = entry.snapshot().await;
                entry.emit().await;

                let entry_loop = entry.clone();
                let is_dynamic = validated.kind == TunnelKind::Dynamic;
                tokio::spawn(async move {
                    loop {
                        tokio::select! {
                            biased;
                            changed = shutdown_rx.changed() => {
                                if changed.is_err() || *shutdown_rx.borrow() {
                                    break;
                                }
                            }
                            accept_res = listener.accept() => {
                                match accept_res {
                                    Ok((mut tcp_stream, peer_addr)) => {
                                        let _ = tcp_stream.set_nodelay(true);
                                        let conn_entry = entry_loop.clone();
                                        let conn_session = session.clone();
                                        let mut conn_shutdown = entry_loop.shutdown_tx.subscribe();
                                        conn_entry.active_connections.fetch_add(1, Ordering::Relaxed);
                                        conn_entry.emit().await;

                                        tokio::spawn(async move {
                                            if is_dynamic {
                                                let hs = tokio::time::timeout(
                                                    Duration::from_secs(10),
                                                    socks5_handshake(&mut tcp_stream),
                                                )
                                                .await;
                                                match hs {
                                                    Ok(Ok((target_host, target_port))) => {
                                                        let channel_res = tokio::time::timeout(
                                                            Duration::from_secs(15),
                                                            conn_session.handle.channel_open_direct_tcpip(
                                                                &target_host,
                                                                target_port as u32,
                                                                &peer_addr.ip().to_string(),
                                                                peer_addr.port() as u32,
                                                            ),
                                                        )
                                                        .await;
                                                        match channel_res {
                                                            Ok(Ok(channel)) => {
                                                                *conn_entry.error.write().await = None;
                                                                let reply = [0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0];
                                                                if tcp_stream.write_all(&reply).await.is_ok() {
                                                                    relay_bidirectional(
                                                                        tcp_stream,
                                                                        channel.into_stream(),
                                                                        &conn_entry,
                                                                        &mut conn_shutdown,
                                                                    )
                                                                    .await;
                                                                }
                                                            }
                                                            Ok(Err(e)) => {
                                                                let _ = tcp_stream
                                                                    .write_all(&[0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
                                                                    .await;
                                                                *conn_entry.error.write().await = Some(format!(
                                                                    "SOCKS5 direct-tcpip failed to {target_host}:{target_port}: {e}"
                                                                ));
                                                            }
                                                            Err(_) => {
                                                                let _ = tcp_stream
                                                                    .write_all(&[0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
                                                                    .await;
                                                                *conn_entry.error.write().await = Some(format!(
                                                                    "SOCKS5 direct-tcpip timed out to {target_host}:{target_port}"
                                                                ));
                                                            }
                                                        }
                                                    }
                                                    Ok(Err(e)) => {
                                                        *conn_entry.error.write().await =
                                                            Some(format!("SOCKS5 handshake failed: {e}"));
                                                    }
                                                    Err(_) => {
                                                        *conn_entry.error.write().await =
                                                            Some("SOCKS5 handshake timed out".to_string());
                                                    }
                                                }
                                            } else {
                                                let channel_res = tokio::time::timeout(
                                                    Duration::from_secs(15),
                                                    conn_session.handle.channel_open_direct_tcpip(
                                                        &conn_entry.remote_host,
                                                        conn_entry.remote_port.load(Ordering::Relaxed) as u32,
                                                        &peer_addr.ip().to_string(),
                                                        peer_addr.port() as u32,
                                                    ),
                                                )
                                                .await;
                                                match channel_res {
                                                    Ok(Ok(channel)) => {
                                                        *conn_entry.error.write().await = None;
                                                        relay_bidirectional(
                                                            tcp_stream,
                                                            channel.into_stream(),
                                                            &conn_entry,
                                                            &mut conn_shutdown,
                                                        )
                                                        .await;
                                                    }
                                                    Ok(Err(e)) => {
                                                        *conn_entry.error.write().await = Some(format!(
                                                            "direct-tcpip failed to {}:{}: {e}",
                                                            conn_entry.remote_host,
                                                            conn_entry.remote_port.load(Ordering::Relaxed)
                                                        ));
                                                    }
                                                    Err(_) => {
                                                        *conn_entry.error.write().await = Some(format!(
                                                            "direct-tcpip timed out to {}:{}",
                                                            conn_entry.remote_host,
                                                            conn_entry.remote_port.load(Ordering::Relaxed)
                                                        ));
                                                    }
                                                }
                                            }

                                            conn_entry.active_connections.fetch_sub(1, Ordering::Relaxed);
                                            conn_entry.emit().await;
                                        });
                                    }
                                    Err(e) => {
                                        *entry_loop.status.write().await = TunnelStatus::Error;
                                        *entry_loop.error.write().await = Some(format!("accept failed: {e}"));
                                        entry_loop.emit().await;
                                        break;
                                    }
                                }
                            }
                        }
                    }
                });

                Ok(info)
            }
            TunnelKind::Remote => {
                if validated.remote_port != 0 {
                    let rf = session.remote_forwards.read().await;
                    if rf.contains_key(&(validated.remote_host.clone(), validated.remote_port)) {
                        return Err(anyhow!(
                            "remote endpoint {}:{} is already forwarded on this session",
                            validated.remote_host,
                            validated.remote_port
                        ));
                    }
                }

                let entry_cb = entry.clone();
                let on_channel: RemoteForwardHandler = Arc::new(move |channel| {
                    let conn_entry = entry_cb.clone();
                    let mut conn_shutdown = entry_cb.shutdown_tx.subscribe();
                    tokio::spawn(async move {
                        conn_entry.active_connections.fetch_add(1, Ordering::Relaxed);
                        conn_entry.emit().await;

                        match tokio::time::timeout(
                            Duration::from_secs(15),
                            TcpStream::connect((
                                conn_entry.local_host.as_str(),
                                conn_entry.local_port,
                            )),
                        )
                        .await
                        {
                            Ok(Ok(tcp_stream)) => {
                                *conn_entry.error.write().await = None;
                                let _ = tcp_stream.set_nodelay(true);
                                relay_bidirectional(
                                    tcp_stream,
                                    channel.into_stream(),
                                    &conn_entry,
                                    &mut conn_shutdown,
                                )
                                .await;
                            }
                            Ok(Err(e)) => {
                                *conn_entry.error.write().await = Some(format!(
                                    "remote forward target {}:{} unreachable: {e}",
                                    conn_entry.local_host, conn_entry.local_port
                                ));
                            }
                            Err(_) => {
                                *conn_entry.error.write().await = Some(format!(
                                    "remote forward target {}:{} timed out",
                                    conn_entry.local_host, conn_entry.local_port
                                ));
                            }
                        }

                        conn_entry.active_connections.fetch_sub(1, Ordering::Relaxed);
                        conn_entry.emit().await;
                    });
                });

                let initial_key = (validated.remote_host.clone(), validated.remote_port);
                if validated.remote_port != 0 {
                    let mut rf = session.remote_forwards.write().await;
                    rf.insert(
                        initial_key.clone(),
                        RemoteForwardTarget {
                            tunnel_id: id.clone(),
                            bind_addr: validated.remote_host.clone(),
                            remote_port: validated.remote_port,
                            on_channel: on_channel.clone(),
                        },
                    );
                }

                let fwd_res = tokio::time::timeout(
                    Duration::from_secs(15),
                    session
                        .handle
                        .tcpip_forward(&validated.remote_host, validated.remote_port as u32),
                )
                .await
                .map_err(|_| {
                    anyhow!(
                        "remote tcpip-forward timed out on {}:{}",
                        validated.remote_host,
                        validated.remote_port
                    )
                })?;

                match fwd_res {
                    Ok(assigned_port) => {
                        let actual_remote_port = if assigned_port > 0 && assigned_port <= 65535 {
                            assigned_port as u16
                        } else {
                            validated.remote_port
                        };
                        if actual_remote_port == 0 {
                            if validated.remote_port != 0 {
                                session.remote_forwards.write().await.remove(&initial_key);
                            }
                            return Err(anyhow!(
                                "remote server did not return an assigned forwarding port"
                            ));
                        }
                        entry.remote_port.store(actual_remote_port, Ordering::Relaxed);
                        if actual_remote_port != validated.remote_port || validated.remote_port == 0 {
                            let mut rf = session.remote_forwards.write().await;
                            if validated.remote_port != 0 {
                                rf.remove(&initial_key);
                            }
                            rf.insert(
                                (validated.remote_host.clone(), actual_remote_port),
                                RemoteForwardTarget {
                                    tunnel_id: id.clone(),
                                    bind_addr: validated.remote_host.clone(),
                                    remote_port: actual_remote_port,
                                    on_channel,
                                },
                            );
                        }
                    }
                    Err(e) => {
                        if validated.remote_port != 0 {
                            session.remote_forwards.write().await.remove(&initial_key);
                        }
                        return Err(anyhow!(
                            "remote tcpip-forward failed on {}:{}: {e}",
                            validated.remote_host,
                            validated.remote_port
                        ));
                    }
                }

                self.tunnels.write().await.insert(id, entry.clone());
                let info = entry.snapshot().await;
                entry.emit().await;
                Ok(info)
            }
        }
    }

    pub async fn stop_tunnel(&self, tunnel_id: &str) -> Result<()> {
        let entry = self
            .tunnels
            .write()
            .await
            .remove(tunnel_id)
            .ok_or_else(|| anyhow!("tunnel not found: {tunnel_id}"))?;
        if entry.kind == TunnelKind::Remote {
            let actual_port = entry.remote_port.load(Ordering::Relaxed);
            if let Ok(session) = self.ssh.get_session(&entry.session_id).await {
                session
                    .remote_forwards
                    .write()
                    .await
                    .remove(&(entry.remote_host.clone(), actual_port));
                let _ = tokio::time::timeout(
                    Duration::from_secs(5),
                    session
                        .handle
                        .cancel_tcpip_forward(&entry.remote_host, actual_port as u32),
                )
                .await;
            }
        }
        *entry.status.write().await = TunnelStatus::Stopped;
        let _ = entry.shutdown_tx.send(true);
        entry.emit().await;
        Ok(())
    }

    pub async fn stop_session_tunnels(&self, session_id: &str) {
        let removed: Vec<Arc<TunnelEntry>> = {
            let mut guard = self.tunnels.write().await;
            let ids: Vec<String> = guard
                .iter()
                .filter(|(_, e)| e.session_id == session_id)
                .map(|(k, _)| k.clone())
                .collect();
            ids.into_iter().filter_map(|id| guard.remove(&id)).collect()
        };
        let session_opt = self.ssh.get_session(session_id).await.ok();
        for entry in removed {
            if entry.kind == TunnelKind::Remote {
                let actual_port = entry.remote_port.load(Ordering::Relaxed);
                if let Some(session) = &session_opt {
                    session
                        .remote_forwards
                        .write()
                        .await
                        .remove(&(entry.remote_host.clone(), actual_port));
                    let _ = tokio::time::timeout(
                        Duration::from_secs(5),
                        session
                            .handle
                            .cancel_tcpip_forward(&entry.remote_host, actual_port as u32),
                    )
                    .await;
                }
            }
            *entry.status.write().await = TunnelStatus::Stopped;
            let _ = entry.shutdown_tx.send(true);
            entry.emit().await;
        }
    }
}

pub async fn socks5_handshake<S>(stream: &mut S) -> Result<(String, u16)>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let mut hdr = [0u8; 2];
    stream.read_exact(&mut hdr).await?;
    if hdr[0] != 0x05 {
        return Err(anyhow!("invalid SOCKS version {}", hdr[0]));
    }
    let nmethods = hdr[1] as usize;
    if nmethods == 0 {
        let _ = stream.write_all(&[0x05, 0xFF]).await;
        return Err(anyhow!("SOCKS5 client offered zero auth methods"));
    }
    let mut methods = vec![0u8; nmethods];
    stream.read_exact(&mut methods).await?;
    if !methods.contains(&0x00) {
        let _ = stream.write_all(&[0x05, 0xFF]).await;
        return Err(anyhow!("SOCKS5 client does not support No-Auth (0x00)"));
    }
    stream.write_all(&[0x05, 0x00]).await?;

    let mut req_hdr = [0u8; 4];
    stream.read_exact(&mut req_hdr).await?;
    if req_hdr[0] != 0x05 {
        return Err(anyhow!("invalid SOCKS5 request version {}", req_hdr[0]));
    }
    if req_hdr[1] != 0x01 {
        let _ = stream
            .write_all(&[0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
            .await;
        return Err(anyhow!("unsupported SOCKS5 command {}", req_hdr[1]));
    }

    let target_host = match req_hdr[3] {
        0x01 => {
            let mut ip = [0u8; 4];
            stream.read_exact(&mut ip).await?;
            Ipv4Addr::from(ip).to_string()
        }
        0x03 => {
            let mut len_buf = [0u8; 1];
            stream.read_exact(&mut len_buf).await?;
            let len = len_buf[0] as usize;
            if len == 0 {
                let _ = stream
                    .write_all(&[0x05, 0x04, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
                    .await;
                return Err(anyhow!("empty SOCKS5 domain"));
            }
            let mut domain = vec![0u8; len];
            stream.read_exact(&mut domain).await?;
            let host = String::from_utf8(domain).context("non-UTF8 SOCKS5 domain")?;
            if !is_valid_host_token(&host) {
                let _ = stream
                    .write_all(&[0x05, 0x04, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
                    .await;
                return Err(anyhow!("invalid SOCKS5 domain '{host}'"));
            }
            host
        }
        0x04 => {
            let mut ip = [0u8; 16];
            stream.read_exact(&mut ip).await?;
            Ipv6Addr::from(ip).to_string()
        }
        atyp => {
            let _ = stream
                .write_all(&[0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
                .await;
            return Err(anyhow!("unsupported SOCKS5 ATYP {atyp}"));
        }
    };

    let mut port_buf = [0u8; 2];
    stream.read_exact(&mut port_buf).await?;
    let target_port = u16::from_be_bytes(port_buf);
    if target_port == 0 {
        let _ = stream
            .write_all(&[0x05, 0x04, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
            .await;
        return Err(anyhow!("SOCKS5 target port cannot be 0"));
    }

    Ok((target_host, target_port))
}

async fn relay_bidirectional<S>(
    tcp_stream: TcpStream,
    ssh_stream: S,
    entry: &Arc<TunnelEntry>,
    shutdown_rx: &mut watch::Receiver<bool>,
) where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let (mut tcp_r, mut tcp_w) = tcp_stream.into_split();
    let (mut ssh_r, mut ssh_w) = tokio::io::split(ssh_stream);
    let mut tx_shutdown = shutdown_rx.clone();
    let mut rx_shutdown = shutdown_rx.clone();

    let entry_tx = entry.clone();
    let up = async move {
        let mut buf = vec![0u8; 64 * 1024];
        let mut last_emit = Instant::now();
        loop {
            tokio::select! {
                biased;
                changed = tx_shutdown.changed() => {
                    if changed.is_err() || *tx_shutdown.borrow() {
                        break;
                    }
                }
                res = tcp_r.read(&mut buf) => {
                    match res {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let write_ok = tokio::select! {
                                biased;
                                changed = tx_shutdown.changed() => {
                                    let _ = changed;
                                    false
                                }
                                w = ssh_w.write_all(&buf[..n]) => w.is_ok(),
                            };
                            if !write_ok {
                                break;
                            }
                            entry_tx.bytes_tx.fetch_add(n as u64, Ordering::Relaxed);
                            if last_emit.elapsed() >= Duration::from_millis(250) {
                                entry_tx.emit().await;
                                last_emit = Instant::now();
                            }
                        }
                    }
                }
            }
        }
        let _ = ssh_w.shutdown().await;
    };

    let entry_rx = entry.clone();
    let down = async move {
        let mut buf = vec![0u8; 64 * 1024];
        let mut last_emit = Instant::now();
        loop {
            tokio::select! {
                biased;
                changed = rx_shutdown.changed() => {
                    if changed.is_err() || *rx_shutdown.borrow() {
                        break;
                    }
                }
                res = ssh_r.read(&mut buf) => {
                    match res {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let write_ok = tokio::select! {
                                biased;
                                changed = rx_shutdown.changed() => {
                                    let _ = changed;
                                    false
                                }
                                w = tcp_w.write_all(&buf[..n]) => w.is_ok(),
                            };
                            if !write_ok {
                                break;
                            }
                            entry_rx.bytes_rx.fetch_add(n as u64, Ordering::Relaxed);
                            if last_emit.elapsed() >= Duration::from_millis(250) {
                                entry_rx.emit().await;
                                last_emit = Instant::now();
                            }
                        }
                    }
                }
            }
        }
        let _ = tcp_w.shutdown().await;
    };

    tokio::join!(up, down);
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedTunnel {
    pub kind: TunnelKind,
    pub local_host: String,
    pub local_port: u16,
    pub remote_host: String,
    pub remote_port: u16,
}

pub fn validate_tunnel_request(req: &CreateTunnelRequest) -> Result<ValidatedTunnel> {
    if req.session_id.trim().is_empty() {
        return Err(anyhow!("sessionId cannot be empty"));
    }
    let local_host = if req.local_host.trim().is_empty() {
        "127.0.0.1".to_string()
    } else {
        req.local_host.trim().to_string()
    };
    if !is_valid_host_token(&local_host) {
        return Err(anyhow!("invalid localHost: '{local_host}'"));
    }
    if req.local_port == 0 {
        return Err(anyhow!("localPort must be between 1 and 65535"));
    }

    match req.kind {
        TunnelKind::Local => {
            let remote_host = req.remote_host.trim().to_string();
            if remote_host.is_empty() || !is_valid_host_token(&remote_host) {
                return Err(anyhow!("invalid remoteHost: '{remote_host}'"));
            }
            if req.remote_port == 0 {
                return Err(anyhow!("remotePort must be between 1 and 65535"));
            }
            Ok(ValidatedTunnel {
                kind: TunnelKind::Local,
                local_host,
                local_port: req.local_port,
                remote_host,
                remote_port: req.remote_port,
            })
        }
        TunnelKind::Remote => {
            let remote_host = if req.remote_host.trim().is_empty() {
                "127.0.0.1".to_string()
            } else {
                req.remote_host.trim().to_string()
            };
            if !is_valid_host_token(&remote_host) {
                return Err(anyhow!("invalid remoteHost: '{remote_host}'"));
            }
            // remote_port == 0 is valid for -R (requests server-assigned ephemeral port)
            Ok(ValidatedTunnel {
                kind: TunnelKind::Remote,
                local_host,
                local_port: req.local_port,
                remote_host,
                remote_port: req.remote_port,
            })
        }
        TunnelKind::Dynamic => Ok(ValidatedTunnel {
            kind: TunnelKind::Dynamic,
            local_host,
            local_port: req.local_port,
            remote_host: "SOCKS5".to_string(),
            remote_port: 0,
        }),
    }
}

fn is_valid_host_token(host: &str) -> bool {
    !host.is_empty()
        && !host
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == '/')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_local_remote_and_dynamic_tunnel_requests() {
        let valid_local = CreateTunnelRequest {
            session_id: "sess-1".into(),
            name: None,
            kind: TunnelKind::Local,
            local_host: "".into(),
            local_port: 15432,
            remote_host: "127.0.0.1".into(),
            remote_port: 5432,
        };
        let v = validate_tunnel_request(&valid_local).unwrap();
        assert_eq!(v.kind, TunnelKind::Local);
        assert_eq!(v.local_host, "127.0.0.1");
        assert_eq!(v.local_port, 15432);
        assert_eq!(v.remote_host, "127.0.0.1");
        assert_eq!(v.remote_port, 5432);

        let valid_remote = CreateTunnelRequest {
            kind: TunnelKind::Remote,
            remote_host: "".into(),
            ..valid_local.clone()
        };
        let vr = validate_tunnel_request(&valid_remote).unwrap();
        assert_eq!(vr.kind, TunnelKind::Remote);
        assert_eq!(vr.remote_host, "127.0.0.1");

        let valid_dyn = CreateTunnelRequest {
            kind: TunnelKind::Dynamic,
            local_port: 1080,
            remote_host: "".into(),
            remote_port: 0,
            ..valid_local.clone()
        };
        let vd = validate_tunnel_request(&valid_dyn).unwrap();
        assert_eq!(vd.kind, TunnelKind::Dynamic);
        assert_eq!(vd.local_port, 1080);

        let zero_local_port = CreateTunnelRequest {
            local_port: 0,
            ..valid_local.clone()
        };
        assert!(validate_tunnel_request(&zero_local_port).is_err());

        let valid_remote_ephemeral = CreateTunnelRequest {
            kind: TunnelKind::Remote,
            remote_host: "".into(),
            remote_port: 0,
            ..valid_local.clone()
        };
        let vr0 = validate_tunnel_request(&valid_remote_ephemeral).unwrap();
        assert_eq!(vr0.kind, TunnelKind::Remote);
        assert_eq!(vr0.remote_port, 0);

        let zero_remote_port = CreateTunnelRequest {
            remote_port: 0,
            ..valid_local.clone()
        };
        assert!(validate_tunnel_request(&zero_remote_port).is_err());

        let empty_remote = CreateTunnelRequest {
            remote_host: "   ".into(),
            ..valid_local.clone()
        };
        assert!(validate_tunnel_request(&empty_remote).is_err());

        let bad_local = CreateTunnelRequest {
            local_host: "127.0.0.1 /bad".into(),
            ..valid_local
        };
        assert!(validate_tunnel_request(&bad_local).is_err());
    }

    #[tokio::test]
    async fn socks5_handshake_parses_ipv4_domain_ipv6_and_rejects_bad_requests() {
        // 1. IPv4 CONNECT 93.184.216.34:443
        let (mut client, mut server) = tokio::io::duplex(256);
        let srv = tokio::spawn(async move { socks5_handshake(&mut server).await });
        client.write_all(&[0x05, 0x01, 0x00]).await.unwrap();
        let mut method = [0u8; 2];
        client.read_exact(&mut method).await.unwrap();
        assert_eq!(method, [0x05, 0x00]);
        client
            .write_all(&[0x05, 0x01, 0x00, 0x01, 93, 184, 216, 34, 0x01, 0xBB])
            .await
            .unwrap();
        let (host, port) = srv.await.unwrap().unwrap();
        assert_eq!(host, "93.184.216.34");
        assert_eq!(port, 443);

        // 2. Domain CONNECT example.com:80
        let (mut client, mut server) = tokio::io::duplex(256);
        let srv = tokio::spawn(async move { socks5_handshake(&mut server).await });
        client.write_all(&[0x05, 0x02, 0x02, 0x00]).await.unwrap();
        let mut method = [0u8; 2];
        client.read_exact(&mut method).await.unwrap();
        assert_eq!(method, [0x05, 0x00]);
        let domain = b"example.com";
        let mut req = vec![0x05, 0x01, 0x00, 0x03, domain.len() as u8];
        req.extend_from_slice(domain);
        req.extend_from_slice(&80u16.to_be_bytes());
        client.write_all(&req).await.unwrap();
        let (host, port) = srv.await.unwrap().unwrap();
        assert_eq!(host, "example.com");
        assert_eq!(port, 80);

        // 3. IPv6 CONNECT [::1]:8080
        let (mut client, mut server) = tokio::io::duplex(256);
        let srv = tokio::spawn(async move { socks5_handshake(&mut server).await });
        client.write_all(&[0x05, 0x01, 0x00]).await.unwrap();
        let mut method = [0u8; 2];
        client.read_exact(&mut method).await.unwrap();
        let mut req = vec![0x05, 0x01, 0x00, 0x04];
        req.extend_from_slice(&Ipv6Addr::LOCALHOST.octets());
        req.extend_from_slice(&8080u16.to_be_bytes());
        client.write_all(&req).await.unwrap();
        let (host, port) = srv.await.unwrap().unwrap();
        assert_eq!(host, "::1");
        assert_eq!(port, 8080);

        // 4. Rejects non-CONNECT (UDP ASSOCIATE 0x03)
        let (mut client, mut server) = tokio::io::duplex(256);
        let srv = tokio::spawn(async move { socks5_handshake(&mut server).await });
        client.write_all(&[0x05, 0x01, 0x00]).await.unwrap();
        let mut method = [0u8; 2];
        client.read_exact(&mut method).await.unwrap();
        client
            .write_all(&[0x05, 0x03, 0x00, 0x01, 127, 0, 0, 1, 0, 53])
            .await
            .unwrap();
        assert!(srv.await.unwrap().is_err());

        // 5. Rejects no-auth absent
        let (mut client, mut server) = tokio::io::duplex(256);
        let srv = tokio::spawn(async move { socks5_handshake(&mut server).await });
        client.write_all(&[0x05, 0x01, 0x02]).await.unwrap();
        let mut method = [0u8; 2];
        client.read_exact(&mut method).await.unwrap();
        assert_eq!(method, [0x05, 0xFF]);
        assert!(srv.await.unwrap().is_err());
    }
}
