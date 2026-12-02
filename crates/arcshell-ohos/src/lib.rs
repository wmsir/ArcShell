use arcshell_core::bridge_runtime::{get_global_runtime, init_global_runtime};
use napi_derive_ohos::napi;
use serde_json::{json, Value};

#[napi]
pub fn init_runtime(data_dir: String, download_dir: String, cache_dir: String) -> String {
    match init_global_runtime(Some(data_dir), Some(download_dir), Some(cache_dir)) {
        Ok(()) => json!({ "ok": true }).to_string(),
        Err(error) => json!({ "ok": false, "error": error }).to_string(),
    }
}

#[napi]
pub fn register_client(client_id: String) {
    if let Ok(rt) = get_global_runtime() {
        rt.register_client(&client_id);
    }
}

#[napi]
pub fn unregister_client(client_id: String) {
    if let Ok(rt) = get_global_runtime() {
        rt.unregister_client(&client_id);
    }
}

#[napi]
pub fn emit_client_event(client_id: String, event_type: String, payload_json: String) {
    if let Ok(rt) = get_global_runtime() {
        let payload: Value = serde_json::from_str(&payload_json).unwrap_or(Value::Null);
        let target = if client_id.trim().is_empty() {
            None
        } else {
            Some(client_id.trim())
        };
        rt.emit_event(target, &event_type, payload);
    }
}

#[napi]
pub fn start_command(
    client_id: String,
    request_id: String,
    cmd: String,
    payload_json: String,
) -> String {
    let rt = match get_global_runtime() {
        Ok(s) => s,
        Err(error) => return json!({ "ok": false, "error": error }).to_string(),
    };
    rt.start_command(&client_id, &request_id, &cmd, &payload_json);
    json!({ "ok": true }).to_string()
}

#[napi]
pub fn poll_events_for(client_id: String) -> String {
    let Ok(rt) = get_global_runtime() else {
        return "[]".to_string();
    };
    rt.poll_events_for(&client_id)
}

#[napi]
pub fn poll_events() -> String {
    poll_events_for("main".to_string())
}

#[napi]
pub fn invoke_command(cmd: String, payload_json: String) -> String {
    let rt = match get_global_runtime() {
        Ok(s) => s,
        Err(error) => return json!({ "ok": false, "error": error }).to_string(),
    };
    rt.invoke_command_sync("main", &cmd, &payload_json)
}
