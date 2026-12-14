use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use zeroize::Zeroize;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum AuthType {
    #[default]
    Password,
    PrivateKey,
    Agent,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum HostProtocol {
    #[default]
    Ssh,
    Telnet,
    Serial,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum TunnelKind {
    #[default]
    Local,
    Remote,
    Dynamic,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SavedTunnelSpec {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub kind: TunnelKind,
    #[serde(default = "default_tunnel_local_host")]
    pub local_host: String,
    pub local_port: u16,
    #[serde(default)]
    pub remote_host: String,
    #[serde(default)]
    pub remote_port: u16,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LoginTriggerRule {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    /// Pattern to wait for in terminal output (ANSI escape sequences are stripped before matching).
    #[serde(default)]
    pub expect: String,
    /// Text to send when `expect` matches. Supports `{{password}}`, `{{totp}}`, `{{username}}`, `{{host}}`.
    /// When `mask_secret` is true, encrypted in vault on disk and masked in `HostPublicView`.
    #[serde(default)]
    pub send: String,
    #[serde(default)]
    pub is_regex: bool,
    #[serde(default = "default_true")]
    pub auto_enter: bool,
    #[serde(default = "default_true")]
    pub once: bool,
    #[serde(default)]
    pub mask_secret: bool,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostConfig {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_host_group")]
    pub group: String,
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub auth_type: AuthType,
    /// Encrypted in storage; plaintext only across active IPC create/update requests.
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub private_key_path: Option<String>,
    #[serde(default)]
    pub private_key_pem: Option<String>,
    #[serde(default)]
    pub passphrase: Option<String>,
    /// Optional Base32 TOTP secret (encrypted in vault) for automatic 2FA/OTP filling.
    #[serde(default)]
    pub totp_secret: Option<String>,
    #[serde(default)]
    pub jump_host_id: Option<String>,
    #[serde(default = "default_color_tag")]
    pub color_tag: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default = "default_keepalive")]
    pub keepalive_sec: u64,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub protocol: HostProtocol,
    #[serde(default)]
    pub proxy_url: Option<String>,
    #[serde(default)]
    pub startup_command: Option<String>,
    #[serde(default)]
    pub term_type: Option<String>,
    /// Character encoding for terminal & SFTP filenames: "utf-8" (default), "gbk", "gb18030", "big5".
    #[serde(default)]
    pub encoding: Option<String>,
    /// Enable legacy SSH KEX/MAC/Cipher algorithms (diffie-hellman-group14-sha1, etc.) for older network devices.
    #[serde(default)]
    pub legacy_compat: bool,
    /// Enable SSH Agent Forwarding (`ssh -A`) for this host's shell sessions.
    #[serde(default)]
    pub forward_agent: bool,
    /// Baud rate for Serial protocol sessions (default 115200).
    #[serde(default)]
    pub serial_baud: Option<u32>,
    /// Data bits for Serial protocol sessions (5/6/7/8, default 8).
    #[serde(default)]
    pub serial_data_bits: Option<u8>,
    /// Parity for Serial protocol sessions ("none" | "odd" | "even", default "none").
    #[serde(default)]
    pub serial_parity: Option<String>,
    /// Stop bits for Serial protocol sessions (1 | 2, default 1).
    #[serde(default)]
    pub serial_stop_bits: Option<u8>,
    /// Flow control for Serial protocol sessions ("none" | "hardware" | "software", default "none").
    #[serde(default)]
    pub serial_flow_control: Option<String>,
    #[serde(default)]
    pub auto_tunnels: Vec<SavedTunnelSpec>,
    /// Post-connect Expect/Send interactive login triggers (e.g., sudo su -, bastion menus, switch paging).
    #[serde(default)]
    pub login_triggers: Vec<LoginTriggerRule>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub last_connected_at: Option<i64>,
}

fn default_host_group() -> String {
    "Default".to_string()
}

fn default_ssh_port() -> u16 {
    22
}

fn default_color_tag() -> String {
    "#38BDF8".to_string()
}

fn default_keepalive() -> u64 {
    15
}

fn zeroize_opt_string(opt: &mut Option<String>) {
    if let Some(s) = opt.as_mut() {
        s.zeroize();
    }
}

impl Drop for HostConfig {
    fn drop(&mut self) {
        zeroize_opt_string(&mut self.password);
        zeroize_opt_string(&mut self.private_key_pem);
        zeroize_opt_string(&mut self.passphrase);
        zeroize_opt_string(&mut self.totp_secret);
        zeroize_opt_string(&mut self.proxy_url);
        for rule in &mut self.login_triggers {
            if rule.mask_secret {
                rule.send.zeroize();
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostPublicView {
    pub id: String,
    pub name: String,
    pub group: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: AuthType,
    pub has_password: bool,
    pub private_key_path: Option<String>,
    pub has_private_key_pem: bool,
    pub has_passphrase: bool,
    #[serde(default)]
    pub has_totp_secret: bool,
    pub jump_host_id: Option<String>,
    pub color_tag: String,
    pub tags: Vec<String>,
    pub keepalive_sec: u64,
    pub notes: Option<String>,
    pub protocol: HostProtocol,
    pub proxy_url: Option<String>,
    #[serde(default)]
    pub has_proxy_credentials: bool,
    pub startup_command: Option<String>,
    pub term_type: Option<String>,
    #[serde(default)]
    pub encoding: Option<String>,
    #[serde(default)]
    pub legacy_compat: bool,
    #[serde(default)]
    pub forward_agent: bool,
    #[serde(default)]
    pub serial_baud: Option<u32>,
    #[serde(default)]
    pub serial_data_bits: Option<u8>,
    #[serde(default)]
    pub serial_parity: Option<String>,
    #[serde(default)]
    pub serial_stop_bits: Option<u8>,
    #[serde(default)]
    pub serial_flow_control: Option<String>,
    pub auto_tunnels: Vec<SavedTunnelSpec>,
    #[serde(default)]
    pub login_triggers: Vec<LoginTriggerRule>,
    pub created_at: i64,
    pub last_connected_at: Option<i64>,
}

impl From<&HostConfig> for HostPublicView {
    fn from(h: &HostConfig) -> Self {
        let public_triggers = h
            .login_triggers
            .iter()
            .map(|r| {
                let mut cloned = r.clone();
                if cloned.mask_secret && !cloned.send.is_empty() {
                    cloned.send = String::new();
                }
                cloned
            })
            .collect();
        Self {
            id: h.id.clone(),
            name: h.name.clone(),
            group: h.group.clone(),
            host: h.host.clone(),
            port: h.port,
            username: h.username.clone(),
            auth_type: h.auth_type.clone(),
            has_password: h.password.as_deref().is_some_and(|s| !s.is_empty()),
            private_key_path: h.private_key_path.clone(),
            has_private_key_pem: h.private_key_pem.as_deref().is_some_and(|s| !s.is_empty()),
            has_passphrase: h.passphrase.as_deref().is_some_and(|s| !s.is_empty()),
            has_totp_secret: h.totp_secret.as_deref().is_some_and(|s| !s.is_empty()),
            jump_host_id: h.jump_host_id.clone(),
            color_tag: h.color_tag.clone(),
            tags: h.tags.clone(),
            keepalive_sec: h.keepalive_sec,
            notes: h.notes.clone(),
            protocol: h.protocol.clone(),
            proxy_url: h.proxy_url.clone(),
            has_proxy_credentials: false,
            startup_command: h.startup_command.clone(),
            term_type: h.term_type.clone(),
            encoding: h.encoding.clone(),
            legacy_compat: h.legacy_compat,
            forward_agent: h.forward_agent,
            serial_baud: h.serial_baud,
            serial_data_bits: h.serial_data_bits,
            serial_parity: h.serial_parity.clone(),
            serial_stop_bits: h.serial_stop_bits,
            serial_flow_control: h.serial_flow_control.clone(),
            auto_tunnels: h.auto_tunnels.clone(),
            login_triggers: public_triggers,
            created_at: h.created_at,
            last_connected_at: h.last_connected_at,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostInput {
    pub id: Option<String>,
    pub name: String,
    pub group: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: AuthType,
    pub password: Option<String>,
    pub private_key_path: Option<String>,
    pub private_key_pem: Option<String>,
    pub passphrase: Option<String>,
    #[serde(default)]
    pub totp_secret: Option<String>,
    pub jump_host_id: Option<String>,
    pub color_tag: Option<String>,
    pub tags: Option<Vec<String>>,
    pub keepalive_sec: Option<u64>,
    pub notes: Option<String>,
    #[serde(default)]
    pub protocol: HostProtocol,
    #[serde(default)]
    pub proxy_url: Option<String>,
    #[serde(default)]
    pub startup_command: Option<String>,
    #[serde(default)]
    pub term_type: Option<String>,
    #[serde(default)]
    pub encoding: Option<String>,
    #[serde(default)]
    pub legacy_compat: bool,
    #[serde(default)]
    pub forward_agent: bool,
    #[serde(default)]
    pub serial_baud: Option<u32>,
    #[serde(default)]
    pub serial_data_bits: Option<u8>,
    #[serde(default)]
    pub serial_parity: Option<String>,
    #[serde(default)]
    pub serial_stop_bits: Option<u8>,
    #[serde(default)]
    pub serial_flow_control: Option<String>,
    #[serde(default)]
    pub auto_tunnels: Vec<SavedTunnelSpec>,
    #[serde(default)]
    pub login_triggers: Vec<LoginTriggerRule>,
}

impl Drop for HostInput {
    fn drop(&mut self) {
        zeroize_opt_string(&mut self.password);
        zeroize_opt_string(&mut self.private_key_pem);
        zeroize_opt_string(&mut self.passphrase);
        zeroize_opt_string(&mut self.totp_secret);
        zeroize_opt_string(&mut self.proxy_url);
        for rule in &mut self.login_triggers {
            if rule.mask_secret {
                rule.send.zeroize();
            }
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickConnectRequest {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: AuthType,
    pub password: Option<String>,
    pub private_key_path: Option<String>,
    pub private_key_pem: Option<String>,
    pub passphrase: Option<String>,
    #[serde(default)]
    pub totp_secret: Option<String>,
    pub jump_host_id: Option<String>,
    pub keepalive_sec: Option<u64>,
    #[serde(default)]
    pub protocol: HostProtocol,
    #[serde(default)]
    pub proxy_url: Option<String>,
    #[serde(default)]
    pub startup_command: Option<String>,
    #[serde(default)]
    pub term_type: Option<String>,
    #[serde(default)]
    pub encoding: Option<String>,
    #[serde(default)]
    pub legacy_compat: bool,
    #[serde(default)]
    pub forward_agent: bool,
    #[serde(default)]
    pub serial_baud: Option<u32>,
    #[serde(default)]
    pub serial_data_bits: Option<u8>,
    #[serde(default)]
    pub serial_parity: Option<String>,
    #[serde(default)]
    pub serial_stop_bits: Option<u8>,
    #[serde(default)]
    pub serial_flow_control: Option<String>,
    #[serde(default)]
    pub auto_tunnels: Vec<SavedTunnelSpec>,
    #[serde(default)]
    pub login_triggers: Vec<LoginTriggerRule>,
}

impl Drop for QuickConnectRequest {
    fn drop(&mut self) {
        zeroize_opt_string(&mut self.password);
        zeroize_opt_string(&mut self.private_key_pem);
        zeroize_opt_string(&mut self.passphrase);
        zeroize_opt_string(&mut self.totp_secret);
        zeroize_opt_string(&mut self.proxy_url);
        for rule in &mut self.login_triggers {
            if rule.mask_secret {
                rule.send.zeroize();
            }
        }
    }
}

impl QuickConnectRequest {
    pub fn into_host_config(mut self) -> HostConfig {
        let host = std::mem::take(&mut self.host);
        let username = std::mem::take(&mut self.username);
        let auth_type = self.auth_type.clone();
        let password = self.password.take();
        let private_key_path = self.private_key_path.take();
        let private_key_pem = self.private_key_pem.take();
        let passphrase = self.passphrase.take();
        let totp_secret = self.totp_secret.take();
        let jump_host_id = self.jump_host_id.take();
        let protocol = self.protocol.clone();
        let proxy_url = self.proxy_url.take();
        let startup_command = self.startup_command.take();
        let term_type = self.term_type.take();
        let encoding = self.encoding.take();
        let legacy_compat = self.legacy_compat;
        let forward_agent = self.forward_agent;
        let serial_baud = self.serial_baud;
        let serial_data_bits = self.serial_data_bits;
        let serial_parity = self.serial_parity.take();
        let serial_stop_bits = self.serial_stop_bits;
        let serial_flow_control = self.serial_flow_control.take();
        let auto_tunnels = std::mem::take(&mut self.auto_tunnels);
        let login_triggers = std::mem::take(&mut self.login_triggers);
        let default_port = match protocol {
            HostProtocol::Telnet => 23,
            HostProtocol::Ssh => 22,
            HostProtocol::Serial => 0,
        };
        let label = if username.is_empty() {
            host.clone()
        } else {
            format!("{username}@{host}")
        };
        HostConfig {
            id: format!("quick-{}", uuid::Uuid::new_v4()),
            name: label,
            group: "Quick".into(),
            host,
            port: if self.port == 0 { default_port } else { self.port },
            username,
            auth_type,
            password,
            private_key_path,
            private_key_pem,
            passphrase,
            totp_secret,
            jump_host_id,
            color_tag: "#38BDF8".into(),
            tags: vec![],
            keepalive_sec: self.keepalive_sec.unwrap_or(15),
            notes: None,
            protocol,
            proxy_url,
            startup_command,
            term_type,
            encoding,
            legacy_compat,
            forward_agent,
            serial_baud,
            serial_data_bits,
            serial_parity,
            serial_stop_bits,
            serial_flow_control,
            auto_tunnels,
            login_triggers,
            created_at: 0,
            last_connected_at: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snippet {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_true")]
    pub auto_enter: bool,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub shortcut: Option<String>,
    #[serde(default)]
    pub favorite: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_symlink: bool,
    #[serde(default)]
    pub link_target: Option<String>,
    pub size: u64,
    pub permissions_octal: String,
    pub permissions_str: String,
    pub modified_ts: i64,
    pub owner: String,
    pub group: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalFsEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified_ts: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalRootItem {
    pub label: String,
    pub path: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveSessionSummary {
    pub session_id: String,
    pub host_label: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub home_dir: String,
    #[serde(default)]
    pub source_host_id: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum McpHostAccessMode {
    #[default]
    Inherit,
    Ask,
    Allow,
    Readonly,
    Deny,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum McpDefaultPolicy {
    #[default]
    Ask,
    Readonly,
    Allow,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord, Default)]
#[serde(rename_all = "snake_case")]
pub enum McpRiskLevel {
    #[default]
    Low,
    Medium,
    High,
    Critical,
}

impl McpRiskLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Critical => "critical",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum McpApprovalScope {
    Deny,
    Once,
    Session,
    Host30m,
    CommandPattern,
}

impl McpApprovalScope {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Deny => "deny",
            Self::Once => "once",
            Self::Session => "session",
            Self::Host30m => "host_30m",
            Self::CommandPattern => "command_pattern",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum McpPolicyDecision {
    Allow,
    Ask,
    Deny,
}

impl McpPolicyDecision {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Allow => "allow",
            Self::Ask => "ask",
            Self::Deny => "deny",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpApprovedPattern {
    pub id: String,
    #[serde(default)]
    pub host_id: Option<String>,
    pub tool: String,
    pub command_prefix: String,
    #[serde(default)]
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpApprovalPromptEvent {
    pub prompt_id: String,
    pub client_name: String,
    pub tool: String,
    pub host_id: Option<String>,
    pub host_label: String,
    pub host_group: String,
    pub host_tags: Vec<String>,
    pub risk_level: McpRiskLevel,
    pub risk_reasons: Vec<String>,
    pub command_preview: String,
    pub suggested_pattern: Option<String>,
    pub allow_remember_pattern: bool,
    pub allow_host_30m: bool,
    pub timeout_sec: u64,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpAuditChainStatus {
    pub valid: bool,
    pub count: usize,
    pub broken_index: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpAuditEntry {
    pub id: String,
    pub timestamp_ms: i64,
    pub tool: String,
    pub summary: String,
    pub ok: bool,
    pub error: Option<String>,
    pub duration_ms: u64,
    #[serde(default)]
    pub client_name: String,
    #[serde(default)]
    pub host_id: Option<String>,
    #[serde(default)]
    pub host_label: String,
    #[serde(default)]
    pub risk_level: String,
    #[serde(default)]
    pub decision: String,
    #[serde(default)]
    pub approval_scope: Option<String>,
    #[serde(default)]
    pub prev_hash: String,
    #[serde(default)]
    pub entry_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerStatus {
    pub enabled: bool,
    pub running: bool,
    pub url: String,
    pub bind_host: String,
    pub port: u16,
    pub auth_token: String,
    pub allow_exec: bool,
    pub allow_sftp_write: bool,
    pub auto_trust_known_hosts: bool,
    #[serde(default)]
    pub default_policy: McpDefaultPolicy,
    #[serde(default)]
    pub allow_adhoc_connect: bool,
    #[serde(default = "default_true")]
    pub require_approval_for_high_risk: bool,
    #[serde(default = "default_true")]
    pub redact_output_secrets: bool,
    #[serde(default = "default_true")]
    pub audit_chain_valid: bool,
    #[serde(default)]
    pub audit_count: usize,
    pub tool_count: usize,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TransferDirection {
    Upload,
    Download,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TransferStatus {
    Queued,
    Running,
    Paused,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferProgressEvent {
    pub task_id: String,
    pub session_id: String,
    pub direction: TransferDirection,
    pub local_path: String,
    pub remote_path: String,
    pub file_name: String,
    pub bytes_transferred: u64,
    pub total_bytes: u64,
    pub speed_bps: u64,
    pub status: TransferStatus,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetInterfaceMetric {
    pub name: String,
    pub rx_bps: u64,
    pub tx_bps: u64,
    pub rx_total: u64,
    pub tx_total: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskMetric {
    pub filesystem: String,
    pub mount_point: String,
    pub total_kb: u64,
    pub used_kb: u64,
    pub avail_kb: u64,
    pub use_percent: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessMetric {
    pub pid: u32,
    pub user: String,
    pub cpu_percent: f32,
    pub mem_percent: f32,
    pub command: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ListeningPortMetric {
    pub protocol: String,
    pub local_addr: String,
    pub port: u16,
    pub process: String,
    #[serde(default)]
    pub pid: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerMetrics {
    pub session_id: String,
    pub timestamp_ms: i64,
    pub rtt_ms: u64,
    pub hostname: String,
    pub os_name: String,
    pub kernel: String,
    pub arch: String,
    pub uptime_sec: u64,
    pub cpu_percent: f32,
    pub cpu_cores: Vec<f32>,
    pub cpu_model: String,
    pub load_avg: [f32; 3],
    pub mem_total_kb: u64,
    pub mem_used_kb: u64,
    pub mem_cached_kb: u64,
    pub swap_total_kb: u64,
    pub swap_used_kb: u64,
    pub net_rx_bps: u64,
    pub net_tx_bps: u64,
    pub net_rx_total: u64,
    pub net_tx_total: u64,
    pub net_interfaces: Vec<NetInterfaceMetric>,
    pub disks: Vec<DiskMetric>,
    pub processes: Vec<ProcessMetric>,
    pub tcp_established: u32,
    #[serde(default)]
    pub listening_ports: Vec<ListeningPortMetric>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HighlightRule {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub pattern: String,
    #[serde(default = "default_color_tag")]
    pub color: String,
    #[serde(default)]
    pub background: Option<String>,
    #[serde(default)]
    pub bold: bool,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub is_regex: bool,
}

pub fn default_highlight_rules() -> Vec<HighlightRule> {
    vec![
        HighlightRule {
            id: "hl-error".to_string(),
            name: "Errors & Fatal".to_string(),
            pattern: r"\b(?:ERROR|FATAL|PANIC|CRITICAL|Exception|Traceback)\b".to_string(),
            color: "#F43F5E".to_string(),
            background: None,
            bold: true,
            enabled: true,
            is_regex: true,
        },
        HighlightRule {
            id: "hl-warn".to_string(),
            name: "Warnings".to_string(),
            pattern: r"\b(?:WARN|WARNING|DEPRECATED)\b".to_string(),
            color: "#F59E0B".to_string(),
            background: None,
            bold: true,
            enabled: true,
            is_regex: true,
        },
        HighlightRule {
            id: "hl-success".to_string(),
            name: "Success & Ready".to_string(),
            pattern: r"\b(?:SUCCESS|OK|READY|PASSED|CONNECTED|ACTIVE)\b".to_string(),
            color: "#10B981".to_string(),
            background: None,
            bold: false,
            enabled: true,
            is_regex: true,
        },
        HighlightRule {
            id: "hl-ipv4".to_string(),
            name: "IPv4 Addresses".to_string(),
            pattern: r"\b(?:\d{1,3}\.){3}\d{1,3}\b".to_string(),
            color: "#38BDF8".to_string(),
            background: None,
            bold: false,
            enabled: true,
            is_regex: true,
        },
        HighlightRule {
            id: "hl-http-err".to_string(),
            name: "HTTP 4xx/5xx".to_string(),
            pattern: r"\b[45]\d{2}\b".to_string(),
            color: "#FB7185".to_string(),
            background: None,
            bold: true,
            enabled: true,
            is_regex: true,
        },
    ]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default = "default_config_version")]
    pub config_version: u32,
    #[serde(default = "default_ui_theme")]
    pub theme: String,
    #[serde(default = "default_term_theme")]
    pub terminal_theme: String,
    #[serde(default = "default_font_family")]
    pub font_family: String,
    #[serde(default = "default_font_size")]
    pub font_size: u16,
    #[serde(default = "default_line_height")]
    pub line_height: f32,
    #[serde(default = "default_cursor_style")]
    pub cursor_style: String,
    /// Terminal scrollback buffer per pane, in lines (UI clamps to 1,000..=100,000).
    #[serde(default = "default_terminal_scrollback")]
    pub terminal_scrollback: u32,
    #[serde(default = "default_telemetry_interval")]
    pub telemetry_interval_ms: u64,
    #[serde(default)]
    pub default_download_dir: String,
    #[serde(default)]
    pub sftp_show_hidden: bool,
    #[serde(default = "default_true")]
    pub auto_follow_cwd: bool,
    #[serde(default)]
    pub auto_accept_unknown_host_key: bool,
    #[serde(default)]
    pub right_click_paste: bool,
    #[serde(default = "default_true")]
    pub copy_on_select: bool,
    #[serde(default = "default_true")]
    pub paste_confirm_multiline: bool,
    #[serde(default = "default_true")]
    pub compose_bar_open: bool,
    #[serde(default = "default_true")]
    pub quick_command_bar_open: bool,
    #[serde(default = "default_true")]
    pub highlight_enabled: bool,
    #[serde(default = "default_highlight_rules")]
    pub highlight_rules: Vec<HighlightRule>,
    #[serde(default)]
    pub auto_reconnect: bool,
    #[serde(default)]
    pub mcp: McpSettings,
    #[serde(default = "default_true")]
    pub check_updates: bool,
    #[serde(default = "default_update_channel")]
    pub update_channel: String,
    #[serde(default)]
    pub privacy_consent_accepted: bool,
    #[serde(default)]
    pub privacy_consent_version: String,
    #[serde(default)]
    pub vault_lock_timeout_min: u32,
    #[serde(default)]
    pub app_lock_pin_hash: Option<String>,
    #[serde(default = "default_locale")]
    pub locale: String,
    #[serde(default = "default_local_shell")]
    pub local_shell: String,
    #[serde(default)]
    pub auto_record_sessions: bool,
    #[serde(default = "default_sftp_concurrency")]
    pub sftp_concurrency: u32,
    #[serde(default = "default_sftp_chunk_size_kb")]
    pub sftp_chunk_size_kb: u32,
    #[serde(default)]
    pub sftp_speed_limit_kbps: u32,
    #[serde(default)]
    pub anonymous_analytics: bool,
    #[serde(default)]
    pub onboarding_completed: bool,
    #[serde(default)]
    pub ai: AiSettings,
    #[serde(default)]
    pub cloud_sync: CloudSyncSettings,
    #[serde(default)]
    pub workspaces: Vec<WorkspaceProfile>,
    #[serde(default)]
    pub sftp_bookmarks: BTreeMap<String, Vec<String>>,
    #[serde(default = "default_true")]
    pub selection_toolbar_enabled: bool,
    #[serde(default = "default_alert_cpu")]
    pub alert_cpu_threshold: u8,
    #[serde(default = "default_alert_mem")]
    pub alert_mem_threshold: u8,
    #[serde(default = "default_alert_disk")]
    pub alert_disk_threshold: u8,
    #[serde(default = "default_true")]
    pub bell_notification_enabled: bool,
}

fn default_alert_cpu() -> u8 {
    85
}

fn default_alert_mem() -> u8 {
    90
}

fn default_alert_disk() -> u8 {
    90
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceProfile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub host_ids: Vec<String>,
    #[serde(default)]
    pub open_sftp: bool,
    #[serde(default)]
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncSettings {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_sync_provider")]
    pub provider: String,
    #[serde(default)]
    pub endpoint_url: String,
    #[serde(default)]
    pub username: String,
    /// Vault-encrypted WebDAV/HTTP password or Bearer token; stripped from public responses.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password_enc: Option<String>,
    #[serde(default)]
    pub has_password: bool,
    /// Vault-encrypted E2EE sync passphrase (Argon2id + AES-256-GCM); stripped from public responses.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub passphrase_enc: Option<String>,
    #[serde(default)]
    pub has_passphrase: bool,
    #[serde(default = "default_sync_remote_file")]
    pub remote_file_name: String,
    #[serde(default = "default_true")]
    pub sync_secrets: bool,
    #[serde(default = "default_true")]
    pub sync_settings: bool,
    #[serde(default)]
    pub last_sync_at: Option<i64>,
    #[serde(default)]
    pub last_sync_direction: Option<String>,
    #[serde(default)]
    pub last_revision: u64,
}

fn default_sync_provider() -> String {
    "webdav".to_string()
}

fn default_sync_remote_file() -> String {
    "arcshell-vault-e2ee.json".to_string()
}

impl Default for CloudSyncSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            provider: default_sync_provider(),
            endpoint_url: String::new(),
            username: String::new(),
            password_enc: None,
            has_password: false,
            passphrase_enc: None,
            has_passphrase: false,
            remote_file_name: default_sync_remote_file(),
            sync_secrets: true,
            sync_settings: true,
            last_sync_at: None,
            last_sync_direction: None,
            last_revision: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncResult {
    pub action: String,
    pub ok: bool,
    pub revision: u64,
    pub hosts_count: usize,
    pub snippets_count: usize,
    pub known_hosts_count: usize,
    pub remote_url: String,
    pub timestamp_sec: i64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CrontabJob {
    pub id: String,
    pub schedule: String,
    pub command: String,
    #[serde(default)]
    pub comment: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiSettings {
    #[serde(default = "default_ai_provider")]
    pub provider: String,
    #[serde(default = "default_ai_base_url")]
    pub base_url: String,
    #[serde(default = "default_ai_model")]
    pub model: String,
    /// Vault-encrypted API key stored on disk; stripped from public responses.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key_enc: Option<String>,
    #[serde(default)]
    pub has_api_key: bool,
    #[serde(default = "default_ai_temperature")]
    pub temperature: f32,
    #[serde(default = "default_ai_max_tokens")]
    pub max_tokens: u32,
    #[serde(default = "default_true")]
    pub redact_context: bool,
}

fn default_ai_provider() -> String {
    "deepseek".to_string()
}
fn default_ai_base_url() -> String {
    "https://api.deepseek.com/v1".to_string()
}
fn default_ai_model() -> String {
    "deepseek-chat".to_string()
}
fn default_ai_temperature() -> f32 {
    0.2
}
fn default_ai_max_tokens() -> u32 {
    1200
}

impl Default for AiSettings {
    fn default() -> Self {
        Self {
            provider: default_ai_provider(),
            base_url: default_ai_base_url(),
            model: default_ai_model(),
            api_key_enc: None,
            has_api_key: false,
            temperature: default_ai_temperature(),
            max_tokens: default_ai_max_tokens(),
            redact_context: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatRequest {
    #[serde(default = "default_ai_mode")]
    pub mode: String,
    pub prompt: String,
    #[serde(default)]
    pub terminal_context: Option<String>,
    #[serde(default)]
    pub host_label: Option<String>,
    #[serde(default)]
    pub os_hint: Option<String>,
    #[serde(default)]
    pub history: Vec<AiChatMessage>,
}

fn default_ai_mode() -> String {
    "chat".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSuggestedCommand {
    pub command: String,
    pub risk_level: McpRiskLevel,
    pub risk_reasons: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatResponse {
    pub reply: String,
    pub model: String,
    pub provider: String,
    pub commands: Vec<AiSuggestedCommand>,
    pub redacted_secret_count: usize,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchExecRequest {
    pub host_ids: Vec<String>,
    pub command: String,
    #[serde(default = "default_batch_concurrency")]
    pub concurrency: usize,
    #[serde(default = "default_batch_timeout_sec")]
    pub timeout_sec: u64,
}

fn default_batch_concurrency() -> usize {
    5
}
fn default_batch_timeout_sec() -> u64 {
    45
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchHostResult {
    pub batch_id: String,
    pub host_id: String,
    pub host_name: String,
    pub host_addr: String,
    pub group: String,
    pub ok: bool,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub duration_ms: u64,
    pub reused_session: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchExecSummary {
    pub batch_id: String,
    pub command: String,
    pub started_at_ms: i64,
    pub finished_at_ms: i64,
    pub total: usize,
    pub succeeded: usize,
    pub failed: usize,
    pub results: Vec<BatchHostResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostProbeResult {
    pub host_id: String,
    pub reachable: bool,
    pub rtt_ms: Option<u64>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerContainerInfo {
    pub id: String,
    pub name: String,
    pub image: String,
    pub status: String,
    pub state: String,
    pub ports: String,
    pub cpu_percent: String,
    pub mem_usage: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemdServiceInfo {
    pub unit: String,
    pub load_state: String,
    pub active_state: String,
    pub sub_state: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSearchMatch {
    pub path: String,
    pub line_number: Option<u32>,
    pub preview: String,
    pub is_dir: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppMeta {
    pub version: String,
    pub identifier: String,
    pub os: String,
    pub arch: String,
    pub portable: bool,
    pub data_dir: String,
    pub logs_dir: String,
    #[serde(default)]
    pub vault_protection_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpSettings {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_mcp_bind_host")]
    pub bind_host: String,
    #[serde(default = "default_mcp_port")]
    pub port: u16,
    #[serde(default)]
    pub auth_token: String,
    #[serde(default = "default_true")]
    pub allow_exec: bool,
    #[serde(default = "default_true")]
    pub allow_sftp_write: bool,
    #[serde(default)]
    pub auto_trust_known_hosts: bool,
    #[serde(default)]
    pub default_policy: McpDefaultPolicy,
    #[serde(default)]
    pub allow_adhoc_connect: bool,
    #[serde(default = "default_true")]
    pub require_approval_for_high_risk: bool,
    #[serde(default = "default_true")]
    pub redact_output_secrets: bool,
    #[serde(default)]
    pub host_policies: BTreeMap<String, McpHostAccessMode>,
    #[serde(default)]
    pub approved_patterns: Vec<McpApprovedPattern>,
    #[serde(default = "default_audit_retention_days")]
    pub audit_retention_days: u32,
}

fn default_mcp_bind_host() -> String {
    "127.0.0.1".to_string()
}

fn default_mcp_port() -> u16 {
    17890
}

fn default_audit_retention_days() -> u32 {
    7
}

impl Default for McpSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            bind_host: default_mcp_bind_host(),
            port: default_mcp_port(),
            auth_token: String::new(),
            allow_exec: true,
            allow_sftp_write: true,
            auto_trust_known_hosts: false,
            default_policy: McpDefaultPolicy::Ask,
            allow_adhoc_connect: false,
            require_approval_for_high_risk: true,
            redact_output_secrets: true,
            host_policies: BTreeMap::new(),
            approved_patterns: Vec::new(),
            audit_retention_days: default_audit_retention_days(),
        }
    }
}

fn default_config_version() -> u32 {
    1
}
fn default_ui_theme() -> String {
    "light".to_string()
}
fn default_term_theme() -> String {
    "nord-light".to_string()
}
fn default_font_family() -> String {
    "\"JetBrains Mono\", \"Cascadia Code\", \"Fira Code\", Consolas, monospace".to_string()
}
fn default_font_size() -> u16 {
    13
}
fn default_line_height() -> f32 {
    1.32
}
fn default_cursor_style() -> String {
    "bar".to_string()
}
fn default_terminal_scrollback() -> u32 {
    10_000
}
fn default_telemetry_interval() -> u64 {
    2000
}
fn default_update_channel() -> String {
    "stable".to_string()
}
fn default_locale() -> String {
    "zh-CN".to_string()
}
fn default_local_shell() -> String {
    "auto".to_string()
}
fn default_sftp_concurrency() -> u32 {
    3
}
fn default_sftp_chunk_size_kb() -> u32 {
    256
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            config_version: default_config_version(),
            theme: default_ui_theme(),
            terminal_theme: default_term_theme(),
            font_family: default_font_family(),
            font_size: default_font_size(),
            line_height: default_line_height(),
            cursor_style: default_cursor_style(),
            terminal_scrollback: default_terminal_scrollback(),
            telemetry_interval_ms: default_telemetry_interval(),
            default_download_dir: dirs::download_dir()
                .or_else(dirs::home_dir)
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|| ".".to_string()),
            sftp_show_hidden: false,
            auto_follow_cwd: true,
            auto_accept_unknown_host_key: false,
            right_click_paste: false,
            copy_on_select: true,
            paste_confirm_multiline: true,
            compose_bar_open: true,
            quick_command_bar_open: true,
            highlight_enabled: true,
            highlight_rules: default_highlight_rules(),
            auto_reconnect: false,
            mcp: McpSettings::default(),
            check_updates: true,
            update_channel: default_update_channel(),
            privacy_consent_accepted: false,
            privacy_consent_version: String::new(),
            vault_lock_timeout_min: 0,
            app_lock_pin_hash: None,
            locale: default_locale(),
            local_shell: default_local_shell(),
            auto_record_sessions: false,
            sftp_concurrency: default_sftp_concurrency(),
            sftp_chunk_size_kb: default_sftp_chunk_size_kb(),
            sftp_speed_limit_kbps: 0,
            anonymous_analytics: false,
            onboarding_completed: false,
            ai: AiSettings::default(),
            cloud_sync: CloudSyncSettings::default(),
            workspaces: Vec::new(),
            sftp_bookmarks: BTreeMap::new(),
            selection_toolbar_enabled: true,
            alert_cpu_threshold: default_alert_cpu(),
            alert_mem_threshold: default_alert_mem(),
            alert_disk_threshold: default_alert_disk(),
            bell_notification_enabled: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownHostRecord {
    #[serde(default)]
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    #[serde(default)]
    pub algorithm: String,
    #[serde(default)]
    pub fingerprint: String,
    #[serde(default)]
    pub trusted_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostKeyPromptEvent {
    pub prompt_id: String,
    pub host: String,
    pub port: u16,
    pub algorithm: String,
    pub fingerprint: String,
    pub mismatch: bool,
    pub previous_fingerprint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthPromptItem {
    pub prompt: String,
    pub echo: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthPromptEvent {
    pub prompt_id: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub name: String,
    pub instructions: String,
    pub prompts: Vec<AuthPromptItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectResult {
    pub session_id: String,
    pub host_label: String,
    pub home_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecResult {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: u32,
    pub rtt_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TunnelStatus {
    Active,
    Stopped,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelInfo {
    pub id: String,
    pub session_id: String,
    pub name: String,
    #[serde(default)]
    pub kind: TunnelKind,
    pub local_host: String,
    pub local_port: u16,
    pub remote_host: String,
    pub remote_port: u16,
    pub active_connections: u32,
    pub bytes_tx: u64,
    pub bytes_rx: u64,
    pub status: TunnelStatus,
    pub error: Option<String>,
    pub created_at: i64,
}

fn default_tunnel_local_host() -> String {
    "127.0.0.1".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTunnelRequest {
    pub session_id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub kind: TunnelKind,
    #[serde(default = "default_tunnel_local_host")]
    pub local_host: String,
    pub local_port: u16,
    #[serde(default)]
    pub remote_host: String,
    #[serde(default)]
    pub remote_port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshKeyInfo {
    pub id: String,
    pub name: String,
    pub path: String,
    pub public_key_path: String,
    pub algorithm: String,
    pub fingerprint: String,
    pub public_key: String,
    pub encrypted: bool,
    pub managed: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateKeyRequest {
    pub name: String,
    pub algorithm: String,
    #[serde(default)]
    pub passphrase: Option<String>,
    #[serde(default)]
    pub comment: Option<String>,
    #[serde(default)]
    pub save_to_ssh_dir: Option<bool>,
}

impl Drop for GenerateKeyRequest {
    fn drop(&mut self) {
        zeroize_opt_string(&mut self.passphrase);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigBundleExportOptions {
    #[serde(default)]
    pub include_secrets: bool,
    #[serde(default)]
    pub encrypt_passphrase: Option<String>,
    #[serde(default = "default_true")]
    pub include_hosts: bool,
    #[serde(default = "default_true")]
    pub include_snippets: bool,
    #[serde(default = "default_true")]
    pub include_settings: bool,
    #[serde(default = "default_true")]
    pub include_known_hosts: bool,
}

impl Default for ConfigBundleExportOptions {
    fn default() -> Self {
        Self {
            include_secrets: false,
            encrypt_passphrase: None,
            include_hosts: true,
            include_snippets: true,
            include_settings: true,
            include_known_hosts: true,
        }
    }
}

impl Drop for ConfigBundleExportOptions {
    fn drop(&mut self) {
        zeroize_opt_string(&mut self.encrypt_passphrase);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigBundleImportResult {
    pub hosts_imported: usize,
    pub snippets_imported: usize,
    pub known_hosts_imported: usize,
    pub settings_updated: bool,
    pub merge: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tofu_strict_default_and_workbench_settings_defaults() {
        let def = AppSettings::default();
        assert_eq!(def.theme, "light");
        assert_eq!(def.terminal_theme, "nord-light");
        assert!(!def.mcp.enabled);
        assert_eq!(def.mcp.bind_host, "127.0.0.1");
        assert_eq!(def.mcp.port, 17890);
        assert!(def.mcp.allow_exec);
        assert!(def.mcp.allow_sftp_write);
        assert!(!def.mcp.auto_trust_known_hosts);
        assert_eq!(def.mcp.default_policy, McpDefaultPolicy::Ask);
        assert!(!def.mcp.allow_adhoc_connect);
        assert!(def.mcp.require_approval_for_high_risk);
        assert!(def.mcp.redact_output_secrets);
        assert_eq!(def.mcp.audit_retention_days, 7);
        assert!(!def.auto_accept_unknown_host_key);
        assert!(!def.right_click_paste);
        assert!(def.copy_on_select);
        assert!(def.paste_confirm_multiline);
        assert!(def.compose_bar_open);
        assert!(def.quick_command_bar_open);
        assert!(def.highlight_enabled);
        assert_eq!(def.highlight_rules.len(), 5);
        assert!(!def.auto_reconnect);

        let parsed: AppSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(parsed.theme, "light");
        assert_eq!(parsed.terminal_theme, "nord-light");
        assert!(!parsed.mcp.enabled);
        assert_eq!(parsed.mcp.port, 17890);
        assert!(!parsed.auto_accept_unknown_host_key);
        assert!(!parsed.right_click_paste);
        assert!(parsed.copy_on_select);
        assert!(parsed.paste_confirm_multiline);
        assert!(parsed.compose_bar_open);
        assert!(parsed.quick_command_bar_open);
        assert!(parsed.highlight_enabled);
        assert_eq!(parsed.highlight_rules.len(), 5);
        assert!(!parsed.auto_reconnect);
        assert_eq!(parsed.alert_cpu_threshold, 85);
        assert_eq!(parsed.alert_mem_threshold, 90);
        assert_eq!(parsed.alert_disk_threshold, 90);
        assert!(parsed.bell_notification_enabled);
    }
}
