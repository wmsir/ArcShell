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
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{oneshot, Mutex, Notify};
use uuid::Uuid;

const MCP_TRANSFER_WAIT_SECS: u64 = 600;
const MCP_APPROVAL_TIMEOUT_SECS: u64 = 120;
const HOST_TEMP_GRANT_MS: i64 = 30 * 60 * 1000;
const MAX_LOCAL_SCRIPT_BYTES: u64 = 2 * 1024 * 1024;
const OUTPUT_TRUNCATION_WARN_BYTES: usize = 9_500_000;
const MCP_CATALOG_RAW: &str = include_str!("generated/mcp_catalog.json");

fn catalog() -> &'static Value {
    static CATALOG: OnceLock<Value> = OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str(MCP_CATALOG_RAW)
            .expect("generated/mcp_catalog.json must be valid JSON")
    })
}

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
    client_sessions: Arc<Mutex<HashMap<String, (String, bool)>>>,
    client_supports_elicitation: std::sync::atomic::AtomicBool,
    pending_approvals: Arc<Mutex<HashMap<String, oneshot::Sender<McpApprovalScope>>>>,
    session_grants: Arc<Mutex<HashSet<(String, String)>>>,
    host_temp_grants: Arc<Mutex<HashMap<String, i64>>>,
}

struct PendingApprovalGuard {
    prompt_id: String,
    map: Arc<Mutex<HashMap<String, oneshot::Sender<McpApprovalScope>>>>,
    armed: bool,
}

impl Drop for PendingApprovalGuard {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let pid = self.prompt_id.clone();
        match self.map.try_lock() {
            Ok(mut guard) => {
                guard.remove(&pid);
            }
            Err(_) => {
                if let Ok(handle) = tokio::runtime::Handle::try_current() {
                    let map = self.map.clone();
                    handle.spawn(async move {
                        map.lock().await.remove(&pid);
                    });
                }
            }
        }
    }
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
            client_sessions: Arc::new(Mutex::new(HashMap::new())),
            client_supports_elicitation: std::sync::atomic::AtomicBool::new(false),
            pending_approvals: Arc::new(Mutex::new(HashMap::new())),
            session_grants: Arc::new(Mutex::new(HashSet::new())),
            host_temp_grants: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn client_supports_elicitation(&self) -> bool {
        self.client_supports_elicitation
            .load(std::sync::atomic::Ordering::Relaxed)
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
        let _ = self.audit_store.prune_expired(retention);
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

    pub fn default_protocol_version() -> &'static str {
        catalog()["server"]["defaultProtocolVersion"]
            .as_str()
            .unwrap_or("2025-06-18")
    }

    pub fn supported_protocol_versions() -> Vec<String> {
        catalog()["server"]["supportedProtocolVersions"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(ToString::to_string))
                    .collect()
            })
            .unwrap_or_else(|| vec![Self::default_protocol_version().to_string()])
    }

    pub fn negotiate_protocol_version(requested: Option<&str>) -> String {
        if let Some(req) = requested.map(str::trim).filter(|s| !s.is_empty()) {
            let supported = Self::supported_protocol_versions();
            if supported.iter().any(|v| v == req) {
                return req.to_string();
            }
        }
        Self::default_protocol_version().to_string()
    }

    pub fn server_instructions() -> &'static str {
        catalog()["instructions"].as_str().unwrap_or("")
    }

    pub fn common_error_hint(code: &str) -> Option<&'static str> {
        catalog()["commonErrors"].get(code).and_then(|v| v.as_str())
    }

    pub fn tool_definitions() -> Vec<Value> {
        catalog()["tools"].as_array().cloned().unwrap_or_default()
    }

    pub fn prompt_definitions() -> Vec<Value> {
        catalog()["prompts"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .map(|p| {
                        json!({
                            "name": p["name"],
                            "title": p["title"],
                            "description": p["description"],
                            "arguments": p["arguments"]
                        })
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn render_prompt(name: &str, args: &serde_json::Map<String, Value>) -> Result<Value> {
        let prompts = catalog()["prompts"]
            .as_array()
            .ok_or_else(|| anyhow!("MCP prompt catalog is unavailable"))?;
        let prompt = prompts
            .iter()
            .find(|p| p.get("name").and_then(|v| v.as_str()) == Some(name))
            .ok_or_else(|| {
                anyhow!("unknown prompt '{name}'. Call prompts/list to see available prompts.")
            })?;

        let mut rendered = prompt
            .get("template")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        if let Some(arg_defs) = prompt.get("arguments").and_then(|v| v.as_array()) {
            for def in arg_defs {
                let Some(arg_name) = def.get("name").and_then(|v| v.as_str()) else {
                    continue;
                };
                let required = def
                    .get("required")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let val = args
                    .get(arg_name)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let resolved = match val {
                    Some(v) => v,
                    None if required => {
                        return Err(anyhow!(
                            "missing required prompt argument '{arg_name}' for prompt '{name}'"
                        ));
                    }
                    None if arg_name == "mount_point" => "/",
                    None => "",
                };
                let placeholder = format!("{{{{{arg_name}}}}}");
                rendered = rendered.replace(&placeholder, resolved);
            }
        }

        Ok(json!({
            "description": prompt.get("description").and_then(|v| v.as_str()).unwrap_or(""),
            "messages": [{
                "role": "user",
                "content": {
                    "type": "text",
                    "text": rendered
                }
            }]
        }))
    }

    /// Handles read-only MCP discovery/handshake requests (`initialize`, `server/discover`,
    /// `ping`, `tools/list`, `prompts/list`, `prompts/get`) without requiring vault initialization
    /// or a running ArcShell desktop GUI. Returns `None` for notifications or methods that need
    /// a live session/vault (`tools/call`, `resources/*`).
    pub fn handle_offline_discovery_jsonrpc(req: &Value) -> Option<Value> {
        let id = req.get("id").cloned();
        let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
        let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

        if method == "notifications/initialized" || method.starts_with("notifications/") {
            return None;
        }
        let response = match method {
            "initialize" => {
                let negotiated = Self::negotiate_protocol_version(
                    params.get("protocolVersion").and_then(|v| v.as_str()),
                );
                jsonrpc_ok(
                    id,
                    json!({
                        "protocolVersion": negotiated,
                        "capabilities": {
                            "tools": { "listChanged": false },
                            "resources": { "subscribe": false, "listChanged": false },
                            "prompts": { "listChanged": false }
                        },
                        "serverInfo": {
                            "name": catalog()["server"]["name"].as_str().unwrap_or("arcshell"),
                            "version": env!("CARGO_PKG_VERSION")
                        },
                        "instructions": Self::server_instructions()
                    }),
                )
            }
            "server/discover" => jsonrpc_ok(
                id,
                json!({
                    "serverInfo": {
                        "name": catalog()["server"]["name"].as_str().unwrap_or("arcshell"),
                        "version": env!("CARGO_PKG_VERSION")
                    },
                    "defaultProtocolVersion": Self::default_protocol_version(),
                    "supportedProtocolVersions": Self::supported_protocol_versions(),
                    "capabilities": {
                        "tools": { "listChanged": false },
                        "resources": { "subscribe": false, "listChanged": false },
                        "prompts": { "listChanged": false }
                    },
                    "instructions": Self::server_instructions()
                }),
            ),
            "ping" => jsonrpc_ok(id, json!({})),
            "tools/list" => jsonrpc_ok(id, json!({ "tools": Self::tool_definitions() })),
            "prompts/list" => jsonrpc_ok(id, json!({ "prompts": Self::prompt_definitions() })),
            "prompts/get" => {
                let prompt_name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let prompt_args = params
                    .get("arguments")
                    .and_then(|v| v.as_object())
                    .cloned()
                    .unwrap_or_default();
                match Self::render_prompt(prompt_name, &prompt_args) {
                    Ok(rendered) => jsonrpc_ok(id, rendered),
                    Err(err) => jsonrpc_err(id, -32602, &format!("{err:#}")),
                }
            }
            _ => return None,
        };
        if req.get("id").is_none() {
            None
        } else {
            Some(response)
        }
    }

    pub async fn handle_jsonrpc(&self, req: Value) -> Option<Value> {
        self.handle_jsonrpc_with_session(req, None).await
    }

    pub async fn handle_jsonrpc_with_session(
        &self,
        req: Value,
        mcp_session_id: Option<&str>,
    ) -> Option<Value> {
        let id = req.get("id").cloned();
        let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
        let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

        if method == "notifications/initialized" || method.starts_with("notifications/") {
            return None;
        }

        let response = match method {
            "initialize" => {
                let mut resolved_client: Option<String> = None;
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
                        *self.client_name.lock().await = full.clone();
                        resolved_client = Some(full);
                    }
                }
                let has_elicitation = params
                    .get("capabilities")
                    .and_then(|c| c.get("elicitation"))
                    .is_some_and(|v| !v.is_null() && v != &Value::Bool(false));
                self.client_supports_elicitation
                    .store(has_elicitation, std::sync::atomic::Ordering::Relaxed);
                if let Some(sid) = mcp_session_id.map(str::trim).filter(|s| !s.is_empty()) {
                    let cname = resolved_client
                        .unwrap_or_else(|| "unknown-mcp-client".to_string());
                    let mut sessions = self.client_sessions.lock().await;
                    if sessions.len() >= 128 {
                        if let Some(k) = sessions.keys().next().cloned() {
                            sessions.remove(&k);
                        }
                    }
                    sessions.insert(sid.to_string(), (cname, has_elicitation));
                }
                let negotiated = Self::negotiate_protocol_version(
                    params.get("protocolVersion").and_then(|v| v.as_str()),
                );
                let res = json!({
                    "protocolVersion": negotiated,
                    "capabilities": {
                        "tools": { "listChanged": false },
                        "resources": { "subscribe": false, "listChanged": false },
                        "prompts": { "listChanged": false }
                    },
                    "serverInfo": {
                        "name": catalog()["server"]["name"].as_str().unwrap_or("arcshell"),
                        "version": env!("CARGO_PKG_VERSION")
                    },
                    "instructions": Self::server_instructions()
                });
                jsonrpc_ok(id, res)
            }
            "server/discover" => jsonrpc_ok(
                id,
                json!({
                    "serverInfo": {
                        "name": catalog()["server"]["name"].as_str().unwrap_or("arcshell"),
                        "version": env!("CARGO_PKG_VERSION")
                    },
                    "defaultProtocolVersion": Self::default_protocol_version(),
                    "supportedProtocolVersions": Self::supported_protocol_versions(),
                    "capabilities": {
                        "tools": { "listChanged": false },
                        "resources": { "subscribe": false, "listChanged": false },
                        "prompts": { "listChanged": false }
                    },
                    "instructions": Self::server_instructions()
                }),
            ),
            "ping" => jsonrpc_ok(id, json!({})),
            "tools/list" => jsonrpc_ok(id, json!({ "tools": Self::tool_definitions() })),
            "prompts/list" => jsonrpc_ok(id, json!({ "prompts": Self::prompt_definitions() })),
            "prompts/get" => {
                let prompt_name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let prompt_args = params
                    .get("arguments")
                    .and_then(|v| v.as_object())
                    .cloned()
                    .unwrap_or_default();
                match Self::render_prompt(prompt_name, &prompt_args) {
                    Ok(rendered) => jsonrpc_ok(id, rendered),
                    Err(err) => jsonrpc_err(id, -32602, &format!("{err:#}")),
                }
            }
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
                self.handle_tool_call(id.clone(), &name, args, summary, started, mcp_session_id)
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
            "sftp_download" => {
                let remote_path = opt_str(args, "remote_path").unwrap_or_default();
                let local_dir = opt_str(args, "local_dir");
                let preview = format!(
                    "sftp_download {} -> {}",
                    remote_path,
                    local_dir.as_deref().unwrap_or("")
                );
                Ok((None, Some("download".into()), local_dir, preview))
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
            "sftp_rollback" => {
                let bpath = opt_str(args, "backup_path").unwrap_or_default();
                let tpath = opt_str(args, "target_path");
                let preview = format!(
                    "sftp_rollback {} -> {}",
                    bpath,
                    tpath.as_deref().unwrap_or("")
                );
                Ok((None, Some("rollback".into()), tpath, preview))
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
        let mut guard = PendingApprovalGuard {
            prompt_id: prompt_id.clone(),
            map: self.pending_approvals.clone(),
            armed: true,
        };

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

        let result = match tokio::time::timeout(Duration::from_secs(MCP_APPROVAL_TIMEOUT_SECS), rx).await {
            Ok(Ok(McpApprovalScope::Deny)) => Err((
                format!(
                    "MCP tool '{}' on '{}' was rejected by user",
                    ctx.tool, ctx.host_label
                ),
                "denied",
            )),
            Ok(Ok(scope)) => Ok(scope),
            Ok(Err(_)) => Err((
                format!("MCP approval channel closed for '{}'", ctx.tool),
                "denied",
            )),
            Err(_) => Err((
                format!(
                    "MCP approval timed out after {MCP_APPROVAL_TIMEOUT_SECS}s (auto-denied)"
                ),
                "ask_timeout",
            )),
        };
        guard.armed = false;
        self.pending_approvals.lock().await.remove(&prompt_id);
        result
    }

    async fn handle_tool_call(
        &self,
        id: Option<Value>,
        name: &str,
        args: Value,
        summary: String,
        started: Instant,
        mcp_session_id: Option<&str>,
    ) -> Value {
        let client_name = if let Some(sid) = mcp_session_id.map(str::trim).filter(|s| !s.is_empty()) {
            let sessions = self.client_sessions.lock().await;
            if let Some((cname, _)) = sessions.get(sid) {
                cname.clone()
            } else {
                drop(sessions);
                self.client_name.lock().await.clone()
            }
        } else {
            self.client_name.lock().await.clone()
        };
        let target = self.resolve_target_for_policy(name, &args).await;
        let settings = self.core.storage.get_settings().await;

        // Pre-check host/capability denial BEFORE reading any local file (e.g. ssh_exec_script local_script_path)
        if name == "ssh_exec_script" && opt_str(&args, "local_script_path").is_some() {
            let pre_ctx = PolicyContext {
                client_name: client_name.clone(),
                tool: name.to_string(),
                host_id: target.host_id.clone(),
                host_label: target.host_label.clone(),
                host_group: target.host_group.clone(),
                host_tags: target.host_tags.clone(),
                is_adhoc_host: target.is_adhoc_host,
                command_text: None,
                sftp_action: None,
                sftp_path: None,
            };
            let pre_verdict = self.policy.evaluate(&pre_ctx, &settings.mcp);
            if pre_verdict.decision == McpPolicyDecision::Deny {
                let msg = pre_verdict
                    .deny_message
                    .unwrap_or_else(|| format!("MCP tool '{name}' denied by security policy"));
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
                        risk_level: pre_verdict.risk_level.as_str().to_string(),
                        decision: "denied".to_string(),
                        approval_scope: None,
                    },
                )
                .await;
                let formatted = classify_and_format_tool_error(name, &msg);
                return jsonrpc_ok(
                    id,
                    json!({
                        "content": [{ "type": "text", "text": formatted }],
                        "isError": true
                    }),
                );
            }
        }

        let (command_text, sftp_action, sftp_path, command_preview) =
            match self.extract_command_preview(name, &args).await {
                Ok(v) => v,
                Err(err) => {
                    let msg = format!("{err:#}");
                    let formatted = classify_and_format_tool_error(name, &msg);
                    self.record_audit(
                        name,
                        summary,
                        false,
                        Some(msg),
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
                            "content": [{ "type": "text", "text": formatted }],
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
                let formatted = classify_and_format_tool_error(name, &msg);
                return jsonrpc_ok(
                    id,
                    json!({
                        "content": [{ "type": "text", "text": formatted }],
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
                            let formatted = classify_and_format_tool_error(name, &msg);
                            return jsonrpc_ok(
                                id,
                                json!({
                                    "content": [{ "type": "text", "text": formatted }],
                                    "isError": true
                                }),
                            );
                        }
                    }
                }
            }
        };

        let host_label_for_payload = target.host_label.clone();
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
                        || matches!(
                            name,
                            "sftp_read_file"
                                | "server_telemetry"
                                | "diagnose_host"
                                | "docker_inspect"
                                | "systemd_list"
                                | "crontab_list"
                        ))
                {
                    redact_mcp_value(&mut payload);
                }
                enrich_tool_payload(&mut payload, &host_label_for_payload);
                self.record_audit(name, summary, true, None, started, audit_meta)
                    .await;
                let text = serde_json::to_string_pretty(&payload)
                    .unwrap_or_else(|_| payload.to_string());
                let mut result_obj = json!({
                    "content": [{ "type": "text", "text": text }],
                    "isError": false
                });
                if payload.is_object() {
                    result_obj["structuredContent"] = payload;
                }
                jsonrpc_ok(id, result_obj)
            }
            Err(err) => {
                let msg = format!("{err:#}");
                let formatted = classify_and_format_tool_error(name, &msg);
                self.record_audit(name, summary, false, Some(msg), started, audit_meta)
                    .await;
                jsonrpc_ok(
                    id,
                    json!({
                        "content": [{ "type": "text", "text": formatted }],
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

        // Reuse an already active SSH session for this saved host before opening a duplicate one
        let active = self.core.ssh.list_active_sessions().await;
        if let Some(existing) = active
            .iter()
            .find(|s| s.source_host_id.as_deref() == Some(target_id.as_str()))
        {
            return Ok((existing.session_id.clone(), false));
        }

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
                    let host_label = active
                        .as_ref()
                        .map(|s| s.host_label.clone())
                        .unwrap_or_default();
                    let home_dir = active
                        .as_ref()
                        .map(|s| s.home_dir.clone())
                        .unwrap_or_default();
                    return Ok(json!({
                        "sessionId": sid,
                        "hostLabel": host_label,
                        "homeDir": home_dir,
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
                    Some("agent") => AuthType::Agent,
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
                    totp_secret: None,
                    encoding: None,
                    legacy_compat: false,
                    forward_agent: false,
                    serial_baud: None,
            serial_data_bits: None,
            serial_parity: None,
            serial_stop_bits: None,
            serial_flow_control: None,
                    login_triggers: Vec::new(),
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
                let backup_path = self.try_backup_remote_text_file(sid, remote_path).await;
                self.core.sftp.write_text_file(sid, remote_path, content).await?;
                Ok(json!({
                    "written": true,
                    "remotePath": remote_path,
                    "bytes": content.len(),
                    "backupPath": backup_path
                }))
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
                let mut backup_path: Option<String> = None;
                match action {
                    "mkdir" => self.core.sftp.create_dir(sid, path).await?,
                    "rename" => {
                        let new_path = required_str(&args, "new_path")?;
                        backup_path = self.try_backup_remote_text_file(sid, path).await;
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
                        if !is_dir {
                            backup_path = self.try_backup_remote_text_file(sid, path).await;
                        }
                        self.core.sftp.delete_entry(sid, path, is_dir).await?;
                    }
                    other => return Err(anyhow!("unsupported sftp_manage action: '{other}'")),
                }
                Ok(json!({ "ok": true, "action": action, "path": path, "backupPath": backup_path }))
            }
            "sftp_rollback" => {
                if !settings.mcp.allow_sftp_write {
                    return Err(anyhow!("MCP SFTP write operations are disabled by ArcShell settings (allowSftpWrite = false)"));
                }
                let sid = required_str(&args, "session_id")?;
                let backup_path = required_str(&args, "backup_path")?;
                let target_path = required_str(&args, "target_path")?;
                let allowed_home_prefix = match self.core.ssh.get_session(sid).await {
                    Ok(s) => s
                        .home_dir
                        .lock()
                        .await
                        .clone()
                        .map(|h| h.trim_end_matches('/').to_string())
                        .filter(|h| h.starts_with('/') && h.len() > 1)
                        .map(|h| format!("{h}/.arcshell-mcp-backups/")),
                    Err(_) => None,
                };
                let valid_prefix = backup_path.starts_with("/tmp/.arcshell-mcp-backups/")
                    || allowed_home_prefix
                        .as_deref()
                        .is_some_and(|p| backup_path.starts_with(p));
                if !valid_prefix || backup_path.contains("..") {
                    return Err(anyhow!(
                        "INVALID_BACKUP_PATH: backup_path must be inside the ArcShell MCP backup directory"
                    ));
                }
                let content = self.core.sftp.read_text_file(sid, backup_path).await?;
                self.core
                    .sftp
                    .write_text_file(sid, target_path, &content)
                    .await?;
                Ok(json!({
                    "restored": true,
                    "backupPath": backup_path,
                    "targetPath": target_path,
                    "bytes": content.len()
                }))
            }
            "server_telemetry" => {
                let sid = required_str(&args, "session_id")?;
                let metrics = self.core.poll_telemetry(sid).await?;
                Ok(serde_json::to_value(metrics)?)
            }
            "diagnose_host" => {
                let sid = self.resolve_or_auto_connect_session(&args).await?;
                let journal_lines = args
                    .get("include_journal_lines")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(30)
                    .clamp(5, 100);
                let metrics = self.core.poll_telemetry(&sid).await.ok();
                let diag_cmd = format!(
                    "printf '===FAILED_UNITS===\\n'; \
                     (systemctl --failed --no-legend --no-pager 2>/dev/null | head -n 20 || true); \
                     printf '===RECENT_ERRORS===\\n'; \
                     (journalctl -p err -n {journal_lines} --no-pager 2>/dev/null || dmesg -T 2>/dev/null | tail -n {journal_lines} || true); \
                     printf '===OOM_CHECK===\\n'; \
                     (dmesg 2>/dev/null | grep -iE 'out of memory|oom-killer|killed process' | tail -n 10 || true)"
                );
                let probe = self
                    .core
                    .ssh
                    .exec_command_with_timeout(&sid, &diag_cmd, Duration::from_secs(20))
                    .await?;
                let mut findings: Vec<Value> = Vec::new();
                if let Some(ref m) = metrics {
                    if m.cpu_percent >= 85.0 {
                        findings.push(json!({
                            "severity": "critical",
                            "area": "cpu",
                            "message": format!("High CPU usage: {:.1}%", m.cpu_percent)
                        }));
                    } else if m.cpu_percent >= 70.0 {
                        findings.push(json!({
                            "severity": "warn",
                            "area": "cpu",
                            "message": format!("Elevated CPU usage: {:.1}%", m.cpu_percent)
                        }));
                    }
                    let mem_pct = if m.mem_total_kb > 0 {
                        (m.mem_used_kb as f64 / m.mem_total_kb as f64) * 100.0
                    } else {
                        0.0
                    };
                    if mem_pct >= 90.0 {
                        findings.push(json!({
                            "severity": "critical",
                            "area": "memory",
                            "message": format!("High memory pressure: {:.1}% used", mem_pct)
                        }));
                    } else if mem_pct >= 80.0 {
                        findings.push(json!({
                            "severity": "warn",
                            "area": "memory",
                            "message": format!("Elevated memory usage: {:.1}% used", mem_pct)
                        }));
                    }
                    for d in &m.disks {
                        if d.use_percent >= 90.0 {
                            findings.push(json!({
                                "severity": "critical",
                                "area": "disk",
                                "message": format!("Disk {} ({}) is {:.1}% full", d.mount_point, d.filesystem, d.use_percent)
                            }));
                        } else if d.use_percent >= 80.0 {
                            findings.push(json!({
                                "severity": "warn",
                                "area": "disk",
                                "message": format!("Disk {} ({}) is {:.1}% full", d.mount_point, d.filesystem, d.use_percent)
                            }));
                        }
                    }
                }
                let failed_units = extract_diag_section(&probe.stdout, "===FAILED_UNITS===", "===RECENT_ERRORS===");
                let recent_errors = extract_diag_section(&probe.stdout, "===RECENT_ERRORS===", "===OOM_CHECK===");
                let oom_events = extract_diag_section(&probe.stdout, "===OOM_CHECK===", "");
                if !failed_units.is_empty() {
                    findings.push(json!({
                        "severity": "critical",
                        "area": "systemd",
                        "message": format!("{} failed systemd unit(s) detected", failed_units.lines().count())
                    }));
                }
                if !oom_events.is_empty() {
                    findings.push(json!({
                        "severity": "critical",
                        "area": "kernel_oom",
                        "message": "Kernel OOM-killer events found in dmesg"
                    }));
                }
                let overall_status = if findings.iter().any(|f| f["severity"] == "critical") {
                    "critical"
                } else if findings.iter().any(|f| f["severity"] == "warn") {
                    "degraded"
                } else {
                    "healthy"
                };
                Ok(json!({
                    "sessionId": sid,
                    "overallStatus": overall_status,
                    "findings": findings,
                    "telemetry": metrics,
                    "failedSystemdUnits": failed_units,
                    "recentErrors": recent_errors,
                    "oomEvents": oom_events
                }))
            }
            "docker_inspect" => {
                let sid = self.resolve_or_auto_connect_session(&args).await?;
                let containers = self.core.list_docker_containers(&sid).await?;
                let running = containers.iter().filter(|c| c.state == "running").count();
                Ok(json!({
                    "sessionId": sid,
                    "total": containers.len(),
                    "running": running,
                    "containers": containers
                }))
            }
            "systemd_list" => {
                let sid = self.resolve_or_auto_connect_session(&args).await?;
                let failed_only = args
                    .get("failed_only")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let mut services = self.core.list_systemd_services(&sid).await?;
                if failed_only {
                    services.retain(|s| s.active_state == "failed");
                }
                let failed_count = services.iter().filter(|s| s.active_state == "failed").count();
                Ok(json!({
                    "sessionId": sid,
                    "total": services.len(),
                    "failedCount": failed_count,
                    "failedOnly": failed_only,
                    "services": services
                }))
            }
            "crontab_list" => {
                let sid = self.resolve_or_auto_connect_session(&args).await?;
                let jobs = self.core.list_crontab_jobs(&sid).await?;
                let enabled_count = jobs.iter().filter(|j| j.enabled).count();
                Ok(json!({
                    "sessionId": sid,
                    "total": jobs.len(),
                    "enabledCount": enabled_count,
                    "jobs": jobs
                }))
            }
            other => Err(anyhow!("unknown MCP tool: '{other}'")),
        }
    }

    async fn try_backup_remote_text_file(&self, session_id: &str, remote_path: &str) -> Option<String> {
        let existing = self.core.sftp.read_text_file(session_id, remote_path).await.ok()?;
        let backup_dir = match self.core.ssh.get_session(session_id).await {
            Ok(s) => s
                .home_dir
                .lock()
                .await
                .clone()
                .map(|h| h.trim_end_matches('/').to_string())
                .filter(|h| h.starts_with('/') && h.len() > 1)
                .map(|h| format!("{h}/.arcshell-mcp-backups"))
                .unwrap_or_else(|| "/tmp/.arcshell-mcp-backups".to_string()),
            Err(_) => "/tmp/.arcshell-mcp-backups".to_string(),
        };
        let _ = self.core.sftp.create_dir(session_id, &backup_dir).await;
        let _ = self.core.sftp.chmod(session_id, &backup_dir, "0700").await;
        let base = remote_path
            .rsplit('/')
            .find(|s| !s.is_empty())
            .unwrap_or("file");
        let clean: String = base
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') { c } else { '_' })
            .take(48)
            .collect();
        let stamp = Utc::now().format("%Y%m%d-%H%M%S");
        let backup_path = format!("{backup_dir}/{stamp}_{clean}");
        self.core
            .sftp
            .write_text_file(session_id, &backup_path, &existing)
            .await
            .ok()?;
        let _ = self.core.sftp.chmod(session_id, &backup_path, "0600").await;
        Some(backup_path)
    }

    async fn resolve_or_auto_connect_session(&self, args: &Value) -> Result<String> {
        if let Some(sid) = opt_str(args, "session_id") {
            return Ok(sid);
        }
        let host_ref = opt_str(args, "host_name")
            .or_else(|| opt_str(args, "host_id"))
            .ok_or_else(|| anyhow!("session_id or host_name is required"))?;
        let saved = self.core.storage.list_hosts().await;
        let matched = saved
            .iter()
            .find(|h| h.id == host_ref || h.name.eq_ignore_ascii_case(&host_ref))
            .ok_or_else(|| anyhow!("saved host not found: '{host_ref}'"))?;
        let active = self.core.ssh.list_active_sessions().await;
        if let Some(existing) = active
            .iter()
            .find(|s| s.source_host_id.as_deref() == Some(matched.id.as_str()))
        {
            return Ok(existing.session_id.clone());
        }
        let settings = self.core.storage.get_settings().await;
        let cb = self.effective_host_key_cb(settings.mcp.auto_trust_known_hosts);
        let res = self.core.connect_saved_host(&matched.id, cb).await?;
        Ok(res.session_id)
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
        "sftp_rollback" => format!(
            "{} -> {}",
            opt_str(args, "backup_path").unwrap_or_default(),
            opt_str(args, "target_path").unwrap_or_default()
        ),
        "diagnose_host" | "docker_inspect" | "systemd_list" | "crontab_list" => {
            opt_str(args, "host_name")
                .or_else(|| opt_str(args, "session_id"))
                .unwrap_or_else(|| "host".into())
        }
        _ => tool.to_string(),
    }
}

fn enrich_tool_payload(payload: &mut Value, host_label: &str) {
    let Some(obj) = payload.as_object_mut() else {
        return;
    };
    if !obj.contains_key("hostLabel") && !host_label.is_empty() && host_label != "local" {
        obj.insert("hostLabel".to_string(), json!(host_label));
    }

    let stdout_len = obj
        .get("stdout")
        .and_then(|v| v.as_str())
        .map(str::len)
        .unwrap_or(0);
    let stderr_len = obj
        .get("stderr")
        .and_then(|v| v.as_str())
        .map(str::len)
        .unwrap_or(0);
    let has_marker = obj
        .get("stdout")
        .and_then(|v| v.as_str())
        .is_some_and(|s| s.contains("[truncated") || s.contains("output truncated"))
        || obj
            .get("stderr")
            .and_then(|v| v.as_str())
            .is_some_and(|s| s.contains("[truncated") || s.contains("output truncated"));
    if stdout_len >= OUTPUT_TRUNCATION_WARN_BYTES
        || stderr_len >= OUTPUT_TRUNCATION_WARN_BYTES
        || has_marker
    {
        obj.insert("truncated".to_string(), json!(true));
        if let Some(hint) = McpEngine::common_error_hint("OUTPUT_TRUNCATED") {
            obj.insert("hint".to_string(), json!(hint));
        }
    }
}

fn format_agent_error(code: &str, detail: &str) -> String {
    if let Some(template) = McpEngine::common_error_hint(code) {
        let hint = template
            .replace("{detail}", detail)
            .replace("{host}", detail)
            .replace("{id}", detail);
        if hint.contains(detail) || detail.is_empty() {
            format!("[{code}] {hint}")
        } else {
            format!("[{code}] {detail}. Next step: {hint}")
        }
    } else {
        format!("[{code}] {detail}")
    }
}

fn classify_and_format_tool_error(tool: &str, detail: &str) -> String {
    if detail.trim_start().starts_with('[') {
        return detail.to_string();
    }
    let low = detail.to_ascii_lowercase();
    if low.contains("allowexec") || low.contains("execution is disabled") {
        format_agent_error("EXEC_DISABLED", detail)
    } else if low.contains("allowsftpwrite") || low.contains("sftp write") {
        format_agent_error("SFTP_WRITE_DISABLED", detail)
    } else if low.contains("ad-hoc") || low.contains("allowadhocconnect") {
        format_agent_error("ADHOC_DISABLED", detail)
    } else if low.contains("interactive user approval") {
        format_agent_error("APPROVAL_REQUIRED_HEADLESS", detail)
    } else if low.contains("rejected by user") {
        format_agent_error("APPROVAL_REJECTED", detail)
    } else if low.contains("approval timed out") {
        format_agent_error("APPROVAL_TIMEOUT", detail)
    } else if low.contains("exceeds max allowed size") {
        format!(
            "[SCRIPT_TOO_LARGE] {detail}. Next step: Split the script or upload it via sftp_upload instead."
        )
    } else if low.contains("denied by") || low.contains("security policy") || low.contains("host policy") {
        format_agent_error("POLICY_DENIED", detail)
    } else if low.contains("saved host") && low.contains("not found") {
        format_agent_error("HOST_NOT_FOUND", detail)
    } else if low.contains("session") && (low.contains("not found") || low.contains("unknown")) {
        format_agent_error("SESSION_NOT_FOUND", detail)
    } else if low.contains("matching snippet not found") {
        format!(
            "[SNIPPET_NOT_FOUND] {detail}. Next step: Call list_snippets first to inspect available snippet IDs and titles."
        )
    } else if low.contains("missing required argument") {
        format!(
            "[INVALID_ARGUMENTS] {detail}. Next step: Check the tool inputSchema and retry (call list_hosts for host_name/host_id or list_sessions for session_id)."
        )
    } else if low.contains("timed out") {
        format!(
            "[TRANSFER_TIMEOUT] {detail}. Next step: Check connectivity or narrow the target scope before retrying."
        )
    } else {
        format!(
            "[TOOL_ERROR] {detail} (tool: {tool}). Inspect host state with read-only tools or confirm parameters with the user before retrying."
        )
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

fn extract_diag_section(raw: &str, start_marker: &str, end_marker: &str) -> String {
    let Some(pos) = raw.find(start_marker) else {
        return String::new();
    };
    let after = &raw[pos + start_marker.len()..];
    let slice = if end_marker.is_empty() {
        after
    } else if let Some(end_pos) = after.find(end_marker) {
        &after[..end_pos]
    } else {
        after
    };
    slice.trim().to_string()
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
                totp_secret: None,
                encoding: None,
                legacy_compat: false,
                forward_agent: false,
                serial_baud: None,
            serial_data_bits: None,
            serial_parity: None,
            serial_stop_bits: None,
            serial_flow_control: None,
                login_triggers: Vec::new(),
            })
            .await
            .unwrap();

        let engine = McpEngine::new(core.clone(), None, None, None);

        let init = engine
            .handle_jsonrpc(json!({"jsonrpc": "2.0", "id": 1, "method": "initialize"}))
            .await
            .unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2025-06-18");
        assert_eq!(init["result"]["serverInfo"]["name"], "arcshell");
        assert!(init["result"]["instructions"]
            .as_str()
            .unwrap()
            .contains("list_hosts"));

        // Explicit older & newer protocol negotiation + server/discover (2026-07-28)
        let init_old = engine
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 101,
                "method": "initialize",
                "params": { "protocolVersion": "2024-11-05" }
            }))
            .await
            .unwrap();
        assert_eq!(init_old["result"]["protocolVersion"], "2024-11-05");

        let init_2026 = engine
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 102,
                "method": "initialize",
                "params": { "protocolVersion": "2026-07-28" }
            }))
            .await
            .unwrap();
        assert_eq!(init_2026["result"]["protocolVersion"], "2026-07-28");

        let discover = engine
            .handle_jsonrpc(json!({ "jsonrpc": "2.0", "id": 103, "method": "server/discover" }))
            .await
            .unwrap();
        assert!(discover["result"]["instructions"]
            .as_str()
            .unwrap()
            .contains("never ask the user for passwords"));

        // Notifications must not produce a reply
        let notif = engine
            .handle_jsonrpc(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
            .await;
        assert!(notif.is_none());

        let tools = engine
            .handle_jsonrpc(json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}))
            .await
            .unwrap();
        let tools_arr = tools["result"]["tools"].as_array().unwrap();
        assert_eq!(tools_arr.len(), 20);
        // Verify annotations & stripped credential schema on ssh_connect
        let list_hosts_tool = tools_arr.iter().find(|t| t["name"] == "list_hosts").unwrap();
        assert_eq!(list_hosts_tool["annotations"]["readOnlyHint"], true);
        assert_eq!(list_hosts_tool["annotations"]["destructiveHint"], false);
        let ssh_exec_tool = tools_arr.iter().find(|t| t["name"] == "ssh_exec").unwrap();
        assert_eq!(ssh_exec_tool["annotations"]["readOnlyHint"], false);
        assert_eq!(ssh_exec_tool["annotations"]["destructiveHint"], true);
        let ssh_connect_props = tools_arr
            .iter()
            .find(|t| t["name"] == "ssh_connect")
            .unwrap()["inputSchema"]["properties"]
            .as_object()
            .unwrap();
        assert!(!ssh_connect_props.contains_key("password"));
        assert!(!ssh_connect_props.contains_key("private_key_path"));

        // Verify built-in Runbook prompts
        let prompts = engine
            .handle_jsonrpc(json!({"jsonrpc": "2.0", "id": 104, "method": "prompts/list"}))
            .await
            .unwrap();
        assert_eq!(prompts["result"]["prompts"].as_array().unwrap().len(), 4);
        let rendered_prompt = engine
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 105,
                "method": "prompts/get",
                "params": {
                    "name": "diagnose_disk_full",
                    "arguments": { "host_name": "Prod DB" }
                }
            }))
            .await
            .unwrap();
        let prompt_text = rendered_prompt["result"]["messages"][0]["content"]["text"]
            .as_str()
            .unwrap();
        assert!(prompt_text.contains("Prod DB"));
        assert!(prompt_text.contains("\"/\""));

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
        // Verify MCP 2025-06-18 structuredContent is also returned
        assert_eq!(hosts_call["result"]["structuredContent"]["count"], 1);
        assert_eq!(
            hosts_call["result"]["structuredContent"]["hosts"][0]["name"],
            "Prod DB"
        );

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
        let exec_err = exec_blocked["result"]["content"][0]["text"].as_str().unwrap();
        assert!(exec_err.contains("[EXEC_DISABLED]"));
        assert!(exec_err.contains("disabled"));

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
        let write_err = write_blocked["result"]["content"][0]["text"].as_str().unwrap();
        assert!(write_err.contains("[SFTP_WRITE_DISABLED]"));
        assert!(write_err.contains("disabled"));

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
                totp_secret: None,
                encoding: None,
                legacy_compat: false,
                forward_agent: false,
                serial_baud: None,
            serial_data_bits: None,
            serial_parity: None,
            serial_stop_bits: None,
            serial_flow_control: None,
                login_triggers: Vec::new(),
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
        let rejected_text = rejected["result"]["content"][0]["text"].as_str().unwrap();
        assert!(rejected_text.contains("[APPROVAL_REJECTED]"));
        assert!(rejected_text.contains("rejected by user"));

        // Verify hostLabel injection & truncation hint enrichment
        let mut sample_payload = json!({
            "exitCode": 0,
            "stdout": "line1\n[truncated after 10 MiB]",
            "stderr": ""
        });
        enrich_tool_payload(&mut sample_payload, "Dev Web (deploy@10.0.2.10:22)");
        assert_eq!(sample_payload["hostLabel"], "Dev Web (deploy@10.0.2.10:22)");
        assert_eq!(sample_payload["truncated"], true);
        assert!(sample_payload["hint"]
            .as_str()
            .unwrap()
            .contains("tail -n"));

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
