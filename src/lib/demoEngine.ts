import { joinPosix, parentPosix } from "./format";
import type {
  CreateTunnelRequest,
  HostPublicView,
  KnownHostRecord,
  ServerMetrics,
  SftpEntry,
  Snippet,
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

class DemoEngine {
  private fsNodes = new Map<string, VirtualFile>();
  private paneCwds = new Map<string, string>();
  private paneBuffers = new Map<string, string>();
  private paneHistories = new Map<string, string[]>();
  private paneHistoryIdx = new Map<string, number>();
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
  }

  private prompt(paneId: string): string {
    const cwd = this.paneCwds.get(paneId) ?? "/var/www/arcshell";
    return `\r\n\x1b[1;32mops@demo-prod-01\x1b[0m:\x1b[1;34m${cwd}\x1b[0m$ `;
  }

  openPane(paneId: string) {
    if (!this.paneCwds.has(paneId)) {
      this.paneCwds.set(paneId, "/var/www/arcshell");
    }
    this.paneBuffers.set(paneId, "");
    this.paneHistories.set(paneId, []);
    this.paneHistoryIdx.set(paneId, 0);

    setTimeout(() => {
      const banner = [
        `\x1b[36m╭────────────────────────────────────────────────────╮\x1b[0m`,
        `\x1b[36m│\x1b[0m \x1b[1;37mArcShell Sandbox\x1b[0m · \x1b[32mdemo-prod-01.arcshell.io\x1b[0m        \x1b[36m│\x1b[0m`,
        `\x1b[36m│\x1b[0m Ubuntu 24.04.1 LTS · 8 vCPU · 16 GiB RAM          \x1b[36m│\x1b[0m`,
        `\x1b[36m╰────────────────────────────────────────────────────╯\x1b[0m`,
        `\x1b[90m提示: 输入 help 查看命令，或拖放文件到左侧 SFTP 目录树。\x1b[0m`,
      ].join("\r\n");
      this.emitText(paneId, banner + this.prompt(paneId));
    }, 40);
  }

  writePane(paneId: string, input: string) {
    if (!this.paneBuffers.has(paneId)) {
      this.paneBuffers.set(paneId, "");
    }

    for (let i = 0; i < input.length; i++) {
      // Handle ANSI escape sequences (arrow keys)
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
          "  pwd                显示当前目录",
          "  cat <file>         读取虚拟文件内容",
          "  mkdir <dir>        创建目录",
          "  touch <file>       创建空文件",
          "  docker ps          查看运行中的容器",
          "  kubectl get pods   查看 K8s 集群 Pod",
          "  free -h / df -h    查看内存与磁盘",
          "  ss -tulnp          查看监听端口",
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
        const dest = this.resolvePath(paneId, arg || "/home/ops");
        const node = this.fsNodes.get(dest);
        if (!node || !node.isDir) {
          return `\x1b[31mbash: cd: ${arg}: No such file or directory\x1b[0m`;
        }
        this.paneCwds.set(paneId, dest);
        return "";
      }
      case "ls":
      case "ll": {
        const pathArg = parts.find((p, i) => i > 0 && !p.startsWith("-")) ?? ".";
        const target = this.resolvePath(paneId, pathArg);
        const items = this.listChildren(target);
        if (!this.fsNodes.get(target)?.isDir) {
          return `\x1b[31mls: cannot access '${pathArg}': No such directory\x1b[0m`;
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
        const target = this.resolvePath(paneId, arg);
        const node = this.fsNodes.get(target);
        if (!node) return `\x1b[31mcat: ${arg}: No such file or directory\x1b[0m`;
        if (node.isDir) return `\x1b[31mcat: ${arg}: Is a directory\x1b[0m`;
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
          "7b91e2a410f1   ghcr.io/arcshell/gateway:2.4.1  Up 12 days      0.0.0.0:8080->8080/tcp   arcshell-gateway",
          "3c84d912f7e0   redis:7.4-alpine                Up 19 days      6379/tcp                 arcshell-cache",
          "9a02f1c8d3b4   prom/prometheus:v2.54.1         Up 19 days      9090/tcp                 prometheus",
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
          "tcp    LISTEN  0       4096    0.0.0.0:443          0.0.0.0:*          users:((\"nginx\",pid=1142,fd=6))",
          "tcp    LISTEN  0       4096    0.0.0.0:8080         0.0.0.0:*          users:((\"gateway\",pid=2410,fd=9))",
          "tcp    LISTEN  0       128     0.0.0.0:22           0.0.0.0:*          users:((\"sshd\",pid=891,fd=3))",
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
        return `\x1b[32m[demo]\x1b[0m executed: ${rawCmd}`;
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
    const localHost = (req.localHost || "127.0.0.1").trim() || "127.0.0.1";
    const remoteHost = req.remoteHost.trim() || "127.0.0.1";
    if (req.localPort < 1 || req.localPort > 65535 || req.remotePort < 1 || req.remotePort > 65535) {
      throw new Error("端口号必须在 1 到 65535 之间");
    }
    for (const existing of this.tunnels.values()) {
      if (
        existing.status === "active" &&
        existing.localHost === localHost &&
        existing.localPort === req.localPort
      ) {
        throw new Error(`本地端口 ${localHost}:${req.localPort} 已被占用`);
      }
    }
    const id = `demo-tun-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const info: TunnelInfo = {
      id,
      sessionId: req.sessionId,
      name: (req.name || "").trim() || `${localHost}:${req.localPort} → ${remoteHost}:${req.remotePort}`,
      localHost,
      localPort: req.localPort,
      remoteHost,
      remotePort: req.remotePort,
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
    };
  }

  killProcess(pid: number) {
    this.killedPids.add(pid);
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
