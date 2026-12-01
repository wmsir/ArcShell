use anyhow::{anyhow, Result};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use tokio::sync::{mpsc, Mutex};
use uuid::Uuid;

pub type LocalDataCallback = Arc<dyn Fn(String, Vec<u8>) + Send + Sync>;
pub type LocalCloseCallback = Arc<dyn Fn(String, Option<String>) + Send + Sync>;

const TERMINAL_COALESCE_BYTES: usize = 16 * 1024;
const TERMINAL_COALESCE_MS: u64 = 12;

struct LocalPaneHandle {
    instance_id: Uuid,
    master: StdMutex<Box<dyn MasterPty + Send>>,
    writer: StdMutex<Box<dyn Write + Send>>,
    killer: StdMutex<Box<dyn ChildKiller + Send + Sync>>,
}

impl Drop for LocalPaneHandle {
    fn drop(&mut self) {
        if let Ok(mut k) = self.killer.lock() {
            let _ = k.kill();
        }
    }
}

pub struct LocalShellManager {
    panes: Arc<Mutex<HashMap<String, Arc<LocalPaneHandle>>>>,
}

impl Default for LocalShellManager {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(target_os = "windows")]
fn resolve_windows_shell() -> &'static str {
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            if dir.join("pwsh.exe").is_file() {
                return "pwsh.exe";
            }
        }
    }
    "powershell.exe"
}

impl LocalShellManager {
    pub fn new() -> Self {
        Self {
            panes: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub async fn open_shell(
        &self,
        pane_id: &str,
        cols: u16,
        rows: u16,
        on_data: LocalDataCallback,
        on_close: LocalCloseCallback,
    ) -> Result<()> {
        let instance_id = Uuid::new_v4();
        let (handle, mut reader, mut child) = tokio::task::spawn_blocking(move || -> Result<_> {
            let pty_system = native_pty_system();
            let pair = pty_system.openpty(PtySize {
                rows: rows.max(5),
                cols: cols.max(20),
                pixel_width: 0,
                pixel_height: 0,
            })?;

            #[cfg(target_os = "windows")]
            let mut cmd = {
                let mut c = CommandBuilder::new(resolve_windows_shell());
                c.arg("-NoLogo");
                c.env("TERM", "xterm-256color");
                c
            };

            #[cfg(not(target_os = "windows"))]
            let mut cmd = {
                let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".to_string());
                let mut c = CommandBuilder::new(shell);
                c.env("TERM", "xterm-256color");
                c
            };

            if let Some(home) = dirs::home_dir() {
                cmd.cwd(home);
            }

            let child = pair.slave.spawn_command(cmd)?;
            drop(pair.slave);
            let killer = child.clone_killer();

            let reader = pair.master.try_clone_reader()?;
            let writer = pair.master.take_writer()?;

            let handle = Arc::new(LocalPaneHandle {
                instance_id,
                master: StdMutex::new(pair.master),
                writer: StdMutex::new(writer),
                killer: StdMutex::new(killer),
            });
            Ok((handle, reader, child))
        })
        .await
        .map_err(|e| anyhow!("local shell spawn task failed: {e}"))??;

        let previous = self
            .panes
            .lock()
            .await
            .insert(pane_id.to_string(), handle);
        if let Some(prev) = previous {
            let _ = tokio::task::spawn_blocking(move || {
                if let Ok(mut k) = prev.killer.lock() {
                    let _ = k.kill();
                }
            })
            .await;
        }

        let (tx, mut rx) = mpsc::channel::<Vec<u8>>(512);
        let pid = pane_id.to_string();
        let panes_ref = self.panes.clone();

        tokio::spawn(async move {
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
                            on_data(pid.clone(), std::mem::take(&mut pending));
                        }
                        flush_deadline = None;
                    }
                    chunk_opt = rx.recv() => {
                        match chunk_opt {
                            Some(chunk) => {
                                pending.extend_from_slice(&chunk);
                                if pending.len() >= TERMINAL_COALESCE_BYTES {
                                    on_data(pid.clone(), std::mem::take(&mut pending));
                                    flush_deadline = None;
                                } else if flush_deadline.is_none() {
                                    flush_deadline = Some(
                                        tokio::time::Instant::now()
                                            + Duration::from_millis(TERMINAL_COALESCE_MS),
                                    );
                                }
                            }
                            None => break,
                        }
                    }
                }
            }
            if !pending.is_empty() {
                on_data(pid.clone(), pending);
            }
            {
                let mut guard = panes_ref.lock().await;
                if guard.get(&pid).is_some_and(|h| h.instance_id == instance_id) {
                    guard.remove(&pid);
                }
            }
            on_close(pid, None);
        });

        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if tx.blocking_send(buf[..n].to_vec()).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
            let _ = child.wait();
        });

        Ok(())
    }

    pub async fn write_shell(&self, pane_id: &str, data: &[u8]) -> Result<()> {
        let handle = {
            let guard = self.panes.lock().await;
            guard
                .get(pane_id)
                .cloned()
                .ok_or_else(|| anyhow!("local shell pane not found: {pane_id}"))?
        };
        let payload = data.to_vec();
        tokio::task::spawn_blocking(move || -> Result<()> {
            let mut w = handle
                .writer
                .lock()
                .map_err(|_| anyhow!("local shell writer lock poisoned"))?;
            w.write_all(&payload)?;
            w.flush()?;
            Ok(())
        })
        .await
        .map_err(|e| anyhow!("local shell write task failed: {e}"))??;
        Ok(())
    }

    pub async fn resize_shell(&self, pane_id: &str, cols: u16, rows: u16) -> Result<()> {
        let handle = {
            let guard = self.panes.lock().await;
            guard.get(pane_id).cloned()
        };
        if let Some(handle) = handle {
            let _ = tokio::task::spawn_blocking(move || {
                if let Ok(m) = handle.master.lock() {
                    let _ = m.resize(PtySize {
                        rows: rows.max(5),
                        cols: cols.max(20),
                        pixel_width: 0,
                        pixel_height: 0,
                    });
                }
            })
            .await;
        }
        Ok(())
    }

    pub async fn close_shell(&self, pane_id: &str) -> Result<()> {
        let removed = self.panes.lock().await.remove(pane_id);
        if let Some(handle) = removed {
            let _ = tokio::task::spawn_blocking(move || {
                if let Ok(mut k) = handle.killer.lock() {
                    let _ = k.kill();
                }
            })
            .await;
        }
        Ok(())
    }
}
