use crate::crypto::generate_totp_code;
use crate::models::{HostConfig, LoginTriggerRule};
use chrono::Utc;
use regex::{Regex, RegexBuilder};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const MAX_WINDOW_CHARS: usize = 2048;
const REPEAT_COOLDOWN_MS: u64 = 450;
const MAX_TOTAL_FIRES_PER_PANE: usize = 128;

#[derive(Clone)]
pub struct TriggerContext {
    pub username: String,
    pub host: String,
    pub password: Option<String>,
    pub totp_secret: Option<String>,
}

impl TriggerContext {
    pub fn from_host(h: &HostConfig) -> Self {
        Self {
            username: h.username.clone(),
            host: h.host.clone(),
            password: h.password.clone(),
            totp_secret: h.totp_secret.clone(),
        }
    }
}

struct CompiledTrigger {
    rule: LoginTriggerRule,
    regex: Option<Regex>,
    fired_count: usize,
    last_fired: Option<Instant>,
}

struct PaneTriggerState {
    rules: Vec<CompiledTrigger>,
    ctx: TriggerContext,
    rolling_text: String,
    total_fires: usize,
}

#[derive(Default)]
pub struct TriggerRuntime {
    session_configs: Mutex<HashMap<String, (Vec<LoginTriggerRule>, TriggerContext)>>,
    panes: Mutex<HashMap<String, PaneTriggerState>>,
}

/// Strips ANSI CSI/OSC/2-byte escape sequences so trigger patterns match visible prompt text reliably.
pub fn strip_ansi_sequences(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            match chars.peek().copied() {
                Some('[') => {
                    chars.next();
                    for ch in chars.by_ref() {
                        if ('@'..='~').contains(&ch) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    while let Some(ch) = chars.next() {
                        if ch == '\x07' {
                            break;
                        }
                        if ch == '\x1b' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                Some(_) => {
                    chars.next();
                }
                None => {}
            }
            continue;
        }
        if c != '\r' {
            out.push(c);
        }
    }
    out
}

fn expand_trigger_payload(template: &str, ctx: &TriggerContext) -> String {
    let mut out = template
        .replace("{{username}}", &ctx.username)
        .replace("{{host}}", &ctx.host);
    if out.contains("{{password}}") {
        let pw = ctx.password.as_deref().unwrap_or("");
        out = out.replace("{{password}}", pw);
    }
    if out.contains("{{totp}}") {
        let now_secs = Utc::now().timestamp().max(0) as u64;
        let code = ctx
            .totp_secret
            .as_deref()
            .and_then(|sec| generate_totp_code(sec, now_secs).ok())
            .unwrap_or_default();
        out = out.replace("{{totp}}", &code);
    }
    // Support literal escape helpers like `\r`, `\n`, `\t`, `\x03`
    out = out
        .replace("\\r", "\r")
        .replace("\\n", "\n")
        .replace("\\t", "\t");
    out
}

impl TriggerRuntime {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    pub fn register_session(&self, session_id: &str, host: &HostConfig) {
        let enabled_rules: Vec<LoginTriggerRule> = host
            .login_triggers
            .iter()
            .filter(|r| r.enabled && !r.expect.trim().is_empty())
            .cloned()
            .collect();
        if enabled_rules.is_empty() {
            return;
        }
        let ctx = TriggerContext::from_host(host);
        if let Ok(mut guard) = self.session_configs.lock() {
            guard.insert(session_id.to_string(), (enabled_rules, ctx));
        }
    }

    pub fn attach_pane(&self, session_id: &str, pane_id: &str) -> bool {
        let config = self
            .session_configs
            .lock()
            .ok()
            .and_then(|g| g.get(session_id).cloned());
        let Some((rules, ctx)) = config else {
            return false;
        };
        let mut compiled = Vec::with_capacity(rules.len());
        for rule in rules {
            let regex = if rule.is_regex {
                RegexBuilder::new(&rule.expect)
                    .size_limit(1 << 18)
                    .build()
                    .ok()
            } else {
                None
            };
            if rule.is_regex && regex.is_none() {
                continue;
            }
            compiled.push(CompiledTrigger {
                rule,
                regex,
                fired_count: 0,
                last_fired: None,
            });
        }
        if compiled.is_empty() {
            return false;
        }
        if let Ok(mut panes) = self.panes.lock() {
            panes.insert(
                pane_id.to_string(),
                PaneTriggerState {
                    rules: compiled,
                    ctx,
                    rolling_text: String::new(),
                    total_fires: 0,
                },
            );
        }
        true
    }

    pub fn detach_pane(&self, pane_id: &str) {
        if let Ok(mut panes) = self.panes.lock() {
            panes.remove(pane_id);
        }
    }

    pub fn remove_session(&self, session_id: &str) {
        if let Ok(mut guard) = self.session_configs.lock() {
            guard.remove(session_id);
        }
    }

    /// Evaluates incoming terminal bytes for `pane_id` and returns any payloads to auto-send.
    pub fn process_output(&self, pane_id: &str, raw_bytes: &[u8]) -> Vec<String> {
        let mut panes = match self.panes.lock() {
            Ok(g) => g,
            Err(_) => return Vec::new(),
        };
        let Some(state) = panes.get_mut(pane_id) else {
            return Vec::new();
        };
        if state.total_fires >= MAX_TOTAL_FIRES_PER_PANE {
            return Vec::new();
        }

        let chunk = String::from_utf8_lossy(raw_bytes);
        let stripped = strip_ansi_sequences(&chunk);
        if stripped.is_empty() {
            return Vec::new();
        }
        state.rolling_text.push_str(&stripped);
        if state.rolling_text.len() > MAX_WINDOW_CHARS {
            let drop_to = state.rolling_text.len() - MAX_WINDOW_CHARS;
            let mut idx = drop_to;
            while idx < state.rolling_text.len() && !state.rolling_text.is_char_boundary(idx) {
                idx += 1;
            }
            state.rolling_text.drain(..idx);
        }

        let now = Instant::now();
        let cooldown = Duration::from_millis(REPEAT_COOLDOWN_MS);
        let mut responses = Vec::new();
        let mut matched_any = false;

        for trig in &mut state.rules {
            if trig.rule.once && trig.fired_count > 0 {
                continue;
            }
            if let Some(last) = trig.last_fired {
                if now.duration_since(last) < cooldown {
                    continue;
                }
            }
            let is_match = if let Some(ref re) = trig.regex {
                re.is_match(&state.rolling_text)
            } else {
                state.rolling_text.contains(&trig.rule.expect)
            };
            if is_match {
                let mut payload = expand_trigger_payload(&trig.rule.send, &state.ctx);
                if trig.rule.auto_enter && !payload.ends_with('\r') && !payload.ends_with('\n') {
                    payload.push('\r');
                }
                trig.fired_count += 1;
                trig.last_fired = Some(now);
                state.total_fires += 1;
                matched_any = true;
                responses.push(payload);
                // Only fire one trigger per chunk so chained prompts (e.g. sudo -> password) settle cleanly
                break;
            }
        }

        if matched_any {
            state.rolling_text.clear();
        }
        responses
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{AuthType, HostProtocol};

    fn dummy_host(triggers: Vec<LoginTriggerRule>) -> HostConfig {
        HostConfig {
            id: "h1".into(),
            name: "Switch".into(),
            group: "Net".into(),
            host: "10.0.0.1".into(),
            port: 22,
            username: "ops".into(),
            auth_type: AuthType::Password,
            password: Some("SudoPass!9".into()),
            private_key_path: None,
            private_key_pem: None,
            passphrase: None,
            totp_secret: None,
            jump_host_id: None,
            color_tag: "#38BDF8".into(),
            tags: vec![],
            keepalive_sec: 15,
            notes: None,
            protocol: HostProtocol::Ssh,
            proxy_url: None,
            startup_command: None,
            term_type: None,
            encoding: None,
            legacy_compat: false,
            forward_agent: false,
            serial_baud: None,
            serial_data_bits: None,
            serial_parity: None,
            serial_stop_bits: None,
            serial_flow_control: None,
            auto_tunnels: vec![],
            login_triggers: triggers,
            created_at: 0,
            last_connected_at: None,
        }
    }

    #[test]
    fn expect_send_triggers_strip_ansi_and_expand_password_once() {
        let rt = TriggerRuntime::new();
        let host = dummy_host(vec![
            LoginTriggerRule {
                id: "t1".into(),
                name: "Auto sudo".into(),
                expect: "[sudo] password for".into(),
                send: "{{password}}".into(),
                is_regex: false,
                auto_enter: true,
                once: true,
                mask_secret: true,
                enabled: true,
            },
            LoginTriggerRule {
                id: "t2".into(),
                name: "Paging".into(),
                expect: r"--\s*More\s*--".into(),
                send: " ".into(),
                is_regex: true,
                auto_enter: false,
                once: false,
                mask_secret: false,
                enabled: true,
            },
        ]);
        rt.register_session("s1", &host);
        assert!(rt.attach_pane("s1", "p1"));

        let out = rt.process_output("p1", b"\x1b[33m[sudo] password for ops:\x1b[0m ");
        assert_eq!(out, vec!["SudoPass!9\r".to_string()]);

        // Once rule should not fire a second time
        let out2 = rt.process_output("p1", b"[sudo] password for ops: ");
        assert!(out2.is_empty());

        // Regex rule matches paging prompt without adding CR
        let out3 = rt.process_output("p1", b"line 1\n -- More -- ");
        assert_eq!(out3, vec![" ".to_string()]);
    }
}
