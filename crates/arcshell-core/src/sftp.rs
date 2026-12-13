use crate::models::{SftpEntry, TransferDirection, TransferProgressEvent, TransferStatus};
use crate::ssh::SshManager;
use crate::storage::StorageManager;
use anyhow::{anyhow, Context, Result};
use russh_sftp::client::SftpSession;
use russh_sftp::protocol::{FileAttributes, FilePermissions, OpenFlags};
use std::collections::{HashMap, HashSet};
use std::io::SeekFrom;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::sync::{watch, Mutex, Semaphore};
use uuid::Uuid;
use walkdir::WalkDir;

pub type ProgressCallback = Arc<dyn Fn(TransferProgressEvent) + Send + Sync>;

const DEFAULT_CHUNK_SIZE: usize = 256 * 1024;
const DEFAULT_MAX_CONCURRENT_TRANSFERS: usize = 3;
const MAX_RECURSION_DEPTH: usize = 64;
const MAX_EDITABLE_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, Copy)]
struct SftpTransferTuning {
    concurrency: usize,
    chunk_size_bytes: usize,
    speed_limit_bps: u64,
}

#[derive(Clone)]
struct CancelHandle {
    tx: Arc<watch::Sender<bool>>,
    rx: watch::Receiver<bool>,
    pause_tx: Arc<watch::Sender<bool>>,
    pause_rx: watch::Receiver<bool>,
}

impl CancelHandle {
    fn new() -> Self {
        let (tx, rx) = watch::channel(false);
        let (pause_tx, pause_rx) = watch::channel(false);
        Self {
            tx: Arc::new(tx),
            rx,
            pause_tx: Arc::new(pause_tx),
            pause_rx,
        }
    }

    fn cancel(&self) {
        let _ = self.pause_tx.send(false);
        let _ = self.tx.send(true);
    }

    fn set_paused(&self, paused: bool) {
        let _ = self.pause_tx.send(paused);
    }

    fn is_paused(&self) -> bool {
        *self.pause_rx.borrow()
    }

    fn is_cancelled(&self) -> bool {
        *self.rx.borrow()
    }

    async fn cancelled(&self) {
        if *self.rx.borrow() {
            return;
        }
        let mut rx = self.rx.clone();
        let _ = rx.wait_for(|v| *v).await;
    }

    async fn wait_while_paused(&self) -> Result<()> {
        if !self.is_paused() {
            return Ok(());
        }
        let mut prx = self.pause_rx.clone();
        loop {
            if self.is_cancelled() {
                return Err(anyhow!("cancelled"));
            }
            if !*prx.borrow() {
                return Ok(());
            }
            tokio::select! {
                biased;
                _ = self.cancelled() => return Err(anyhow!("cancelled")),
                changed = prx.changed() => {
                    if changed.is_err() {
                        return Ok(());
                    }
                }
            }
        }
    }
}

/// Shared token-bucket rate limiter so `speed_limit_bps` caps total throughput
/// across all concurrent SFTP transfers rather than multiplying per worker.
struct BandwidthBucket {
    tokens: f64,
    last_refill: Instant,
}

#[derive(Clone)]
struct GlobalBandwidthLimiter {
    inner: Arc<Mutex<BandwidthBucket>>,
}

impl GlobalBandwidthLimiter {
    fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(BandwidthBucket {
                tokens: 0.0,
                last_refill: Instant::now(),
            })),
        }
    }

    async fn acquire(
        &self,
        bytes: usize,
        speed_limit_bps: u64,
        cancel_handle: &CancelHandle,
    ) -> Result<()> {
        if speed_limit_bps == 0 || bytes == 0 {
            return Ok(());
        }
        let rate = speed_limit_bps as f64;
        let max_burst = (rate * 0.5).max(bytes as f64);
        let mut remaining = bytes as f64;

        while remaining > 0.0 {
            if cancel_handle.is_cancelled() {
                return Err(anyhow!("cancelled"));
            }
            let wait_secs = {
                let mut bucket = self.inner.lock().await;
                let now = Instant::now();
                let elapsed = now.duration_since(bucket.last_refill).as_secs_f64();
                bucket.last_refill = now;
                bucket.tokens = (bucket.tokens + elapsed * rate).min(max_burst);
                if bucket.tokens >= remaining {
                    bucket.tokens -= remaining;
                    remaining = 0.0;
                    0.0
                } else {
                    if bucket.tokens > 0.0 {
                        remaining -= bucket.tokens;
                        bucket.tokens = 0.0;
                    }
                    (remaining / rate).min(0.5)
                }
            };
            if wait_secs > 0.002 {
                tokio::select! {
                    biased;
                    _ = cancel_handle.cancelled() => return Err(anyhow!("cancelled")),
                    _ = tokio::time::sleep(Duration::from_secs_f64(wait_secs)) => {}
                }
            }
        }
        Ok(())
    }
}

pub struct SftpManager {
    ssh: Arc<SshManager>,
    storage: Arc<StorageManager>,
    cancels: Arc<Mutex<HashMap<String, (String, CancelHandle)>>>,
    semaphore: Arc<Mutex<(usize, Arc<Semaphore>)>>,
    limiter: GlobalBandwidthLimiter,
}

impl SftpManager {
    pub fn new(ssh: Arc<SshManager>, storage: Arc<StorageManager>) -> Self {
        Self {
            ssh,
            storage,
            cancels: Arc::new(Mutex::new(HashMap::new())),
            semaphore: Arc::new(Mutex::new((
                DEFAULT_MAX_CONCURRENT_TRANSFERS,
                Arc::new(Semaphore::new(DEFAULT_MAX_CONCURRENT_TRANSFERS)),
            ))),
            limiter: GlobalBandwidthLimiter::new(),
        }
    }

    async fn resolve_tuning(&self) -> (SftpTransferTuning, Arc<Semaphore>) {
        let s = self.storage.get_settings().await;
        let concurrency = (s.sftp_concurrency as usize).clamp(1, 16);
        let chunk_kb = (s.sftp_chunk_size_kb as usize).clamp(32, 4096);
        let chunk_size_bytes = chunk_kb * 1024;
        let speed_limit_bps = u64::from(s.sftp_speed_limit_kbps) * 1024;
        let sem = {
            let mut guard = self.semaphore.lock().await;
            if guard.0 != concurrency {
                *guard = (concurrency, Arc::new(Semaphore::new(concurrency)));
            }
            guard.1.clone()
        };
        (
            SftpTransferTuning {
                concurrency,
                chunk_size_bytes: if chunk_size_bytes == 0 {
                    DEFAULT_CHUNK_SIZE
                } else {
                    chunk_size_bytes
                },
                speed_limit_bps,
            },
            sem,
        )
    }

    async fn get_sftp(&self, session_id: &str) -> Result<Arc<SftpSession>> {
        let session = self.ssh.get_session(session_id).await?;
        let mut guard = session.sftp.lock().await;
        if let Some(existing) = guard.as_ref() {
            return Ok(existing.clone());
        }

        let channel = tokio::time::timeout(
            std::time::Duration::from_secs(20),
            session.handle.channel_open_session(),
        )
        .await
        .map_err(|_| anyhow!("opening SFTP channel timed out"))??;
        channel.request_subsystem(true, "sftp").await?;
        let sftp = SftpSession::new(channel.into_stream())
            .await
            .context("failed initializing SFTP subsystem")?;
        sftp.set_timeout(30);
        let arc_sftp = Arc::new(sftp);
        *guard = Some(arc_sftp.clone());
        Ok(arc_sftp)
    }

    async fn invalidate_sftp_if_same(&self, session_id: &str, failed: &Arc<SftpSession>) {
        if let Ok(session) = self.ssh.get_session(session_id).await {
            let mut guard = session.sftp.lock().await;
            if let Some(existing) = guard.as_ref() {
                if Arc::ptr_eq(existing, failed) {
                    if let Some(old) = guard.take() {
                        let _ = old.close().await;
                    }
                }
            }
        }
    }

    pub async fn cancel_transfer(&self, task_id: &str) {
        let handle = {
            let guard = self.cancels.lock().await;
            guard.get(task_id).map(|(_, h)| h.clone())
        };
        if let Some(h) = handle {
            h.cancel();
        }
    }

    pub async fn pause_transfer(&self, task_id: &str) -> bool {
        let handle = {
            let guard = self.cancels.lock().await;
            guard.get(task_id).map(|(_, h)| h.clone())
        };
        if let Some(h) = handle {
            h.set_paused(true);
            true
        } else {
            false
        }
    }

    pub async fn resume_transfer(&self, task_id: &str) -> bool {
        let handle = {
            let guard = self.cancels.lock().await;
            guard.get(task_id).map(|(_, h)| h.clone())
        };
        if let Some(h) = handle {
            h.set_paused(false);
            true
        } else {
            false
        }
    }

    pub async fn cancel_session_transfers(&self, session_id: &str) {
        let handles: Vec<CancelHandle> = {
            let guard = self.cancels.lock().await;
            guard
                .values()
                .filter(|(sid, _)| sid == session_id)
                .map(|(_, h)| h.clone())
                .collect()
        };
        for h in handles {
            h.cancel();
        }
    }

    async fn register_cancel(&self, session_id: &str, task_id: &str) -> CancelHandle {
        let handle = CancelHandle::new();
        self.cancels
            .lock()
            .await
            .insert(task_id.to_string(), (session_id.to_string(), handle.clone()));
        handle
    }

    pub async fn list_dir(&self, session_id: &str, path: &str) -> Result<(String, Vec<SftpEntry>)> {
        let sftp = self.get_sftp(session_id).await?;
        match self.list_dir_once(session_id, &sftp, path).await {
            Ok(res) => Ok(res),
            Err(err) if is_recoverable_sftp_err(&err) => {
                self.invalidate_sftp_if_same(session_id, &sftp).await;
                let fresh = self.get_sftp(session_id).await?;
                self.list_dir_once(session_id, &fresh, path).await
            }
            Err(err) => Err(err),
        }
    }

    pub async fn is_remote_dir(&self, session_id: &str, path: &str) -> Result<bool> {
        let clean = sanitize_remote_path(path)?;
        let sftp = self.get_sftp(session_id).await?;
        match sftp.metadata(&clean).await {
            Ok(meta) => Ok(meta.is_dir()),
            Err(err) => {
                let aerr: anyhow::Error = err.into();
                if is_recoverable_sftp_err(&aerr) {
                    self.invalidate_sftp_if_same(session_id, &sftp).await;
                    let fresh = self.get_sftp(session_id).await?;
                    Ok(fresh.metadata(&clean).await?.is_dir())
                } else {
                    Err(aerr)
                }
            }
        }
    }

    async fn list_dir_once(
        &self,
        session_id: &str,
        sftp: &SftpSession,
        path: &str,
    ) -> Result<(String, Vec<SftpEntry>)> {
        if path.contains('\0') {
            return Err(anyhow!("invalid remote path containing NUL byte"));
        }
        let trimmed = path.trim();
        let query = if trimmed.is_empty() || trimmed == "~" {
            ".".to_string()
        } else if let Some(rest) = trimmed.strip_prefix("~/") {
            let home = if let Ok(sess) = self.ssh.get_session(session_id).await {
                let cached = sess.home_dir.lock().await.clone();
                if let Some(h) = cached {
                    h
                } else if let Ok(dot) = sftp.canonicalize(".").await {
                    *sess.home_dir.lock().await = Some(dot.clone());
                    dot
                } else {
                    ".".to_string()
                }
            } else {
                ".".to_string()
            };
            if rest.is_empty() {
                home
            } else {
                join_posix(&home, rest)
            }
        } else {
            trimmed.to_string()
        };
        let resolved = sftp
            .canonicalize(&query)
            .await
            .with_context(|| format!("failed resolving remote path '{query}'"))?;

        let read_dir = sftp
            .read_dir(&resolved)
            .await
            .with_context(|| format!("failed reading remote directory '{resolved}'"))?;

        let mut entries = Vec::new();
        for item in read_dir {
            let name = item.file_name();
            if name == "." || name == ".." {
                continue;
            }
            let meta = item.metadata();
            let file_type = item.file_type();
            let perms_raw = meta.permissions.unwrap_or(0);
            let perms_mode = perms_raw & 0o7777;
            let perms_octal = if perms_mode > 0o777 {
                format!("{:04o}", perms_mode)
            } else {
                format!("{:03o}", perms_mode & 0o777)
            };
            let is_symlink = file_type.is_symlink();
            let full_path = join_posix(&resolved, &name);
            let link_target = if is_symlink {
                sftp.read_link(&full_path).await.ok()
            } else {
                None
            };
            let is_dir = if is_symlink {
                sftp.metadata(&full_path)
                    .await
                    .is_ok_and(|target| target.is_dir())
            } else {
                file_type.is_dir()
            };
            let perms_str = format!(
                "{}{}",
                if is_symlink {
                    "l"
                } else if is_dir {
                    "d"
                } else {
                    "-"
                },
                FilePermissions::from(perms_mode)
            );

            entries.push(SftpEntry {
                name,
                path: full_path,
                is_dir,
                is_symlink,
                link_target,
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
        let clean = sanitize_remote_path(path)?;
        let sftp = self.get_sftp(session_id).await?;
        match ensure_remote_dir_recursive(&sftp, &clean).await {
            Ok(()) => Ok(()),
            Err(err) if is_recoverable_sftp_err(&err) => {
                self.invalidate_sftp_if_same(session_id, &sftp).await;
                let fresh = self.get_sftp(session_id).await?;
                ensure_remote_dir_recursive(&fresh, &clean).await
            }
            Err(err) => Err(err),
        }
    }

    pub async fn create_empty_file(&self, session_id: &str, path: &str) -> Result<()> {
        let clean = sanitize_remote_path(path)?;
        if clean == "/" {
            return Err(anyhow!("cannot create file at '/'"));
        }
        let sftp = self.get_sftp(session_id).await?;
        let flags = OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE;
        let create_once = |client: Arc<SftpSession>, target: String| async move {
            let mut f = client
                .open_with_flags(&target, flags)
                .await
                .with_context(|| format!("failed creating empty file '{target}' (already exists or permission denied)"))?;
            f.shutdown().await?;
            Ok::<(), anyhow::Error>(())
        };
        match create_once(sftp.clone(), clean.clone()).await {
            Ok(()) => Ok(()),
            Err(err) if is_recoverable_sftp_err(&err) => {
                self.invalidate_sftp_if_same(session_id, &sftp).await;
                let fresh = self.get_sftp(session_id).await?;
                create_once(fresh, clean).await
            }
            Err(err) => Err(err),
        }
    }

    pub async fn rename(&self, session_id: &str, old_path: &str, new_path: &str) -> Result<()> {
        let clean_old = validate_delete_target(old_path)?;
        let clean_new = sanitize_remote_path(new_path)?;
        if clean_new == "/" {
            return Err(anyhow!("invalid target path '/'"));
        }
        let sftp = self.get_sftp(session_id).await?;
        match sftp.rename(&clean_old, &clean_new).await {
            Ok(()) => Ok(()),
            Err(err) => {
                let aerr: anyhow::Error = anyhow::Error::from(err)
                    .context(format!("failed moving/renaming '{clean_old}' -> '{clean_new}'"));
                if is_recoverable_sftp_err(&aerr) {
                    self.invalidate_sftp_if_same(session_id, &sftp).await;
                    let fresh = self.get_sftp(session_id).await?;
                    fresh
                        .rename(&clean_old, &clean_new)
                        .await
                        .with_context(|| format!("failed moving/renaming '{clean_old}' -> '{clean_new}'"))?;
                    Ok(())
                } else {
                    Err(aerr)
                }
            }
        }
    }

    pub async fn chmod(&self, session_id: &str, path: &str, mode_octal: &str) -> Result<()> {
        self.chmod_with_options(session_id, path, mode_octal, false)
            .await
    }

    pub async fn chmod_with_options(
        &self,
        session_id: &str,
        path: &str,
        mode_octal: &str,
        recursive: bool,
    ) -> Result<()> {
        let clean = sanitize_remote_path(path)?;
        let mode = parse_chmod_mode(mode_octal)?;
        let sftp = self.get_sftp(session_id).await?;
        let res = Self::chmod_once(&sftp, &clean, mode, mode_octal, recursive).await;
        match res {
            Ok(()) => Ok(()),
            Err(err) if is_recoverable_sftp_err(&err) => {
                self.invalidate_sftp_if_same(session_id, &sftp).await;
                let fresh = self.get_sftp(session_id).await?;
                Self::chmod_once(&fresh, &clean, mode, mode_octal, recursive).await
            }
            Err(err) => Err(err),
        }
    }

    async fn chmod_once(
        sftp: &SftpSession,
        clean: &str,
        mode: u32,
        mode_octal: &str,
        recursive: bool,
    ) -> Result<()> {
        let apply = |target: &str| {
            let attrs = FileAttributes {
                permissions: Some(mode),
                ..Default::default()
            };
            let t = target.to_string();
            let mo = mode_octal.to_string();
            async move {
                sftp.set_metadata(&t, attrs)
                    .await
                    .with_context(|| format!("failed chmod {mo} on '{t}'"))
            }
        };
        apply(clean).await?;
        if !recursive {
            return Ok(());
        }
        let meta = sftp.symlink_metadata(clean).await?;
        if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
            return Ok(());
        }
        let mut stack: Vec<(String, usize)> = vec![(clean.to_string(), 0)];
        let mut visited: HashSet<String> = HashSet::new();
        while let Some((dir, depth)) = stack.pop() {
            if depth > MAX_RECURSION_DEPTH {
                return Err(anyhow!(
                    "maximum SFTP chmod recursion depth ({MAX_RECURSION_DEPTH}) exceeded at '{dir}'"
                ));
            }
            let canon = sftp.canonicalize(&dir).await.unwrap_or_else(|_| dir.clone());
            if !visited.insert(canon) {
                continue;
            }
            let entries = sftp.read_dir(&dir).await?;
            for entry in entries {
                let name = entry.file_name();
                if name == "." || name == ".." {
                    continue;
                }
                let valid = validate_remote_entry_name(&name)?;
                let child = join_posix(&dir, &valid);
                if entry.file_type().is_symlink() {
                    continue;
                }
                apply(&child).await?;
                if entry.file_type().is_dir() {
                    stack.push((child, depth + 1));
                }
            }
        }
        Ok(())
    }

    pub async fn delete_entry(&self, session_id: &str, path: &str, is_dir: bool) -> Result<()> {
        let clean = validate_delete_target(path)?;
        let sftp = self.get_sftp(session_id).await?;
        let res = Self::delete_entry_once(&sftp, &clean, is_dir).await;
        match res {
            Ok(()) => Ok(()),
            Err(err) if is_recoverable_sftp_err(&err) => {
                self.invalidate_sftp_if_same(session_id, &sftp).await;
                let fresh = self.get_sftp(session_id).await?;
                Self::delete_entry_once(&fresh, &clean, is_dir).await
            }
            Err(err) => Err(err),
        }
    }

    async fn delete_entry_once(sftp: &SftpSession, clean: &str, is_dir: bool) -> Result<()> {
        let meta = sftp
            .symlink_metadata(clean)
            .await
            .with_context(|| format!("failed stating '{clean}' before delete"))?;
        // Never recurse through a symlink pointing to a directory: only unlink the symlink itself.
        if meta.file_type().is_symlink() || !is_dir || !meta.file_type().is_dir() {
            sftp.remove_file(clean)
                .await
                .with_context(|| format!("failed removing '{}'", clean))?;
            return Ok(());
        }
        delete_remote_dir_recursive(sftp, clean).await
    }

    pub async fn read_text_file(&self, session_id: &str, path: &str) -> Result<String> {
        let sftp = self.get_sftp(session_id).await?;
        let encoding = self.ssh.get_session_encoding(session_id).await;
        match self
            .read_text_file_once(&sftp, path, encoding.as_deref())
            .await
        {
            Ok(res) => Ok(res),
            Err(err) if is_recoverable_sftp_err(&err) => {
                self.invalidate_sftp_if_same(session_id, &sftp).await;
                let fresh = self.get_sftp(session_id).await?;
                self.read_text_file_once(&fresh, path, encoding.as_deref())
                    .await
            }
            Err(err) => Err(err),
        }
    }

    async fn read_text_file_once(
        &self,
        sftp: &SftpSession,
        path: &str,
        encoding: Option<&str>,
    ) -> Result<String> {
        let clean = sanitize_remote_path(path)?;
        let meta = sftp.metadata(&clean).await?;
        if let Some(sz) = meta.size {
            if sz > MAX_EDITABLE_BYTES as u64 {
                return Err(anyhow!(
                    "file is too large for inline editor ({:.2} MB > 2 MB limit)",
                    sz as f64 / (1024.0 * 1024.0)
                ));
            }
        }
        let file = sftp.open(&clean).await?;
        let mut bytes = Vec::with_capacity(
            meta.size
                .map(|s| (s as usize).min(MAX_EDITABLE_BYTES))
                .unwrap_or(4096),
        );
        let mut limited = tokio::io::AsyncReadExt::take(file, (MAX_EDITABLE_BYTES as u64) + 1);
        limited.read_to_end(&mut bytes).await?;
        if bytes.len() > MAX_EDITABLE_BYTES {
            return Err(anyhow!("file exceeds 2 MB inline editor limit"));
        }
        Ok(crate::encoding::decode_remote_text(&bytes, encoding))
    }

    pub async fn write_text_file(&self, session_id: &str, path: &str, content: &str) -> Result<()> {
        let sftp = self.get_sftp(session_id).await?;
        match self.write_text_file_once(&sftp, path, content).await {
            Ok(()) => Ok(()),
            Err(err) if is_recoverable_sftp_err(&err) => {
                self.invalidate_sftp_if_same(session_id, &sftp).await;
                let fresh = self.get_sftp(session_id).await?;
                self.write_text_file_once(&fresh, path, content).await
            }
            Err(err) => Err(err),
        }
    }

    async fn write_text_file_once(
        &self,
        sftp: &SftpSession,
        path: &str,
        content: &str,
    ) -> Result<()> {
        let clean = sanitize_remote_path(path)?;
        if clean == "/" {
            return Err(anyhow!("cannot write file to '/'"));
        }
        sftp.write(&clean, content.as_bytes()).await?;
        Ok(())
    }

    pub async fn upload_paths(
        &self,
        session_id: &str,
        local_paths: Vec<String>,
        remote_dir: &str,
        on_progress: ProgressCallback,
    ) -> Result<Vec<String>> {
        let clean_remote_dir = sanitize_remote_path(remote_dir)?;
        let sftp = self.get_sftp(session_id).await?;

        type UploadScanResult = (Vec<String>, Vec<(PathBuf, String, u64)>);
        let (dirs_to_create, pending_files) = tokio::task::spawn_blocking(move || -> Result<UploadScanResult> {
            let mut dirs = Vec::new();
            let mut files = Vec::new();

            for raw_local in local_paths {
                let local_root = PathBuf::from(&raw_local);
                let root_meta = std::fs::symlink_metadata(&local_root)
                    .with_context(|| format!("local path does not exist: '{}'", local_root.display()))?;
                if root_meta.file_type().is_symlink() {
                    return Err(anyhow!(
                        "refusing to upload top-level symlink '{}'",
                        local_root.display()
                    ));
                }
                let root_name = local_root
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| "upload".to_string());
                let clean_root_name = sanitize_entry_name(&root_name)?;

                if root_meta.is_file() {
                    let remote_file = join_posix(&clean_remote_dir, &clean_root_name);
                    files.push((local_root, remote_file, root_meta.len()));
                } else if root_meta.is_dir() {
                    let remote_base = join_posix(&clean_remote_dir, &clean_root_name);
                    dirs.push(remote_base.clone());

                    for entry_res in WalkDir::new(&local_root)
                        .follow_links(false)
                        .max_depth(MAX_RECURSION_DEPTH)
                    {
                        let entry = entry_res.map_err(|e| {
                            anyhow!("failed traversing local directory '{}': {e}", local_root.display())
                        })?;
                        if entry.file_type().is_symlink() {
                            continue;
                        }
                        let rel = match entry.path().strip_prefix(&local_root) {
                            Ok(r) => r,
                            Err(_) => continue,
                        };
                        if rel.as_os_str().is_empty() {
                            continue;
                        }
                        let mut clean_parts = Vec::new();
                        for c in rel.components() {
                            if let Component::Normal(os) = c {
                                let part = sanitize_entry_name(&os.to_string_lossy())?;
                                clean_parts.push(part);
                            }
                        }
                        if clean_parts.is_empty() {
                            continue;
                        }
                        let rel_posix = clean_parts.join("/");
                        let target_remote = join_posix(&remote_base, &rel_posix);
                        if entry.file_type().is_dir() {
                            dirs.push(target_remote);
                        } else if entry.file_type().is_file() {
                            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                            files.push((entry.path().to_path_buf(), target_remote, size));
                        }
                    }
                }
            }
            Ok((dirs, files))
        })
        .await
        .map_err(|e| anyhow!("upload walk task failed: {e}"))??;

        for dir in dirs_to_create {
            ensure_remote_dir_recursive(&sftp, &dir).await?;
        }

        let (tuning, sem_shared) = self.resolve_tuning().await;
        let _ = tuning.concurrency;
        let mut task_ids = Vec::with_capacity(pending_files.len());
        for (local_path, remote_path, total_bytes) in pending_files {
            let task_id = Uuid::new_v4().to_string();
            let cancel_handle = self.register_cancel(session_id, &task_id).await;
            let file_name = local_path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "file".into());
            let local_str = local_path.to_string_lossy().to_string();

            on_progress(TransferProgressEvent {
                task_id: task_id.clone(),
                session_id: session_id.to_string(),
                direction: TransferDirection::Upload,
                local_path: local_str.clone(),
                remote_path: remote_path.clone(),
                file_name: file_name.clone(),
                bytes_transferred: 0,
                total_bytes,
                speed_bps: 0,
                status: TransferStatus::Queued,
                error: None,
            });

            let sftp_cloned = sftp.clone();
            let sem = sem_shared.clone();
            let cancels_map = self.cancels.clone();
            let limiter = self.limiter.clone();
            let cb = on_progress.clone();
            let sid = session_id.to_string();
            let tid = task_id.clone();

            tokio::spawn(async move {
                run_upload_task(
                    sftp_cloned,
                    sem,
                    cancels_map,
                    limiter,
                    cancel_handle,
                    tid,
                    sid,
                    local_path,
                    local_str,
                    remote_path,
                    file_name,
                    total_bytes,
                    tuning,
                    cb,
                )
                .await;
            });

            task_ids.push(task_id);
        }

        Ok(task_ids)
    }

    pub async fn download_entry(
        &self,
        session_id: &str,
        remote_path: &str,
        local_dir: &str,
        is_dir: bool,
        on_progress: ProgressCallback,
    ) -> Result<Vec<String>> {
        let clean_remote = sanitize_remote_path(remote_path)?;
        if clean_remote == "/" {
            return Err(anyhow!("refusing to download entire root directory '/'"));
        }
        let sftp = self.get_sftp(session_id).await?;
        let local_base = PathBuf::from(local_dir);
        tokio::fs::create_dir_all(&local_base).await?;

        let raw_name = clean_remote
            .rsplit('/')
            .find(|s| !s.is_empty())
            .ok_or_else(|| anyhow!("invalid remote path '{clean_remote}'"))?;
        let clean_name = sanitize_entry_name(raw_name)?;

        let mut pending_files: Vec<(String, PathBuf, u64)> = Vec::new();

        if !is_dir {
            let dest = safe_join_local(&local_base, &clean_name)?;
            let meta = sftp.metadata(&clean_remote).await?;
            let total_bytes = meta.size.unwrap_or(0);
            pending_files.push((clean_remote, dest, total_bytes));
        } else {
            let target_root = safe_join_local(&local_base, &clean_name)?;
            tokio::fs::create_dir_all(&target_root).await?;

            let mut stack: Vec<(String, PathBuf, usize)> = vec![(clean_remote, target_root, 0)];
            let mut visited_dirs: HashSet<String> = HashSet::new();

            while let Some((r_dir, l_dir, depth)) = stack.pop() {
                if depth > MAX_RECURSION_DEPTH {
                    return Err(anyhow!(
                        "maximum SFTP recursion depth ({MAX_RECURSION_DEPTH}) exceeded at '{r_dir}'"
                    ));
                }
                let canon = sftp
                    .canonicalize(&r_dir)
                    .await
                    .unwrap_or_else(|_| r_dir.clone());
                if !visited_dirs.insert(canon) {
                    continue;
                }

                let entries = sftp.read_dir(&r_dir).await?;
                for entry in entries {
                    let raw_entry_name = entry.file_name();
                    if raw_entry_name == "." || raw_entry_name == ".." {
                        continue;
                    }
                    // Reject Zip-Slip / path-traversal names from malicious servers
                    let entry_name = sanitize_entry_name(&raw_entry_name)?;
                    let child_remote = join_posix(&r_dir, &entry_name);
                    let child_local = safe_join_local(&l_dir, &entry_name)?;

                    // Never follow symlinks during recursive download
                    if entry.file_type().is_symlink() {
                        continue;
                    }
                    if entry.file_type().is_dir() {
                        tokio::fs::create_dir_all(&child_local).await?;
                        stack.push((child_remote, child_local, depth + 1));
                    } else if entry.file_type().is_file() {
                        let sz = entry.metadata().size.unwrap_or(0);
                        pending_files.push((child_remote, child_local, sz));
                    }
                }
            }
        }

        let (tuning, sem_shared) = self.resolve_tuning().await;
        let _ = tuning.concurrency;
        let mut task_ids = Vec::with_capacity(pending_files.len());
        for (remote_file, local_file, known_size) in pending_files {
            let task_id = Uuid::new_v4().to_string();
            let cancel_handle = self.register_cancel(session_id, &task_id).await;
            let file_name = local_file
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "file".into());
            let local_str = local_file.to_string_lossy().to_string();

            on_progress(TransferProgressEvent {
                task_id: task_id.clone(),
                session_id: session_id.to_string(),
                direction: TransferDirection::Download,
                local_path: local_str.clone(),
                remote_path: remote_file.clone(),
                file_name: file_name.clone(),
                bytes_transferred: 0,
                total_bytes: known_size,
                speed_bps: 0,
                status: TransferStatus::Queued,
                error: None,
            });

            let sftp_cloned = sftp.clone();
            let sem = sem_shared.clone();
            let cancels_map = self.cancels.clone();
            let limiter = self.limiter.clone();
            let cb = on_progress.clone();
            let sid = session_id.to_string();
            let tid = task_id.clone();

            tokio::spawn(async move {
                run_download_task(
                    sftp_cloned,
                    sem,
                    cancels_map,
                    limiter,
                    cancel_handle,
                    tid,
                    sid,
                    remote_file,
                    local_file,
                    local_str,
                    file_name,
                    known_size,
                    tuning,
                    cb,
                )
                .await;
            });

            task_ids.push(task_id);
        }

        Ok(task_ids)
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_upload_task(
    sftp: Arc<SftpSession>,
    semaphore: Arc<Semaphore>,
    cancels: Arc<Mutex<HashMap<String, (String, CancelHandle)>>>,
    limiter: GlobalBandwidthLimiter,
    cancel_handle: CancelHandle,
    task_id: String,
    session_id: String,
    local_path: PathBuf,
    local_str: String,
    remote_path: String,
    file_name: String,
    total_bytes: u64,
    tuning: SftpTransferTuning,
    on_progress: ProgressCallback,
) {
    let permit = tokio::select! {
        biased;
        _ = cancel_handle.cancelled() => {
            cancels.lock().await.remove(&task_id);
            on_progress(TransferProgressEvent {
                task_id,
                session_id,
                direction: TransferDirection::Upload,
                local_path: local_str,
                remote_path,
                file_name,
                bytes_transferred: 0,
                total_bytes,
                speed_bps: 0,
                status: TransferStatus::Cancelled,
                error: None,
            });
            return;
        }
        res = semaphore.acquire_owned() => {
            match res {
                Ok(p) => p,
                Err(_) => return,
            }
        }
    };

    if cancel_handle.is_cancelled() {
        drop(permit);
        cancels.lock().await.remove(&task_id);
        on_progress(TransferProgressEvent {
            task_id,
            session_id,
            direction: TransferDirection::Upload,
            local_path: local_str,
            remote_path,
            file_name,
            bytes_transferred: 0,
            total_bytes,
            speed_bps: 0,
            status: TransferStatus::Cancelled,
            error: None,
        });
        return;
    }

    on_progress(TransferProgressEvent {
        task_id: task_id.clone(),
        session_id: session_id.clone(),
        direction: TransferDirection::Upload,
        local_path: local_str.clone(),
        remote_path: remote_path.clone(),
        file_name: file_name.clone(),
        bytes_transferred: 0,
        total_bytes,
        speed_bps: 0,
        status: TransferStatus::Running,
        error: None,
    });

    // Deterministic sibling `.arcshell.part` remote staging file enables byte-offset upload resume
    // and atomic replacement on completion.
    let remote_part_path = format!("{remote_path}.arcshell.part");

    let result: Result<u64> = async {
        let mut local_file = tokio::fs::File::open(&local_path).await?;
        let existing_remote_len = sftp
            .metadata(&remote_part_path)
            .await
            .ok()
            .filter(|m| m.is_regular())
            .and_then(|m| m.size)
            .unwrap_or(0);

        let (mut remote_file, resume_offset) =
            if existing_remote_len > 0 && total_bytes > 0 && existing_remote_len < total_bytes {
                local_file.seek(SeekFrom::Start(existing_remote_len)).await?;
                let f = sftp
                    .open_with_flags(&remote_part_path, OpenFlags::WRITE | OpenFlags::APPEND)
                    .await?;
                log::info!(
                    "Resuming SFTP upload '{}' from offset {} / {}",
                    file_name,
                    existing_remote_len,
                    total_bytes
                );
                (f, existing_remote_len)
            } else {
                (sftp.create(&remote_part_path).await?, 0u64)
            };

        let mut buf = vec![0u8; tuning.chunk_size_bytes];
        let mut transferred = resume_offset;
        let mut session_bytes = 0u64;
        let started = Instant::now();
        let mut last_emit = Instant::now();

        loop {
            if cancel_handle.is_cancelled() {
                let _ = remote_file.shutdown().await;
                return Err(anyhow!("cancelled"));
            }
            if cancel_handle.is_paused() {
                on_progress(TransferProgressEvent {
                    task_id: task_id.clone(),
                    session_id: session_id.clone(),
                    direction: TransferDirection::Upload,
                    local_path: local_str.clone(),
                    remote_path: remote_path.clone(),
                    file_name: file_name.clone(),
                    bytes_transferred: transferred,
                    total_bytes: total_bytes.max(transferred),
                    speed_bps: 0,
                    status: TransferStatus::Paused,
                    error: None,
                });
                if let Err(e) = cancel_handle.wait_while_paused().await {
                    let _ = remote_file.shutdown().await;
                    return Err(e);
                }
            }

            let read_res = tokio::select! {
                biased;
                _ = cancel_handle.cancelled() => {
                    let _ = remote_file.shutdown().await;
                    return Err(anyhow!("cancelled"));
                }
                r = local_file.read(&mut buf) => r?,
            };
            if read_res == 0 {
                break;
            }

            tokio::select! {
                biased;
                _ = cancel_handle.cancelled() => {
                    let _ = remote_file.shutdown().await;
                    return Err(anyhow!("cancelled"));
                }
                w = remote_file.write_all(&buf[..read_res]) => w?,
            }

            transferred += read_res as u64;
            session_bytes += read_res as u64;
            if let Err(e) = limiter
                .acquire(read_res, tuning.speed_limit_bps, &cancel_handle)
                .await
            {
                let _ = remote_file.shutdown().await;
                return Err(e);
            }

            if last_emit.elapsed().as_millis() >= 80 {
                let elapsed = started.elapsed().as_secs_f64().max(0.05);
                let speed_bps = (session_bytes as f64 / elapsed) as u64;
                on_progress(TransferProgressEvent {
                    task_id: task_id.clone(),
                    session_id: session_id.clone(),
                    direction: TransferDirection::Upload,
                    local_path: local_str.clone(),
                    remote_path: remote_path.clone(),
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
        remote_file.flush().await?;
        remote_file.shutdown().await?;
        // SFTP v3 rename fails if destination already exists; remove old target first if needed.
        if sftp.rename(&remote_part_path, &remote_path).await.is_err() {
            let _ = sftp.remove_file(&remote_path).await;
            sftp.rename(&remote_part_path, &remote_path)
                .await
                .with_context(|| {
                    format!("failed committing uploaded file '{remote_part_path}' -> '{remote_path}'")
                })?;
        }
        Ok(transferred)
    }
    .await;

    drop(permit);
    cancels.lock().await.remove(&task_id);

    match result {
        Ok(final_bytes) => {
            on_progress(TransferProgressEvent {
                task_id,
                session_id,
                direction: TransferDirection::Upload,
                local_path: local_str,
                remote_path,
                file_name,
                bytes_transferred: final_bytes,
                total_bytes: total_bytes.max(final_bytes),
                speed_bps: 0,
                status: TransferStatus::Completed,
                error: None,
            });
        }
        Err(e) => {
            let is_cancel = cancel_handle.is_cancelled();
            on_progress(TransferProgressEvent {
                task_id,
                session_id,
                direction: TransferDirection::Upload,
                local_path: local_str,
                remote_path,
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
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_download_task(
    sftp: Arc<SftpSession>,
    semaphore: Arc<Semaphore>,
    cancels: Arc<Mutex<HashMap<String, (String, CancelHandle)>>>,
    limiter: GlobalBandwidthLimiter,
    cancel_handle: CancelHandle,
    task_id: String,
    session_id: String,
    remote_path: String,
    local_path: PathBuf,
    local_str: String,
    file_name: String,
    known_size: u64,
    tuning: SftpTransferTuning,
    on_progress: ProgressCallback,
) {
    let permit = tokio::select! {
        biased;
        _ = cancel_handle.cancelled() => {
            cancels.lock().await.remove(&task_id);
            on_progress(TransferProgressEvent {
                task_id,
                session_id,
                direction: TransferDirection::Download,
                local_path: local_str,
                remote_path,
                file_name,
                bytes_transferred: 0,
                total_bytes: known_size,
                speed_bps: 0,
                status: TransferStatus::Cancelled,
                error: None,
            });
            return;
        }
        res = semaphore.acquire_owned() => {
            match res {
                Ok(p) => p,
                Err(_) => return,
            }
        }
    };

    if cancel_handle.is_cancelled() {
        drop(permit);
        cancels.lock().await.remove(&task_id);
        on_progress(TransferProgressEvent {
            task_id,
            session_id,
            direction: TransferDirection::Download,
            local_path: local_str,
            remote_path,
            file_name,
            bytes_transferred: 0,
            total_bytes: known_size,
            speed_bps: 0,
            status: TransferStatus::Cancelled,
            error: None,
        });
        return;
    }

    let total_bytes = if known_size > 0 {
        known_size
    } else {
        sftp.metadata(&remote_path)
            .await
            .ok()
            .and_then(|m| m.size)
            .unwrap_or(0)
    };

    on_progress(TransferProgressEvent {
        task_id: task_id.clone(),
        session_id: session_id.clone(),
        direction: TransferDirection::Download,
        local_path: local_str.clone(),
        remote_path: remote_path.clone(),
        file_name: file_name.clone(),
        bytes_transferred: 0,
        total_bytes,
        speed_bps: 0,
        status: TransferStatus::Running,
        error: None,
    });

    // Deterministic sibling .arcshell.part file enables byte-offset download resume
    // while never destroying an existing completed file at `local_path`.
    let part_path = PathBuf::from(format!("{}.arcshell.part", local_path.display()));

    let result: Result<u64> = async {
        if let Some(parent) = local_path.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        let is_symlink = tokio::fs::symlink_metadata(&local_path)
            .await
            .is_ok_and(|meta| meta.file_type().is_symlink());
        if is_symlink {
            return Err(anyhow!(
                "refusing to overwrite local symlink '{}'",
                local_path.display()
            ));
        }

        let existing_part_len = tokio::fs::metadata(&part_path)
            .await
            .ok()
            .filter(|m| m.is_file())
            .map(|m| m.len())
            .unwrap_or(0);

        let mut remote_file = sftp.open(&remote_path).await?;
        let (mut local_file, resume_offset) =
            if existing_part_len > 0 && total_bytes > 0 && existing_part_len < total_bytes {
                remote_file.seek(SeekFrom::Start(existing_part_len)).await?;
                let f = tokio::fs::OpenOptions::new()
                    .write(true)
                    .append(true)
                    .open(&part_path)
                    .await?;
                log::info!(
                    "Resuming SFTP download '{}' from offset {} / {}",
                    file_name,
                    existing_part_len,
                    total_bytes
                );
                (f, existing_part_len)
            } else {
                (tokio::fs::File::create(&part_path).await?, 0u64)
            };

        let mut buf = vec![0u8; tuning.chunk_size_bytes];
        let mut transferred = resume_offset;
        let mut session_bytes = 0u64;
        let started = Instant::now();
        let mut last_emit = Instant::now();

        loop {
            if cancel_handle.is_cancelled() {
                return Err(anyhow!("cancelled"));
            }
            if cancel_handle.is_paused() {
                on_progress(TransferProgressEvent {
                    task_id: task_id.clone(),
                    session_id: session_id.clone(),
                    direction: TransferDirection::Download,
                    local_path: local_str.clone(),
                    remote_path: remote_path.clone(),
                    file_name: file_name.clone(),
                    bytes_transferred: transferred,
                    total_bytes: total_bytes.max(transferred),
                    speed_bps: 0,
                    status: TransferStatus::Paused,
                    error: None,
                });
                cancel_handle.wait_while_paused().await?;
            }
            let n = tokio::select! {
                biased;
                _ = cancel_handle.cancelled() => {
                    return Err(anyhow!("cancelled"));
                }
                r = remote_file.read(&mut buf) => r?,
            };
            if n == 0 {
                break;
            }
            local_file.write_all(&buf[..n]).await?;
            transferred += n as u64;
            session_bytes += n as u64;
            limiter
                .acquire(n, tuning.speed_limit_bps, &cancel_handle)
                .await?;

            if last_emit.elapsed().as_millis() >= 80 {
                let elapsed = started.elapsed().as_secs_f64().max(0.05);
                let speed_bps = (session_bytes as f64 / elapsed) as u64;
                on_progress(TransferProgressEvent {
                    task_id: task_id.clone(),
                    session_id: session_id.clone(),
                    direction: TransferDirection::Download,
                    local_path: local_str.clone(),
                    remote_path: remote_path.clone(),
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
        local_file.sync_all().await?;
        drop(local_file);
        tokio::fs::rename(&part_path, &local_path)
            .await
            .with_context(|| {
                format!(
                    "failed committing downloaded file '{}' -> '{}'",
                    part_path.display(),
                    local_path.display()
                )
            })?;
        Ok(transferred)
    }
    .await;

    drop(permit);
    cancels.lock().await.remove(&task_id);

    match result {
        Ok(final_bytes) => {
            on_progress(TransferProgressEvent {
                task_id,
                session_id,
                direction: TransferDirection::Download,
                local_path: local_str,
                remote_path,
                file_name,
                bytes_transferred: final_bytes,
                total_bytes: total_bytes.max(final_bytes),
                speed_bps: 0,
                status: TransferStatus::Completed,
                error: None,
            });
        }
        Err(e) => {
            // Preserve non-empty .arcshell.part so retrying resumes from interrupted offset.
            let keep_partial = tokio::fs::metadata(&part_path)
                .await
                .ok()
                .is_some_and(|m| m.len() > 0 && total_bytes > 0 && m.len() < total_bytes);
            if !keep_partial {
                let _ = tokio::fs::remove_file(&part_path).await;
            }
            let is_cancel = cancel_handle.is_cancelled();
            on_progress(TransferProgressEvent {
                task_id,
                session_id,
                direction: TransferDirection::Download,
                local_path: local_str,
                remote_path,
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
        }
    }
}

fn is_recoverable_sftp_err(err: &anyhow::Error) -> bool {
    let msg = format!("{err:#}").to_ascii_lowercase();
    [
        "closed",
        "eof",
        "broken pipe",
        "reset by peer",
        "timed out",
        "timeout",
        "channel",
        "transport",
        "unexpected",
    ]
    .iter()
    .any(|kw| msg.contains(kw))
}

pub fn sanitize_remote_path(path: &str) -> Result<String> {
    if path.contains('\0') {
        return Err(anyhow!("remote path contains NUL byte"));
    }
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("remote path cannot be empty"));
    }
    if trimmed.contains('\\') {
        return Err(anyhow!("remote POSIX path cannot contain backslash"));
    }
    let is_abs = trimmed.starts_with('/');
    let mut parts = Vec::new();
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            return Err(anyhow!(
                "path traversal segment '..' is not allowed in remote path '{path}'"
            ));
        }
        parts.push(seg);
    }
    if is_abs {
        if parts.is_empty() {
            Ok("/".to_string())
        } else {
            Ok(format!("/{}", parts.join("/")))
        }
    } else if parts.is_empty() {
        Ok(".".to_string())
    } else {
        Ok(parts.join("/"))
    }
}

pub fn validate_delete_target(path: &str) -> Result<String> {
    let clean = sanitize_remote_path(path)?;
    if clean == "/" || clean == "." || clean == ".." {
        return Err(anyhow!("refusing destructive delete on '{clean}'"));
    }
    Ok(clean)
}

pub fn sanitize_entry_name(name: &str) -> Result<String> {
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.contains('/')
        || name.contains('\\')
        || name.contains('\0')
        || name.contains(':')
        || name.ends_with('.')
        || name.ends_with(' ')
        || name
            .chars()
            .any(|c| c.is_control() || matches!(c, '<' | '>' | '"' | '|' | '?' | '*'))
    {
        return Err(anyhow!("unsafe or invalid entry name: '{name}'"));
    }
    let stem = name.split('.').next().unwrap_or(name).to_ascii_uppercase();
    if matches!(
        stem.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    ) {
        return Err(anyhow!("reserved Windows device name not allowed: '{name}'"));
    }
    let mut comps = Path::new(name).components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => Ok(name.to_string()),
        _ => Err(anyhow!("unsafe path component in entry name: '{name}'")),
    }
}

pub fn safe_join_local(base_dir: &Path, entry_name: &str) -> Result<PathBuf> {
    let clean = sanitize_entry_name(entry_name)?;
    let joined = base_dir.join(&clean);
    if joined.parent() != Some(base_dir) {
        return Err(anyhow!(
            "Zip-Slip protection blocked path escape: '{}'",
            joined.display()
        ));
    }
    Ok(joined)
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
        if acc.is_empty() || acc == "/" {
            acc.push_str(part);
        } else {
            acc.push('/');
            acc.push_str(part);
        }
        if !sftp.try_exists(&acc).await.unwrap_or(false) {
            if let Err(err) = sftp.create_dir(&acc).await {
                if !sftp.try_exists(&acc).await.unwrap_or(false) {
                    return Err(anyhow::Error::from(err)
                        .context(format!("failed creating remote directory '{acc}'")));
                }
            }
        }
    }
    Ok(())
}

async fn delete_remote_dir_recursive(sftp: &SftpSession, root: &str) -> Result<()> {
    let clean_root = validate_delete_target(root)?;
    let mut stack: Vec<(String, bool, usize)> = vec![(clean_root, false, 0)];
    let mut visited_dirs: HashSet<String> = HashSet::new();

    while let Some((dir, visited, depth)) = stack.pop() {
        if visited {
            sftp.remove_dir(&dir)
                .await
                .with_context(|| format!("failed removing directory '{dir}'"))?;
            continue;
        }
        if depth > MAX_RECURSION_DEPTH {
            return Err(anyhow!(
                "maximum SFTP delete recursion depth ({MAX_RECURSION_DEPTH}) exceeded at '{dir}'"
            ));
        }
        let canon = sftp
            .canonicalize(&dir)
            .await
            .unwrap_or_else(|_| dir.clone());
        if !visited_dirs.insert(canon) {
            continue;
        }
        stack.push((dir.clone(), true, depth));
        let entries = sftp.read_dir(&dir).await?;
        for entry in entries {
            let name = entry.file_name();
            if name == "." || name == ".." {
                continue;
            }
            let clean_name = validate_remote_entry_name(&name)?;
            let child = join_posix(&dir, &clean_name);
            if entry.file_type().is_symlink() {
                sftp.remove_file(&child)
                    .await
                    .with_context(|| format!("failed unlinking symlink '{child}'"))?;
            } else if entry.file_type().is_dir() {
                stack.push((child, false, depth + 1));
            } else {
                sftp.remove_file(&child)
                    .await
                    .with_context(|| format!("failed removing file '{child}'"))?;
            }
        }
    }
    Ok(())
}

fn validate_remote_entry_name(name: &str) -> Result<String> {
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.contains('/')
        || name.contains('\0')
    {
        return Err(anyhow!("unsafe remote entry name '{name}'"));
    }
    Ok(name.to_string())
}

fn parse_chmod_mode(mode_octal: &str) -> Result<u32> {
    let trimmed = mode_octal.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("chmod mode cannot be empty"));
    }
    let mode = u32::from_str_radix(trimmed, 8)
        .with_context(|| format!("invalid octal mode: {mode_octal}"))?;
    if mode > 0o7777 {
        return Err(anyhow!("chmod mode must be <= 7777"));
    }
    Ok(mode)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_zip_slip_and_path_traversal() {
        assert!(sanitize_entry_name("../etc/passwd").is_err());
        assert!(sanitize_entry_name("..\\evil.exe").is_err());
        assert!(sanitize_entry_name("sub/file.txt").is_err());
        assert!(sanitize_entry_name("..").is_err());
        assert!(sanitize_entry_name(".").is_err());
        assert!(sanitize_entry_name("").is_err());
        assert!(sanitize_entry_name("good\0bad").is_err());
        assert_eq!(sanitize_entry_name("archive.tar.gz").unwrap(), "archive.tar.gz");

        let base = PathBuf::from("downloads");
        assert!(safe_join_local(&base, "../escape.txt").is_err());
        assert!(safe_join_local(&base, "nested/escape.txt").is_err());
        assert_eq!(
            safe_join_local(&base, "ok.log").unwrap(),
            base.join("ok.log")
        );
    }

    #[test]
    fn sanitizes_remote_paths_and_blocks_root_delete() {
        assert_eq!(
            sanitize_remote_path("/var//log/./nginx/").unwrap(),
            "/var/log/nginx"
        );
        assert!(sanitize_remote_path("/var/log/../../etc/shadow").is_err());
        assert!(sanitize_remote_path("  ").is_err());
        assert!(sanitize_remote_path("/tmp/\0evil").is_err());
        assert!(sanitize_remote_path(r"\windows\path").is_err());

        assert!(validate_delete_target("/").is_err());
        assert!(validate_delete_target("///").is_err());
        assert!(validate_delete_target("/./").is_err());
        assert!(validate_delete_target(".").is_err());
        assert_eq!(
            validate_delete_target("/var/log/old/").unwrap(),
            "/var/log/old"
        );
    }

    #[test]
    fn rejects_windows_reserved_names_ads_and_validates_chmod() {
        for bad in ["CON", "nul", "COM1.txt", "lpt9.log", "foo:bar", "aux."] {
            assert!(sanitize_entry_name(bad).is_err(), "expected err for {bad}");
        }
        assert_eq!(sanitize_entry_name("console.log").unwrap(), "console.log");

        assert_eq!(parse_chmod_mode("4755").unwrap(), 0o4755);
        assert_eq!(parse_chmod_mode("0644").unwrap(), 0o644);
        assert!(parse_chmod_mode("10000").is_err());
        assert!(parse_chmod_mode("77777").is_err());
        assert!(parse_chmod_mode("999").is_err());
        assert!(parse_chmod_mode("  ").is_err());
    }
}
