import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  readText as readClipboard,
  writeText as copyClipboard,
} from "@tauri-apps/plugin-clipboard-manager";
import {
  decodeXshBytes,
  demoEngine,
  parseXshText,
  WEB_DEFAULT_HOSTS,
  WEB_DEFAULT_KNOWN_HOSTS,
  WEB_DEFAULT_SNIPPETS,
} from "./demoEngine";
import { DEFAULT_HIGHLIGHT_RULES } from "./highlightEngine";
import { decodeBase64ToBytes } from "./terminalRegistry";
import type {
  AppSettings,
  ConnectResult,
  CreateTunnelRequest,
  GenerateKeyRequest,
  HostInput,
  HostKeyPromptEvent,
  HostProtocol,
  HostPublicView,
  KnownHostRecord,
  LocalFsEntry,
  QuickConnectRequest,
  ServerMetrics,
  SftpEntry,
  Snippet,
  SshKeyInfo,
  TransferProgressEvent,
  TunnelInfo,
} from "../types";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
    __ARCSHELL_OHOS__?: {
      invokeCommand: (cmd: string, payloadJson: string) => Promise<string>;
      pollEvents: () => string;
    };
  }
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
}

export function isOhosRuntime(): boolean {
  return typeof window !== "undefined" && Boolean(window.__ARCSHELL_OHOS__);
}

async function callBackend<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  if (isTauriRuntime()) {
    return invoke<T>(cmd, args);
  }
  if (isOhosRuntime() && window.__ARCSHELL_OHOS__) {
    const resStr = await window.__ARCSHELL_OHOS__.invokeCommand(cmd, JSON.stringify(args));
    const parsed = JSON.parse(resStr) as { ok: boolean; data?: T; error?: string };
    if (!parsed.ok) throw new Error(parsed.error || `OHOS command failed: ${cmd}`);
    return parsed.data as T;
  }
  throw new Error(`Command ${cmd} requires desktop or HarmonyOS runtime`);
}

// LocalStorage fallback for browser preview mode
const LS_HOSTS = "arcshell_web_hosts_v1";
const LS_SNIPPETS = "arcshell_web_snippets_v1";
const LS_SETTINGS = "arcshell_web_settings_v1";
const LS_KNOWN_HOSTS = "arcshell_web_known_hosts_v1";

const DEFAULT_WEB_SETTINGS: AppSettings = {
  theme: "obsidian",
  terminalTheme: "arc-obsidian",
  fontFamily: '"JetBrains Mono", "Cascadia Code", "Fira Code", Consolas, monospace',
  fontSize: 13,
  lineHeight: 1.32,
  cursorStyle: "bar",
  telemetryIntervalMs: 2000,
  defaultDownloadDir: "Downloads",
  sftpShowHidden: false,
  autoFollowCwd: true,
  autoAcceptUnknownHostKey: false,
  rightClickPaste: false,
  copyOnSelect: true,
  pasteConfirmMultiline: true,
  composeBarOpen: true,
  quickCommandBarOpen: true,
  highlightEnabled: true,
  highlightRules: DEFAULT_HIGHLIGHT_RULES,
  autoReconnect: false,
};

const ohosEventSubscribers = new Map<string, Set<(payload: unknown) => void>>();
let ohosPollTimer: ReturnType<typeof setInterval> | null = null;

function subscribeOhosEvent<T>(eventType: string, cb: (payload: T) => void): () => void {
  let set = ohosEventSubscribers.get(eventType);
  if (!set) {
    set = new Set();
    ohosEventSubscribers.set(eventType, set);
  }
  const wrapped = cb as (payload: unknown) => void;
  set.add(wrapped);

  if (!ohosPollTimer && isOhosRuntime()) {
    ohosPollTimer = setInterval(() => {
      const raw = window.__ARCSHELL_OHOS__?.pollEvents();
      if (!raw) return;
      try {
        const events = JSON.parse(raw) as Array<{ type: string; payload: unknown }>;
        for (const ev of events) {
          ohosEventSubscribers.get(ev.type)?.forEach((fn) => fn(ev.payload));
        }
      } catch {
        // ignore malformed poll payload
      }
    }, 16);
  }

  return () => {
    set?.delete(wrapped);
    if (ohosPollTimer) {
      let total = 0;
      ohosEventSubscribers.forEach((s) => {
        total += s.size;
      });
      if (total === 0) {
        clearInterval(ohosPollTimer);
        ohosPollTimer = null;
      }
    }
  };
}

export const bridge = {
  async listHosts(): Promise<HostPublicView[]> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<HostPublicView[]>("list_hosts");
    }
    const raw = localStorage.getItem(LS_HOSTS);
    return raw ? (JSON.parse(raw) as HostPublicView[]) : WEB_DEFAULT_HOSTS;
  },

  async upsertHost(input: HostInput): Promise<HostPublicView> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<HostPublicView>("upsert_host", { input });
    }
    const list = await bridge.listHosts();
    const id = input.id || `host-${Date.now()}`;
    const view: HostPublicView = {
      id,
      name: input.name,
      group: input.group || "Default",
      host: input.host,
      port: input.port || 22,
      username: input.username,
      authType: input.authType,
      hasPassword: Boolean(input.password),
      privateKeyPath: input.privateKeyPath ?? null,
      hasPrivateKeyPem: Boolean(input.privateKeyPem),
      hasPassphrase: Boolean(input.passphrase),
      jumpHostId: input.jumpHostId ?? null,
      colorTag: input.colorTag || "#38BDF8",
      tags: input.tags || [],
      keepaliveSec: input.keepaliveSec ?? 15,
      notes: input.notes ?? null,
      createdAt: Math.floor(Date.now() / 1000),
      lastConnectedAt: null,
      protocol: input.protocol || "ssh",
      proxyUrl: input.proxyUrl ?? null,
      startupCommand: input.startupCommand ?? null,
      termType: input.termType || "xterm-256color",
      autoTunnels: input.autoTunnels ?? [],
    };
    const next = list.some((h) => h.id === id)
      ? list.map((h) => (h.id === id ? view : h))
      : [...list, view];
    localStorage.setItem(LS_HOSTS, JSON.stringify(next));
    return view;
  },

  async deleteHost(hostId: string): Promise<void> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<void>("delete_host", { hostId });
    }
    const list = await bridge.listHosts();
    localStorage.setItem(LS_HOSTS, JSON.stringify(list.filter((h) => h.id !== hostId)));
  },

  async importSshConfig(): Promise<HostPublicView[]> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<HostPublicView[]>("import_ssh_config", { customPath: null });
    }
    return [];
  },

  async pickXshFiles(): Promise<string[] | null> {
    if (isTauriRuntime()) {
      const selected = await openDialog({
        multiple: true,
        directory: false,
        filters: [{ name: "Xshell Session", extensions: ["xsh"] }],
      });
      if (!selected) return null;
      return Array.isArray(selected) ? selected : [selected];
    }
    return null;
  },

  async importXshellSessions(paths: string[]): Promise<HostPublicView[]> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<HostPublicView[]>("import_xshell_sessions", { paths });
    }
    return [];
  },

  async importXshellFilesBrowser(files: File[]): Promise<HostPublicView[]> {
    const imported: HostPublicView[] = [];
    for (const file of files) {
      const buf = await file.arrayBuffer();
      const text = decodeXshBytes(buf);
      const parsed = parseXshText(text, file.name);
      if (parsed) {
        const saved = await bridge.upsertHost(parsed);
        imported.push(saved);
      }
    }
    return imported;
  },

  async exportHostsJson(includeSecrets = false): Promise<string> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<string>("export_hosts_json", { includeSecrets });
    }
    const list = await bridge.listHosts();
    return JSON.stringify(list, null, 2);
  },

  async importHostsJson(jsonStr: string, merge = true): Promise<HostPublicView[]> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<HostPublicView[]>("import_hosts_json", { jsonStr, merge });
    }
    const parsed = JSON.parse(jsonStr) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error("无效的 JSON 格式：需要主机配置数组");
    }
    const incoming: HostPublicView[] = parsed.map((raw, idx) => {
      const h = raw as Partial<HostPublicView>;
      if (!h || typeof h.host !== "string" || !h.host.trim()) {
        throw new Error(`第 ${idx + 1} 条主机配置缺少 host 字段`);
      }
      return {
        id: h.id && typeof h.id === "string" ? h.id : `host-${Date.now()}-${idx}`,
        name: typeof h.name === "string" && h.name.trim() ? h.name : h.host,
        group: typeof h.group === "string" && h.group.trim() ? h.group : "Default",
        host: h.host.trim(),
        port: typeof h.port === "number" && h.port > 0 ? h.port : 22,
        username: typeof h.username === "string" && h.username.trim() ? h.username : "root",
        authType: h.authType === "private_key" ? "private_key" : "password",
        hasPassword: Boolean(h.hasPassword),
        privateKeyPath: h.privateKeyPath ?? null,
        hasPrivateKeyPem: Boolean(h.hasPrivateKeyPem),
        hasPassphrase: Boolean(h.hasPassphrase),
        jumpHostId: h.jumpHostId ?? null,
        colorTag: h.colorTag || "#38BDF8",
        tags: Array.isArray(h.tags) ? h.tags : [],
        keepaliveSec: typeof h.keepaliveSec === "number" ? h.keepaliveSec : 15,
        notes: h.notes ?? null,
        createdAt: typeof h.createdAt === "number" ? h.createdAt : Math.floor(Date.now() / 1000),
        lastConnectedAt: h.lastConnectedAt ?? null,
        protocol: h.protocol === "telnet" ? "telnet" : "ssh",
        proxyUrl: h.proxyUrl ?? null,
        startupCommand: h.startupCommand ?? null,
        termType: h.termType || "xterm-256color",
        autoTunnels: Array.isArray(h.autoTunnels) ? h.autoTunnels : [],
      };
    });
    if (!merge) {
      localStorage.setItem(LS_HOSTS, JSON.stringify(incoming));
      return incoming;
    }
    const existing = await bridge.listHosts();
    const map = new Map<string, HostPublicView>(existing.map((h) => [h.id, h]));
    for (const h of incoming) {
      map.set(h.id, h);
    }
    const next = Array.from(map.values());
    localStorage.setItem(LS_HOSTS, JSON.stringify(next));
    return next;
  },

  async listSshKeys(): Promise<SshKeyInfo[]> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<SshKeyInfo[]>("list_ssh_keys");
    }
    return demoEngine.listSshKeys();
  },

  async generateSshKey(req: GenerateKeyRequest): Promise<SshKeyInfo> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<SshKeyInfo>("generate_ssh_key", { req });
    }
    return demoEngine.generateSshKey(req);
  },

  async deleteSshKey(path: string): Promise<void> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<void>("delete_ssh_key", { path });
    }
    demoEngine.deleteSshKey(path);
  },

  async deploySshKey(sessionId: string, publicKey: string): Promise<void> {
    if (sessionId.startsWith("demo-") || (!isTauriRuntime() && !isOhosRuntime())) {
      demoEngine.deploySshKey(publicKey);
      return;
    }
    return callBackend<void>("deploy_ssh_key", { sessionId, publicKey });
  },

  async listSnippets(): Promise<Snippet[]> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<Snippet[]>("list_snippets");
    }
    const raw = localStorage.getItem(LS_SNIPPETS);
    return raw ? (JSON.parse(raw) as Snippet[]) : WEB_DEFAULT_SNIPPETS;
  },

  async upsertSnippet(snippet: Snippet): Promise<Snippet> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<Snippet>("upsert_snippet", { snippet });
    }
    const list = await bridge.listSnippets();
    const item = { ...snippet, id: snippet.id || `snp-${Date.now()}` };
    const next = list.some((s) => s.id === item.id)
      ? list.map((s) => (s.id === item.id ? item : s))
      : [...list, item];
    localStorage.setItem(LS_SNIPPETS, JSON.stringify(next));
    return item;
  },

  async deleteSnippet(snippetId: string): Promise<void> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<void>("delete_snippet", { snippetId });
    }
    const list = await bridge.listSnippets();
    localStorage.setItem(LS_SNIPPETS, JSON.stringify(list.filter((s) => s.id !== snippetId)));
  },

  async exportSnippetsJson(): Promise<string> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<string>("export_snippets_json");
    }
    const list = await bridge.listSnippets();
    return JSON.stringify(list, null, 2);
  },

  async importSnippetsJson(jsonStr: string, merge = true): Promise<Snippet[]> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<Snippet[]>("import_snippets_json", { jsonStr, merge });
    }
    const parsed = JSON.parse(jsonStr) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error("无效的 JSON 格式：需要命令片段数组");
    }
    const incoming: Snippet[] = parsed.map((raw, idx) => {
      const item = raw as Partial<Snippet>;
      if (!item || typeof item.title !== "string" || typeof item.command !== "string") {
        throw new Error(`第 ${idx + 1} 条片段缺少 title 或 command 字段`);
      }
      return {
        id: item.id && typeof item.id === "string" ? item.id : `snp-${Date.now()}-${idx}`,
        title: item.title,
        category: typeof item.category === "string" ? item.category : "Custom",
        command: item.command,
        description: typeof item.description === "string" ? item.description : "",
        autoEnter: typeof item.autoEnter === "boolean" ? item.autoEnter : true,
        tags: Array.isArray(item.tags) ? item.tags.filter((t): t is string => typeof t === "string") : [],
        shortcut: typeof item.shortcut === "string" ? item.shortcut : null,
        favorite: Boolean(item.favorite),
      };
    });
    if (!merge) {
      localStorage.setItem(LS_SNIPPETS, JSON.stringify(incoming));
      return incoming;
    }
    const existing = await bridge.listSnippets();
    const map = new Map<string, Snippet>(existing.map((s) => [s.id, s]));
    for (const s of incoming) {
      map.set(s.id, s);
    }
    const next = Array.from(map.values());
    localStorage.setItem(LS_SNIPPETS, JSON.stringify(next));
    return next;
  },

  async listKnownHosts(): Promise<KnownHostRecord[]> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<KnownHostRecord[]>("list_known_hosts");
    }
    const raw = localStorage.getItem(LS_KNOWN_HOSTS);
    return raw ? (JSON.parse(raw) as KnownHostRecord[]) : WEB_DEFAULT_KNOWN_HOSTS;
  },

  async removeKnownHost(host: string, port: number): Promise<void> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<void>("remove_known_host", { host, port });
    }
    const list = await bridge.listKnownHosts();
    const next = list.filter((k) => !(k.host === host && k.port === port));
    localStorage.setItem(LS_KNOWN_HOSTS, JSON.stringify(next));
  },

  async listTunnels(sessionId?: string | null): Promise<TunnelInfo[]> {
    const demoTunnels = demoEngine.listTunnels(sessionId);
    if (isTauriRuntime() || isOhosRuntime()) {
      if (sessionId && sessionId.startsWith("demo-")) return demoTunnels;
      const real = await callBackend<TunnelInfo[]>("list_tunnels", {
        sessionId: sessionId ?? null,
      });
      return sessionId ? real : [...real, ...demoTunnels];
    }
    return demoTunnels;
  },

  async createTunnel(req: CreateTunnelRequest): Promise<TunnelInfo> {
    if (req.sessionId.startsWith("demo-") || (!isTauriRuntime() && !isOhosRuntime())) {
      return demoEngine.createTunnel(req);
    }
    return callBackend<TunnelInfo>("create_tunnel", { req });
  },

  async stopTunnel(tunnelId: string): Promise<void> {
    if (tunnelId.startsWith("demo-tun-") || (!isTauriRuntime() && !isOhosRuntime())) {
      demoEngine.stopTunnel(tunnelId);
      return;
    }
    return callBackend<void>("stop_tunnel", { tunnelId });
  },

  async getSettings(): Promise<AppSettings> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<AppSettings>("get_settings");
    }
    const raw = localStorage.getItem(LS_SETTINGS);
    return raw ? { ...DEFAULT_WEB_SETTINGS, ...JSON.parse(raw) } : DEFAULT_WEB_SETTINGS;
  },

  async saveSettings(settings: AppSettings): Promise<AppSettings> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<AppSettings>("save_settings", { settings });
    }
    localStorage.setItem(LS_SETTINGS, JSON.stringify(settings));
    return settings;
  },

  async resolveHostKeyPrompt(promptId: string, trust: boolean): Promise<void> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<void>("resolve_host_key_prompt", { promptId, trust });
    }
  },

  async connectHost(hostId: string): Promise<ConnectResult> {
    return callBackend<ConnectResult>("connect_host", { hostId });
  },

  async quickConnect(req: QuickConnectRequest): Promise<ConnectResult> {
    return callBackend<ConnectResult>("quick_connect", { req });
  },

  async disconnectSession(sessionId: string): Promise<void> {
    if (sessionId.startsWith("demo-")) {
      demoEngine.disconnectSession(sessionId);
      return;
    }
    if (sessionId.startsWith("local-")) return;
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<void>("disconnect_session", { sessionId });
    }
  },

  async openShellPane(
    kind: "ssh" | "local" | "demo",
    sessionId: string,
    paneId: string,
    cols: number,
    rows: number,
    protocol: HostProtocol = "ssh",
    hostLabel?: string
  ): Promise<void> {
    if (kind === "demo") {
      demoEngine.openPane(paneId, protocol, hostLabel);
      return;
    }
    if (kind === "local") {
      return callBackend<void>("open_local_pane", { paneId, cols, rows });
    }
    return callBackend<void>("open_shell_pane", { sessionId, paneId, cols, rows });
  },

  async writeShellPane(
    kind: "ssh" | "local" | "demo",
    paneId: string,
    data: string
  ): Promise<void> {
    if (kind === "demo") {
      demoEngine.writePane(paneId, data);
      return;
    }
    if (kind === "local") {
      return callBackend<void>("write_local_pane", { paneId, data });
    }
    return callBackend<void>("write_shell_pane", { paneId, data });
  },

  async resizeShellPane(
    kind: "ssh" | "local" | "demo",
    paneId: string,
    cols: number,
    rows: number
  ): Promise<void> {
    if (kind === "demo") return;
    if (kind === "local") {
      return callBackend<void>("resize_local_pane", { paneId, cols, rows });
    }
    return callBackend<void>("resize_shell_pane", { paneId, cols, rows });
  },

  async closeShellPane(kind: "ssh" | "local" | "demo", paneId: string): Promise<void> {
    if (kind === "demo") {
      demoEngine.closePane(paneId);
      return;
    }
    if (kind === "local") {
      return callBackend<void>("close_local_pane", { paneId });
    }
    return callBackend<void>("close_shell_pane", { paneId });
  },

  async pollMetrics(kind: "ssh" | "local" | "demo", sessionId: string): Promise<ServerMetrics> {
    if (kind === "demo" || sessionId.startsWith("demo-")) {
      return demoEngine.pollMetrics(sessionId);
    }
    return callBackend<ServerMetrics>("poll_server_metrics", { sessionId });
  },

  async killProcess(kind: "ssh" | "local" | "demo", sessionId: string, pid: number): Promise<void> {
    if (kind === "demo" || sessionId.startsWith("demo-")) {
      demoEngine.killProcess(pid);
      return;
    }
    return callBackend<void>("kill_remote_process", { sessionId, pid });
  },

  async sftpListDir(
    kind: "ssh" | "local" | "demo",
    sessionId: string,
    path: string
  ): Promise<{ path: string; entries: SftpEntry[] }> {
    if (kind === "demo" || sessionId.startsWith("demo-")) {
      return demoEngine.sftpListDir(path);
    }
    return callBackend<{ path: string; entries: SftpEntry[] }>("sftp_list_dir", {
      sessionId,
      path,
    });
  },

  async sftpMkdir(kind: "ssh" | "local" | "demo", sessionId: string, path: string): Promise<void> {
    if (kind === "demo" || sessionId.startsWith("demo-")) {
      demoEngine.sftpMkdir(path);
      return;
    }
    return callBackend<void>("sftp_mkdir", { sessionId, path });
  },

  async sftpCreateFile(kind: "ssh" | "local" | "demo", sessionId: string, path: string): Promise<void> {
    if (kind === "demo" || sessionId.startsWith("demo-")) {
      demoEngine.sftpCreateFile(path);
      return;
    }
    return callBackend<void>("sftp_create_file", { sessionId, path });
  },

  async sftpRename(
    kind: "ssh" | "local" | "demo",
    sessionId: string,
    oldPath: string,
    newPath: string
  ): Promise<void> {
    if (kind === "demo" || sessionId.startsWith("demo-")) {
      demoEngine.sftpRename(oldPath, newPath);
      return;
    }
    return callBackend<void>("sftp_rename", { sessionId, oldPath, newPath });
  },

  async sftpChmod(
    kind: "ssh" | "local" | "demo",
    sessionId: string,
    path: string,
    mode: string
  ): Promise<void> {
    if (kind === "demo" || sessionId.startsWith("demo-")) {
      demoEngine.sftpChmod(path, mode);
      return;
    }
    return callBackend<void>("sftp_chmod", { sessionId, path, mode });
  },

  async sftpDelete(
    kind: "ssh" | "local" | "demo",
    sessionId: string,
    path: string,
    isDir: boolean
  ): Promise<void> {
    if (kind === "demo" || sessionId.startsWith("demo-")) {
      demoEngine.sftpDelete(path);
      return;
    }
    return callBackend<void>("sftp_delete", { sessionId, path, isDir });
  },

  async sftpReadText(kind: "ssh" | "local" | "demo", sessionId: string, path: string): Promise<string> {
    if (kind === "demo" || sessionId.startsWith("demo-")) {
      return demoEngine.sftpReadText(path);
    }
    return callBackend<string>("sftp_read_text", { sessionId, path });
  },

  async sftpWriteText(
    kind: "ssh" | "local" | "demo",
    sessionId: string,
    path: string,
    content: string
  ): Promise<void> {
    if (kind === "demo" || sessionId.startsWith("demo-")) {
      demoEngine.sftpWriteText(path, content);
      return;
    }
    return callBackend<void>("sftp_write_text", { sessionId, path, content });
  },

  async sftpUpload(
    kind: "ssh" | "local" | "demo",
    sessionId: string,
    localPaths: string[],
    remoteDir: string
  ): Promise<string[]> {
    if (kind === "demo" || sessionId.startsWith("demo-")) {
      const ids: string[] = [];
      for (const lp of localPaths) {
        const name = lp.split(/[/\\]/).pop() || "upload.txt";
        const cleanRemote = `${remoteDir.replace(/\/+$/, "")}/${name}`;
        ids.push(demoEngine.simulateTransfer(sessionId, "upload", name, lp, cleanRemote));
      }
      return ids;
    }
    return callBackend<string[]>("sftp_upload", { sessionId, localPaths, remoteDir });
  },

  async sftpDownload(
    kind: "ssh" | "local" | "demo",
    sessionId: string,
    remotePath: string,
    localDir: string,
    isDir: boolean
  ): Promise<string[]> {
    if (kind === "demo" || sessionId.startsWith("demo-")) {
      const name = remotePath.split("/").pop() || "download";
      const id = demoEngine.simulateTransfer(
        sessionId,
        "download",
        name,
        `${localDir}/${name}`,
        remotePath,
        isDir ? 4_200_000 : 1_280_000
      );
      return [id];
    }
    return callBackend<string[]>("sftp_download", { sessionId, remotePath, localDir, isDir });
  },

  async sftpCancelTransfer(taskId: string): Promise<void> {
    if (taskId.startsWith("demo-tx-") || (!isTauriRuntime() && !isOhosRuntime())) {
      demoEngine.cancelTransfer(taskId);
      return;
    }
    return callBackend<void>("sftp_cancel_transfer", { taskId });
  },

  async localListDir(path?: string): Promise<{ path: string; entries: LocalFsEntry[] }> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<{ path: string; entries: LocalFsEntry[] }>("local_list_dir", {
        path: path ?? null,
      });
    }
    return {
      path: path || "~/Downloads",
      entries: [
        { name: "deploy-bundle.tar.gz", path: "~/Downloads/deploy-bundle.tar.gz", isDir: false, size: 18_420_000, modifiedTs: Math.floor(Date.now() / 1000) - 600 },
        { name: "nginx-prod.conf", path: "~/Downloads/nginx-prod.conf", isDir: false, size: 4_210, modifiedTs: Math.floor(Date.now() / 1000) - 3200 },
        { name: "releases", path: "~/Downloads/releases", isDir: true, size: 0, modifiedTs: Math.floor(Date.now() / 1000) - 9400 },
      ],
    };
  },

  async pickLocalFiles(directory = false): Promise<string[] | null> {
    if (isTauriRuntime()) {
      const selected = await openDialog({ multiple: !directory, directory });
      if (!selected) return null;
      return Array.isArray(selected) ? selected : [selected];
    }
    return null;
  },

  async pickPrivateKeyFile(): Promise<string | null> {
    if (isTauriRuntime()) {
      const selected = await openDialog({ multiple: false, directory: false });
      return typeof selected === "string" ? selected : null;
    }
    return null;
  },

  async copyText(text: string): Promise<void> {
    if (isTauriRuntime()) {
      await copyClipboard(text);
    } else {
      await navigator.clipboard?.writeText(text);
    }
  },

  async readText(): Promise<string> {
    if (isTauriRuntime()) {
      return (await readClipboard()) ?? "";
    }
    return (await navigator.clipboard?.readText()) ?? "";
  },

  async pickSaveFile(
    defaultPath?: string,
    filters?: Array<{ name: string; extensions: string[] }>
  ): Promise<string | null> {
    if (isTauriRuntime()) {
      const selected = await saveDialog({ defaultPath, filters });
      return typeof selected === "string" ? selected : null;
    }
    return null;
  },

  async saveTextToPath(path: string, content: string): Promise<void> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<void>("save_text_to_path", { path, content });
    }
    const filename = path.split(/[/\\]/).pop() || "export.txt";
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  // Window controls
  async minimizeWindow(): Promise<void> {
    if (isTauriRuntime()) await getCurrentWindow().minimize();
  },
  async toggleMaximizeWindow(): Promise<void> {
    if (isTauriRuntime()) await getCurrentWindow().toggleMaximize();
  },
  async closeWindow(): Promise<void> {
    if (isTauriRuntime()) await getCurrentWindow().close();
  },

  // Event subscriptions
  async subscribeTerminalData(
    cb: (payload: { paneId: string; data: Uint8Array }) => void
  ): Promise<UnlistenFn> {
    type RawTermPayload = { paneId: string; dataB64?: string; data?: number[] };
    const forward = (raw: RawTermPayload) => {
      if (typeof raw.dataB64 === "string") {
        cb({ paneId: raw.paneId, data: decodeBase64ToBytes(raw.dataB64) });
      } else if (Array.isArray(raw.data)) {
        cb({ paneId: raw.paneId, data: new Uint8Array(raw.data) });
      }
    };
    const offDemo = demoEngine.onTerminalData(forward);
    if (isTauriRuntime()) {
      const offTauri = await listen<RawTermPayload>("terminal-data", (e) => forward(e.payload));
      return () => {
        offDemo();
        offTauri();
      };
    }
    if (isOhosRuntime()) {
      const offOhos = subscribeOhosEvent<RawTermPayload>("terminal-data", forward);
      return () => {
        offDemo();
        offOhos();
      };
    }
    return offDemo;
  },

  async subscribeTunnelUpdate(cb: (info: TunnelInfo) => void): Promise<UnlistenFn> {
    const offDemo = demoEngine.onTunnelUpdate(cb);
    if (isTauriRuntime()) {
      const offTauri = await listen<TunnelInfo>("tunnel-update", (e) => cb(e.payload));
      return () => {
        offDemo();
        offTauri();
      };
    }
    if (isOhosRuntime()) {
      const offOhos = subscribeOhosEvent<TunnelInfo>("tunnel-update", cb);
      return () => {
        offDemo();
        offOhos();
      };
    }
    return offDemo;
  },

  async subscribeTerminalClosed(
    cb: (payload: { paneId: string; reason?: string | null }) => void
  ): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<{ paneId: string; reason?: string | null }>("terminal-closed", (e) =>
        cb(e.payload)
      );
    }
    if (isOhosRuntime()) {
      return subscribeOhosEvent("terminal-closed", cb);
    }
    return () => {};
  },

  async subscribeTransferProgress(cb: (evt: TransferProgressEvent) => void): Promise<UnlistenFn> {
    const offDemo = demoEngine.onTransferProgress(cb);
    if (isTauriRuntime()) {
      const offTauri = await listen<TransferProgressEvent>("transfer-progress", (e) =>
        cb(e.payload)
      );
      return () => {
        offDemo();
        offTauri();
      };
    }
    if (isOhosRuntime()) {
      const offOhos = subscribeOhosEvent("transfer-progress", cb);
      return () => {
        offDemo();
        offOhos();
      };
    }
    return offDemo;
  },

  async subscribeHostKeyVerify(cb: (evt: HostKeyPromptEvent) => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<HostKeyPromptEvent>("host-key-verify", (e) => cb(e.payload));
    }
    if (isOhosRuntime()) {
      return subscribeOhosEvent("host-key-verify", cb);
    }
    return () => {};
  },

  async subscribeNativeFileDrop(
    cb: (ev: { type: "enter" | "over" | "drop" | "leave"; paths: string[]; x: number; y: number }) => void
  ): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return getCurrentWebview().onDragDropEvent((event) => {
      const p = event.payload;
      if (p.type === "enter") {
        cb({ type: "enter", paths: p.paths, x: p.position.x, y: p.position.y });
      } else if (p.type === "over") {
        cb({ type: "over", paths: [], x: p.position.x, y: p.position.y });
      } else if (p.type === "drop") {
        cb({ type: "drop", paths: p.paths, x: p.position.x, y: p.position.y });
      } else {
        cb({ type: "leave", paths: [], x: 0, y: 0 });
      }
    });
  },
};
