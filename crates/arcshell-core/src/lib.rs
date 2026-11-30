pub mod crypto;
pub mod models;
pub mod sftp;
pub mod ssh;
pub mod storage;
pub mod telemetry;
pub mod tunnel;

use crate::models::ServerMetrics;
use crate::sftp::SftpManager;
use crate::ssh::SshManager;
use crate::storage::StorageManager;
use crate::telemetry::{parse_telemetry_output, telemetry_probe_command, NetSnapshot};
use crate::tunnel::TunnelManager;
use anyhow::Result;
use chrono::Utc;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::Mutex;

pub struct ArcShellCore {
    pub storage: Arc<StorageManager>,
    pub ssh: Arc<SshManager>,
    pub sftp: Arc<SftpManager>,
    pub tunnels: Arc<TunnelManager>,
    net_snapshots: Arc<Mutex<HashMap<String, NetSnapshot>>>,
}

impl ArcShellCore {
    pub fn new(data_dir: PathBuf) -> Result<Self> {
        let storage = Arc::new(StorageManager::init(data_dir)?);
        let ssh = Arc::new(SshManager::new(storage.clone()));
        let sftp = Arc::new(SftpManager::new(ssh.clone()));
        let tunnels = Arc::new(TunnelManager::new(ssh.clone()));
        Ok(Self {
            storage,
            ssh,
            sftp,
            tunnels,
            net_snapshots: Arc::new(Mutex::new(HashMap::new())),
        })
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
    }

    pub async fn disconnect_session(&self, session_id: &str) -> Result<()> {
        self.clear_telemetry_state(session_id).await;
        self.tunnels.stop_session_tunnels(session_id).await;
        self.ssh.disconnect_session(session_id).await
    }
}
