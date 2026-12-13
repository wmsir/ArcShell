//! Native FWPT OneID 2.0 (PKCE S256) account auth, PIPL account deletion,
//! and authenticated feedback client for ArcShell (shared by Desktop & HarmonyOS).
//!
//! OAuth tokens are encrypted at rest with ArcShell's `VaultCrypto` (AES-256-GCM)
//! and written atomically with `0600` permissions; legacy plaintext `fwpt_account.json`
//! files are transparently migrated on load.

use crate::crypto::VaultCrypto;
use crate::storage::{write_atomic_bytes, StorageManager};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use reqwest::header::SET_COOKIE;
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Once;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

const AUTH_BASE: &str = "https://fwpt.cn/auth";
const FEEDBACK_BASE: &str = "https://fwpt.cn/api/v1/inquiry/feedback";
const CLIENT_ID: &str = "arcshell-desktop";
const REDIRECT_URI: &str = "http://127.0.0.1:41889/callback";
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

static INIT_RUSTLS_RING: Once = Once::new();

#[allow(deprecated)]
fn ensure_rustls_ring_provider() {
    INIT_RUSTLS_RING.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredAccount {
    pub sub: String,
    pub name: String,
    pub email: String,
    pub role: String,
    pub access_token: String,
    pub refresh_token: String,
    pub expires_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountPublicView {
    pub logged_in: bool,
    pub sub: String,
    pub name: String,
    pub email: String,
    pub role: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedbackSubmitInput {
    pub category: String,
    pub rating: u8,
    pub title: String,
    pub content: String,
    pub contact: String,
    pub include_diagnostics: bool,
    pub diagnostics_summary: Option<Value>,
}

fn now_epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn account_file_path(data_dir: &Path) -> PathBuf {
    data_dir.join("fwpt_account.json")
}

fn detect_channel() -> &'static str {
    #[cfg(target_env = "ohos")]
    {
        "harmonyos"
    }
    #[cfg(not(target_env = "ohos"))]
    {
        "desktop"
    }
}

fn detect_os() -> &'static str {
    #[cfg(target_env = "ohos")]
    {
        "harmonyos"
    }
    #[cfg(not(target_env = "ohos"))]
    {
        std::env::consts::OS
    }
}

fn save_account(storage: &StorageManager, acc: &StoredAccount) -> Result<(), String> {
    let mut disk = acc.clone();
    if !disk.access_token.is_empty() && !VaultCrypto::is_encrypted(&disk.access_token) {
        disk.access_token = storage
            .encrypt_secret(&disk.access_token)
            .map_err(|e| format!("加密账号令牌失败: {e}"))?;
    }
    if !disk.refresh_token.is_empty() && !VaultCrypto::is_encrypted(&disk.refresh_token) {
        disk.refresh_token = storage
            .encrypt_secret(&disk.refresh_token)
            .map_err(|e| format!("加密刷新令牌失败: {e}"))?;
    }
    let path = account_file_path(storage.data_dir());
    let raw = serde_json::to_vec_pretty(&disk).map_err(|e| e.to_string())?;
    write_atomic_bytes(&path, &raw, true).map_err(|e| format!("保存账号会话失败: {e}"))?;
    Ok(())
}

fn load_account(storage: &StorageManager) -> Option<StoredAccount> {
    let path = account_file_path(storage.data_dir());
    let raw = fs::read_to_string(&path).ok()?;
    let mut acc = serde_json::from_str::<StoredAccount>(&raw).ok()?;
    let mut needs_migration = false;

    if !acc.access_token.is_empty() {
        if VaultCrypto::is_encrypted(&acc.access_token) {
            acc.access_token = storage.decrypt_secret(&acc.access_token).ok()?;
        } else {
            needs_migration = true;
        }
    }
    if !acc.refresh_token.is_empty() {
        if VaultCrypto::is_encrypted(&acc.refresh_token) {
            acc.refresh_token = storage.decrypt_secret(&acc.refresh_token).ok()?;
        } else {
            needs_migration = true;
        }
    }
    if needs_migration {
        let _ = save_account(storage, &acc);
    }
    Some(acc)
}

fn clear_account_file(storage: &StorageManager) {
    let _ = fs::remove_file(account_file_path(storage.data_dir()));
}

fn to_public(acc: Option<&StoredAccount>) -> AccountPublicView {
    match acc {
        Some(a) if !a.access_token.is_empty() => AccountPublicView {
            logged_in: true,
            sub: a.sub.clone(),
            name: a.name.clone(),
            email: a.email.clone(),
            role: a.role.clone(),
        },
        _ => AccountPublicView {
            logged_in: false,
            sub: String::new(),
            name: String::new(),
            email: String::new(),
            role: String::new(),
        },
    }
}

fn make_pkce_pair() -> (String, String, String) {
    let raw = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let verifier = raw[..52].to_string();
    let digest = Sha256::digest(verifier.as_bytes());
    let challenge = URL_SAFE_NO_PAD.encode(digest);
    let state = Uuid::new_v4().simple().to_string();
    (verifier, challenge, state)
}

fn build_client(max_redirects: usize) -> Result<reqwest::Client, String> {
    ensure_rustls_ring_provider();
    let policy = if max_redirects == 0 {
        Policy::none()
    } else {
        Policy::limited(max_redirects)
    };
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20))
        .redirect(policy)
        .user_agent(format!("ArcShell/{APP_VERSION}"))
        .build()
        .map_err(|e| format!("初始化网络客户端失败: {e}"))
}

fn extract_query_param(url_str: &str, key: &str) -> Option<String> {
    let query = url_str.split_once('?')?.1.split('#').next().unwrap_or("");
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key && !v.is_empty() {
                return Some(v.to_string());
            }
        }
    }
    None
}

async fn read_json_response(resp: reqwest::Response) -> Result<(u16, Value), String> {
    let status = resp.status().as_u16();
    let txt = resp.text().await.unwrap_or_default();
    let val = serde_json::from_str::<Value>(&txt).unwrap_or_else(|_| json!({ "raw": txt }));
    Ok((status, val))
}

async fn direct_pkce_auth(
    storage: &StorageManager,
    is_register: bool,
    payload_extra: Value,
) -> Result<AccountPublicView, String> {
    let (verifier, challenge, state) = make_pkce_pair();
    let client = build_client(0)?;

    let auth_url = format!(
        "{AUTH_BASE}/authorize?client_id={CLIENT_ID}&redirect_uri={}&response_type=code&scope=openid+profile+email+offline_access&code_challenge={challenge}&code_challenge_method=S256&state={state}&prompt=login",
        REDIRECT_URI.replace(':', "%3A").replace('/', "%2F"),
    );
    let auth_resp = client
        .get(&auth_url)
        .send()
        .await
        .map_err(|e| format!("无法连接 FWPT 认证中心: {e}"))?;

    let mut csrf = String::new();
    for hdr in auth_resp.headers().get_all(SET_COOKIE) {
        if let Ok(hdr_str) = hdr.to_str() {
            for seg in hdr_str.split(';') {
                let s = seg.trim();
                if let Some(val) = s.strip_prefix("fwpt_auth_csrf=") {
                    csrf = val.trim().to_string();
                    break;
                }
            }
        }
        if !csrf.is_empty() {
            break;
        }
    }
    if csrf.is_empty() {
        return Err("未能获取认证会话令牌，请稍后重试".into());
    }

    let mut body = payload_extra;
    if let Some(obj) = body.as_object_mut() {
        obj.insert("client_id".into(), json!(CLIENT_ID));
        obj.insert("redirect_uri".into(), json!(REDIRECT_URI));
        obj.insert("state".into(), json!(state));
        obj.insert("code_challenge".into(), json!(challenge));
        obj.insert("scope".into(), json!("openid profile email offline_access"));
        obj.insert("csrf_token".into(), json!(csrf));
    }

    let submit_url = if is_register {
        format!("{AUTH_BASE}/register")
    } else {
        format!("{AUTH_BASE}/login")
    };
    let submit_resp = client
        .post(&submit_url)
        .header("Cookie", format!("fwpt_auth_csrf={csrf}"))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("网络连接失败: {e}"))?;
    let (st, val) = read_json_response(submit_resp).await?;
    if st != 200 || val.get("code").and_then(|v| v.as_i64()).unwrap_or(-1) != 0 {
        let msg = val
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("认证失败，请核对账号信息");
        return Err(msg.to_string());
    }

    let redir = val
        .get("redirect_to")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "认证服务未返回授权码".to_string())?;
    let returned_state = extract_query_param(redir, "state")
        .ok_or_else(|| "回调地址缺少 OAuth state 校验参数".to_string())?;
    if returned_state != state {
        return Err("OAuth state 校验失败（可能存在 CSRF 或会话错乱），请重试登录".into());
    }
    let code =
        extract_query_param(redir, "code").ok_or_else(|| "回调地址缺少授权码".to_string())?;

    let tok_resp = client
        .post(format!("{AUTH_BASE}/token"))
        .json(&json!({
            "grant_type": "authorization_code",
            "code": code,
            "client_id": CLIENT_ID,
            "redirect_uri": REDIRECT_URI,
            "code_verifier": verifier,
        }))
        .send()
        .await
        .map_err(|e| format!("网络连接失败: {e}"))?;
    let (t_st, tok_val) = read_json_response(tok_resp).await?;
    if t_st != 200 {
        let msg = tok_val
            .get("error_description")
            .or_else(|| tok_val.get("message"))
            .and_then(|v| v.as_str())
            .unwrap_or("签发登录令牌失败");
        return Err(msg.to_string());
    }

    let access_token = tok_val
        .get("access_token")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let refresh_token = tok_val
        .get("refresh_token")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let expires_in = tok_val
        .get("expires_in")
        .and_then(|v| v.as_u64())
        .unwrap_or(900);
    let user = tok_val.get("user").cloned().unwrap_or_else(|| json!({}));

    let stored = StoredAccount {
        sub: user.get("sub").and_then(|v| v.as_str()).unwrap_or("").into(),
        name: user.get("name").and_then(|v| v.as_str()).unwrap_or("").into(),
        email: user
            .get("email")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .into(),
        role: user
            .get("role")
            .and_then(|v| v.as_str())
            .unwrap_or("USER")
            .into(),
        access_token,
        refresh_token,
        expires_at: now_epoch_secs().saturating_add(expires_in),
    };
    save_account(storage, &stored)?;
    Ok(to_public(Some(&stored)))
}

async fn ensure_valid_access_token(storage: &StorageManager) -> Result<StoredAccount, String> {
    let mut acc =
        load_account(storage).ok_or_else(|| "请先登录 FWPT 通行证账号".to_string())?;
    if now_epoch_secs().saturating_add(60) < acc.expires_at && !acc.access_token.is_empty() {
        return Ok(acc);
    }
    if acc.refresh_token.is_empty() {
        return Err("登录会话已过期，请重新登录 FWPT 账号".into());
    }
    let client = build_client(0)?;
    let resp = client
        .post(format!("{AUTH_BASE}/token"))
        .json(&json!({
            "grant_type": "refresh_token",
            "client_id": CLIENT_ID,
            "refresh_token": acc.refresh_token,
        }))
        .send()
        .await
        .map_err(|e| format!("网络连接失败: {e}"))?;
    let (st, val) = read_json_response(resp).await?;
    if st != 200 {
        clear_account_file(storage);
        return Err("登录会话已失效，请重新登录 FWPT 账号".into());
    }
    if let Some(at) = val.get("access_token").and_then(|v| v.as_str()) {
        acc.access_token = at.to_string();
    }
    if let Some(rt) = val.get("refresh_token").and_then(|v| v.as_str()) {
        acc.refresh_token = rt.to_string();
    }
    let exp = val
        .get("expires_in")
        .and_then(|v| v.as_u64())
        .unwrap_or(900);
    acc.expires_at = now_epoch_secs().saturating_add(exp);
    save_account(storage, &acc)?;
    Ok(acc)
}

pub fn get_account_public(storage: &StorageManager) -> AccountPublicView {
    to_public(load_account(storage).as_ref())
}

pub async fn login_direct(
    storage: &StorageManager,
    account: String,
    password: String,
) -> Result<AccountPublicView, String> {
    if account.trim().is_empty() || password.is_empty() {
        return Err("请输入账号与密码".into());
    }
    direct_pkce_auth(
        storage,
        false,
        json!({ "account": account.trim(), "password": password }),
    )
    .await
}

pub async fn register_direct(
    storage: &StorageManager,
    username: String,
    password: String,
    email: String,
) -> Result<AccountPublicView, String> {
    if username.trim().len() < 3 || password.len() < 6 {
        return Err("用户名至少 3 位，密码至少 6 位".into());
    }
    direct_pkce_auth(
        storage,
        true,
        json!({
            "username": username.trim(),
            "password": password,
            "email": email.trim(),
        }),
    )
    .await
}

pub fn logout(storage: &StorageManager) {
    clear_account_file(storage);
}

pub async fn delete_account(storage: &StorageManager, password: String) -> Result<String, String> {
    if password.is_empty() {
        return Err("请输入当前登录密码以确认注销".into());
    }
    let acc = ensure_valid_access_token(storage).await?;
    let client = build_client(0)?;
    let resp = client
        .post(format!("{AUTH_BASE}/delete-account"))
        .bearer_auth(&acc.access_token)
        .json(&json!({ "password": password, "confirm": "DELETE" }))
        .send()
        .await
        .map_err(|e| format!("网络连接失败: {e}"))?;
    let (st, val) = read_json_response(resp).await?;
    if st != 200 || val.get("code").and_then(|v| v.as_i64()).unwrap_or(-1) != 0 {
        let msg = val
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("注销账号失败，请核对当前密码");
        return Err(msg.to_string());
    }
    clear_account_file(storage);
    Ok(val
        .get("message")
        .and_then(|v| v.as_str())
        .unwrap_or("账号已永久注销")
        .to_string())
}

pub async fn submit_feedback(
    storage: &StorageManager,
    input: FeedbackSubmitInput,
) -> Result<Value, String> {
    let acc = ensure_valid_access_token(storage).await?;
    let content = input.content.trim();
    if content.chars().count() < 4 {
        return Err("反馈内容请至少填写 4 个字".into());
    }
    let client = build_client(3)?;
    let os_name = detect_os();
    let payload = json!({
        "app_key": "arcshell",
        "app_name": "ArcShell",
        "category": input.category,
        "rating": input.rating.clamp(1, 5),
        "title": input.title.trim(),
        "content": content,
        "contact": input.contact.trim(),
        "app_version": APP_VERSION,
        "os": os_name,
        "arch": std::env::consts::ARCH,
        "channel": detect_channel(),
        "diagnostics": if input.include_diagnostics {
            input.diagnostics_summary.unwrap_or_else(|| json!({
                "app": "ArcShell",
                "version": APP_VERSION,
                "os": os_name,
                "arch": std::env::consts::ARCH
            }))
        } else {
            json!("")
        }
    });
    let resp = client
        .post(format!("{FEEDBACK_BASE}/submit"))
        .bearer_auth(&acc.access_token)
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("网络连接失败: {e}"))?;
    let (st, val) = read_json_response(resp).await?;
    if st != 200 || val.get("code").and_then(|v| v.as_str()) != Some("00000") {
        let msg = val
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("提交反馈失败，请检查登录状态后重试");
        return Err(msg.to_string());
    }
    Ok(val)
}

pub async fn list_my_feedbacks(storage: &StorageManager) -> Result<Value, String> {
    let acc = ensure_valid_access_token(storage).await?;
    let client = build_client(3)?;
    let resp = client
        .get(format!("{FEEDBACK_BASE}/mine?app_key=arcshell"))
        .bearer_auth(&acc.access_token)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("网络连接失败: {e}"))?;
    let (st, val) = read_json_response(resp).await?;
    if st != 200 || val.get("code").and_then(|v| v.as_str()) != Some("00000") {
        let msg = val
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("查询反馈列表失败");
        return Err(msg.to_string());
    }
    Ok(val
        .get("data")
        .cloned()
        .unwrap_or_else(|| json!({ "items": [], "unread_count": 0 })))
}

pub async fn mark_feedback_read(
    storage: &StorageManager,
    feedback_id: Option<i64>,
    all: bool,
) -> Result<(), String> {
    let acc = ensure_valid_access_token(storage).await?;
    let client = build_client(3)?;
    let resp = client
        .post(format!("{FEEDBACK_BASE}/mark-read"))
        .bearer_auth(&acc.access_token)
        .json(&json!({ "id": feedback_id, "all": all }))
        .send()
        .await
        .map_err(|e| format!("网络连接失败: {e}"))?;
    let _ = read_json_response(resp).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_code_and_state_from_redirect_uri() {
        let u = "http://127.0.0.1:41889/callback?code=abc123XYZ&state=st99";
        assert_eq!(extract_query_param(u, "code").as_deref(), Some("abc123XYZ"));
        assert_eq!(extract_query_param(u, "state").as_deref(), Some("st99"));
        assert_eq!(extract_query_param(u, "missing"), None);
    }

    #[test]
    fn account_tokens_are_encrypted_at_rest_and_legacy_migrates() {
        let dir = std::env::temp_dir().join(format!("arcshell-acc-test-{}", Uuid::new_v4()));
        let storage = StorageManager::init(dir.clone()).unwrap();
        let acc = StoredAccount {
            sub: "u-1".into(),
            name: "Alice".into(),
            email: "alice@example.com".into(),
            role: "USER".into(),
            access_token: "plain-access-secret".into(),
            refresh_token: "plain-refresh-secret".into(),
            expires_at: 9_999_999_999,
        };
        save_account(&storage, &acc).unwrap();
        let raw = fs::read_to_string(account_file_path(&dir)).unwrap();
        assert!(!raw.contains("plain-access-secret"));
        assert!(!raw.contains("plain-refresh-secret"));
        assert!(raw.contains("enc:v1:"));

        let loaded = load_account(&storage).unwrap();
        assert_eq!(loaded.access_token, "plain-access-secret");
        assert_eq!(loaded.refresh_token, "plain-refresh-secret");

        // Write legacy plaintext file and verify automatic migration on load
        fs::write(
            account_file_path(&dir),
            serde_json::to_string_pretty(&acc).unwrap(),
        )
        .unwrap();
        let migrated = load_account(&storage).unwrap();
        assert_eq!(migrated.access_token, "plain-access-secret");
        let after = fs::read_to_string(account_file_path(&dir)).unwrap();
        assert!(!after.contains("plain-access-secret"));
        let _ = fs::remove_dir_all(&dir);
    }
}
