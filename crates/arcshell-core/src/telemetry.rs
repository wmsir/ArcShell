use crate::models::{
    DiskMetric, ListeningPortMetric, NetInterfaceMetric, ProcessMetric, ServerMetrics,
};
use std::collections::HashMap;

#[derive(Debug, Clone, Default)]
pub struct NetSnapshot {
    pub timestamp_ms: i64,
    pub interfaces: HashMap<String, (u64, u64)>,
}

/// Compact POSIX shell command that collects Linux /proc, macOS (Darwin), and FreeBSD telemetry
/// in a single SSH exec round-trip.
pub fn telemetry_probe_command() -> &'static str {
    r#"sh -c '
OS_TYPE=$(uname -s)
echo "===META==="
hostname 2>/dev/null || uname -n
uname -r
uname -m
if [ -f /etc/os-release ]; then
  . /etc/os-release 2>/dev/null
  echo "${PRETTY_NAME:-$NAME}"
elif [ "$OS_TYPE" = "Darwin" ]; then
  echo "macOS $(sw_vers -productVersion 2>/dev/null || uname -r)"
else
  uname -s
fi
if [ "$OS_TYPE" = "Linux" ]; then
  echo "===UPTIME==="
  cat /proc/uptime 2>/dev/null
  echo "===LOAD==="
  cat /proc/loadavg 2>/dev/null
  echo "===CPU_MODEL==="
  grep -m1 "model name" /proc/cpuinfo 2>/dev/null | cut -d: -f2-
  echo "===CPU_S1==="
  grep "^cpu" /proc/stat 2>/dev/null
  sleep 0.25
  echo "===CPU_S2==="
  grep "^cpu" /proc/stat 2>/dev/null
  echo "===MEM==="
  cat /proc/meminfo 2>/dev/null
  echo "===NET==="
  cat /proc/net/dev 2>/dev/null
  echo "===TCP==="
  awk "NR>1 && \$4==\"01\"{c++} END{print c+0}" /proc/net/tcp 2>/dev/null
  echo "===DISK==="
  df -P -k 2>/dev/null
  echo "===PS==="
  (ps -eo pid=,user=,%cpu=,%mem=,comm= --sort=-%cpu 2>/dev/null || ps -eo pid=,user=,%cpu=,%mem=,comm= 2>/dev/null || ps -o pid,user,comm 2>/dev/null) | head -n 15
  echo "===PORTS==="
  (ss -tulnpH 2>/dev/null || netstat -tulnp 2>/dev/null) | head -n 30
elif [ "$OS_TYPE" = "Darwin" ]; then
  echo "===UPTIME==="
  BOOT=$(sysctl -n kern.boottime 2>/dev/null | sed -n "s/.*sec = \([0-9]*\).*/\1/p")
  NOW=$(date +%s 2>/dev/null || echo 0)
  if [ -n "$BOOT" ] && [ "$NOW" -gt "$BOOT" ]; then echo "$((NOW - BOOT))"; else echo "0"; fi
  echo "===LOAD==="
  sysctl -n vm.loadavg 2>/dev/null | tr -d "{}"
  echo "===CPU_MODEL==="
  sysctl -n machdep.cpu.brand_string 2>/dev/null || echo "Apple Silicon"
  echo "===DARWIN_CPU==="
  top -l 1 -n 0 2>/dev/null | grep -m1 "CPU usage" || true
  sysctl -n hw.ncpu 2>/dev/null || echo "1"
  echo "===DARWIN_MEM==="
  echo "MEMSIZE:$(sysctl -n hw.memsize 2>/dev/null || echo 0)"
  vm_stat 2>/dev/null || true
  echo "SWAP:$(sysctl -n vm.swapusage 2>/dev/null || true)"
  echo "===NET_BSD==="
  netstat -ibn 2>/dev/null || true
  echo "===TCP==="
  netstat -an -p tcp 2>/dev/null | awk "\$6==\"ESTABLISHED\"{c++} END{print c+0}"
  echo "===DISK==="
  df -P -k 2>/dev/null
  echo "===PS==="
  ps -axo pid=,user=,%cpu=,%mem=,comm= -r 2>/dev/null | head -n 15
  echo "===PORTS==="
  lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null | tail -n +2 | head -n 30
else
  echo "===UPTIME==="
  BOOT=$(sysctl -n kern.boottime 2>/dev/null | sed -n "s/.*sec = \([0-9]*\).*/\1/p")
  NOW=$(date +%s 2>/dev/null || echo 0)
  if [ -n "$BOOT" ] && [ "$NOW" -gt "$BOOT" ]; then echo "$((NOW - BOOT))"; else echo "0"; fi
  echo "===LOAD==="
  sysctl -n vm.loadavg 2>/dev/null | tr -d "{}"
  echo "===CPU_MODEL==="
  sysctl -n hw.model 2>/dev/null || echo "BSD CPU"
  echo "===BSD_CPU_S1==="
  sysctl -n kern.cp_time 2>/dev/null || true
  sleep 0.25
  echo "===BSD_CPU_S2==="
  sysctl -n kern.cp_time 2>/dev/null || true
  echo "===BSD_MEM==="
  echo "PHYSMEM:$(sysctl -n hw.physmem 2>/dev/null || echo 0)"
  echo "PAGESIZE:$(sysctl -n hw.pagesize 2>/dev/null || echo 4096)"
  echo "FREE:$(sysctl -n vm.stats.vm.v_free_count 2>/dev/null || echo 0)"
  echo "INACTIVE:$(sysctl -n vm.stats.vm.v_inactive_count 2>/dev/null || echo 0)"
  echo "CACHE:$(sysctl -n vm.stats.vm.v_cache_count 2>/dev/null || echo 0)"
  echo "===NET_BSD==="
  netstat -ibn 2>/dev/null || true
  echo "===TCP==="
  netstat -an -p tcp 2>/dev/null | awk "\$6==\"ESTABLISHED\"{c++} END{print c+0}"
  echo "===DISK==="
  df -P -k 2>/dev/null
  echo "===PS==="
  ps -axo pid=,user=,%cpu=,%mem=,comm= 2>/dev/null | head -n 15
  echo "===PORTS==="
  netstat -tulnp 2>/dev/null | head -n 30
fi
'"#
}

#[derive(Debug, Clone, Copy)]
struct CpuTimes {
    idle: u64,
    total: u64,
}

fn parse_cpu_stat_lines(section: &str) -> HashMap<String, CpuTimes> {
    let mut map = HashMap::new();
    for line in section.lines() {
        let mut parts = line.split_whitespace();
        let Some(name) = parts.next() else {
            continue;
        };
        if !name.starts_with("cpu") {
            continue;
        }
        let nums: Vec<u64> = parts.filter_map(|p| p.parse::<u64>().ok()).collect();
        if nums.len() < 4 {
            continue;
        }
        let idle = nums[3] + nums.get(4).copied().unwrap_or(0);
        let total: u64 = nums.iter().sum();
        map.insert(name.to_string(), CpuTimes { idle, total });
    }
    map
}

fn compute_cpu_usage(s1: &str, s2: &str) -> (f32, Vec<f32>) {
    let m1 = parse_cpu_stat_lines(s1);
    let m2 = parse_cpu_stat_lines(s2);

    let calc = |k: &str| -> Option<f32> {
        let a = m1.get(k)?;
        let b = m2.get(k)?;
        let d_total = b.total.saturating_sub(a.total);
        let d_idle = b.idle.saturating_sub(a.idle);
        if d_total == 0 {
            return Some(0.0);
        }
        let busy = d_total.saturating_sub(d_idle) as f32;
        Some(((busy / d_total as f32) * 100.0).clamp(0.0, 100.0))
    };

    let overall = calc("cpu").unwrap_or(0.0);
    let mut core_keys: Vec<(usize, String)> = m2
        .keys()
        .filter_map(|k| {
            k.strip_prefix("cpu")
                .and_then(|rest| if rest.is_empty() { None } else { rest.parse::<usize>().ok() })
                .map(|idx| (idx, k.clone()))
        })
        .collect();
    core_keys.sort_by_key(|(idx, _)| *idx);
    let cores = core_keys
        .into_iter()
        .filter_map(|(_, k)| calc(&k))
        .collect();
    (overall, cores)
}

pub fn parse_telemetry_output(
    session_id: &str,
    raw: &str,
    prev_net: Option<&NetSnapshot>,
    now_ms: i64,
    rtt_ms: u64,
) -> (ServerMetrics, NetSnapshot) {
    let mut sections: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut current = "";
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("===") && trimmed.ends_with("===") && trimmed.len() > 6 {
            current = &trimmed[3..trimmed.len() - 3];
            sections.entry(current).or_default();
        } else if !current.is_empty() {
            sections.entry(current).or_default().push(line);
        }
    }

    let get_sec = |name: &str| -> String {
        sections
            .get(name)
            .map(|v| v.join("\n"))
            .unwrap_or_default()
    };

    let meta_lines: Vec<&str> = sections
        .get("META")
        .map(|v| v.iter().map(|s| s.trim()).collect())
        .unwrap_or_default();
    let hostname = meta_lines.first().copied().unwrap_or("unknown").to_string();
    let kernel = meta_lines.get(1).copied().unwrap_or("-").to_string();
    let arch = meta_lines.get(2).copied().unwrap_or("-").to_string();
    let os_name = meta_lines
        .get(3)
        .copied()
        .filter(|s| !s.is_empty())
        .unwrap_or("Linux")
        .to_string();

    let uptime_sec = get_sec("UPTIME")
        .split_whitespace()
        .next()
        .and_then(|v| v.parse::<f64>().ok())
        .map(|v| v.max(0.0) as u64)
        .unwrap_or(0);

    let load_parts: Vec<f32> = get_sec("LOAD")
        .split_whitespace()
        .take(3)
        .filter_map(|v| v.parse::<f32>().ok())
        .collect();
    let load_avg = [
        load_parts.first().copied().unwrap_or(0.0),
        load_parts.get(1).copied().unwrap_or(0.0),
        load_parts.get(2).copied().unwrap_or(0.0),
    ];

    let cpu_model = get_sec("CPU_MODEL").trim().to_string();
    let (mut cpu_percent, mut cpu_cores) =
        compute_cpu_usage(&get_sec("CPU_S1"), &get_sec("CPU_S2"));
    if cpu_cores.is_empty() && cpu_percent == 0.0 {
        let darwin_cpu = get_sec("DARWIN_CPU");
        if !darwin_cpu.trim().is_empty() {
            let (pct, cores) = parse_darwin_cpu(&darwin_cpu);
            cpu_percent = pct;
            cpu_cores = cores;
        } else {
            let bsd_s1 = get_sec("BSD_CPU_S1");
            let bsd_s2 = get_sec("BSD_CPU_S2");
            if !bsd_s1.trim().is_empty() && !bsd_s2.trim().is_empty() {
                cpu_percent = parse_bsd_cpu_delta(&bsd_s1, &bsd_s2);
            }
        }
    }

    // Parse Linux /proc/meminfo, macOS vm_stat, or FreeBSD sysctl memory
    let mut mem_map: HashMap<String, u64> = HashMap::new();
    for line in get_sec("MEM").lines() {
        if let Some((k, rest)) = line.split_once(':') {
            if let Some(val) = rest.split_whitespace().next().and_then(|n| n.parse::<u64>().ok()) {
                mem_map.insert(k.trim().to_string(), val);
            }
        }
    }
    let (mem_total_kb, mem_used_kb, mem_cached_kb, swap_total_kb, swap_used_kb) =
        if let Some(&total) = mem_map.get("MemTotal") {
            let mem_free = mem_map.get("MemFree").copied().unwrap_or(0);
            let buffers = mem_map.get("Buffers").copied().unwrap_or(0);
            let cached = mem_map.get("Cached").copied().unwrap_or(0)
                + mem_map.get("SReclaimable").copied().unwrap_or(0);
            let mem_available = mem_map
                .get("MemAvailable")
                .copied()
                .unwrap_or_else(|| mem_free.saturating_add(buffers).saturating_add(cached));
            let used = total.saturating_sub(mem_available);
            let sw_tot = mem_map.get("SwapTotal").copied().unwrap_or(0);
            let sw_free = mem_map.get("SwapFree").copied().unwrap_or(0);
            (total, used, cached, sw_tot, sw_tot.saturating_sub(sw_free))
        } else if !get_sec("DARWIN_MEM").trim().is_empty() {
            let (t, u, st, su) = parse_darwin_mem(&get_sec("DARWIN_MEM"));
            (t, u, 0, st, su)
        } else if !get_sec("BSD_MEM").trim().is_empty() {
            let (t, u, st, su) = parse_bsd_mem(&get_sec("BSD_MEM"));
            (t, u, 0, st, su)
        } else {
            (0, 0, 0, 0, 0)
        };

    // Parse Linux /proc/net/dev or BSD/macOS netstat -ibn
    let dt_sec = prev_net
        .map(|p| ((now_ms - p.timestamp_ms).max(200) as f64) / 1000.0)
        .unwrap_or(1.0);
    let mut net_interfaces = Vec::new();
    let mut current_iface_map = HashMap::new();
    let mut total_rx_bps = 0u64;
    let mut total_tx_bps = 0u64;
    let mut total_rx_bytes = 0u64;
    let mut total_tx_bytes = 0u64;

    let mut raw_iface_totals: Vec<(String, u64, u64)> = Vec::new();
    for line in get_sec("NET").lines() {
        let Some((iface_raw, rest)) = line.split_once(':') else {
            continue;
        };
        let iface = iface_raw.trim();
        if iface == "lo" || iface.is_empty() {
            continue;
        }
        let cols: Vec<u64> = rest
            .split_whitespace()
            .filter_map(|s| s.parse::<u64>().ok())
            .collect();
        if cols.len() < 10 {
            continue;
        }
        raw_iface_totals.push((iface.to_string(), cols[0], cols[8]));
    }
    if raw_iface_totals.is_empty() {
        raw_iface_totals = parse_bsd_netstat_ibn(&get_sec("NET_BSD"));
    }

    for (iface, rx_bytes, tx_bytes) in raw_iface_totals {
        current_iface_map.insert(iface.clone(), (rx_bytes, tx_bytes));

        let (rx_bps, tx_bps) = if let Some(prev) = prev_net.and_then(|p| p.interfaces.get(&iface)) {
            let drx = rx_bytes.saturating_sub(prev.0);
            let dtx = tx_bytes.saturating_sub(prev.1);
            ((drx as f64 / dt_sec) as u64, (dtx as f64 / dt_sec) as u64)
        } else {
            (0, 0)
        };

        total_rx_bps = total_rx_bps.saturating_add(rx_bps);
        total_tx_bps = total_tx_bps.saturating_add(tx_bps);
        total_rx_bytes = total_rx_bytes.saturating_add(rx_bytes);
        total_tx_bytes = total_tx_bytes.saturating_add(tx_bytes);

        net_interfaces.push(NetInterfaceMetric {
            name: iface,
            rx_bps,
            tx_bps,
            rx_total: rx_bytes,
            tx_total: tx_bytes,
        });
    }

    let tcp_established = get_sec("TCP")
        .trim()
        .parse::<u32>()
        .unwrap_or(0);

    // Parse df -P -k
    let mut disks = Vec::new();
    for (idx, line) in get_sec("DISK").lines().enumerate() {
        if idx == 0 {
            continue;
        }
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 6 {
            continue;
        }
        let fs = cols[0];
        if fs == "tmpfs"
            || fs == "devtmpfs"
            || fs == "udev"
            || (fs == "overlay" && cols[5].contains("/docker/"))
        {
            continue;
        }
        let total_kb = cols[1].parse::<u64>().unwrap_or(0);
        if total_kb == 0 {
            continue;
        }
        let used_kb = cols[2].parse::<u64>().unwrap_or(0);
        let avail_kb = cols[3].parse::<u64>().unwrap_or(0);
        let pct_str = cols[4].trim_end_matches('%');
        let use_percent = pct_str
            .parse::<f32>()
            .unwrap_or_else(|_| (used_kb as f32 / total_kb as f32) * 100.0);
        let mount_point = cols[5..].join(" ");
        disks.push(DiskMetric {
            filesystem: fs.to_string(),
            mount_point,
            total_kb,
            used_kb,
            avail_kb,
            use_percent,
        });
    }

    // Parse ps
    let mut processes = Vec::new();
    for line in get_sec("PS").lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 5 {
            continue;
        }
        let Ok(pid) = cols[0].parse::<u32>() else {
            continue;
        };
        let user = cols[1].to_string();
        let cpu_percent = cols[2].parse::<f32>().unwrap_or(0.0);
        let mem_percent = cols[3].parse::<f32>().unwrap_or(0.0);
        let command = cols[4..].join(" ");
        processes.push(ProcessMetric {
            pid,
            user,
            cpu_percent,
            mem_percent,
            command,
        });
    }

    let listening_ports = parse_listening_ports(&get_sec("PORTS"));

    let metrics = ServerMetrics {
        session_id: session_id.to_string(),
        timestamp_ms: now_ms,
        rtt_ms,
        hostname,
        os_name,
        kernel,
        arch,
        uptime_sec,
        cpu_percent,
        cpu_cores,
        cpu_model,
        load_avg,
        mem_total_kb,
        mem_used_kb,
        mem_cached_kb,
        swap_total_kb,
        swap_used_kb,
        net_rx_bps: total_rx_bps,
        net_tx_bps: total_tx_bps,
        net_rx_total: total_rx_bytes,
        net_tx_total: total_tx_bytes,
        net_interfaces,
        disks,
        processes,
        tcp_established,
        listening_ports,
    };

    let snapshot = NetSnapshot {
        timestamp_ms: now_ms,
        interfaces: current_iface_map,
    };

    (metrics, snapshot)
}

fn split_addr_port(endpoint: &str) -> Option<(String, u16)> {
    let (addr, port_str) = endpoint.rsplit_once(':')?;
    let port = port_str.parse::<u16>().ok()?;
    if port == 0 {
        return None;
    }
    let clean_addr = if addr.is_empty() { "*" } else { addr };
    Some((clean_addr.to_string(), port))
}

fn parse_ss_users(tail: &str) -> (String, Option<u32>) {
    let process = if let Some(q1) = tail.find('"') {
        let rest = &tail[q1 + 1..];
        rest.find('"')
            .map(|q2| rest[..q2].to_string())
            .unwrap_or_default()
    } else {
        String::new()
    };
    let pid = tail.find("pid=").and_then(|idx| {
        let rest = &tail[idx + 4..];
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        digits.parse::<u32>().ok()
    });
    (process, pid)
}

pub fn parse_listening_ports(section: &str) -> Vec<ListeningPortMetric> {
    let mut out = Vec::new();
    for raw_line in section.lines() {
        let line = raw_line.trim();
        if line.is_empty()
            || line.starts_with("Netid")
            || line.starts_with("Active")
            || line.starts_with("Proto")
            || line.starts_with("COMMAND")
        {
            continue;
        }
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.is_empty() {
            continue;
        }

        let proto_lower = cols[0].to_ascii_lowercase();
        if proto_lower.starts_with("tcp") || proto_lower.starts_with("udp") {
            // Distinguish `ss` (col[1] is LISTEN/UNCONN) vs `netstat` (col[1]/col[2] are numbers)
            if cols.len() >= 5 && (cols[1] == "LISTEN" || cols[1] == "UNCONN") {
                if let Some((local_addr, port)) = split_addr_port(cols[4]) {
                    let tail = if cols.len() > 6 { cols[6..].join(" ") } else { String::new() };
                    let (mut process, pid) = parse_ss_users(&tail);
                    if process.is_empty() {
                        process = "-".to_string();
                    }
                    out.push(ListeningPortMetric {
                        protocol: cols[0].to_string(),
                        local_addr,
                        port,
                        process,
                        pid,
                    });
                }
            } else if cols.len() >= 6 && cols[1].chars().all(|c| c.is_ascii_digit()) {
                // `netstat -tulnp`
                if let Some((local_addr, port)) = split_addr_port(cols[3]) {
                    let pid_prog = cols
                        .iter()
                        .skip(5)
                        .find(|c| c.contains('/'))
                        .copied()
                        .unwrap_or("-");
                    let (pid, process) = if let Some((p, name)) = pid_prog.split_once('/') {
                        (
                            p.parse::<u32>().ok(),
                            name.trim_end_matches(':').to_string(),
                        )
                    } else {
                        (None, "-".to_string())
                    };
                    out.push(ListeningPortMetric {
                        protocol: cols[0].to_string(),
                        local_addr,
                        port,
                        process: if process.is_empty() { "-".into() } else { process },
                        pid,
                    });
                }
            }
        } else if cols.len() >= 9 && (cols.contains(&"TCP") || cols.contains(&"UDP")) {
            // macOS/BSD `lsof -nP -iTCP -sTCP:LISTEN`
            let process = cols[0].to_string();
            let pid = cols[1].parse::<u32>().ok();
            if let Some(proto_idx) = cols.iter().position(|c| *c == "TCP" || *c == "UDP") {
                if let Some(endpoint) = cols.get(proto_idx + 1) {
                    if let Some((local_addr, port)) = split_addr_port(endpoint) {
                        out.push(ListeningPortMetric {
                            protocol: cols[proto_idx].to_ascii_lowercase(),
                            local_addr,
                            port,
                            process,
                            pid,
                        });
                    }
                }
            }
        }
    }
    out.sort_by(|a, b| {
        a.port
            .cmp(&b.port)
            .then_with(|| a.protocol.cmp(&b.protocol))
            .then_with(|| a.local_addr.cmp(&b.local_addr))
    });
    out
}

fn parse_darwin_cpu(section: &str) -> (f32, Vec<f32>) {
    // Example line: "CPU usage: 14.28% user, 7.14% sys, 78.57% idle"
    let mut cpu_pct = 0.0f32;
    let mut ncpu = 0usize;
    for line in section.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("CPU usage:") {
            let mut user = 0.0f32;
            let mut sys = 0.0f32;
            let mut idle_opt: Option<f32> = None;
            for part in rest.split(',') {
                let p = part.trim();
                let pct = p
                    .split_whitespace()
                    .next()
                    .and_then(|v| v.trim_end_matches('%').parse::<f32>().ok());
                if let Some(val) = pct {
                    if p.contains("user") {
                        user = val;
                    } else if p.contains("sys") {
                        sys = val;
                    } else if p.contains("idle") {
                        idle_opt = Some(val);
                    }
                }
            }
            cpu_pct = idle_opt
                .map(|idle| (100.0 - idle).clamp(0.0, 100.0))
                .unwrap_or_else(|| (user + sys).clamp(0.0, 100.0));
        } else if let Ok(n) = trimmed.parse::<usize>() {
            ncpu = n.min(256);
        }
    }
    let cores = if ncpu > 0 {
        vec![cpu_pct; ncpu]
    } else {
        Vec::new()
    };
    (cpu_pct, cores)
}

fn parse_bsd_cpu_delta(s1: &str, s2: &str) -> f32 {
    let a: Vec<u64> = s1
        .split_whitespace()
        .filter_map(|v| v.parse::<u64>().ok())
        .collect();
    let b: Vec<u64> = s2
        .split_whitespace()
        .filter_map(|v| v.parse::<u64>().ok())
        .collect();
    if a.len() < 5 || b.len() < 5 {
        return 0.0;
    }
    let total_a: u64 = a.iter().take(5).sum();
    let total_b: u64 = b.iter().take(5).sum();
    let d_total = total_b.saturating_sub(total_a);
    let d_idle = b[4].saturating_sub(a[4]);
    if d_total == 0 {
        return 0.0;
    }
    (((d_total.saturating_sub(d_idle)) as f32 / d_total as f32) * 100.0).clamp(0.0, 100.0)
}

fn parse_size_token_to_kb(tok: &str) -> u64 {
    let clean = tok.trim().trim_end_matches(',');
    let upper = clean.to_ascii_uppercase();
    if let Some(num) = upper.strip_suffix('G') {
        return (num.parse::<f64>().unwrap_or(0.0) * 1024.0 * 1024.0) as u64;
    }
    if let Some(num) = upper.strip_suffix('M') {
        return (num.parse::<f64>().unwrap_or(0.0) * 1024.0) as u64;
    }
    if let Some(num) = upper.strip_suffix('K') {
        return num.parse::<f64>().unwrap_or(0.0) as u64;
    }
    0
}

fn parse_darwin_mem(section: &str) -> (u64, u64, u64, u64) {
    let mut mem_total_bytes = 0u64;
    let mut page_size = 4096u64;
    let mut pages_active = 0u64;
    let mut pages_wired = 0u64;
    let mut pages_compressed = 0u64;
    let mut swap_total_kb = 0u64;
    let mut swap_used_kb = 0u64;

    for line in section.lines() {
        let t = line.trim();
        if let Some(v) = t.strip_prefix("MEMSIZE:") {
            mem_total_bytes = v.trim().parse::<u64>().unwrap_or(0);
        } else if t.contains("page size of") {
            if let Some(ps) = t
                .split("page size of")
                .nth(1)
                .and_then(|s| s.split_whitespace().next())
                .and_then(|v| v.parse::<u64>().ok())
            {
                page_size = ps.max(4096);
            }
        } else if let Some(v) = t.strip_prefix("Pages active:") {
            pages_active = v.trim().trim_end_matches('.').parse::<u64>().unwrap_or(0);
        } else if let Some(v) = t.strip_prefix("Pages wired down:") {
            pages_wired = v.trim().trim_end_matches('.').parse::<u64>().unwrap_or(0);
        } else if let Some(v) = t.strip_prefix("Pages occupied by compressor:") {
            pages_compressed = v.trim().trim_end_matches('.').parse::<u64>().unwrap_or(0);
        } else if let Some(swap_line) = t.strip_prefix("SWAP:") {
            // e.g. "total = 2048.00M  used = 512.00M  free = 1536.00M"
            let parts: Vec<&str> = swap_line.split_whitespace().collect();
            for win in parts.windows(3) {
                if win[0] == "total" && win[1] == "=" {
                    swap_total_kb = parse_size_token_to_kb(win[2]);
                } else if win[0] == "used" && win[1] == "=" {
                    swap_used_kb = parse_size_token_to_kb(win[2]);
                }
            }
        }
    }

    let mem_total_kb = mem_total_bytes / 1024;
    let used_bytes = pages_active
        .saturating_add(pages_wired)
        .saturating_add(pages_compressed)
        .saturating_mul(page_size);
    let mem_used_kb = (used_bytes / 1024).min(mem_total_kb);
    (mem_total_kb, mem_used_kb, swap_total_kb, swap_used_kb)
}

fn parse_bsd_mem(section: &str) -> (u64, u64, u64, u64) {
    let mut phys_bytes = 0u64;
    let mut page_size = 4096u64;
    let mut free_pages = 0u64;
    let mut inactive_pages = 0u64;
    let mut cache_pages = 0u64;
    for line in section.lines() {
        if let Some((k, v)) = line.trim().split_once(':') {
            let val = v.trim().parse::<u64>().unwrap_or(0);
            match k {
                "PHYSMEM" => phys_bytes = val,
                "PAGESIZE" if val > 0 => page_size = val,
                "FREE" => free_pages = val,
                "INACTIVE" => inactive_pages = val,
                "CACHE" => cache_pages = val,
                _ => {}
            }
        }
    }
    let total_kb = phys_bytes / 1024;
    let avail_kb = free_pages
        .saturating_add(inactive_pages)
        .saturating_add(cache_pages)
        .saturating_mul(page_size)
        / 1024;
    let used_kb = total_kb.saturating_sub(avail_kb);
    (total_kb, used_kb, 0, 0)
}

fn parse_bsd_netstat_ibn(section: &str) -> Vec<(String, u64, u64)> {
    // Format on macOS / FreeBSD `netstat -ibn`:
    // Name  Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll
    // en0   1500  <Link#6>      aa:bb:cc:dd:ee:ff  12000     0   15000000     8000     0    4000000     0
    let mut map: HashMap<String, (u64, u64)> = HashMap::new();
    for (idx, line) in section.lines().enumerate() {
        if idx == 0 {
            continue;
        }
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 9 {
            continue;
        }
        let name = cols[0].trim_end_matches('*');
        if name.is_empty() || name.starts_with("lo") || !cols[2].starts_with("<Link#") {
            continue;
        }
        // On rows with a MAC address in col[3], Ibytes is col[6] and Obytes is col[9].
        // On rows without a link address, cols shift left by 1 (Ibytes=5, Obytes=8).
        let (ibytes, obytes) = if cols.len() >= 10 {
            if let (Ok(ib), Ok(ob)) = (cols[6].parse::<u64>(), cols[9].parse::<u64>()) {
                (ib, ob)
            } else if let (Ok(ib), Ok(ob)) = (cols[5].parse::<u64>(), cols[8].parse::<u64>()) {
                (ib, ob)
            } else {
                continue;
            }
        } else if let (Ok(ib), Ok(ob)) = (cols[5].parse::<u64>(), cols[8].parse::<u64>()) {
            (ib, ob)
        } else {
            continue;
        };
        let entry = map.entry(name.to_string()).or_insert((0, 0));
        entry.0 = entry.0.max(ibytes);
        entry.1 = entry.1.max(obytes);
    }
    let mut out: Vec<(String, u64, u64)> = map
        .into_iter()
        .map(|(k, (rx, tx))| (k, rx, tx))
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_linux_telemetry_snapshot_and_net_delta() {
        let raw = r#"===META===
prod-api-01
6.8.0-45-generic
x86_64
Ubuntu 24.04.1 LTS
===UPTIME===
123456.78 987654.32
===LOAD===
1.25 0.98 0.74 2/412 9182
===CPU_MODEL===
AMD EPYC 7763 64-Core Processor
===CPU_S1===
cpu  1000 0 500 8000 100 0 0 0 0 0
cpu0 500 0 250 4000 50 0 0 0 0 0
cpu1 500 0 250 4000 50 0 0 0 0 0
===CPU_S2===
cpu  1200 0 600 8600 100 0 0 0 0 0
cpu0 650 0 300 4250 50 0 0 0 0 0
cpu1 550 0 300 4350 50 0 0 0 0 0
===MEM===
MemTotal:       16384000 kB
MemFree:         2000000 kB
MemAvailable:    8192000 kB
Buffers:          500000 kB
Cached:          4000000 kB
SReclaimable:     500000 kB
SwapTotal:       2097152 kB
SwapFree:        1572864 kB
===NET===
Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 100000 100 0 0 0 0 0 0 100000 100 0 0 0 0 0 0
  eth0: 2048000 2000 0 0 0 0 0 0 1024000 1000 0 0 0 0 0 0
===TCP===
42
===DISK===
Filesystem     1024-blocks      Used Available Capacity Mounted on
/dev/nvme0n1p1   104857600  41943040  62914560      40% /
===PS===
  1024 root      18.5  4.2 nginx
  2048 postgres  12.0  9.1 postgres
===PORTS===
tcp   LISTEN 0      128    0.0.0.0:22         0.0.0.0:*    users:(("sshd",pid=901,fd=3))
tcp   LISTEN 0      511    [::]:443           [::]:*       users:(("nginx",pid=1024,fd=6))
udp   UNCONN 0      0      127.0.0.53%lo:53   0.0.0.0:*    users:(("systemd-resolve",pid=512,fd=12))
"#;

        let mut prev_map = HashMap::new();
        prev_map.insert("eth0".to_string(), (1_048_000, 524_000));
        let prev = NetSnapshot {
            timestamp_ms: 1000,
            interfaces: prev_map,
        };

        let (m, next_snap) = parse_telemetry_output("s1", raw, Some(&prev), 3000, 18);
        assert_eq!(m.hostname, "prod-api-01");
        assert_eq!(m.os_name, "Ubuntu 24.04.1 LTS");
        assert_eq!(m.uptime_sec, 123456);
        assert_eq!(m.cpu_cores.len(), 2);
        assert!((m.cpu_percent - 33.3333).abs() < 0.2);
        assert_eq!(m.mem_total_kb, 16384000);
        assert_eq!(m.mem_used_kb, 8192000);
        assert_eq!(m.swap_used_kb, 524288);
        assert_eq!(m.net_rx_bps, 500_000);
        assert_eq!(m.net_tx_bps, 250_000);
        assert_eq!(m.tcp_established, 42);
        assert_eq!(m.disks.len(), 1);
        assert_eq!(m.processes.len(), 2);
        assert_eq!(m.listening_ports.len(), 3);
        assert_eq!(m.listening_ports[0].port, 22);
        assert_eq!(m.listening_ports[0].process, "sshd");
        assert_eq!(m.listening_ports[0].pid, Some(901));
        assert_eq!(m.listening_ports[1].port, 53);
        assert_eq!(m.listening_ports[2].port, 443);
        assert_eq!(m.listening_ports[2].local_addr, "[::]");
        assert_eq!(next_snap.interfaces.get("eth0"), Some(&(2_048_000, 1_024_000)));
    }

    #[test]
    fn parses_netstat_and_lsof_listening_ports() {
        let netstat_raw = r#"
Active Internet connections (only servers)
Proto Recv-Q Send-Q Local Address           Foreign Address         State       PID/Program name
tcp        0      0 0.0.0.0:5432            0.0.0.0:*               LISTEN      2048/postgres
tcp6       0      0 :::8080                 :::*                    LISTEN      3001/node
udp        0      0 0.0.0.0:68              0.0.0.0:*                           512/dhclient
"#;
        let ports = parse_listening_ports(netstat_raw);
        assert_eq!(ports.len(), 3);
        assert_eq!(ports[0].port, 68);
        assert_eq!(ports[0].process, "dhclient");
        assert_eq!(ports[1].port, 5432);
        assert_eq!(ports[1].pid, Some(2048));
        assert_eq!(ports[2].port, 8080);
        assert_eq!(ports[2].local_addr, "::");
    }

    #[test]
    fn parses_macos_darwin_telemetry_snapshot() {
        let raw = r#"===META===
mac-mini-build
24.1.0
arm64
macOS 15.1
===UPTIME===
86400
===LOAD===
 2.10 1.85 1.50
===CPU_MODEL===
Apple M4 Pro
===DARWIN_CPU===
CPU usage: 22.50% user, 12.50% sys, 65.00% idle
12
===DARWIN_MEM===
MEMSIZE:25769803776
Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               100000.
Pages active:                             400000.
Pages wired down:                         200000.
Pages occupied by compressor:             100000.
SWAP:total = 2048.00M  used = 512.00M  free = 1536.00M  (encrypted)
===NET_BSD===
Name  Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll
lo0   16384 <Link#1>      lo0                  100     0      12000      100     0      12000     0
en0   1500  <Link#6>      aa:bb:cc:dd:ee:ff  12000     0   15000000     8000     0    4000000     0
===TCP===
19
===DISK===
Filesystem     1024-blocks      Used Available Capacity Mounted on
/dev/disk3s1s1   482797652 120000000 362797652      25% /
===PS===
  421 root      14.2  2.1 clang
===PORTS===
node      9901 ops   21u  IPv4 0x1234  0t0  TCP 127.0.0.1:3000 (LISTEN)
"#;
        let mut prev_map = HashMap::new();
        prev_map.insert("en0".to_string(), (14_000_000, 3_500_000));
        let prev = NetSnapshot {
            timestamp_ms: 1000,
            interfaces: prev_map,
        };
        let (m, _) = parse_telemetry_output("mac1", raw, Some(&prev), 3000, 12);
        assert_eq!(m.hostname, "mac-mini-build");
        assert_eq!(m.os_name, "macOS 15.1");
        assert_eq!(m.uptime_sec, 86400);
        assert!((m.cpu_percent - 35.0).abs() < 0.2);
        assert_eq!(m.cpu_cores.len(), 12);
        assert_eq!(m.mem_total_kb, 25_165_824);
        assert_eq!(m.mem_used_kb, 11_200_000);
        assert_eq!(m.swap_total_kb, 2_097_152);
        assert_eq!(m.swap_used_kb, 524_288);
        assert_eq!(m.net_rx_bps, 500_000);
        assert_eq!(m.net_tx_bps, 250_000);
        assert_eq!(m.tcp_established, 19);
    }

    #[test]
    fn parses_freebsd_telemetry_snapshot() {
        let raw = r#"===META===
bsd-edge-01
14.1-RELEASE
amd64
FreeBSD
===UPTIME===
43200
===LOAD===
 0.40 0.35 0.28
===CPU_MODEL===
Intel Xeon E-2388G
===BSD_CPU_S1===
1000 50 400 50 8500
===BSD_CPU_S2===
1200 50 500 50 9200
===BSD_MEM===
PHYSMEM:17179869184
PAGESIZE:4096
FREE:524288
INACTIVE:524288
CACHE:0
===NET_BSD===
Name  Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll
vtnet0 1500 <Link#1>      52:54:00:12:34:56   5000     0    8000000     4000     0    2000000     0
===TCP===
7
===DISK===
Filesystem     1024-blocks      Used Available Capacity Mounted on
/dev/vtbd0p2      40000000  10000000  30000000      25% /
===PS===
  101 root       2.5  1.0 sshd
===PORTS===
"#;
        let (m, _) = parse_telemetry_output("bsd1", raw, None, 2000, 9);
        assert_eq!(m.hostname, "bsd-edge-01");
        assert_eq!(m.uptime_sec, 43200);
        assert!((m.cpu_percent - 30.0).abs() < 0.2);
        assert_eq!(m.mem_total_kb, 16_777_216);
        assert_eq!(m.mem_used_kb, 12_582_912);
        assert_eq!(m.tcp_established, 7);
        assert_eq!(m.net_interfaces.len(), 1);
    }
}
