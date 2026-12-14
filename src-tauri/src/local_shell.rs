use anyhow::{anyhow, Result};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use tokio::sync::{mpsc, Mutex};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalShellOption {
    pub id: String,
    pub label: String,
    pub available: bool,
}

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
fn find_in_path(exe: &str) -> Option<std::path::PathBuf> {
    let paths = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&paths) {
        let candidate = dir.join(exe);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn find_git_bash() -> Option<std::path::PathBuf> {
    for candidate in [
        r"C:\Program Files\Git\bin\bash.exe",
        r"C:\Program Files\Git\usr\bin\bash.exe",
        r"C:\Program Files (x86)\Git\bin\bash.exe",
    ] {
        let p = std::path::PathBuf::from(candidate);
        if p.is_file() {
            return Some(p);
        }
    }
    let from_git = find_in_path("git.exe")
        .and_then(|git_exe| {
            git_exe
                .parent()
                .and_then(|p| p.parent())
                .map(std::path::Path::to_path_buf)
        })
        .map(|root| root.join("bin").join("bash.exe"))
        .filter(|bash| bash.is_file());
    from_git
}

#[cfg(target_os = "windows")]
fn list_wsl_distros() -> Vec<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    if find_in_path("wsl.exe").is_none() {
        return Vec::new();
    }
    let Ok(out) = std::process::Command::new("wsl.exe")
        .args(["-l", "-q"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    else {
        return Vec::new();
    };
    if !out.status.success() || out.stdout.is_empty() {
        return Vec::new();
    }
    // `wsl -l -q` outputs UTF-16LE on Windows; decode cleanly with UTF-8 fallback.
    let decoded = if out.stdout.len() >= 2 && out.stdout.iter().skip(1).step_by(2).take(16).filter(|&&b| b == 0).count() >= 4 {
        let u16s: Vec<u16> = out
            .stdout
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&c| u16::from_le_bytes(c))
            .collect();
        String::from_utf16_lossy(&u16s)
    } else {
        String::from_utf8_lossy(&out.stdout).into_owned()
    };
    decoded
        .lines()
        .map(|l| l.trim().trim_matches('\u{feff}').trim_matches('\0').trim())
        .filter(|l| !l.is_empty() && l.len() <= 64 && !l.contains(' '))
        .map(ToString::to_string)
        .collect()
}

#[cfg(target_os = "windows")]
fn build_windows_shell_command(preferred: &str) -> CommandBuilder {
    let raw_pref = preferred.trim();
    if let Some(distro) = raw_pref.strip_prefix("wsl:").map(str::trim).filter(|s| !s.is_empty()) {
        let mut c = CommandBuilder::new("wsl.exe");
        c.arg("-d");
        c.arg(distro);
        c.env("TERM", "xterm-256color");
        return c;
    }
    let pref = raw_pref.to_ascii_lowercase();
    let mut c = match pref.as_str() {
        "cmd" => CommandBuilder::new("cmd.exe"),
        "wsl" => CommandBuilder::new("wsl.exe"),
        "powershell" => {
            let mut cmd = CommandBuilder::new("powershell.exe");
            cmd.arg("-NoLogo");
            cmd
        }
        "pwsh" => {
            let exe = if find_in_path("pwsh.exe").is_some() {
                "pwsh.exe"
            } else {
                "powershell.exe"
            };
            let mut cmd = CommandBuilder::new(exe);
            cmd.arg("-NoLogo");
            cmd
        }
        "git-bash" => {
            if let Some(bash) = find_git_bash() {
                let mut cmd = CommandBuilder::new(bash);
                cmd.arg("--login");
                cmd.arg("-i");
                cmd
            } else {
                let mut cmd = CommandBuilder::new("powershell.exe");
                cmd.arg("-NoLogo");
                cmd
            }
        }
        _ => {
            let exe = if find_in_path("pwsh.exe").is_some() {
                "pwsh.exe"
            } else {
                "powershell.exe"
            };
            let mut cmd = CommandBuilder::new(exe);
            cmd.arg("-NoLogo");
            cmd
        }
    };
    c.env("TERM", "xterm-256color");
    c
}

#[cfg(not(target_os = "windows"))]
fn build_unix_shell_command(preferred: &str) -> CommandBuilder {
    let pref = preferred.trim().to_ascii_lowercase();
    let shell = match pref.as_str() {
        "bash" if std::path::Path::new("/bin/bash").is_file() => "/bin/bash".to_string(),
        "zsh" if std::path::Path::new("/bin/zsh").is_file() => "/bin/zsh".to_string(),
        "fish" if std::path::Path::new("/usr/bin/fish").is_file() => "/usr/bin/fish".to_string(),
        "fish" if std::path::Path::new("/usr/local/bin/fish").is_file() => {
            "/usr/local/bin/fish".to_string()
        }
        "fish" if std::path::Path::new("/opt/homebrew/bin/fish").is_file() => {
            "/opt/homebrew/bin/fish".to_string()
        }
        "sh" => "/bin/sh".to_string(),
        _ => std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".to_string()),
    };
    let mut c = CommandBuilder::new(shell);
    c.env("TERM", "xterm-256color");
    c
}

pub fn list_available_local_shells() -> Vec<LocalShellOption> {
    #[cfg(target_os = "windows")]
    {
        let mut opts = vec![
            LocalShellOption {
                id: "auto".into(),
                label: "自动检测 (优先 PowerShell 7)".into(),
                available: true,
            },
            LocalShellOption {
                id: "pwsh".into(),
                label: "PowerShell 7 (pwsh)".into(),
                available: find_in_path("pwsh.exe").is_some(),
            },
            LocalShellOption {
                id: "powershell".into(),
                label: "Windows PowerShell 5.1".into(),
                available: true,
            },
            LocalShellOption {
                id: "cmd".into(),
                label: "命令提示符 (CMD)".into(),
                available: true,
            },
            LocalShellOption {
                id: "wsl".into(),
                label: "WSL (默认 Linux 发行版)".into(),
                available: find_in_path("wsl.exe").is_some(),
            },
            LocalShellOption {
                id: "git-bash".into(),
                label: "Git Bash".into(),
                available: find_git_bash().is_some(),
            },
        ];
        for distro in list_wsl_distros() {
            opts.push(LocalShellOption {
                id: format!("wsl:{distro}"),
                label: format!("WSL: {distro}"),
                available: true,
            });
        }
        opts
    }
    #[cfg(not(target_os = "windows"))]
    {
        vec![
            LocalShellOption {
                id: "auto".into(),
                label: "系统默认 ($SHELL)".into(),
                available: true,
            },
            LocalShellOption {
                id: "zsh".into(),
                label: "Zsh (/bin/zsh)".into(),
                available: std::path::Path::new("/bin/zsh").is_file(),
            },
            LocalShellOption {
                id: "bash".into(),
                label: "Bash (/bin/bash)".into(),
                available: std::path::Path::new("/bin/bash").is_file(),
            },
            LocalShellOption {
                id: "fish".into(),
                label: "Fish".into(),
                available: std::path::Path::new("/usr/bin/fish").is_file()
                    || std::path::Path::new("/usr/local/bin/fish").is_file()
                    || std::path::Path::new("/opt/homebrew/bin/fish").is_file(),
            },
            LocalShellOption {
                id: "sh".into(),
                label: "POSIX sh (/bin/sh)".into(),
                available: true,
            },
        ]
    }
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
        shell_preference: Option<String>,
        on_data: LocalDataCallback,
        on_close: LocalCloseCallback,
    ) -> Result<()> {
        let instance_id = Uuid::new_v4();
        let pref = shell_preference.unwrap_or_else(|| "auto".to_string());
        let (handle, mut reader, mut child) = tokio::task::spawn_blocking(move || -> Result<_> {
            let pty_system = native_pty_system();
            let pair = pty_system.openpty(PtySize {
                rows: rows.max(5),
                cols: cols.max(20),
                pixel_width: 0,
                pixel_height: 0,
            })?;

            #[cfg(target_os = "windows")]
            let mut cmd = build_windows_shell_command(&pref);

            #[cfg(not(target_os = "windows"))]
            let mut cmd = build_unix_shell_command(&pref);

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

        let previous = self.panes.lock().await.insert(pane_id.to_string(), handle);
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
            let mut flow = arcshell_core::flow::PaneFlow::register(&pid);

            loop {
                // While the UI is paused, stop draining the reader thread; its blocking
                // send then stalls, so the PTY fills and the shell blocks (backpressure).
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
                            on_data(pid.clone(), std::mem::take(&mut pending));
                        }
                        flush_deadline = None;
                    }
                    _ = flow.wait_resumed(), if paused => {}
                    chunk_opt = rx.recv(), if !paused => {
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
                if guard
                    .get(&pid)
                    .is_some_and(|h| h.instance_id == instance_id)
                {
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

    pub async fn close_all(&self) {
        let handles: Vec<Arc<LocalPaneHandle>> = {
            let mut guard = self.panes.lock().await;
            guard.drain().map(|(_, h)| h).collect()
        };
        if !handles.is_empty() {
            let _ = tokio::task::spawn_blocking(move || {
                for h in handles {
                    if let Ok(mut k) = h.killer.lock() {
                        let _ = k.kill();
                    }
                }
            })
            .await;
        }
    }
}
