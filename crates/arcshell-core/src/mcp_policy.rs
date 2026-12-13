use crate::diagnostics::redact_sensitive;
use crate::models::{
    McpApprovedPattern, McpAuditChainStatus, McpAuditEntry, McpDefaultPolicy, McpHostAccessMode,
    McpPolicyDecision, McpRiskLevel, McpSettings,
};
use chrono::{TimeZone, Utc};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

pub const AUDIT_FILE_NAME: &str = "mcp_audit.jsonl";
pub const AUDIT_GENESIS_HASH: &str =
    "0000000000000000000000000000000000000000000000000000000000000000";
const MAX_CACHED_AUDIT_ENTRIES: usize = 500;

/// Context passed to an `McpPolicyEvaluator` implementation before executing an MCP tool.
#[derive(Debug, Clone)]
pub struct PolicyContext {
    pub client_name: String,
    pub tool: String,
    pub host_id: Option<String>,
    pub host_label: String,
    pub host_group: String,
    pub host_tags: Vec<String>,
    pub is_adhoc_host: bool,
    pub command_text: Option<String>,
    pub sftp_action: Option<String>,
    pub sftp_path: Option<String>,
}

/// Evaluation verdict produced by an `McpPolicyEvaluator`.
#[derive(Debug, Clone)]
pub struct PolicyVerdict {
    pub decision: McpPolicyDecision,
    pub risk_level: McpRiskLevel,
    pub reasons: Vec<String>,
    pub deny_message: Option<String>,
    pub suggested_pattern: Option<String>,
    pub allow_remember_pattern: bool,
    pub allow_host_30m: bool,
    pub is_prod_host: bool,
}

/// Pluggable policy evaluation boundary for ArcShell MCP.
///
/// The public repository ships `DefaultMcpPolicyEngine` (Stage 0 free safety guardrails).
/// Commercial/Enterprise distributions can inject a private `arcshell-policy` evaluator
/// implementing this trait without altering any core MCP dispatch logic.
pub trait McpPolicyEvaluator: Send + Sync {
    fn name(&self) -> &'static str;
    fn evaluate(&self, ctx: &PolicyContext, settings: &McpSettings) -> PolicyVerdict;
}

pub struct DefaultMcpPolicyEngine;

pub fn default_policy_evaluator() -> Arc<dyn McpPolicyEvaluator> {
    Arc::new(DefaultMcpPolicyEngine)
}

pub fn is_read_only_tool(tool: &str) -> bool {
    matches!(
        tool,
        "list_hosts"
            | "list_sessions"
            | "list_snippets"
            | "sftp_list_dir"
            | "sftp_read_file"
            | "server_telemetry"
            | "diagnose_host"
            | "docker_inspect"
            | "systemd_list"
            | "crontab_list"
            | "ssh_disconnect"
    )
}

pub fn is_local_write_tool(tool: &str) -> bool {
    tool == "sftp_download"
}

pub fn is_critical_remote_path(path: &str) -> bool {
    let norm = path.trim().replace('\\', "/").to_ascii_lowercase();
    if norm.is_empty() {
        return false;
    }
    const EXACT_OR_PREFIX: &[&str] = &[
        "/etc/sudoers",
        "/etc/passwd",
        "/etc/shadow",
        "/etc/group",
        "/etc/gshadow",
        "/etc/ssh/sshd_config",
        "/etc/crontab",
        "/etc/cron.",
        "/etc/systemd/system/",
        "/etc/pam.d/",
        "/etc/ld.so.",
        "/root/.ssh/",
    ];
    if EXACT_OR_PREFIX.iter().any(|p| norm == *p || norm.starts_with(p)) {
        return true;
    }
    norm.ends_with("/authorized_keys")
        || norm.ends_with("/.bashrc")
        || norm.ends_with("/.zshrc")
        || norm.ends_with("/.profile")
        || norm.ends_with("/.bash_profile")
}

pub fn is_sensitive_local_path(path: &str) -> bool {
    let norm = path.trim().replace('\\', "/").to_ascii_lowercase();
    if norm.is_empty() {
        return false;
    }
    const SENSITIVE_FRAGMENTS: &[&str] = &[
        "/.ssh",
        "/authorized_keys",
        "/.gnupg",
        "/.aws",
        "/.kube",
        "/start menu/programs/startup",
        "/windows/system32",
        "/windows/syswow64",
        "/etc/",
        "/usr/bin",
        "/usr/local/bin",
        "/bin/",
        "/sbin/",
        "/launchagents",
        "/launchdaemons",
        "/.bashrc",
        "/.zshrc",
        "/.profile",
        "/.vault.key",
    ];
    SENSITIVE_FRAGMENTS.iter().any(|frag| norm.contains(frag))
}

pub fn is_exec_tool(tool: &str) -> bool {
    matches!(tool, "ssh_exec" | "ssh_exec_script" | "run_snippet")
}

pub fn is_sftp_write_tool(tool: &str) -> bool {
    matches!(
        tool,
        "sftp_write_file" | "sftp_upload" | "sftp_manage" | "sftp_rollback"
    )
}

pub fn is_prod_host_meta(group: &str, tags: &[String], label: &str) -> bool {
    let matches_prod = |raw: &str| {
        let low = raw.trim().to_ascii_lowercase();
        low == "prod"
            || low == "production"
            || low.starts_with("prod-")
            || low.starts_with("prod_")
            || low.ends_with("-prod")
            || low.ends_with("_prod")
            || low.contains("生产")
            || low.contains("线上")
    };
    matches_prod(group) || tags.iter().any(|t| matches_prod(t)) || matches_prod(label)
}

#[derive(Debug, Clone)]
pub struct CommandRiskReport {
    pub risk_level: McpRiskLevel,
    pub reasons: Vec<String>,
    pub segments: Vec<String>,
    pub suggested_pattern: Option<String>,
}

/// Splits a shell command line into segments along `;`, `&&`, `||`, `|`, background `&`,
/// and newlines while respecting single and double quotes and fd redirections (`2>&1`, `&>`).
pub fn split_shell_segments(input: &str) -> Vec<String> {
    let mut segments = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    let mut in_single = false;
    let mut in_double = false;

    while i < chars.len() {
        let c = chars[i];
        if in_single {
            if c == '\'' {
                in_single = false;
            }
            cur.push(c);
            i += 1;
            continue;
        }
        if in_double {
            if c == '\\' && i + 1 < chars.len() {
                cur.push(c);
                cur.push(chars[i + 1]);
                i += 2;
                continue;
            }
            if c == '"' {
                in_double = false;
            }
            cur.push(c);
            i += 1;
            continue;
        }

        match c {
            '\\' if i + 1 < chars.len() => {
                cur.push(c);
                cur.push(chars[i + 1]);
                i += 2;
            }
            '\'' => {
                in_single = true;
                cur.push(c);
                i += 1;
            }
            '"' => {
                in_double = true;
                cur.push(c);
                i += 1;
            }
            ';' | '\n' | '\r' => {
                let s = cur.trim();
                if !s.is_empty() {
                    segments.push(s.to_string());
                }
                cur.clear();
                i += 1;
            }
            '|' => {
                let s = cur.trim();
                if !s.is_empty() {
                    segments.push(s.to_string());
                }
                cur.clear();
                if i + 1 < chars.len() && chars[i + 1] == '|' {
                    i += 2;
                } else {
                    i += 1;
                }
            }
            '&' => {
                let prev = i.checked_sub(1).and_then(|p| chars.get(p)).copied();
                let next = chars.get(i + 1).copied();
                if next == Some('&') {
                    let s = cur.trim();
                    if !s.is_empty() {
                        segments.push(s.to_string());
                    }
                    cur.clear();
                    i += 2;
                } else if matches!(prev, Some('>') | Some('<')) || next == Some('>') {
                    // File-descriptor redirection (e.g. `2>&1`, `&>/dev/null`)
                    cur.push(c);
                    i += 1;
                } else {
                    // Background command separator (`cmd1 & cmd2`)
                    let s = cur.trim();
                    if !s.is_empty() {
                        segments.push(s.to_string());
                    }
                    cur.clear();
                    i += 1;
                }
            }
            _ => {
                cur.push(c);
                i += 1;
            }
        }
    }
    let tail = cur.trim();
    if !tail.is_empty() {
        segments.push(tail.to_string());
    }
    segments
}

/// Extracts inner shell expressions from `$(...)`, `` `...` ``, `<(...)`, and `>(...)`
/// outside single quotes so command substitution cannot smuggle destructive commands.
fn extract_shell_substitutions(input: &str) -> Vec<String> {
    let mut subs = Vec::new();
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    let mut in_single = false;
    let mut in_double = false;

    while i < chars.len() {
        let c = chars[i];
        if in_single {
            if c == '\'' {
                in_single = false;
            }
            i += 1;
            continue;
        }
        if c == '\\' && i + 1 < chars.len() {
            i += 2;
            continue;
        }
        if c == '\'' && !in_double {
            in_single = true;
            i += 1;
            continue;
        }
        if c == '"' {
            in_double = !in_double;
            i += 1;
            continue;
        }
        // $( ... ) or <( ... ) or >( ... )
        let is_paren_sub = ((c == '$') || (!in_double && (c == '<' || c == '>')))
            && i + 1 < chars.len()
            && chars[i + 1] == '(';
        if is_paren_sub {
            let start = i + 2;
            let mut depth = 1usize;
            let mut j = start;
            let mut sub_single = false;
            while j < chars.len() && depth > 0 {
                let cj = chars[j];
                if sub_single {
                    if cj == '\'' {
                        sub_single = false;
                    }
                } else if cj == '\\' && j + 1 < chars.len() {
                    j += 1;
                } else if cj == '\'' {
                    sub_single = true;
                } else if cj == '(' {
                    depth += 1;
                } else if cj == ')' {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                }
                j += 1;
            }
            let inner: String = chars[start..j].iter().collect();
            if !inner.trim().is_empty() {
                subs.push(inner);
            }
            i = if j < chars.len() { j + 1 } else { j };
            continue;
        }
        // Backticks `...`
        if c == '`' {
            let start = i + 1;
            let mut j = start;
            while j < chars.len() {
                if chars[j] == '\\' && j + 1 < chars.len() {
                    j += 2;
                    continue;
                }
                if chars[j] == '`' {
                    break;
                }
                j += 1;
            }
            let inner: String = chars[start..j].iter().collect();
            if !inner.trim().is_empty() {
                subs.push(inner);
            }
            i = if j < chars.len() { j + 1 } else { j };
            continue;
        }
        i += 1;
    }
    subs
}

/// Checks whether a command contains shell metacharacters that must disqualify
/// prefix-based auto-approval patterns (substitution, redirection, heredoc, chaining).
fn contains_unsafe_pattern_metachars(input: &str) -> bool {
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    let mut in_single = false;
    let mut in_double = false;
    while i < chars.len() {
        let c = chars[i];
        if in_single {
            if c == '\'' {
                in_single = false;
            }
            i += 1;
            continue;
        }
        if c == '\\' && i + 1 < chars.len() {
            i += 2;
            continue;
        }
        if c == '\'' && !in_double {
            in_single = true;
            i += 1;
            continue;
        }
        if c == '"' {
            in_double = !in_double;
            i += 1;
            continue;
        }
        if c == '`' || (c == '$' && i + 1 < chars.len() && chars[i + 1] == '(') {
            return true;
        }
        if !in_double {
            if matches!(c, ';' | '|' | '&' | '>' | '\n' | '\r') {
                return true;
            }
            if c == '<' && i + 1 < chars.len() && matches!(chars[i + 1], '(' | '<') {
                return true;
            }
        }
        i += 1;
    }
    false
}

fn tokenize_simple(segment: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = segment.chars().collect();
    let mut i = 0;
    let mut quote: Option<char> = None;

    while i < chars.len() {
        let c = chars[i];
        if let Some(q) = quote {
            if q == '"' && c == '\\' && i + 1 < chars.len() {
                cur.push(chars[i + 1]);
                i += 2;
                continue;
            }
            if c == q {
                quote = None;
                i += 1;
                continue;
            }
            cur.push(c);
            i += 1;
        } else {
            match c {
                '\'' | '"' => {
                    quote = Some(c);
                    i += 1;
                }
                '\\' if i + 1 < chars.len() => {
                    cur.push(chars[i + 1]);
                    i += 2;
                }
                c if c.is_whitespace() => {
                    if !cur.is_empty() {
                        tokens.push(std::mem::take(&mut cur));
                    }
                    i += 1;
                }
                _ => {
                    cur.push(c);
                    i += 1;
                }
            }
        }
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }
    tokens
}

fn unwrap_command_tokens(tokens: &[String]) -> (&[String], Option<String>) {
    let mut idx = 0;
    while idx < tokens.len() {
        let t = tokens[idx].as_str();
        // Skip leading env assignments like FOO=bar
        if t.contains('=') && !t.starts_with('-') && !t.starts_with('/') {
            idx += 1;
            continue;
        }
        match t {
            "sudo" => {
                idx += 1;
                while idx < tokens.len() && tokens[idx].starts_with('-') {
                    let flag = tokens[idx].as_str();
                    idx += 1;
                    if matches!(flag, "-u" | "-g" | "-p" | "-C" | "-h") && idx < tokens.len() {
                        idx += 1;
                    }
                }
            }
            "env" | "nohup" | "command" | "nice" => {
                idx += 1;
                while idx < tokens.len()
                    && (tokens[idx].starts_with('-') || tokens[idx].contains('='))
                {
                    idx += 1;
                }
            }
            "timeout" => {
                idx += 1;
                while idx < tokens.len() && tokens[idx].starts_with('-') {
                    idx += 1;
                }
                if idx < tokens.len() {
                    idx += 1; // duration
                }
            }
            _ => break,
        }
    }

    let slice = &tokens[idx..];
    if slice.len() >= 3 {
        let base = Path::new(&slice[0])
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(slice[0].as_str())
            .to_ascii_lowercase();
        if matches!(base.as_str(), "sh" | "bash" | "zsh" | "dash" | "ash")
            && matches!(slice[1].as_str(), "-c" | "-lc" | "-ec" | "-xc")
        {
            return (slice, Some(slice[2..].join(" ")));
        }
        if matches!(base.as_str(), "pwsh" | "powershell" | "powershell.exe")
            && matches!(
                slice[1].to_ascii_lowercase().as_str(),
                "-c" | "-command" | "-enc" | "-encodedcommand"
            )
        {
            return (slice, Some(slice[2..].join(" ")));
        }
    }
    if slice.len() >= 2 {
        let base = Path::new(&slice[0])
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(slice[0].as_str())
            .to_ascii_lowercase();
        if base == "eval" {
            return (slice, Some(slice[1..].join(" ")));
        }
        if base == "xargs" {
            let mut j = 1;
            while j < slice.len() && slice[j].starts_with('-') {
                let flag = slice[j].as_str();
                j += 1;
                if matches!(flag, "-I" | "-L" | "-n" | "-P" | "-d" | "-E" | "-s") && j < slice.len()
                {
                    j += 1;
                }
            }
            if j < slice.len() {
                return (slice, Some(slice[j..].join(" ")));
            }
        }
        if base == "find" {
            if let Some(pos) = slice
                .iter()
                .position(|t| matches!(t.as_str(), "-exec" | "-execdir" | "-ok" | "-okdir"))
            {
                let inner_tokens: Vec<&str> = slice[pos + 1..]
                    .iter()
                    .take_while(|t| !matches!(t.as_str(), ";" | "+" | "\\;"))
                    .map(String::as_str)
                    .collect();
                if !inner_tokens.is_empty() {
                    return (slice, Some(inner_tokens.join(" ")));
                }
            }
        }
    }
    (slice, None)
}

fn push_unique(reasons: &mut Vec<String>, msg: impl Into<String>) {
    let s = msg.into();
    if !reasons.contains(&s) {
        reasons.push(s);
    }
}

fn inspect_command_recursive(
    raw: &str,
    depth: u8,
    risk: &mut McpRiskLevel,
    reasons: &mut Vec<String>,
    all_segments: &mut Vec<String>,
) {
    if depth > 4 {
        *risk = (*risk).max(McpRiskLevel::High);
        push_unique(reasons, "检测到多层嵌套 Shell 执行");
        return;
    }

    let lower_raw = raw.to_ascii_lowercase();
    if lower_raw.contains(":(){") || lower_raw.contains(":() {") {
        *risk = McpRiskLevel::Critical;
        push_unique(reasons, "检测到 Fork 炸弹特征");
    }

    // Inspect embedded command substitutions ($(...), `...`, <(...), >(...))
    let substitutions = extract_shell_substitutions(raw);
    for sub in substitutions {
        *risk = (*risk).max(McpRiskLevel::High);
        push_unique(reasons, "包含命令替换或进程替换 ($(...) / `...` / <(...))");
        inspect_command_recursive(&sub, depth + 1, risk, reasons, all_segments);
    }

    // Cross-pipe obfuscation / remote code execution patterns
    let segments = split_shell_segments(raw);
    if segments.len() >= 2 {
        for win in segments.windows(2) {
            let left = win[0].to_ascii_lowercase();
            let right_tokens = tokenize_simple(&win[1]);
            let (right_core, _) = unwrap_command_tokens(&right_tokens);
            let right_cmd = right_core
                .first()
                .and_then(|s| Path::new(s).file_name().and_then(|n| n.to_str()))
                .unwrap_or("")
                .to_ascii_lowercase();
            let feeds_shell = matches!(
                right_cmd.as_str(),
                "sh" | "bash" | "zsh" | "dash" | "python" | "python3" | "perl"
            );
            if feeds_shell && (left.contains("base64") || left.contains("xxd -r")) {
                *risk = McpRiskLevel::Critical;
                push_unique(reasons, "检测到编码混淆管道执行 (base64/xxd | shell)");
            } else if feeds_shell && (left.starts_with("curl ") || left.starts_with("wget ")) {
                *risk = McpRiskLevel::Critical;
                push_unique(reasons, "检测到远程脚本管道执行 (curl/wget | shell)");
            }
        }
    }

    for seg in segments {
        all_segments.push(seg.clone());
        let tokens = tokenize_simple(&seg);
        if tokens.is_empty() {
            continue;
        }
        let (core, nested) = unwrap_command_tokens(&tokens);
        if let Some(inner) = nested {
            *risk = (*risk).max(McpRiskLevel::High);
            push_unique(reasons, "包含子 Shell 动态执行 (bash -c / eval)");
            inspect_command_recursive(&inner, depth + 1, risk, reasons, all_segments);
        }
        if core.is_empty() {
            continue;
        }

        let cmd = Path::new(&core[0])
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(core[0].as_str())
            .to_ascii_lowercase();
        let args_lower: Vec<String> = core[1..].iter().map(|s| s.to_ascii_lowercase()).collect();
        let seg_lower = seg.to_ascii_lowercase();

        // SQL destructive statements inside mysql/psql/sqlite3/clickhouse or inline strings
        if seg_lower.contains("drop database")
            || seg_lower.contains("drop schema")
            || seg_lower.contains("drop table")
            || seg_lower.contains("truncate table")
        {
            *risk = McpRiskLevel::Critical;
            push_unique(reasons, "检测到高危数据库销毁语句 (DROP / TRUNCATE)");
        } else if seg_lower.contains("delete from") && !seg_lower.contains(" where ") {
            *risk = McpRiskLevel::Critical;
            push_unique(reasons, "检测到无 WHERE 条件的全表 DELETE 语句");
        }

        match cmd.as_str() {
            "rm" => {
                let recursive = args_lower.iter().any(|a| {
                    a == "--recursive"
                        || (a.starts_with('-')
                            && !a.starts_with("--")
                            && (a.contains('r') || a.contains('R')))
                });
                let force = args_lower.iter().any(|a| {
                    a == "--force" || (a.starts_with('-') && !a.starts_with("--") && a.contains('f'))
                });
                let targets_root_or_sys = args_lower.iter().any(|a| {
                    !a.starts_with('-')
                        && matches!(
                            a.trim_end_matches('/'),
                            "" | "/"
                                | "/*"
                                | "*"
                                | "/etc"
                                | "/usr"
                                | "/var"
                                | "/bin"
                                | "/boot"
                                | "/home"
                                | "/root"
                                | "/opt"
                                | "/lib"
                        )
                });
                if recursive && targets_root_or_sys {
                    *risk = McpRiskLevel::Critical;
                    push_unique(reasons, "检测到系统级递归删除指令 (rm -rf 系统目录/根目录)");
                } else if recursive || force {
                    *risk = (*risk).max(McpRiskLevel::High);
                    push_unique(reasons, "检测到强制/递归删除文件指令 (rm)");
                }
            }
            "mkfs" | "wipefs" | "fdisk" | "parted" | "shred" => {
                *risk = McpRiskLevel::Critical;
                push_unique(reasons, format!("检测到磁盘格式化/擦除指令 ({cmd})"));
            }
            c if c.starts_with("mkfs.") => {
                *risk = McpRiskLevel::Critical;
                push_unique(reasons, format!("检测到文件系统格式化指令 ({cmd})"));
            }
            "dd" => {
                if args_lower.iter().any(|a| a.starts_with("of=/dev/")) {
                    *risk = McpRiskLevel::Critical;
                    push_unique(reasons, "检测到裸磁盘写入指令 (dd of=/dev/...)");
                } else {
                    *risk = (*risk).max(McpRiskLevel::High);
                    push_unique(reasons, "检测到低层块拷贝指令 (dd)");
                }
            }
            "shutdown" | "reboot" | "poweroff" | "halt" => {
                *risk = McpRiskLevel::Critical;
                push_unique(reasons, format!("检测到主机关机/重启指令 ({cmd})"));
            }
            "init" if args_lower.first().is_some_and(|a| matches!(a.as_str(), "0" | "6")) => {
                *risk = McpRiskLevel::Critical;
                push_unique(reasons, "检测到切换关机/重启运行级别 (init 0/6)");
            }
            "iptables" | "ip6tables" => {
                if args_lower.iter().any(|a| matches!(a.as_str(), "-f" | "--flush" | "-x")) {
                    *risk = McpRiskLevel::Critical;
                    push_unique(reasons, "检测到清空防火墙规则指令 (iptables -F/-X)");
                } else {
                    *risk = (*risk).max(McpRiskLevel::High);
                    push_unique(reasons, "检测到防火墙策略变更 (iptables)");
                }
            }
            "nft" if seg_lower.contains("flush") => {
                *risk = McpRiskLevel::Critical;
                push_unique(reasons, "检测到清空 nftables 规则集");
            }
            "chmod" | "chown" => {
                let recursive = args_lower
                    .iter()
                    .any(|a| a == "-r" || a == "--recursive" || a == "-rf");
                let targets_root = args_lower
                    .iter()
                    .any(|a| a == "/" || a == "/*" || a == "/etc" || a == "/usr");
                if recursive && targets_root {
                    *risk = McpRiskLevel::Critical;
                    push_unique(reasons, format!("检测到系统根目录递归权限修改 ({cmd} -R)"));
                } else {
                    *risk = (*risk).max(McpRiskLevel::High);
                    push_unique(reasons, format!("检测到权限/属主变更指令 ({cmd})"));
                }
            }
            "systemctl" | "service" => {
                if args_lower
                    .iter()
                    .any(|a| matches!(a.as_str(), "stop" | "restart" | "disable" | "mask" | "reload"))
                {
                    *risk = (*risk).max(McpRiskLevel::High);
                    push_unique(reasons, format!("检测到系统服务启停变更 ({cmd})"));
                }
            }
            "kill" | "pkill" | "killall" => {
                *risk = (*risk).max(McpRiskLevel::High);
                push_unique(reasons, format!("检测到进程终止指令 ({cmd})"));
            }
            "docker" | "podman" => {
                if args_lower
                    .iter()
                    .any(|a| matches!(a.as_str(), "rm" | "rmi" | "stop" | "kill" | "prune"))
                {
                    *risk = (*risk).max(McpRiskLevel::High);
                    push_unique(reasons, format!("检测到容器停止/删除变更 ({cmd})"));
                }
            }
            "kubectl" => {
                if args_lower
                    .iter()
                    .any(|a| matches!(a.as_str(), "delete" | "drain" | "cordon" | "replace" | "scale"))
                {
                    *risk = (*risk).max(McpRiskLevel::High);
                    push_unique(reasons, "检测到 Kubernetes 集群变更指令 (kubectl)");
                }
            }
            "userdel" | "usermod" | "passwd" | "visudo" => {
                *risk = (*risk).max(McpRiskLevel::High);
                push_unique(reasons, format!("检测到系统账号/权限变更 ({cmd})"));
            }
            "crontab" if args_lower.iter().any(|a| a == "-r") => {
                *risk = (*risk).max(McpRiskLevel::High);
                push_unique(reasons, "检测到清空计划任务 (crontab -r)");
            }
            "python" | "python2" | "python3" | "perl" | "ruby" | "node" | "php" => {
                let inline_flag = args_lower
                    .iter()
                    .any(|a| matches!(a.as_str(), "-c" | "-e" | "-r" | "--eval"));
                if inline_flag {
                    *risk = (*risk).max(McpRiskLevel::High);
                    push_unique(
                        reasons,
                        format!("包含脚本解释器内联代码执行 ({cmd})"),
                    );
                    if seg_lower.contains("rmtree")
                        || seg_lower.contains("os.system")
                        || seg_lower.contains("subprocess")
                        || seg_lower.contains("rm -rf")
                        || seg_lower.contains("exec(")
                    {
                        *risk = McpRiskLevel::Critical;
                        push_unique(
                            reasons,
                            format!("脚本解释器内联代码包含系统命令或递归删除 ({cmd})"),
                        );
                    }
                }
            }
            "find" if args_lower.iter().any(|a| a == "-delete") => {
                *risk = (*risk).max(McpRiskLevel::High);
                push_unique(reasons, "检测到 find -delete 批量删除文件指令");
                if args_lower
                    .iter()
                    .any(|a| matches!(a.trim_end_matches('/'), "" | "/" | "/etc" | "/usr" | "/var"))
                {
                    *risk = McpRiskLevel::Critical;
                }
            }
            "awk" | "gawk" | "mawk" if seg_lower.contains("system(") => {
                *risk = (*risk).max(McpRiskLevel::High);
                push_unique(reasons, "检测到 awk system() 外部命令调用");
            }
            _ => {}
        }
    }
}

/// Analyzes a shell command or script and produces a structured risk classification.
pub fn analyze_command_risk(command: &str) -> CommandRiskReport {
    let mut risk = McpRiskLevel::Medium;
    let mut reasons = Vec::new();
    let mut segments = Vec::new();

    inspect_command_recursive(command, 0, &mut risk, &mut reasons, &mut segments);

    // Suggest a clean reusable pattern only for single-segment, non-critical commands
    let suggested_pattern = if segments.len() == 1 && risk < McpRiskLevel::Critical {
        let tokens = tokenize_simple(&segments[0]);
        let (core, nested) = unwrap_command_tokens(&tokens);
        if nested.is_none() && !core.is_empty() {
            let prefix = if core.len() >= 2 && !core[1].starts_with('-') {
                format!("{} {}", core[0], core[1])
            } else {
                core[0].clone()
            };
            Some(prefix)
        } else {
            None
        }
    } else {
        None
    };

    CommandRiskReport {
        risk_level: risk,
        reasons,
        segments,
        suggested_pattern,
    }
}

pub fn matches_approved_pattern(
    patterns: &[McpApprovedPattern],
    host_id: Option<&str>,
    tool: &str,
    command_text: Option<&str>,
) -> bool {
    let Some(cmd) = command_text.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    // Only allow pattern auto-approval on single-segment, metacharacter-free commands
    // (prevents `; rm -rf`, `& rm`, `$(...)`, backticks, or `> /etc/crontab` smuggling!)
    if is_exec_tool(tool)
        && (split_shell_segments(cmd).len() != 1 || contains_unsafe_pattern_metachars(cmd))
    {
        return false;
    }
    patterns.iter().any(|p| {
        if p.tool != tool {
            return false;
        }
        if p.host_id.as_deref().is_some_and(|pid| host_id != Some(pid)) {
            return false;
        }
        let pref = p.command_prefix.trim();
        if pref.is_empty() {
            return false;
        }
        if is_exec_tool(tool) {
            cmd == pref || cmd.starts_with(&format!("{pref} "))
        } else {
            cmd == pref || cmd.starts_with(pref)
        }
    })
}

fn effective_mode_for(
    host_mode: McpHostAccessMode,
    default_policy: McpDefaultPolicy,
) -> McpHostAccessMode {
    match host_mode {
        McpHostAccessMode::Inherit => match default_policy {
            McpDefaultPolicy::Ask => McpHostAccessMode::Ask,
            McpDefaultPolicy::Readonly => McpHostAccessMode::Readonly,
            McpDefaultPolicy::Allow => McpHostAccessMode::Allow,
        },
        other => other,
    }
}

impl McpPolicyEvaluator for DefaultMcpPolicyEngine {
    fn name(&self) -> &'static str {
        "arcshell-default-policy-v1"
    }

    fn evaluate(&self, ctx: &PolicyContext, settings: &McpSettings) -> PolicyVerdict {
        let is_prod = is_prod_host_meta(&ctx.host_group, &ctx.host_tags, &ctx.host_label);
        let host_mode = ctx
            .host_id
            .as_deref()
            .and_then(|id| settings.host_policies.get(id).copied())
            .unwrap_or(McpHostAccessMode::Inherit);

        // 1. Explicit per-host Deny blocks everything on that host
        if host_mode == McpHostAccessMode::Deny {
            return PolicyVerdict {
                decision: McpPolicyDecision::Deny,
                risk_level: McpRiskLevel::High,
                reasons: vec!["该主机已被策略设为禁止 MCP 访问".to_string()],
                deny_message: Some(format!(
                    "MCP access to host '{}' is denied by per-host policy",
                    ctx.host_label
                )),
                suggested_pattern: None,
                allow_remember_pattern: false,
                allow_host_30m: false,
                is_prod_host: is_prod,
            };
        }

        // 2. Ad-hoc SSH connect (unsaved host with raw credentials) blocked by default
        if ctx.tool == "ssh_connect" {
            if ctx.is_adhoc_host && !settings.allow_adhoc_connect {
                return PolicyVerdict {
                    decision: McpPolicyDecision::Deny,
                    risk_level: McpRiskLevel::High,
                    reasons: vec!["默认禁止 AI 临时直连未保存主机".to_string()],
                    deny_message: Some(
                        "ad-hoc SSH connections to unsaved hosts are disabled by ArcShell MCP policy (enable allowAdhocConnect or specify a saved host_id/host_name)".to_string(),
                    ),
                    suggested_pattern: None,
                    allow_remember_pattern: false,
                    allow_host_30m: false,
                    is_prod_host: false,
                };
            }
            if ctx.is_adhoc_host {
                return PolicyVerdict {
                    decision: McpPolicyDecision::Ask,
                    risk_level: McpRiskLevel::Medium,
                    reasons: vec!["AI 请求直连未保存的临时主机".to_string()],
                    deny_message: None,
                    suggested_pattern: None,
                    allow_remember_pattern: false,
                    allow_host_30m: false,
                    is_prod_host: false,
                };
            }
            return PolicyVerdict {
                decision: McpPolicyDecision::Allow,
                risk_level: McpRiskLevel::Low,
                reasons: Vec::new(),
                deny_message: None,
                suggested_pattern: None,
                allow_remember_pattern: false,
                allow_host_30m: false,
                is_prod_host: is_prod,
            };
        }

        // 3. Read-only tools are allowed (host Deny already checked above)
        if is_read_only_tool(&ctx.tool) {
            return PolicyVerdict {
                decision: McpPolicyDecision::Allow,
                risk_level: McpRiskLevel::Low,
                reasons: Vec::new(),
                deny_message: None,
                suggested_pattern: None,
                allow_remember_pattern: false,
                allow_host_30m: false,
                is_prod_host: is_prod,
            };
        }

        // 3b. Local disk write (sftp_download) requires approval and checks sensitive local targets
        if is_local_write_tool(&ctx.tool) {
            let local_target = ctx.sftp_path.as_deref().unwrap_or("");
            let sensitive_local = is_sensitive_local_path(local_target);
            let risk = if sensitive_local {
                McpRiskLevel::Critical
            } else {
                McpRiskLevel::Medium
            };
            let mut reasons = vec!["从远程主机下载文件写入本地磁盘".to_string()];
            if sensitive_local {
                push_unique(&mut reasons, "目标本地目录属于系统或凭据敏感路径");
            }
            if is_prod {
                push_unique(&mut reasons, "来源主机属于生产环境 (prod)");
            }
            let must_ask = sensitive_local
                || is_prod
                || effective_mode_for(host_mode, settings.default_policy) != McpHostAccessMode::Allow;
            return PolicyVerdict {
                decision: if must_ask {
                    McpPolicyDecision::Ask
                } else {
                    McpPolicyDecision::Allow
                },
                risk_level: risk,
                reasons,
                deny_message: None,
                suggested_pattern: None,
                allow_remember_pattern: false,
                allow_host_30m: !sensitive_local && !is_prod,
                is_prod_host: is_prod,
            };
        }

        // 4. Global capability switches (backward-compatible error text containing "disabled")
        if is_exec_tool(&ctx.tool) && !settings.allow_exec {
            return PolicyVerdict {
                decision: McpPolicyDecision::Deny,
                risk_level: McpRiskLevel::Medium,
                reasons: vec!["全局设置已关闭 AI 命令执行权限".to_string()],
                deny_message: Some(
                    "MCP command execution is disabled by ArcShell settings (allowExec = false)"
                        .to_string(),
                ),
                suggested_pattern: None,
                allow_remember_pattern: false,
                allow_host_30m: false,
                is_prod_host: is_prod,
            };
        }
        if is_sftp_write_tool(&ctx.tool) && !settings.allow_sftp_write {
            return PolicyVerdict {
                decision: McpPolicyDecision::Deny,
                risk_level: McpRiskLevel::Medium,
                reasons: vec!["全局设置已关闭 AI SFTP 写入权限".to_string()],
                deny_message: Some(
                    "MCP SFTP write operations are disabled by ArcShell settings (allowSftpWrite = false)"
                        .to_string(),
                ),
                suggested_pattern: None,
                allow_remember_pattern: false,
                allow_host_30m: false,
                is_prod_host: is_prod,
            };
        }

        // 5. Effective access mode for mutating / exec tools
        let effective_mode = effective_mode_for(host_mode, settings.default_policy);

        if effective_mode == McpHostAccessMode::Readonly {
            return PolicyVerdict {
                decision: McpPolicyDecision::Deny,
                risk_level: McpRiskLevel::Medium,
                reasons: vec!["当前主机/全局策略为只读模式 (readonly)".to_string()],
                deny_message: Some(format!(
                    "MCP tool '{}' is blocked because host '{}' is in read-only policy mode",
                    ctx.tool, ctx.host_label
                )),
                suggested_pattern: None,
                allow_remember_pattern: false,
                allow_host_30m: false,
                is_prod_host: is_prod,
            };
        }

        // 6. Risk classification for exec & SFTP write operations
        let (mut risk, mut reasons, suggested_pattern) = if is_exec_tool(&ctx.tool) {
            let report = analyze_command_risk(ctx.command_text.as_deref().unwrap_or(""));
            let mut r = report.risk_level;
            let mut rs = report.reasons;
            if ctx.tool == "ssh_exec_script" && r < McpRiskLevel::High {
                r = McpRiskLevel::High;
                push_unique(&mut rs, "多行脚本执行");
            }
            (r, rs, report.suggested_pattern)
        } else {
            let mut r = McpRiskLevel::Medium;
            let mut rs = Vec::new();
            let suggested = match ctx.tool.as_str() {
                "sftp_write_file" => {
                    push_unique(&mut rs, "写入/覆盖远程文件");
                    if ctx.sftp_path.as_deref().is_some_and(is_critical_remote_path) {
                        r = McpRiskLevel::Critical;
                        push_unique(&mut rs, "目标远程路径属于系统核心安全配置或认证文件");
                    }
                    ctx.sftp_path.clone()
                }
                "sftp_upload" => {
                    push_unique(&mut rs, "上传本地文件至远程主机");
                    if ctx.sftp_path.as_deref().is_some_and(is_critical_remote_path) {
                        r = McpRiskLevel::Critical;
                        push_unique(&mut rs, "目标远程目录属于系统核心安全配置路径");
                    }
                    ctx.sftp_path.clone()
                }
                "sftp_manage" => {
                    let act = ctx.sftp_action.as_deref().unwrap_or("");
                    if matches!(act, "delete" | "chmod") {
                        r = McpRiskLevel::High;
                        push_unique(&mut rs, format!("高危远程文件操作 (sftp_manage {act})"));
                    } else {
                        push_unique(&mut rs, format!("远程文件目录变更 (sftp_manage {act})"));
                    }
                    if ctx.sftp_path.as_deref().is_some_and(is_critical_remote_path) {
                        r = McpRiskLevel::Critical;
                        push_unique(&mut rs, "目标远程路径属于系统核心安全配置或认证文件");
                    }
                    ctx.sftp_path.as_ref().map(|p| format!("{act}:{p}"))
                }
                "sftp_rollback" => {
                    push_unique(&mut rs, "从自动备份快照回滚远程文件");
                    if ctx.sftp_path.as_deref().is_some_and(is_critical_remote_path) {
                        r = McpRiskLevel::Critical;
                        push_unique(&mut rs, "目标远程路径属于系统核心安全配置或认证文件");
                    }
                    ctx.sftp_path.clone()
                }
                _ => None,
            };
            (r, rs, suggested)
        };

        if is_prod {
            push_unique(&mut reasons, "目标主机属于生产环境 (prod)");
            if risk < McpRiskLevel::High {
                risk = McpRiskLevel::High;
            }
        }

        // 7. Determine Allow vs Ask
        let must_ask_for_risk = risk == McpRiskLevel::Critical
            || is_prod
            || (settings.require_approval_for_high_risk && risk >= McpRiskLevel::High);

        let allow_remember_pattern =
            !is_prod && risk < McpRiskLevel::High && suggested_pattern.is_some();
        let allow_host_30m = !is_prod && risk < McpRiskLevel::Critical;

        if must_ask_for_risk {
            return PolicyVerdict {
                decision: McpPolicyDecision::Ask,
                risk_level: risk,
                reasons,
                deny_message: None,
                suggested_pattern,
                allow_remember_pattern,
                allow_host_30m,
                is_prod_host: is_prod,
            };
        }

        if effective_mode == McpHostAccessMode::Allow {
            return PolicyVerdict {
                decision: McpPolicyDecision::Allow,
                risk_level: risk,
                reasons,
                deny_message: None,
                suggested_pattern,
                allow_remember_pattern,
                allow_host_30m,
                is_prod_host: is_prod,
            };
        }

        // Check remembered approved patterns (safe non-prod, non-high-risk commands)
        let pattern_target = if is_exec_tool(&ctx.tool) {
            ctx.command_text.as_deref()
        } else {
            suggested_pattern.as_deref()
        };
        if matches_approved_pattern(
            &settings.approved_patterns,
            ctx.host_id.as_deref(),
            &ctx.tool,
            pattern_target,
        ) {
            return PolicyVerdict {
                decision: McpPolicyDecision::Allow,
                risk_level: risk,
                reasons: vec!["命中已记住的安全批准规则".to_string()],
                deny_message: None,
                suggested_pattern,
                allow_remember_pattern,
                allow_host_30m,
                is_prod_host: is_prod,
            };
        }

        PolicyVerdict {
            decision: McpPolicyDecision::Ask,
            risk_level: risk,
            reasons,
            deny_message: None,
            suggested_pattern,
            allow_remember_pattern,
            allow_host_30m,
            is_prod_host: is_prod,
        }
    }
}

/// Scrubs cloud AK/SK, JWTs, DB connection credentials, PEM keys, and Bearer tokens
/// before returning tool output to an external AI model.
pub fn redact_mcp_output_text(input: &str) -> String {
    let base = redact_sensitive(input);
    let step1 = redact_db_urls(&base);
    let step2 = redact_prefixed_tokens(&step1);
    let step3 = redact_env_secret_assignments(&step2);
    redact_jwts(&step3)
}

fn redact_env_secret_assignments(input: &str) -> String {
    const KEY_MARKERS: [&str; 8] = [
        "aws_secret_access_key",
        "access_key_secret",
        "secret_access_key",
        "api_secret",
        "secret_key",
        "db_password",
        "pgpassword",
        "mysql_pwd",
    ];
    let lower = input.to_ascii_lowercase();
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut idx = 0;
    while idx < input.len() {
        let prev_ok = idx == 0
            || (!bytes[idx - 1].is_ascii_alphanumeric() && bytes[idx - 1] != b'_');
        if prev_ok {
            let matched = KEY_MARKERS
                .iter()
                .copied()
                .find(|m| lower[idx..].starts_with(m));
            if let Some(marker) = matched {
                let after_key = idx + marker.len();
                let mut sep = after_key;
                while sep < bytes.len() && bytes[sep] == b' ' {
                    sep += 1;
                }
                if sep < bytes.len() && matches!(bytes[sep], b'=' | b':') {
                    let mut val_start = sep + 1;
                    while val_start < bytes.len() && bytes[val_start] == b' ' {
                        val_start += 1;
                    }
                    let mut val_end = val_start;
                    while val_end < bytes.len()
                        && !bytes[val_end].is_ascii_whitespace()
                        && !matches!(bytes[val_end], b'"' | b'\'' | b';' | b',' | b')' | b'}')
                    {
                        val_end += 1;
                    }
                    if val_end > val_start {
                        out.push_str(&input[idx..val_start]);
                        out.push_str("[REDACTED_SECRET]");
                        idx = val_end;
                        continue;
                    }
                }
            }
        }
        let ch = input[idx..].chars().next().unwrap();
        out.push(ch);
        idx += ch.len_utf8();
    }
    out
}

pub fn redact_mcp_value(val: &mut Value) {
    match val {
        Value::String(s) => {
            *s = redact_mcp_output_text(s);
        }
        Value::Array(arr) => {
            for item in arr {
                redact_mcp_value(item);
            }
        }
        Value::Object(map) => {
            for v in map.values_mut() {
                redact_mcp_value(v);
            }
        }
        _ => {}
    }
}

fn redact_db_urls(input: &str) -> String {
    const SCHEMES: [&str; 7] = [
        "postgresql://",
        "postgres://",
        "mysql://",
        "mongodb+srv://",
        "mongodb://",
        "rediss://",
        "redis://",
    ];
    let lower = input.to_ascii_lowercase();
    let mut out = String::with_capacity(input.len());
    let mut idx = 0;
    while idx < input.len() {
        let matched = SCHEMES
            .iter()
            .copied()
            .find(|s| lower[idx..].starts_with(s));
        if let Some(scheme) = matched {
            let scheme_end = idx + scheme.len();
            let rest = &input[scheme_end..];
            let authority_end = rest
                .find(|c: char| {
                    c.is_whitespace() || matches!(c, '/' | '"' | '\'' | ',' | ')' | ']' | '}')
                })
                .unwrap_or(rest.len());
            let authority = &rest[..authority_end];
            if let Some(at_pos) = authority.rfind('@') {
                out.push_str(&input[idx..scheme_end]);
                out.push_str("[REDACTED]@");
                out.push_str(&authority[at_pos + 1..]);
                idx = scheme_end + authority_end;
                continue;
            }
        }
        let ch = input[idx..].chars().next().unwrap();
        out.push(ch);
        idx += ch.len_utf8();
    }
    out
}

fn redact_prefixed_tokens(input: &str) -> String {
    const PATTERNS: [(&str, usize, &str); 6] = [
        ("AKIA", 16, "[REDACTED_AWS_KEY]"),
        ("ASIA", 16, "[REDACTED_AWS_KEY]"),
        ("LTAI", 12, "[REDACTED_ALIYUN_KEY]"),
        ("ghp_", 20, "[REDACTED_GH_TOKEN]"),
        ("github_pat_", 20, "[REDACTED_GH_TOKEN]"),
        ("sk-", 20, "[REDACTED_API_KEY]"),
    ];
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut idx = 0;
    while idx < input.len() {
        let prev_ok = idx == 0
            || (!bytes[idx - 1].is_ascii_alphanumeric() && bytes[idx - 1] != b'_');
        let mut replaced = false;
        if prev_ok {
            for (prefix, min_tail, replacement) in PATTERNS {
                if input[idx..].starts_with(prefix) {
                    let mut end = idx + prefix.len();
                    while end < bytes.len()
                        && (bytes[end].is_ascii_alphanumeric()
                            || bytes[end] == b'_'
                            || bytes[end] == b'-')
                    {
                        end += 1;
                    }
                    if end - (idx + prefix.len()) >= min_tail {
                        out.push_str(replacement);
                        idx = end;
                        replaced = true;
                        break;
                    }
                }
            }
        }
        if !replaced {
            let ch = input[idx..].chars().next().unwrap();
            out.push(ch);
            idx += ch.len_utf8();
        }
    }
    out
}

fn is_b64url_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'-' || b == b'_'
}

fn redact_jwts(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut idx = 0;
    while idx < input.len() {
        if input[idx..].starts_with("eyJ") {
            let mut end = idx;
            let mut dots = 0usize;
            while end < bytes.len() && (is_b64url_byte(bytes[end]) || bytes[end] == b'.') {
                if bytes[end] == b'.' {
                    dots += 1;
                }
                end += 1;
            }
            let cand = &input[idx..end];
            if dots == 2 && cand.len() >= 36 {
                let parts: Vec<&str> = cand.split('.').collect();
                if parts.len() == 3
                    && parts[0].len() >= 10
                    && parts[1].len() >= 10
                    && parts[2].len() >= 10
                {
                    out.push_str("[REDACTED_JWT]");
                    idx = end;
                    continue;
                }
            }
        }
        let ch = input[idx..].chars().next().unwrap();
        out.push(ch);
        idx += ch.len_utf8();
    }
    out
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn compute_audit_hash_v1(entry: &McpAuditEntry) -> String {
    let mut hasher = Sha256::new();
    let canonical = format!(
        "{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}",
        entry.prev_hash,
        entry.id,
        entry.timestamp_ms,
        entry.client_name,
        entry.host_id.as_deref().unwrap_or(""),
        entry.host_label,
        entry.tool,
        entry.risk_level,
        entry.decision,
        entry.approval_scope.as_deref().unwrap_or(""),
        entry.summary,
        entry.ok,
        entry.duration_ms
    );
    hasher.update(canonical.as_bytes());
    hex_lower(&hasher.finalize())
}

pub fn compute_audit_hash(entry: &McpAuditEntry) -> String {
    let mut hasher = Sha256::new();
    let canonical = format!(
        "v2|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}",
        entry.prev_hash,
        entry.id,
        entry.timestamp_ms,
        entry.client_name,
        entry.host_id.as_deref().unwrap_or(""),
        entry.host_label,
        entry.tool,
        entry.risk_level,
        entry.decision,
        entry.approval_scope.as_deref().unwrap_or(""),
        entry.summary,
        entry.ok,
        entry.duration_ms,
        entry.error.as_deref().unwrap_or("")
    );
    hasher.update(canonical.as_bytes());
    hex_lower(&hasher.finalize())
}

struct AuditInner {
    entries: VecDeque<McpAuditEntry>,
    last_hash: String,
}

/// Append-only SHA-256 hash-chained persistent audit log (`<data_dir>/mcp_audit.jsonl`).
pub struct McpAuditStore {
    file_path: PathBuf,
    inner: Mutex<AuditInner>,
}

impl McpAuditStore {
    pub fn open(data_dir: &Path) -> Self {
        let file_path = data_dir.join(AUDIT_FILE_NAME);
        let mut entries = VecDeque::with_capacity(MAX_CACHED_AUDIT_ENTRIES);
        let mut last_hash = AUDIT_GENESIS_HASH.to_string();

        if let Ok(raw) = fs::read_to_string(&file_path) {
            for line in raw.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(entry) = serde_json::from_str::<McpAuditEntry>(trimmed) {
                    if !entry.entry_hash.is_empty() {
                        last_hash = entry.entry_hash.clone();
                    }
                    if entries.len() >= MAX_CACHED_AUDIT_ENTRIES {
                        entries.pop_front();
                    }
                    entries.push_back(entry);
                }
            }
        }

        Self {
            file_path,
            inner: Mutex::new(AuditInner { entries, last_hash }),
        }
    }

    pub fn append(&self, mut entry: McpAuditEntry) -> McpAuditEntry {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        entry.prev_hash = guard.last_hash.clone();
        entry.entry_hash = compute_audit_hash(&entry);

        if let Some(parent) = self.file_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(line) = serde_json::to_string(&entry) {
            if let Ok(mut f) = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&self.file_path)
            {
                let _ = writeln!(f, "{line}");
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = fs::set_permissions(&self.file_path, fs::Permissions::from_mode(0o600));
                }
            }
        }

        guard.last_hash = entry.entry_hash.clone();
        if guard.entries.len() >= MAX_CACHED_AUDIT_ENTRIES {
            guard.entries.pop_front();
        }
        guard.entries.push_back(entry.clone());
        entry
    }

    pub fn recent(&self, retention_days: u32) -> Vec<McpAuditEntry> {
        let guard = match self.inner.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if retention_days == 0 {
            return guard.entries.iter().cloned().collect();
        }
        let cutoff = Utc::now().timestamp_millis() - i64::from(retention_days) * 86_400_000;
        guard
            .entries
            .iter()
            .filter(|e| e.timestamp_ms >= cutoff)
            .cloned()
            .collect()
    }

    pub fn prune_expired(&self, retention_days: u32) -> usize {
        if retention_days == 0 {
            return 0;
        }
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let Ok(raw) = fs::read_to_string(&self.file_path) else {
            return 0;
        };
        let cutoff = Utc::now().timestamp_millis() - i64::from(retention_days) * 86_400_000;
        let mut kept: Vec<McpAuditEntry> = Vec::new();
        let mut dropped = 0usize;
        for line in raw.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(entry) = serde_json::from_str::<McpAuditEntry>(trimmed) {
                if entry.timestamp_ms >= cutoff {
                    kept.push(entry);
                } else {
                    dropped += 1;
                }
            }
        }
        if dropped == 0 {
            return 0;
        }
        let mut prev = AUDIT_GENESIS_HASH.to_string();
        let mut buf = String::new();
        for entry in &mut kept {
            entry.prev_hash = prev.clone();
            entry.entry_hash = compute_audit_hash(entry);
            prev = entry.entry_hash.clone();
            if let Ok(line) = serde_json::to_string(entry) {
                buf.push_str(&line);
                buf.push('\n');
            }
        }
        if crate::storage::write_atomic_bytes(&self.file_path, buf.as_bytes(), true).is_ok() {
            guard.last_hash = prev;
            guard.entries.clear();
            let start = kept.len().saturating_sub(MAX_CACHED_AUDIT_ENTRIES);
            for e in kept.into_iter().skip(start) {
                guard.entries.push_back(e);
            }
            return dropped;
        }
        0
    }

    pub fn clear(&self) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        guard.entries.clear();
        guard.last_hash = AUDIT_GENESIS_HASH.to_string();
        let _ = fs::remove_file(&self.file_path);
    }

    pub fn verify_chain(&self) -> McpAuditChainStatus {
        let _guard = match self.inner.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let Ok(raw) = fs::read_to_string(&self.file_path) else {
            return McpAuditChainStatus {
                valid: true,
                count: 0,
                broken_index: None,
            };
        };

        let mut expected_prev = AUDIT_GENESIS_HASH.to_string();
        let mut count = 0usize;
        for line in raw.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(entry) = serde_json::from_str::<McpAuditEntry>(trimmed) else {
                return McpAuditChainStatus {
                    valid: false,
                    count,
                    broken_index: Some(count),
                };
            };
            let hash_matches = compute_audit_hash(&entry) == entry.entry_hash
                || compute_audit_hash_v1(&entry) == entry.entry_hash;
            if entry.prev_hash != expected_prev || !hash_matches {
                return McpAuditChainStatus {
                    valid: false,
                    count,
                    broken_index: Some(count),
                };
            }
            expected_prev = entry.entry_hash;
            count += 1;
        }
        McpAuditChainStatus {
            valid: true,
            count,
            broken_index: None,
        }
    }

    pub fn export_csv(&self) -> String {
        let _guard = match self.inner.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let mut out = String::from(
            "\u{FEFF}timestamp_utc,client,host,tool,risk,decision,approval_scope,ok,duration_ms,summary,error,entry_hash\n",
        );
        if let Ok(raw) = fs::read_to_string(&self.file_path) {
            for line in raw.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(e) = serde_json::from_str::<McpAuditEntry>(trimmed) {
                    let ts = Utc
                        .timestamp_millis_opt(e.timestamp_ms)
                        .single()
                        .map(|d| d.to_rfc3339())
                        .unwrap_or_else(|| e.timestamp_ms.to_string());
                    let row = [
                        csv_escape(&ts),
                        csv_escape(&e.client_name),
                        csv_escape(&e.host_label),
                        csv_escape(&e.tool),
                        csv_escape(&e.risk_level),
                        csv_escape(&e.decision),
                        csv_escape(e.approval_scope.as_deref().unwrap_or("")),
                        e.ok.to_string(),
                        e.duration_ms.to_string(),
                        csv_escape(&e.summary),
                        csv_escape(e.error.as_deref().unwrap_or("")),
                        csv_escape(&e.entry_hash),
                    ];
                    out.push_str(&row.join(","));
                    out.push('\n');
                }
            }
        }
        out
    }
}

fn csv_escape(raw: &str) -> String {
    let clean = raw.replace(['\r', '\n'], " ");
    if clean.contains([',', '"']) {
        format!("\"{}\"", clean.replace('"', "\"\""))
    } else {
        clean
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn command_analyzer_splits_unwraps_and_classifies_risks() {
        let crit = analyze_command_risk("echo ok && sudo bash -c 'rm -rf /'");
        assert_eq!(crit.risk_level, McpRiskLevel::Critical);
        assert!(crit.suggested_pattern.is_none());

        let obf = analyze_command_risk("echo cm0gLXJmIC8= | base64 -d | sh");
        assert_eq!(obf.risk_level, McpRiskLevel::Critical);

        let sql = analyze_command_risk("mysql -e \"DROP DATABASE prod_orders;\"");
        assert_eq!(sql.risk_level, McpRiskLevel::Critical);

        let fw = analyze_command_risk("sudo iptables -F");
        assert_eq!(fw.risk_level, McpRiskLevel::Critical);

        let high = analyze_command_risk("sudo systemctl restart nginx");
        assert_eq!(high.risk_level, McpRiskLevel::High);
        assert_eq!(
            high.suggested_pattern.as_deref(),
            Some("systemctl restart")
        );

        let med = analyze_command_risk("df -h");
        assert_eq!(med.risk_level, McpRiskLevel::Medium);
        assert_eq!(med.suggested_pattern.as_deref(), Some("df"));
    }

    #[test]
    fn default_policy_enforces_host_modes_prod_tag_and_adhoc_block() {
        let engine = DefaultMcpPolicyEngine;
        let mut settings = McpSettings::default();
        settings
            .host_policies
            .insert("h-deny".into(), McpHostAccessMode::Deny);
        settings
            .host_policies
            .insert("h-ro".into(), McpHostAccessMode::Readonly);
        settings
            .host_policies
            .insert("h-allow".into(), McpHostAccessMode::Allow);

        // 1. Default policy is Ask for ssh_exec
        let ctx_default = PolicyContext {
            client_name: "cursor".into(),
            tool: "ssh_exec".into(),
            host_id: Some("h-normal".into()),
            host_label: "dev-01".into(),
            host_group: "Dev".into(),
            host_tags: vec![],
            is_adhoc_host: false,
            command_text: Some("uptime".into()),
            sftp_action: None,
            sftp_path: None,
        };
        let v = engine.evaluate(&ctx_default, &settings);
        assert_eq!(v.decision, McpPolicyDecision::Ask);
        assert!(v.allow_remember_pattern);
        assert!(v.allow_host_30m);

        // 2. Deny host blocks even read-only tools
        let ctx_deny = PolicyContext {
            host_id: Some("h-deny".into()),
            tool: "sftp_list_dir".into(),
            ..ctx_default.clone()
        };
        assert_eq!(
            engine.evaluate(&ctx_deny, &settings).decision,
            McpPolicyDecision::Deny
        );

        // 3. Readonly host allows sftp_list_dir but denies ssh_exec
        let ctx_ro_read = PolicyContext {
            host_id: Some("h-ro".into()),
            tool: "sftp_list_dir".into(),
            ..ctx_default.clone()
        };
        assert_eq!(
            engine.evaluate(&ctx_ro_read, &settings).decision,
            McpPolicyDecision::Allow
        );
        let ctx_ro_exec = PolicyContext {
            host_id: Some("h-ro".into()),
            ..ctx_default.clone()
        };
        assert_eq!(
            engine.evaluate(&ctx_ro_exec, &settings).decision,
            McpPolicyDecision::Deny
        );

        // 4. Allow host still forces Ask on prod tag or Critical commands
        let ctx_prod_allow = PolicyContext {
            host_id: Some("h-allow".into()),
            host_tags: vec!["prod".into()],
            ..ctx_default.clone()
        };
        let v_prod = engine.evaluate(&ctx_prod_allow, &settings);
        assert_eq!(v_prod.decision, McpPolicyDecision::Ask);
        assert!(v_prod.is_prod_host);
        assert!(!v_prod.allow_remember_pattern);
        assert!(!v_prod.allow_host_30m);

        // 5. Ad-hoc ssh_connect is denied by default
        let ctx_adhoc = PolicyContext {
            tool: "ssh_connect".into(),
            host_id: None,
            is_adhoc_host: true,
            ..ctx_default
        };
        assert_eq!(
            engine.evaluate(&ctx_adhoc, &settings).decision,
            McpPolicyDecision::Deny
        );
    }

    #[test]
    fn output_redactor_masks_cloud_keys_jwts_and_db_urls() {
        let sample = concat!(
            "AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE ",
            "ALIYUN=LTAI5tAbCdEfGhIjKlMn ",
            "DB=postgres://admin:S3cr3tPass@10.0.0.5:5432/prod ",
            "TOKEN=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"
        );
        let scrubbed = redact_mcp_output_text(sample);
        assert!(!scrubbed.contains("AKIAIOSFODNN7EXAMPLE"));
        assert!(!scrubbed.contains("LTAI5tAbCdEfGhIjKlMn"));
        assert!(!scrubbed.contains("S3cr3tPass"));
        assert!(!scrubbed.contains("dozjgNryP4J3jVmNHl0w5N"));
        assert!(scrubbed.contains("[REDACTED_AWS_KEY]"));
        assert!(scrubbed.contains("[REDACTED_ALIYUN_KEY]"));
        assert!(scrubbed.contains("postgres://[REDACTED]@10.0.0.5:5432/prod"));
        assert!(scrubbed.contains("[REDACTED_JWT]"));
    }

    #[test]
    fn hash_chained_audit_store_persists_verifies_and_detects_tampering() {
        let dir = std::env::temp_dir().join(format!("arcshell_audit_chain_{}", Uuid::new_v4()));
        let store = McpAuditStore::open(&dir);

        let e1 = store.append(McpAuditEntry {
            id: "1".into(),
            timestamp_ms: Utc::now().timestamp_millis(),
            tool: "ssh_exec".into(),
            summary: "uptime".into(),
            ok: true,
            error: None,
            duration_ms: 42,
            client_name: "cursor 0.45".into(),
            host_id: Some("h1".into()),
            host_label: "web-01".into(),
            risk_level: "medium".into(),
            decision: "approved".into(),
            approval_scope: Some("once".into()),
            prev_hash: String::new(),
            entry_hash: String::new(),
        });
        let e2 = store.append(McpAuditEntry {
            id: "2".into(),
            timestamp_ms: Utc::now().timestamp_millis(),
            tool: "sftp_write_file".into(),
            summary: "/etc/nginx/site.conf".into(),
            ok: false,
            error: Some("denied".into()),
            duration_ms: 5,
            client_name: "cursor 0.45".into(),
            host_id: Some("h1".into()),
            host_label: "web-01".into(),
            risk_level: "high".into(),
            decision: "denied".into(),
            approval_scope: Some("deny".into()),
            prev_hash: String::new(),
            entry_hash: String::new(),
        });
        assert_eq!(e2.prev_hash, e1.entry_hash);

        // Reopen from disk and verify hash chain + CSV
        let reopened = McpAuditStore::open(&dir);
        let status = reopened.verify_chain();
        assert!(status.valid);
        assert_eq!(status.count, 2);
        let csv = reopened.export_csv();
        assert!(csv.contains("cursor 0.45"));
        assert!(csv.contains("web-01"));

        // Tamper with the first entry on disk and confirm chain verification detects it
        let path = dir.join(AUDIT_FILE_NAME);
        let tampered = fs::read_to_string(&path)
            .unwrap()
            .replace("uptime", "rm -rf /");
        fs::write(&path, tampered).unwrap();
        let bad = reopened.verify_chain();
        assert!(!bad.valid);
        assert_eq!(bad.broken_index, Some(0));

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn blocks_command_substitution_backgrounding_and_sftp_download_bypass() {
        assert!(!is_read_only_tool("sftp_download"));
        assert!(is_local_write_tool("sftp_download"));

        let patterns = vec![McpApprovedPattern {
            id: "p1".into(),
            host_id: Some("h1".into()),
            tool: "ssh_exec".into(),
            command_prefix: "df -h".into(),
            created_at: 0,
        }];
        assert!(matches_approved_pattern(&patterns, Some("h1"), "ssh_exec", Some("df -h /")));
        assert!(!matches_approved_pattern(
            &patterns,
            Some("h1"),
            "ssh_exec",
            Some("df -h $(rm -rf /)")
        ));
        assert!(!matches_approved_pattern(
            &patterns,
            Some("h1"),
            "ssh_exec",
            Some("df -h & rm -rf /")
        ));
        assert!(!matches_approved_pattern(
            &patterns,
            Some("h1"),
            "ssh_exec",
            Some("df -h `id`")
        ));
        assert!(!matches_approved_pattern(
            &patterns,
            Some("h1"),
            "ssh_exec",
            Some("df -h > /etc/crontab")
        ));

        let r_sub = analyze_command_risk("echo $(rm -rf /etc)");
        assert_eq!(r_sub.risk_level, McpRiskLevel::Critical);
        let r_py = analyze_command_risk("python3 -c 'import shutil; shutil.rmtree(\"/var\")'");
        assert_eq!(r_py.risk_level, McpRiskLevel::Critical);
        assert!(is_critical_remote_path("/etc/sudoers"));
        assert!(is_critical_remote_path("/root/.ssh/authorized_keys"));
        assert!(is_sensitive_local_path("C:\\Users\\admin\\.ssh"));
    }
}
