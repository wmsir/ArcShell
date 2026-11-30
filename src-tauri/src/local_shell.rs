use anyhow::{anyhow, Result};
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex as StdMutex};
use tokio::sync::Mutex;

pub type LocalDataCallback = Arc<dyn Fn(String, Vec<u8>) + Send + Sync>;
pub type LocalCloseCallback = Arc<dyn Fn(String, Option<String>) + Send + Sync>;

struct LocalPaneHandle {
    master: StdMutex<Box<dyn MasterPty + Send>>,
    writer: StdMutex<Box<dyn Write + Send>>,
}

pub struct LocalShellManager {
    panes: Arc<Mutex<HashMap<String, Arc<LocalPaneHandle>>>>,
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
        let pty_system = native_pty_system();
        let pair = pty_system.openpty(PtySize {
            rows: rows.max(5),
            cols: cols.max(20),
            pixel_width: 0,
            pixel_height: 0,
        })?;

        #[cfg(target_os = "windows")]
        let mut cmd = {
            let mut c = CommandBuilder::new("powershell.exe");
            c.arg("-NoLogo");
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

        let mut child = pair.slave.spawn_command(cmd)?;
        drop(pair.slave);

        let mut reader = pair.master.try_clone_reader()?;
        let writer = pair.master.take_writer()?;

        let handle = Arc::new(LocalPaneHandle {
            master: StdMutex::new(pair.master),
            writer: StdMutex::new(writer),
        });
        self.panes.lock().await.insert(pane_id.to_string(), handle);

        let pid = pane_id.to_string();
        let panes_ref = self.panes.clone();
        let rt = tokio::runtime::Handle::current();
        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => on_data(pid.clone(), buf[..n].to_vec()),
                    Err(_) => break,
                }
            }
            let _ = child.wait();
            let panes_inner = panes_ref.clone();
            let pid_inner = pid.clone();
            rt.spawn(async move {
                panes_inner.lock().await.remove(&pid_inner);
            });
            on_close(pid, None);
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
        let mut w = handle
            .writer
            .lock()
            .map_err(|_| anyhow!("local shell writer lock poisoned"))?;
        w.write_all(data)?;
        w.flush()?;
        Ok(())
    }

    pub async fn resize_shell(&self, pane_id: &str, cols: u16, rows: u16) -> Result<()> {
        let handle = {
            let guard = self.panes.lock().await;
            guard.get(pane_id).cloned()
        };
        if let Some(handle) = handle {
            if let Ok(m) = handle.master.lock() {
                let _ = m.resize(PtySize {
                    rows: rows.max(5),
                    cols: cols.max(20),
                    pixel_width: 0,
                    pixel_height: 0,
                });
            }
        }
        Ok(())
    }

    pub async fn close_shell(&self, pane_id: &str) -> Result<()> {
        self.panes.lock().await.remove(pane_id);
        Ok(())
    }
}
