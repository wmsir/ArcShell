use crate::models::{ConnectResult, HostConfig};
use crate::ssh::{connect_via_proxy, TerminalCloseCallback, TerminalDataCallback};
use anyhow::{anyhow, Context, Result};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::tcp::OwnedWriteHalf;
use tokio::net::TcpStream;
use tokio::sync::{watch, Mutex, RwLock};
use uuid::Uuid;

const TERMINAL_COALESCE_BYTES: usize = 16 * 1024;
const TERMINAL_COALESCE_MS: u64 = 12;

// Telnet protocol bytes (RFC 854 / 855 / 1073 / 1091)
const IAC: u8 = 255;
const DONT: u8 = 254;
const DO: u8 = 253;
const WONT: u8 = 252;
const WILL: u8 = 251;
const SB: u8 = 250;
const NOP: u8 = 241;
const SE: u8 = 240;

const OPT_ECHO: u8 = 1;
const OPT_SGA: u8 = 3;
const OPT_TTYPE: u8 = 24;
const OPT_NAWS: u8 = 31;

struct TelnetSessionState {
    session_id: String,
    term_type: String,
    startup_command: Option<String>,
    startup_sent: AtomicBool,
    stream: Mutex<Option<TcpStream>>,
}

struct TelnetPaneHandle {
    instance_id: Uuid,
    session_id: String,
    writer: Arc<Mutex<OwnedWriteHalf>>,
    naws_enabled: Arc<AtomicBool>,
    shutdown_tx: watch::Sender<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ParserState {
    Data,
    Iac,
    Negotiate(u8),
    Subneg,
    SubnegIac,
}

#[derive(Debug)]
pub struct TelnetParser {
    state: ParserState,
    subneg_buf: Vec<u8>,
    term_type: String,
    cols: u16,
    rows: u16,
    pub naws_enabled: bool,
}

impl TelnetParser {
    pub fn new(term_type: String, cols: u16, rows: u16) -> Self {
        Self {
            state: ParserState::Data,
            subneg_buf: Vec::with_capacity(64),
            term_type,
            cols: cols.max(20),
            rows: rows.max(5),
            naws_enabled: false,
        }
    }

    pub fn set_size(&mut self, cols: u16, rows: u16) {
        self.cols = cols.max(20);
        self.rows = rows.max(5);
    }

    /// Parses incoming Telnet bytes, returning `(clean_terminal_data, telnet_replies)`.
    pub fn feed(&mut self, input: &[u8]) -> (Vec<u8>, Vec<u8>) {
        let mut clean = Vec::with_capacity(input.len());
        let mut replies = Vec::new();

        for &b in input {
            match self.state {
                ParserState::Data => {
                    if b == IAC {
                        self.state = ParserState::Iac;
                    } else {
                        clean.push(b);
                    }
                }
                ParserState::Iac => match b {
                    IAC => {
                        clean.push(IAC);
                        self.state = ParserState::Data;
                    }
                    WILL | WONT | DO | DONT => {
                        self.state = ParserState::Negotiate(b);
                    }
                    SB => {
                        self.subneg_buf.clear();
                        self.state = ParserState::Subneg;
                    }
                    NOP | 242..=249 => {
                        // DM/BRK/IP/AO/AYT/EC/EL/GA
                        self.state = ParserState::Data;
                    }
                    _ => {
                        self.state = ParserState::Data;
                    }
                },
                ParserState::Negotiate(cmd) => {
                    self.handle_negotiation(cmd, b, &mut replies);
                    self.state = ParserState::Data;
                }
                ParserState::Subneg => {
                    if b == IAC {
                        self.state = ParserState::SubnegIac;
                    } else if self.subneg_buf.len() < 1024 {
                        self.subneg_buf.push(b);
                    }
                }
                ParserState::SubnegIac => {
                    if b == SE {
                        self.handle_subnegotiation(&mut replies);
                        self.subneg_buf.clear();
                        self.state = ParserState::Data;
                    } else if b == IAC {
                        if self.subneg_buf.len() < 1024 {
                            self.subneg_buf.push(IAC);
                        }
                        self.state = ParserState::Subneg;
                    } else {
                        self.subneg_buf.clear();
                        self.state = ParserState::Data;
                    }
                }
            }
        }

        (clean, replies)
    }

    fn handle_negotiation(&mut self, cmd: u8, opt: u8, replies: &mut Vec<u8>) {
        match cmd {
            WILL => match opt {
                OPT_ECHO | OPT_SGA => replies.extend_from_slice(&[IAC, DO, opt]),
                _ => replies.extend_from_slice(&[IAC, DONT, opt]),
            },
            DO => match opt {
                OPT_NAWS => {
                    self.naws_enabled = true;
                    replies.extend_from_slice(&[IAC, WILL, OPT_NAWS]);
                    append_naws_packet(replies, self.cols, self.rows);
                }
                OPT_TTYPE | OPT_SGA => {
                    replies.extend_from_slice(&[IAC, WILL, opt]);
                }
                _ => replies.extend_from_slice(&[IAC, WONT, opt]),
            },
            WONT => {}
            DONT if opt == OPT_NAWS => {
                self.naws_enabled = false;
            }
            _ => {}
        }
    }

    fn handle_subnegotiation(&self, replies: &mut Vec<u8>) {
        if self.subneg_buf.len() >= 2 && self.subneg_buf[0] == OPT_TTYPE && self.subneg_buf[1] == 0x01
        {
            replies.extend_from_slice(&[IAC, SB, OPT_TTYPE, 0x00]);
            for &b in self.term_type.as_bytes() {
                if b == IAC {
                    replies.push(IAC);
                }
                replies.push(b);
            }
            replies.extend_from_slice(&[IAC, SE]);
        }
    }
}

pub fn build_naws_packet(cols: u16, rows: u16) -> Vec<u8> {
    let mut pkt = Vec::with_capacity(10);
    append_naws_packet(&mut pkt, cols, rows);
    pkt
}

fn append_naws_packet(out: &mut Vec<u8>, cols: u16, rows: u16) {
    out.extend_from_slice(&[IAC, SB, OPT_NAWS]);
    for b in cols
        .to_be_bytes()
        .into_iter()
        .chain(rows.to_be_bytes())
    {
        if b == IAC {
            out.push(IAC);
        }
        out.push(b);
    }
    out.extend_from_slice(&[IAC, SE]);
}

pub struct TelnetManager {
    sessions: Arc<RwLock<HashMap<String, Arc<TelnetSessionState>>>>,
    panes: Arc<RwLock<HashMap<String, TelnetPaneHandle>>>,
}

impl Default for TelnetManager {
    fn default() -> Self {
        Self::new()
    }
}

impl TelnetManager {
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
        let port = if host.port == 0 { 23 } else { host.port };
        let stream = if let Some(proxy_url) = host
            .proxy_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            connect_via_proxy(proxy_url, &host.host, port).await?
        } else {
            let display = if host.host.contains(':') && !host.host.starts_with('[') {
                format!("[{}]:{}", host.host, port)
            } else {
                format!("{}:{}", host.host, port)
            };
            let tcp = tokio::time::timeout(
                Duration::from_secs(15),
                TcpStream::connect((host.host.as_str(), port)),
            )
            .await
            .map_err(|_| anyhow!("Telnet connection timed out to {display}"))?
            .with_context(|| format!("failed connecting Telnet to {display}"))?;
            let _ = tcp.set_nodelay(true);
            tcp
        };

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
        let host_label = if host.name.is_empty() {
            format!("telnet://{}:{}", host.host, port)
        } else {
            host.name.clone()
        };

        let session_id = Uuid::new_v4().to_string();
        let state = Arc::new(TelnetSessionState {
            session_id: session_id.clone(),
            term_type,
            startup_command,
            startup_sent: AtomicBool::new(false),
            stream: Mutex::new(Some(stream)),
        });

        self.sessions
            .write()
            .await
            .insert(session_id.clone(), state);

        Ok(ConnectResult {
            session_id,
            host_label,
            home_dir: "/".to_string(),
        })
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
        let session = self
            .sessions
            .read()
            .await
            .get(session_id)
            .cloned()
            .ok_or_else(|| anyhow!("Telnet session not found: {session_id}"))?;

        let stream = session
            .stream
            .lock()
            .await
            .take()
            .ok_or_else(|| anyhow!("Telnet session does not support multiple simultaneous shells"))?;

        let (mut reader, writer_half) = stream.into_split();
        let writer = Arc::new(Mutex::new(writer_half));
        let naws_enabled = Arc::new(AtomicBool::new(true));

        let cols_u16 = cols.clamp(20, u16::MAX as u32) as u16;
        let rows_u16 = rows.clamp(5, u16::MAX as u32) as u16;

        // Proactively announce client preferences (SGA, TTYPE, NAWS)
        {
            let mut w = writer.lock().await;
            let _ = w
                .write_all(&[
                    IAC, WILL, OPT_SGA, IAC, WILL, OPT_TTYPE, IAC, WILL, OPT_NAWS,
                ])
                .await;
            let _ = w.write_all(&build_naws_packet(cols_u16, rows_u16)).await;
        }

        let instance_id = Uuid::new_v4();
        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let prev = self.panes.write().await.insert(
            pane_id.to_string(),
            TelnetPaneHandle {
                instance_id,
                session_id: session.session_id.clone(),
                writer: writer.clone(),
                naws_enabled: naws_enabled.clone(),
                shutdown_tx,
            },
        );
        if let Some(old) = prev {
            let _ = old.shutdown_tx.send(true);
            let mut w = old.writer.lock().await;
            let _ = w.shutdown().await;
        }

        if let Some(cmd) = session.startup_command.clone() {
            if !cmd.is_empty() && !session.startup_sent.swap(true, Ordering::SeqCst) {
                let startup_writer = writer.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(350)).await;
                    let payload = if cmd.ends_with('\n') {
                        cmd
                    } else {
                        format!("{cmd}\n")
                    };
                    let mut w = startup_writer.lock().await;
                    let _ = w.write_all(payload.as_bytes()).await;
                });
            }
        }

        let pane_key = pane_id.to_string();
        let sid_for_close = session.session_id.clone();
        let panes_ref = self.panes.clone();
        let sessions_ref = self.sessions.clone();
        let term_type = session.term_type.clone();
        tokio::spawn(async move {
            let mut parser = TelnetParser::new(term_type, cols_u16, rows_u16);
            let mut read_buf = [0u8; 8192];
            let mut pending: Vec<u8> = Vec::with_capacity(TERMINAL_COALESCE_BYTES);
            let mut flush_deadline: Option<tokio::time::Instant> = None;
            let mut close_reason: Option<String> = None;
            let mut network_ended = false;
            let mut flow = crate::flow::PaneFlow::register(&pane_key);

            loop {
                // While the UI is paused, stop reading the socket (backpressure).
                let paused = flow.is_paused();
                tokio::select! {
                    biased;
                    _ = async {
                        while !*shutdown_rx.borrow() {
                            if shutdown_rx.changed().await.is_err() {
                                break;
                            }
                        }
                    } => {
                        break;
                    }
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
                    read_res = reader.read(&mut read_buf), if !paused => {
                        match read_res {
                            Ok(0) => {
                                network_ended = true;
                                break;
                            }
                            Ok(n) => {
                                let (clean, replies) = parser.feed(&read_buf[..n]);
                                naws_enabled.store(parser.naws_enabled, Ordering::Relaxed);
                                if !replies.is_empty() {
                                    let mut w = writer.lock().await;
                                    if w.write_all(&replies).await.is_err() {
                                        close_reason = Some("Telnet write failed".to_string());
                                        network_ended = true;
                                        break;
                                    }
                                }
                                if !clean.is_empty() {
                                    pending.extend_from_slice(&clean);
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
                            }
                            Err(e) => {
                                close_reason = Some(format!("Telnet connection error: {e}"));
                                network_ended = true;
                                break;
                            }
                        }
                    }
                }
            }

            if !pending.is_empty() {
                on_data(pane_key.clone(), pending);
            }
            {
                let mut guard = panes_ref.write().await;
                if guard.get(&pane_key).is_some_and(|p| p.instance_id == instance_id) {
                    guard.remove(&pane_key);
                }
            }
            if network_ended {
                sessions_ref.write().await.remove(&sid_for_close);
            }
            on_close(pane_key, close_reason);
        });

        Ok(())
    }

    pub async fn write_shell(&self, pane_id: &str, data: &[u8]) -> Result<()> {
        let writer = {
            let guard = self.panes.read().await;
            guard
                .get(pane_id)
                .map(|p| p.writer.clone())
                .ok_or_else(|| anyhow!("Telnet pane not found: {pane_id}"))?
        };
        let mut escaped = Vec::with_capacity(data.len());
        for &b in data {
            if b == IAC {
                escaped.push(IAC);
            }
            escaped.push(b);
        }
        let mut w = writer.lock().await;
        w.write_all(&escaped).await?;
        Ok(())
    }

    pub async fn resize_shell(&self, pane_id: &str, cols: u32, rows: u32) -> Result<()> {
        let pane = {
            let guard = self.panes.read().await;
            guard
                .get(pane_id)
                .map(|p| (p.writer.clone(), p.naws_enabled.load(Ordering::Relaxed)))
        };
        if let Some((writer, naws)) = pane {
            if naws {
                let pkt = build_naws_packet(
                    cols.clamp(20, u16::MAX as u32) as u16,
                    rows.clamp(5, u16::MAX as u32) as u16,
                );
                let mut w = writer.lock().await;
                let _ = w.write_all(&pkt).await;
            }
        }
        Ok(())
    }

    pub async fn close_shell(&self, pane_id: &str) -> Result<()> {
        let removed = self.panes.write().await.remove(pane_id);
        if let Some(pane) = removed {
            let _ = pane.shutdown_tx.send(true);
            let mut w = pane.writer.lock().await;
            let _ = w.shutdown().await;
        }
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
        let pane_ids: Vec<String> = {
            let guard = self.panes.read().await;
            guard
                .iter()
                .filter(|(_, p)| p.session_id == session_id)
                .map(|(k, _)| k.clone())
                .collect()
        };
        for pid in pane_ids {
            let _ = self.close_shell(&pid).await;
        }
        self.sessions.write().await.remove(session_id);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn telnet_parser_strips_iac_and_handles_split_negotiations() {
        let mut parser = TelnetParser::new("xterm-256color".into(), 120, 40);

        // Split IAC DO NAWS + IAC WILL ECHO + literal IAC IAC + subneg TTYPE SEND
        let chunk1 = [
            b'H', b'i', IAC, DO, OPT_NAWS, IAC, WILL, OPT_ECHO, IAC, SB, OPT_TTYPE, 0x01, IAC,
        ];
        let chunk2 = [SE, b' ', IAC, IAC, b'!'];

        let (c1, r1) = parser.feed(&chunk1);
        let (c2, r2) = parser.feed(&chunk2);

        let mut combined_clean = c1;
        combined_clean.extend_from_slice(&c2);
        assert_eq!(combined_clean, b"Hi \xff!");

        assert!(parser.naws_enabled);
        // r1 contains WILL NAWS + NAWS SB(120, 40) + DO ECHO
        assert!(r1.windows(3).any(|w| w == [IAC, WILL, OPT_NAWS]));
        assert!(r1.windows(3).any(|w| w == [IAC, DO, OPT_ECHO]));
        assert!(r1
            .windows(9)
            .any(|w| w == [IAC, SB, OPT_NAWS, 0, 120, 0, 40, IAC, SE]));

        // r2 contains TTYPE IS xterm-256color
        let mut expected_ttype = vec![IAC, SB, OPT_TTYPE, 0x00];
        expected_ttype.extend_from_slice(b"xterm-256color");
        expected_ttype.extend_from_slice(&[IAC, SE]);
        assert_eq!(r2, expected_ttype);
    }

    #[test]
    fn telnet_naws_escapes_0xff_bytes() {
        // 255 columns = 0x00FF -> second byte must be doubled as IAC IAC
        let pkt = build_naws_packet(255, 24);
        assert_eq!(pkt, vec![IAC, SB, OPT_NAWS, 0x00, 0xFF, 0xFF, 0x00, 24, IAC, SE]);
    }
}
