use arcshell_core::mcp::McpEngine;
use arcshell_core::models::{
    AppSettings, ConfigBundleExportOptions, CreateTunnelRequest, GenerateKeyRequest, HostInput,
    QuickConnectRequest, Snippet,
};
use arcshell_core::sftp::ProgressCallback;
use arcshell_core::ssh::{HostKeyPromptCallback, TerminalCloseCallback, TerminalDataCallback};
use arcshell_core::storage::{
    list_local_dir, list_local_roots, local_create_dir, local_delete, local_rename,
    render_ssh_config_for_ad_hoc, resolve_data_dir, save_text_atomic,
};
use arcshell_core::tunnel::TunnelUpdateCallback;
use arcshell_core::ArcShellCore;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use napi_derive_ohos::napi;
use once_cell::sync::OnceCell;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex as StdMutex};
use tokio::runtime::Runtime;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OhosEvent {
    #[serde(rename = "type")]
    event_type: String,
    payload: Value,
}

struct OhosRuntime {
    rt: Runtime,
    core: Arc<ArcShellCore>,
    events: Arc<StdMutex<VecDeque<OhosEvent>>>,
}

static RUNTIME: OnceCell<OhosRuntime> = OnceCell::new();

fn get_runtime() -> Result<&'static OhosRuntime, String> {
    RUNTIME.get_or_try_init(|| {
        let rt = Runtime::new().map_err(|e| format!("failed creating tokio runtime: {e}"))?;
        let fallback = dirs::data_local_dir()
            .unwrap_or_else(|| PathBuf::from("/data/storage/el2/base/haps/entry/files"))
            .join("ArcShell");
        let data_dir = resolve_data_dir(Some(fallback));
        let core = Arc::new(
            ArcShellCore::new(data_dir).map_err(|e| format!("failed init core: {e}"))?,
        );
        Ok(OhosRuntime {
            rt,
            core,
            events: Arc::new(StdMutex::new(VecDeque::with_capacity(256))),
        })
    })
}

fn push_event(events: &Arc<StdMutex<VecDeque<OhosEvent>>>, event_type: &str, payload: Value) {
    if let Ok(mut q) = events.lock() {
        if q.len() >= 1024 {
            q.pop_front();
        }
        q.push_back(OhosEvent {
            event_type: event_type.to_string(),
            payload,
        });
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

#[napi]
pub fn poll_events() -> String {
    let Ok(state) = get_runtime() else {
        return "[]".to_string();
    };
    let mut drained = Vec::new();
    if let Ok(mut q) = state.events.lock() {
        while let Some(ev) = q.pop_front() {
            drained.push(ev);
        }
    }
    serde_json::to_string(&drained).unwrap_or_else(|_| "[]".to_string())
}

#[napi]
pub fn invoke_command(cmd: String, payload_json: String) -> String {
    let state = match get_runtime() {
        Ok(s) => s,
        Err(e) => return json!({ "ok": false, "error": e }).to_string(),
    };
    let args: Value = serde_json::from_str(&payload_json).unwrap_or(Value::Null);
    let core = state.core.clone();
    let events = state.events.clone();

    let res: Result<Value, String> = state.rt.block_on(async move {
        match cmd.as_str() {
            "list_hosts" => Ok(json!(core.storage.list_hosts().await)),
            "upsert_host" => {
                let input: HostInput = serde_json::from_value(args["input"].clone())
                    .map_err(|e| e.to_string())?;
                let saved = core
                    .storage
                    .upsert_host(input)
                    .await
                    .map_err(|e| e.to_string())?;
                Ok(json!(saved))
            }
            "delete_host" => {
                let id = args["hostId"].as_str().unwrap_or("");
                core.storage
                    .delete_host(id)
                    .await
                    .map_err(|e| e.to_string())?;
                Ok(Value::Null)
            }
            "import_ssh_config" => {
                let list = core
                    .storage
                    .import_ssh_config_file(None)
                    .await
                    .map_err(|e| e.to_string())?;
                Ok(json!(list))
            }
            "import_xshell_sessions" => {
                let paths: Vec<String> = serde_json::from_value(args["paths"].clone())
                    .map_err(|e| e.to_string())?;
                let list = core
                    .storage
                    .import_xshell_sessions(paths)
                    .await
                    .map_err(|e| format!("{e:#}"))?;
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
                let req: GenerateKeyRequest = serde_json::from_value(args["req"].clone())
                    .map_err(|e| e.to_string())?;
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
                let snippet: Snippet = serde_json::from_value(args["snippet"].clone())
                    .map_err(|e| e.to_string())?;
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
                let path = args["path"].as_str().unwrap_or("").trim().to_string();
                let content = args["content"].as_str().unwrap_or("").to_string();
                if path.is_empty() {
                    return Err("target path cannot be empty".to_string());
                }
                let pb = PathBuf::from(path);
                tokio::task::spawn_blocking(move || save_text_atomic(&pb, &content))
                    .await
                    .map_err(|e| e.to_string())?
                    .map_err(|e| e.to_string())?;
                Ok(Value::Null)
            }
            "get_settings" => Ok(json!(core.storage.get_settings().await)),
            "save_settings" => {
                let s: AppSettings = serde_json::from_value(args["settings"].clone())
                    .map_err(|e| e.to_string())?;
                let saved = core
                    .storage
                    .save_settings(s)
                    .await
                    .map_err(|e| e.to_string())?;
                Ok(json!(saved))
            }
            "resolve_host_key_prompt" => {
                let pid = args["promptId"].as_str().unwrap_or("");
                let trust = args["trust"].as_bool().unwrap_or(false);
                core.ssh.resolve_host_key_prompt(pid, trust).await;
                Ok(Value::Null)
            }
            "connect_host" => {
                let host_id = args["hostId"].as_str().unwrap_or("");
                let ev_ref = events.clone();
                let cb: HostKeyPromptCallback = Arc::new(move |evt| {
                    push_event(&ev_ref, "host-key-verify", json!(evt));
                });
                let res = core
                    .connect_saved_host(host_id, Some(cb))
                    .await
                    .map_err(|e| format!("{e:#}"))?;
                Ok(json!(res))
            }
            "quick_connect" => {
                let req: QuickConnectRequest = serde_json::from_value(args["req"].clone())
                    .map_err(|e| e.to_string())?;
                let cfg = req.into_host_config();
                let ev_ref = events.clone();
                let cb: HostKeyPromptCallback = Arc::new(move |evt| {
                    push_event(&ev_ref, "host-key-verify", json!(evt));
                });
                let res = core
                    .connect_config(&cfg, Some(cb))
                    .await
                    .map_err(|e| format!("{e:#}"))?;
                Ok(json!(res))
            }
            "disconnect_session" => {
                let sid = args["sessionId"].as_str().unwrap_or("");
                core.disconnect_session(sid)
                    .await
                    .map_err(|e| e.to_string())?;
                Ok(Value::Null)
            }
            "list_tunnels" => {
                let sid = args["sessionId"].as_str();
                Ok(json!(core.tunnels.list_tunnels(sid).await))
            }
            "create_tunnel" => {
                let req: CreateTunnelRequest =
                    serde_json::from_value(args["req"].clone()).map_err(|e| e.to_string())?;
                let ev_ref = events.clone();
                let cb: TunnelUpdateCallback = Arc::new(move |info| {
                    push_event(&ev_ref, "tunnel-update", json!(info));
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
                let p: OpenShellArgs =
                    serde_json::from_value(args).map_err(|e| e.to_string())?;
                let ev_data = events.clone();
                let on_data: TerminalDataCallback = Arc::new(move |pane_id, data| {
                    push_event(
                        &ev_data,
                        "terminal-data",
                        json!({ "paneId": pane_id, "dataB64": B64.encode(&data) }),
                    );
                });
                let ev_close = events.clone();
                let on_close: TerminalCloseCallback = Arc::new(move |pane_id, reason| {
                    push_event(
                        &ev_close,
                        "terminal-closed",
                        json!({ "paneId": pane_id, "reason": reason }),
                    );
                });
                core.open_shell(&p.session_id, &p.pane_id, p.cols, p.rows, on_data, on_close)
                    .await
                    .map_err(|e| e.to_string())?;
                Ok(Value::Null)
            }
            "write_shell_pane" => {
                let p: WriteShellArgs =
                    serde_json::from_value(args).map_err(|e| e.to_string())?;
                core.write_shell(&p.pane_id, p.data.as_bytes())
                    .await
                    .map_err(|e| e.to_string())?;
                Ok(Value::Null)
            }
            "resize_shell_pane" => {
                let p: ResizeShellArgs =
                    serde_json::from_value(args).map_err(|e| e.to_string())?;
                core.resize_shell(&p.pane_id, p.cols, p.rows)
                    .await
                    .map_err(|e| e.to_string())?;
                Ok(Value::Null)
            }
            "close_shell_pane" => {
                let pid = args["paneId"].as_str().unwrap_or("");
                core.close_shell(pid).await.map_err(|e| e.to_string())?;
                Ok(Value::Null)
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
                core.sftp
                    .chmod(sid, path, mode)
                    .await
                    .map_err(|e| e.to_string())?;
                Ok(Value::Null)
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
                let p: SftpUploadArgs =
                    serde_json::from_value(args).map_err(|e| e.to_string())?;
                let ev_ref = events.clone();
                let cb: ProgressCallback = Arc::new(move |evt| {
                    push_event(&ev_ref, "transfer-progress", json!(evt));
                });
                let ids = core
                    .sftp
                    .upload_paths(&p.session_id, p.local_paths, &p.remote_dir, cb)
                    .await
                    .map_err(|e| e.to_string())?;
                Ok(json!(ids))
            }
            "sftp_download" => {
                let p: SftpDownloadArgs =
                    serde_json::from_value(args).map_err(|e| e.to_string())?;
                let ev_ref = events.clone();
                let cb: ProgressCallback = Arc::new(move |evt| {
                    push_event(&ev_ref, "transfer-progress", json!(evt));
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
                let path = args["path"].as_str();
                let (resolved, entries) = list_local_dir(path).map_err(|e| e.to_string())?;
                Ok(json!({ "path": resolved, "entries": entries }))
            }
            "local_list_roots" => Ok(json!(list_local_roots())),
            "local_mkdir" => {
                let path = args["path"].as_str().unwrap_or("");
                local_create_dir(path).map_err(|e| e.to_string())?;
                Ok(Value::Null)
            }
            "local_rename" => {
                let old_path = args["oldPath"].as_str().unwrap_or("");
                let new_path = args["newPath"].as_str().unwrap_or("");
                local_rename(old_path, new_path).map_err(|e| e.to_string())?;
                Ok(Value::Null)
            }
            "local_delete" => {
                let path = args["path"].as_str().unwrap_or("");
                let is_dir = args["isDir"].as_bool().unwrap_or(false);
                local_delete(path, is_dir).map_err(|e| e.to_string())?;
                Ok(Value::Null)
            }
            "get_data_dir" => Ok(json!(core.storage.data_dir().to_string_lossy().to_string())),
            "list_active_ssh_sessions" => Ok(json!(core.ssh.list_active_sessions().await)),
            "export_ssh_config" => {
                let host_ids: Option<Vec<String>> = args
                    .get("hostIds")
                    .and_then(|v| serde_json::from_value(v.clone()).ok());
                let session_id = args["sessionId"].as_str().map(str::trim).filter(|s| !s.is_empty());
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
                Ok(json!(res))
            }
            "mcp_list_tools" => Ok(json!(McpEngine::tool_definitions())),
            "mcp_get_status" => {
                let settings = core.storage.get_settings().await.mcp;
                let host = if settings.bind_host.contains(':') && !settings.bind_host.starts_with('[') {
                    format!("[{}]", settings.bind_host)
                } else {
                    settings.bind_host.clone()
                };
                Ok(json!({
                    "enabled": settings.enabled,
                    "running": false,
                    "url": format!("http://{}:{}/mcp", host, settings.port),
                    "bindHost": settings.bind_host,
                    "port": settings.port,
                    "authToken": settings.auth_token,
                    "allowExec": settings.allow_exec,
                    "allowSftpWrite": settings.allow_sftp_write,
                    "autoTrustKnownHosts": settings.auto_trust_known_hosts,
                    "toolCount": McpEngine::tool_definitions().len(),
                    "lastError": null
                }))
            }
            "mcp_get_audit_log" => Ok(json!([])),
            "mcp_clear_audit_log" => Ok(Value::Null),
            "mcp_regenerate_token" => {
                let saved = core
                    .storage
                    .regenerate_mcp_token()
                    .await
                    .map_err(|e| e.to_string())?;
                let mcp = saved.mcp;
                let host = if mcp.bind_host.contains(':') && !mcp.bind_host.starts_with('[') {
                    format!("[{}]", mcp.bind_host)
                } else {
                    mcp.bind_host.clone()
                };
                Ok(json!({
                    "enabled": mcp.enabled,
                    "running": false,
                    "url": format!("http://{}:{}/mcp", host, mcp.port),
                    "bindHost": mcp.bind_host,
                    "port": mcp.port,
                    "authToken": mcp.auth_token,
                    "allowExec": mcp.allow_exec,
                    "allowSftpWrite": mcp.allow_sftp_write,
                    "autoTrustKnownHosts": mcp.auto_trust_known_hosts,
                    "toolCount": McpEngine::tool_definitions().len(),
                    "lastError": null
                }))
            }
            "mcp_test_ping" => Ok(json!({
                "ok": true,
                "toolCount": McpEngine::tool_definitions().len()
            })),
            other => Err(format!("unsupported OHOS command: {other}")),
        }
    });

    match res {
        Ok(data) => json!({ "ok": true, "data": data }).to_string(),
        Err(error) => json!({ "ok": false, "error": error }).to_string(),
    }
}
