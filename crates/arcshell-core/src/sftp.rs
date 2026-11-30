use crate::models::{SftpEntry, TransferDirection, TransferProgressEvent, TransferStatus};
use crate::ssh::SshManager;
use anyhow::{anyhow, Context, Result};
use russh_sftp::client::SftpSession;
use russh_sftp::protocol::{FileAttributes, FilePermissions};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::Mutex;
use uuid::Uuid;
use walkdir::WalkDir;

pub type ProgressCallback = Arc<dyn Fn(TransferProgressEvent) + Send + Sync>;

const CHUNK_SIZE: usize = 64 * 1024;
const MAX_EDITABLE_BYTES: usize = 2 * 1024 * 1024;

pub struct SftpManager {
    ssh: Arc<SshManager>,
    cancels: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}

impl SftpManager {
    pub fn new(ssh: Arc<SshManager>) -> Self {
        Self {
            ssh,
            cancels: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    async fn get_sftp(&self, session_id: &str) -> Result<Arc<SftpSession>> {
        let session = self.ssh.get_session(session_id).await?;
        let mut guard = session.sftp.lock().await;
        if let Some(existing) = guard.as_ref() {
            return Ok(existing.clone());
        }

        let channel = {
            let handle = session.handle.lock().await;
            handle.channel_open_session().await?
        };
        channel.request_subsystem(true, "sftp").await?;
        let sftp = SftpSession::new(channel.into_stream())
            .await
            .context("failed initializing SFTP subsystem")?;
        sftp.set_timeout(30);
        let arc_sftp = Arc::new(sftp);
        *guard = Some(arc_sftp.clone());
        Ok(arc_sftp)
    }

    pub async fn cancel_transfer(&self, task_id: &str) {
        let guard = self.cancels.lock().await;
        if let Some(flag) = guard.get(task_id) {
            flag.store(true, Ordering::Relaxed);
        }
    }

    async fn register_cancel(&self, task_id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        self.cancels
            .lock()
            .await
            .insert(task_id.to_string(), flag.clone());
        flag
    }

    async fn clear_cancel(&self, task_id: &str) {
        self.cancels.lock().await.remove(task_id);
    }

    pub async fn list_dir(&self, session_id: &str, path: &str) -> Result<(String, Vec<SftpEntry>)> {
        let sftp = self.get_sftp(session_id).await?;
        let query = if path.trim().is_empty() || path.trim() == "~" {
            "."
        } else {
            path.trim()
        };
        let resolved = sftp
            .canonicalize(query)
            .await
            .with_context(|| format!("failed resolving remote path '{query}'"))?;

        let read_dir = sftp
            .read_dir(&resolved)
            .await
            .with_context(|| format!("failed reading remote directory '{resolved}'"))?;

        let mut entries = Vec::new();
        for item in read_dir {
            let name = item.file_name();
            let meta = item.metadata();
            let file_type = item.file_type();
            let perms_raw = meta.permissions.unwrap_or(0);
            let perms_mode = perms_raw & 0o7777;
            let perms_octal = format!("{:03o}", perms_raw & 0o777);
            let perms_str = format!(
                "{}{}",
                if file_type.is_dir() {
                    "d"
                } else if file_type.is_symlink() {
                    "l"
                } else {
                    "-"
                },
                FilePermissions::from(perms_mode)
            );
            let full_path = join_posix(&resolved, &name);

            entries.push(SftpEntry {
                name,
                path: full_path,
                is_dir: file_type.is_dir(),
                is_symlink: file_type.is_symlink(),
                size: meta.size.unwrap_or(0),
                permissions_octal: perms_octal,
                permissions_str: perms_str,
                modified_ts: meta.mtime.unwrap_or(0) as i64,
                owner: meta
                    .user
                    .unwrap_or_else(|| meta.uid.map(|u| u.to_string()).unwrap_or_else(|| "-".into())),
                group: meta
                    .group
                    .unwrap_or_else(|| meta.gid.map(|g| g.to_string()).unwrap_or_else(|| "-".into())),
            });
        }

        entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
        });

        Ok((resolved, entries))
    }

    pub async fn create_dir(&self, session_id: &str, path: &str) -> Result<()> {
        let sftp = self.get_sftp(session_id).await?;
        ensure_remote_dir_recursive(&sftp, path).await
    }

    pub async fn create_empty_file(&self, session_id: &str, path: &str) -> Result<()> {
        let sftp = self.get_sftp(session_id).await?;
        let mut f = sftp.create(path).await?;
        f.shutdown().await?;
        Ok(())
    }

    pub async fn rename(&self, session_id: &str, old_path: &str, new_path: &str) -> Result<()> {
        let sftp = self.get_sftp(session_id).await?;
        sftp.rename(old_path, new_path)
            .await
            .with_context(|| format!("failed moving/renaming '{old_path}' -> '{new_path}'"))?;
        Ok(())
    }

    pub async fn chmod(&self, session_id: &str, path: &str, mode_octal: &str) -> Result<()> {
        let sftp = self.get_sftp(session_id).await?;
        let mode = u32::from_str_radix(mode_octal.trim(), 8)
            .with_context(|| format!("invalid octal mode: {mode_octal}"))?;
        let attrs = FileAttributes {
            permissions: Some(mode),
            ..Default::default()
        };
        sftp.set_metadata(path, attrs)
            .await
            .with_context(|| format!("failed chmod {mode_octal} on '{path}'"))?;
        Ok(())
    }

    pub async fn delete_entry(&self, session_id: &str, path: &str, is_dir: bool) -> Result<()> {
        let sftp = self.get_sftp(session_id).await?;
        if !is_dir {
            sftp.remove_file(path)
                .await
                .with_context(|| format!("failed removing file '{path}'"))?;
            return Ok(());
        }
        delete_remote_dir_recursive(&sftp, path).await
    }

    pub async fn read_text_file(&self, session_id: &str, path: &str) -> Result<String> {
        let sftp = self.get_sftp(session_id).await?;
        let meta = sftp.metadata(path).await?;
        if let Some(sz) = meta.size {
            if sz as usize > MAX_EDITABLE_BYTES {
                return Err(anyhow!(
                    "file is too large for inline editor ({:.2} MB > 2 MB limit)",
                    sz as f64 / (1024.0 * 1024.0)
                ));
            }
        }
        let bytes = sftp.read(path).await?;
        if bytes.len() > MAX_EDITABLE_BYTES {
            return Err(anyhow!("file exceeds 2 MB inline editor limit"));
        }
        Ok(String::from_utf8_lossy(&bytes).to_string())
    }

    pub async fn write_text_file(&self, session_id: &str, path: &str, content: &str) -> Result<()> {
        let sftp = self.get_sftp(session_id).await?;
        sftp.write(path, content.as_bytes()).await?;
        Ok(())
    }

    pub async fn upload_paths(
        &self,
        session_id: &str,
        local_paths: Vec<String>,
        remote_dir: &str,
        on_progress: ProgressCallback,
    ) -> Result<Vec<String>> {
        let sftp = self.get_sftp(session_id).await?;
        let mut task_ids = Vec::new();

        for raw_local in local_paths {
            let local_root = PathBuf::from(&raw_local);
            if !local_root.exists() {
                continue;
            }
            let root_name = local_root
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "upload".to_string());

            if local_root.is_file() {
                let remote_file = join_posix(remote_dir, &root_name);
                let tid = self
                    .upload_single_file(&sftp, session_id, &local_root, &remote_file, &on_progress)
                    .await?;
                task_ids.push(tid);
            } else if local_root.is_dir() {
                let remote_base = join_posix(remote_dir, &root_name);
                ensure_remote_dir_recursive(&sftp, &remote_base).await?;

                // Collect files & directories via WalkDir
                let mut files: Vec<(PathBuf, String)> = Vec::new();
                for entry in WalkDir::new(&local_root).into_iter().filter_map(|e| e.ok()) {
                    let rel = match entry.path().strip_prefix(&local_root) {
                        Ok(r) => r,
                        Err(_) => continue,
                    };
                    if rel.as_os_str().is_empty() {
                        continue;
                    }
                    let rel_posix = rel
                        .components()
                        .map(|c| c.as_os_str().to_string_lossy().to_string())
                        .collect::<Vec<_>>()
                        .join("/");
                    let target_remote = join_posix(&remote_base, &rel_posix);
                    if entry.file_type().is_dir() {
                        let _ = ensure_remote_dir_recursive(&sftp, &target_remote).await;
                    } else if entry.file_type().is_file() {
                        files.push((entry.path().to_path_buf(), target_remote));
                    }
                }

                for (lp, rp) in files {
                    let tid = self
                        .upload_single_file(&sftp, session_id, &lp, &rp, &on_progress)
                        .await?;
                    task_ids.push(tid);
                }
            }
        }

        Ok(task_ids)
    }

    async fn upload_single_file(
        &self,
        sftp: &Arc<SftpSession>,
        session_id: &str,
        local_path: &Path,
        remote_path: &str,
        on_progress: &ProgressCallback,
    ) -> Result<String> {
        let task_id = Uuid::new_v4().to_string();
        let cancel_flag = self.register_cancel(&task_id).await;
        let file_name = local_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "file".into());
        let local_str = local_path.to_string_lossy().to_string();

        let meta = tokio::fs::metadata(local_path).await?;
        let total_bytes = meta.len();

        on_progress(TransferProgressEvent {
            task_id: task_id.clone(),
            session_id: session_id.to_string(),
            direction: TransferDirection::Upload,
            local_path: local_str.clone(),
            remote_path: remote_path.to_string(),
            file_name: file_name.clone(),
            bytes_transferred: 0,
            total_bytes,
            speed_bps: 0,
            status: TransferStatus::Running,
            error: None,
        });

        let result: Result<()> = async {
            let mut local_file = tokio::fs::File::open(local_path).await?;
            let mut remote_file = sftp.create(remote_path).await?;
            let mut buf = vec![0u8; CHUNK_SIZE];
            let mut transferred = 0u64;
            let started = Instant::now();
            let mut last_emit = Instant::now();

            loop {
                if cancel_flag.load(Ordering::Relaxed) {
                    let _ = remote_file.shutdown().await;
                    return Err(anyhow!("cancelled"));
                }
                let n = local_file.read(&mut buf).await?;
                if n == 0 {
                    break;
                }
                remote_file.write_all(&buf[..n]).await?;
                transferred += n as u64;

                if last_emit.elapsed().as_millis() >= 80 {
                    let elapsed = started.elapsed().as_secs_f64().max(0.05);
                    let speed_bps = (transferred as f64 / elapsed) as u64;
                    on_progress(TransferProgressEvent {
                        task_id: task_id.clone(),
                        session_id: session_id.to_string(),
                        direction: TransferDirection::Upload,
                        local_path: local_str.clone(),
                        remote_path: remote_path.to_string(),
                        file_name: file_name.clone(),
                        bytes_transferred: transferred,
                        total_bytes,
                        speed_bps,
                        status: TransferStatus::Running,
                        error: None,
                    });
                    last_emit = Instant::now();
                }
            }
            remote_file.flush().await?;
            remote_file.shutdown().await?;
            Ok(())
        }
        .await;

        self.clear_cancel(&task_id).await;

        match result {
            Ok(()) => {
                on_progress(TransferProgressEvent {
                    task_id: task_id.clone(),
                    session_id: session_id.to_string(),
                    direction: TransferDirection::Upload,
                    local_path: local_str,
                    remote_path: remote_path.to_string(),
                    file_name,
                    bytes_transferred: total_bytes,
                    total_bytes,
                    speed_bps: 0,
                    status: TransferStatus::Completed,
                    error: None,
                });
                Ok(task_id)
            }
            Err(e) => {
                let is_cancel = e.to_string() == "cancelled";
                on_progress(TransferProgressEvent {
                    task_id: task_id.clone(),
                    session_id: session_id.to_string(),
                    direction: TransferDirection::Upload,
                    local_path: local_str,
                    remote_path: remote_path.to_string(),
                    file_name,
                    bytes_transferred: 0,
                    total_bytes,
                    speed_bps: 0,
                    status: if is_cancel {
                        TransferStatus::Cancelled
                    } else {
                        TransferStatus::Failed
                    },
                    error: if is_cancel { None } else { Some(e.to_string()) },
                });
                if is_cancel {
                    Ok(task_id)
                } else {
                    Err(e)
                }
            }
        }
    }

    pub async fn download_entry(
        &self,
        session_id: &str,
        remote_path: &str,
        local_dir: &str,
        is_dir: bool,
        on_progress: ProgressCallback,
    ) -> Result<Vec<String>> {
        let sftp = self.get_sftp(session_id).await?;
        let local_base = PathBuf::from(local_dir);
        tokio::fs::create_dir_all(&local_base).await?;

        let name = remote_path
            .rsplit('/')
            .find(|s| !s.is_empty())
            .unwrap_or("download")
            .to_string();

        if !is_dir {
            let dest = local_base.join(&name);
            let tid = self
                .download_single_file(&sftp, session_id, remote_path, &dest, &on_progress)
                .await?;
            return Ok(vec![tid]);
        }

        // Iterative traversal of remote directory tree
        let mut task_ids = Vec::new();
        let target_root = local_base.join(&name);
        tokio::fs::create_dir_all(&target_root).await?;
        let mut stack: Vec<(String, PathBuf)> = vec![(remote_path.to_string(), target_root)];

        while let Some((r_dir, l_dir)) = stack.pop() {
            let entries = sftp.read_dir(&r_dir).await?;
            for entry in entries {
                let entry_name = entry.file_name();
                let child_remote = join_posix(&r_dir, &entry_name);
                let child_local = l_dir.join(&entry_name);
                if entry.file_type().is_dir() {
                    tokio::fs::create_dir_all(&child_local).await?;
                    stack.push((child_remote, child_local));
                } else if entry.file_type().is_file() {
                    let tid = self
                        .download_single_file(&sftp, session_id, &child_remote, &child_local, &on_progress)
                        .await?;
                    task_ids.push(tid);
                }
            }
        }

        Ok(task_ids)
    }

    async fn download_single_file(
        &self,
        sftp: &Arc<SftpSession>,
        session_id: &str,
        remote_path: &str,
        local_path: &Path,
        on_progress: &ProgressCallback,
    ) -> Result<String> {
        let task_id = Uuid::new_v4().to_string();
        let cancel_flag = self.register_cancel(&task_id).await;
        let file_name = local_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "file".into());
        let local_str = local_path.to_string_lossy().to_string();

        let meta = sftp.metadata(remote_path).await?;
        let total_bytes = meta.size.unwrap_or(0);

        on_progress(TransferProgressEvent {
            task_id: task_id.clone(),
            session_id: session_id.to_string(),
            direction: TransferDirection::Download,
            local_path: local_str.clone(),
            remote_path: remote_path.to_string(),
            file_name: file_name.clone(),
            bytes_transferred: 0,
            total_bytes,
            speed_bps: 0,
            status: TransferStatus::Running,
            error: None,
        });

        let result: Result<u64> = async {
            if let Some(parent) = local_path.parent() {
                tokio::fs::create_dir_all(parent).await?;
            }
            let mut remote_file = sftp.open(remote_path).await?;
            let mut local_file = tokio::fs::File::create(local_path).await?;
            let mut buf = vec![0u8; CHUNK_SIZE];
            let mut transferred = 0u64;
            let started = Instant::now();
            let mut last_emit = Instant::now();

            loop {
                if cancel_flag.load(Ordering::Relaxed) {
                    return Err(anyhow!("cancelled"));
                }
                let n = remote_file.read(&mut buf).await?;
                if n == 0 {
                    break;
                }
                local_file.write_all(&buf[..n]).await?;
                transferred += n as u64;

                if last_emit.elapsed().as_millis() >= 80 {
                    let elapsed = started.elapsed().as_secs_f64().max(0.05);
                    let speed_bps = (transferred as f64 / elapsed) as u64;
                    on_progress(TransferProgressEvent {
                        task_id: task_id.clone(),
                        session_id: session_id.to_string(),
                        direction: TransferDirection::Download,
                        local_path: local_str.clone(),
                        remote_path: remote_path.to_string(),
                        file_name: file_name.clone(),
                        bytes_transferred: transferred,
                        total_bytes: total_bytes.max(transferred),
                        speed_bps,
                        status: TransferStatus::Running,
                        error: None,
                    });
                    last_emit = Instant::now();
                }
            }
            local_file.flush().await?;
            Ok(transferred)
        }
        .await;

        self.clear_cancel(&task_id).await;

        match result {
            Ok(final_bytes) => {
                on_progress(TransferProgressEvent {
                    task_id: task_id.clone(),
                    session_id: session_id.to_string(),
                    direction: TransferDirection::Download,
                    local_path: local_str,
                    remote_path: remote_path.to_string(),
                    file_name,
                    bytes_transferred: final_bytes,
                    total_bytes: total_bytes.max(final_bytes),
                    speed_bps: 0,
                    status: TransferStatus::Completed,
                    error: None,
                });
                Ok(task_id)
            }
            Err(e) => {
                let is_cancel = e.to_string() == "cancelled";
                on_progress(TransferProgressEvent {
                    task_id: task_id.clone(),
                    session_id: session_id.to_string(),
                    direction: TransferDirection::Download,
                    local_path: local_str,
                    remote_path: remote_path.to_string(),
                    file_name,
                    bytes_transferred: 0,
                    total_bytes,
                    speed_bps: 0,
                    status: if is_cancel {
                        TransferStatus::Cancelled
                    } else {
                        TransferStatus::Failed
                    },
                    error: if is_cancel { None } else { Some(e.to_string()) },
                });
                if is_cancel {
                    Ok(task_id)
                } else {
                    Err(e)
                }
            }
        }
    }
}

fn join_posix(base: &str, name: &str) -> String {
    if base.is_empty() || base == "/" {
        format!("/{}", name.trim_start_matches('/'))
    } else {
        format!("{}/{}", base.trim_end_matches('/'), name.trim_start_matches('/'))
    }
}

async fn ensure_remote_dir_recursive(sftp: &SftpSession, path: &str) -> Result<()> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed == "/" {
        return Ok(());
    }
    let mut acc = if trimmed.starts_with('/') {
        String::from("/")
    } else {
        String::new()
    };
    for part in trimmed.split('/').filter(|p| !p.is_empty()) {
        if acc.is_empty() {
            acc.push_str(part);
        } else if acc == "/" {
            acc.push_str(part);
        } else {
            acc.push('/');
            acc.push_str(part);
        }
        if !sftp.try_exists(&acc).await.unwrap_or(false) {
            let _ = sftp.create_dir(&acc).await;
        }
    }
    Ok(())
}

async fn delete_remote_dir_recursive(sftp: &SftpSession, root: &str) -> Result<()> {
    let mut stack = vec![(root.to_string(), false)];
    while let Some((dir, visited)) = stack.pop() {
        if visited {
            sftp.remove_dir(&dir)
                .await
                .with_context(|| format!("failed removing directory '{dir}'"))?;
            continue;
        }
        stack.push((dir.clone(), true));
        let entries = sftp.read_dir(&dir).await?;
        for entry in entries {
            let child = join_posix(&dir, &entry.file_name());
            if entry.file_type().is_dir() {
                stack.push((child, false));
            } else {
                sftp.remove_file(&child)
                    .await
                    .with_context(|| format!("failed removing file '{child}'"))?;
            }
        }
    }
    Ok(())
}
