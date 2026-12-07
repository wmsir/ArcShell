use crate::mcp_policy::{
    default_policy_evaluator, is_exec_tool, is_sftp_write_tool, redact_mcp_value, McpAuditStore,
    McpPolicyEvaluator, PolicyContext, PolicyVerdict,
};
use crate::models::{
    AuthType, HostKeyPromptEvent, HostProtocol, HostPublicView, McpApprovalPromptEvent,
    McpApprovalScope, McpApprovedPattern, McpAuditChainStatus, McpAuditEntry, McpPolicyDecision,
    McpRiskLevel, TransferStatus,
};
use crate::sftp::ProgressCallback;
use crate::ssh::{substitute_snippet_vars, HostKeyPromptCallback};
use crate::ArcShellCore;
use anyhow::{anyhow, Result};
use chrono::Utc;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{oneshot, Mutex, Notify};
use uuid::Uuid;

const MCP_TRANSFER_WAIT_SECS: u64 = 600;
const MCP_APPROVAL_TIMEOUT_SECS: u64 = 120;
const HOST_TEMP_GRANT_MS: i64 = 30 * 60 * 1000;
const MAX_LOCAL_SCRIPT_BYTES: u64 = 2 * 1024 * 1024;

pub type McpAuditCallback = Arc<dyn Fn(McpAuditEntry) + Send + Sync>;
pub type McpApprovalCallback = Arc<dyn Fn(McpApprovalPromptEvent) + Send + Sync>;

struct AuditRecordMeta {
    client_name: String,
    host_id: Option<String>,
    host_label: String,
    risk_level: String,
    decision: String,
    approval_scope: Option<String>,
}

struct ResolvedTarget {
    host_id: Option<String>,
    host_label: String,
    host_group: String,
    host_tags: Vec<String>,
    session_key: String,
    is_adhoc_host: bool,
}

pub struct McpEngine {
    pub core: Arc<ArcShellCore>,
    host_key_cb: Option<HostKeyPromptCallback>,
    progress_cb: Option<ProgressCallback>,
    on_audit: Option<McpAuditCallback>,
    approval_cb: Option<McpApprovalCallback>,
    policy: Arc<dyn McpPolicyEvaluator>,
    audit_store: Arc<McpAuditStore>,
    client_name: Arc<Mutex<String>>,
    pending_approvals: Arc<Mutex<HashMap<String, oneshot::Sender<McpApprovalScope>>>>,
    session_grants: Arc<Mutex<HashSet<(String, String)>>>,
    host_temp_grants: Arc<Mutex<HashMap<String, i64>>>,
}

impl McpEngine {
    pub fn new(
        core: Arc<ArcShellCore>,
        host_key_cb: Option<HostKeyPromptCallback>,
        progress_cb: Option<ProgressCallback>,
        on_audit: Option<McpAuditCallback>,
    ) -> Self {
        let audit_store = Arc::new(McpAuditStore::open(core.storage.data_dir()));
        Self {
            core,
            host_key_cb,
            progress_cb,
            on_audit,
            approval_cb: None,
            policy: default_policy_evaluator(),
            audit_store,
            client_name: Arc::new(Mutex::new("unknown-mcp-client".to_string())),
            pending_approvals: Arc::new(Mutex::new(HashMap::new())),
            session_grants: Arc::new(Mutex::new(HashSet::new())),
            host_temp_grants: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn with_approval_callback(mut self, cb: Option<McpApprovalCallback>) -> Self {
        self.approval_cb = cb;
        self
    }

    pub fn with_policy_evaluator(mut self, evaluator: Arc<dyn McpPolicyEvaluator>) -> Self {
        self.policy = evaluator;
        self
    }

    pub async fn get_audit_log(&self) -> Vec<McpAuditEntry> {
        let retention = self.core.storage.get_settings().await.mcp.audit_retention_days;
        self.audit_store.recent(retention)
    }

    pub async fn clear_audit_log(&self) {
        self.audit_store.clear();
    }

    pub async fn verify_audit_chain(&self) -> McpAuditChainStatus {
        self.audit_store.verify_chain()
    }

    pub async fn export_audit_csv(&self) -> String {
        self.audit_store.export_csv()
    }

    pub async fn resolve_approval(&self, prompt_id: &str, scope: McpApprovalScope) -> bool {
        let tx = self.pending_approvals.lock().await.remove(prompt_id);
        if let Some(sender) = tx {
            sender.send(scope).is_ok()
        } else {
            false
        }
    }

    async fn record_audit(
        &self,
        tool: &str,
        summary: String,
        ok: bool,
        error: Option<String>,
        started: Instant,
        meta: AuditRecordMeta,
    ) {
        let raw_entry = McpAuditEntry {
            id: Uuid::new_v4().to_string(),
            timestamp_ms: Utc::now().timestamp_millis(),
            tool: tool.to_string(),
            summary,
            ok,
            error,
            duration_ms: started.elapsed().as_millis() as u64,
            client_name: meta.client_name,
            host_id: meta.host_id,
            host_label: meta.host_label,
            risk_level: meta.risk_level,
            decision: meta.decision,
            approval_scope: meta.approval_scope,
            prev_hash: String::new(),
            entry_hash: String::new(),
        };
        let persisted = self.audit_store.append(raw_entry);
        if let Some(cb) = &self.on_audit {
            cb(persisted);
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
                if let Some(ci) = params.get("clientInfo").and_then(|v| v.as_object()) {
                    let cname = ci
                        .get("name")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    let cver = ci
                        .get("version")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    if let Some(name) = cname {
                        let full = match cver {
                            Some(ver) => format!("{name} {ver}"),
                            None => name.to_string(),
                        };
                        *self.client_name.lock().await = full;
                    }
                }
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
                self.handle_tool_call(id.clone(), &name, args, summary, started)
                    .await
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

    async fn resolve_target_for_policy(&self, tool: &str, args: &Value) -> ResolvedTarget {
        if let Some(sid) = opt_str(args, "session_id") {
            if let Some(meta) = self.core.ssh.get_session_export_meta(&sid).await {
                let hosts = self.core.storage.list_hosts().await;
                let matched = meta
                    .source_host_id
                    .as_ref()
                    .and_then(|id| hosts.iter().find(|h| &h.id == id))
                    .or_else(|| {
                        hosts.iter().find(|h| {
                            h.host == meta.host
                                && h.port == meta.port
                                && h.username == meta.username
                        })
                    });
                if let Some(h) = matched {
                    return ResolvedTarget {
                        host_id: Some(h.id.clone()),
                        host_label: format!("{} ({}@{}:{})", h.name, h.username, h.host, h.port),
                        host_group: h.group.clone(),
                        host_tags: h.tags.clone(),
                        session_key: sid,
                        is_adhoc_host: false,
                    };
                }
                return ResolvedTarget {
                    host_id: meta.source_host_id,
                    host_label: meta.host_label,
                    host_group: String::new(),
                    host_tags: Vec::new(),
                    session_key: sid,
                    is_adhoc_host: false,
                };
            }
            return ResolvedTarget {
                host_id: None,
                host_label: format!("session:{sid}"),
                host_group: String::new(),
                host_tags: Vec::new(),
                session_key: sid,
                is_adhoc_host: false,
            };
        }

        let hosts = self.core.storage.list_hosts().await;
        if let Some(h) =
            opt_str(args, "host_id").and_then(|hid| hosts.iter().find(|h| h.id == hid))
        {
            return ResolvedTarget {
                host_id: Some(h.id.clone()),
                host_label: format!("{} ({}@{}:{})", h.name, h.username, h.host, h.port),
                host_group: h.group.clone(),
                host_tags: h.tags.clone(),
                session_key: format!("host:{}", h.id),
                is_adhoc_host: false,
            };
        }
        if let Some(name) = opt_str(args, "host_name") {
            let needle = name.to_lowercase();
            if let Some(h) = hosts.iter().find(|h| {
                h.name.to_lowercase() == needle
                    || h.host.to_lowercase() == needle
                    || h.name.to_lowercase().contains(&needle)
            }) {
                return ResolvedTarget {
                    host_id: Some(h.id.clone()),
                    host_label: format!("{} ({}@{}:{})", h.name, h.username, h.host, h.port),
                    host_group: h.group.clone(),
                    host_tags: h.tags.clone(),
                    session_key: format!("host:{}", h.id),
                    is_adhoc_host: false,
                };
            }
        }

        if tool == "ssh_connect" {
            let raw_host = opt_str(args, "host").unwrap_or_else(|| "ad-hoc".into());
            let user = opt_str(args, "username").unwrap_or_else(|| "unknown".into());
            return ResolvedTarget {
                host_id: None,
                host_label: format!("{user}@{raw_host} (ad-hoc)"),
                host_group: String::new(),
                host_tags: Vec::new(),
                session_key: format!("adhoc:{raw_host}"),
                is_adhoc_host: true,
            };
        }

        ResolvedTarget {
            host_id: None,
            host_label: "local".to_string(),
            host_group: String::new(),
            host_tags: Vec::new(),
            session_key: "local".to_string(),
            is_adhoc_host: false,
        }
    }

    async fn extract_command_preview(
        &self,
        tool: &str,
        args: &Value,
    ) -> Result<(Option<String>, Option<String>, Option<String>, String)> {
        match tool {
            "ssh_exec" => {
                let cmd = opt_str(args, "command");
                let cwd = opt_str(args, "cwd");
                let preview = match (&cwd, &cmd) {
                    (Some(d), Some(c)) => format!("[cwd: {d}]\n{c}"),
                    (None, Some(c)) => c.clone(),
                    _ => String::new(),
                };
                Ok((cmd, None, None, preview))
            }
            "ssh_exec_script" => {
                let script = if let Some(inline) = opt_str(args, "script") {
                    Some(inline)
                } else if let Some(path) = opt_str(args, "local_script_path") {
                    let meta = tokio::fs::metadata(&path)
                        .await
                        .map_err(|e| anyhow!("failed stating local script '{path}': {e}"))?;
                    if meta.len() > MAX_LOCAL_SCRIPT_BYTES {
                        return Err(anyhow!(
                            "local script '{path}' exceeds max allowed size ({} > {MAX_LOCAL_SCRIPT_BYTES} bytes)",
                            meta.len()
                        ));
                    }
                    let text = tokio::fs::read_to_string(&path)
                        .await
                        .map_err(|e| anyhow!("failed reading local script '{path}': {e}"))?;
                    Some(text)
                } else {
                    None
                };
                let interp = opt_str(args, "interpreter").unwrap_or_else(|| "bash -s".into());
                let preview = format!(
                    "[{interp}]\n{}",
                    truncate_chars(script.as_deref().unwrap_or(""), 1200)
                );
                Ok((script, None, None, preview))
            }
            "run_snippet" => {
                let snippet_id = opt_str(args, "snippet_id");
                let title = opt_str(args, "title");
                let snippets = self.core.storage.list_snippets().await;
                let snippet = if let Some(id) = snippet_id {
                    snippets.into_iter().find(|s| s.id == id)
                } else if let Some(t) = title {
                    let needle = t.to_lowercase();
                    snippets.into_iter().find(|s| {
                        s.title.to_lowercase() == needle
                            || s.title.to_lowercase().contains(&needle)
                    })
                } else {
                    None
                };
                if let Some(snip) = snippet {
                    let vars = parse_string_map(args.get("variables")).unwrap_or_default();
                    let rendered = substitute_snippet_vars(&snip.command, &vars);
                    let preview = format!("[snippet: {}]\n{}", snip.title, rendered);
                    Ok((Some(rendered), None, None, preview))
                } else {
                    Ok((None, None, None, "run_snippet".to_string()))
                }
            }
            "sftp_write_file" => {
                let path = opt_str(args, "remote_path");
                let bytes = args
                    .get("content")
                    .and_then(|v| v.as_str())
                    .map(str::len)
                    .unwrap_or(0);
                let preview = format!(
                    "sftp_write_file {} ({bytes} bytes)",
                    path.as_deref().unwrap_or("")
                );
                Ok((None, Some("write".into()), path, preview))
            }
            "sftp_upload" => {
                let dir = opt_str(args, "remote_dir");
                let count = args
                    .get("local_paths")
                    .and_then(|v| v.as_array())
                    .map(Vec::len)
                    .unwrap_or(0);
                let preview = format!(
                    "sftp_upload ({count} item(s)) -> {}",
                    dir.as_deref().unwrap_or("")
                );
                Ok((None, Some("upload".into()), dir, preview))
            }
            "sftp_manage" => {
                let act = opt_str(args, "action");
                let path = opt_str(args, "path");
                let extra = opt_str(args, "new_path").or_else(|| opt_str(args, "mode"));
                let preview = match extra {
                    Some(e) => format!(
                        "sftp_manage {} {} ({e})",
                        act.as_deref().unwrap_or(""),
                        path.as_deref().unwrap_or("")
                    ),
                    None => format!(
                        "sftp_manage {} {}",
                        act.as_deref().unwrap_or(""),
                        path.as_deref().unwrap_or("")
                    ),
                };
                Ok((None, act, path, preview))
            }
            "ssh_connect" => {
                let h = opt_str(args, "host").unwrap_or_default();
                let u = opt_str(args, "username").unwrap_or_default();
                Ok((None, None, None, format!("ssh_connect {u}@{h}")))
            }
            _ => Ok((None, None, None, tool.to_string())),
        }
    }

    async fn has_active_temp_grant(
        &self,
        session_key: &str,
        host_id: Option<&str>,
        tool: &str,
        verdict: &PolicyVerdict,
    ) -> Option<McpApprovalScope> {
        // Production hosts and Critical commands are never auto-approved by temporary grants
        if verdict.is_prod_host || verdict.risk_level == McpRiskLevel::Critical {
            return None;
        }
        if self
            .session_grants
            .lock()
            .await
            .contains(&(session_key.to_string(), tool.to_string()))
        {
            return Some(McpApprovalScope::Session);
        }
        if let (true, Some(hid)) = (verdict.allow_host_30m, host_id) {
            let now = Utc::now().timestamp_millis();
            let mut map = self.host_temp_grants.lock().await;
            if let Some(&exp) = map.get(hid) {
                if exp > now {
                    return Some(McpApprovalScope::Host30m);
                }
                map.remove(hid);
            }
        }
        None
    }

    async fn persist_pattern_grant(
        &self,
        host_id: Option<String>,
        tool: &str,
        command_prefix: &str,
    ) {
        let mut settings = self.core.storage.get_settings().await;
        let already = settings.mcp.approved_patterns.iter().any(|p| {
            p.host_id == host_id && p.tool == tool && p.command_prefix == command_prefix
        });
        if !already {
            settings.mcp.approved_patterns.push(McpApprovedPattern {
                id: Uuid::new_v4().to_string(),
                host_id,
                tool: tool.to_string(),
                command_prefix: command_prefix.to_string(),
                created_at: Utc::now().timestamp(),
            });
            let _ = self.core.storage.save_settings(settings).await;
        }
    }

    async fn request_user_approval(
        &self,
        ctx: &PolicyContext,
        verdict: &PolicyVerdict,
        command_preview: String,
    ) -> Result<McpApprovalScope, (String, &'static str)> {
        let Some(ref cb) = self.approval_cb else {
            return Err((
                format!(
                    "MCP tool '{}' on '{}' requires interactive user approval in ArcShell UI (switch host policy to 'allow' or approve in ArcShell desktop)",
                    ctx.tool, ctx.host_label
                ),
                "denied",
            ));
        };

        let prompt_id = Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel::<McpApprovalScope>();
        self.pending_approvals
            .lock()
            .await
            .insert(prompt_id.clone(), tx);

        cb(McpApprovalPromptEvent {
            prompt_id: prompt_id.clone(),
            client_name: ctx.client_name.clone(),
            tool: ctx.tool.clone(),
            host_id: ctx.host_id.clone(),
            host_label: ctx.host_label.clone(),
            host_group: ctx.host_group.clone(),
            host_tags: ctx.host_tags.clone(),
            risk_level: verdict.risk_level,
            risk_reasons: verdict.reasons.clone(),
            command_preview,
            suggested_pattern: verdict.suggested_pattern.clone(),
            allow_remember_pattern: verdict.allow_remember_pattern,
            allow_host_30m: verdict.allow_host_30m,
            timeout_sec: MCP_APPROVAL_TIMEOUT_SECS,
            created_at_ms: Utc::now().timestamp_millis(),
        });

        match tokio::time::timeout(Duration::from_secs(MCP_APPROVAL_TIMEOUT_SECS), rx).await {
            Ok(Ok(McpApprovalScope::Deny)) => Err((
                format!(
                    "MCP tool '{}' on '{}' was rejected by user",
                    ctx.tool, ctx.host_label
                ),
                "denied",
            )),
            Ok(Ok(scope)) => Ok(scope),
            Ok(Err(_)) => {
                self.pending_approvals.lock().await.remove(&prompt_id);
                Err((
                    format!("MCP approval channel closed for '{}'", ctx.tool),
                    "denied",
                ))
            }
            Err(_) => {
                self.pending_approvals.lock().await.remove(&prompt_id);
                Err((
                    format!(
                        "MCP approval timed out after {MCP_APPROVAL_TIMEOUT_SECS}s (auto-denied)"
                    ),
                    "ask_timeout",
                ))
            }
        }
    }

    async fn handle_tool_call(
        &self,
        id: Option<Value>,
        name: &str,
        args: Value,
        summary: String,
        started: Instant,
    ) -> Value {
        let client_name = self.client_name.lock().await.clone();
        let target = self.resolve_target_for_policy(name, &args).await;
        let settings = self.core.storage.get_settings().await;

        let (command_text, sftp_action, sftp_path, command_preview) =
            match self.extract_command_preview(name, &args).await {
                Ok(v) => v,
                Err(err) => {
                    let msg = format!("{err:#}");
                    self.record_audit(
                        name,
                        summary,
                        false,
                        Some(msg.clone()),
                        started,
                        AuditRecordMeta {
                            client_name,
                            host_id: target.host_id,
                            host_label: target.host_label,
                            risk_level: McpRiskLevel::Medium.as_str().to_string(),
                            decision: "denied".to_string(),
                            approval_scope: None,
                        },
                    )
                    .await;
                    return jsonrpc_ok(
                        id,
                        json!({
                            "content": [{ "type": "text", "text": format!("Error: {msg}") }],
                            "isError": true
                        }),
                    );
                }
            };

        let policy_ctx = PolicyContext {
            client_name: client_name.clone(),
            tool: name.to_string(),
            host_id: target.host_id.clone(),
            host_label: target.host_label.clone(),
            host_group: target.host_group.clone(),
            host_tags: target.host_tags.clone(),
            is_adhoc_host: target.is_adhoc_host,
            command_text,
            sftp_action,
            sftp_path,
        };
        let verdict = self.policy.evaluate(&policy_ctx, &settings.mcp);

        let (decision_label, approval_scope): (String, Option<String>) = match verdict.decision {
            McpPolicyDecision::Deny => {
                let msg = verdict
                    .deny_message
                    .unwrap_or_else(|| format!("MCP tool '{name}' denied by security policy"));
                log::warn!(
                    "MCP policy denied tool={} client={} host={}: {}",
                    name,
                    client_name,
                    target.host_label,
                    msg
                );
                self.record_audit(
                    name,
                    summary,
                    false,
                    Some(msg.clone()),
                    started,
                    AuditRecordMeta {
                        client_name,
                        host_id: target.host_id,
                        host_label: target.host_label,
                        risk_level: verdict.risk_level.as_str().to_string(),
                        decision: "denied".to_string(),
                        approval_scope: None,
                    },
                )
                .await;
                return jsonrpc_ok(
                    id,
                    json!({
                        "content": [{ "type": "text", "text": format!("Error: {msg}") }],
                        "isError": true
                    }),
                );
            }
            McpPolicyDecision::Allow => ("allow".to_string(), None),
            McpPolicyDecision::Ask => {
                if let Some(grant) = self
                    .has_active_temp_grant(
                        &target.session_key,
                        target.host_id.as_deref(),
                        name,
                        &verdict,
                    )
                    .await
                {
                    ("approved".to_string(), Some(grant.as_str().to_string()))
                } else {
                    match self
                        .request_user_approval(&policy_ctx, &verdict, command_preview)
                        .await
                    {
                        Ok(scope) => {
                            match scope {
                                McpApprovalScope::Session => {
                                    self.session_grants
                                        .lock()
                                        .await
                                        .insert((target.session_key.clone(), name.to_string()));
                                }
                                McpApprovalScope::Host30m => {
                                    if let (true, Some(hid)) =
                                        (verdict.allow_host_30m, target.host_id.as_ref())
                                    {
                                        self.host_temp_grants.lock().await.insert(
                                            hid.clone(),
                                            Utc::now().timestamp_millis() + HOST_TEMP_GRANT_MS,
                                        );
                                    }
                                }
                                McpApprovalScope::CommandPattern => {
                                    if let (true, Some(pattern)) = (
                                        verdict.allow_remember_pattern,
                                        verdict.suggested_pattern.as_deref(),
                                    ) {
                                        self.persist_pattern_grant(
                                            target.host_id.clone(),
                                            name,
                                            pattern,
                                        )
                                        .await;
                                    }
                                }
                                McpApprovalScope::Once | McpApprovalScope::Deny => {}
                            }
                            ("approved".to_string(), Some(scope.as_str().to_string()))
                        }
                        Err((msg, dec)) => {
                            log::warn!(
                                "MCP approval rejected/timeout tool={} client={} host={}: {}",
                                name,
                                client_name,
                                target.host_label,
                                msg
                            );
                            self.record_audit(
                                name,
                                summary,
                                false,
                                Some(msg.clone()),
                                started,
                                AuditRecordMeta {
                                    client_name,
                                    host_id: target.host_id,
                                    host_label: target.host_label,
                                    risk_level: verdict.risk_level.as_str().to_string(),
                                    decision: dec.to_string(),
                                    approval_scope: Some("deny".to_string()),
                                },
                            )
                            .await;
                            return jsonrpc_ok(
                                id,
                                json!({
                                    "content": [{ "type": "text", "text": format!("Error: {msg}") }],
                                    "isError": true
                                }),
                            );
                        }
                    }
                }
            }
        };

        let audit_meta = AuditRecordMeta {
            client_name,
            host_id: target.host_id,
            host_label: target.host_label,
            risk_level: verdict.risk_level.as_str().to_string(),
            decision: decision_label,
            approval_scope,
        };

        match self.dispatch_tool(name, args).await {
            Ok(mut payload) => {
                if settings.mcp.redact_output_secrets
                    && (is_exec_tool(name)
                        || is_sftp_write_tool(name)
                        || matches!(name, "sftp_read_file" | "server_telemetry"))
                {
                    redact_mcp_value(&mut payload);
                }
                self.record_audit(name, summary, true, None, started, audit_meta)
                    .await;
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
                self.record_audit(name, summary, false, Some(msg.clone()), started, audit_meta)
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

    #[tokio::test]
    async fn mcp_stage0_approval_flow_client_info_and_disk_audit_chain() {
        let dir = std::env::temp_dir().join(format!("arcshell_mcp_stage0_{}", Uuid::new_v4()));
        let core = Arc::new(ArcShellCore::new(dir.clone()).unwrap());
        let saved_host = core
            .storage
            .upsert_host(HostInput {
                id: None,
                name: "Dev Web".into(),
                group: "Dev".into(),
                host: "10.0.2.10".into(),
                port: 22,
                username: "deploy".into(),
                auth_type: AuthType::Password,
                password: Some("devpass".into()),
                private_key_path: None,
                private_key_pem: None,
                passphrase: None,
                jump_host_id: None,
                color_tag: None,
                tags: Some(vec!["dev".into()]),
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

        // 1. Without UI approval callback (headless), default Ask policy denies ssh_exec
        let headless = McpEngine::new(core.clone(), None, None, None);
        let _ = headless
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": { "clientInfo": { "name": "cursor", "version": "0.49" } }
            }))
            .await;

        let denied = headless
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "ssh_exec",
                    "arguments": { "host_id": saved_host.id, "command": "uptime" }
                }
            }))
            .await
            .unwrap();
        assert_eq!(denied["result"]["isError"], true);
        assert!(denied["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("interactive user approval"));

        // 2. With UI approval callback rejecting the prompt, error reports user rejection
        let (prompt_tx, mut prompt_rx) = tokio::sync::mpsc::unbounded_channel();
        let interactive = Arc::new(
            McpEngine::new(core.clone(), None, None, None).with_approval_callback(Some(Arc::new(
                move |evt| {
                    let _ = prompt_tx.send(evt);
                },
            ))),
        );
        let _ = interactive
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "initialize",
                "params": { "clientInfo": { "name": "claude-desktop", "version": "1.2" } }
            }))
            .await;

        let eng_clone = interactive.clone();
        let host_id = saved_host.id.clone();
        let call_task = tokio::spawn(async move {
            eng_clone
                .handle_jsonrpc(json!({
                    "jsonrpc": "2.0",
                    "id": 4,
                    "method": "tools/call",
                    "params": {
                        "name": "ssh_exec",
                        "arguments": { "host_id": host_id, "command": "rm -rf /" }
                    }
                }))
                .await
                .unwrap()
        });

        let evt = tokio::time::timeout(Duration::from_secs(3), prompt_rx.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(evt.client_name, "claude-desktop 1.2");
        assert_eq!(evt.risk_level, McpRiskLevel::Critical);
        assert!(!evt.allow_remember_pattern);
        assert!(!evt.allow_host_30m);
        assert!(interactive
            .resolve_approval(&evt.prompt_id, McpApprovalScope::Deny)
            .await);

        let rejected = call_task.await.unwrap();
        assert_eq!(rejected["result"]["isError"], true);
        assert!(rejected["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("rejected by user"));

        // 3. Audit log persisted to disk with valid SHA-256 hash chain & clientInfo
        let chain = interactive.verify_audit_chain().await;
        assert!(chain.valid);
        assert_eq!(chain.count, 2);
        let logs = interactive.get_audit_log().await;
        assert_eq!(logs.len(), 2);
        assert_eq!(logs[0].client_name, "cursor 0.49");
        assert_eq!(logs[1].client_name, "claude-desktop 1.2");
        assert_eq!(logs[1].risk_level, "critical");

        let _ = std::fs::remove_dir_all(dir);
    }
}
