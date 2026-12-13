use crate::models::{CrontabJob, DockerContainerInfo, RemoteSearchMatch, SystemdServiceInfo};
use crate::ssh::SshManager;
use anyhow::{anyhow, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use std::collections::HashMap;

fn quote_posix(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

pub fn validate_container_id(raw: &str) -> Result<&str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err(anyhow!("invalid container ID/name"));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
    {
        return Err(anyhow!("container ID/name contains illegal characters"));
    }
    Ok(trimmed)
}

pub fn validate_systemd_unit(raw: &str) -> Result<&str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 160 {
        return Err(anyhow!("invalid systemd unit name"));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-' | '@' | ':'))
    {
        return Err(anyhow!("systemd unit name contains illegal characters"));
    }
    Ok(trimmed)
}

pub fn parse_docker_output(raw: &str) -> Vec<DockerContainerInfo> {
    let mut in_stats = false;
    let mut stats_map: HashMap<String, (String, String)> = HashMap::new();
    let mut ps_lines = Vec::new();

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed == "===DOCKER_STATS===" {
            in_stats = true;
            continue;
        }
        if trimmed == "===DOCKER_PS===" || trimmed.is_empty() {
            continue;
        }
        if in_stats {
            let cols: Vec<&str> = line.split('\t').collect();
            if cols.len() >= 3 {
                stats_map.insert(
                    cols[0].trim().to_string(),
                    (cols[1].trim().to_string(), cols[2].trim().to_string()),
                );
            }
        } else {
            ps_lines.push(line);
        }
    }

    let mut out = Vec::new();
    for line in ps_lines {
        let cols: Vec<&str> = line.split('\t').collect();
        if cols.len() < 5 {
            continue;
        }
        let id = cols[0].trim().to_string();
        let name = cols[1].trim().trim_start_matches('/').to_string();
        let image = cols[2].trim().to_string();
        let status = cols[3].trim().to_string();
        let state = cols[4].trim().to_ascii_lowercase();
        let ports = cols.get(5).map(|s| s.trim()).unwrap_or("").to_string();
        let (cpu_percent, mem_usage) = stats_map
            .get(&id)
            .or_else(|| stats_map.get(&name))
            .cloned()
            .unwrap_or_else(|| ("-".to_string(), "-".to_string()));
        out.push(DockerContainerInfo {
            id,
            name,
            image,
            status,
            state,
            ports,
            cpu_percent,
            mem_usage,
        });
    }
    out
}

pub async fn list_docker_containers(
    ssh: &SshManager,
    session_id: &str,
) -> Result<Vec<DockerContainerInfo>> {
    let cmd = r#"sh -c '
if ! command -v docker >/dev/null 2>&1; then
  echo "__NO_DOCKER__"
  exit 0
fi
echo "===DOCKER_PS==="
docker ps -a --format "{{.ID}}	{{.Names}}	{{.Image}}	{{.Status}}	{{.State}}	{{.Ports}}" 2>/dev/null
echo "===DOCKER_STATS==="
docker stats --no-stream --format "{{.ID}}	{{.CPUPerc}}	{{.MemUsage}}" 2>/dev/null || true
'"#;
    let res = ssh.exec_command(session_id, cmd).await?;
    if res.stdout.contains("__NO_DOCKER__") {
        return Err(anyhow!("Docker CLI is not installed on this server"));
    }
    Ok(parse_docker_output(&res.stdout))
}

pub async fn docker_container_action(
    ssh: &SshManager,
    session_id: &str,
    container_id: &str,
    action: &str,
) -> Result<String> {
    let cid = validate_container_id(container_id)?;
    let verb = match action.trim().to_ascii_lowercase().as_str() {
        "start" => "start",
        "stop" => "stop",
        "restart" => "restart",
        "pause" => "pause",
        "unpause" => "unpause",
        other => {
            return Err(anyhow!(
                "unsupported docker action '{other}'; expected start, stop, restart, pause, or unpause"
            ))
        }
    };
    let cmd = format!("docker {verb} {}", quote_posix(cid));
    let res = ssh.exec_command(session_id, &cmd).await?;
    if res.exit_code != 0 {
        let msg = if res.stderr.trim().is_empty() {
            res.stdout.trim()
        } else {
            res.stderr.trim()
        };
        return Err(anyhow!("docker {verb} failed: {msg}"));
    }
    Ok(res.stdout.trim().to_string())
}

pub fn parse_systemd_output(raw: &str) -> Vec<SystemdServiceInfo> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let cleaned = line.trim().trim_start_matches('●').trim();
        if cleaned.is_empty() {
            continue;
        }
        let mut parts = cleaned.split_whitespace();
        let Some(unit) = parts.next() else { continue };
        if !unit.ends_with(".service") {
            continue;
        }
        let Some(load_state) = parts.next() else { continue };
        let Some(active_state) = parts.next() else { continue };
        let Some(sub_state) = parts.next() else { continue };
        let description = parts.collect::<Vec<_>>().join(" ");
        out.push(SystemdServiceInfo {
            unit: unit.to_string(),
            load_state: load_state.to_string(),
            active_state: active_state.to_string(),
            sub_state: sub_state.to_string(),
            description,
        });
    }
    out
}

pub async fn list_systemd_services(
    ssh: &SshManager,
    session_id: &str,
) -> Result<Vec<SystemdServiceInfo>> {
    let cmd = r#"sh -c '
if ! command -v systemctl >/dev/null 2>&1; then
  echo "__NO_SYSTEMCTL__"
  exit 0
fi
systemctl list-units --type=service --all --no-pager --no-legend --plain 2>/dev/null | head -n 120
'"#;
    let res = ssh.exec_command(session_id, cmd).await?;
    if res.stdout.contains("__NO_SYSTEMCTL__") {
        return Err(anyhow!("systemctl is not available on this server"));
    }
    Ok(parse_systemd_output(&res.stdout))
}

pub async fn systemd_service_action(
    ssh: &SshManager,
    session_id: &str,
    unit: &str,
    action: &str,
) -> Result<String> {
    let valid_unit = validate_systemd_unit(unit)?;
    let verb = match action.trim().to_ascii_lowercase().as_str() {
        "start" => "start",
        "stop" => "stop",
        "restart" => "restart",
        "reload" => "reload",
        other => {
            return Err(anyhow!(
                "unsupported systemd action '{other}'; expected start, stop, restart, or reload"
            ))
        }
    };
    let cmd = format!(
        "systemctl {verb} {} 2>&1 || sudo -n systemctl {verb} {} 2>&1",
        quote_posix(valid_unit),
        quote_posix(valid_unit)
    );
    let res = ssh.exec_command(session_id, &cmd).await?;
    if res.exit_code != 0 {
        return Err(anyhow!(
            "systemctl {verb} {} failed: {}",
            valid_unit,
            res.stdout.trim()
        ));
    }
    Ok(res.stdout.trim().to_string())
}

pub fn parse_remote_search_output(raw: &str, search_content: bool) -> Vec<RemoteSearchMatch> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if search_content {
            // grep -rnI format: path:line_num:preview
            let mut parts = line.splitn(3, ':');
            let Some(path) = parts.next() else { continue };
            let Some(ln_str) = parts.next() else { continue };
            let preview = parts.next().unwrap_or("").trim().to_string();
            let line_number = ln_str.trim().parse::<u32>().ok();
            out.push(RemoteSearchMatch {
                path: path.trim().to_string(),
                line_number,
                preview: preview.chars().take(240).collect(),
                is_dir: false,
            });
        } else {
            // find format: D\tpath or F\tpath
            if let Some((kind, path)) = line.split_once('\t') {
                out.push(RemoteSearchMatch {
                    path: path.trim().to_string(),
                    line_number: None,
                    preview: String::new(),
                    is_dir: kind.trim() == "D",
                });
            } else {
                out.push(RemoteSearchMatch {
                    path: trimmed.to_string(),
                    line_number: None,
                    preview: String::new(),
                    is_dir: false,
                });
            }
        }
    }
    out
}

/// Searches remote directory recursively by filename (`find`) or file text content (`grep -rnI`).
pub async fn search_remote_files(
    ssh: &SshManager,
    session_id: &str,
    base_dir: &str,
    query: &str,
    search_content: bool,
    max_results: usize,
) -> Result<Vec<RemoteSearchMatch>> {
    let q = query.trim();
    if q.is_empty() {
        return Err(anyhow!("search query cannot be empty"));
    }
    let dir = if base_dir.trim().is_empty() {
        "/"
    } else {
        base_dir.trim()
    };
    let limit = max_results.clamp(1, 200);
    let cmd = if search_content {
        format!(
            "grep -rnIF --exclude-dir=.git --exclude-dir=node_modules -- {} {} 2>/dev/null | head -n {}",
            quote_posix(q),
            quote_posix(dir),
            limit
        )
    } else {
        let pattern = format!("*{q}*");
        // POSIX-portable find: works on GNU, BusyBox, Alpine, macOS, and FreeBSD without requiring `-printf`.
        format!(
            "find {} -maxdepth 6 \\( -name .git -o -name node_modules \\) -prune -o -iname {} -exec sh -c 'for p; do if [ -d \"$p\" ]; then printf \"D\\t%s\\n\" \"$p\"; else printf \"F\\t%s\\n\" \"$p\"; fi; done' _ {{}} + 2>/dev/null | head -n {}",
            quote_posix(dir),
            quote_posix(&pattern),
            limit
        )
    };
    let res = ssh.exec_command(session_id, &cmd).await?;
    Ok(parse_remote_search_output(&res.stdout, search_content))
}

const CRON_DISABLED_PREFIX: &str = "# ARCSHELL_DISABLED: ";
const CRON_MACROS: &[&str] = &[
    "@reboot",
    "@yearly",
    "@annually",
    "@monthly",
    "@weekly",
    "@daily",
    "@midnight",
    "@hourly",
];

fn split_cron_schedule_and_cmd(line: &str) -> Option<(String, String)> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }
    if trimmed.starts_with('@') {
        let mut parts = trimmed.splitn(2, char::is_whitespace);
        let sched = parts.next()?.trim();
        let cmd = parts.next()?.trim();
        if CRON_MACROS.iter().any(|m| m.eq_ignore_ascii_case(sched)) && !cmd.is_empty() {
            return Some((sched.to_string(), cmd.to_string()));
        }
        return None;
    }
    let mut fields = Vec::with_capacity(5);
    let mut rest = trimmed;
    for _ in 0..5 {
        rest = rest.trim_start();
        let idx = rest.find(char::is_whitespace)?;
        let token = &rest[..idx];
        if token.contains('=') {
            return None;
        }
        fields.push(token);
        rest = &rest[idx..];
    }
    let cmd = rest.trim();
    if cmd.is_empty() {
        return None;
    }
    Some((fields.join(" "), cmd.to_string()))
}

pub fn parse_crontab_output(raw: &str) -> Vec<CrontabJob> {
    let mut jobs = Vec::new();
    let mut pending_comment = String::new();
    for (idx, raw_line) in raw.lines().enumerate() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            pending_comment.clear();
            continue;
        }
        if let Some(disabled_body) = trimmed.strip_prefix(CRON_DISABLED_PREFIX) {
            if let Some((schedule, command)) = split_cron_schedule_and_cmd(disabled_body) {
                jobs.push(CrontabJob {
                    id: format!("cron-{idx}"),
                    schedule,
                    command,
                    comment: std::mem::take(&mut pending_comment),
                    enabled: false,
                });
                continue;
            }
        }
        if let Some(comment_text) = trimmed.strip_prefix('#') {
            pending_comment = comment_text.trim().to_string();
            continue;
        }
        if let Some((schedule, command)) = split_cron_schedule_and_cmd(trimmed) {
            jobs.push(CrontabJob {
                id: format!("cron-{idx}"),
                schedule,
                command,
                comment: std::mem::take(&mut pending_comment),
                enabled: true,
            });
        } else {
            pending_comment.clear();
        }
    }
    jobs
}

pub fn validate_crontab_job(job: &CrontabJob) -> Result<()> {
    let sched = job.schedule.trim();
    let cmd = job.command.trim();
    if sched.is_empty() || cmd.is_empty() {
        return Err(anyhow!("crontab schedule and command cannot be empty"));
    }
    if sched.contains('\n') || sched.contains('\r') || cmd.contains('\n') || cmd.contains('\r') {
        return Err(anyhow!("crontab fields cannot contain newline characters"));
    }
    if sched.starts_with('@') {
        if !CRON_MACROS.iter().any(|m| m.eq_ignore_ascii_case(sched)) {
            return Err(anyhow!("unsupported cron macro '{sched}'"));
        }
        return Ok(());
    }
    let count = sched.split_whitespace().count();
    if count != 5 {
        return Err(anyhow!(
            "cron schedule '{sched}' must have 5 fields (min hour dom mon dow) or a macro like @daily"
        ));
    }
    Ok(())
}

pub fn render_crontab_file(existing_raw: &str, jobs: &[CrontabJob]) -> Result<String> {
    let mut header_lines = Vec::new();
    for line in existing_raw.lines() {
        let t = line.trim();
        // Preserve environment assignments like PATH=, SHELL=, MAILTO=
        if !t.is_empty()
            && !t.starts_with('#')
            && split_cron_schedule_and_cmd(t).is_none()
            && t.contains('=')
        {
            header_lines.push(t.to_string());
        }
    }
    let mut out = String::new();
    for h in header_lines {
        out.push_str(&h);
        out.push('\n');
    }
    if !out.is_empty() && !jobs.is_empty() {
        out.push('\n');
    }
    for job in jobs {
        validate_crontab_job(job)?;
        let comment = job.comment.replace(['\r', '\n'], " ");
        if !comment.trim().is_empty() {
            out.push_str(&format!("# {}\n", comment.trim()));
        }
        let line = format!("{} {}", job.schedule.trim(), job.command.trim());
        if job.enabled {
            out.push_str(&line);
            out.push('\n');
        } else {
            out.push_str(CRON_DISABLED_PREFIX);
            out.push_str(&line);
            out.push('\n');
        }
    }
    Ok(out)
}

pub async fn list_crontab_jobs(ssh: &SshManager, session_id: &str) -> Result<Vec<CrontabJob>> {
    let res = ssh
        .exec_command(session_id, "crontab -l 2>/dev/null || true")
        .await?;
    Ok(parse_crontab_output(&res.stdout))
}

pub async fn save_crontab_jobs(
    ssh: &SshManager,
    session_id: &str,
    jobs: &[CrontabJob],
) -> Result<Vec<CrontabJob>> {
    let existing = ssh
        .exec_command(session_id, "crontab -l 2>/dev/null || true")
        .await
        .map(|r| r.stdout)
        .unwrap_or_default();
    let rendered = render_crontab_file(&existing, jobs)?;
    let b64 = B64.encode(rendered.as_bytes());
    let cmd = format!(
        "sh -c 'umask 077; bak=$(mktemp /tmp/.arcshell-crontab.XXXXXX 2>/dev/null || printf \"%s/.arcshell-crontab.bak\" \"$HOME\"); crontab -l > \"$bak\" 2>/dev/null || true; (printf \"%s\" {b64} | base64 -d 2>/dev/null || printf \"%s\" {b64} | base64 -D) | crontab -'"
    );
    let res = ssh.exec_command(session_id, &cmd).await?;
    if res.exit_code != 0 {
        let msg = if res.stderr.trim().is_empty() {
            res.stdout.trim()
        } else {
            res.stderr.trim()
        };
        return Err(anyhow!("failed installing crontab: {msg}"));
    }
    list_crontab_jobs(ssh, session_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_docker_ps_and_stats() {
        let raw = "===DOCKER_PS===\nabc123\tnginx-web\tnginx:1.27\tUp 3 days\trunning\t0.0.0.0:80->80/tcp\n===DOCKER_STATS===\nabc123\t1.25%\t24.5MiB / 4GiB\n";
        let list = parse_docker_output(raw);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "nginx-web");
        assert_eq!(list[0].cpu_percent, "1.25%");
        assert_eq!(list[0].mem_usage, "24.5MiB / 4GiB");
    }

    #[test]
    fn parses_systemd_units_and_validates_identifiers() {
        let raw = "  nginx.service loaded active running A high performance web server\n● fail.service loaded failed failed Broken daemon\n";
        let list = parse_systemd_output(raw);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].unit, "nginx.service");
        assert_eq!(list[1].active_state, "failed");

        assert!(validate_container_id("nginx_web-01").is_ok());
        assert!(validate_container_id("bad;rm -rf /").is_err());
        assert!(validate_systemd_unit("nginx@prod.service").is_ok());
        assert!(validate_systemd_unit("nginx && id").is_err());
    }

    #[test]
    fn parses_grep_and_find_matches() {
        let grep_raw = "/etc/nginx/nginx.conf:42:    proxy_pass http://127.0.0.1:8080;\n";
        let m1 = parse_remote_search_output(grep_raw, true);
        assert_eq!(m1.len(), 1);
        assert_eq!(m1[0].path, "/etc/nginx/nginx.conf");
        assert_eq!(m1[0].line_number, Some(42));
        assert!(m1[0].preview.contains("proxy_pass"));

        let find_raw = "F\t/etc/nginx/nginx.conf\nD\t/etc/nginx/conf.d\n";
        let m2 = parse_remote_search_output(find_raw, false);
        assert_eq!(m2.len(), 2);
        assert!(!m2[0].is_dir);
        assert!(m2[1].is_dir);
    }

    #[test]
    fn parses_and_renders_crontab_with_env_and_disabled_jobs() {
        let raw = "SHELL=/bin/bash\nPATH=/usr/local/sbin:/usr/local/bin:/usr/bin:/bin\n\n# Nightly backup\n0 3 * * * /opt/backup.sh\n# Paused task\n# ARCSHELL_DISABLED: */5 * * * * /opt/check.sh\n@reboot /opt/init.sh\n";
        let jobs = parse_crontab_output(raw);
        assert_eq!(jobs.len(), 3);
        assert_eq!(jobs[0].schedule, "0 3 * * *");
        assert_eq!(jobs[0].comment, "Nightly backup");
        assert!(jobs[0].enabled);
        assert!(!jobs[1].enabled);
        assert_eq!(jobs[1].schedule, "*/5 * * * *");
        assert_eq!(jobs[2].schedule, "@reboot");

        let rendered = render_crontab_file(raw, &jobs).unwrap();
        assert!(rendered.contains("SHELL=/bin/bash"));
        assert!(rendered.contains("0 3 * * * /opt/backup.sh"));
        assert!(rendered.contains("# ARCSHELL_DISABLED: */5 * * * * /opt/check.sh"));
        assert!(rendered.contains("@reboot /opt/init.sh"));

        let bad = CrontabJob {
            id: "bad".into(),
            schedule: "* * *".into(),
            command: "echo hi".into(),
            comment: String::new(),
            enabled: true,
        };
        assert!(validate_crontab_job(&bad).is_err());
    }
}
