use crate::models::{ConnectResult, HostConfig};
use crate::ssh::{TerminalCloseCallback, TerminalDataCallback};
use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::RwLock;

#[cfg(not(target_env = "ohos"))]
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex as StdMutex,
};
#[cfg(not(target_env = "ohos"))]
use std::time::Duration;
#[cfg(not(target_env = "ohos"))]
use tokio::sync::{mpsc, Mutex};
#[cfg(not(target_env = "ohos"))]
use uuid::Uuid;

#[cfg(not(target_env = "ohos"))]
const TERMINAL_COALESCE_BYTES: usize = 16 * 1024;
#[cfg(not(target_env = "ohos"))]
const TERMINAL_COALESCE_MS: u64 = 12;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialPortInfo {
    pub path: String,
    pub label: String,
}

pub fn list_serial_ports() -> Result<Vec<SerialPortInfo>> {
    #[cfg(not(target_env = "ohos"))]
    {
        let ports = serial2::SerialPort::available_ports()
            .map_err(|e| anyhow!("failed listing serial ports: {e}"))?;
        let mut items: Vec<SerialPortInfo> = ports
            .into_iter()
            .map(|p| {
                let path = p.to_string_lossy().to_string();
                let label = p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or(&path)
                    .to_string();
                SerialPortInfo { path, label }
            })
            .collect();
        items.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(items)
    }
    #[cfg(target_env = "ohos")]
    {
        Ok(Vec::new())
    }
}

#[cfg(not(target_env = "ohos"))]
#[derive(Clone)]
struct SerialLineConfig {
    baud_rate: u32,
    data_bits: u8,
    parity: String,
    stop_bits: u8,
    flow_control: String,
}

#[cfg(not(target_env = "ohos"))]
fn open_configured_serial(path: &str, cfg: &SerialLineConfig) -> std::io::Result<serial2::SerialPort> {
    let baud = cfg.baud_rate;
    let char_size = match cfg.data_bits {
        5 => serial2::CharSize::Bits5,
        6 => serial2::CharSize::Bits6,
        7 => serial2::CharSize::Bits7,
        _ => serial2::CharSize::Bits8,
    };
    let parity = match cfg.parity.trim().to_ascii_lowercase().as_str() {
        "odd" | "o" => serial2::Parity::Odd,
        "even" | "e" => serial2::Parity::Even,
        _ => serial2::Parity::None,
    };
    let stop_bits = match cfg.stop_bits {
        2 => serial2::StopBits::Two,
        _ => serial2::StopBits::One,
    };
    let flow_control = match cfg.flow_control.trim().to_ascii_lowercase().as_str() {
        "hardware" | "rtscts" | "rts/cts" => serial2::FlowControl::RtsCts,
        "software" | "xonxoff" | "xon/xoff" => serial2::FlowControl::XonXoff,
        _ => serial2::FlowControl::None,
    };
    serial2::SerialPort::open(path, move |mut settings: serial2::Settings| {
        settings.set_raw();
        settings.set_baud_rate(baud)?;
        settings.set_char_size(char_size);
        settings.set_parity(parity);
        settings.set_stop_bits(stop_bits);
        settings.set_flow_control(flow_control);
        Ok(settings)
    })
}

#[cfg(not(target_env = "ohos"))]
struct SerialSessionState {
    session_id: String,
    port_path: String,
    line_cfg: SerialLineConfig,
    startup_command: Option<String>,
    startup_sent: AtomicBool,
    port: Mutex<Option<serial2::SerialPort>>,
}

#[cfg(not(target_env = "ohos"))]
struct SerialPaneHandle {
    instance_id: Uuid,
    session_id: String,
    writer: Arc<StdMutex<serial2::SerialPort>>,
    stop_flag: Arc<AtomicBool>,
}

#[cfg(target_env = "ohos")]
struct SerialSessionState;

#[cfg(target_env = "ohos")]
struct SerialPaneHandle {
    session_id: String,
}

pub struct SerialManager {
    sessions: Arc<RwLock<HashMap<String, Arc<SerialSessionState>>>>,
    panes: Arc<RwLock<HashMap<String, SerialPaneHandle>>>,
}

impl Default for SerialManager {
    fn default() -> Self {
        Self::new()
    }
}

impl SerialManager {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(RwLock::new(HashMap::new())),
            panes: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub async fn has_session(&self, session_id: &str) -> bool {
        self.sessions.read().await.contains_key(session_id)
    }

    pub async fn has_pane(&self, pane_id: &str) -> bool {
        self.panes.read().await.contains_key(pane_id)
    }

    pub async fn connect_config(&self, host: &HostConfig) -> Result<ConnectResult> {
        #[cfg(target_env = "ohos")]
        {
            let _ = host;
            return Err(anyhow!(
                "Serial console (COM/ttyUSB) is only available on Windows, macOS, and Linux desktop"
            ));
        }

        #[cfg(not(target_env = "ohos"))]
        {
            let port_path = host.host.trim().to_string();
            if port_path.is_empty() {
                return Err(anyhow!("serial port device path is required (e.g. COM3 or /dev/ttyUSB0)"));
            }
            let baud_rate = host.serial_baud.unwrap_or(115_200).max(300);
            let line_cfg = SerialLineConfig {
                baud_rate,
                data_bits: host.serial_data_bits.unwrap_or(8),
                parity: host
                    .serial_parity
                    .clone()
                    .unwrap_or_else(|| "none".to_string()),
                stop_bits: host.serial_stop_bits.unwrap_or(1),
                flow_control: host
                    .serial_flow_control
                    .clone()
                    .unwrap_or_else(|| "none".to_string()),
            };
            let open_path = port_path.clone();
            let open_cfg = line_cfg.clone();
            let mut port = tokio::task::spawn_blocking(move || {
                open_configured_serial(&open_path, &open_cfg)
            })
            .await
            .map_err(|e| anyhow!("serial open task failed: {e}"))?
            .map_err(|e| anyhow!("failed opening serial port '{port_path}' @ {baud_rate} baud: {e}"))?;

            let _ = port.set_read_timeout(Duration::from_millis(80));

            let session_id = Uuid::new_v4().to_string();
            let host_label = if host.name.trim().is_empty() {
                format!("{port_path} @ {baud_rate}")
            } else {
                host.name.clone()
            };
            let startup_command = host
                .startup_command
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);

            let state = Arc::new(SerialSessionState {
                session_id: session_id.clone(),
                port_path: port_path.clone(),
                line_cfg,
                startup_command,
                startup_sent: AtomicBool::new(false),
                port: Mutex::new(Some(port)),
            });
            self.sessions.write().await.insert(session_id.clone(), state);

            Ok(ConnectResult {
                session_id,
                host_label,
                home_dir: format!("serial://{port_path}?baud={baud_rate}"),
            })
        }
    }

    pub async fn open_shell(
        &self,
        session_id: &str,
        pane_id: &str,
        on_data: TerminalDataCallback,
        on_close: TerminalCloseCallback,
    ) -> Result<()> {
        #[cfg(target_env = "ohos")]
        {
            let _ = (session_id, pane_id, on_data, on_close);
            return Err(anyhow!("Serial console is not supported on HarmonyOS"));
        }

        #[cfg(not(target_env = "ohos"))]
        {
            let session = self
                .sessions
                .read()
                .await
                .get(session_id)
                .cloned()
                .ok_or_else(|| anyhow!("serial session not found: {session_id}"))?;

            let port = {
                let mut guard = session.port.lock().await;
                if let Some(existing) = guard.take() {
                    existing
                } else {
                    let path = session.port_path.clone();
                    let cfg = session.line_cfg.clone();
                    let mut reopened = tokio::task::spawn_blocking(move || {
                        open_configured_serial(&path, &cfg)
                    })
                    .await
                    .map_err(|e| anyhow!("serial reopen task failed: {e}"))?
                    .map_err(|e| anyhow!("failed reopening serial port {}: {e}", session.port_path))?;
                    let _ = reopened.set_read_timeout(Duration::from_millis(80));
                    reopened
                }
            };

            let reader = port
                .try_clone()
                .map_err(|e| anyhow!("failed cloning serial port reader handle: {e}"))?;
            let writer = Arc::new(StdMutex::new(port));
            let stop_flag = Arc::new(AtomicBool::new(false));
            let instance_id = Uuid::new_v4();

            if let Some(prev) = self.panes.write().await.insert(
                pane_id.to_string(),
                SerialPaneHandle {
                    instance_id,
                    session_id: session.session_id.clone(),
                    writer: writer.clone(),
                    stop_flag: stop_flag.clone(),
                },
            ) {
                prev.stop_flag.store(true, Ordering::SeqCst);
            }

            let startup_cmd = session
                .startup_command
                .as_deref()
                .filter(|cmd| !cmd.is_empty())
                .map(ToString::to_string)
                .filter(|_| !session.startup_sent.swap(true, Ordering::SeqCst));
            if let Some(cmd) = startup_cmd {
                let startup_writer = writer.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(300)).await;
                    let payload = if cmd.ends_with('\r') || cmd.ends_with('\n') {
                        cmd
                    } else {
                        format!("{cmd}\r\n")
                    };
                    let _ = tokio::task::spawn_blocking(move || {
                        if let Ok(w) = startup_writer.lock() {
                            let _ = w.write_all(payload.as_bytes());
                        }
                    })
                    .await;
                });
            }

            let (tx, mut rx) = mpsc::channel::<Vec<u8>>(256);
            let reader_stop = stop_flag.clone();
            std::thread::spawn(move || {
                let mut buf = [0u8; 4096];
                while !reader_stop.load(Ordering::SeqCst) {
                    match reader.read(&mut buf) {
                        Ok(0) => continue,
                        Ok(n) => {
                            if tx.blocking_send(buf[..n].to_vec()).is_err() {
                                break;
                            }
                        }
                        Err(e)
                            if matches!(
                                e.kind(),
                                std::io::ErrorKind::TimedOut
                                    | std::io::ErrorKind::WouldBlock
                                    | std::io::ErrorKind::Interrupted
                            ) =>
                        {
                            continue;
                        }
                        Err(_) => break,
                    }
                }
            });

            let pane_key = pane_id.to_string();
            let panes_ref = self.panes.clone();
            tokio::spawn(async move {
                let mut pending: Vec<u8> = Vec::with_capacity(TERMINAL_COALESCE_BYTES);
                let mut flush_deadline: Option<tokio::time::Instant> = None;
                let mut flow = crate::flow::PaneFlow::register(&pane_key);

                loop {
                    // While the UI is paused, stop draining the reader thread; its blocking
                    // send then stalls, which stops reading the serial port (backpressure).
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
                        chunk_opt = rx.recv(), if !paused => {
                            match chunk_opt {
                                Some(chunk) => {
                                    pending.extend_from_slice(&chunk);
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
                                None => break,
                            }
                        }
                    }
                }
                if !pending.is_empty() {
                    on_data(pane_key.clone(), pending);
                }
                {
                    let mut guard = panes_ref.write().await;
                    if guard.get(&pane_key).is_some_and(|h| h.instance_id == instance_id) {
                        guard.remove(&pane_key);
                    }
                }
                on_close(pane_key, Some("serial port closed".to_string()));
            });

            Ok(())
        }
    }

    pub async fn write_shell(&self, pane_id: &str, data: &[u8]) -> Result<()> {
        #[cfg(target_env = "ohos")]
        {
            let _ = (pane_id, data);
            return Err(anyhow!("Serial console is not supported on HarmonyOS"));
        }

        #[cfg(not(target_env = "ohos"))]
        {
            let writer = {
                let guard = self.panes.read().await;
                guard
                    .get(pane_id)
                    .map(|p| p.writer.clone())
                    .ok_or_else(|| anyhow!("serial pane not found: {pane_id}"))?
            };
            let payload = data.to_vec();
            tokio::task::spawn_blocking(move || -> std::io::Result<()> {
                let w = writer
                    .lock()
                    .map_err(|_| std::io::Error::other("serial writer lock poisoned"))?;
                w.write_all(&payload)
            })
            .await
            .map_err(|e| anyhow!("serial write task failed: {e}"))?
            .map_err(|e| anyhow!("serial write failed: {e}"))?;
            Ok(())
        }
    }

    pub async fn close_shell(&self, pane_id: &str) -> Result<()> {
        let removed = self.panes.write().await.remove(pane_id);
        #[cfg(not(target_env = "ohos"))]
        if let Some(pane) = removed {
            pane.stop_flag.store(true, Ordering::SeqCst);
        }
        #[cfg(target_env = "ohos")]
        let _ = removed;
        Ok(())
    }

    pub async fn active_session_count(&self) -> usize {
        self.sessions.read().await.len()
    }

    pub async fn disconnect_all(&self) {
        let ids: Vec<String> = self.sessions.read().await.keys().cloned().collect();
        for sid in ids {
            let _ = self.disconnect_session(&sid).await;
        }
    }

    pub async fn disconnect_session(&self, session_id: &str) -> Result<()> {
        let to_close: Vec<String> = {
            let guard = self.panes.read().await;
            guard
                .iter()
                .filter(|(_, p)| p.session_id == session_id)
                .map(|(k, _)| k.clone())
                .collect()
        };
        for pid in to_close {
            let _ = self.close_shell(&pid).await;
        }
        self.sessions.write().await.remove(session_id);
        Ok(())
    }
}
