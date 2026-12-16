use crate::batch::BatchProgressCallback;
use crate::diagnostics::{
    self, build_diagnostics_report, logs_dir_for, DiagnosticsSummary,
};
use crate::mcp::{McpApprovalCallback, McpAuditCallback, McpEngine};
use crate::mcp_http::McpServerController;
use crate::models::{
    AiChatRequest, AppMeta, AppSettings, BatchExecRequest, ConfigBundleExportOptions,
    CreateTunnelRequest, CrontabJob, GenerateKeyRequest, HostInput, McpApprovalScope,
    QuickConnectRequest, Snippet,
};
use crate::sftp::ProgressCallback;
use crate::ssh::{
    AuthPromptCallback, HostKeyPromptCallback, TerminalCloseCallback, TerminalDataCallback,
};
use crate::storage::{
    list_local_dir_with_fallback, list_local_roots_with_extra, local_create_dir, local_delete,
    local_rename, render_ssh_config_for_ad_hoc, resolve_data_dir, save_text_atomic,
    strip_win_verbatim, APP_IDENTIFIER,
};
use crate::tunnel::TunnelUpdateCallback;
use crate::ArcShellCore;
use anyhow::Result;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use tokio::runtime::Runtime;

const MAX_CONTROL_QUEUE: usize = 4096;
const MAX_TERMINAL_CHUNKS: usize = 512;
const MAX_COALESCED_CHUNK_BYTES: usize = 65_536;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeEvent {
    #[serde(rename = "type")]
    pub event_type: String,
    pub payload: Value,
}

#[derive(Default)]
pub struct ClientQueue {
    pub control: VecDeque<BridgeEvent>,
    pub terminal_chunks: VecDeque<(String, Vec<u8>)>,
}

impl ClientQueue {
    pub fn push_control(&mut self, event: BridgeEvent) {
        if self.control.len() >= MAX_CONTROL_QUEUE {
            self.control.pop_front();
        }
        self.control.push_back(event);
    }

    pub fn push_terminal_data(&mut self, pane_id: &str, data: &[u8]) {
        if data.is_empty() {
            return;
        }
        if let Some((last_pane, last_bytes)) = self.terminal_chunks.back_mut() {
            if last_pane == pane_id && last_bytes.len() + data.len() <= MAX_COALESCED_CHUNK_BYTES {
                last_bytes.extend_from_slice(data);
                return;
            }
        }
        if self.terminal_chunks.len() >= MAX_TERMINAL_CHUNKS {
            self.terminal_chunks.pop_front();
        }
        self.terminal_chunks
            .push_back((pane_id.to_string(), data.to_vec()));
    }

    pub fn drain_events(&mut self) -> Vec<BridgeEvent> {
        let mut out = Vec::with_capacity(self.control.len() + self.terminal_chunks.len());
        while let Some(ev) = self.control.pop_front() {
            out.push(ev);
        }
        while let Some((pane_id, bytes)) = self.terminal_chunks.pop_front() {
            out.push(BridgeEvent {
                event_type: "terminal-data".to_string(),
                payload: json!({
                    "paneId": pane_id,
                    "dataB64": B64.encode(&bytes),
                }),
            });
        }
        out
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenShellArgs {
    session_id: String,
    pane_id: String,
    cols: u32,
    rows: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WriteShellArgs {
    pane_id: String,
    data: String,
    #[serde(default)]
    encoding: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResizeShellArgs {
    pane_id: String,
    cols: u32,
    rows: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SftpUploadArgs {
    session_id: String,
    local_paths: Vec<String>,
    remote_dir: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SftpDownloadArgs {
    session_id: String,
    remote_path: String,
    local_dir: String,
    is_dir: bool,
}

pub struct BridgeRuntime {
    pub rt: Runtime,
    pub core: Arc<ArcShellCore>,
    pub mcp: Arc<McpServerController>,
    pub data_dir: PathBuf,
    pub download_dir: PathBuf,
    pub exports_dir: PathBuf,
    pub cache_dir: PathBuf,
    clients: Arc<StdMutex<HashMap<String, ClientQueue>>>,
    pane_owners: Arc<StdMutex<HashMap<String, String>>>,
}

static GLOBAL_BRIDGE_RUNTIME: OnceLock<std::result::Result<BridgeRuntime, String>> = OnceLock::new();

fn push_control_to_clients(
    clients: &Arc<StdMutex<HashMap<String, ClientQueue>>>,
    target_client: Option<&str>,
    event_type: &str,
    payload: Value,
) {
    let ev = BridgeEvent {
        event_type: event_type.to_string(),
        payload,
    };
    if let Ok(mut map) = clients.lock() {
        if let Some(cid) = target_client {
            if let Some(q) = map.get_mut(cid) {
                q.push_control(ev);
            } else if let Some(main_q) = map.get_mut("main") {
                main_q.push_control(ev);
            } else {
                let mut q = ClientQueue::default();
                q.push_control(ev);
                map.insert("main".to_string(), q);
            }
        } else {
            if map.is_empty() {
                map.insert("main".to_string(), ClientQueue::default());
            }
            for q in map.values_mut() {
                q.push_control(ev.clone());
            }
        }
    }
}

fn push_terminal_to_owner(
    clients: &Arc<StdMutex<HashMap<String, ClientQueue>>>,
    pane_owners: &Arc<StdMutex<HashMap<String, String>>>,
    pane_id: &str,
    data: &[u8],
) {
    let owner = pane_owners
        .lock()
        .ok()
        .and_then(|owners| owners.get(pane_id).cloned());
    if let Ok(mut map) = clients.lock() {
        if let Some(cid) = owner {
            if let Some(q) = map.get_mut(&cid) {
                q.push_terminal_data(pane_id, data);
                return;
            }
        }
        if map.is_empty() {
            map.insert("main".to_string(), ClientQueue::default());
        }
        for q in map.values_mut() {
            q.push_terminal_data(pane_id, data);
        }
    }
}

fn sanitize_export_filename(raw: &str) -> String {
    let fname = Path::new(raw)
        .file_name()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .unwrap_or("");
    let cleaned: String = fname
        .chars()
        .map(|c| {
            if c == '\0' || c == '/' || c == '\\' {
                '_'
            } else {
                c
            }
        })
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "export.txt".to_string()
    } else {
        cleaned
    }
}

impl BridgeRuntime {
    pub fn new(data_dir: PathBuf, download_dir: PathBuf, cache_dir: PathBuf) -> Result<Self> {
        let rt = Runtime::new()?;
        let _ = fs::create_dir_all(&data_dir);
        let _ = fs::create_dir_all(&download_dir);
        let exports_dir = data_dir.join("exports");
        let _ = fs::create_dir_all(&exports_dir);
        let _ = fs::create_dir_all(&cache_dir);
        diagnostics::init(&data_dir, false);

        let core = Arc::new(ArcShellCore::new(data_dir.clone())?);
        let clients: Arc<StdMutex<HashMap<String, ClientQueue>>> =
            Arc::new(StdMutex::new(HashMap::new()));
        if let Ok(mut map) = clients.lock() {
            map.insert("main".to_string(), ClientQueue::default());
        }
        let pane_owners: Arc<StdMutex<HashMap<String, String>>> =
            Arc::new(StdMutex::new(HashMap::new()));

        let c_hk = clients.clone();
        let mcp_hk: HostKeyPromptCallback = Arc::new(move |evt| {
            push_control_to_clients(&c_hk, None, "host-key-verify", json!(evt));
        });
        let c_auth = clients.clone();
        let ssh_auth: AuthPromptCallback = Arc::new(move |evt| {
            push_control_to_clients(&c_auth, None, "ssh-auth-prompt", json!(evt));
        });
        core.ssh.set_auth_prompt_callback(ssh_auth);
        let c_tx = clients.clone();
        let mcp_tx: ProgressCallback = Arc::new(move |evt| {
            push_control_to_clients(&c_tx, None, "transfer-progress", json!(evt));
        });
        let c_audit = clients.clone();
        let mcp_audit: McpAuditCallback = Arc::new(move |entry| {
            push_control_to_clients(&c_audit, None, "mcp-audit", json!(entry));
        });
        let c_approve = clients.clone();
        let mcp_approve: McpApprovalCallback = Arc::new(move |evt| {
            push_control_to_clients(&c_approve, None, "mcp-approval-prompt", json!(evt));
        });

        let mcp_engine = Arc::new(
            McpEngine::new(
                core.clone(),
                Some(mcp_hk),
                Some(mcp_tx),
                Some(mcp_audit),
            )
            .with_approval_callback(Some(mcp_approve)),
        );
        let mcp = Arc::new(McpServerController::new(mcp_engine));

        let mcp_boot = mcp.clone();
        let core_boot = core.clone();
        rt.spawn(async move {
            let settings = core_boot.storage.get_settings().await;
            if settings.mcp.enabled {
                mcp_boot.apply_settings(&settings.mcp).await;
            }
        });
        let core_telemetry = core.clone();
        rt.spawn(async move {
            crate::fleet_telemetry::run_background_reporter(core_telemetry, false).await;
        });

        Ok(Self {
            rt,
            core,
            mcp,
            data_dir,
            download_dir,
            exports_dir,
            cache_dir,
            clients,
            pane_owners,
        })
    }

    pub fn register_client(&self, client_id: &str) {
        let cid = if client_id.trim().is_empty() {
            "main"
        } else {
            client_id.trim()
        };
        if let Ok(mut map) = self.clients.lock() {
            map.entry(cid.to_string()).or_default();
        }
    }

    pub fn unregister_client(&self, client_id: &str) {
        let cid = client_id.trim();
        if cid.is_empty() {
            return;
        }
        if cid != "main" {
            if let Ok(mut map) = self.clients.lock() {
                map.remove(cid);
            }
        }
        if let Ok(mut owners) = self.pane_owners.lock() {
            owners.retain(|_, owner| owner != cid);
        }
    }

    pub fn emit_event(&self, target_client: Option<&str>, event_type: &str, payload: Value) {
        push_control_to_clients(&self.clients, target_client, event_type, payload);
    }

    pub fn poll_events_for(&self, client_id: &str) -> String {
        let cid = if client_id.trim().is_empty() {
            "main"
        } else {
            client_id.trim()
        };
        let drained = if let Ok(mut map) = self.clients.lock() {
            map.get_mut(cid)
                .map(ClientQueue::drain_events)
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        serde_json::to_string(&drained).unwrap_or_else(|_| "[]".to_string())
    }

    pub fn start_command(&self, client_id: &str, request_id: &str, cmd: &str, payload_json: &str) {
        let cid = if client_id.trim().is_empty() {
            "main".to_string()
        } else {
            client_id.trim().to_string()
        };
        self.register_client(&cid);

        let req_id = request_id.to_string();
        let cmd_owned = cmd.to_string();
        let args: Value = serde_json::from_str(payload_json).unwrap_or(Value::Null);
        let core = self.core.clone();
        let mcp = self.mcp.clone();
        let data_dir = self.data_dir.clone();
        let download_dir = self.download_dir.clone();
        let exports_dir = self.exports_dir.clone();
        let clients = self.clients.clone();
        let pane_owners = self.pane_owners.clone();
        let cid_for_dispatch = cid.clone();

        self.rt.spawn(async move {
            let res = dispatch_command(
                core,
                mcp,
                data_dir,
                download_dir,
                exports_dir,
                clients.clone(),
                pane_owners,
                &cid_for_dispatch,
                &cmd_owned,
                args,
            )
            .await;

            let payload = match res {
                Ok(data) => json!({ "id": req_id, "ok": true, "data": data }),
                Err(error) => json!({ "id": req_id, "ok": false, "error": error }),
            };
            push_control_to_clients(&clients, Some(&cid), "cmd-result", payload);
        });
    }

    pub fn invoke_command_sync(&self, client_id: &str, cmd: &str, payload_json: &str) -> String {
        let cid = if client_id.trim().is_empty() {
            "main".to_string()
        } else {
            client_id.trim().to_string()
        };
        self.register_client(&cid);
        let args: Value = serde_json::from_str(payload_json).unwrap_or(Value::Null);
        let core = self.core.clone();
        let mcp = self.mcp.clone();
        let data_dir = self.data_dir.clone();
        let download_dir = self.download_dir.clone();
        let exports_dir = self.exports_dir.clone();
        let clients = self.clients.clone();
        let pane_owners = self.pane_owners.clone();

        let res = self.rt.block_on(dispatch_command(
            core,
            mcp,
            data_dir,
            download_dir,
            exports_dir,
            clients,
            pane_owners,
            &cid,
            cmd,
            args,
        ));
        match res {
            Ok(data) => json!({ "ok": true, "data": data }).to_string(),
            Err(error) => json!({ "ok": false, "error": error }).to_string(),
        }
    }
}

pub fn init_global_runtime(
    data_dir: Option<String>,
    download_dir: Option<String>,
    cache_dir: Option<String>,
) -> std::result::Result<(), String> {
    let res = GLOBAL_BRIDGE_RUNTIME.get_or_init(|| {
        let clean_data = data_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from);
        let resolved_data = match clean_data {
            Some(p) => p,
            None => {
                let fallback = dirs::data_local_dir()
                    .unwrap_or_else(|| PathBuf::from("/data/storage/el2/base/haps/entry/files"))
                    .join("ArcShell");
                resolve_data_dir(Some(fallback))
            }
        };
        let resolved_download = download_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| resolved_data.join("downloads"));
        let resolved_cache = cache_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| resolved_data.join("cache"));

        BridgeRuntime::new(resolved_data, resolved_download, resolved_cache)
            .map_err(|e| format!("failed init bridge runtime: {e}"))
    });
    match res {
        Ok(_) => Ok(()),
        Err(e) => Err(e.clone()),
    }
}

pub fn get_global_runtime() -> std::result::Result<&'static BridgeRuntime, String> {
    init_global_runtime(None, None, None)?;
    match GLOBAL_BRIDGE_RUNTIME.get() {
        Some(Ok(rt)) => Ok(rt),
        Some(Err(e)) => Err(e.clone()),
        None => Err("bridge runtime unavailable".to_string()),
    }
}

#[allow(clippy::too_many_arguments)]
async fn dispatch_command(
    core: Arc<ArcShellCore>,
    mcp: Arc<McpServerController>,
    data_dir: PathBuf,
    download_dir: PathBuf,
    exports_dir: PathBuf,
    clients: Arc<StdMutex<HashMap<String, ClientQueue>>>,
    pane_owners: Arc<StdMutex<HashMap<String, String>>>,
    client_id: &str,
    cmd: &str,
    args: Value,
) -> std::result::Result<Value, String> {
    match cmd {
        "list_hosts" => Ok(json!(core.storage.list_hosts().await)),
        "upsert_host" => {
            let input: HostInput =
                serde_json::from_value(args["input"].clone()).map_err(|e| e.to_string())?;
            let saved = core
                .storage
                .upsert_host(input)
                .await
                .map_err(|e| e.to_string())?;
            push_control_to_clients(&clients, None, "hosts-updated", Value::Null);
            Ok(json!(saved))
        }
        "delete_host" => {
            let id = args["hostId"].as_str().unwrap_or("");
            core.storage
                .delete_host(id)
                .await
                .map_err(|e| e.to_string())?;
            push_control_to_clients(&clients, None, "hosts-updated", Value::Null);
            Ok(Value::Null)
        }
        "import_ssh_config" => {
            let custom_path = args["customPath"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(PathBuf::from);
            let list = core
                .storage
                .import_ssh_config_file(custom_path)
                .await
                .map_err(|e| e.to_string())?;
            push_control_to_clients(&clients, None, "hosts-updated", Value::Null);
            Ok(json!(list))
        }
        "import_xshell_sessions" => {
            let paths: Vec<String> =
                serde_json::from_value(args["paths"].clone()).map_err(|e| e.to_string())?;
            let list = core
                .storage
                .import_xshell_sessions(paths)
                .await
                .map_err(|e| format!("{e:#}"))?;
            push_control_to_clients(&clients, None, "hosts-updated", Value::Null);
            Ok(json!(list))
        }
        "export_hosts_json" => {
            let include_secrets = args["includeSecrets"].as_bool().unwrap_or(false);
            let json = core
                .storage
                .export_hosts_json(include_secrets)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!(json))
        }
        "import_hosts_json" => {
            let json_str = args["jsonStr"].as_str().unwrap_or("");
            let merge = args["merge"].as_bool().unwrap_or(true);
            let list = core
                .storage
                .import_hosts_json(json_str, merge)
                .await
                .map_err(|e| format!("{e:#}"))?;
            push_control_to_clients(&clients, None, "hosts-updated", Value::Null);
            Ok(json!(list))
        }
        "list_ssh_keys" => {
            let c = core.clone();
            let keys = tokio::task::spawn_blocking(move || c.list_ssh_keys())
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| format!("{e:#}"))?;
            Ok(json!(keys))
        }
        "generate_ssh_key" => {
            let req: GenerateKeyRequest =
                serde_json::from_value(args["req"].clone()).map_err(|e| e.to_string())?;
            let c = core.clone();
            let key = tokio::task::spawn_blocking(move || c.generate_ssh_key(req))
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| format!("{e:#}"))?;
            Ok(json!(key))
        }
        "delete_ssh_key" => {
            let path = args["path"].as_str().unwrap_or("").to_string();
            let c = core.clone();
            tokio::task::spawn_blocking(move || c.delete_ssh_key(&path))
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| format!("{e:#}"))?;
            Ok(Value::Null)
        }
        "deploy_ssh_key" => {
            let sid = args["sessionId"].as_str().unwrap_or("");
            let pubkey = args["publicKey"].as_str().unwrap_or("");
            core.deploy_ssh_key(sid, pubkey)
                .await
                .map_err(|e| format!("{e:#}"))?;
            Ok(Value::Null)
        }
        "list_snippets" => Ok(json!(core.storage.list_snippets().await)),
        "upsert_snippet" => {
            let snippet: Snippet =
                serde_json::from_value(args["snippet"].clone()).map_err(|e| e.to_string())?;
            let saved = core
                .storage
                .upsert_snippet(snippet)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!(saved))
        }
        "delete_snippet" => {
            let id = args["snippetId"].as_str().unwrap_or("");
            core.storage
                .delete_snippet(id)
                .await
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "export_snippets_json" => {
            let json = core
                .storage
                .export_snippets_json()
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!(json))
        }
        "import_snippets_json" => {
            let json_str = args["jsonStr"].as_str().unwrap_or("");
            let merge = args["merge"].as_bool().unwrap_or(true);
            let list = core
                .storage
                .import_snippets_json(json_str, merge)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!(list))
        }
        "list_known_hosts" => Ok(json!(core.storage.list_known_hosts().await)),
        "remove_known_host" => {
            let host = args["host"].as_str().unwrap_or("");
            let port = args["port"].as_u64().unwrap_or(22) as u16;
            core.storage
                .remove_known_host(host, port)
                .await
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "save_text_to_path" => {
            let raw_path = args["path"].as_str().unwrap_or("").trim().to_string();
            let content = args["content"].as_str().unwrap_or("").to_string();
            if raw_path.is_empty() {
                return Err("target path cannot be empty".to_string());
            }
            let target_pb = {
                let candidate = PathBuf::from(&raw_path);
                if candidate.is_absolute() {
                    candidate
                } else {
                    exports_dir.join(sanitize_export_filename(&raw_path))
                }
            };
            let target_display = strip_win_verbatim(&target_pb.to_string_lossy());
            tokio::task::spawn_blocking(move || save_text_atomic(&target_pb, &content))
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;
            Ok(json!(target_display))
        }
        "get_settings" => Ok(json!(core.storage.get_settings().await)),
        "save_settings" => {
            let s: AppSettings =
                serde_json::from_value(args["settings"].clone()).map_err(|e| e.to_string())?;
            let saved = core
                .storage
                .save_settings(s)
                .await
                .map_err(|e| e.to_string())?;
            mcp.apply_settings(&saved.mcp).await;
            push_control_to_clients(&clients, None, "settings-updated", Value::Null);
            Ok(json!(saved))
        }
        "resolve_host_key_prompt" => {
            let pid = args["promptId"].as_str().unwrap_or("");
            let trust = args["trust"].as_bool().unwrap_or(false);
            core.ssh.resolve_host_key_prompt(pid, trust).await;
            Ok(Value::Null)
        }
        "resolve_auth_prompt" => {
            let pid = args["promptId"].as_str().unwrap_or("");
            let responses = args.get("responses").and_then(|v| {
                v.as_array().map(|arr| {
                    arr.iter()
                        .map(|item| item.as_str().unwrap_or("").to_string())
                        .collect::<Vec<String>>()
                })
            });
            core.ssh.resolve_auth_prompt(pid, responses).await;
            Ok(Value::Null)
        }
        "set_app_lock_pin" => {
            let new_pin = args.get("newPin").and_then(|v| v.as_str());
            let current_pin = args.get("currentPin").and_then(|v| v.as_str());
            let saved = core
                .storage
                .set_app_lock_pin(new_pin, current_pin)
                .await
                .map_err(|e| format!("{e:#}"))?;
            core.force_unlock_if_no_pin();
            push_control_to_clients(&clients, None, "settings-updated", Value::Null);
            Ok(json!(saved))
        }
        "verify_app_lock_pin" => {
            let pin = args["pin"].as_str().unwrap_or("");
            let ok = core.unlock_vault(pin).await;
            if ok {
                push_control_to_clients(&clients, None, "vault-lock-changed", json!(false));
            }
            Ok(json!(ok))
        }
        "lock_vault" => {
            core.lock_vault();
            let locked = core.is_vault_locked().await;
            push_control_to_clients(&clients, None, "vault-lock-changed", json!(locked));
            Ok(json!(locked))
        }
        "get_vault_lock_status" => Ok(json!(core.is_vault_locked().await)),
        "active_session_count" => Ok(json!(core.active_session_count().await)),
        "connect_host" => {
            let host_id = args["hostId"].as_str().unwrap_or("");
            let c_ref = clients.clone();
            let target = client_id.to_string();
            let cb: HostKeyPromptCallback = Arc::new(move |evt| {
                push_control_to_clients(&c_ref, Some(&target), "host-key-verify", json!(evt));
            });
            let res = core
                .connect_saved_host(host_id, Some(cb))
                .await
                .map_err(|e| format!("{e:#}"))?;
            push_control_to_clients(&clients, None, "sessions-updated", Value::Null);
            Ok(json!(res))
        }
        "quick_connect" => {
            let req: QuickConnectRequest =
                serde_json::from_value(args["req"].clone()).map_err(|e| e.to_string())?;
            let cfg = req.into_host_config();
            let c_ref = clients.clone();
            let target = client_id.to_string();
            let cb: HostKeyPromptCallback = Arc::new(move |evt| {
                push_control_to_clients(&c_ref, Some(&target), "host-key-verify", json!(evt));
            });
            let res = core
                .connect_config(&cfg, Some(cb))
                .await
                .map_err(|e| format!("{e:#}"))?;
            push_control_to_clients(&clients, None, "sessions-updated", Value::Null);
            Ok(json!(res))
        }
        "disconnect_session" => {
            let sid = args["sessionId"].as_str().unwrap_or("");
            core.disconnect_session(sid)
                .await
                .map_err(|e| e.to_string())?;
            push_control_to_clients(&clients, None, "sessions-updated", Value::Null);
            Ok(Value::Null)
        }
        "list_tunnels" => {
            let sid = args["sessionId"].as_str();
            Ok(json!(core.tunnels.list_tunnels(sid).await))
        }
        "create_tunnel" => {
            let req: CreateTunnelRequest =
                serde_json::from_value(args["req"].clone()).map_err(|e| e.to_string())?;
            let c_ref = clients.clone();
            let cb: TunnelUpdateCallback = Arc::new(move |info| {
                push_control_to_clients(&c_ref, None, "tunnel-update", json!(info));
            });
            let info = core
                .tunnels
                .create_tunnel(req, Some(cb))
                .await
                .map_err(|e| format!("{e:#}"))?;
            Ok(json!(info))
        }
        "stop_tunnel" => {
            let tid = args["tunnelId"].as_str().unwrap_or("");
            core.tunnels
                .stop_tunnel(tid)
                .await
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "open_shell_pane" => {
            let p: OpenShellArgs = serde_json::from_value(args).map_err(|e| e.to_string())?;
            if let Ok(mut owners) = pane_owners.lock() {
                owners.insert(p.pane_id.clone(), client_id.to_string());
            }
            let c_data = clients.clone();
            let po_data = pane_owners.clone();
            let on_data: TerminalDataCallback = Arc::new(move |pane_id, data| {
                push_terminal_to_owner(&c_data, &po_data, &pane_id, &data);
            });
            let c_close = clients.clone();
            let po_close = pane_owners.clone();
            let on_close: TerminalCloseCallback = Arc::new(move |pane_id, reason| {
                let owner = po_close
                    .lock()
                    .ok()
                    .and_then(|mut owners| owners.remove(&pane_id));
                push_control_to_clients(
                    &c_close,
                    owner.as_deref(),
                    "terminal-closed",
                    json!({ "paneId": pane_id, "reason": reason }),
                );
            });
            if let Err(e) = core
                .open_shell(
                    &p.session_id,
                    &p.pane_id,
                    p.cols,
                    p.rows,
                    on_data,
                    on_close,
                )
                .await
            {
                if let Ok(mut owners) = pane_owners.lock() {
                    owners.remove(&p.pane_id);
                }
                return Err(e.to_string());
            }
            Ok(Value::Null)
        }
        "write_shell_pane" => {
            let p: WriteShellArgs = serde_json::from_value(args).map_err(|e| e.to_string())?;
            core.write_shell_encoded(&p.pane_id, &p.data, p.encoding.as_deref())
                .await
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "set_pane_flow_paused" => {
            let pid = args["paneId"].as_str().unwrap_or("");
            let paused = args["paused"].as_bool().unwrap_or(false);
            Ok(json!(crate::flow::set_paused(pid, paused)))
        }
        "list_serial_ports" => {
            let ports = crate::serial::list_serial_ports().map_err(|e| e.to_string())?;
            Ok(json!(ports))
        }
        "start_pane_recording" => {
            let pid = args["paneId"].as_str().unwrap_or("");
            let title = args["title"].as_str().unwrap_or("session");
            let cols = args["cols"].as_u64().unwrap_or(100) as u32;
            let rows = args["rows"].as_u64().unwrap_or(30) as u32;
            let fname = core
                .recorder
                .start_recording(pid, title, cols, rows)
                .map_err(|e| format!("{e:#}"))?;
            Ok(json!(fname))
        }
        "stop_pane_recording" => {
            let pid = args["paneId"].as_str().unwrap_or("");
            Ok(json!(core.recorder.stop_recording(pid)))
        }
        "list_session_recordings" => {
            let list = core
                .recorder
                .list_recordings()
                .map_err(|e| format!("{e:#}"))?;
            Ok(json!(list))
        }
        "read_session_recording" => {
            let fname = args["fileName"].as_str().unwrap_or("");
            let raw = core
                .recorder
                .read_recording(fname)
                .map_err(|e| format!("{e:#}"))?;
            Ok(json!(raw))
        }
        "delete_session_recording" => {
            let fname = args["fileName"].as_str().unwrap_or("");
            core.recorder
                .delete_recording(fname)
                .map_err(|e| format!("{e:#}"))?;
            Ok(Value::Null)
        }
        "list_available_local_shells" => Ok(json!([])),
        "zmodem_send_file" => {
            let pid = args["paneId"].as_str().unwrap_or("");
            let path = args["localPath"].as_str().unwrap_or("");
            let (name, size) = core
                .zmodem_send_file(pid, path)
                .await
                .map_err(|e| format!("{e:#}"))?;
            Ok(json!({ "fileName": name, "size": size }))
        }
        "zmodem_abort" => {
            let pid = args["paneId"].as_str().unwrap_or("");
            core.zmodem_abort(pid).await.map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "zmodem_send_zrinit" => {
            let pid = args["paneId"].as_str().unwrap_or("");
            let hdr = crate::zmodem::build_zhex_header(crate::zmodem::ZRINIT, [0, 0, 0, 0x23]);
            core.write_shell(pid, &hdr)
                .await
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "zmodem_send_zrpos" => {
            let pid = args["paneId"].as_str().unwrap_or("");
            let offset = args["offset"].as_u64().unwrap_or(0) as u32;
            let hdr = crate::zmodem::build_zrpos_header(offset);
            core.write_shell(pid, &hdr)
                .await
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "zmodem_finish_receive" => {
            let pid = args["paneId"].as_str().unwrap_or("");
            let data_b64 = args["dataB64"].as_str().unwrap_or("");
            let bytes = B64
                .decode(data_b64.trim())
                .map_err(|e| format!("invalid zmodem base64 payload: {e}"))?;
            let dl_dir = download_dir.clone();
            let saved = tokio::task::spawn_blocking(move || {
                crate::zmodem::extract_zmodem_file_to_dir(&bytes, &dl_dir)
            })
            .await
            .map_err(|e| format!("zmodem extract task failed: {e}"))?
            .map_err(|e| format!("{e:#}"))?;
            let mut fin = crate::zmodem::build_zhex_header(crate::zmodem::ZFIN, [0, 0, 0, 0]);
            fin.extend_from_slice(b"OO");
            let _ = core.write_shell(pid, &fin).await;
            Ok(json!(saved
                .into_iter()
                .map(|(p, sz)| json!({ "path": strip_win_verbatim(&p.to_string_lossy()), "size": sz }))
                .collect::<Vec<_>>()))
        }
        "resize_shell_pane" => {
            let p: ResizeShellArgs = serde_json::from_value(args).map_err(|e| e.to_string())?;
            core.resize_shell(&p.pane_id, p.cols, p.rows)
                .await
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "close_shell_pane" => {
            let pid = args["paneId"].as_str().unwrap_or("");
            if let Ok(mut owners) = pane_owners.lock() {
                owners.remove(pid);
            }
            core.close_shell(pid).await.map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "open_local_pane" | "write_local_pane" | "resize_local_pane" | "close_local_pane" => {
            Err("鸿蒙应用沙箱受系统安全策略限制，暂不支持直接拉起本机系统 Shell；请使用 SSH / Telnet 连接远程服务器或启动 Demo 演示服务器。".to_string())
        }
        "exec_remote_command" => {
            let sid = args["sessionId"].as_str().unwrap_or("");
            let command = args["command"].as_str().unwrap_or("");
            let res = core
                .ssh
                .exec_command(sid, command)
                .await
                .map_err(|e| format!("{e:#}"))?;
            Ok(json!(res))
        }
        "poll_server_metrics" => {
            let sid = args["sessionId"].as_str().unwrap_or("");
            let m = core.poll_telemetry(sid).await.map_err(|e| e.to_string())?;
            Ok(json!(m))
        }
        "kill_remote_process" => {
            let sid = args["sessionId"].as_str().unwrap_or("");
            let pid = args["pid"].as_u64().unwrap_or(0);
            if pid == 0 {
                return Err("invalid pid 0".to_string());
            }
            let res = core
                .ssh
                .exec_command(sid, &format!("kill -15 {pid}"))
                .await
                .map_err(|e| e.to_string())?;
            if res.exit_code != 0 {
                let detail = res.stderr.trim();
                return Err(if detail.is_empty() {
                    format!("kill -15 {pid} failed with exit code {}", res.exit_code)
                } else {
                    detail.to_string()
                });
            }
            Ok(Value::Null)
        }
        "sftp_list_dir" => {
            let sid = args["sessionId"].as_str().unwrap_or("");
            let path = args["path"].as_str().unwrap_or(".");
            let (resolved, entries) = core
                .sftp
                .list_dir(sid, path)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!({ "path": resolved, "entries": entries }))
        }
        "sftp_mkdir" => {
            let sid = args["sessionId"].as_str().unwrap_or("");
            let path = args["path"].as_str().unwrap_or("");
            core.sftp
                .create_dir(sid, path)
                .await
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "sftp_create_file" => {
            let sid = args["sessionId"].as_str().unwrap_or("");
            let path = args["path"].as_str().unwrap_or("");
            core.sftp
                .create_empty_file(sid, path)
                .await
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "sftp_rename" => {
            let sid = args["sessionId"].as_str().unwrap_or("");
            let old_path = args["oldPath"].as_str().unwrap_or("");
            let new_path = args["newPath"].as_str().unwrap_or("");
            core.sftp
                .rename(sid, old_path, new_path)
                .await
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "sftp_chmod" => {
            let sid = args["sessionId"].as_str().unwrap_or("");
            let path = args["path"].as_str().unwrap_or("");
            let mode = args["mode"].as_str().unwrap_or("644");
            let recursive = args["recursive"].as_bool().unwrap_or(false);
            core.sftp
                .chmod_with_options(sid, path, mode, recursive)
                .await
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "sftp_pause_transfer" => {
            let tid = args["taskId"].as_str().unwrap_or("");
            Ok(json!(core.sftp.pause_transfer(tid).await))
        }
        "sftp_resume_transfer" => {
            let tid = args["taskId"].as_str().unwrap_or("");
            Ok(json!(core.sftp.resume_transfer(tid).await))
        }
        "sftp_delete" => {
            let sid = args["sessionId"].as_str().unwrap_or("");
            let path = args["path"].as_str().unwrap_or("");
            let is_dir = args["isDir"].as_bool().unwrap_or(false);
            core.sftp
                .delete_entry(sid, path, is_dir)
                .await
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "sftp_read_text" => {
            let sid = args["sessionId"].as_str().unwrap_or("");
            let path = args["path"].as_str().unwrap_or("");
            let content = core
                .sftp
                .read_text_file(sid, path)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!(content))
        }
        "sftp_write_text" => {
            let sid = args["sessionId"].as_str().unwrap_or("");
            let path = args["path"].as_str().unwrap_or("");
            let content = args["content"].as_str().unwrap_or("");
            core.sftp
                .write_text_file(sid, path, content)
                .await
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "sftp_upload" => {
            let p: SftpUploadArgs = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let c_ref = clients.clone();
            let cb: ProgressCallback = Arc::new(move |evt| {
                push_control_to_clients(&c_ref, None, "transfer-progress", json!(evt));
            });
            let ids = core
                .sftp
                .upload_paths(&p.session_id, p.local_paths, &p.remote_dir, cb)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!(ids))
        }
        "sftp_download" => {
            let p: SftpDownloadArgs = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let c_ref = clients.clone();
            let cb: ProgressCallback = Arc::new(move |evt| {
                push_control_to_clients(&c_ref, None, "transfer-progress", json!(evt));
            });
            let ids = core
                .sftp
                .download_entry(&p.session_id, &p.remote_path, &p.local_dir, p.is_dir, cb)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!(ids))
        }
        "sftp_cancel_transfer" => {
            let tid = args["taskId"].as_str().unwrap_or("");
            core.sftp.cancel_transfer(tid).await;
            Ok(Value::Null)
        }
        "local_list_dir" => {
            let path = args["path"].as_str().map(str::to_string);
            let fb = download_dir.clone();
            let (resolved, entries) = tokio::task::spawn_blocking(move || {
                list_local_dir_with_fallback(path.as_deref(), Some(&fb))
            })
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
            Ok(json!({ "path": resolved, "entries": entries }))
        }
        "local_list_roots" => {
            let extra = vec![
                ("应用下载 (Downloads)".to_string(), download_dir, "downloads".to_string()),
                ("导出目录 (Exports)".to_string(), exports_dir, "folder".to_string()),
                ("配置目录 (Config)".to_string(), data_dir, "folder".to_string()),
                (
                    "系统下载 (Download)".to_string(),
                    PathBuf::from("/storage/Users/currentUser/Download"),
                    "downloads".to_string(),
                ),
                (
                    "系统文档 (Documents)".to_string(),
                    PathBuf::from("/storage/Users/currentUser/Documents"),
                    "home".to_string(),
                ),
                (
                    "系统桌面 (Desktop)".to_string(),
                    PathBuf::from("/storage/Users/currentUser/Desktop"),
                    "desktop".to_string(),
                ),
            ];
            let roots = tokio::task::spawn_blocking(move || list_local_roots_with_extra(&extra))
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!(roots))
        }
        "local_mkdir" => {
            let path = args["path"].as_str().unwrap_or("").to_string();
            tokio::task::spawn_blocking(move || local_create_dir(&path))
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "local_rename" => {
            let old_path = args["oldPath"].as_str().unwrap_or("").to_string();
            let new_path = args["newPath"].as_str().unwrap_or("").to_string();
            tokio::task::spawn_blocking(move || local_rename(&old_path, &new_path))
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "local_delete" => {
            let path = args["path"].as_str().unwrap_or("").to_string();
            let is_dir = args["isDir"].as_bool().unwrap_or(false);
            tokio::task::spawn_blocking(move || local_delete(&path, is_dir))
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "get_data_dir" => Ok(json!(strip_win_verbatim(&core.storage.data_dir().to_string_lossy()))),
        "list_active_ssh_sessions" => Ok(json!(core.ssh.list_active_sessions().await)),
        "export_ssh_config" => {
            let host_ids: Option<Vec<String>> = args
                .get("hostIds")
                .and_then(|v| serde_json::from_value(v.clone()).ok());
            let session_id = args["sessionId"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let include_notes = args["includeNotes"].as_bool().unwrap_or(true);
            if let Some(sid) = session_id {
                if let Some(meta) = core.ssh.get_session_export_meta(sid).await {
                    let saved = core.storage.list_hosts().await;
                    let matched = meta
                        .source_host_id
                        .as_ref()
                        .and_then(|id| saved.iter().find(|h| &h.id == id))
                        .or_else(|| {
                            saved.iter().find(|h| {
                                h.host == meta.host
                                    && h.port == meta.port
                                    && h.username == meta.username
                            })
                        });
                    if let Some(m) = matched {
                        let cfg = core
                            .storage
                            .export_ssh_config(Some(vec![m.id.clone()]), include_notes)
                            .await
                            .map_err(|e| e.to_string())?;
                        return Ok(json!(cfg));
                    }
                    return Ok(json!(render_ssh_config_for_ad_hoc(
                        &meta.host_label,
                        &meta.host,
                        meta.port,
                        &meta.username,
                        meta.private_key_path.as_deref(),
                    )));
                }
            }
            let cfg = core
                .storage
                .export_ssh_config(host_ids, include_notes)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!(cfg))
        }
        "export_xshell_xsh" => {
            let host_id = args["hostId"].as_str().unwrap_or("");
            let xsh = core
                .storage
                .export_xshell_xsh(host_id)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!(xsh))
        }
        "export_config_bundle" => {
            let opts: ConfigBundleExportOptions = args
                .get("options")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            let bundle = core
                .storage
                .export_config_bundle(opts)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!(bundle))
        }
        "import_config_bundle" => {
            let raw_json = args["rawJson"].as_str().unwrap_or("");
            let passphrase = args["passphrase"].as_str();
            let merge = args["merge"].as_bool().unwrap_or(true);
            let res = core
                .storage
                .import_config_bundle(raw_json, passphrase, merge)
                .await
                .map_err(|e| e.to_string())?;
            if res.settings_updated {
                let settings = core.storage.get_settings().await;
                mcp.apply_settings(&settings.mcp).await;
            }
            push_control_to_clients(&clients, None, "hosts-updated", Value::Null);
            push_control_to_clients(&clients, None, "settings-updated", Value::Null);
            Ok(json!(res))
        }
        "mcp_list_tools" => Ok(json!(McpEngine::tool_definitions())),
        "mcp_get_status" => Ok(json!(mcp.get_status().await)),
        "mcp_get_audit_log" => Ok(json!(mcp.engine.get_audit_log().await)),
        "mcp_clear_audit_log" => {
            mcp.engine.clear_audit_log().await;
            Ok(Value::Null)
        }
        "mcp_resolve_approval" => {
            let prompt_id = args["promptId"].as_str().unwrap_or("");
            let scope: McpApprovalScope = args
                .get("scope")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or(McpApprovalScope::Deny);
            let ok = mcp.engine.resolve_approval(prompt_id, scope).await;
            Ok(json!(ok))
        }
        "mcp_verify_audit_chain" => Ok(json!(mcp.engine.verify_audit_chain().await)),
        "mcp_export_audit_csv" => Ok(json!(mcp.engine.export_audit_csv().await)),
        "mcp_remove_approved_pattern" => {
            let pattern_id = args["patternId"].as_str().unwrap_or("");
            let mut settings = core.storage.get_settings().await;
            settings.mcp.approved_patterns.retain(|p| p.id != pattern_id);
            let saved = core
                .storage
                .save_settings(settings)
                .await
                .map_err(|e| e.to_string())?;
            push_control_to_clients(&clients, None, "settings-updated", Value::Null);
            Ok(json!(saved))
        }
        "mcp_regenerate_token" => {
            let saved = core
                .storage
                .regenerate_mcp_token()
                .await
                .map_err(|e| e.to_string())?;
            let status = mcp.apply_settings(&saved.mcp).await;
            push_control_to_clients(&clients, None, "settings-updated", Value::Null);
            Ok(json!(status))
        }
        "get_app_meta" => {
            let logs_dir = logs_dir_for(core.storage.data_dir());
            Ok(json!(AppMeta {
                version: env!("CARGO_PKG_VERSION").to_string(),
                identifier: APP_IDENTIFIER.to_string(),
                os: std::env::consts::OS.to_string(),
                arch: std::env::consts::ARCH.to_string(),
                portable: false,
                data_dir: strip_win_verbatim(&core.storage.data_dir().to_string_lossy()),
                logs_dir: strip_win_verbatim(&logs_dir.to_string_lossy()),
                vault_protection_mode: crate::crypto::detect_vault_protection_mode(
                    core.storage.data_dir(),
                ),
            }))
        }
        "export_diagnostics_report" => {
            let saved_hosts = core.storage.list_hosts().await.len();
            let active_sessions = core.ssh.list_active_sessions().await.len();
            let mcp_enabled = core.storage.get_settings().await.mcp.enabled;
            let summary = DiagnosticsSummary {
                saved_hosts,
                active_sessions,
                mcp_enabled,
            };
            Ok(json!(build_diagnostics_report(
                core.storage.data_dir(),
                false,
                Some(&summary),
            )))
        }
        "get_license_status" => Ok(json!(crate::license::load_license_status(
            core.storage.data_dir()
        ))),
        "activate_license" => {
            let key = args["licenseKey"].as_str().unwrap_or("");
            let status = crate::license::activate_license(core.storage.data_dir(), key)
                .map_err(|e| format!("{e:#}"))?;
            push_control_to_clients(&clients, None, "license-updated", json!(&status));
            Ok(json!(status))
        }
        "remove_license" => {
            let status = crate::license::remove_license(core.storage.data_dir())
                .map_err(|e| format!("{e:#}"))?;
            push_control_to_clients(&clients, None, "license-updated", json!(&status));
            Ok(json!(status))
        }
        "mcp_test_ping" => {
            let init = mcp
                .engine
                .handle_jsonrpc(json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "initialize"
                }))
                .await;
            let tools = mcp
                .engine
                .handle_jsonrpc(json!({
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": "tools/list"
                }))
                .await;
            Ok(json!({
                "ok": true,
                "initialize": init,
                "toolCount": tools
                    .as_ref()
                    .and_then(|v| v.get("result"))
                    .and_then(|r| r.get("tools"))
                    .and_then(|t| t.as_array())
                    .map(|a| a.len())
                    .unwrap_or(0)
            }))
        }
        "set_ai_api_key" => {
            let api_key = args
                .get("apiKey")
                .or_else(|| args.get("api_key"))
                .and_then(|v| v.as_str());
            let next = core
                .storage
                .set_ai_api_key(api_key)
                .await
                .map_err(|e| format!("{e:#}"))?;
            push_control_to_clients(&clients, None, "settings-updated", json!({}));
            serde_json::to_value(next).map_err(|e| e.to_string())
        }
        "ai_chat" => {
            let req: AiChatRequest = serde_json::from_value(
                args.get("req").cloned().unwrap_or_else(|| args.clone()),
            )
            .map_err(|e| format!("invalid ai_chat args: {e}"))?;
            let resp = core.ai_chat(req).await.map_err(|e| format!("{e:#}"))?;
            serde_json::to_value(resp).map_err(|e| e.to_string())
        }
        "batch_exec" => {
            let req: BatchExecRequest = serde_json::from_value(
                args.get("req").cloned().unwrap_or_else(|| args.clone()),
            )
            .map_err(|e| format!("invalid batch_exec args: {e}"))?;
            let c_hk = clients.clone();
            let hk_cb: HostKeyPromptCallback = Arc::new(move |evt| {
                if let Ok(payload) = serde_json::to_value(evt) {
                    push_control_to_clients(&c_hk, None, "host-key-verify", payload);
                }
            });
            let c_prog = clients.clone();
            let prog_cb: BatchProgressCallback = Arc::new(move |evt| {
                if let Ok(payload) = serde_json::to_value(evt) {
                    push_control_to_clients(&c_prog, None, "batch-exec-progress", payload);
                }
            });
            let summary = core
                .batch_exec(req, Some(hk_cb), Some(prog_cb))
                .await
                .map_err(|e| format!("{e:#}"))?;
            serde_json::to_value(summary).map_err(|e| e.to_string())
        }
        "probe_hosts_tcp" => {
            let host_ids: Option<Vec<String>> = args
                .get("hostIds")
                .or_else(|| args.get("host_ids"))
                .and_then(|v| serde_json::from_value(v.clone()).ok());
            let timeout_ms = args
                .get("timeoutMs")
                .or_else(|| args.get("timeout_ms"))
                .and_then(|v| v.as_u64())
                .unwrap_or(2000);
            let res = core
                .probe_hosts_tcp(host_ids, timeout_ms)
                .await
                .map_err(|e| format!("{e:#}"))?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "import_competitor_hosts" => {
            let format = args
                .get("format")
                .and_then(|v| v.as_str())
                .unwrap_or("auto");
            let content = args
                .get("content")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing content".to_string())?;
            let out = core
                .storage
                .import_competitor_hosts(format, content)
                .await
                .map_err(|e| format!("{e:#}"))?;
            push_control_to_clients(&clients, None, "hosts-updated", json!({}));
            serde_json::to_value(out).map_err(|e| e.to_string())
        }
        "list_docker_containers" => {
            let sid = args
                .get("sessionId")
                .or_else(|| args.get("session_id"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing sessionId".to_string())?;
            let out = core
                .list_docker_containers(sid)
                .await
                .map_err(|e| format!("{e:#}"))?;
            serde_json::to_value(out).map_err(|e| e.to_string())
        }
        "docker_container_action" => {
            let sid = args
                .get("sessionId")
                .or_else(|| args.get("session_id"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing sessionId".to_string())?;
            let cid = args
                .get("containerId")
                .or_else(|| args.get("container_id"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing containerId".to_string())?;
            let action = args
                .get("action")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing action".to_string())?;
            let out = core
                .docker_container_action(sid, cid, action)
                .await
                .map_err(|e| format!("{e:#}"))?;
            Ok(json!(out))
        }
        "list_systemd_services" => {
            let sid = args
                .get("sessionId")
                .or_else(|| args.get("session_id"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing sessionId".to_string())?;
            let out = core
                .list_systemd_services(sid)
                .await
                .map_err(|e| format!("{e:#}"))?;
            serde_json::to_value(out).map_err(|e| e.to_string())
        }
        "systemd_service_action" => {
            let sid = args
                .get("sessionId")
                .or_else(|| args.get("session_id"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing sessionId".to_string())?;
            let unit = args
                .get("unit")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing unit".to_string())?;
            let action = args
                .get("action")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing action".to_string())?;
            let out = core
                .systemd_service_action(sid, unit, action)
                .await
                .map_err(|e| format!("{e:#}"))?;
            Ok(json!(out))
        }
        "sftp_search_remote" => {
            let sid = args
                .get("sessionId")
                .or_else(|| args.get("session_id"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing sessionId".to_string())?;
            let base_dir = args
                .get("baseDir")
                .or_else(|| args.get("base_dir"))
                .and_then(|v| v.as_str())
                .unwrap_or("/");
            let query = args
                .get("query")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing query".to_string())?;
            let search_content = args
                .get("searchContent")
                .or_else(|| args.get("search_content"))
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let max_results = args
                .get("maxResults")
                .or_else(|| args.get("max_results"))
                .and_then(|v| v.as_u64())
                .map(|v| v as usize)
                .unwrap_or(100);
            let out = core
                .sftp_search_remote(sid, base_dir, query, search_content, max_results)
                .await
                .map_err(|e| format!("{e:#}"))?;
            serde_json::to_value(out).map_err(|e| e.to_string())
        }
        "list_crontab_jobs" => {
            let sid = args
                .get("sessionId")
                .or_else(|| args.get("session_id"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing sessionId".to_string())?;
            let out = core
                .list_crontab_jobs(sid)
                .await
                .map_err(|e| format!("{e:#}"))?;
            serde_json::to_value(out).map_err(|e| e.to_string())
        }
        "save_crontab_jobs" => {
            let sid = args
                .get("sessionId")
                .or_else(|| args.get("session_id"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing sessionId".to_string())?;
            let jobs: Vec<CrontabJob> = serde_json::from_value(
                args.get("jobs").cloned().unwrap_or_else(|| json!([])),
            )
            .map_err(|e| format!("invalid jobs: {e}"))?;
            let out = core
                .save_crontab_jobs(sid, &jobs)
                .await
                .map_err(|e| format!("{e:#}"))?;
            serde_json::to_value(out).map_err(|e| e.to_string())
        }
        "set_cloud_sync_secrets" => {
            let pw = args.get("password").and_then(|v| v.as_str());
            let pp = args.get("passphrase").and_then(|v| v.as_str());
            let next = core
                .storage
                .set_cloud_sync_secrets(pw, pp)
                .await
                .map_err(|e| format!("{e:#}"))?;
            push_control_to_clients(&clients, None, "settings-updated", json!({}));
            serde_json::to_value(next).map_err(|e| e.to_string())
        }
        "cloud_sync_test" => {
            let res = core
                .cloud_sync_test()
                .await
                .map_err(|e| format!("{e:#}"))?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "cloud_sync_push" => {
            let res = core
                .cloud_sync_push()
                .await
                .map_err(|e| format!("{e:#}"))?;
            push_control_to_clients(&clients, None, "settings-updated", json!({}));
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "cloud_sync_pull" => {
            let merge = args.get("merge").and_then(|v| v.as_bool()).unwrap_or(true);
            let res = core
                .cloud_sync_pull(merge)
                .await
                .map_err(|e| format!("{e:#}"))?;
            let settings = core.storage.get_settings().await;
            mcp.apply_settings(&settings.mcp).await;
            push_control_to_clients(&clients, None, "hosts-updated", json!({}));
            push_control_to_clients(&clients, None, "settings-updated", json!({}));
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "get_fwpt_account" => {
            let view = crate::account::get_account_public(&core.storage);
            serde_json::to_value(view).map_err(|e| e.to_string())
        }
        "login_fwpt_account" => {
            let account = args
                .get("account")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let password = args
                .get("password")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let view = crate::account::login_direct(&core.storage, account, password).await?;
            serde_json::to_value(view).map_err(|e| e.to_string())
        }
        "register_fwpt_account" => {
            let username = args
                .get("username")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let password = args
                .get("password")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let email = args
                .get("email")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let view =
                crate::account::register_direct(&core.storage, username, password, email).await?;
            serde_json::to_value(view).map_err(|e| e.to_string())
        }
        "logout_fwpt_account" => {
            crate::account::logout(&core.storage);
            Ok(Value::Null)
        }
        "delete_fwpt_account" => {
            let password = args
                .get("password")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let msg = crate::account::delete_account(&core.storage, password).await?;
            Ok(json!(msg))
        }
        "submit_app_feedback" => {
            let input: crate::account::FeedbackSubmitInput = serde_json::from_value(
                args.get("input").cloned().unwrap_or(Value::Null),
            )
            .map_err(|e| format!("invalid feedback input: {e}"))?;
            crate::account::submit_feedback(&core.storage, input).await
        }
        "list_my_feedbacks" => crate::account::list_my_feedbacks(&core.storage).await,
        "mark_feedback_read" => {
            let feedback_id = args
                .get("feedbackId")
                .or_else(|| args.get("feedback_id"))
                .and_then(|v| v.as_i64());
            let all = args.get("all").and_then(|v| v.as_bool()).unwrap_or(false);
            crate::account::mark_feedback_read(&core.storage, feedback_id, all).await?;
            Ok(Value::Null)
        }
        other => Err(format!("unsupported runtime command: {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{AuthType, GenerateKeyRequest, HostProtocol};
    use std::time::Duration;
    use uuid::Uuid;

    fn make_temp_env(name: &str) -> (PathBuf, PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!("arcshell_br_{name}_{}", Uuid::new_v4()));
        let data = base.join("config");
        let dl = base.join("downloads");
        let cache = base.join("cache");
        (data, dl, cache)
    }

    fn poll_parsed(br: &BridgeRuntime, cid: &str) -> Vec<BridgeEvent> {
        serde_json::from_str(&br.poll_events_for(cid)).expect("valid event json")
    }

    #[test]
    fn start_command_async_roundtrip_and_isolation() {
        let (data, dl, cache) = make_temp_env("async_iso");
        let base = data.parent().unwrap().to_path_buf();
        let br = BridgeRuntime::new(data, dl, cache).expect("init runtime");
        br.register_client("sftp");

        let host_payload = json!({
            "input": {
                "name": "ohos-box",
                "group": "Default",
                "host": "10.0.0.10",
                "port": 22,
                "username": "root",
                "authType": "password",
                "protocol": HostProtocol::Ssh
            }
        });
        br.start_command("main", "req-1", "upsert_host", &host_payload.to_string());

        let mut main_events = Vec::new();
        for _ in 0..50 {
            let mut batch = poll_parsed(&br, "main");
            main_events.append(&mut batch);
            if main_events.iter().any(|e| e.event_type == "cmd-result") {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }

        let cmd_ev = main_events
            .iter()
            .find(|e| e.event_type == "cmd-result")
            .expect("cmd-result delivered to main");
        assert_eq!(cmd_ev.payload["id"], "req-1");
        assert_eq!(cmd_ev.payload["ok"], true);
        assert_eq!(cmd_ev.payload["data"]["host"], "10.0.0.10");
        assert!(main_events
            .iter()
            .any(|e| e.event_type == "hosts-updated"));

        let sftp_events = poll_parsed(&br, "sftp");
        assert!(sftp_events
            .iter()
            .any(|e| e.event_type == "hosts-updated"));
        assert!(!sftp_events.iter().any(|e| e.event_type == "cmd-result"));

        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn terminal_coalescing_preserves_control_events() {
        let mut q = ClientQueue::default();
        for i in 0..1200 {
            q.push_terminal_data("pane-1", format!("line-{i:04}\r\n").as_bytes());
        }
        q.push_control(BridgeEvent {
            event_type: "host-key-verify".to_string(),
            payload: json!({ "promptId": "hk-1" }),
        });
        q.push_control(BridgeEvent {
            event_type: "cmd-result".to_string(),
            payload: json!({ "id": "req-2", "ok": true }),
        });

        let drained = q.drain_events();
        assert_eq!(drained[0].event_type, "host-key-verify");
        assert_eq!(drained[1].event_type, "cmd-result");
        let term_count = drained
            .iter()
            .filter(|e| e.event_type == "terminal-data")
            .count();
        assert!(term_count >= 1);
        assert!(term_count < 1200);
    }

    #[test]
    fn relative_save_text_uses_exports_dir_and_local_roots() {
        let (data, dl, cache) = make_temp_env("exports");
        let base = data.parent().unwrap().to_path_buf();
        let br = BridgeRuntime::new(data, dl.clone(), cache).expect("init runtime");

        let save_res: Value = serde_json::from_str(&br.invoke_command_sync(
            "main",
            "save_text_to_path",
            &json!({ "path": "ssh_config", "content": "Host demo\n    HostName 1.2.3.4\n" })
                .to_string(),
        ))
        .unwrap();
        assert_eq!(save_res["ok"], true);
        let saved_path = PathBuf::from(save_res["data"].as_str().unwrap());
        assert!(saved_path.starts_with(&br.exports_dir));
        assert!(saved_path.is_file());

        let dir_res: Value = serde_json::from_str(
            &br.invoke_command_sync("main", "local_list_dir", &json!({ "path": null }).to_string()),
        )
        .unwrap();
        assert_eq!(dir_res["ok"], true);
        let resolved_dir = PathBuf::from(dir_res["data"]["path"].as_str().unwrap());
        assert_eq!(
            fs::canonicalize(&resolved_dir).unwrap(),
            fs::canonicalize(&dl).unwrap()
        );

        let roots_res: Value =
            serde_json::from_str(&br.invoke_command_sync("main", "local_list_roots", "{}"))
                .unwrap();
        assert_eq!(roots_res["ok"], true);
        let labels: Vec<&str> = roots_res["data"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v["label"].as_str())
            .collect();
        assert!(labels.contains(&"应用下载 (Downloads)"));
        assert!(labels.contains(&"导出目录 (Exports)"));

        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn real_mcp_controller_ping_and_audit_log() {
        let (data, dl, cache) = make_temp_env("mcp");
        let base = data.parent().unwrap().to_path_buf();
        let br = BridgeRuntime::new(data, dl, cache).expect("init runtime");

        let ping: Value =
            serde_json::from_str(&br.invoke_command_sync("main", "mcp_test_ping", "{}")).unwrap();
        assert_eq!(ping["ok"], true);
        assert!(ping["data"]["toolCount"].as_u64().unwrap() >= 15);

        let status: Value =
            serde_json::from_str(&br.invoke_command_sync("main", "mcp_get_status", "{}")).unwrap();
        assert_eq!(status["ok"], true);
        assert_eq!(status["data"]["running"], false);

        let audit: Value =
            serde_json::from_str(&br.invoke_command_sync("main", "mcp_get_audit_log", "{}"))
                .unwrap();
        assert_eq!(audit["ok"], true);

        let cleared: Value =
            serde_json::from_str(&br.invoke_command_sync("main", "mcp_clear_audit_log", "{}"))
                .unwrap();
        assert_eq!(cleared["ok"], true);

        let regen: Value =
            serde_json::from_str(&br.invoke_command_sync("main", "mcp_regenerate_token", "{}"))
                .unwrap();
        assert_eq!(regen["ok"], true);
        assert!(!regen["data"]["authToken"].as_str().unwrap().is_empty());

        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn keygen_falls_back_when_no_home_or_managed() {
        let (data, dl, cache) = make_temp_env("keygen");
        let base = data.parent().unwrap().to_path_buf();

        let br = BridgeRuntime::new(data.clone(), dl, cache).expect("init runtime");
        let res: Value = serde_json::from_str(&br.invoke_command_sync(
            "main",
            "generate_ssh_key",
            &json!({
                "req": {
                    "name": "ohos_ed25519_test",
                    "algorithm": "ed25519",
                    "saveToSshDir": false
                }
            })
            .to_string(),
        ))
        .unwrap();
        assert_eq!(res["ok"], true);
        let key_path = PathBuf::from(res["data"]["path"].as_str().unwrap());
        assert!(key_path.starts_with(data.join("keys")));
        assert!(key_path.is_file());

        // Check StorageManager::init normalizes "." default_download_dir
        let data2 = base.join("config2");
        fs::create_dir_all(&data2).unwrap();
        let raw_settings = AppSettings {
            default_download_dir: ".".to_string(),
            ..Default::default()
        };
        fs::write(
            data2.join("settings.json"),
            serde_json::to_string_pretty(&raw_settings).unwrap(),
        )
        .unwrap();
        let mgr2 = crate::storage::StorageManager::init(data2.clone()).unwrap();
        let loaded = br.rt.block_on(mgr2.get_settings());
        assert_eq!(
            PathBuf::from(loaded.default_download_dir),
            data2.join("downloads")
        );

        let _ = (
            AuthType::Password,
            GenerateKeyRequest {
                name: "n".into(),
                algorithm: "ed25519".into(),
                passphrase: None,
                comment: None,
                save_to_ssh_dir: None,
            },
        );
        let _ = fs::remove_dir_all(base);
    }
}
