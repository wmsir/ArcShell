use crate::mcp::McpEngine;
use crate::models::{McpServerStatus, McpSettings};
use crate::storage::write_atomic_bytes;
use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, watch, Mutex};
use tokio::task::JoinHandle;

const MAX_HTTP_HEADER_BYTES: usize = 32 * 1024;
const MAX_HTTP_BODY_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpRuntimeDiscovery {
    pub pid: u32,
    pub url: String,
    pub token: String,
    pub version: String,
}

pub fn is_loopback_host(host: &str) -> bool {
    let normalized = host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    matches!(normalized.as_str(), "127.0.0.1" | "::1" | "localhost")
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

struct RunningHttpServer {
    port: u16,
    url: String,
    shutdown_tx: Option<oneshot::Sender<()>>,
    conn_shutdown_tx: watch::Sender<bool>,
    task: JoinHandle<()>,
    runtime_file: PathBuf,
}

pub struct McpServerController {
    pub engine: Arc<McpEngine>,
    running: Arc<Mutex<Option<RunningHttpServer>>>,
    last_error: Arc<Mutex<Option<String>>>,
    lifecycle: Arc<Mutex<()>>,
}

impl McpServerController {
    pub fn new(engine: Arc<McpEngine>) -> Self {
        Self {
            engine,
            running: Arc::new(Mutex::new(None)),
            last_error: Arc::new(Mutex::new(None)),
            lifecycle: Arc::new(Mutex::new(())),
        }
    }

    pub async fn apply_settings(&self, settings: &McpSettings) -> McpServerStatus {
        let _guard = self.lifecycle.lock().await;
        self.stop_inner().await;

        if !settings.enabled {
            *self.last_error.lock().await = None;
            return self.status_from(settings, None, None).await;
        }

        let bind_host = if settings.bind_host.trim().is_empty() {
            "127.0.0.1".to_string()
        } else {
            settings.bind_host.trim().to_string()
        };
        if !is_loopback_host(&bind_host) {
            let err = format!(
                "refusing non-loopback bind host '{bind_host}' (only 127.0.0.1 / localhost / ::1 allowed)"
            );
            *self.last_error.lock().await = Some(err.clone());
            return self.status_from(settings, None, Some(err)).await;
        }
        if settings.auth_token.trim().is_empty() {
            let err = "MCP auth_token cannot be empty".to_string();
            *self.last_error.lock().await = Some(err.clone());
            return self.status_from(settings, None, Some(err)).await;
        }

        let addr = if bind_host.contains(':') && !bind_host.starts_with('[') {
            format!("[{bind_host}]:{}", settings.port)
        } else {
            format!("{bind_host}:{}", settings.port)
        };

        let listener = match TcpListener::bind(&addr).await {
            Ok(l) => l,
            Err(e) => {
                let err = format!("failed binding MCP server on {addr}: {e}");
                *self.last_error.lock().await = Some(err.clone());
                return self.status_from(settings, None, Some(err)).await;
            }
        };

        let local_addr = match listener.local_addr() {
            Ok(a) => a,
            Err(e) => {
                let err = format!("failed reading MCP bound address: {e}");
                *self.last_error.lock().await = Some(err.clone());
                return self.status_from(settings, None, Some(err)).await;
            }
        };

        let actual_port = local_addr.port();
        let display_host = if bind_host.contains(':') && !bind_host.starts_with('[') {
            format!("[{bind_host}]")
        } else {
            bind_host.clone()
        };
        let url = format!("http://{display_host}:{actual_port}/mcp");
        let token = settings.auth_token.clone();

        let runtime_file = self.engine.core.storage.data_dir().join("mcp-runtime.json");
        let discovery = McpRuntimeDiscovery {
            pid: std::process::id(),
            url: url.clone(),
            token: token.clone(),
            version: env!("CARGO_PKG_VERSION").to_string(),
        };
        if let Ok(bytes) = serde_json::to_vec_pretty(&discovery) {
            let _ = write_atomic_bytes(&runtime_file, &bytes, true);
        }

        let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();
        let (conn_shutdown_tx, conn_shutdown_rx) = watch::channel(false);
        let engine_ref = self.engine.clone();
        let token_ref = token.clone();

        let task = tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut shutdown_rx => {
                        break;
                    }
                    accepted = listener.accept() => {
                        match accepted {
                            Ok((stream, _peer)) => {
                                let eng = engine_ref.clone();
                                let expected_tok = token_ref.clone();
                                let mut rx = conn_shutdown_rx.clone();
                                tokio::spawn(async move {
                                    tokio::select! {
                                        biased;
                                        _ = async {
                                            while !*rx.borrow() {
                                                if rx.changed().await.is_err() {
                                                    break;
                                                }
                                            }
                                        } => {}
                                        _ = handle_http_connection(stream, eng, &expected_tok) => {}
                                    }
                                });
                            }
                            Err(_) => {
                                tokio::time::sleep(Duration::from_millis(50)).await;
                            }
                        }
                    }
                }
            }
        });

        *self.running.lock().await = Some(RunningHttpServer {
            port: actual_port,
            url: url.clone(),
            shutdown_tx: Some(shutdown_tx),
            conn_shutdown_tx,
            task,
            runtime_file,
        });
        *self.last_error.lock().await = None;

        self.status_from(settings, Some((url, actual_port)), None).await
    }

    pub async fn stop(&self) {
        let _guard = self.lifecycle.lock().await;
        self.stop_inner().await;
    }

    async fn stop_inner(&self) {
        let taken = self.running.lock().await.take();
        if let Some(mut srv) = taken {
            let _ = srv.conn_shutdown_tx.send(true);
            if let Some(tx) = srv.shutdown_tx.take() {
                let _ = tx.send(());
            }
            if tokio::time::timeout(Duration::from_secs(2), &mut srv.task)
                .await
                .is_err()
            {
                srv.task.abort();
            }
            let _ = fs::remove_file(&srv.runtime_file);
        }
    }

    pub async fn get_status(&self) -> McpServerStatus {
        let settings = self.engine.core.storage.get_settings().await.mcp;
        let last_err = self.last_error.lock().await.clone();
        let active = {
            let guard = self.running.lock().await;
            guard.as_ref().map(|r| (r.url.clone(), r.port))
        };
        self.status_from(&settings, active, last_err).await
    }

    async fn status_from(
        &self,
        settings: &McpSettings,
        active: Option<(String, u16)>,
        last_error: Option<String>,
    ) -> McpServerStatus {
        let running = active.is_some();
        let (url, port) = active.unwrap_or_else(|| {
            let h = if settings.bind_host.trim().is_empty() {
                "127.0.0.1"
            } else {
                settings.bind_host.trim()
            };
            let display = if h.contains(':') && !h.starts_with('[') {
                format!("[{h}]")
            } else {
                h.to_string()
            };
            (format!("http://{display}:{}/mcp", settings.port), settings.port)
        });
        let chain = self.engine.verify_audit_chain().await;
        McpServerStatus {
            enabled: settings.enabled,
            running,
            url,
            bind_host: settings.bind_host.clone(),
            port,
            auth_token: settings.auth_token.clone(),
            allow_exec: settings.allow_exec,
            allow_sftp_write: settings.allow_sftp_write,
            auto_trust_known_hosts: settings.auto_trust_known_hosts,
            default_policy: settings.default_policy,
            allow_adhoc_connect: settings.allow_adhoc_connect,
            require_approval_for_high_risk: settings.require_approval_for_high_risk,
            redact_output_secrets: settings.redact_output_secrets,
            audit_chain_valid: chain.valid,
            audit_count: chain.count,
            tool_count: McpEngine::tool_definitions().len(),
            last_error,
        }
    }
}

impl Drop for McpServerController {
    fn drop(&mut self) {
        let runtime_file = self.engine.core.storage.data_dir().join("mcp-runtime.json");
        let _ = fs::remove_file(runtime_file);
    }
}

async fn handle_http_connection(
    mut stream: TcpStream,
    engine: Arc<McpEngine>,
    expected_token: &str,
) -> Result<()> {
    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];

    let header_end = loop {
        if let Some(pos) = find_double_crlf(&buf) {
            break pos;
        }
        if buf.len() >= MAX_HTTP_HEADER_BYTES {
            write_http_json(&mut stream, 431, "Request Header Fields Too Large", &json!({ "error": "headers too large" })).await?;
            return Ok(());
        }
        let n = tokio::time::timeout(Duration::from_secs(15), stream.read(&mut tmp))
            .await
            .map_err(|_| anyhow!("read timeout"))??;
        if n == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&tmp[..n]);
    };

    let header_str = String::from_utf8_lossy(&buf[..header_end]);
    let mut lines = header_str.split("\r\n");
    let req_line = lines.next().unwrap_or("");
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_ascii_uppercase();
    let raw_target = parts.next().unwrap_or("/");
    let path = raw_target.split('?').next().unwrap_or("/");

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let is_chunked = headers
        .get("transfer-encoding")
        .is_some_and(|v| v.to_ascii_lowercase().contains("chunked"));

    let body_start = header_end + 4;
    let body = if is_chunked {
        let mut raw = Vec::new();
        if buf.len() > body_start {
            raw.extend_from_slice(&buf[body_start..]);
        }
        match read_chunked_body(&mut stream, raw).await {
            Ok(decoded) => decoded,
            Err(e) => {
                write_http_json(
                    &mut stream,
                    400,
                    "Bad Request",
                    &json!({ "error": format!("invalid chunked request body: {e}") }),
                )
                .await?;
                return Ok(());
            }
        }
    } else {
        let content_len = headers
            .get("content-length")
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(0);
        if content_len > MAX_HTTP_BODY_BYTES {
            write_http_json(
                &mut stream,
                413,
                "Payload Too Large",
                &json!({ "error": "payload exceeds 8 MiB" }),
            )
            .await?;
            return Ok(());
        }
        let mut b = Vec::with_capacity(content_len);
        if buf.len() > body_start {
            let take = (buf.len() - body_start).min(content_len);
            b.extend_from_slice(&buf[body_start..body_start + take]);
        }
        while b.len() < content_len {
            let need = (content_len - b.len()).min(tmp.len());
            let n = tokio::time::timeout(Duration::from_secs(30), stream.read(&mut tmp[..need]))
                .await
                .map_err(|_| anyhow!("body read timeout"))??;
            if n == 0 {
                break;
            }
            b.extend_from_slice(&tmp[..n]);
        }
        b
    };

    if method == "OPTIONS" {
        write_cors_preflight(&mut stream).await?;
        return Ok(());
    }

    if method == "GET" && path == "/health" {
        write_http_json(
            &mut stream,
            200,
            "OK",
            &json!({
                "ok": true,
                "server": "arcshell-mcp",
                "version": env!("CARGO_PKG_VERSION"),
                "protocolVersion": McpEngine::default_protocol_version(),
                "tools": McpEngine::tool_definitions().len()
            }),
        )
        .await?;
        return Ok(());
    }

    if method == "GET" && path == "/.well-known/oauth-protected-resource" {
        let host_hdr = headers
            .get("host")
            .map(String::as_str)
            .unwrap_or("127.0.0.1:17890");
        write_http_json(
            &mut stream,
            200,
            "OK",
            &json!({
                "resource": format!("http://{host_hdr}/mcp"),
                "authorization_servers": [format!("http://{host_hdr}")],
                "bearer_methods_supported": ["header"],
                "scopes_supported": ["arcshell:read", "arcshell:exec", "arcshell:sftp"],
                "resource_documentation": "https://github.com/wmsir/ArcShell/blob/main/docs/mcp/security-model.md"
            }),
        )
        .await?;
        return Ok(());
    }

    if path != "/mcp" {
        write_http_json(&mut stream, 404, "Not Found", &json!({ "error": "endpoint not found" })).await?;
        return Ok(());
    }

    // Require Bearer token authentication on /mcp
    let auth_header = headers.get("authorization").map(String::as_str).unwrap_or("");
    let bearer_token = auth_header
        .strip_prefix("Bearer ")
        .or_else(|| auth_header.strip_prefix("bearer "))
        .unwrap_or("")
        .trim();
    if bearer_token.is_empty() || !constant_time_eq(bearer_token.as_bytes(), expected_token.as_bytes()) {
        write_http_json(
            &mut stream,
            401,
            "Unauthorized",
            &json!({ "error": "missing or invalid Bearer token" }),
        )
        .await?;
        return Ok(());
    }

    if method != "POST" {
        write_http_json(
            &mut stream,
            405,
            "Method Not Allowed",
            &json!({ "error": "use POST /mcp for JSON-RPC 2.0 requests" }),
        )
        .await?;
        return Ok(());
    }

    if engine.core.is_vault_locked().await {
        write_http_json(
            &mut stream,
            423,
            "Locked",
            &json!({
                "jsonrpc": "2.0",
                "id": null,
                "error": {
                    "code": -32001,
                    "message": "ArcShell vault is locked; unlock ArcShell desktop with PIN before invoking MCP tools"
                }
            }),
        )
        .await?;
        return Ok(());
    }

    let req_val: serde_json::Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(e) => {
            write_http_json(
                &mut stream,
                400,
                "Bad Request",
                &json!({
                    "jsonrpc": "2.0",
                    "id": null,
                    "error": { "code": -32700, "message": format!("Parse error: {e}") }
                }),
            )
            .await?;
            return Ok(());
        }
    };

    let incoming_sid = headers
        .get("mcp-session-id")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let is_init = req_val.get("method").and_then(|v| v.as_str()) == Some("initialize");
    let session_id = incoming_sid.or_else(|| {
        if is_init {
            Some(uuid::Uuid::new_v4().to_string())
        } else {
            None
        }
    });

    if let Some(reply) = engine
        .handle_jsonrpc_with_session(req_val, session_id.as_deref())
        .await
    {
        write_http_json_with_session(&mut stream, 200, "OK", &reply, session_id.as_deref()).await?;
    } else {
        write_empty_status(&mut stream, 202, "Accepted").await?;
    }
    Ok(())
}

async fn read_chunked_body(stream: &mut TcpStream, mut raw: Vec<u8>) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut tmp = [0u8; 4096];
    let mut pos = 0usize;

    loop {
        while find_crlf(&raw[pos..]).is_none() {
            if raw.len() > MAX_HTTP_BODY_BYTES + 65536 {
                return Err(anyhow!("chunked payload exceeds 8 MiB"));
            }
            let n = tokio::time::timeout(Duration::from_secs(30), stream.read(&mut tmp))
                .await
                .map_err(|_| anyhow!("chunked body read timeout"))??;
            if n == 0 {
                return Err(anyhow!("unexpected EOF in chunked body"));
            }
            raw.extend_from_slice(&tmp[..n]);
        }
        let crlf_rel = find_crlf(&raw[pos..]).unwrap();
        let size_line = String::from_utf8_lossy(&raw[pos..pos + crlf_rel]);
        let size_hex = size_line.split(';').next().unwrap_or("").trim();
        let chunk_size = usize::from_str_radix(size_hex, 16)
            .map_err(|_| anyhow!("invalid chunk size '{size_hex}'"))?;
        pos += crlf_rel + 2;
        if chunk_size == 0 {
            break;
        }
        if out.len().saturating_add(chunk_size) > MAX_HTTP_BODY_BYTES {
            return Err(anyhow!("chunked payload exceeds 8 MiB"));
        }
        while raw.len() < pos + chunk_size + 2 {
            let n = tokio::time::timeout(Duration::from_secs(30), stream.read(&mut tmp))
                .await
                .map_err(|_| anyhow!("chunked body read timeout"))??;
            if n == 0 {
                return Err(anyhow!("unexpected EOF inside chunk data"));
            }
            raw.extend_from_slice(&tmp[..n]);
        }
        out.extend_from_slice(&raw[pos..pos + chunk_size]);
        pos += chunk_size + 2;
    }
    Ok(out)
}

fn find_crlf(buf: &[u8]) -> Option<usize> {
    buf.windows(2).position(|w| w == b"\r\n")
}

fn find_double_crlf(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

async fn write_cors_preflight(stream: &mut TcpStream) -> Result<()> {
    let resp = "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: http://localhost\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
    stream.write_all(resp.as_bytes()).await?;
    stream.flush().await?;
    Ok(())
}

async fn write_empty_status(stream: &mut TcpStream, code: u16, reason: &str) -> Result<()> {
    let resp = format!(
        "HTTP/1.1 {code} {reason}\r\nAccess-Control-Allow-Origin: http://localhost\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(resp.as_bytes()).await?;
    stream.flush().await?;
    Ok(())
}

async fn write_http_json(
    stream: &mut TcpStream,
    code: u16,
    reason: &str,
    payload: &serde_json::Value,
) -> Result<()> {
    write_http_json_with_session(stream, code, reason, payload, None).await
}

async fn write_http_json_with_session(
    stream: &mut TcpStream,
    code: u16,
    reason: &str,
    payload: &serde_json::Value,
    session_id: Option<&str>,
) -> Result<()> {
    let body = serde_json::to_vec(payload)?;
    let session_hdr = session_id
        .map(|s| format!("Mcp-Session-Id: {s}\r\n"))
        .unwrap_or_default();
    let header = format!(
        "HTTP/1.1 {code} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nAccess-Control-Allow-Origin: http://localhost\r\nCache-Control: no-store\r\n{session_hdr}Content-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes()).await?;
    stream.write_all(&body).await?;
    stream.flush().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ArcShellCore;
    use uuid::Uuid;

    #[test]
    fn validates_loopback_and_constant_time_eq() {
        assert!(is_loopback_host("127.0.0.1"));
        assert!(is_loopback_host("localhost"));
        assert!(is_loopback_host("::1"));
        assert!(is_loopback_host("[::1]"));
        assert!(!is_loopback_host("0.0.0.0"));
        assert!(!is_loopback_host("192.168.1.10"));

        assert!(constant_time_eq(b"secret-token", b"secret-token"));
        assert!(!constant_time_eq(b"secret-token", b"secret-tokeN"));
        assert!(!constant_time_eq(b"short", b"longer"));
    }

    #[tokio::test]
    async fn loopback_http_mcp_requires_bearer_token_and_serves_tools() {
        let dir = std::env::temp_dir().join(format!("arcshell_mcp_http_{}", Uuid::new_v4()));
        let core = Arc::new(ArcShellCore::new(dir.clone()).unwrap());
        let engine = Arc::new(McpEngine::new(core.clone(), None, None, None));
        let ctrl = McpServerController::new(engine);

        let mut cfg = McpSettings {
            enabled: true,
            bind_host: "0.0.0.0".into(),
            port: 0,
            auth_token: "tok-123".into(),
            ..Default::default()
        };
        let rejected = ctrl.apply_settings(&cfg).await;
        assert!(!rejected.running);
        assert!(rejected.last_error.unwrap().contains("non-loopback"));

        cfg.bind_host = "127.0.0.1".into();
        let status = ctrl.apply_settings(&cfg).await;
        assert!(status.running, "error: {:?}", status.last_error);
        let addr = format!("127.0.0.1:{}", status.port);
        assert!(dir.join("mcp-runtime.json").exists());

        // Request without token -> 401
        let body = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;
        let mut s1 = TcpStream::connect(&addr).await.unwrap();
        let req1 = format!(
            "POST /mcp HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        s1.write_all(req1.as_bytes()).await.unwrap();
        let mut resp1 = String::new();
        s1.read_to_string(&mut resp1).await.unwrap();
        assert!(resp1.starts_with("HTTP/1.1 401 Unauthorized"));

        // Request with valid Bearer token -> 200 + tools list
        let mut s2 = TcpStream::connect(&addr).await.unwrap();
        let req2 = format!(
            "POST /mcp HTTP/1.1\r\nHost: {addr}\r\nAuthorization: Bearer tok-123\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        s2.write_all(req2.as_bytes()).await.unwrap();
        let mut resp2 = String::new();
        s2.read_to_string(&mut resp2).await.unwrap();
        assert!(resp2.starts_with("HTTP/1.1 200 OK"));
        assert!(resp2.contains("ssh_exec_script"));
        assert!(resp2.contains("sftp_upload"));

        ctrl.stop().await;
        assert!(!dir.join("mcp-runtime.json").exists());
        let _ = fs::remove_dir_all(dir);
    }
}
