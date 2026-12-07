use chrono::Utc;
use log::{Level, LevelFilter, Log, Metadata, Record};
use std::backtrace::Backtrace;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const MAX_LOG_BYTES: u64 = 2 * 1024 * 1024;
const MAX_TAIL_LINES: usize = 200;
const MAX_CRASH_FILES_IN_REPORT: usize = 3;
const MAX_CRASH_BYTES_IN_REPORT: usize = 16 * 1024;

static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();
static LOG_LOCK: Mutex<()> = Mutex::new(());
static HOOK_INSTALLED: OnceLock<()> = OnceLock::new();
static LOGGER_INSTALLED: OnceLock<()> = OnceLock::new();

struct ArcShellLogger;

static ARCSHELL_LOGGER: ArcShellLogger = ArcShellLogger;

impl Log for ArcShellLogger {
    fn enabled(&self, metadata: &Metadata<'_>) -> bool {
        metadata.level() <= Level::Info
    }

    fn log(&self, record: &Record<'_>) {
        if !self.enabled(record.metadata()) {
            return;
        }
        let target = record.target();
        let msg = format!("[{target}] {}", record.args());
        log_event(record.level().as_str(), &msg);
    }

    fn flush(&self) {}
}

#[derive(Debug, Clone, Default)]
pub struct DiagnosticsSummary {
    pub saved_hosts: usize,
    pub active_sessions: usize,
    pub mcp_enabled: bool,
}

pub fn logs_dir_for(data_dir: &Path) -> PathBuf {
    data_dir.join("logs")
}

/// Scrubs credentials, PEM private keys, Bearer tokens, and URL userinfo from log lines and reports.
pub fn redact_sensitive(input: &str) -> String {
    let step1 = redact_pem_blocks(input);
    let step2 = redact_bearer_tokens(&step1);
    let step3 = redact_url_credentials(&step2);
    redact_kv_secrets(&step3)
}

fn redact_pem_blocks(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(begin_idx) = rest.find("-----BEGIN ") {
        out.push_str(&rest[..begin_idx]);
        let after_begin = &rest[begin_idx..];
        let header_end = after_begin[11..]
            .find("-----")
            .map(|rel| 11 + rel + 5);
        let Some(hdr_end) = header_end else {
            out.push_str(after_begin);
            return out;
        };
        let header = &after_begin[..hdr_end];
        if header.contains("PRIVATE KEY") {
            if let Some(end_marker) = after_begin[hdr_end..].find("-----END ") {
                let tail = &after_begin[hdr_end + end_marker..];
                let end_len = tail[9..]
                    .find("-----")
                    .map(|rel| 9 + rel + 5)
                    .unwrap_or(tail.len());
                out.push_str("[REDACTED_PRIVATE_KEY]");
                rest = &tail[end_len..];
            } else {
                out.push_str("[REDACTED_PRIVATE_KEY]");
                return out;
            }
        } else {
            out.push_str(header);
            rest = &after_begin[hdr_end..];
        }
    }
    out.push_str(rest);
    out
}

fn redact_bearer_tokens(input: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut idx = 0;
    while idx < input.len() {
        if lower[idx..].starts_with("bearer ") {
            out.push_str(&input[idx..idx + 7]);
            out.push_str("[REDACTED]");
            idx += 7;
            while idx < bytes.len()
                && !matches!(
                    bytes[idx],
                    b' ' | b'\t' | b'\r' | b'\n' | b'"' | b'\'' | b',' | b'}' | b']' | b')' | b';'
                )
            {
                idx += 1;
            }
        } else {
            let ch = input[idx..].chars().next().unwrap();
            out.push(ch);
            idx += ch.len_utf8();
        }
    }
    out
}

fn redact_url_credentials(input: &str) -> String {
    const SCHEMES: [&str; 6] = [
        "socks5h://",
        "socks5://",
        "socks4://",
        "https://",
        "http://",
        "ssh://",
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

fn redact_kv_secrets(input: &str) -> String {
    const KEYS: [&str; 7] = [
        "privatekeypem",
        "private_key_pem",
        "passphrase",
        "authtoken",
        "auth_token",
        "password",
        "secret",
    ];
    let lower = input.to_ascii_lowercase();
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut idx = 0;
    while idx < input.len() {
        let matched = KEYS.iter().copied().find(|k| lower[idx..].starts_with(k));
        if let Some(key) = matched {
            let prev_ok = idx == 0
                || (!bytes[idx - 1].is_ascii_alphanumeric() && bytes[idx - 1] != b'_');
            let mut pos = idx + key.len();
            if prev_ok && pos < bytes.len() {
                // Skip optional closing quote around JSON key
                let mut scan = pos;
                if scan < bytes.len() && matches!(bytes[scan], b'"' | b'\'') {
                    scan += 1;
                }
                while scan < bytes.len() && bytes[scan] == b' ' {
                    scan += 1;
                }
                if scan < bytes.len() && matches!(bytes[scan], b':' | b'=') {
                    scan += 1;
                    while scan < bytes.len() && bytes[scan] == b' ' {
                        scan += 1;
                    }
                    out.push_str(&input[idx..scan]);
                    if scan < bytes.len() && matches!(bytes[scan], b'"' | b'\'') {
                        let quote = bytes[scan];
                        out.push(quote as char);
                        out.push_str("[REDACTED]");
                        out.push(quote as char);
                        pos = scan + 1;
                        while pos < bytes.len() {
                            if bytes[pos] == b'\\' && pos + 1 < bytes.len() {
                                pos += 2;
                                continue;
                            }
                            if bytes[pos] == quote {
                                pos += 1;
                                break;
                            }
                            pos += 1;
                        }
                    } else {
                        out.push_str("[REDACTED]");
                        pos = scan;
                        while pos < bytes.len()
                            && !matches!(
                                bytes[pos],
                                b' ' | b'\t' | b'\r' | b'\n' | b',' | b'}' | b']' | b';' | b'&'
                            )
                        {
                            pos += 1;
                        }
                    }
                    idx = pos;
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

/// Initializes local rolling logging, connects the global `log` crate backend, and installs a
/// panic hook that writes sanitized crash reports into `<data_dir>/logs/`.
pub fn init(data_dir: &Path, portable: bool) {
    let dir = logs_dir_for(data_dir);
    let _ = fs::create_dir_all(&dir);
    let _ = LOG_DIR.set(dir);

    let _ = LOGGER_INSTALLED.get_or_init(|| {
        if log::set_logger(&ARCSHELL_LOGGER).is_ok() {
            log::set_max_level(LevelFilter::Info);
        }
    });

    log_event(
        "INFO",
        &format!(
            "ArcShell v{} started (os={}, arch={}, portable={})",
            env!("CARGO_PKG_VERSION"),
            std::env::consts::OS,
            std::env::consts::ARCH,
            portable
        ),
    );

    let _ = HOOK_INSTALLED.get_or_init(|| {
        let prev_hook = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            let raw_payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
                (*s).to_string()
            } else if let Some(s) = info.payload().downcast_ref::<String>() {
                s.clone()
            } else {
                "non-string panic payload".to_string()
            };
            let payload = redact_sensitive(&raw_payload);
            let location = info
                .location()
                .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
                .unwrap_or_else(|| "unknown".to_string());
            let thread_name = std::thread::current()
                .name()
                .unwrap_or("unnamed")
                .to_string();
            let bt = Backtrace::force_capture();
            let now = Utc::now();

            let report = format!(
                "ArcShell Crash Report\n\
                 Timestamp (UTC): {}\n\
                 Version: {}\n\
                 Platform: {} / {}\n\
                 Thread: {}\n\
                 Location: {}\n\
                 Message: {}\n\n\
                 Backtrace:\n{}\n",
                now.to_rfc3339(),
                env!("CARGO_PKG_VERSION"),
                std::env::consts::OS,
                std::env::consts::ARCH,
                thread_name,
                location,
                payload,
                bt
            );

            if let Some(dir) = LOG_DIR.get() {
                let _ = fs::create_dir_all(dir);
                let filename = format!("crash-{}.log", now.format("%Y%m%d-%H%M%S"));
                let _ = fs::write(dir.join(filename), report.as_bytes());
            }
            log_event(
                "PANIC",
                &format!("thread={thread_name} location={location} msg={payload}"),
            );
            prev_hook(info);
        }));
    });
}

fn append_line_to_dir(dir: &Path, level: &str, message: &str) {
    let _guard = match LOG_LOCK.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    if fs::create_dir_all(dir).is_err() {
        return;
    }
    let log_path = dir.join("arcshell.log");
    if fs::metadata(&log_path).is_ok_and(|m| m.len() >= MAX_LOG_BYTES) {
        let rotated = dir.join("arcshell.log.1");
        let _ = fs::remove_file(&rotated);
        let _ = fs::rename(&log_path, &rotated);
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&log_path) {
        let ts = Utc::now().to_rfc3339();
        let clean_msg = redact_sensitive(message).replace(['\r', '\n'], " ");
        let _ = writeln!(f, "[{ts}] [{level}] {clean_msg}");
    }
}

pub fn log_event(level: &str, message: &str) {
    if let Some(dir) = LOG_DIR.get() {
        append_line_to_dir(dir, level, message);
    }
}

fn read_tail_lines(path: &Path, max_lines: usize) -> String {
    let Ok(content) = fs::read_to_string(path) else {
        return String::new();
    };
    let lines: Vec<&str> = content.lines().collect();
    let start = lines.len().saturating_sub(max_lines);
    redact_sensitive(&lines[start..].join("\n"))
}

fn clean_display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.into_owned()
    }
}

/// Builds a local sanitized plain-text diagnostics report for user-initiated export.
pub fn build_diagnostics_report(
    data_dir: &Path,
    portable: bool,
    summary: Option<&DiagnosticsSummary>,
) -> String {
    let mut out = String::with_capacity(4096);
    out.push_str("======================================================================\n");
    out.push_str("ArcShell 本地脱敏诊断报告 / ArcShell Sanitized Local Diagnostics Report\n");
    out.push_str("======================================================================\n");
    out.push_str(
        "隐私提示 / Privacy Notice:\n\
         本报告仅在您主动点击「导出脱敏诊断包」时于本地生成，绝不会自动上传。\n\
         报告已自动脱敏密码、私钥 PEM、Bearer Token 与代理凭据，且不包含主机地址清单；\n\
         发送给技术支持 (admin@fwpt.cn) 前请仍自行复核。\n\n",
    );
    out.push_str(&format!("Generated (UTC): {}\n", Utc::now().to_rfc3339()));
    out.push_str(&format!("App Version:     {}\n", env!("CARGO_PKG_VERSION")));
    out.push_str(&format!(
        "OS / Arch:       {} / {}\n",
        std::env::consts::OS,
        std::env::consts::ARCH
    ));
    out.push_str(&format!("Portable Mode:   {}\n", portable));
    out.push_str(&format!("Data Dir:        {}\n", clean_display_path(data_dir)));
    if let Some(s) = summary {
        out.push_str(&format!("Saved Hosts:     {}\n", s.saved_hosts));
        out.push_str(&format!("Active Sessions: {}\n", s.active_sessions));
        out.push_str(&format!("MCP Enabled:     {}\n", s.mcp_enabled));
    }

    let dir = logs_dir_for(data_dir);
    out.push_str("\n----------------------------------------------------------------------\n");
    out.push_str("Recent Application Log (arcshell.log)\n");
    out.push_str("----------------------------------------------------------------------\n");
    let log_tail = read_tail_lines(&dir.join("arcshell.log"), MAX_TAIL_LINES);
    if log_tail.is_empty() {
        out.push_str("(no log entries recorded yet)\n");
    } else {
        out.push_str(&log_tail);
        out.push('\n');
    }

    let mut crash_files: Vec<PathBuf> = fs::read_dir(&dir)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("crash-") && n.ends_with(".log"))
        })
        .collect();
    crash_files.sort();
    crash_files.reverse();

    out.push_str("\n----------------------------------------------------------------------\n");
    out.push_str(&format!("Recent Crash Reports (found: {})\n", crash_files.len()));
    out.push_str("----------------------------------------------------------------------\n");
    if crash_files.is_empty() {
        out.push_str("(none — no crashes recorded)\n");
    } else {
        for path in crash_files.into_iter().take(MAX_CRASH_FILES_IN_REPORT) {
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("crash.log");
            out.push_str(&format!("\n--- {name} ---\n"));
            if let Ok(raw) = fs::read_to_string(&path) {
                let sanitized = redact_sensitive(&raw);
                if sanitized.len() > MAX_CRASH_BYTES_IN_REPORT {
                    let mut end = MAX_CRASH_BYTES_IN_REPORT;
                    while end > 0 && !sanitized.is_char_boundary(end) {
                        end -= 1;
                    }
                    out.push_str(&sanitized[..end]);
                    out.push_str("\n...(truncated)...\n");
                } else {
                    out.push_str(&sanitized);
                    if !sanitized.ends_with('\n') {
                        out.push('\n');
                    }
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn redacts_secrets_from_logs_and_urls() {
        let sample = concat!(
            "Authorization: Bearer tok_super_secret_12345 ",
            "proxy=socks5://alice:P@ssw0rd!@10.0.0.1:1080 ",
            "{\"password\":\"hunter2\",\"authToken\":\"xyz999\"} ",
            "-----BEGIN OPENSSH PRIVATE KEY-----\nabcdef12345\n-----END OPENSSH PRIVATE KEY-----"
        );
        let cleaned = redact_sensitive(sample);
        assert!(!cleaned.contains("tok_super_secret_12345"));
        assert!(!cleaned.contains("P@ssw0rd!"));
        assert!(!cleaned.contains("hunter2"));
        assert!(!cleaned.contains("xyz999"));
        assert!(!cleaned.contains("abcdef12345"));
        assert!(cleaned.contains("Bearer [REDACTED]"));
        assert!(cleaned.contains("socks5://[REDACTED]@10.0.0.1:1080"));
        assert!(cleaned.contains("[REDACTED_PRIVATE_KEY]"));
    }

    #[test]
    fn builds_diagnostics_report_with_logs_and_crash_files() {
        let tmp = std::env::temp_dir().join(format!("arcshell-diag-test-{}", Uuid::new_v4()));
        let dir = logs_dir_for(&tmp);
        append_line_to_dir(&dir, "INFO", "startup ok");
        append_line_to_dir(&dir, "WARN", "auth error password=topsecret\nnext line");
        fs::write(
            dir.join("crash-20261207-120000.log"),
            "ArcShell Crash Report\nMessage: synthetic Bearer secret_abc\n",
        )
        .unwrap();

        let summary = DiagnosticsSummary {
            saved_hosts: 3,
            active_sessions: 1,
            mcp_enabled: false,
        };
        let report = build_diagnostics_report(&tmp, true, Some(&summary));
        assert!(report.contains(env!("CARGO_PKG_VERSION")));
        assert!(report.contains("Portable Mode:   true"));
        assert!(report.contains("Saved Hosts:     3"));
        assert!(report.contains("startup ok"));
        assert!(!report.contains("topsecret"));
        assert!(!report.contains("secret_abc"));
        assert!(report.contains("crash-20261207-120000.log"));

        let _ = fs::remove_dir_all(&tmp);
    }
}
