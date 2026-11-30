use crate::models::{CreateTunnelRequest, TunnelInfo, TunnelStatus};
use crate::ssh::SshManager;
use anyhow::{anyhow, Context, Result};
use chrono::Utc;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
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
    local_host: String,
    local_port: u16,
    remote_host: String,
    remote_port: u16,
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
            local_host: self.local_host.clone(),
            local_port: self.local_port,
            remote_host: self.remote_host.clone(),
            remote_port: self.remote_port,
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
        out.sort_by(|a, b| a.created_at.cmp(&b.created_at));
        out
    }

    pub async fn create_tunnel(
        &self,
        req: CreateTunnelRequest,
        on_update: Option<TunnelUpdateCallback>,
    ) -> Result<TunnelInfo> {
        let (local_host, local_port, remote_host, remote_port) = validate_tunnel_request(&req)?;
        let session = self.ssh.get_session(&req.session_id).await?;

        {
            let guard = self.tunnels.read().await;
            for existing in guard.values() {
                if existing.local_host == local_host && existing.local_port == local_port {
                    return Err(anyhow!(
                        "local endpoint {local_host}:{local_port} is already forwarded"
                    ));
                }
            }
        }

        let listener = TcpListener::bind((local_host.as_str(), local_port))
            .await
            .with_context(|| format!("failed binding local port {local_host}:{local_port}"))?;

        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let id = Uuid::new_v4().to_string();
        let name = req
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("{local_host}:{local_port} -> {remote_host}:{remote_port}"));

        let entry = Arc::new(TunnelEntry {
            id: id.clone(),
            session_id: req.session_id,
            name,
            local_host,
            local_port,
            remote_host,
            remote_port,
            created_at: Utc::now().timestamp(),
            active_connections: AtomicU32::new(0),
            bytes_tx: AtomicU64::new(0),
            bytes_rx: AtomicU64::new(0),
            status: RwLock::new(TunnelStatus::Active),
            error: RwLock::new(None),
            shutdown_tx,
            on_update,
        });

        self.tunnels.write().await.insert(id, entry.clone());
        let info = entry.snapshot().await;
        entry.emit().await;

        let entry_loop = entry.clone();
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
                            Ok((tcp_stream, peer_addr)) => {
                                let _ = tcp_stream.set_nodelay(true);
                                let conn_entry = entry_loop.clone();
                                let conn_session = session.clone();
                                let mut conn_shutdown = entry_loop.shutdown_tx.subscribe();
                                conn_entry.active_connections.fetch_add(1, Ordering::Relaxed);
                                conn_entry.emit().await;

                                tokio::spawn(async move {
                                    let channel_res = {
                                        let guard = conn_session.handle.lock().await;
                                        guard
                                            .channel_open_direct_tcpip(
                                                &conn_entry.remote_host,
                                                conn_entry.remote_port as u32,
                                                &peer_addr.ip().to_string(),
                                                peer_addr.port() as u32,
                                            )
                                            .await
                                    };

                                    match channel_res {
                                        Ok(channel) => {
                                            let ssh_stream = channel.into_stream();
                                            relay_bidirectional(
                                                tcp_stream,
                                                ssh_stream,
                                                &conn_entry,
                                                &mut conn_shutdown,
                                            )
                                            .await;
                                        }
                                        Err(e) => {
                                            *conn_entry.error.write().await = Some(format!(
                                                "direct-tcpip failed to {}:{}: {e}",
                                                conn_entry.remote_host, conn_entry.remote_port
                                            ));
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

    pub async fn stop_tunnel(&self, tunnel_id: &str) -> Result<()> {
        let entry = self
            .tunnels
            .write()
            .await
            .remove(tunnel_id)
            .ok_or_else(|| anyhow!("tunnel not found: {tunnel_id}"))?;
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
        for entry in removed {
            *entry.status.write().await = TunnelStatus::Stopped;
            let _ = entry.shutdown_tx.send(true);
            entry.emit().await;
        }
    }
}

async fn relay_bidirectional<S>(
    tcp_stream: TcpStream,
    ssh_stream: S,
    entry: &Arc<TunnelEntry>,
    shutdown_rx: &mut watch::Receiver<bool>,
) where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let (mut tcp_r, mut tcp_w) = tokio::io::split(tcp_stream);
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
                            if ssh_w.write_all(&buf[..n]).await.is_err() {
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
                            if tcp_w.write_all(&buf[..n]).await.is_err() {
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

pub fn validate_tunnel_request(req: &CreateTunnelRequest) -> Result<(String, u16, String, u16)> {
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
    let remote_host = req.remote_host.trim().to_string();
    if remote_host.is_empty() || !is_valid_host_token(&remote_host) {
        return Err(anyhow!("invalid remoteHost: '{remote_host}'"));
    }
    if req.remote_port == 0 {
        return Err(anyhow!("remotePort must be between 1 and 65535"));
    }
    Ok((local_host, req.local_port, remote_host, req.remote_port))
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
    fn validates_tunnel_requests() {
        let valid = CreateTunnelRequest {
            session_id: "sess-1".into(),
            name: None,
            local_host: "".into(),
            local_port: 15432,
            remote_host: "127.0.0.1".into(),
            remote_port: 5432,
        };
        let (lh, lp, rh, rp) = validate_tunnel_request(&valid).unwrap();
        assert_eq!(lh, "127.0.0.1");
        assert_eq!(lp, 15432);
        assert_eq!(rh, "127.0.0.1");
        assert_eq!(rp, 5432);

        let zero_local_port = CreateTunnelRequest {
            local_port: 0,
            ..valid.clone()
        };
        assert!(validate_tunnel_request(&zero_local_port).is_err());

        let zero_remote_port = CreateTunnelRequest {
            remote_port: 0,
            ..valid.clone()
        };
        assert!(validate_tunnel_request(&zero_remote_port).is_err());

        let empty_remote = CreateTunnelRequest {
            remote_host: "   ".into(),
            ..valid.clone()
        };
        assert!(validate_tunnel_request(&empty_remote).is_err());

        let bad_local = CreateTunnelRequest {
            local_host: "127.0.0.1 /bad".into(),
            ..valid
        };
        assert!(validate_tunnel_request(&bad_local).is_err());
    }
}
