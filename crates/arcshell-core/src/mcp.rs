use crate::models::{
    AuthType, HostKeyPromptEvent, HostProtocol, HostPublicView, McpAuditEntry, TransferStatus,
};
use crate::sftp::ProgressCallback;
use crate::ssh::{substitute_snippet_vars, HostKeyPromptCallback};
use crate::ArcShellCore;
use anyhow::{anyhow, Result};
use chrono::Utc;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{Mutex, Notify};
use uuid::Uuid;

const MAX_AUDIT_ENTRIES: usize = 200;
const MCP_TRANSFER_WAIT_SECS: u64 = 600;

pub type McpAuditCallback = Arc<dyn Fn(McpAuditEntry) + Send + Sync>;

pub struct McpEngine {
    pub core: Arc<ArcShellCore>,
    host_key_cb: Option<HostKeyPromptCallback>,
    progress_cb: Option<ProgressCallback>,
    on_audit: Option<McpAuditCallback>,
    audit_log: Arc<Mutex<VecDeque<McpAuditEntry>>>,
}

impl McpEngine {
    pub fn new(
        core: Arc<ArcShellCore>,
        host_key_cb: Option<HostKeyPromptCallback>,
        progress_cb: Option<ProgressCallback>,
        on_audit: Option<McpAuditCallback>,
    ) -> Self {
        Self {
            core,
            host_key_cb,
            progress_cb,
            on_audit,
            audit_log: Arc::new(Mutex::new(VecDeque::with_capacity(MAX_AUDIT_ENTRIES))),
        }
    }

    pub async fn get_audit_log(&self) -> Vec<McpAuditEntry> {
        self.audit_log.lock().await.iter().cloned().collect()
    }

    pub async fn clear_audit_log(&self) {
        self.audit_log.lock().await.clear();
    }

    async fn record_audit(
        &self,
        tool: &str,
        summary: String,
        ok: bool,
        error: Option<String>,
        started: Instant,
    ) {
        let entry = McpAuditEntry {
            id: Uuid::new_v4().to_string(),
            timestamp_ms: Utc::now().timestamp_millis(),
            tool: tool.to_string(),
            summary,
            ok,
            error,
            duration_ms: started.elapsed().as_millis() as u64,
        };
        {
            let mut q = self.audit_log.lock().await;
            if q.len() >= MAX_AUDIT_ENTRIES {
                q.pop_front();
            }
            q.push_back(entry.clone());
        }
        if let Some(cb) = &self.on_audit {
            cb(entry);
        }
    }

    pub fn tool_definitions() -> Vec<Value> {
        vec![
            json!({
                "name": "list_hosts",
                "description": "List saved SSH/Telnet hosts stored in ArcShell (credentials are never exposed).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "group": { "type": "string", "description": "Optional group name filter" },
                        "query": { "type": "string", "description": "Optional substring filter on name, host, username, or group" }
                    }
                }
            }),
            json!({
                "name": "list_sessions",
                "description": "List currently connected SSH sessions in ArcShell.",
                "inputSchema": { "type": "object", "properties": {} }
            }),
            json!({
                "name": "ssh_connect",
                "description": "Open an SSH session by saved host_id/host_name or ad-hoc host+username+auth credentials. Returns sessionId and homeDir.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "host_id": { "type": "string", "description": "Saved ArcShell host ID" },
                        "host_name": { "type": "string", "description": "Saved ArcShell host display name or hostname" },
                        "host": { "type": "string", "description": "Target hostname or IP for ad-hoc connection" },
                        "port": { "type": "integer", "description": "SSH port (default 22)" },
                        "username": { "type": "string", "description": "SSH username" },
                        "auth_type": { "type": "string", "enum": ["password", "private_key"] },
                        "password": { "type": "string" },
                        "private_key_path": { "type": "string" },
                        "passphrase": { "type": "string" },
                        "proxy_url": { "type": "string" },
                        "jump_host_id": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "ssh_disconnect",
                "description": "Disconnect an active SSH session by session_id.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "session_id": { "type": "string" }
                    },
                    "required": ["session_id"]
                }
            }),
            json!({
                "name": "ssh_exec",
                "description": "Execute a shell command over SSH on an active session_id (or auto-connect using host_id/host_name).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "session_id": { "type": "string" },
                        "host_id": { "type": "string" },
                        "host_name": { "type": "string" },
                        "command": { "type": "string" },
                        "cwd": { "type": "string" },
                        "timeout_sec": { "type": "integer", "description": "Timeout in seconds (default 60)" }
                    },
                    "required": ["command"]
                }
            }),
            json!({
                "name": "ssh_exec_script",
                "description": "Execute a multi-line script (inline script text or local_script_path) over SSH via stdin to avoid quoting issues.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "session_id": { "type": "string" },
                        "host_id": { "type": "string" },
                        "host_name": { "type": "string" },
                        "script": { "type": "string", "description": "Inline script content" },
                        "local_script_path": { "type": "string", "description": "Path to a local script file" },
                        "interpreter": { "type": "string", "description": "Remote interpreter command (default 'bash -s')" },
                        "cwd": { "type": "string" },
                        "env": { "type": "object", "additionalProperties": { "type": "string" } },
                        "timeout_sec": { "type": "integer", "description": "Timeout in seconds (default 120)" }
                    }
                }
            }),
            json!({
                "name": "list_snippets",
                "description": "List saved ArcShell command snippets.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "category": { "type": "string" },
                        "query": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "run_snippet",
                "description": "Execute a saved ArcShell snippet by snippet_id or title with optional {{var}} substitutions.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "session_id": { "type": "string" },
                        "host_id": { "type": "string" },
                        "host_name": { "type": "string" },
                        "snippet_id": { "type": "string" },
                        "title": { "type": "string" },
                        "variables": { "type": "object", "additionalProperties": { "type": "string" } },
                        "timeout_sec": { "type": "integer" }
                    }
                }
            }),
            json!({
                "name": "sftp_list_dir",
                "description": "List files and directories in a remote SFTP path.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "session_id": { "type": "string" },
                        "path": { "type": "string", "description": "Remote directory path (default '.')" }
                    },
                    "required": ["session_id"]
                }
            }),
            json!({
                "name": "sftp_read_file",
                "description": "Read a UTF-8 text file (up to 2 MB) over SFTP.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "session_id": { "type": "string" },
                        "remote_path": { "type": "string" }
                    },
                    "required": ["session_id", "remote_path"]
                }
            }),
            json!({
                "name": "sftp_write_file",
                "description": "Write a UTF-8 text file over SFTP (up to 2 MB).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "session_id": { "type": "string" },
                        "remote_path": { "type": "string" },
                        "content": { "type": "string" }
                    },
                    "required": ["session_id", "remote_path", "content"]
                }
            }),
            json!({
                "name": "sftp_upload",
                "description": "Upload local files or folders over SFTP to remote_dir and wait until transfer completes.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "session_id": { "type": "string" },
                        "local_paths": { "type": "array", "items": { "type": "string" } },
                        "remote_dir": { "type": "string" }
                    },
                    "required": ["session_id", "local_paths", "remote_dir"]
                }
            }),
            json!({
                "name": "sftp_download",
                "description": "Download a remote file or directory over SFTP into local_dir and wait until transfer completes.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "session_id": { "type": "string" },
                        "remote_path": { "type": "string" },
                        "local_dir": { "type": "string" },
                        "is_dir": { "type": "boolean" }
                    },
                    "required": ["session_id", "remote_path", "local_dir"]
                }
            }),
            json!({
                "name": "sftp_manage",
                "description": "Perform remote SFTP file operations: mkdir, rename, chmod, or delete.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "session_id": { "type": "string" },
                        "action": { "type": "string", "enum": ["mkdir", "rename", "chmod", "delete"] },
                        "path": { "type": "string" },
                        "new_path": { "type": "string", "description": "Required when action is 'rename'" },
                        "mode": { "type": "string", "description": "Octal permissions when action is 'chmod', e.g. '755'" },
                        "is_dir": { "type": "boolean", "description": "Used when action is 'delete'" }
                    },
                    "required": ["session_id", "action", "path"]
                }
            }),
            json!({
                "name": "server_telemetry",
                "description": "Collect real-time CPU, memory, disk, network, and process metrics on a connected SSH Linux server.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "session_id": { "type": "string" }
                    },
                    "required": ["session_id"]
                }
            }),
        ]
    }

    pub async fn handle_jsonrpc(&self, req: Value) -> Option<Value> {
        let id = req.get("id").cloned();
        let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
        let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

        if method == "notifications/initialized" || method.starts_with("notifications/") {
            return None;
        }

        let response = match method {
            "initialize" => {
                let res = json!({
                    "protocolVersion": "2024-11-05",
                    "capabilities": {
                        "tools": { "listChanged": false },
                        "resources": { "subscribe": false, "listChanged": false }
                    },
                    "serverInfo": {
                        "name": "arcshell",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                });
                jsonrpc_ok(id, res)
            }
            "ping" => jsonrpc_ok(id, json!({})),
            "tools/list" => jsonrpc_ok(id, json!({ "tools": Self::tool_definitions() })),
            "tools/call" => {
                let name = params
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let args = params
                    .get("arguments")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                let started = Instant::now();
                let summary = summarize_tool_args(&name, &args);
                match self.dispatch_tool(&name, args).await {
                    Ok(payload) => {
                        self.record_audit(&name, summary, true, None, started).await;
                        let text = serde_json::to_string_pretty(&payload)
                            .unwrap_or_else(|_| payload.to_string());
                        jsonrpc_ok(
                            id,
                            json!({
                                "content": [{ "type": "text", "text": text }],
                                "isError": false
                            }),
                        )
                    }
                    Err(err) => {
                        let msg = format!("{err:#}");
                        self.record_audit(&name, summary, false, Some(msg.clone()), started)
                            .await;
                        jsonrpc_ok(
                            id,
                            json!({
                                "content": [{ "type": "text", "text": format!("Error: {msg}") }],
                                "isError": true
                            }),
                        )
                    }
                }
            }
            "resources/list" => jsonrpc_ok(
                id,
                json!({
                    "resources": [
                        {
                            "uri": "arcshell://hosts",
                            "name": "Saved Hosts",
                            "description": "Sanitized list of saved ArcShell SSH/Telnet hosts",
                            "mimeType": "application/json"
                        },
                        {
                            "uri": "arcshell://sessions",
                            "name": "Active Sessions",
                            "description": "Currently connected SSH sessions",
                            "mimeType": "application/json"
                        },
                        {
                            "uri": "arcshell://snippets",
                            "name": "Command Snippets",
                            "description": "Saved reusable command snippets",
                            "mimeType": "application/json"
                        }
                    ]
                }),
            ),
            "resources/read" => {
                let uri = params.get("uri").and_then(|v| v.as_str()).unwrap_or("");
                match self.read_resource(uri).await {
                    Ok(text) => jsonrpc_ok(
                        id,
                        json!({
                            "contents": [{
                                "uri": uri,
                                "mimeType": "application/json",
                                "text": text
                            }]
                        }),
                    ),
                    Err(err) => jsonrpc_err(id, -32602, &format!("{err:#}")),
                }
            }
            _ => jsonrpc_err(id, -32601, &format!("Method not found: {method}")),
        };

        if req.get("id").is_none() {
            None
        } else {
            Some(response)
        }
    }

    async fn read_resource(&self, uri: &str) -> Result<String> {
        match uri {
            "arcshell://hosts" => {
                let hosts = sanitize_hosts(self.core.storage.list_hosts().await);
                Ok(serde_json::to_string_pretty(&hosts)?)
            }
            "arcshell://sessions" => {
                let sessions = self.core.ssh.list_active_sessions().await;
                Ok(serde_json::to_string_pretty(&sessions)?)
            }
            "arcshell://snippets" => {
                let snippets = self.core.storage.list_snippets().await;
                Ok(serde_json::to_string_pretty(&snippets)?)
            }
            _ => Err(anyhow!("unknown resource uri: {uri}")),
        }
    }

    fn effective_host_key_cb(&self, auto_trust_unknown: bool) -> Option<HostKeyPromptCallback> {
        if auto_trust_unknown {
            let core = self.core.clone();
            let fallback_ui = self.host_key_cb.clone();
            return Some(Arc::new(move |evt: HostKeyPromptEvent| {
                if !evt.mismatch {
                    let core_ref = core.clone();
                    let pid = evt.prompt_id.clone();
                    tokio::spawn(async move {
                        core_ref.ssh.resolve_host_key_prompt(&pid, true).await;
                    });
                } else if let Some(ui_cb) = &fallback_ui {
                    ui_cb(evt);
                } else {
                    let core_ref = core.clone();
                    let pid = evt.prompt_id.clone();
                    tokio::spawn(async move {
                        core_ref.ssh.resolve_host_key_prompt(&pid, false).await;
                    });
                }
            }));
        }
        self.host_key_cb.clone()
    }

    async fn resolve_or_connect_session(&self, args: &Value) -> Result<(String, bool)> {
        if let Some(sid) = args.get("session_id").and_then(|v| v.as_str()).map(str::trim) {
            if !sid.is_empty() {
                return Ok((sid.to_string(), false));
            }
        }
        let host_id = args.get("host_id").and_then(|v| v.as_str()).map(str::trim);
        let host_name = args.get("host_name").and_then(|v| v.as_str()).map(str::trim);

        let target_id = if let Some(id) = host_id.filter(|s| !s.is_empty()) {
            id.to_string()
        } else if let Some(name) = host_name.filter(|s| !s.is_empty()) {
            let needle = name.to_lowercase();
            let hosts = self.core.storage.list_hosts().await;
            hosts
                .into_iter()
                .find(|h| {
                    h.name.to_lowercase() == needle
                        || h.host.to_lowercase() == needle
                        || h.name.to_lowercase().contains(&needle)
                })
                .map(|h| h.id)
                .ok_or_else(|| anyhow!("saved host matching '{name}' not found"))?
        } else {
            return Err(anyhow!("either session_id, host_id, or host_name must be provided"));
        };

        let settings = self.core.storage.get_settings().await;
        let cb = self.effective_host_key_cb(settings.mcp.auto_trust_known_hosts);
        let res = self.core.connect_saved_host(&target_id, cb).await?;
        Ok((res.session_id, true))
    }

    async fn dispatch_tool(&self, name: &str, args: Value) -> Result<Value> {
        let settings = self.core.storage.get_settings().await;
        match name {
            "list_hosts" => {
                let group = args.get("group").and_then(|v| v.as_str()).map(str::trim);
                let query = args
                    .get("query")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_lowercase());
                let filtered = self
                    .core
                    .storage
                    .list_hosts()
                    .await
                    .into_iter()
                    .filter(|h| group.is_none_or(|g| g.is_empty() || h.group == g))
                    .filter(|h| {
                        query.as_ref().is_none_or(|q| {
                            q.is_empty()
                                || h.name.to_lowercase().contains(q)
                                || h.host.to_lowercase().contains(q)
                                || h.username.to_lowercase().contains(q)
                                || h.group.to_lowercase().contains(q)
                        })
                    })
                    .collect::<Vec<_>>();
                let hosts = sanitize_hosts(filtered);
                Ok(json!({ "hosts": hosts, "count": hosts.len() }))
            }
            "list_sessions" => {
                let sessions = self.core.ssh.list_active_sessions().await;
                Ok(json!({ "sessions": sessions, "count": sessions.len() }))
            }
            "ssh_connect" => {
                let cb = self.effective_host_key_cb(settings.mcp.auto_trust_known_hosts);
                if opt_str(&args, "host_id").is_some() || opt_str(&args, "host_name").is_some() {
                    let (sid, _) = self.resolve_or_connect_session(&args).await?;
                    let active = self
                        .core
                        .ssh
                        .list_active_sessions()
                        .await
                        .into_iter()
                        .find(|s| s.session_id == sid);
                    return Ok(json!({
                        "sessionId": sid,
                        "session": active
                    }));
                }

                let host = required_str(&args, "host")?.to_string();
                let username = required_str(&args, "username")?.to_string();
                let port = args
                    .get("port")
                    .and_then(|v| v.as_u64())
                    .and_then(|p| u16::try_from(p).ok())
                    .unwrap_or(22);
                let auth_type = match args.get("auth_type").and_then(|v| v.as_str()) {
                    Some("private_key") => AuthType::PrivateKey,
                    _ => {
                        if args.get("private_key_path").and_then(|v| v.as_str()).is_some() {
                            AuthType::PrivateKey
                        } else {
                            AuthType::Password
                        }
                    }
                };
                let req = crate::models::QuickConnectRequest {
                    host,
                    port,
                    username,
                    auth_type,
                    password: opt_str(&args, "password"),
                    private_key_path: opt_str(&args, "private_key_path"),
                    private_key_pem: None,
                    passphrase: opt_str(&args, "passphrase"),
                    jump_host_id: opt_str(&args, "jump_host_id"),
                    keepalive_sec: Some(15),
                    protocol: HostProtocol::Ssh,
                    proxy_url: opt_str(&args, "proxy_url"),
                    startup_command: None,
                    term_type: None,
                    auto_tunnels: Vec::new(),
                };
                let cfg = req.into_host_config();
                let res = self.core.connect_config(&cfg, cb).await?;
                Ok(serde_json::to_value(res)?)
            }
            "ssh_disconnect" => {
                let sid = required_str(&args, "session_id")?;
                self.core.disconnect_session(sid).await?;
                Ok(json!({ "disconnected": true, "sessionId": sid }))
            }
            "ssh_exec" => {
                if !settings.mcp.allow_exec {
                    return Err(anyhow!("MCP command execution is disabled by ArcShell settings (allowExec = false)"));
                }
                let raw_cmd = required_str(&args, "command")?;
                let cwd = opt_str(&args, "cwd");
                let timeout_sec = args
                    .get("timeout_sec")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(60)
                    .clamp(1, 600);
                let (sid, auto_connected) = self.resolve_or_connect_session(&args).await?;
                let cmd = if let Some(dir) = cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    if dir.contains('\0') {
                        return Err(anyhow!("invalid cwd"));
                    }
                    format!("cd {} && {raw_cmd}", crate::ssh::quote_posix_single(dir))
                } else {
                    raw_cmd.to_string()
                };
                let res = self
                    .core
                    .ssh
                    .exec_command_with_timeout(&sid, &cmd, Duration::from_secs(timeout_sec))
                    .await?;
                Ok(json!({
                    "sessionId": sid,
                    "autoConnected": auto_connected,
                    "exitCode": res.exit_code,
                    "rttMs": res.rtt_ms,
                    "stdout": res.stdout,
                    "stderr": res.stderr
                }))
            }
            "ssh_exec_script" => {
                if !settings.mcp.allow_exec {
                    return Err(anyhow!("MCP script execution is disabled by ArcShell settings (allowExec = false)"));
                }
                const MAX_LOCAL_SCRIPT_BYTES: u64 = 2 * 1024 * 1024;
                let script = if let Some(inline) = opt_str(&args, "script") {
                    inline
                } else if let Some(path) = opt_str(&args, "local_script_path") {
                    let meta = tokio::fs::metadata(&path)
                        .await
                        .map_err(|e| anyhow!("failed stating local script '{path}': {e}"))?;
                    if meta.len() > MAX_LOCAL_SCRIPT_BYTES {
                        return Err(anyhow!(
                            "local script '{path}' exceeds max allowed size ({} > {MAX_LOCAL_SCRIPT_BYTES} bytes)",
                            meta.len()
                        ));
                    }
                    tokio::fs::read_to_string(&path)
                        .await
                        .map_err(|e| anyhow!("failed reading local script '{path}': {e}"))?
                } else {
                    return Err(anyhow!("either script or local_script_path must be provided"));
                };
                let interpreter = opt_str(&args, "interpreter").unwrap_or_else(|| "bash -s".into());
                let cwd = opt_str(&args, "cwd");
                let env_map = parse_string_map(args.get("env"));
                let timeout_sec = args
                    .get("timeout_sec")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(120)
                    .clamp(1, 900);
                let (sid, auto_connected) = self.resolve_or_connect_session(&args).await?;
                let res = self
                    .core
                    .ssh
                    .exec_script(
                        &sid,
                        &interpreter,
                        &script,
                        cwd.as_deref(),
                        env_map.as_ref(),
                        Duration::from_secs(timeout_sec),
                    )
                    .await?;
                Ok(json!({
                    "sessionId": sid,
                    "autoConnected": auto_connected,
                    "exitCode": res.exit_code,
                    "rttMs": res.rtt_ms,
                    "stdout": res.stdout,
                    "stderr": res.stderr
                }))
            }
            "list_snippets" => {
                let category = args.get("category").and_then(|v| v.as_str()).map(str::trim);
                let query = args
                    .get("query")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_lowercase());
                let items = self
                    .core
                    .storage
                    .list_snippets()
                    .await
                    .into_iter()
                    .filter(|s| category.is_none_or(|c| c.is_empty() || s.category.eq_ignore_ascii_case(c)))
                    .filter(|s| {
                        query.as_ref().is_none_or(|q| {
                            q.is_empty()
                                || s.title.to_lowercase().contains(q)
                                || s.command.to_lowercase().contains(q)
                                || s.description.to_lowercase().contains(q)
                        })
                    })
                    .collect::<Vec<_>>();
                Ok(json!({ "snippets": items, "count": items.len() }))
            }
            "run_snippet" => {
                if !settings.mcp.allow_exec {
                    return Err(anyhow!("MCP command execution is disabled by ArcShell settings (allowExec = false)"));
                }
                let snippet_id = opt_str(&args, "snippet_id");
                let title = opt_str(&args, "title");
                let snippets = self.core.storage.list_snippets().await;
                let snippet = if let Some(id) = snippet_id {
                    snippets.into_iter().find(|s| s.id == id)
                } else if let Some(t) = title {
                    let needle = t.to_lowercase();
                    snippets
                        .into_iter()
                        .find(|s| s.title.to_lowercase() == needle || s.title.to_lowercase().contains(&needle))
                } else {
                    return Err(anyhow!("snippet_id or title is required"));
                }
                .ok_or_else(|| anyhow!("matching snippet not found"))?;

                let vars = parse_string_map(args.get("variables")).unwrap_or_default();
                let rendered = substitute_snippet_vars(&snippet.command, &vars);
                let timeout_sec = args
                    .get("timeout_sec")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(60)
                    .clamp(1, 600);
                let (sid, auto_connected) = self.resolve_or_connect_session(&args).await?;
                let res = self
                    .core
                    .ssh
                    .exec_command_with_timeout(&sid, &rendered, Duration::from_secs(timeout_sec))
                    .await?;
                Ok(json!({
                    "sessionId": sid,
                    "autoConnected": auto_connected,
                    "snippetTitle": snippet.title,
                    "executedCommand": rendered,
                    "exitCode": res.exit_code,
                    "rttMs": res.rtt_ms,
                    "stdout": res.stdout,
                    "stderr": res.stderr
                }))
            }
            "sftp_list_dir" => {
                let sid = required_str(&args, "session_id")?;
                let path = opt_str(&args, "path").unwrap_or_else(|| ".".into());
                let (resolved, entries) = self.core.sftp.list_dir(sid, &path).await?;
                Ok(json!({ "path": resolved, "entries": entries, "count": entries.len() }))
            }
            "sftp_read_file" => {
                let sid = required_str(&args, "session_id")?;
                let remote_path = required_str(&args, "remote_path")?;
                let content = self.core.sftp.read_text_file(sid, remote_path).await?;
                Ok(json!({ "remotePath": remote_path, "content": content }))
            }
            "sftp_write_file" => {
                if !settings.mcp.allow_sftp_write {
                    return Err(anyhow!("MCP SFTP write operations are disabled by ArcShell settings (allowSftpWrite = false)"));
                }
                let sid = required_str(&args, "session_id")?;
                let remote_path = required_str(&args, "remote_path")?;
                let content = required_str(&args, "content")?;
                self.core.sftp.write_text_file(sid, remote_path, content).await?;
                Ok(json!({ "written": true, "remotePath": remote_path, "bytes": content.len() }))
            }
            "sftp_upload" => {
                if !settings.mcp.allow_sftp_write {
                    return Err(anyhow!("MCP SFTP write operations are disabled by ArcShell settings (allowSftpWrite = false)"));
                }
                let sid = required_str(&args, "session_id")?;
                let remote_dir = required_str(&args, "remote_dir")?;
                let local_paths = args
                    .get("local_paths")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|x| x.as_str().map(ToString::to_string))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                if local_paths.is_empty() {
                    return Err(anyhow!("local_paths must be a non-empty array"));
                }
                self.execute_awaited_transfer(true, sid, remote_dir, local_paths, None)
                    .await
            }
            "sftp_download" => {
                let sid = required_str(&args, "session_id")?;
                let remote_path = required_str(&args, "remote_path")?;
                let local_dir = required_str(&args, "local_dir")?;
                let is_dir = match args.get("is_dir").and_then(|v| v.as_bool()) {
                    Some(v) => v,
                    None => self.core.sftp.is_remote_dir(sid, remote_path).await.unwrap_or(false),
                };
                self.execute_awaited_transfer(
                    false,
                    sid,
                    remote_path,
                    vec![local_dir.to_string()],
                    Some(is_dir),
                )
                .await
            }
            "sftp_manage" => {
                if !settings.mcp.allow_sftp_write {
                    return Err(anyhow!("MCP SFTP write operations are disabled by ArcShell settings (allowSftpWrite = false)"));
                }
                let sid = required_str(&args, "session_id")?;
                let action = required_str(&args, "action")?;
                let path = required_str(&args, "path")?;
                match action {
                    "mkdir" => self.core.sftp.create_dir(sid, path).await?,
                    "rename" => {
                        let new_path = required_str(&args, "new_path")?;
                        self.core.sftp.rename(sid, path, new_path).await?;
                    }
                    "chmod" => {
                        let mode = required_str(&args, "mode")?;
                        self.core.sftp.chmod(sid, path, mode).await?;
                    }
                    "delete" => {
                        let is_dir = match args.get("is_dir").and_then(|v| v.as_bool()) {
                            Some(v) => v,
                            None => self.core.sftp.is_remote_dir(sid, path).await.unwrap_or(false),
                        };
                        self.core.sftp.delete_entry(sid, path, is_dir).await?;
                    }
                    other => return Err(anyhow!("unsupported sftp_manage action: '{other}'")),
                }
                Ok(json!({ "ok": true, "action": action, "path": path }))
            }
            "server_telemetry" => {
                let sid = required_str(&args, "session_id")?;
                let metrics = self.core.poll_telemetry(sid).await?;
                Ok(serde_json::to_value(metrics)?)
            }
            other => Err(anyhow!("unknown MCP tool: '{other}'")),
        }
    }

    async fn execute_awaited_transfer(
        &self,
        is_upload: bool,
        session_id: &str,
        remote_target: &str,
        local_list: Vec<String>,
        download_is_dir: Option<bool>,
    ) -> Result<Value> {
        let state = Arc::new(std::sync::Mutex::new(HashMap::<String, (bool, Value)>::new()));
        let notify = Arc::new(Notify::new());

        let state_cb = state.clone();
        let notify_cb = notify.clone();
        let forward_cb = self.progress_cb.clone();
        let cb: ProgressCallback = Arc::new(move |evt| {
            if let Some(ref ui_cb) = forward_cb {
                ui_cb(evt.clone());
            }
            let terminal = matches!(
                evt.status,
                TransferStatus::Completed | TransferStatus::Failed | TransferStatus::Cancelled
            );
            let tid = evt.task_id.clone();
            let serialized = serde_json::to_value(&evt).unwrap_or_else(|_| json!({}));
            if let Ok(mut map) = state_cb.lock() {
                if map.get(&tid).is_some_and(|(is_term, _)| *is_term) {
                    return;
                }
                map.insert(tid, (terminal, serialized));
            }
            if terminal {
                notify_cb.notify_waiters();
            }
        });

        let task_ids = if is_upload {
            self.core
                .sftp
                .upload_paths(session_id, local_list, remote_target, cb)
                .await?
        } else {
            let local_dir = local_list
                .first()
                .ok_or_else(|| anyhow!("missing local_dir"))?;
            self.core
                .sftp
                .download_entry(
                    session_id,
                    remote_target,
                    local_dir,
                    download_is_dir.unwrap_or(false),
                    cb,
                )
                .await?
        };

        if task_ids.is_empty() {
            return Ok(json!({ "tasks": [], "completed": 0, "failed": 0 }));
        }

        let deadline = tokio::time::Instant::now() + Duration::from_secs(MCP_TRANSFER_WAIT_SECS);
        loop {
            let done = {
                let map = state.lock().map_err(|_| anyhow!("transfer state lock poisoned"))?;
                task_ids
                    .iter()
                    .all(|id| map.get(id).is_some_and(|(is_term, _)| *is_term))
            };
            if done {
                break;
            }
            if tokio::time::Instant::now() >= deadline {
                let incomplete: Vec<String> = {
                    let map = state.lock().map_err(|_| anyhow!("transfer state lock poisoned"))?;
                    task_ids
                        .iter()
                        .filter(|id| !map.get(*id).is_some_and(|(is_term, _)| *is_term))
                        .cloned()
                        .collect()
                };
                for id in incomplete {
                    self.core.sftp.cancel_transfer(&id).await;
                }
                return Err(anyhow!("SFTP transfer timed out after {MCP_TRANSFER_WAIT_SECS}s"));
            }
            let _ = tokio::time::timeout(Duration::from_millis(250), notify.notified()).await;
        }

        let map = state.lock().map_err(|_| anyhow!("transfer state lock poisoned"))?;
        let mut results = Vec::with_capacity(task_ids.len());
        let mut completed = 0usize;
        let mut failed = 0usize;
        for id in &task_ids {
            if let Some((_, item)) = map.get(id) {
                if item.get("status").and_then(|s| s.as_str()) == Some("completed") {
                    completed += 1;
                } else {
                    failed += 1;
                }
                results.push(item.clone());
            }
        }
        Ok(json!({
            "completed": completed,
            "failed": failed,
            "tasks": results
        }))
    }

    pub async fn run_stdio(&self) -> Result<()> {
        let stdin = tokio::io::stdin();
        let mut stdout = tokio::io::stdout();
        let mut reader = BufReader::new(stdin).lines();

        while let Some(line) = reader.next_line().await? {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let reply = match serde_json::from_str::<Value>(trimmed) {
                Ok(req) => self.handle_jsonrpc(req).await,
                Err(err) => Some(jsonrpc_err(None, -32700, &format!("Parse error: {err}"))),
            };
            if let Some(resp) = reply {
                let mut payload = serde_json::to_vec(&resp)?;
                payload.push(b'\n');
                stdout.write_all(&payload).await?;
                stdout.flush().await?;
            }
        }
        Ok(())
    }
}

fn sanitize_hosts(hosts: Vec<HostPublicView>) -> Vec<Value> {
    hosts
        .into_iter()
        .map(|h| {
            json!({
                "id": h.id,
                "name": h.name,
                "group": h.group,
                "host": h.host,
                "port": h.port,
                "username": h.username,
                "protocol": h.protocol,
                "authType": h.auth_type,
                "jumpHostId": h.jump_host_id,
                "tags": h.tags,
                "notes": h.notes,
                "lastConnectedAt": h.last_connected_at,
            })
        })
        .collect()
}

fn required_str<'a>(args: &'a Value, key: &str) -> Result<&'a str> {
    args.get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("missing required argument '{key}'"))
}

fn opt_str(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

fn parse_string_map(val: Option<&Value>) -> Option<HashMap<String, String>> {
    let obj = val?.as_object()?;
    let mut map = HashMap::with_capacity(obj.len());
    for (k, v) in obj {
        if let Some(s) = v.as_str() {
            map.insert(k.clone(), s.to_string());
        } else if !v.is_null() {
            map.insert(k.clone(), v.to_string());
        }
    }
    Some(map)
}

fn summarize_tool_args(tool: &str, args: &Value) -> String {
    match tool {
        "ssh_connect" => opt_str(args, "host_name")
            .or_else(|| opt_str(args, "host_id"))
            .or_else(|| opt_str(args, "host"))
            .unwrap_or_else(|| "connect".into()),
        "ssh_exec" => opt_str(args, "command")
            .map(|c| truncate_chars(&c, 72))
            .unwrap_or_else(|| "exec".into()),
        "ssh_exec_script" => opt_str(args, "local_script_path")
            .or_else(|| opt_str(args, "script").map(|s| truncate_chars(&s, 64)))
            .unwrap_or_else(|| "script".into()),
        "run_snippet" => opt_str(args, "title")
            .or_else(|| opt_str(args, "snippet_id"))
            .unwrap_or_else(|| "snippet".into()),
        "sftp_list_dir" | "sftp_read_file" | "sftp_write_file" => opt_str(args, "remote_path")
            .or_else(|| opt_str(args, "path"))
            .unwrap_or_else(|| ".".into()),
        "sftp_upload" => format!("-> {}", opt_str(args, "remote_dir").unwrap_or_default()),
        "sftp_download" => format!(
            "{} -> {}",
            opt_str(args, "remote_path").unwrap_or_default(),
            opt_str(args, "local_dir").unwrap_or_default()
        ),
        "sftp_manage" => format!(
            "{} {}",
            opt_str(args, "action").unwrap_or_default(),
            opt_str(args, "path").unwrap_or_default()
        ),
        _ => tool.to_string(),
    }
}

fn truncate_chars(s: &str, max_len: usize) -> String {
    let single_line = s.replace(['\r', '\n'], " ");
    if single_line.chars().count() <= max_len {
        return single_line;
    }
    let truncated: String = single_line.chars().take(max_len).collect();
    format!("{truncated}...")
}

fn jsonrpc_ok(id: Option<Value>, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id.unwrap_or(Value::Null),
        "result": result
    })
}

fn jsonrpc_err(id: Option<Value>, code: i64, message: &str) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id.unwrap_or(Value::Null),
        "error": {
            "code": code,
            "message": message
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::HostInput;

    #[tokio::test]
    async fn mcp_initialize_tools_and_redacted_hosts() {
        let dir = std::env::temp_dir().join(format!("arcshell_mcp_test_{}", Uuid::new_v4()));
        let core = Arc::new(ArcShellCore::new(dir.clone()).unwrap());

        core.storage
            .upsert_host(HostInput {
                id: None,
                name: "Prod DB".into(),
                group: "Prod".into(),
                host: "10.0.1.50".into(),
                port: 22,
                username: "root".into(),
                auth_type: AuthType::Password,
                password: Some("SuperSecret123".into()),
                private_key_path: None,
                private_key_pem: None,
                passphrase: None,
                jump_host_id: None,
                color_tag: None,
                tags: None,
                keepalive_sec: None,
                notes: None,
                protocol: HostProtocol::Ssh,
                proxy_url: None,
                startup_command: None,
                term_type: None,
                auto_tunnels: Vec::new(),
            })
            .await
            .unwrap();

        let engine = McpEngine::new(core.clone(), None, None, None);

        let init = engine
            .handle_jsonrpc(json!({"jsonrpc": "2.0", "id": 1, "method": "initialize"}))
            .await
            .unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2024-11-05");
        assert_eq!(init["result"]["serverInfo"]["name"], "arcshell");

        // Notifications must not produce a reply
        let notif = engine
            .handle_jsonrpc(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
            .await;
        assert!(notif.is_none());

        let tools = engine
            .handle_jsonrpc(json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}))
            .await
            .unwrap();
        assert_eq!(tools["result"]["tools"].as_array().unwrap().len(), 15);

        let hosts_call = engine
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": "list_hosts", "arguments": {} }
            }))
            .await
            .unwrap();
        let text = hosts_call["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("Prod DB"));
        assert!(!text.contains("SuperSecret123"));

        let res_hosts = engine
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "resources/read",
                "params": { "uri": "arcshell://hosts" }
            }))
            .await
            .unwrap();
        assert!(!res_hosts["result"]["contents"][0]["text"]
            .as_str()
            .unwrap()
            .contains("SuperSecret123"));

        // Disable exec & write permissions and assert guard blocks calls
        let mut settings = core.storage.get_settings().await;
        settings.mcp.allow_exec = false;
        settings.mcp.allow_sftp_write = false;
        core.storage.save_settings(settings).await.unwrap();

        let exec_blocked = engine
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": { "name": "ssh_exec", "arguments": { "session_id": "missing", "command": "id" } }
            }))
            .await
            .unwrap();
        assert_eq!(exec_blocked["result"]["isError"], true);
        assert!(exec_blocked["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("disabled"));

        let write_blocked = engine
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": { "name": "sftp_write_file", "arguments": { "session_id": "missing", "remote_path": "/tmp/a", "content": "hi" } }
            }))
            .await
            .unwrap();
        assert_eq!(write_blocked["result"]["isError"], true);
        assert!(write_blocked["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("disabled"));

        let audit = engine.get_audit_log().await;
        assert_eq!(audit.len(), 3);

        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn ssh_connect_null_host_id_falls_through_and_oversized_local_script_rejected() {
        let dir = std::env::temp_dir().join(format!("arcshell_mcp_v042_{}", Uuid::new_v4()));
        let core = Arc::new(ArcShellCore::new(dir.clone()).unwrap());
        let engine = McpEngine::new(core.clone(), None, None, None);

        // null host_id should fall through to required `host` validation instead of saved-host lookup
        let conn_res = engine
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {
                    "name": "ssh_connect",
                    "arguments": { "host_id": null, "host_name": "  " }
                }
            }))
            .await
            .unwrap();
        assert_eq!(conn_res["result"]["isError"], true);
        let conn_err = conn_res["result"]["content"][0]["text"].as_str().unwrap();
        assert!(conn_err.contains("host"));

        // Oversized local_script_path must be rejected before reading into memory
        let big_script = dir.join("too_big.sh");
        std::fs::write(&big_script, vec![b'a'; 2 * 1024 * 1024 + 64]).unwrap();
        let script_res = engine
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": {
                    "name": "ssh_exec_script",
                    "arguments": {
                        "session_id": "missing",
                        "local_script_path": big_script.to_string_lossy().to_string()
                    }
                }
            }))
            .await
            .unwrap();
        assert_eq!(script_res["result"]["isError"], true);
        let script_err = script_res["result"]["content"][0]["text"].as_str().unwrap();
        assert!(script_err.contains("exceeds max allowed size"));

        let _ = std::fs::remove_dir_all(dir);
    }
}
