mod local_shell;
mod updater;

use arcshell_core::account;
use arcshell_core::batch::BatchProgressCallback;
use arcshell_core::diagnostics::{
    self, build_diagnostics_report, logs_dir_for, DiagnosticsSummary,
};
use arcshell_core::mcp::{McpApprovalCallback, McpAuditCallback, McpEngine};
use arcshell_core::mcp_http::McpServerController;
use arcshell_core::models::{
    ActiveSessionSummary, AiChatRequest, AiChatResponse, AppMeta, AppSettings, BatchExecRequest,
    BatchExecSummary, CloudSyncResult, ConfigBundleExportOptions, ConfigBundleImportResult,
    ConnectResult, CreateTunnelRequest, CrontabJob, DockerContainerInfo, ExecResult,
    GenerateKeyRequest, HostInput, HostProbeResult, HostPublicView, KnownHostRecord, LocalFsEntry,
    LocalRootItem, McpApprovalScope, McpAuditChainStatus, McpAuditEntry, McpServerStatus,
    QuickConnectRequest, RemoteSearchMatch, ServerMetrics, SftpEntry, Snippet, SshKeyInfo,
    SystemdServiceInfo, TunnelInfo,
};
use arcshell_core::sftp::ProgressCallback;
use arcshell_core::ssh::{
    AuthPromptCallback, HostKeyPromptCallback, TerminalCloseCallback, TerminalDataCallback,
};
use arcshell_core::storage::{
    is_portable_data_dir, list_local_dir, list_local_roots, local_create_dir,
    local_delete as core_local_delete, local_rename as core_local_rename,
    render_ssh_config_for_ad_hoc, resolve_data_dir, save_text_atomic, APP_IDENTIFIER,
};
use arcshell_core::tunnel::TunnelUpdateCallback;
use arcshell_core::ArcShellCore;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use local_shell::LocalShellManager;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

pub struct AppState {
    pub core: Arc<ArcShellCore>,
    pub local_shell: Arc<LocalShellManager>,
    pub mcp: Arc<McpServerController>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalDataPayload {
    pane_id: String,
    data_b64: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalClosedPayload {
    pane_id: String,
    reason: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalDirPayload {
    path: String,
    entries: Vec<LocalFsEntry>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SftpListPayload {
    path: String,
    entries: Vec<SftpEntry>,
}

fn map_err(e: anyhow::Error) -> String {
    format!("{e:#}")
}

#[tauri::command]
fn get_initial_locale() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        #[link(name = "advapi32")]
        extern "system" {
            fn RegGetValueW(
                hkey: isize,
                lp_sub_key: *const u16,
                lp_value: *const u16,
                dw_flags: u32,
                pdw_type: *mut u32,
                pv_data: *mut u8,
                pcb_data: *mut u32,
            ) -> i32;
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn GetUserDefaultUILanguage() -> u16;
            fn GetUserDefaultLocaleName(lp_locale_name: *mut u16, cch_locale_name: i32) -> i32;
        }

        const HKEY_CURRENT_USER: isize = 0x8000_0001u32 as i32 as isize;
        const RRF_RT_REG_SZ: u32 = 0x0000_0002;
        let subkey: Vec<u16> = "Software\\FWPT\\ArcShell\0".encode_utf16().collect();
        let value: Vec<u16> = "InstallLocale\0".encode_utf16().collect();
        let mut reg_buf = [0u16; 64];
        let mut byte_len: u32 = (reg_buf.len() * 2) as u32;
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                value.as_ptr(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                reg_buf.as_mut_ptr() as *mut u8,
                &mut byte_len,
            )
        };
        if status == 0 && byte_len >= 2 {
            let units = (byte_len as usize / 2).min(reg_buf.len());
            let raw = String::from_utf16_lossy(&reg_buf[..units]);
            let trimmed = raw.trim_matches('\0').trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }

        let lang_id = unsafe { GetUserDefaultUILanguage() };
        let primary = lang_id & 0x03FF;
        let mapped = match primary {
            0x04 => match lang_id {
                0x0404 | 0x0C04 | 0x1404 => Some("zh-TW"),
                _ => Some("zh-CN"),
            },
            0x09 => Some("en"),
            0x07 => Some("de"),
            0x11 => Some("ja"),
            0x39 => Some("hi"),
            0x0C => Some("fr"),
            0x19 => Some("ru"),
            0x10 => Some("it"),
            0x16 => Some("pt"),
            0x12 => Some("ko"),
            0x0A => Some("es"),
            0x1F => Some("tr"),
            0x21 => Some("id"),
            0x13 => Some("nl"),
            0x01 => Some("ar"),
            0x2A => Some("vi"),
            _ => None,
        };
        if let Some(code) = mapped {
            return Some(code.to_string());
        }

        let mut loc_buf = [0u16; 85];
        let len = unsafe { GetUserDefaultLocaleName(loc_buf.as_mut_ptr(), loc_buf.len() as i32) };
        if len > 1 {
            let s = String::from_utf16_lossy(&loc_buf[..(len as usize - 1)]);
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = std::process::Command::new("defaults")
            .args(["read", "-g", "AppleLocale"])
            .output()
        {
            if output.status.success() {
                let s = String::from_utf8_lossy(&output.stdout);
                let trimmed = s.trim().replace('_', "-");
                if !trimmed.is_empty() {
                    return Some(trimmed);
                }
            }
        }
    }

    for key in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(val) = std::env::var(key) {
            let clean = val
                .split('.')
                .next()
                .unwrap_or("")
                .split('@')
                .next()
                .unwrap_or("")
                .trim()
                .replace('_', "-");
            if !clean.is_empty()
                && !clean.eq_ignore_ascii_case("C")
                && !clean.eq_ignore_ascii_case("POSIX")
            {
                return Some(clean);
            }
        }
    }

    None
}

#[tauri::command]
async fn check_for_update(
    state: State<'_, AppState>,
    channel: Option<String>,
) -> Result<updater::UpdateCheckResult, String> {
    let ch = channel.unwrap_or_else(|| "stable".to_string());
    let prefer_portable =
        is_portable_data_dir(state.core.storage.data_dir()) || updater::is_running_portable();
    tokio::task::spawn_blocking(move || updater::check(&ch, prefer_portable))
        .await
        .map_err(|e| format!("检查更新线程异常：{e}"))?
}

#[tauri::command]
async fn get_fwpt_account(
    state: State<'_, AppState>,
) -> Result<account::AccountPublicView, String> {
    Ok(account::get_account_public(&state.core.storage))
}

#[tauri::command]
async fn login_fwpt_account(
    state: State<'_, AppState>,
    account_name: Option<String>,
    account: Option<String>,
    password: String,
) -> Result<account::AccountPublicView, String> {
    let acct = account.or(account_name).unwrap_or_default();
    account::login_direct(&state.core.storage, acct, password).await
}

#[tauri::command]
async fn register_fwpt_account(
    state: State<'_, AppState>,
    username: String,
    password: String,
    email: String,
) -> Result<account::AccountPublicView, String> {
    account::register_direct(&state.core.storage, username, password, email).await
}

#[tauri::command]
async fn logout_fwpt_account(state: State<'_, AppState>) -> Result<(), String> {
    account::logout(&state.core.storage);
    Ok(())
}

#[tauri::command]
async fn delete_fwpt_account(
    state: State<'_, AppState>,
    password: String,
) -> Result<String, String> {
    account::delete_account(&state.core.storage, password).await
}

#[tauri::command]
async fn submit_app_feedback(
    state: State<'_, AppState>,
    input: account::FeedbackSubmitInput,
) -> Result<serde_json::Value, String> {
    account::submit_feedback(&state.core.storage, input).await
}

#[tauri::command]
async fn list_my_feedbacks(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    account::list_my_feedbacks(&state.core.storage).await
}

#[tauri::command]
async fn mark_feedback_read(
    state: State<'_, AppState>,
    feedback_id: Option<i64>,
    all: Option<bool>,
) -> Result<(), String> {
    account::mark_feedback_read(&state.core.storage, feedback_id, all.unwrap_or(false)).await
}

#[tauri::command]
async fn list_hosts(state: State<'_, AppState>) -> Result<Vec<HostPublicView>, String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    Ok(state.core.storage.list_hosts().await)
}

#[tauri::command]
async fn upsert_host(
    app: AppHandle,
    state: State<'_, AppState>,
    input: HostInput,
) -> Result<HostPublicView, String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    let out = state
        .core
        .storage
        .upsert_host(input)
        .await
        .map_err(map_err)?;
    let _ = app.emit("hosts-updated", ());
    Ok(out)
}

#[tauri::command]
async fn delete_host(
    app: AppHandle,
    state: State<'_, AppState>,
    host_id: String,
) -> Result<(), String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    state
        .core
        .storage
        .delete_host(&host_id)
        .await
        .map_err(map_err)?;
    let _ = app.emit("hosts-updated", ());
    Ok(())
}

#[tauri::command]
async fn import_ssh_config(
    app: AppHandle,
    state: State<'_, AppState>,
    custom_path: Option<String>,
) -> Result<Vec<HostPublicView>, String> {
    let out = state
        .core
        .storage
        .import_ssh_config_file(custom_path.map(Into::into))
        .await
        .map_err(map_err)?;
    let _ = app.emit("hosts-updated", ());
    Ok(out)
}

#[tauri::command]
async fn import_xshell_sessions(
    app: AppHandle,
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<Vec<HostPublicView>, String> {
    let out = state
        .core
        .storage
        .import_xshell_sessions(paths)
        .await
        .map_err(map_err)?;
    let _ = app.emit("hosts-updated", ());
    Ok(out)
}

#[tauri::command]
async fn export_hosts_json(
    state: State<'_, AppState>,
    include_secrets: Option<bool>,
) -> Result<String, String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    state
        .core
        .storage
        .export_hosts_json(include_secrets.unwrap_or(false))
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn import_hosts_json(
    app: AppHandle,
    state: State<'_, AppState>,
    json_str: String,
    merge: Option<bool>,
) -> Result<Vec<HostPublicView>, String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    let out = state
        .core
        .storage
        .import_hosts_json(&json_str, merge.unwrap_or(true))
        .await
        .map_err(map_err)?;
    let _ = app.emit("hosts-updated", ());
    Ok(out)
}

#[tauri::command]
async fn list_ssh_keys(state: State<'_, AppState>) -> Result<Vec<SshKeyInfo>, String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    let core = state.core.clone();
    tokio::task::spawn_blocking(move || core.list_ssh_keys())
        .await
        .map_err(|e| format!("list_ssh_keys task failed: {e}"))?
        .map_err(map_err)
}

#[tauri::command]
async fn generate_ssh_key(
    state: State<'_, AppState>,
    req: GenerateKeyRequest,
) -> Result<SshKeyInfo, String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    let core = state.core.clone();
    tokio::task::spawn_blocking(move || core.generate_ssh_key(req))
        .await
        .map_err(|e| format!("generate_ssh_key task failed: {e}"))?
        .map_err(map_err)
}

#[tauri::command]
async fn delete_ssh_key(state: State<'_, AppState>, path: String) -> Result<(), String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    let core = state.core.clone();
    tokio::task::spawn_blocking(move || core.delete_ssh_key(&path))
        .await
        .map_err(|e| format!("delete_ssh_key task failed: {e}"))?
        .map_err(map_err)
}

#[tauri::command]
async fn deploy_ssh_key(
    state: State<'_, AppState>,
    session_id: String,
    public_key: String,
) -> Result<(), String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    state
        .core
        .deploy_ssh_key(&session_id, &public_key)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn list_snippets(state: State<'_, AppState>) -> Result<Vec<Snippet>, String> {
    Ok(state.core.storage.list_snippets().await)
}

#[tauri::command]
async fn upsert_snippet(state: State<'_, AppState>, snippet: Snippet) -> Result<Snippet, String> {
    state
        .core
        .storage
        .upsert_snippet(snippet)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn delete_snippet(state: State<'_, AppState>, snippet_id: String) -> Result<(), String> {
    state
        .core
        .storage
        .delete_snippet(&snippet_id)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn export_snippets_json(state: State<'_, AppState>) -> Result<String, String> {
    state
        .core
        .storage
        .export_snippets_json()
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn import_snippets_json(
    state: State<'_, AppState>,
    json_str: String,
    merge: Option<bool>,
) -> Result<Vec<Snippet>, String> {
    state
        .core
        .storage
        .import_snippets_json(&json_str, merge.unwrap_or(true))
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn list_known_hosts(state: State<'_, AppState>) -> Result<Vec<KnownHostRecord>, String> {
    Ok(state.core.storage.list_known_hosts().await)
}

#[tauri::command]
async fn remove_known_host(
    state: State<'_, AppState>,
    host: String,
    port: u16,
) -> Result<(), String> {
    state
        .core
        .storage
        .remove_known_host(&host, port)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn save_text_to_path(path: String, content: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("target path cannot be empty".to_string());
    }
    let pb = PathBuf::from(trimmed);
    tokio::task::spawn_blocking(move || save_text_atomic(&pb, &content))
        .await
        .map_err(|e| format!("save task join failed: {e}"))?
        .map_err(map_err)
}

#[tauri::command]
async fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    Ok(state.core.storage.get_settings().await)
}

#[tauri::command]
async fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    let saved = state
        .core
        .storage
        .save_settings(settings)
        .await
        .map_err(map_err)?;
    state.mcp.apply_settings(&saved.mcp).await;
    let _ = app.emit("settings-updated", ());
    Ok(saved)
}

#[tauri::command]
async fn resolve_host_key_prompt(
    state: State<'_, AppState>,
    prompt_id: String,
    trust: bool,
) -> Result<(), String> {
    state
        .core
        .ssh
        .resolve_host_key_prompt(&prompt_id, trust)
        .await;
    Ok(())
}

#[tauri::command]
async fn resolve_auth_prompt(
    state: State<'_, AppState>,
    prompt_id: String,
    responses: Option<Vec<String>>,
) -> Result<(), String> {
    state
        .core
        .ssh
        .resolve_auth_prompt(&prompt_id, responses)
        .await;
    Ok(())
}

#[tauri::command]
async fn set_app_lock_pin(
    app: AppHandle,
    state: State<'_, AppState>,
    new_pin: Option<String>,
    current_pin: Option<String>,
) -> Result<AppSettings, String> {
    let saved = state
        .core
        .storage
        .set_app_lock_pin(new_pin.as_deref(), current_pin.as_deref())
        .await
        .map_err(map_err)?;
    state.core.force_unlock_if_no_pin();
    let _ = app.emit("settings-updated", ());
    Ok(saved)
}

#[tauri::command]
async fn verify_app_lock_pin(
    app: AppHandle,
    state: State<'_, AppState>,
    pin: String,
) -> Result<bool, String> {
    let ok = state.core.unlock_vault(&pin).await;
    if ok {
        let _ = app.emit("vault-lock-changed", false);
    }
    Ok(ok)
}

#[tauri::command]
async fn lock_vault(app: AppHandle, state: State<'_, AppState>) -> Result<bool, String> {
    state.core.lock_vault();
    let locked = state.core.is_vault_locked().await;
    let _ = app.emit("vault-lock-changed", locked);
    Ok(locked)
}

#[tauri::command]
async fn get_vault_lock_status(state: State<'_, AppState>) -> Result<bool, String> {
    Ok(state.core.is_vault_locked().await)
}

fn make_host_key_cb(app: AppHandle) -> HostKeyPromptCallback {
    Arc::new(move |evt| {
        let _ = app.emit("host-key-verify", evt);
    })
}

#[tauri::command]
async fn connect_host(
    app: AppHandle,
    state: State<'_, AppState>,
    host_id: String,
) -> Result<ConnectResult, String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    let out = state
        .core
        .connect_saved_host(&host_id, Some(make_host_key_cb(app.clone())))
        .await
        .map_err(map_err)?;
    let _ = app.emit("sessions-updated", ());
    Ok(out)
}

#[tauri::command]
async fn quick_connect(
    app: AppHandle,
    state: State<'_, AppState>,
    req: QuickConnectRequest,
) -> Result<ConnectResult, String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    let cfg = req.into_host_config();
    let out = state
        .core
        .connect_config(&cfg, Some(make_host_key_cb(app.clone())))
        .await
        .map_err(map_err)?;
    let _ = app.emit("sessions-updated", ());
    Ok(out)
}

#[tauri::command]
async fn disconnect_session(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
) -> Result<(), String> {
    state
        .core
        .disconnect_session(&session_id)
        .await
        .map_err(map_err)?;
    let _ = app.emit("sessions-updated", ());
    Ok(())
}

#[tauri::command]
async fn list_tunnels(
    state: State<'_, AppState>,
    session_id: Option<String>,
) -> Result<Vec<TunnelInfo>, String> {
    Ok(state.core.tunnels.list_tunnels(session_id.as_deref()).await)
}

#[tauri::command]
async fn create_tunnel(
    app: AppHandle,
    state: State<'_, AppState>,
    req: CreateTunnelRequest,
) -> Result<TunnelInfo, String> {
    let on_update: TunnelUpdateCallback = Arc::new(move |info| {
        let _ = app.emit("tunnel-update", info);
    });
    state
        .core
        .tunnels
        .create_tunnel(req, Some(on_update))
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn stop_tunnel(state: State<'_, AppState>, tunnel_id: String) -> Result<(), String> {
    state
        .core
        .tunnels
        .stop_tunnel(&tunnel_id)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn open_shell_pane(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    pane_id: String,
    cols: u32,
    rows: u32,
) -> Result<(), String> {
    let app_data = app.clone();
    let on_data: TerminalDataCallback = Arc::new(move |pid, data| {
        let _ = app_data.emit(
            "terminal-data",
            TerminalDataPayload {
                pane_id: pid,
                data_b64: B64.encode(&data),
            },
        );
    });
    let app_close = app;
    let on_close: TerminalCloseCallback = Arc::new(move |pid, reason| {
        let _ = app_close.emit(
            "terminal-closed",
            TerminalClosedPayload {
                pane_id: pid,
                reason,
            },
        );
    });
    state
        .core
        .open_shell(&session_id, &pane_id, cols, rows, on_data, on_close)
        .await
        .map_err(map_err)
}

/// Terminal output flow control: the UI pauses a pane while xterm.js still has a large
/// unparsed backlog and resumes it once the backlog drains (see `arcshell_core::flow`).
#[tauri::command]
fn set_pane_flow_paused(pane_id: String, paused: bool) -> bool {
    arcshell_core::flow::set_paused(&pane_id, paused)
}

#[tauri::command]
async fn write_shell_pane(
    state: State<'_, AppState>,
    pane_id: String,
    data: String,
    encoding: Option<String>,
) -> Result<(), String> {
    state
        .core
        .write_shell_encoded(&pane_id, &data, encoding.as_deref())
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn start_pane_recording(
    state: State<'_, AppState>,
    pane_id: String,
    title: String,
    cols: u32,
    rows: u32,
) -> Result<String, String> {
    state
        .core
        .recorder
        .start_recording(&pane_id, &title, cols, rows)
        .map_err(map_err)
}

#[tauri::command]
async fn stop_pane_recording(
    state: State<'_, AppState>,
    pane_id: String,
) -> Result<Option<String>, String> {
    Ok(state.core.recorder.stop_recording(&pane_id))
}

#[tauri::command]
async fn list_session_recordings(
    state: State<'_, AppState>,
) -> Result<Vec<arcshell_core::recorder::SessionRecordingInfo>, String> {
    state.core.recorder.list_recordings().map_err(map_err)
}

#[tauri::command]
async fn read_session_recording(
    state: State<'_, AppState>,
    file_name: String,
) -> Result<String, String> {
    state
        .core
        .recorder
        .read_recording(&file_name)
        .map_err(map_err)
}

#[tauri::command]
async fn delete_session_recording(
    state: State<'_, AppState>,
    file_name: String,
) -> Result<(), String> {
    state
        .core
        .recorder
        .delete_recording(&file_name)
        .map_err(map_err)
}

#[tauri::command]
async fn list_serial_ports() -> Result<Vec<arcshell_core::serial::SerialPortInfo>, String> {
    arcshell_core::serial::list_serial_ports().map_err(map_err)
}

#[tauri::command]
async fn list_available_local_shells() -> Result<Vec<local_shell::LocalShellOption>, String> {
    Ok(local_shell::list_available_local_shells())
}

#[tauri::command]
async fn zmodem_send_file(
    state: State<'_, AppState>,
    pane_id: String,
    local_path: String,
) -> Result<serde_json::Value, String> {
    let (name, size) = state
        .core
        .zmodem_send_file(&pane_id, &local_path)
        .await
        .map_err(map_err)?;
    Ok(serde_json::json!({ "fileName": name, "size": size }))
}

#[tauri::command]
async fn zmodem_abort(state: State<'_, AppState>, pane_id: String) -> Result<(), String> {
    state.core.zmodem_abort(&pane_id).await.map_err(map_err)
}

#[tauri::command]
async fn zmodem_send_zrinit(state: State<'_, AppState>, pane_id: String) -> Result<(), String> {
    let hdr =
        arcshell_core::zmodem::build_zhex_header(arcshell_core::zmodem::ZRINIT, [0, 0, 0, 0x23]);
    state
        .core
        .write_shell(&pane_id, &hdr)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn zmodem_send_zrpos(
    state: State<'_, AppState>,
    pane_id: String,
    offset: Option<u32>,
) -> Result<(), String> {
    let hdr = arcshell_core::zmodem::build_zrpos_header(offset.unwrap_or(0));
    state
        .core
        .write_shell(&pane_id, &hdr)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn zmodem_finish_receive(
    state: State<'_, AppState>,
    pane_id: String,
    data_b64: String,
) -> Result<Vec<serde_json::Value>, String> {
    let bytes = B64
        .decode(data_b64.trim())
        .map_err(|e| format!("invalid zmodem base64 payload: {e}"))?;
    let settings = state.core.storage.get_settings().await;
    let dl_dir = if settings.default_download_dir.trim().is_empty() {
        dirs::download_dir().unwrap_or_else(|| state.core.storage.data_dir().join("downloads"))
    } else {
        PathBuf::from(settings.default_download_dir.trim())
    };
    let saved = tokio::task::spawn_blocking(move || {
        arcshell_core::zmodem::extract_zmodem_file_to_dir(&bytes, &dl_dir)
    })
    .await
    .map_err(|e| format!("zmodem extract task failed: {e}"))?
    .map_err(map_err)?;

    let mut fin =
        arcshell_core::zmodem::build_zhex_header(arcshell_core::zmodem::ZFIN, [0, 0, 0, 0]);
    fin.extend_from_slice(b"OO");
    let _ = state.core.write_shell(&pane_id, &fin).await;

    Ok(saved
        .into_iter()
        .map(|(p, sz)| serde_json::json!({ "path": display_path(&p), "size": sz }))
        .collect())
}

#[tauri::command]
async fn resize_shell_pane(
    state: State<'_, AppState>,
    pane_id: String,
    cols: u32,
    rows: u32,
) -> Result<(), String> {
    state
        .core
        .resize_shell(&pane_id, cols, rows)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn close_shell_pane(state: State<'_, AppState>, pane_id: String) -> Result<(), String> {
    state.core.close_shell(&pane_id).await.map_err(map_err)
}

#[tauri::command]
async fn exec_remote_command(
    state: State<'_, AppState>,
    session_id: String,
    command: String,
) -> Result<ExecResult, String> {
    state
        .core
        .ssh
        .exec_command(&session_id, &command)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn open_local_pane(
    app: AppHandle,
    state: State<'_, AppState>,
    pane_id: String,
    cols: u16,
    rows: u16,
    shell: Option<String>,
) -> Result<(), String> {
    let preferred_shell = match shell.filter(|s| !s.trim().is_empty()) {
        Some(s) => Some(s),
        None => {
            let cur = state.core.storage.get_settings().await;
            Some(cur.local_shell)
        }
    };
    let app_data = app.clone();
    let on_data = Arc::new(move |pid: String, data: Vec<u8>| {
        let _ = app_data.emit(
            "terminal-data",
            TerminalDataPayload {
                pane_id: pid,
                data_b64: B64.encode(&data),
            },
        );
    });
    let app_close = app;
    let on_close = Arc::new(move |pid: String, reason: Option<String>| {
        let _ = app_close.emit(
            "terminal-closed",
            TerminalClosedPayload {
                pane_id: pid,
                reason,
            },
        );
    });
    state
        .local_shell
        .open_shell(&pane_id, cols, rows, preferred_shell, on_data, on_close)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn write_local_pane(
    state: State<'_, AppState>,
    pane_id: String,
    data: String,
) -> Result<(), String> {
    state
        .local_shell
        .write_shell(&pane_id, data.as_bytes())
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn resize_local_pane(
    state: State<'_, AppState>,
    pane_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    state
        .local_shell
        .resize_shell(&pane_id, cols, rows)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn close_local_pane(state: State<'_, AppState>, pane_id: String) -> Result<(), String> {
    state
        .local_shell
        .close_shell(&pane_id)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn poll_server_metrics(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<ServerMetrics, String> {
    state
        .core
        .poll_telemetry(&session_id)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn kill_remote_process(
    state: State<'_, AppState>,
    session_id: String,
    pid: u32,
) -> Result<(), String> {
    if pid == 0 {
        return Err("invalid pid 0".to_string());
    }
    let cmd = format!("kill -15 {pid}");
    let res = state
        .core
        .ssh
        .exec_command(&session_id, &cmd)
        .await
        .map_err(map_err)?;
    if res.exit_code != 0 {
        let detail = res.stderr.trim();
        return Err(if detail.is_empty() {
            format!("kill -15 {pid} failed with exit code {}", res.exit_code)
        } else {
            detail.to_string()
        });
    }
    Ok(())
}

#[tauri::command]
async fn sftp_list_dir(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<SftpListPayload, String> {
    let (resolved, entries) = state
        .core
        .sftp
        .list_dir(&session_id, &path)
        .await
        .map_err(map_err)?;
    Ok(SftpListPayload {
        path: resolved,
        entries,
    })
}

#[tauri::command]
async fn sftp_mkdir(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<(), String> {
    state
        .core
        .sftp
        .create_dir(&session_id, &path)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn sftp_create_file(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<(), String> {
    state
        .core
        .sftp
        .create_empty_file(&session_id, &path)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn sftp_rename(
    state: State<'_, AppState>,
    session_id: String,
    old_path: String,
    new_path: String,
) -> Result<(), String> {
    state
        .core
        .sftp
        .rename(&session_id, &old_path, &new_path)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn sftp_chmod(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
    mode: String,
    recursive: Option<bool>,
) -> Result<(), String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    state
        .core
        .sftp
        .chmod_with_options(&session_id, &path, &mode, recursive.unwrap_or(false))
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn sftp_delete(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
    is_dir: bool,
) -> Result<(), String> {
    state
        .core
        .sftp
        .delete_entry(&session_id, &path, is_dir)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn sftp_read_text(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<String, String> {
    state
        .core
        .sftp
        .read_text_file(&session_id, &path)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn sftp_write_text(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
    content: String,
) -> Result<(), String> {
    state
        .core
        .sftp
        .write_text_file(&session_id, &path, &content)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn sftp_upload(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    local_paths: Vec<String>,
    remote_dir: String,
) -> Result<Vec<String>, String> {
    let cb: ProgressCallback = Arc::new(move |evt| {
        let _ = app.emit("transfer-progress", evt);
    });
    state
        .core
        .sftp
        .upload_paths(&session_id, local_paths, &remote_dir, cb)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn sftp_download(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    remote_path: String,
    local_dir: String,
    is_dir: bool,
) -> Result<Vec<String>, String> {
    let cb: ProgressCallback = Arc::new(move |evt| {
        let _ = app.emit("transfer-progress", evt);
    });
    state
        .core
        .sftp
        .download_entry(&session_id, &remote_path, &local_dir, is_dir, cb)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn sftp_cancel_transfer(state: State<'_, AppState>, task_id: String) -> Result<(), String> {
    state.core.sftp.cancel_transfer(&task_id).await;
    Ok(())
}

#[tauri::command]
async fn sftp_pause_transfer(state: State<'_, AppState>, task_id: String) -> Result<bool, String> {
    Ok(state.core.sftp.pause_transfer(&task_id).await)
}

#[tauri::command]
async fn sftp_resume_transfer(state: State<'_, AppState>, task_id: String) -> Result<bool, String> {
    Ok(state.core.sftp.resume_transfer(&task_id).await)
}

#[tauri::command]
async fn local_list_dir(path: Option<String>) -> Result<LocalDirPayload, String> {
    let (resolved, entries) = list_local_dir(path.as_deref()).map_err(map_err)?;
    Ok(LocalDirPayload {
        path: resolved,
        entries,
    })
}

#[tauri::command]
async fn local_list_roots() -> Result<Vec<LocalRootItem>, String> {
    Ok(list_local_roots())
}

#[tauri::command]
async fn local_mkdir(path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || local_create_dir(&path))
        .await
        .map_err(|e| format!("local_mkdir task failed: {e}"))?
        .map_err(map_err)
}

#[tauri::command]
async fn local_rename(old_path: String, new_path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || core_local_rename(&old_path, &new_path))
        .await
        .map_err(|e| format!("local_rename task failed: {e}"))?
        .map_err(map_err)
}

#[tauri::command]
async fn local_delete(path: String, is_dir: bool) -> Result<(), String> {
    tokio::task::spawn_blocking(move || core_local_delete(&path, is_dir))
        .await
        .map_err(|e| format!("local_delete task failed: {e}"))?
        .map_err(map_err)
}

#[tauri::command]
async fn mcp_get_status(state: State<'_, AppState>) -> Result<McpServerStatus, String> {
    Ok(state.mcp.get_status().await)
}

#[tauri::command]
async fn mcp_regenerate_token(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<McpServerStatus, String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    let saved = state
        .core
        .storage
        .regenerate_mcp_token()
        .await
        .map_err(map_err)?;
    let status = state.mcp.apply_settings(&saved.mcp).await;
    let _ = app.emit("settings-updated", ());
    Ok(status)
}

#[tauri::command]
async fn mcp_get_audit_log(state: State<'_, AppState>) -> Result<Vec<McpAuditEntry>, String> {
    Ok(state.mcp.engine.get_audit_log().await)
}

#[tauri::command]
async fn mcp_clear_audit_log(state: State<'_, AppState>) -> Result<(), String> {
    state.mcp.engine.clear_audit_log().await;
    Ok(())
}

#[tauri::command]
async fn mcp_resolve_approval(
    state: State<'_, AppState>,
    prompt_id: String,
    scope: McpApprovalScope,
) -> Result<bool, String> {
    Ok(state.mcp.engine.resolve_approval(&prompt_id, scope).await)
}

#[tauri::command]
async fn mcp_verify_audit_chain(state: State<'_, AppState>) -> Result<McpAuditChainStatus, String> {
    Ok(state.mcp.engine.verify_audit_chain().await)
}

#[tauri::command]
async fn mcp_export_audit_csv(state: State<'_, AppState>) -> Result<String, String> {
    Ok(state.mcp.engine.export_audit_csv().await)
}

#[tauri::command]
async fn mcp_remove_approved_pattern(
    app: AppHandle,
    state: State<'_, AppState>,
    pattern_id: String,
) -> Result<AppSettings, String> {
    let mut settings = state.core.storage.get_settings().await;
    settings
        .mcp
        .approved_patterns
        .retain(|p| p.id != pattern_id);
    let saved = state
        .core
        .storage
        .save_settings(settings)
        .await
        .map_err(map_err)?;
    let _ = app.emit("settings-updated", ());
    Ok(saved)
}

#[tauri::command]
async fn mcp_list_tools() -> Result<Vec<serde_json::Value>, String> {
    Ok(McpEngine::tool_definitions())
}

fn display_path(path: &std::path::Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.into_owned()
    }
}

#[tauri::command]
async fn get_data_dir(state: State<'_, AppState>) -> Result<String, String> {
    Ok(display_path(state.core.storage.data_dir()))
}

#[tauri::command]
async fn open_data_dir(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let dir = display_path(state.core.storage.data_dir());
    app.opener()
        .open_path(&dir, None::<&str>)
        .map_err(|e| format!("failed opening config directory: {e}"))
}

#[tauri::command]
async fn get_app_meta(state: State<'_, AppState>) -> Result<AppMeta, String> {
    let data_dir = state.core.storage.data_dir();
    let logs_dir = logs_dir_for(data_dir);
    Ok(AppMeta {
        version: env!("CARGO_PKG_VERSION").to_string(),
        identifier: APP_IDENTIFIER.to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        portable: is_portable_data_dir(data_dir),
        data_dir: display_path(data_dir),
        logs_dir: display_path(&logs_dir),
        vault_protection_mode: arcshell_core::crypto::detect_vault_protection_mode(data_dir),
    })
}

#[tauri::command]
async fn open_logs_dir(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let logs_dir = logs_dir_for(state.core.storage.data_dir());
    let _ = std::fs::create_dir_all(&logs_dir);
    let dir = display_path(&logs_dir);
    app.opener()
        .open_path(&dir, None::<&str>)
        .map_err(|e| format!("failed opening logs directory: {e}"))
}

#[tauri::command]
async fn export_diagnostics_report(state: State<'_, AppState>) -> Result<String, String> {
    let data_dir = state.core.storage.data_dir();
    let saved_hosts = state.core.storage.list_hosts().await.len();
    let active_sessions = state.core.ssh.list_active_sessions().await.len();
    let mcp_enabled = state.core.storage.get_settings().await.mcp.enabled;
    let summary = DiagnosticsSummary {
        saved_hosts,
        active_sessions,
        mcp_enabled,
    };
    Ok(build_diagnostics_report(
        data_dir,
        is_portable_data_dir(data_dir),
        Some(&summary),
    ))
}

#[tauri::command]
async fn get_license_status(
    state: State<'_, AppState>,
) -> Result<arcshell_core::license::LicenseStatus, String> {
    Ok(arcshell_core::license::load_license_status(
        state.core.storage.data_dir(),
    ))
}

#[tauri::command]
async fn activate_license(
    app: AppHandle,
    state: State<'_, AppState>,
    license_key: String,
) -> Result<arcshell_core::license::LicenseStatus, String> {
    let status = arcshell_core::license::activate_license(state.core.storage.data_dir(), &license_key)
        .map_err(|e| format!("{e:#}"))?;
    let _ = app.emit("license-updated", &status);
    Ok(status)
}

#[tauri::command]
async fn remove_license(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<arcshell_core::license::LicenseStatus, String> {
    let status = arcshell_core::license::remove_license(state.core.storage.data_dir())
        .map_err(|e| format!("{e:#}"))?;
    let _ = app.emit("license-updated", &status);
    Ok(status)
}

#[tauri::command]
async fn list_active_ssh_sessions(
    state: State<'_, AppState>,
) -> Result<Vec<ActiveSessionSummary>, String> {
    Ok(state.core.ssh.list_active_sessions().await)
}

fn encode_query_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

#[tauri::command]
async fn open_sftp_window(app: AppHandle, session_id: Option<String>) -> Result<String, String> {
    let label = "sftp-main".to_string();
    let clean_sid = session_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    if let Some(existing) = app.get_webview_window(&label) {
        if let Some(ref sid) = clean_sid {
            let _ = existing.emit("sftp-select-session", sid.clone());
        }
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(label);
    }

    let url_str = match clean_sid {
        Some(ref sid) => format!(
            "index.html?mode=sftp&session={}",
            encode_query_component(sid)
        ),
        None => "index.html?mode=sftp".to_string(),
    };

    let sftp_win = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url_str.into()))
        .title("ArcShell SFTP 双栏文件传输")
        .inner_size(1200.0, 760.0)
        .min_inner_size(840.0, 560.0)
        .decorations(cfg!(target_os = "macos"))
        .resizable(true)
        .center()
        .build()
        .map_err(|e| format!("failed creating SFTP window: {e}"))?;

    #[cfg(target_os = "macos")]
    {
        let _ = sftp_win.set_title_bar_style(tauri::TitleBarStyle::Overlay);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = sftp_win;

    Ok(label)
}

#[tauri::command]
async fn export_ssh_config(
    state: State<'_, AppState>,
    host_ids: Option<Vec<String>>,
    session_id: Option<String>,
    include_notes: Option<bool>,
) -> Result<String, String> {
    let notes = include_notes.unwrap_or(true);
    if let Some(sid) = session_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Some(meta) = state.core.ssh.get_session_export_meta(sid).await {
            let saved_hosts = state.core.storage.list_hosts().await;
            let matched = meta
                .source_host_id
                .as_ref()
                .and_then(|id| saved_hosts.iter().find(|h| &h.id == id))
                .or_else(|| {
                    saved_hosts.iter().find(|h| {
                        h.host == meta.host && h.port == meta.port && h.username == meta.username
                    })
                });
            if let Some(m) = matched {
                return state
                    .core
                    .storage
                    .export_ssh_config(Some(vec![m.id.clone()]), notes)
                    .await
                    .map_err(map_err);
            }
            return Ok(render_ssh_config_for_ad_hoc(
                &meta.host_label,
                &meta.host,
                meta.port,
                &meta.username,
                meta.private_key_path.as_deref(),
            ));
        }
    }
    state
        .core
        .storage
        .export_ssh_config(host_ids, notes)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn export_xshell_xsh(state: State<'_, AppState>, host_id: String) -> Result<String, String> {
    state
        .core
        .storage
        .export_xshell_xsh(&host_id)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn export_config_bundle(
    state: State<'_, AppState>,
    options: Option<ConfigBundleExportOptions>,
) -> Result<String, String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    state
        .core
        .storage
        .export_config_bundle(options.unwrap_or_default())
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn import_config_bundle(
    app: AppHandle,
    state: State<'_, AppState>,
    raw_json: String,
    passphrase: Option<String>,
    merge: Option<bool>,
) -> Result<ConfigBundleImportResult, String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    let res = state
        .core
        .storage
        .import_config_bundle(&raw_json, passphrase.as_deref(), merge.unwrap_or(true))
        .await
        .map_err(map_err)?;
    if res.settings_updated {
        let settings = state.core.storage.get_settings().await;
        state.mcp.apply_settings(&settings.mcp).await;
    }
    let _ = app.emit("hosts-updated", ());
    let _ = app.emit("settings-updated", ());
    Ok(res)
}

#[tauri::command]
async fn mcp_test_ping(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let init = state
        .mcp
        .engine
        .handle_jsonrpc(serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize"
        }))
        .await;
    let tools = state
        .mcp
        .engine
        .handle_jsonrpc(serde_json::json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/list"
        }))
        .await;
    Ok(serde_json::json!({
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

#[tauri::command]
async fn set_ai_api_key(
    app: AppHandle,
    state: State<'_, AppState>,
    api_key: Option<String>,
) -> Result<AppSettings, String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    let next = state
        .core
        .storage
        .set_ai_api_key(api_key.as_deref())
        .await
        .map_err(map_err)?;
    let _ = app.emit("settings-updated", ());
    Ok(next)
}

#[tauri::command]
async fn ai_chat(state: State<'_, AppState>, req: AiChatRequest) -> Result<AiChatResponse, String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    state.core.ai_chat(req).await.map_err(map_err)
}

#[tauri::command]
async fn ai_chat_stream(
    app: AppHandle,
    state: State<'_, AppState>,
    req: AiChatRequest,
    stream_id: String,
) -> Result<AiChatResponse, String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    let app_chunk = app.clone();
    let sid = stream_id.clone();
    let on_chunk: arcshell_core::ai::AiStreamCallback = Arc::new(move |delta| {
        let _ = app_chunk.emit(
            "ai-stream-chunk",
            serde_json::json!({ "streamId": sid, "delta": delta }),
        );
    });
    state
        .core
        .ai_chat_stream(req, Some(on_chunk))
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn batch_exec(
    app: AppHandle,
    state: State<'_, AppState>,
    req: BatchExecRequest,
) -> Result<BatchExecSummary, String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    let app_prog = app.clone();
    let progress_cb: BatchProgressCallback = Arc::new(move |evt| {
        let _ = app_prog.emit("batch-exec-progress", evt);
    });
    state
        .core
        .batch_exec(req, Some(make_host_key_cb(app)), Some(progress_cb))
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn probe_hosts_tcp(
    state: State<'_, AppState>,
    host_ids: Option<Vec<String>>,
    timeout_ms: Option<u64>,
) -> Result<Vec<HostProbeResult>, String> {
    state
        .core
        .probe_hosts_tcp(host_ids, timeout_ms.unwrap_or(2000))
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn import_competitor_hosts(
    app: AppHandle,
    state: State<'_, AppState>,
    format: String,
    content: String,
) -> Result<Vec<HostPublicView>, String> {
    let out = state
        .core
        .storage
        .import_competitor_hosts(&format, &content)
        .await
        .map_err(map_err)?;
    let _ = app.emit("hosts-updated", ());
    Ok(out)
}

#[tauri::command]
async fn list_docker_containers(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<DockerContainerInfo>, String> {
    state
        .core
        .list_docker_containers(&session_id)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn docker_container_action(
    state: State<'_, AppState>,
    session_id: String,
    container_id: String,
    action: String,
) -> Result<String, String> {
    state
        .core
        .docker_container_action(&session_id, &container_id, &action)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn list_systemd_services(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<SystemdServiceInfo>, String> {
    state
        .core
        .list_systemd_services(&session_id)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn systemd_service_action(
    state: State<'_, AppState>,
    session_id: String,
    unit: String,
    action: String,
) -> Result<String, String> {
    state
        .core
        .systemd_service_action(&session_id, &unit, &action)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn sftp_search_remote(
    state: State<'_, AppState>,
    session_id: String,
    base_dir: String,
    query: String,
    search_content: bool,
    max_results: Option<usize>,
) -> Result<Vec<RemoteSearchMatch>, String> {
    state
        .core
        .sftp_search_remote(
            &session_id,
            &base_dir,
            &query,
            search_content,
            max_results.unwrap_or(100),
        )
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn list_crontab_jobs(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<CrontabJob>, String> {
    state
        .core
        .list_crontab_jobs(&session_id)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn save_crontab_jobs(
    state: State<'_, AppState>,
    session_id: String,
    jobs: Vec<CrontabJob>,
) -> Result<Vec<CrontabJob>, String> {
    state
        .core
        .save_crontab_jobs(&session_id, &jobs)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn set_cloud_sync_secrets(
    app: AppHandle,
    state: State<'_, AppState>,
    password: Option<String>,
    passphrase: Option<String>,
) -> Result<AppSettings, String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    let next = state
        .core
        .storage
        .set_cloud_sync_secrets(password.as_deref(), passphrase.as_deref())
        .await
        .map_err(map_err)?;
    let _ = app.emit("settings-updated", ());
    Ok(next)
}

#[tauri::command]
async fn cloud_sync_test(state: State<'_, AppState>) -> Result<CloudSyncResult, String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    state.core.cloud_sync_test().await.map_err(map_err)
}

#[tauri::command]
async fn cloud_sync_push(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CloudSyncResult, String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    let res = state.core.cloud_sync_push().await.map_err(map_err)?;
    let _ = app.emit("settings-updated", ());
    Ok(res)
}

#[tauri::command]
async fn cloud_sync_pull(
    app: AppHandle,
    state: State<'_, AppState>,
    merge: Option<bool>,
) -> Result<CloudSyncResult, String> {
    state.core.ensure_vault_unlocked().await.map_err(map_err)?;
    let res = state
        .core
        .cloud_sync_pull(merge.unwrap_or(true))
        .await
        .map_err(map_err)?;
    let settings = state.core.storage.get_settings().await;
    state.mcp.apply_settings(&settings.mcp).await;
    let _ = app.emit("hosts-updated", ());
    let _ = app.emit("settings-updated", ());
    Ok(res)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            let data_dir = resolve_data_dir(app.path().app_data_dir().ok());
            let portable_mode = is_portable_data_dir(&data_dir);
            diagnostics::init(&data_dir, portable_mode);
            let core = match ArcShellCore::new(data_dir) {
                Ok(c) => Arc::new(c),
                Err(err) => {
                    diagnostics::log_event(
                        "ERROR",
                        &format!("Fatal ArcShellCore storage initialization error: {err:#}"),
                    );
                    return Err(Box::new(std::io::Error::other(format!(
                        "ArcShell storage initialization failed: {err:#}"
                    ))));
                }
            };
            let app_auth = app.handle().clone();
            let auth_cb: AuthPromptCallback = Arc::new(move |evt| {
                let _ = app_auth.emit("ssh-auth-prompt", evt);
            });
            core.ssh.set_auth_prompt_callback(auth_cb);
            let local_shell = Arc::new(LocalShellManager::new());
            let app_transfer = app.handle().clone();
            let mcp_progress: ProgressCallback = Arc::new(move |evt| {
                let _ = app_transfer.emit("transfer-progress", evt);
            });
            let app_audit = app.handle().clone();
            let mcp_audit: McpAuditCallback = Arc::new(move |entry| {
                let _ = app_audit.emit("mcp-audit", entry);
            });
            let app_approve = app.handle().clone();
            let mcp_approve: McpApprovalCallback = Arc::new(move |evt| {
                let _ = app_approve.emit("mcp-approval-prompt", evt);
            });
            let mcp_engine = Arc::new(
                McpEngine::new(
                    core.clone(),
                    Some(make_host_key_cb(app.handle().clone())),
                    Some(mcp_progress),
                    Some(mcp_audit),
                )
                .with_approval_callback(Some(mcp_approve)),
            );
            let mcp = Arc::new(McpServerController::new(mcp_engine));
            let mcp_boot = mcp.clone();
            let core_boot = core.clone();
            tauri::async_runtime::spawn(async move {
                let settings = core_boot.storage.get_settings().await;
                if settings.mcp.enabled {
                    mcp_boot.apply_settings(&settings.mcp).await;
                }
            });
            let core_telemetry = core.clone();
            tauri::async_runtime::spawn(async move {
                arcshell_core::fleet_telemetry::run_background_reporter(
                    core_telemetry,
                    portable_mode,
                )
                .await;
            });

            app.manage(AppState {
                core,
                local_shell,
                mcp,
            });
            #[cfg(target_os = "macos")]
            if let Some(main_win) = app.get_webview_window("main") {
                let _ = main_win.set_decorations(true);
                let _ = main_win.set_title_bar_style(tauri::TitleBarStyle::Overlay);
            }
            if let Some(main_win) = app.get_webview_window("main") {
                let win_reveal = main_win.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
                    if !win_reveal.is_visible().unwrap_or(true) {
                        let _ = win_reveal.show();
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_hosts,
            upsert_host,
            delete_host,
            import_ssh_config,
            import_xshell_sessions,
            export_hosts_json,
            import_hosts_json,
            list_ssh_keys,
            generate_ssh_key,
            delete_ssh_key,
            deploy_ssh_key,
            list_snippets,
            upsert_snippet,
            delete_snippet,
            export_snippets_json,
            import_snippets_json,
            list_known_hosts,
            remove_known_host,
            save_text_to_path,
            get_initial_locale,
            get_settings,
            save_settings,
            resolve_host_key_prompt,
            resolve_auth_prompt,
            set_app_lock_pin,
            verify_app_lock_pin,
            lock_vault,
            get_vault_lock_status,
            connect_host,
            quick_connect,
            disconnect_session,
            list_tunnels,
            create_tunnel,
            stop_tunnel,
            open_shell_pane,
            write_shell_pane,
            set_pane_flow_paused,
            list_serial_ports,
            list_available_local_shells,
            zmodem_send_file,
            zmodem_abort,
            zmodem_send_zrinit,
            zmodem_send_zrpos,
            zmodem_finish_receive,
            start_pane_recording,
            stop_pane_recording,
            list_session_recordings,
            read_session_recording,
            delete_session_recording,
            resize_shell_pane,
            close_shell_pane,
            exec_remote_command,
            open_local_pane,
            write_local_pane,
            resize_local_pane,
            close_local_pane,
            poll_server_metrics,
            kill_remote_process,
            sftp_list_dir,
            sftp_mkdir,
            sftp_create_file,
            sftp_rename,
            sftp_chmod,
            sftp_delete,
            sftp_read_text,
            sftp_write_text,
            sftp_upload,
            sftp_download,
            sftp_cancel_transfer,
            sftp_pause_transfer,
            sftp_resume_transfer,
            local_list_dir,
            local_list_roots,
            local_mkdir,
            local_rename,
            local_delete,
            mcp_get_status,
            mcp_regenerate_token,
            mcp_get_audit_log,
            mcp_clear_audit_log,
            mcp_resolve_approval,
            mcp_verify_audit_chain,
            mcp_export_audit_csv,
            mcp_remove_approved_pattern,
            mcp_list_tools,
            mcp_test_ping,
            get_data_dir,
            open_data_dir,
            get_app_meta,
            check_for_update,
            get_fwpt_account,
            login_fwpt_account,
            register_fwpt_account,
            logout_fwpt_account,
            delete_fwpt_account,
            submit_app_feedback,
            list_my_feedbacks,
            mark_feedback_read,
            open_logs_dir,
            export_diagnostics_report,
            get_license_status,
            activate_license,
            remove_license,
            list_active_ssh_sessions,
            open_sftp_window,
            export_ssh_config,
            export_xshell_xsh,
            export_config_bundle,
            import_config_bundle,
            set_ai_api_key,
            ai_chat,
            ai_chat_stream,
            batch_exec,
            probe_hosts_tcp,
            import_competitor_hosts,
            list_docker_containers,
            docker_container_action,
            list_systemd_services,
            systemd_service_action,
            sftp_search_remote,
            list_crontab_jobs,
            save_crontab_jobs,
            set_cloud_sync_secrets,
            cloud_sync_test,
            cloud_sync_push,
            cloud_sync_pull,
        ])
        .build(tauri::generate_context!())
        .expect("error while building ArcShell");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<AppState>() {
                let mcp = state.mcp.clone();
                let core = state.core.clone();
                let local_shell = state.local_shell.clone();
                tauri::async_runtime::block_on(async move {
                    mcp.stop().await;
                    local_shell.close_all().await;
                    core.shutdown_all().await;
                });
            }
        }
    });
}
