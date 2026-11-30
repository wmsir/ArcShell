mod local_shell;

use arcshell_core::models::{
    AppSettings, ConnectResult, ExecResult, HostConfig, HostInput, HostPublicView, LocalFsEntry,
    QuickConnectRequest, ServerMetrics, SftpEntry, Snippet,
};
use arcshell_core::sftp::ProgressCallback;
use arcshell_core::ssh::{HostKeyPromptCallback, TerminalCloseCallback, TerminalDataCallback};
use arcshell_core::storage::list_local_dir;
use arcshell_core::ArcShellCore;
use local_shell::LocalShellManager;
use serde::Serialize;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

pub struct AppState {
    pub core: Arc<ArcShellCore>,
    pub local_shell: Arc<LocalShellManager>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalDataPayload {
    pane_id: String,
    data: Vec<u8>,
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
async fn list_hosts(state: State<'_, AppState>) -> Result<Vec<HostPublicView>, String> {
    Ok(state.core.storage.list_hosts().await)
}

#[tauri::command]
async fn upsert_host(
    state: State<'_, AppState>,
    input: HostInput,
) -> Result<HostPublicView, String> {
    state.core.storage.upsert_host(input).await.map_err(map_err)
}

#[tauri::command]
async fn delete_host(state: State<'_, AppState>, host_id: String) -> Result<(), String> {
    state.core.storage.delete_host(&host_id).await.map_err(map_err)
}

#[tauri::command]
async fn import_ssh_config(
    state: State<'_, AppState>,
    custom_path: Option<String>,
) -> Result<Vec<HostPublicView>, String> {
    state
        .core
        .storage
        .import_ssh_config_file(custom_path.map(Into::into))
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
async fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    Ok(state.core.storage.get_settings().await)
}

#[tauri::command]
async fn save_settings(
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    state
        .core
        .storage
        .save_settings(settings)
        .await
        .map_err(map_err)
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
    state
        .core
        .ssh
        .connect_saved_host(&host_id, Some(make_host_key_cb(app)))
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn quick_connect(
    app: AppHandle,
    state: State<'_, AppState>,
    req: QuickConnectRequest,
) -> Result<ConnectResult, String> {
    let cfg = HostConfig {
        id: format!("quick-{}", Uuid::new_v4()),
        name: format!("{}@{}", req.username, req.host),
        group: "Quick".into(),
        host: req.host,
        port: if req.port == 0 { 22 } else { req.port },
        username: req.username,
        auth_type: req.auth_type,
        password: req.password,
        private_key_path: req.private_key_path,
        private_key_pem: req.private_key_pem,
        passphrase: req.passphrase,
        jump_host_id: req.jump_host_id,
        color_tag: "#38BDF8".into(),
        tags: vec![],
        keepalive_sec: req.keepalive_sec.unwrap_or(15),
        notes: None,
        created_at: 0,
        last_connected_at: None,
    };
    state
        .core
        .ssh
        .connect_config(&cfg, Some(make_host_key_cb(app)))
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn disconnect_session(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    state.core.clear_telemetry_state(&session_id).await;
    state
        .core
        .ssh
        .disconnect_session(&session_id)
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
        let _ = app_data.emit("terminal-data", TerminalDataPayload { pane_id: pid, data });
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
        .ssh
        .open_shell(&session_id, &pane_id, cols, rows, on_data, on_close)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn write_shell_pane(
    state: State<'_, AppState>,
    pane_id: String,
    data: String,
) -> Result<(), String> {
    state
        .core
        .ssh
        .write_shell(&pane_id, data.as_bytes())
        .await
        .map_err(map_err)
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
        .ssh
        .resize_shell(&pane_id, cols, rows)
        .await
        .map_err(map_err)
}

#[tauri::command]
async fn close_shell_pane(state: State<'_, AppState>, pane_id: String) -> Result<(), String> {
    state
        .core
        .ssh
        .close_shell(&pane_id)
        .await
        .map_err(map_err)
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
) -> Result<(), String> {
    let app_data = app.clone();
    let on_data = Arc::new(move |pid: String, data: Vec<u8>| {
        let _ = app_data.emit("terminal-data", TerminalDataPayload { pane_id: pid, data });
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
        .open_shell(&pane_id, cols, rows, on_data, on_close)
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
    state.core.poll_telemetry(&session_id).await.map_err(map_err)
}

#[tauri::command]
async fn kill_remote_process(
    state: State<'_, AppState>,
    session_id: String,
    pid: u32,
) -> Result<(), String> {
    let cmd = format!("kill -15 {pid}");
    let res = state
        .core
        .ssh
        .exec_command(&session_id, &cmd)
        .await
        .map_err(map_err)?;
    if res.exit_code != 0 && !res.stderr.trim().is_empty() {
        return Err(res.stderr);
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
) -> Result<(), String> {
    state
        .core
        .sftp
        .chmod(&session_id, &path, &mode)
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
async fn local_list_dir(path: Option<String>) -> Result<LocalDirPayload, String> {
    let (resolved, entries) = list_local_dir(path.as_deref()).map_err(map_err)?;
    Ok(LocalDirPayload {
        path: resolved,
        entries,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| {
                    dirs::data_local_dir()
                        .unwrap_or_else(|| std::path::PathBuf::from("."))
                        .join("ArcShell")
                });
            let core = Arc::new(
                ArcShellCore::new(data_dir).expect("failed initializing ArcShellCore storage"),
            );
            let local_shell = Arc::new(LocalShellManager::new());
            app.manage(AppState { core, local_shell });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_hosts,
            upsert_host,
            delete_host,
            import_ssh_config,
            list_snippets,
            upsert_snippet,
            delete_snippet,
            get_settings,
            save_settings,
            resolve_host_key_prompt,
            connect_host,
            quick_connect,
            disconnect_session,
            open_shell_pane,
            write_shell_pane,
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
            local_list_dir,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ArcShell");
}
