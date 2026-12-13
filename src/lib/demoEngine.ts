import { joinPosix, parentPosix } from "./format";
import type {
  CreateTunnelRequest,
  GenerateKeyRequest,
  HostInput,
  HostProtocol,
  HostPublicView,
  KnownHostRecord,
  LocalFsEntry,
  LocalRootItem,
  ServerMetrics,
  SftpEntry,
  Snippet,
  SshKeyInfo,
  TransferProgressEvent,
  TunnelInfo,
} from "../types";

interface VirtualFile {
  name: string;
  isDir: boolean;
  size: number;
  permissionsOctal: string;
  permissionsStr: string;
  modifiedTs: number;
  owner: string;
  group: string;
  content?: string;
}

type Listener<T> = (payload: T) => void;

function encodeBytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

const LS_DEMO_KEYS = "arcshell_web_ssh_keys_v1";

function randomBase64Token(len: number): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < len; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export function decodeXshBytes(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  return new TextDecoder("utf-8").decode(bytes);
}

export function parseXshText(text: string, fileName: string): HostInput | null {
  const lines = text.split(/\r?\n/);
  let section = "";
  const values: Record<string, Record<string, string>> = {};

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    if (line.startsWith("[") && line.endsWith("]")) {
      section = line.slice(1, -1).trim().toUpperCase();
      if (!values[section]) values[section] = {};
      continue;
    }
    const eq = line.indexOf("=");
    if (eq > 0) {
      const k = line.slice(0, eq).trim();
      const v = line.slice(eq + 1).trim();
      if (!values[section]) values[section] = {};
      values[section][k] = v;
    }
  }

  const conn = values["CONNECTION"] || {};
  const auth = values["CONNECTION:AUTHENTICATION"] || {};
  const term = values["TERMINAL"] || {};
  const sessionInfo = values["SESSIONINFO"] || {};
  const host = (conn["Host"] || "").trim();
  if (!host) return null;

  const rawProto = (conn["Protocol"] || "SSH").trim().toUpperCase();
  const protocol: HostProtocol = rawProto === "TELNET" ? "telnet" : "ssh";
  const parsedPort = Number(conn["Port"]);
  const port =
    Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535
      ? parsedPort
      : protocol === "telnet"
      ? 23
      : 22;
  const username = (auth["UserName"] || conn["UserName"] || "root").trim() || "root";
  const method = (auth["Method"] || "").trim().toUpperCase();
  const authType =
    method.includes("PUBLIC") || Boolean(auth["UserKey"]) ? "private_key" : "password";
  const baseName = fileName.replace(/\.xsh$/i, "").split(/[/\\]/).pop() || host;

  return {
    name: baseName,
    group: "Imported (.xsh)",
    host,
    port,
    username,
    authType,
    protocol,
    termType: term["Type"] || "xterm-256color",
    notes: sessionInfo["Description"] || undefined,
    tags: ["xsh"],
  };
}

class DemoEngine {
  private fsNodes = new Map<string, VirtualFile>();
  private paneCwds = new Map<string, string>();
  private paneBuffers = new Map<string, string>();
  private paneHistories = new Map<string, string[]>();
  private paneHistoryIdx = new Map<string, number>();
  private paneProtocols = new Map<string, HostProtocol>();
  private tick = 0;
  private killedPids = new Set<number>();

  private dataListeners = new Set<Listener<{ paneId: string; dataB64: string }>>();
  private transferListeners = new Set<Listener<TransferProgressEvent>>();
  private tunnelListeners = new Set<Listener<TunnelInfo>>();
  private activeTransferTimers = new Map<
    string,
    { timer: ReturnType<typeof setInterval>; latest: TransferProgressEvent }
  >();
  private tunnels = new Map<string, TunnelInfo>();
  private tunnelTicker: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.seedFilesystem();
  }

  private seedFilesystem() {
    const now = Math.floor(Date.now() / 1000) - 3600;
    const dirs: Array<[string, string]> = [
      ["/", "755"],
      ["/home", "755"],
      ["/home/ops", "750"],
      ["/home/ops/.ssh", "700"],
      ["/var", "755"],
      ["/var/www", "755"],
      ["/var/www/arcshell", "755"],
      ["/var/www/arcshell/releases", "755"],
      ["/var/www/arcshell/scripts", "755"],
      ["/var/log", "755"],
      ["/var/log/nginx", "755"],
      ["/etc", "755"],
      ["/etc/nginx", "755"],
      ["/etc/nginx/conf.d", "755"],
      ["/opt", "755"],
      ["/opt/monitoring", "755"],
    ];

    for (const [p, oct] of dirs) {
      const name = p === "/" ? "/" : p.split("/").pop() || "/";
      this.fsNodes.set(p, {
        name,
        isDir: true,
        size: 4096,
        permissionsOctal: oct,
        permissionsStr: `d${octToRwx(oct)}`,
        modifiedTs: now,
        owner: p.startsWith("/home/ops") || p.startsWith("/var/www") ? "ops" : "root",
        group: p.startsWith("/home/ops") || p.startsWith("/var/www") ? "ops" : "root",
      });
    }

    const files: Array<[string, string, string]> = [
      [
        "/var/www/arcshell/docker-compose.yml",
        "644",
        `services:
  api-gateway:
    image: ghcr.io/arcshell/gateway:2.4.1
    restart: unless-stopped
    ports:
      - "8080:8080"
    environment:
      RUST_LOG: info
      REDIS_URL: redis://cache:6379
  cache:
    image: redis:7.4-alpine
    volumes:
      - redis_data:/data
volumes:
  redis_data:
`,
      ],
      [
        "/var/www/arcshell/.env.production",
        "600",
        `APP_ENV=production
PORT=8080
DATABASE_URL=postgres://ops@10.0.4.12:5432/arcshell_prod
METRICS_INTERVAL=2000ms
`,
      ],
      [
        "/var/www/arcshell/scripts/deploy.sh",
        "755",
        `#!/usr/bin/env bash
set -euo pipefail
echo "[deploy] pulling latest images..."
docker compose pull
docker compose up -d --remove-orphans
echo "[deploy] healthcheck OK"
`,
      ],
      [
        "/var/www/arcshell/releases/v2.4.1.tar.gz",
        "644",
        "<binary archive 48.2 MB>",
      ],
      [
        "/etc/nginx/nginx.conf",
        "644",
        `user www-data;
worker_processes auto;
events {
    worker_connections 4096;
}
http {
    sendfile on;
    tcp_nopush on;
    keepalive_timeout 65;
    include /etc/nginx/conf.d/*.conf;
}
`,
      ],
      [
        "/etc/nginx/conf.d/arcshell.conf",
        "644",
        `upstream arcshell_backend {
    server 127.0.0.1:8080;
    keepalive 32;
}
server {
    listen 443 ssl http2;
    server_name api.arcshell.io;
    location / {
        proxy_pass http://arcshell_backend;
    }
}
`,
      ],
      [
        "/var/log/nginx/access.log",
        "640",
        `10.24.1.18 - - [01/Dec/2026:00:01:12 +0800] "GET /api/v1/health HTTP/2.0" 200 124
10.24.1.22 - - [01/Dec/2026:00:01:14 +0800] "POST /api/v1/deploy HTTP/2.0" 202 89
10.24.1.18 - - [01/Dec/2026:00:01:18 +0800] "GET /metrics HTTP/2.0" 200 18420
`,
      ],
      [
        "/var/log/syslog",
        "640",
        `Dec  1 00:00:05 demo-prod-01 systemd[1]: Started ArcShell API Gateway.
Dec  1 00:01:10 demo-prod-01 kernel: [842109.12] TCP: eth0 link up 10Gbps full-duplex
`,
      ],
      [
        "/home/ops/.bashrc",
        "644",
        `export PATH="$HOME/.local/bin:$PATH"
alias ll="ls -alh"
alias dc="docker compose"
`,
      ],
      [
        "/home/ops/.ssh/authorized_keys",
        "600",
        `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPlaceholderDemoKeyForArcShell ops@workstation
`,
      ],
      [
        "/opt/monitoring/prometheus.yml",
        "644",
        `global:
  scrape_interval: 15s
scrape_configs:
  - job_name: node_exporter
    static_configs:
      - targets: ["localhost:9100"]
`,
      ],
    ];

    for (const [p, oct, content] of files) {
      const name = p.split("/").pop() || "file";
      this.fsNodes.set(p, {
        name,
        isDir: false,
        size: p.endsWith(".tar.gz") ? 50_541_920 : new TextEncoder().encode(content).length,
        permissionsOctal: oct,
        permissionsStr: `-${octToRwx(oct)}`,
        modifiedTs: now - Math.floor(Math.random() * 86400),
        owner: p.startsWith("/home/ops") || p.startsWith("/var/www") ? "ops" : "root",
        group: p.startsWith("/home/ops") || p.startsWith("/var/www") ? "ops" : "root",
        content,
      });
    }
  }

  onTerminalData(cb: Listener<{ paneId: string; dataB64: string }>): () => void {
    this.dataListeners.add(cb);
    return () => this.dataListeners.delete(cb);
  }

  onTransferProgress(cb: Listener<TransferProgressEvent>): () => void {
    this.transferListeners.add(cb);
    return () => this.transferListeners.delete(cb);
  }

  onTunnelUpdate(cb: Listener<TunnelInfo>): () => void {
    this.tunnelListeners.add(cb);
    return () => this.tunnelListeners.delete(cb);
  }

  private emitText(paneId: string, text: string) {
    const bytes = new TextEncoder().encode(text);
    const dataB64 = encodeBytesToBase64(bytes);
    this.dataListeners.forEach((cb) => cb({ paneId, dataB64 }));
  }

  closePane(paneId: string) {
    this.paneCwds.delete(paneId);
    this.paneBuffers.delete(paneId);
    this.paneHistories.delete(paneId);
    this.paneHistoryIdx.delete(paneId);
    this.paneProtocols.delete(paneId);
  }

  private prompt(paneId: string): string {
    if (this.paneProtocols.get(paneId) === "telnet") {
      return `\r\n\x1b[1;33mcore-switch-01#\x1b[0m `;
    }
    const cwd = this.paneCwds.get(paneId) ?? "/var/www/arcshell";
    return `\r\n\x1b[1;32mops@demo-prod-01\x1b[0m:\x1b[1;34m${cwd}\x1b[0m$ `;
  }

  openPane(paneId: string, protocol: HostProtocol = "ssh", hostLabel?: string) {
    this.paneProtocols.set(paneId, protocol);
    if (!this.paneCwds.has(paneId)) {
      this.paneCwds.set(paneId, "/var/www/arcshell");
    }
    this.paneBuffers.set(paneId, "");
    this.paneHistories.set(paneId, []);
    this.paneHistoryIdx.set(paneId, 0);

    setTimeout(() => {
      if (protocol === "telnet") {
        const banner = [
          `\x1b[33mTrying ${hostLabel || "10.0.4.25:23"}...\x1b[0m`,
          `\x1b[32mConnected to ${hostLabel || "core-switch-01"}.\x1b[0m`,
          `Escape character is '^]'.`,
          `\x1b[36mArcShell Native Telnet Engine · RFC 854/1073 NAWS Negotiated\x1b[0m`,
          `Status: READY · Link 10.0.4.25:23 OK`,
        ].join("\r\n");
        this.emitText(paneId, banner + this.prompt(paneId));
        return;
      }

      const banner = [
        `\x1b[36m╭────────────────────────────────────────────────────╮\x1b[0m`,
        `\x1b[36m│\x1b[0m \x1b[1;37mArcShell Sandbox v0.3\x1b[0m · \x1b[32mdemo-prod-01.arcshell.io\x1b[0m   \x1b[36m│\x1b[0m`,
        `\x1b[36m│\x1b[0m Ubuntu 24.04.1 LTS · 8 vCPU · 16 GiB RAM          \x1b[36m│\x1b[0m`,
        `\x1b[36m╰────────────────────────────────────────────────────╯\x1b[0m`,
        `\x1b[90m提示: 输入 help 查看命令，或试试 ERROR / WARN / SUCCESS / 10.0.4.12 高亮演示。\x1b[0m`,
      ].join("\r\n");
      this.emitText(paneId, banner + this.prompt(paneId));
    }, 40);
  }

  writePane(paneId: string, input: string) {
    if (!this.paneBuffers.has(paneId)) {
      this.paneBuffers.set(paneId, "");
    }

    for (let i = 0; i < input.length; i++) {
      if (input.slice(i, i + 3) === "\x1b[A") {
        this.navigateHistory(paneId, -1);
        i += 2;
        continue;
      }
      if (input.slice(i, i + 3) === "\x1b[B") {
        this.navigateHistory(paneId, 1);
        i += 2;
        continue;
      }
      const ch = input[i];
      if (ch === "\r" || ch === "\n") {
        const cmd = (this.paneBuffers.get(paneId) ?? "").trim();
        this.paneBuffers.set(paneId, "");
        this.emitText(paneId, "\r\n");
        if (cmd) {
          const hist = this.paneHistories.get(paneId) ?? [];
          if (hist[hist.length - 1] !== cmd) hist.push(cmd);
          this.paneHistories.set(paneId, hist);
          this.paneHistoryIdx.set(paneId, hist.length);
        }
        const out = this.executeCommand(paneId, cmd);
        if (out === "__CLEAR__") {
          this.emitText(paneId, "\x1b[2J\x1b[H" + this.prompt(paneId).replace(/^\r\n/, ""));
        } else {
          this.emitText(paneId, (out ? out : "") + this.prompt(paneId));
        }
      } else if (ch === "\x7f" || ch === "\b") {
        const buf = this.paneBuffers.get(paneId) ?? "";
        if (buf.length > 0) {
          this.paneBuffers.set(paneId, buf.slice(0, -1));
          this.emitText(paneId, "\b \b");
        }
      } else if (ch === "\x03") {
        this.paneBuffers.set(paneId, "");
        this.emitText(paneId, "^C" + this.prompt(paneId));
      } else if (ch === "\x0c") {
        this.paneBuffers.set(paneId, "");
        this.emitText(paneId, "\x1b[2J\x1b[H" + this.prompt(paneId).replace(/^\r\n/, ""));
      } else if (ch >= " ") {
        const buf = this.paneBuffers.get(paneId) ?? "";
        this.paneBuffers.set(paneId, buf + ch);
        this.emitText(paneId, ch);
      }
    }
  }

  private navigateHistory(paneId: string, delta: number) {
    const hist = this.paneHistories.get(paneId) ?? [];
    if (hist.length === 0) return;
    let idx = (this.paneHistoryIdx.get(paneId) ?? hist.length) + delta;
    idx = Math.max(0, Math.min(hist.length, idx));
    this.paneHistoryIdx.set(paneId, idx);
    const current = this.paneBuffers.get(paneId) ?? "";
    const next = idx < hist.length ? hist[idx] : "";
    this.paneBuffers.set(paneId, next);
    const erase = "\b \b".repeat(current.length);
    this.emitText(paneId, erase + next);
  }

  private resolvePath(paneId: string, target: string): string {
    const cwd = this.paneCwds.get(paneId) ?? "/var/www/arcshell";
    if (!target || target === "~") return "/home/ops";
    const base = target.startsWith("/") ? target : joinPosix(cwd, target);
    const parts: string[] = [];
    for (const seg of base.split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") parts.pop();
      else parts.push(seg);
    }
    return "/" + parts.join("/");
  }

  private executeCommand(paneId: string, rawCmd: string): string {
    if (!rawCmd) return "";
    if (rawCmd.includes("&&")) {
      const segments = rawCmd.split(/\s*&&\s*/).filter(Boolean);
      const outputs: string[] = [];
      for (const seg of segments) {
        const res = this.executeSingleCommand(paneId, seg);
        if (res === "__CLEAR__") return "__CLEAR__";
        if (res) outputs.push(res);
      }
      return outputs.join("\r\n");
    }
    return this.executeSingleCommand(paneId, rawCmd);
  }

  private executeSingleCommand(paneId: string, rawCmd: string): string {
    if (!rawCmd) return "";
    if (this.paneProtocols.get(paneId) === "telnet") {
      if (rawCmd === "clear") return "__CLEAR__";
      if (rawCmd === "help" || rawCmd === "?") {
        return [
          "Telnet Switch CLI Commands:",
          "  show version     Display firmware and hardware status",
          "  show interfaces  Display GigabitEthernet link table",
          "  ping <ip>        Probe target reachability",
          "  clear            Clear terminal screen",
        ].join("\r\n");
      }
      if (rawCmd.startsWith("show version")) {
        return "ArcOS Switch 12.4(2) · Uptime 42d 11h · Status: OK (healthy)";
      }
      if (rawCmd.startsWith("show interfaces")) {
        return [
          "Gi0/1  up   10Gbps  10.0.4.1/24   OK",
          "Gi0/2  up   10Gbps  10.0.4.25/24  OK",
          "Gi0/3  down 0Gbps   unassigned    WARN link down",
        ].join("\r\n");
      }
      return `[telnet] executed: ${rawCmd} -> OK`;
    }

    const parts = rawCmd.split(/\s+/);
    const cmd = parts[0];
    const arg = parts[1] ?? "";

    switch (cmd) {
      case "clear":
        return "__CLEAR__";
      case "help":
        return [
          "\x1b[1;36m可用模拟命令:\x1b[0m",
          "  ls / ll [dir]      查看目录内容 (与左侧 SFTP 树实时同步)",
          "  cd <dir>           切换工作目录",
          "  pwd / cat <file>   查看目录或文件内容",
          "  mkdir / touch      创建目录或文件",
          "  docker ps          查看运行中的容器",
          "  kubectl get pods   查看 K8s 集群 Pod",
          "  free -h / df -h    查看内存与磁盘",
          "  ss -tulnp          查看监听端口",
          "  du -sh /*          排查大文件与目录占用",
          "  systemctl          查看系统服务状态",
          "  uptime / uname -a  系统运行状态与内核",
        ].join("\r\n");
      case "pwd":
        return this.paneCwds.get(paneId) ?? "/var/www/arcshell";
      case "whoami":
        return "ops";
      case "hostname":
        return "demo-prod-01.arcshell.io";
      case "date":
        return new Date().toUTCString();
      case "uname":
        return "Linux demo-prod-01 6.8.0-45-generic #45-Ubuntu SMP PREEMPT_DYNAMIC x86_64 GNU/Linux";
      case "uptime":
        return " 00:05:18 up 19 days,  7:42,  2 users,  load average: 1.18, 0.96, 0.84";
      case "cd": {
        const cleanArg = arg.replace(/^'(.*)'$/, "$1");
        const dest = this.resolvePath(paneId, cleanArg || "/home/ops");
        const node = this.fsNodes.get(dest);
        if (!node || !node.isDir) {
          return `bash: cd: ${cleanArg}: No such file or directory (ERROR)`;
        }
        this.paneCwds.set(paneId, dest);
        return `\x1b]7;file://demo-prod-01${dest}\x07`;
      }
      case "ls":
      case "ll": {
        const pathArg = parts.find((p, i) => i > 0 && !p.startsWith("-")) ?? ".";
        const target = this.resolvePath(paneId, pathArg);
        const items = this.listChildren(target);
        if (!this.fsNodes.get(target)?.isDir) {
          return `ls: cannot access '${pathArg}': No such directory (ERROR)`;
        }
        if (cmd === "ll" || rawCmd.includes("-l")) {
          return items
            .map((e) => {
              const color = e.isDir ? "\x1b[1;34m" : e.permissionsOctal.includes("7") ? "\x1b[1;32m" : "\x1b[0m";
              return `${e.permissionsStr} 1 ${e.owner.padEnd(5)} ${e.group.padEnd(5)} ${String(e.size).padStart(9)} ${color}${e.name}\x1b[0m`;
            })
            .join("\r\n");
        }
        return items
          .map((e) => (e.isDir ? `\x1b[1;34m${e.name}/\x1b[0m` : e.name))
          .join("  ");
      }
      case "cat": {
        if (!arg) return "cat: missing file operand";
        const target = this.resolvePath(paneId, arg.replace(/^'(.*)'$/, "$1"));
        const node = this.fsNodes.get(target);
        if (!node) return `cat: ${arg}: No such file or directory (ERROR)`;
        if (node.isDir) return `cat: ${arg}: Is a directory`;
        return (node.content ?? "").replace(/\n/g, "\r\n");
      }
      case "mkdir": {
        if (!arg) return "mkdir: missing operand";
        const target = this.resolvePath(paneId, arg);
        this.sftpMkdir(target);
        return "";
      }
      case "touch": {
        if (!arg) return "touch: missing file operand";
        const target = this.resolvePath(paneId, arg);
        this.sftpCreateFile(target);
        return "";
      }
      case "tar": {
        // Simulate tar -czf 'out.tar.gz' 'src' or tar -xzf 'archive.tar.gz' -C 'dir'
        if (rawCmd.includes("-czf")) {
          const match = rawCmd.match(/-czf\s+'([^']+)'/);
          if (match?.[1]) {
            const archivePath = this.resolvePath(paneId, match[1]);
            this.sftpWriteText(archivePath, "<simulated tar.gz archive>");
            return `tar: created archive ${archivePath} -> SUCCESS`;
          }
        }
        if (rawCmd.includes("-xzf")) {
          return `tar: extracted archive contents -> OK`;
        }
        return "tar: archive operation completed OK";
      }
      case "unzip":
        return "Archive extracted -> SUCCESS";
      case "du":
        return [
          "18.4G   /var/lib/docker/overlay2",
          "4.2G    /var/log/nginx/access.log",
          "1.9G    /var/www/arcshell/releases/v2.4.1.tar.gz",
          "860M    /opt/monitoring/prometheus",
        ].join("\r\n");
      case "curl":
        return [
          "DNS 1.1.1.1 -> OK (12ms)",
          "HTTP/2 200 OK · https://api.arcshell.io/health (healthy)",
          "WARN upstream 10.0.4.18:8080 returned HTTP 502 on /legacy-probe",
        ].join("\r\n");
      case "systemctl":
        return [
          "  UNIT                      LOAD   ACTIVE SUB     DESCRIPTION",
          "  arcshell-gateway.service  loaded active running ArcShell API Gateway (OK)",
          "  nginx.service             loaded active running A high performance web server (OK)",
          "  postgresql.service        loaded active running PostgreSQL RDBMS (OK)",
          "  redis-server.service      loaded active running Redis In-Memory Store (OK)",
          "  legacy-sync.service       loaded failed failed  Legacy Sync Daemon (ERROR)",
        ].join("\r\n");
      case "free":
        return [
          "               total        used        free      shared  buff/cache   available",
          "Mem:            15Gi       7.4Gi       2.1Gi       248Mi       6.1Gi       7.9Gi",
          "Swap:          2.0Gi       128Mi       1.9Gi",
        ].join("\r\n");
      case "df":
        return [
          "Filesystem      Size  Used Avail Use% Mounted on",
          "/dev/nvme0n1p1  150G   58G   85G  41% /",
          "/dev/nvme1n1    500G  214G  261G  45% /var/lib/docker",
        ].join("\r\n");
      case "docker":
        return [
          "CONTAINER ID   IMAGE                           STATUS          PORTS                    NAMES",
          "7b91e2a410f1   ghcr.io/arcshell/gateway:2.4.1  Up 12 days      0.0.0.0:8080->8080/tcp   arcshell-gateway (healthy)",
          "3c84d912f7e0   redis:7.4-alpine                Up 19 days      6379/tcp                 arcshell-cache (OK)",
          "9a02f1c8d3b4   prom/prometheus:v2.54.1         Up 19 days      9090/tcp                 prometheus (READY)",
        ].join("\r\n");
      case "kubectl":
        return [
          "NAMESPACE     NAME                                  READY   STATUS    RESTARTS   AGE",
          "production    api-gateway-7d9c8b6f5-k9x2p           1/1     Running   0          6d",
          "production    worker-queue-68b7d4c9f-m4j7n          1/1     Running   0          6d",
          "monitoring    grafana-54c9b8d7f6-p2v8q              1/1     Running   0          19d",
        ].join("\r\n");
      case "ss":
        return [
          "Netid  State   Recv-Q  Send-Q  Local Address:Port   Peer Address:Port  Process",
          "tcp    LISTEN  0       128     0.0.0.0:22           0.0.0.0:*          users:((\"sshd\",pid=891,fd=3))",
          "tcp    LISTEN  0       4096    0.0.0.0:80           0.0.0.0:*          users:((\"nginx\",pid=1142,fd=5))",
          "tcp    LISTEN  0       4096    0.0.0.0:443          0.0.0.0:*          users:((\"nginx\",pid=1142,fd=6))",
          "tcp    LISTEN  0       128     127.0.0.1:5432       0.0.0.0:*          users:((\"postgres\",pid=1688,fd=7))",
          "tcp    LISTEN  0       511     127.0.0.1:6379       0.0.0.0:*          users:((\"redis-server\",pid=902,fd=6))",
          "tcp    LISTEN  0       4096    0.0.0.0:8080         0.0.0.0:*          users:((\"api-gateway\",pid=2410,fd=9))",
        ].join("\r\n");
      case "ps":
        return [
          "USER         PID %CPU %MEM    VSZ   RSS TTY      STAT START   TIME COMMAND",
          "root        1142  4.2  1.8 182400 32100 ?        Ss   Nov12  14:22 nginx: worker process",
          "ops         2410 18.4  6.5 942100 108400 ?       Ssl  Nov19  42:10 /opt/arcshell/gateway",
          "postgres    1688  7.1  8.9 512000 148200 ?       Ss   Nov12  19:05 postgres: writer process",
        ].join("\r\n");
      case "echo":
        return parts.slice(1).join(" ");
      default:
        return `\x1b[32m[demo]\x1b[0m executed: ${rawCmd} (OK)`;
    }
  }

  private listChildren(dirPath: string): SftpEntry[] {
    const clean = dirPath === "/" ? "/" : dirPath.replace(/\/+$/, "");
    const out: SftpEntry[] = [];
    for (const [p, node] of this.fsNodes.entries()) {
      if (p === "/") continue;
      if (parentPosix(p) === clean) {
        out.push({
          name: node.name,
          path: p,
          isDir: node.isDir,
          isSymlink: false,
          size: node.size,
          permissionsOctal: node.permissionsOctal,
          permissionsStr: node.permissionsStr,
          modifiedTs: node.modifiedTs,
          owner: node.owner,
          group: node.group,
        });
      }
    }
    out.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name)));
    return out;
  }

  sftpListDir(path: string): { path: string; entries: SftpEntry[] } {
    const resolved = !path || path === "~" || path === "." ? "/var/www/arcshell" : path;
    return { path: resolved, entries: this.listChildren(resolved) };
  }

  sftpMkdir(path: string) {
    const clean = path.replace(/\/+$/, "");
    if (!clean || this.fsNodes.has(clean)) return;
    const name = clean.split("/").pop() || "folder";
    this.fsNodes.set(clean, {
      name,
      isDir: true,
      size: 4096,
      permissionsOctal: "755",
      permissionsStr: "drwxr-xr-x",
      modifiedTs: Math.floor(Date.now() / 1000),
      owner: "ops",
      group: "ops",
    });
  }

  sftpCreateFile(path: string) {
    if (this.fsNodes.has(path)) return;
    const name = path.split("/").pop() || "file";
    this.fsNodes.set(path, {
      name,
      isDir: false,
      size: 0,
      permissionsOctal: "644",
      permissionsStr: "-rw-r--r--",
      modifiedTs: Math.floor(Date.now() / 1000),
      owner: "ops",
      group: "ops",
      content: "",
    });
  }

  sftpRename(oldPath: string, newPath: string) {
    const updates: Array<[string, VirtualFile]> = [];
    const removals: string[] = [];
    for (const [k, v] of this.fsNodes.entries()) {
      if (k === oldPath || k.startsWith(oldPath + "/")) {
        const suffix = k.slice(oldPath.length);
        const nextPath = newPath + suffix;
        const nextName = nextPath.split("/").pop() || v.name;
        updates.push([nextPath, { ...v, name: nextName }]);
        removals.push(k);
      }
    }
    for (const r of removals) this.fsNodes.delete(r);
    for (const [k, v] of updates) this.fsNodes.set(k, v);
  }

  sftpChmod(path: string, mode: string) {
    const node = this.fsNodes.get(path);
    if (!node) return;
    node.permissionsOctal = mode;
    node.permissionsStr = `${node.isDir ? "d" : "-"}${octToRwx(mode)}`;
  }

  sftpDelete(path: string) {
    for (const k of Array.from(this.fsNodes.keys())) {
      if (k === path || k.startsWith(path + "/")) {
        this.fsNodes.delete(k);
      }
    }
  }

  sftpReadText(path: string): string {
    return this.fsNodes.get(path)?.content ?? "";
  }

  sftpWriteText(path: string, content: string) {
    const existing = this.fsNodes.get(path);
    const size = new TextEncoder().encode(content).length;
    if (existing) {
      existing.content = content;
      existing.size = size;
      existing.modifiedTs = Math.floor(Date.now() / 1000);
    } else {
      const name = path.split("/").pop() || "file";
      this.fsNodes.set(path, {
        name,
        isDir: false,
        size,
        permissionsOctal: "644",
        permissionsStr: "-rw-r--r--",
        modifiedTs: Math.floor(Date.now() / 1000),
        owner: "ops",
        group: "ops",
        content,
      });
    }
  }

  simulateTransfer(
    sessionId: string,
    direction: "upload" | "download",
    fileName: string,
    localPath: string,
    remotePath: string,
    totalBytes = 2_450_000
  ): string {
    const taskId = `demo-tx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    let step = 0;
    const steps = 8;

    if (direction === "upload") {
      this.sftpWriteText(remotePath, `# Uploaded via ArcShell SFTP\n# File: ${fileName}\n`);
    }

    const queuedEvt: TransferProgressEvent = {
      taskId,
      sessionId,
      direction,
      localPath,
      remotePath,
      fileName,
      bytesTransferred: 0,
      totalBytes,
      speedBps: 0,
      status: "queued",
    };
    this.transferListeners.forEach((cb) => cb(queuedEvt));

    const timer = setInterval(() => {
      step += 1;
      const done = step >= steps;
      const bytes = done ? totalBytes : Math.round((totalBytes * step) / steps);
      const evt: TransferProgressEvent = {
        taskId,
        sessionId,
        direction,
        localPath,
        remotePath,
        fileName,
        bytesTransferred: bytes,
        totalBytes,
        speedBps: done ? 0 : 12_800_000,
        status: done ? "completed" : "running",
      };
      const entry = this.activeTransferTimers.get(taskId);
      if (entry) entry.latest = evt;
      this.transferListeners.forEach((cb) => cb(evt));
      if (done) {
        clearInterval(timer);
        this.activeTransferTimers.delete(taskId);
      }
    }, 180);

    this.activeTransferTimers.set(taskId, { timer, latest: queuedEvt });
    return taskId;
  }

  cancelTransfer(taskId: string): void {
    const entry = this.activeTransferTimers.get(taskId);
    if (!entry) return;
    clearInterval(entry.timer);
    this.activeTransferTimers.delete(taskId);
    const cancelledEvt: TransferProgressEvent = {
      ...entry.latest,
      speedBps: 0,
      status: "cancelled",
      error: "Cancelled by user",
    };
    this.transferListeners.forEach((cb) => cb(cancelledEvt));
  }

  listTunnels(sessionId?: string | null): TunnelInfo[] {
    const all = Array.from(this.tunnels.values());
    return sessionId ? all.filter((t) => t.sessionId === sessionId) : all;
  }

  createTunnel(req: CreateTunnelRequest): TunnelInfo {
    const kind = req.kind ?? "local";
    const localHost = (req.localHost || "127.0.0.1").trim() || "127.0.0.1";
    const remoteHost =
      kind === "dynamic" ? "*" : (req.remoteHost || "").trim() || "127.0.0.1";
    const rawRemotePort = kind === "dynamic" ? 0 : (req.remotePort ?? 0);

    if (req.localPort < 1 || req.localPort > 65535) {
      throw new Error("本地端口必须在 1 到 65535 之间");
    }
    if (kind === "local" && (rawRemotePort < 1 || rawRemotePort > 65535)) {
      throw new Error("远程端口必须在 1 到 65535 之间");
    }
    if (kind === "remote" && (rawRemotePort < 0 || rawRemotePort > 65535)) {
      throw new Error("远程监听端口必须在 0 到 65535 之间");
    }
    const remotePort =
      kind === "remote" && rawRemotePort === 0
        ? Math.floor(32768 + Math.random() * 20000)
        : rawRemotePort;

    for (const existing of this.tunnels.values()) {
      if (existing.status !== "active") continue;
      if (
        kind !== "remote" &&
        existing.kind !== "remote" &&
        existing.localHost === localHost &&
        existing.localPort === req.localPort
      ) {
        throw new Error(`本地端口 ${localHost}:${req.localPort} 已被占用`);
      }
      if (
        kind === "remote" &&
        existing.kind === "remote" &&
        existing.remoteHost === remoteHost &&
        existing.remotePort === remotePort
      ) {
        throw new Error(`远端监听端口 ${remoteHost}:${remotePort} 已被占用`);
      }
    }

    const defaultName =
      kind === "dynamic"
        ? `SOCKS5 ${localHost}:${req.localPort}`
        : kind === "remote"
        ? `R:${remoteHost}:${remotePort} → ${localHost}:${req.localPort}`
        : `${localHost}:${req.localPort} → ${remoteHost}:${remotePort}`;

    const id = `demo-tun-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const info: TunnelInfo = {
      id,
      sessionId: req.sessionId,
      name: (req.name || "").trim() || defaultName,
      kind,
      localHost,
      localPort: req.localPort,
      remoteHost,
      remotePort,
      activeConnections: 1,
      bytesTx: 1280,
      bytesRx: 4096,
      status: "active",
      error: null,
      createdAt: Math.floor(Date.now() / 1000),
    };
    this.tunnels.set(id, info);
    this.tunnelListeners.forEach((cb) => cb(info));
    this.ensureTunnelTicker();
    return info;
  }

  stopTunnel(tunnelId: string): void {
    const existing = this.tunnels.get(tunnelId);
    if (!existing) return;
    const next: TunnelInfo = {
      ...existing,
      status: "stopped",
      activeConnections: 0,
    };
    this.tunnels.set(tunnelId, next);
    this.tunnelListeners.forEach((cb) => cb(next));
    this.maybeStopTunnelTicker();
  }

  disconnectSession(sessionId: string): void {
    for (const t of this.tunnels.values()) {
      if (t.sessionId === sessionId && t.status === "active") {
        this.stopTunnel(t.id);
      }
    }
  }

  private ensureTunnelTicker() {
    if (this.tunnelTicker) return;
    this.tunnelTicker = setInterval(() => {
      let hasActive = false;
      for (const [id, tun] of this.tunnels.entries()) {
        if (tun.status !== "active") continue;
        hasActive = true;
        const updated: TunnelInfo = {
          ...tun,
          activeConnections: 1 + (this.tick % 3),
          bytesTx: tun.bytesTx + Math.floor(Math.random() * 1400 + 256),
          bytesRx: tun.bytesRx + Math.floor(Math.random() * 4800 + 512),
        };
        this.tunnels.set(id, updated);
        this.tunnelListeners.forEach((cb) => cb(updated));
      }
      if (!hasActive) this.maybeStopTunnelTicker();
    }, 2000);
  }

  private maybeStopTunnelTicker() {
    const anyActive = Array.from(this.tunnels.values()).some((t) => t.status === "active");
    if (!anyActive && this.tunnelTicker) {
      clearInterval(this.tunnelTicker);
      this.tunnelTicker = null;
    }
  }

  // SSH Key Manager demo simulation
  private loadDemoKeys(): SshKeyInfo[] {
    try {
      const raw = localStorage.getItem(LS_DEMO_KEYS);
      if (raw) return JSON.parse(raw) as SshKeyInfo[];
    } catch {
      // ignore
    }
    const seed: SshKeyInfo[] = [
      {
        id: "demo-key-default",
        name: "id_ed25519",
        path: "~/.ssh/id_ed25519",
        publicKeyPath: "~/.ssh/id_ed25519.pub",
        algorithm: "ssh-ed25519",
        fingerprint: "SHA256:4kL8mQ9xV2nB7cR1pT5wZ8yJ3hF6dS0aG9eN2uK4vM",
        publicKey:
          "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPlaceholderDemoKeyForArcShell ops@workstation",
        encrypted: false,
        managed: false,
        createdAt: 1732982400,
      },
    ];
    try {
      localStorage.setItem(LS_DEMO_KEYS, JSON.stringify(seed));
    } catch {
      // ignore
    }
    return seed;
  }

  private saveDemoKeys(keys: SshKeyInfo[]) {
    try {
      localStorage.setItem(LS_DEMO_KEYS, JSON.stringify(keys));
    } catch {
      // ignore
    }
  }

  listSshKeys(): SshKeyInfo[] {
    return this.loadDemoKeys();
  }

  generateSshKey(req: GenerateKeyRequest): SshKeyInfo {
    const safeName = req.name.trim().replace(/[^a-zA-Z0-9._-]/g, "_") || `key_${Date.now()}`;
    const keys = this.loadDemoKeys();
    const baseDir = req.saveToSshDir ? "~/.ssh" : "arcshell://keys";
    const path = `${baseDir}/${safeName}`;
    const algoLabel =
      req.algorithm === "ed25519"
        ? "ssh-ed25519"
        : req.algorithm === "ecdsa-p256"
        ? "ecdsa-sha2-nistp256"
        : req.algorithm === "ecdsa-p384"
        ? "ecdsa-sha2-nistp384"
        : req.algorithm === "rsa2048"
        ? "ssh-rsa (2048)"
        : "ssh-rsa (4096)";
    const prefix =
      req.algorithm === "ed25519"
        ? "ssh-ed25519"
        : req.algorithm === "ecdsa-p256"
        ? "ecdsa-sha2-nistp256"
        : req.algorithm === "ecdsa-p384"
        ? "ecdsa-sha2-nistp384"
        : "ssh-rsa";
    const keyBlob =
      req.algorithm === "ed25519"
        ? `AAAAC3NzaC1lZDI1NTE5AAAAI${randomBase64Token(36)}`
        : req.algorithm === "ecdsa-p256" || req.algorithm === "ecdsa-p384"
        ? `AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBB${randomBase64Token(48)}`
        : `AAAAB3NzaC1yc2EAAAADAQABAAABAQ${randomBase64Token(64)}`;
    const comment = (req.comment || "").trim() || "arcshell@user";

    const info: SshKeyInfo = {
      id: `demo-key-${Date.now().toString(36)}`,
      name: safeName,
      path,
      publicKeyPath: `${path}.pub`,
      algorithm: algoLabel,
      fingerprint: `SHA256:${randomBase64Token(43).replace(/[+/]/g, "A")}`,
      publicKey: `${prefix} ${keyBlob} ${comment}`,
      encrypted: Boolean(req.passphrase),
      managed: true,
      createdAt: Math.floor(Date.now() / 1000),
    };
    this.saveDemoKeys([info, ...keys.filter((k) => k.path !== path)]);
    return info;
  }

  deleteSshKey(path: string): void {
    const keys = this.loadDemoKeys();
    this.saveDemoKeys(keys.filter((k) => k.path !== path));
  }

  deploySshKey(publicKey: string): boolean {
    const trimmed = publicKey.trim();
    if (
      !(
        trimmed.startsWith("ssh-ed25519 ") ||
        trimmed.startsWith("ssh-rsa ") ||
        trimmed.startsWith("ecdsa-sha2-")
      ) ||
      trimmed.includes("\n") ||
      trimmed.includes("\r")
    ) {
      throw new Error("公钥格式无效：仅支持单行 OpenSSH 公钥 (ssh-ed25519 / ssh-rsa / ecdsa-sha2-)");
    }
    const authFile = "/home/ops/.ssh/authorized_keys";
    const cur = this.sftpReadText(authFile);
    const lines = cur.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.includes(trimmed)) {
      return false;
    }
    const next = cur.endsWith("\n") || cur === "" ? `${cur}${trimmed}\n` : `${cur}\n${trimmed}\n`;
    this.sftpWriteText(authFile, next);
    return true;
  }

  pollMetrics(sessionId: string): ServerMetrics {
    this.tick += 1;
    const t = this.tick * 0.45;
    const cores = Array.from({ length: 8 }, (_, idx) => {
      const base = 18 + ((idx * 7) % 19);
      const wave = Math.sin(t + idx * 0.7) * 12 + Math.cos(t * 0.5 + idx) * 6;
      return Number(Math.max(3, Math.min(94, base + wave)).toFixed(1));
    });
    const cpuPercent = Number(
      (cores.reduce((a, b) => a + b, 0) / cores.length).toFixed(1)
    );
    const rxBps = Math.round(1_250_000 + Math.sin(t * 0.8) * 620_000 + Math.random() * 180_000);
    const txBps = Math.round(680_000 + Math.cos(t * 0.7) * 310_000 + Math.random() * 110_000);

    const procs = [
      { pid: 2410, user: "ops", cpuPercent: Number((16.2 + Math.sin(t) * 3).toFixed(1)), memPercent: 6.5, command: "/opt/arcshell/gateway" },
      { pid: 1688, user: "postgres", cpuPercent: Number((7.8 + Math.cos(t) * 2).toFixed(1)), memPercent: 8.9, command: "postgres: writer" },
      { pid: 1142, user: "www-data", cpuPercent: Number((4.1 + Math.sin(t * 1.3) * 1.4).toFixed(1)), memPercent: 1.8, command: "nginx: worker" },
      { pid: 3104, user: "root", cpuPercent: 2.6, memPercent: 4.1, command: "prometheus" },
      { pid: 902, user: "redis", cpuPercent: 1.4, memPercent: 2.3, command: "redis-server *:6379" },
      { pid: 4120, user: "ops", cpuPercent: 0.9, memPercent: 1.2, command: "node worker.mjs" },
    ].filter((p) => !this.killedPids.has(p.pid));

    return {
      sessionId,
      timestampMs: Date.now(),
      rttMs: Math.round(11 + Math.abs(Math.sin(t)) * 4),
      hostname: "demo-prod-01.arcshell.io",
      osName: "Ubuntu 24.04.1 LTS",
      kernel: "6.8.0-45-generic",
      arch: "x86_64",
      uptimeSec: 1_668_120 + this.tick * 2,
      cpuPercent,
      cpuCores: cores,
      cpuModel: "AMD EPYC 7763 64-Core Processor",
      loadAvg: [
        Number((1.05 + Math.sin(t * 0.4) * 0.28).toFixed(2)),
        0.96,
        0.84,
      ],
      memTotalKb: 16_384_000,
      memUsedKb: 7_782_400 + Math.round(Math.sin(t * 0.3) * 120_000),
      memCachedKb: 4_850_000,
      swapTotalKb: 2_097_152,
      swapUsedKb: 131_072,
      netRxBps: Math.max(0, rxBps),
      netTxBps: Math.max(0, txBps),
      netRxTotal: 14_820_400_000 + this.tick * rxBps,
      netTxTotal: 9_310_200_000 + this.tick * txBps,
      netInterfaces: [
        {
          name: "eth0",
          rxBps: Math.max(0, rxBps),
          txBps: Math.max(0, txBps),
          rxTotal: 14_820_400_000 + this.tick * rxBps,
          txTotal: 9_310_200_000 + this.tick * txBps,
        },
      ],
      disks: [
        {
          filesystem: "/dev/nvme0n1p1",
          mountPoint: "/",
          totalKb: 157_286_400,
          usedKb: 60_817_408,
          availKb: 89_128_960,
          usePercent: 41.0,
        },
        {
          filesystem: "/dev/nvme1n1",
          mountPoint: "/var/lib/docker",
          totalKb: 524_288_000,
          usedKb: 224_395_264,
          availKb: 273_678_336,
          usePercent: 45.2,
        },
      ],
      processes: procs,
      tcpEstablished: 48 + (this.tick % 9),
      listeningPorts: [
        { protocol: "tcp", localAddr: "0.0.0.0", port: 22, process: "sshd", pid: 891 },
        { protocol: "tcp", localAddr: "0.0.0.0", port: 80, process: "nginx", pid: 1142 },
        { protocol: "tcp", localAddr: "0.0.0.0", port: 443, process: "nginx", pid: 1142 },
        { protocol: "tcp", localAddr: "127.0.0.1", port: 5432, process: "postgres", pid: 1688 },
        { protocol: "tcp", localAddr: "127.0.0.1", port: 6379, process: "redis", pid: 902 },
        { protocol: "tcp", localAddr: "0.0.0.0", port: 8080, process: "api-gateway", pid: 2410 },
      ],
    };
  }

  killProcess(pid: number) {
    this.killedPids.add(pid);
  }

  private localFsMap: Record<string, LocalFsEntry[]> = {
    "~/Downloads": [
      {
        name: "releases",
        path: "~/Downloads/releases",
        isDir: true,
        size: 0,
        modifiedTs: Math.floor(Date.now() / 1000) - 9400,
      },
      {
        name: "deploy-bundle.tar.gz",
        path: "~/Downloads/deploy-bundle.tar.gz",
        isDir: false,
        size: 18_420_000,
        modifiedTs: Math.floor(Date.now() / 1000) - 600,
      },
      {
        name: "nginx-prod.conf",
        path: "~/Downloads/nginx-prod.conf",
        isDir: false,
        size: 4_210,
        modifiedTs: Math.floor(Date.now() / 1000) - 3200,
      },
      {
        name: "docker-compose.yml",
        path: "~/Downloads/docker-compose.yml",
        isDir: false,
        size: 1_240,
        modifiedTs: Math.floor(Date.now() / 1000) - 1800,
      },
    ],
    "~/Downloads/releases": [
      {
        name: "arcshell-v0.9.0.tar.gz",
        path: "~/Downloads/releases/arcshell-v0.9.0.tar.gz",
        isDir: false,
        size: 9_840_000,
        modifiedTs: Math.floor(Date.now() / 1000) - 1200,
      },
    ],
    "~/Desktop": [
      {
        name: "ops-runbook.sh",
        path: "~/Desktop/ops-runbook.sh",
        isDir: false,
        size: 860,
        modifiedTs: Math.floor(Date.now() / 1000) - 4200,
      },
    ],
  };

  localListRoots(): LocalRootItem[] {
    return [
      { label: "下载 (Downloads)", path: "~/Downloads", kind: "downloads" },
      { label: "桌面 (Desktop)", path: "~/Desktop", kind: "desktop" },
      { label: "主目录 (Home)", path: "~", kind: "home" },
    ];
  }

  localListDir(path?: string): { path: string; entries: LocalFsEntry[] } {
    const trimmed = (path || "").trim().replace(/\/+$/, "");
    const clean =
      !trimmed || trimmed === "Downloads" || trimmed === "."
        ? "~/Downloads"
        : trimmed === "Desktop"
        ? "~/Desktop"
        : trimmed;
    const entries = this.localFsMap[clean] ?? (clean === "~" ? [
      { name: "Downloads", path: "~/Downloads", isDir: true, size: 0, modifiedTs: Math.floor(Date.now() / 1000) - 500 },
      { name: "Desktop", path: "~/Desktop", isDir: true, size: 0, modifiedTs: Math.floor(Date.now() / 1000) - 900 },
    ] : []);
    const sorted = [...entries].sort((a, b) =>
      a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1
    );
    return { path: clean, entries: sorted };
  }

  localMkdir(path: string): void {
    const clean = path.replace(/\/+$/, "");
    const idx = clean.lastIndexOf("/");
    const parent = idx > 0 ? clean.slice(0, idx) : "~";
    const name = idx >= 0 ? clean.slice(idx + 1) : clean;
    if (!name) throw new Error("目录名不能为空");
    const list = this.localFsMap[parent] ?? [];
    if (list.some((e) => e.name === name)) throw new Error(`目录 ${name} 已存在`);
    this.localFsMap[parent] = [
      ...list,
      { name, path: clean, isDir: true, size: 0, modifiedTs: Math.floor(Date.now() / 1000) },
    ];
    this.localFsMap[clean] = [];
  }

  localRename(oldPath: string, newPath: string): void {
    const cleanOld = oldPath.replace(/\/+$/, "");
    const cleanNew = newPath.replace(/\/+$/, "");
    const idx = cleanOld.lastIndexOf("/");
    const parent = idx > 0 ? cleanOld.slice(0, idx) : "~";
    const newName = cleanNew.split("/").pop() || cleanNew;
    const list = this.localFsMap[parent] ?? [];
    this.localFsMap[parent] = list.map((e) =>
      e.path === cleanOld ? { ...e, name: newName, path: cleanNew } : e
    );
    if (this.localFsMap[cleanOld]) {
      this.localFsMap[cleanNew] = this.localFsMap[cleanOld];
      delete this.localFsMap[cleanOld];
    }
  }

  localDelete(path: string): void {
    const clean = path.replace(/\/+$/, "");
    const idx = clean.lastIndexOf("/");
    const parent = idx > 0 ? clean.slice(0, idx) : "~";
    if (this.localFsMap[parent]) {
      this.localFsMap[parent] = this.localFsMap[parent].filter((e) => e.path !== clean);
    }
    delete this.localFsMap[clean];
  }
}

function octToRwx(oct: string): string {
  const map = ["---", "--x", "-w-", "-wx", "r--", "r-x", "rw-", "rwx"];
  const padded = oct.slice(-3).padStart(3, "0");
  return padded
    .split("")
    .map((d) => map[Number(d) || 0] ?? "---")
    .join("");
}

export const WEB_DEFAULT_HOSTS: HostPublicView[] = [
  {
    id: "demo-host-template",
    name: "Demo Prod 01 (沙盒演示)",
    group: "Demo Cluster",
    host: "demo-prod-01.arcshell.io",
    port: 22,
    username: "ops",
    authType: "private_key",
    hasPassword: false,
    privateKeyPath: "~/.ssh/id_ed25519",
    hasPrivateKeyPem: false,
    hasPassphrase: false,
    jumpHostId: null,
    colorTag: "#10B981",
    tags: ["demo", "ubuntu"],
    keepaliveSec: 15,
    notes: "内置交互式模拟服务器，无需真实凭证即可验收全部终端、SFTP与监控能力",
    createdAt: 1732982400,
    lastConnectedAt: null,
    protocol: "ssh",
    proxyUrl: null,
    startupCommand: null,
    termType: "xterm-256color",
    autoTunnels: [],
  },
  {
    id: "demo-telnet-template",
    name: "Core Switch 01 (Telnet 演示)",
    group: "Demo Cluster",
    host: "10.0.4.25",
    port: 23,
    username: "admin",
    authType: "password",
    hasPassword: false,
    privateKeyPath: null,
    hasPrivateKeyPem: false,
    hasPassphrase: false,
    jumpHostId: null,
    colorTag: "#F59E0B",
    tags: ["demo", "telnet"],
    keepaliveSec: 15,
    notes: "演示原生 Telnet 客户端与设备交互体验",
    createdAt: 1732982400,
    lastConnectedAt: null,
    protocol: "telnet",
    proxyUrl: null,
    startupCommand: null,
    termType: "xterm-256color",
    autoTunnels: [],
  },
];

export const WEB_DEFAULT_SNIPPETS: Snippet[] = [
  {
    id: "snp-sys-top",
    title: "系统资源全景 (CPU/内存/IO)",
    category: "System",
    command: "uptime && free -h && df -h",
    description: "一屏查看负载、内存和真实磁盘挂载使用率",
    autoEnter: true,
    tags: ["ops", "health"],
    favorite: true,
  },
  {
    id: "snp-net-ports",
    title: "监听端口与进程排查",
    category: "Network",
    command: "ss -tulnp",
    description: "快速排查端口占用和监听状态",
    autoEnter: true,
    tags: ["network", "ports"],
    favorite: true,
  },
  {
    id: "snp-docker-ps",
    title: "Docker 容器状态与资源",
    category: "Docker",
    command: "docker ps",
    description: "查看运行中容器状态",
    autoEnter: true,
    tags: ["docker"],
    favorite: true,
  },
  {
    id: "snp-k8s-pods",
    title: "K8s Pod 状态检查",
    category: "Kubernetes",
    command: "kubectl get pods",
    description: "列出集群 Pod 状态",
    autoEnter: true,
    tags: ["k8s"],
    favorite: false,
  },
  {
    id: "snp-cat-compose",
    title: "查看 Compose 部署编排",
    category: "Deploy",
    command: "cat {{file:/var/www/arcshell/docker-compose.yml}}",
    description: "带参数查看服务配置文件",
    autoEnter: true,
    tags: ["deploy"],
    favorite: false,
  },
];

export const WEB_DEFAULT_KNOWN_HOSTS: KnownHostRecord[] = [
  {
    host: "demo-prod-01.arcshell.io",
    port: 22,
    algorithm: "ssh-ed25519",
    fingerprint: "SHA256:4kL8mQ9xV2nB7cR1pT5wZ8yJ3hF6dS0aG9eN2uK4vM",
    trustedAt: 1732982400,
  },
];

export const demoEngine = new DemoEngine();
