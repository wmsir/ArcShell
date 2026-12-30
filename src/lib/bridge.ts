import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  readText as readClipboard,
  writeText as copyClipboard,
} from "@tauri-apps/plugin-clipboard-manager";
import { openUrl as openerOpenUrl } from "@tauri-apps/plugin-opener";
import { APP_VERSION } from "./appVersion";
import {
  decodeXshBytes,
  demoEngine,
  parseXshText,
  WEB_DEFAULT_HOSTS,
  WEB_DEFAULT_KNOWN_HOSTS,
  WEB_DEFAULT_SNIPPETS,
} from "./demoEngine";
import { DEFAULT_HIGHLIGHT_RULES } from "./highlightEngine";
import { getActiveLocale, translate } from "./i18nMessages";
import {
  clearStoredOnlineLicense,
  LICENSE_LEASE_ERROR_BACKOFF_MS,
  readStoredOnlineLicense,
  verifyOnlineLicenseLease,
  writeStoredOnlineLicense,
} from "./licenseLease";
import { decodeBase64ToBytes } from "./terminalRegistry";

let leaseCheckInFlight: Promise<LicenseStatus | null> | null = null;
let leaseLastNetworkFailAt = 0;
import type {
  ActiveSessionSummary,
  AiChatRequest,
  AiChatResponse,
  AppMeta,
  AppSettings,
  AuthPromptEvent,
  BatchExecRequest,
  BatchExecSummary,
  BatchHostResult,
  CloudSyncResult,
  ConfigBundleExportOptions,
  ConfigBundleImportResult,
  ConnectResult,
  CreateTunnelRequest,
  CrontabJob,
  DockerContainerInfo,
  FeedbackMineResponse,
  FeedbackSubmitInput,
  FwptAccountView,
  GenerateKeyRequest,
  HostInput,
  HostKeyPromptEvent,
  HostProbeResult,
  HostProtocol,
  HostPublicView,
  KnownHostRecord,
  LicenseStatus,
  LocalFsEntry,
  LocalRootItem,
  LocalShellOption,
  McpApprovalPromptEvent,
  McpApprovalScope,
  McpAuditChainStatus,
  McpAuditEntry,
  McpServerStatus,
  McpSettings,
  QuickConnectRequest,
  RemoteSearchMatch,
  SerialPortInfo,
  ServerMetrics,
  SessionRecordingInfo,
  SftpEntry,
  Snippet,
  SshKeyInfo,
  SystemdServiceInfo,
  TransferProgressEvent,
  TunnelInfo,
} from "../types";

export interface OhosPlatformInfo {
  platform: "harmonyos";
  deviceType: string;
  launchMode: "main" | "sftp" | string;
  initialSession: string;
  clientId: string;
  dataDir: string;
  downloadDir: string;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
    __ARCSHELL_HANDLE_BACK__?: () => boolean;
    __ARCSHELL_OHOS__?: {
      startCommand?: (requestId: string, cmd: string, payloadJson: string) => string;
      invokeCommand: (cmd: string, payloadJson: string) => Promise<string> | string;
      pollEvents: () => string;
      getPlatformInfo?: () => string;
      setWindowTheme?: (theme: string) => void;
      copyText?: (text: string) => boolean;
      startReadClipboard?: (requestId: string) => string;
      openUrl?: (url: string) => boolean;
      openSftpWindow?: (sessionId: string) => boolean;
      closeWindow?: () => void;
      setCanConsumeBack?: (canConsume: boolean) => void;
      startPickFiles?: (requestId: string, optionsJson: string) => string;
      startPickSaveText?: (requestId: string, defaultName: string, content: string) => string;
      startExportLocalFile?: (
        requestId: string,
        sourcePath: string,
        defaultName: string
      ) => string;
    };
  }
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
}

export function isOhosRuntime(): boolean {
  return typeof window !== "undefined" && Boolean(window.__ARCSHELL_OHOS__);
}

export function isNativeRuntime(): boolean {
  return isTauriRuntime() || isOhosRuntime();
}

export function getOhosPlatformInfo(): OhosPlatformInfo | null {
  if (!isOhosRuntime() || !window.__ARCSHELL_OHOS__?.getPlatformInfo) {
    return null;
  }
  try {
    const raw = window.__ARCSHELL_OHOS__.getPlatformInfo();
    if (!raw) return null;
    return JSON.parse(raw) as OhosPlatformInfo;
  } catch {
    return null;
  }
}

export function isOhosTouchDevice(): boolean {
  const info = getOhosPlatformInfo();
  if (!info) return false;
  return info.deviceType === "default" || info.deviceType === "tablet" || info.deviceType === "phone";
}

interface PendingOhosRequest {
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
}

const ohosPendingCommands = new Map<string, PendingOhosRequest>();
const ohosPendingDialogs = new Map<string, PendingOhosRequest>();
let ohosReqSeq = 0;

function nextOhosReqId(prefix: string): string {
  ohosReqSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${ohosReqSeq}`;
}

function drainOhosEvents(): void {
  const raw = window.__ARCSHELL_OHOS__?.pollEvents();
  if (!raw || raw === "[]") return;
  try {
    const events = JSON.parse(raw) as Array<{ type: string; payload: unknown }>;
    for (const ev of events) {
      if (ev.type === "cmd-result") {
        const p = (ev.payload || {}) as {
          id?: string;
          ok?: boolean;
          data?: unknown;
          error?: string;
        };
        if (p.id && ohosPendingCommands.has(p.id)) {
          const pending = ohosPendingCommands.get(p.id)!;
          ohosPendingCommands.delete(p.id);
          if (p.ok) {
            pending.resolve(p.data);
          } else {
            pending.reject(new Error(p.error || "OHOS command failed"));
          }
          maybeStopOhosPump();
        }
        continue;
      }
      if (ev.type === "ohos-dialog-result") {
        const p = (ev.payload || {}) as {
          id?: string;
          ok?: boolean;
          error?: string;
        };
        if (p.id && ohosPendingDialogs.has(p.id)) {
          const pending = ohosPendingDialogs.get(p.id)!;
          ohosPendingDialogs.delete(p.id);
          if (p.ok) {
            pending.resolve(p);
          } else {
            pending.reject(new Error(p.error || "OHOS dialog failed"));
          }
          maybeStopOhosPump();
        }
        continue;
      }
      ohosEventSubscribers.get(ev.type)?.forEach((fn) => fn(ev.payload));
    }
  } catch {
    // ignore malformed poll payload
  }
}

function countOhosEventSubscribers(): number {
  let total = 0;
  ohosEventSubscribers.forEach((s) => {
    total += s.size;
  });
  return total;
}

function ensureOhosPump(): void {
  if (!ohosPollTimer && isOhosRuntime()) {
    ohosPollTimer = setInterval(drainOhosEvents, 16);
  }
}

function maybeStopOhosPump(): void {
  if (
    ohosPollTimer &&
    ohosPendingCommands.size === 0 &&
    ohosPendingDialogs.size === 0 &&
    countOhosEventSubscribers() === 0
  ) {
    clearInterval(ohosPollTimer);
    ohosPollTimer = null;
  }
}

function runOhosDialog<T>(starter: (reqId: string) => string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const reqId = nextOhosReqId("dlg");
    ohosPendingDialogs.set(reqId, {
      resolve: resolve as (data: unknown) => void,
      reject,
    });
    ensureOhosPump();
    try {
      const ackRaw = starter(reqId);
      if (ackRaw) {
        const ack = JSON.parse(ackRaw) as { ok?: boolean; error?: string };
        if (ack.ok === false) {
          ohosPendingDialogs.delete(reqId);
          maybeStopOhosPump();
          reject(new Error(ack.error || "OHOS dialog invocation failed"));
        }
      }
    } catch (err) {
      ohosPendingDialogs.delete(reqId);
      maybeStopOhosPump();
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

async function callBackend<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  if (isTauriRuntime()) {
    return invoke<T>(cmd, args);
  }
  if (isOhosRuntime() && window.__ARCSHELL_OHOS__) {
    const ohos = window.__ARCSHELL_OHOS__;
    if (typeof ohos.startCommand === "function") {
      return new Promise<T>((resolve, reject) => {
        const reqId = nextOhosReqId("cmd");
        ohosPendingCommands.set(reqId, {
          resolve: resolve as (data: unknown) => void,
          reject,
        });
        ensureOhosPump();
        try {
          const ackRaw = ohos.startCommand!(reqId, cmd, JSON.stringify(args));
          if (ackRaw) {
            const ack = JSON.parse(ackRaw) as { ok?: boolean; error?: string };
            if (ack.ok === false) {
              ohosPendingCommands.delete(reqId);
              maybeStopOhosPump();
              reject(new Error(ack.error || `OHOS command rejected: ${cmd}`));
            }
          }
        } catch (err) {
          ohosPendingCommands.delete(reqId);
          maybeStopOhosPump();
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    }
    const resStr = await ohos.invokeCommand(cmd, JSON.stringify(args));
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

export const DEFAULT_WEB_MCP_SETTINGS: McpSettings = {
  enabled: false,
  bindHost: "127.0.0.1",
  port: 17890,
  authToken: "demo-arcshell-mcp-token-8f4a9c2e",
  allowExec: true,
  allowSftpWrite: true,
  autoTrustKnownHosts: false,
  defaultPolicy: "ask",
  allowAdhocConnect: false,
  requireApprovalForHighRisk: true,
  redactOutputSecrets: true,
  hostPolicies: {},
  approvedPatterns: [],
  auditRetentionDays: 7,
};

const DEFAULT_WEB_SETTINGS: AppSettings = {
  theme: "light",
  terminalTheme: "nord-light",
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
  mcp: DEFAULT_WEB_MCP_SETTINGS,
  checkUpdates: true,
  updateChannel: "stable",
  privacyConsentAccepted: false,
  privacyConsentVersion: "",
};

const WEB_MCP_TOOL_CATALOG: Array<{ name: string; description: string }> = [
  { name: "list_hosts", description: "列出已保存的 SSH / Telnet 主机资产（脱敏）" },
  { name: "list_sessions", description: "列出当前已建立的活动 SSH 会话" },
  { name: "ssh_connect", description: "通过主机名/ID 或临时凭证发起 SSH 登录连接" },
  { name: "ssh_disconnect", description: "断开指定 SSH 会话连接" },
  { name: "ssh_exec", description: "在目标 SSH 会话上执行单条命令并获取退出码与输出" },
  { name: "ssh_exec_script", description: "通过 stdin 安全执行多行脚本或本地脚本文件" },
  { name: "list_snippets", description: "查询本地预设的运维命令片段库" },
  { name: "run_snippet", description: "代入变量并一键执行指定命令片段" },
  { name: "sftp_list_dir", description: "浏览远程服务器指定目录内容" },
  { name: "sftp_read_file", description: "读取远程服务器文本文件" },
  { name: "sftp_write_file", description: "写入或更新远程服务器文本文件" },
  { name: "sftp_upload", description: "批量上传本地文件/目录并等待传输完成" },
  { name: "sftp_download", description: "下载远程文件或目录到本地目录" },
  { name: "sftp_manage", description: "远程 mkdir / rename / chmod / delete 文件管理" },
  { name: "server_telemetry", description: "采集服务器 CPU、内存、磁盘、网络实时负载" },
];

const webMcpAuditLog: McpAuditEntry[] = [];
const webMcpAuditListeners = new Set<(entry: McpAuditEntry) => void>();

function readWebMcpSettings(): McpSettings {
  try {
    const raw = localStorage.getItem(LS_SETTINGS);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      if (parsed.mcp) return { ...DEFAULT_WEB_MCP_SETTINGS, ...parsed.mcp };
    }
  } catch {
    // ignore
  }
  return { ...DEFAULT_WEB_MCP_SETTINGS };
}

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
  ensureOhosPump();

  return () => {
    set?.delete(wrapped);
    maybeStopOhosPump();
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
        filters: [{ name: "Session File (.xsh)", extensions: ["xsh"] }],
      });
      if (!selected) return null;
      return Array.isArray(selected) ? selected : [selected];
    }
    if (isOhosRuntime() && window.__ARCSHELL_OHOS__?.startPickFiles) {
      const res = await runOhosDialog<{ paths?: string[] }>((reqId) =>
        window.__ARCSHELL_OHOS__!.startPickFiles!(
          reqId,
          JSON.stringify({ multiple: true, directory: false, extensions: ["xsh"] })
        )
      );
      return res.paths && res.paths.length > 0 ? res.paths : null;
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

  async resolveAuthPrompt(promptId: string, responses: string[] | null): Promise<void> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<void>("resolve_auth_prompt", { promptId, responses });
    }
  },

  async setAppLockPin(newPin: string | null, currentPin?: string | null): Promise<AppSettings> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<AppSettings>("set_app_lock_pin", {
        newPin: newPin || null,
        currentPin: currentPin || null,
      });
    }
    const cur = await bridge.getSettings();
    const next: AppSettings = {
      ...cur,
      appLockPinHash: newPin ? `webdemo:${btoa(newPin)}` : null,
    };
    localStorage.setItem(LS_SETTINGS, JSON.stringify(next));
    return next;
  },

  async verifyAppLockPin(pin: string): Promise<boolean> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<boolean>("verify_app_lock_pin", { pin });
    }
    const cur = await bridge.getSettings();
    if (!cur.appLockPinHash) return true;
    return cur.appLockPinHash === `webdemo:${btoa(pin)}`;
  },

  async lockVault(): Promise<boolean> {
    if (isTauriRuntime()) {
      return callBackend<boolean>("lock_vault");
    }
    return true;
  },

  async getVaultLockStatus(): Promise<boolean> {
    if (isTauriRuntime()) {
      return callBackend<boolean>("get_vault_lock_status");
    }
    return false;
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
    hostLabel?: string,
    shell?: string
  ): Promise<void> {
    if (kind === "demo") {
      demoEngine.openPane(paneId, protocol, hostLabel);
      return;
    }
    if (kind === "local") {
      return callBackend<void>("open_local_pane", { paneId, cols, rows, shell: shell || null });
    }
    return callBackend<void>("open_shell_pane", { sessionId, paneId, cols, rows });
  },

  async writeShellPane(
    kind: "ssh" | "local" | "demo",
    paneId: string,
    data: string,
    encoding?: string
  ): Promise<void> {
    if (kind === "demo") {
      demoEngine.writePane(paneId, data);
      return;
    }
    if (kind === "local") {
      return callBackend<void>("write_local_pane", { paneId, data });
    }
    return callBackend<void>("write_shell_pane", {
      paneId,
      data,
      encoding: encoding && encoding !== "utf-8" ? encoding : null,
    });
  },

  /**
   * Terminal output flow control. The UI pauses a pane while xterm.js still has a large
   * unparsed backlog and resumes it once the backlog drains; the backend stops reading
   * that pane's transport meanwhile. No-op in the browser demo.
   */
  async setPaneFlowPaused(paneId: string, paused: boolean): Promise<void> {
    if (!isTauriRuntime() && !isOhosRuntime()) return;
    try {
      await callBackend<boolean>("set_pane_flow_paused", { paneId, paused });
    } catch {
      // A backend without flow control keeps streaming; nothing else to do.
    }
  },

  async listSerialPorts(): Promise<SerialPortInfo[]> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<SerialPortInfo[]>("list_serial_ports");
    }
    return [];
  },

  async listAvailableLocalShells(): Promise<LocalShellOption[]> {
    if (isTauriRuntime()) {
      return callBackend<LocalShellOption[]>("list_available_local_shells");
    }
    return [];
  },

  async zmodemSendFile(paneId: string, localPath: string): Promise<{ fileName: string; size: number }> {
    return callBackend<{ fileName: string; size: number }>("zmodem_send_file", {
      paneId,
      localPath,
    });
  },

  async zmodemAbort(paneId: string): Promise<void> {
    if (isTauriRuntime() || isOhosRuntime()) {
      await callBackend<void>("zmodem_abort", { paneId });
    }
  },

  async zmodemSendZrinit(paneId: string): Promise<void> {
    if (isTauriRuntime() || isOhosRuntime()) {
      await callBackend<void>("zmodem_send_zrinit", { paneId });
    }
  },

  async zmodemSendZrpos(paneId: string, offset = 0): Promise<void> {
    if (isTauriRuntime()) {
      await callBackend<void>("zmodem_send_zrpos", { paneId, offset });
    }
  },

  async zmodemFinishReceive(
    paneId: string,
    dataB64: string
  ): Promise<Array<{ path: string; size: number }>> {
    return callBackend<Array<{ path: string; size: number }>>("zmodem_finish_receive", {
      paneId,
      dataB64,
    });
  },

  async startPaneRecording(
    paneId: string,
    title: string,
    cols: number,
    rows: number
  ): Promise<string | null> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<string>("start_pane_recording", { paneId, title, cols, rows });
    }
    return null;
  },

  async stopPaneRecording(paneId: string): Promise<string | null> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<string | null>("stop_pane_recording", { paneId });
    }
    return null;
  },

  async listSessionRecordings(): Promise<SessionRecordingInfo[]> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<SessionRecordingInfo[]>("list_session_recordings");
    }
    return [];
  },

  async readSessionRecording(fileName: string): Promise<string> {
    return callBackend<string>("read_session_recording", { fileName });
  },

  async deleteSessionRecording(fileName: string): Promise<void> {
    if (isTauriRuntime() || isOhosRuntime()) {
      await callBackend<void>("delete_session_recording", { fileName });
    }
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

  async execRemoteCommand(
    sessionId: string,
    command: string
  ): Promise<{ stdout: string; stderr: string; exitCode: number; rttMs: number }> {
    return callBackend<{ stdout: string; stderr: string; exitCode: number; rttMs: number }>(
      "exec_remote_command",
      { sessionId, command }
    );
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
    mode: string,
    recursive = false
  ): Promise<void> {
    if (kind === "demo" || sessionId.startsWith("demo-")) {
      demoEngine.sftpChmod(path, mode);
      return;
    }
    return callBackend<void>("sftp_chmod", { sessionId, path, mode, recursive });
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

  async sftpPauseTransfer(taskId: string): Promise<boolean> {
    if (isTauriRuntime()) {
      return callBackend<boolean>("sftp_pause_transfer", { taskId });
    }
    return false;
  },

  async sftpResumeTransfer(taskId: string): Promise<boolean> {
    if (isTauriRuntime()) {
      return callBackend<boolean>("sftp_resume_transfer", { taskId });
    }
    return false;
  },

  async localListDir(path?: string): Promise<{ path: string; entries: LocalFsEntry[] }> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<{ path: string; entries: LocalFsEntry[] }>("local_list_dir", {
        path: path ?? null,
      });
    }
    return demoEngine.localListDir(path);
  },

  async localListRoots(): Promise<LocalRootItem[]> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<LocalRootItem[]>("local_list_roots");
    }
    return demoEngine.localListRoots();
  },

  async localMkdir(path: string): Promise<void> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<void>("local_mkdir", { path });
    }
    demoEngine.localMkdir(path);
  },

  async localRename(oldPath: string, newPath: string): Promise<void> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<void>("local_rename", { oldPath, newPath });
    }
    demoEngine.localRename(oldPath, newPath);
  },

  async localDelete(path: string, isDir: boolean): Promise<void> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<void>("local_delete", { path, isDir });
    }
    demoEngine.localDelete(path);
  },

  // MCP (Model Context Protocol) control & audit APIs
  async mcpGetStatus(): Promise<McpServerStatus> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<McpServerStatus>("mcp_get_status");
    }
    const mcp = readWebMcpSettings();
    return {
      enabled: mcp.enabled,
      running: mcp.enabled,
      url: `http://${mcp.bindHost}:${mcp.port}/mcp`,
      bindHost: mcp.bindHost,
      port: mcp.port,
      authToken: mcp.authToken,
      allowExec: mcp.allowExec,
      allowSftpWrite: mcp.allowSftpWrite,
      autoTrustKnownHosts: mcp.autoTrustKnownHosts,
      toolCount: WEB_MCP_TOOL_CATALOG.length,
      lastError: null,
    };
  },

  async mcpRegenerateToken(): Promise<McpServerStatus> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<McpServerStatus>("mcp_regenerate_token");
    }
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const nextToken = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    try {
      const raw = localStorage.getItem(LS_SETTINGS);
      const cur = raw ? (JSON.parse(raw) as AppSettings) : DEFAULT_WEB_SETTINGS;
      const updated: AppSettings = {
        ...cur,
        mcp: { ...(cur.mcp || DEFAULT_WEB_MCP_SETTINGS), authToken: nextToken },
      };
      localStorage.setItem(LS_SETTINGS, JSON.stringify(updated));
    } catch {
      // ignore
    }
    return this.mcpGetStatus();
  },

  async mcpGetAuditLog(): Promise<McpAuditEntry[]> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<McpAuditEntry[]>("mcp_get_audit_log");
    }
    return [...webMcpAuditLog];
  },

  async mcpClearAuditLog(): Promise<void> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<void>("mcp_clear_audit_log");
    }
    webMcpAuditLog.length = 0;
  },

  async mcpResolveApproval(promptId: string, scope: McpApprovalScope): Promise<boolean> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<boolean>("mcp_resolve_approval", { promptId, scope });
    }
    return true;
  },

  async mcpVerifyAuditChain(): Promise<McpAuditChainStatus> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<McpAuditChainStatus>("mcp_verify_audit_chain");
    }
    return { valid: true, count: webMcpAuditLog.length, brokenIndex: null };
  },

  async mcpExportAuditCsv(): Promise<string> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<string>("mcp_export_audit_csv");
    }
    const header = "\uFEFFtimestamp_utc,client,host,tool,risk,decision,approval_scope,ok,duration_ms,summary,error,entry_hash";
    const rows = webMcpAuditLog.map((e) =>
      [
        new Date(e.timestampMs).toISOString(),
        e.clientName || "demo",
        e.hostLabel || "local",
        e.tool,
        e.riskLevel || "low",
        e.decision || "allow",
        e.approvalScope || "",
        String(e.ok),
        String(e.durationMs),
        `"${(e.summary || "").replace(/"/g, '""')}"`,
        `"${(e.error || "").replace(/"/g, '""')}"`,
        e.entryHash || "",
      ].join(",")
    );
    return [header, ...rows].join("\n") + "\n";
  },

  async mcpRemoveApprovedPattern(patternId: string): Promise<AppSettings> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<AppSettings>("mcp_remove_approved_pattern", { patternId });
    }
    const cur = await this.getSettings();
    const mcp = cur.mcp ?? DEFAULT_WEB_MCP_SETTINGS;
    return this.saveSettings({
      ...cur,
      mcp: {
        ...mcp,
        approvedPatterns: (mcp.approvedPatterns ?? []).filter((p) => p.id !== patternId),
      },
    });
  },

  async mcpListTools(): Promise<Array<{ name: string; description: string }>> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<Array<{ name: string; description: string }>>("mcp_list_tools");
    }
    return WEB_MCP_TOOL_CATALOG;
  },

  async mcpTestPing(): Promise<{ ok: boolean; toolCount: number }> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<{ ok: boolean; toolCount: number }>("mcp_test_ping");
    }
    const entry: McpAuditEntry = {
      id: `mcp-ping-${Date.now().toString(36)}`,
      timestampMs: Date.now(),
      tool: "initialize / tools/list",
      summary: "MCP 协议自检连通性 (15 tools ready)",
      ok: true,
      error: null,
      durationMs: 2,
    };
    webMcpAuditLog.push(entry);
    webMcpAuditListeners.forEach((cb) => cb(entry));
    return { ok: true, toolCount: WEB_MCP_TOOL_CATALOG.length };
  },

  async pickLocalFiles(directory = false): Promise<string[] | null> {
    if (isTauriRuntime()) {
      const selected = await openDialog({ multiple: !directory, directory });
      if (!selected) return null;
      return Array.isArray(selected) ? selected : [selected];
    }
    if (isOhosRuntime() && window.__ARCSHELL_OHOS__?.startPickFiles) {
      const res = await runOhosDialog<{ paths?: string[] }>((reqId) =>
        window.__ARCSHELL_OHOS__!.startPickFiles!(
          reqId,
          JSON.stringify({ multiple: !directory, directory })
        )
      );
      return res.paths && res.paths.length > 0 ? res.paths : null;
    }
    return null;
  },

  async pickPrivateKeyFile(): Promise<string | null> {
    if (isTauriRuntime()) {
      const selected = await openDialog({ multiple: false, directory: false });
      return typeof selected === "string" ? selected : null;
    }
    if (isOhosRuntime() && window.__ARCSHELL_OHOS__?.startPickFiles) {
      const res = await runOhosDialog<{ paths?: string[] }>((reqId) =>
        window.__ARCSHELL_OHOS__!.startPickFiles!(
          reqId,
          JSON.stringify({ multiple: false, directory: false })
        )
      );
      return res.paths && res.paths.length > 0 ? res.paths[0] : null;
    }
    return null;
  },

  async copyText(text: string): Promise<void> {
    if (isTauriRuntime()) {
      await copyClipboard(text);
    } else if (isOhosRuntime() && window.__ARCSHELL_OHOS__?.copyText) {
      const ok = window.__ARCSHELL_OHOS__.copyText(text);
      if (!ok) {
        await navigator.clipboard?.writeText(text);
      }
    } else {
      await navigator.clipboard?.writeText(text);
    }
  },

  async readText(): Promise<string> {
    if (isTauriRuntime()) {
      return (await readClipboard()) ?? "";
    }
    if (isOhosRuntime() && window.__ARCSHELL_OHOS__?.startReadClipboard) {
      try {
        const res = await runOhosDialog<{ text?: string }>((reqId) =>
          window.__ARCSHELL_OHOS__!.startReadClipboard!(reqId)
        );
        return res.text ?? "";
      } catch {
        return (await navigator.clipboard?.readText()) ?? "";
      }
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

  async saveTextWithPicker(
    defaultName: string,
    content: string,
    filters?: Array<{ name: string; extensions: string[] }>
  ): Promise<string | null> {
    if (isTauriRuntime()) {
      const picked = await bridge.pickSaveFile(defaultName, filters);
      if (!picked) return null;
      await bridge.saveTextToPath(picked, content);
      return picked;
    }
    if (isOhosRuntime() && window.__ARCSHELL_OHOS__?.startPickSaveText) {
      const res = await runOhosDialog<{ path?: string | null }>((reqId) =>
        window.__ARCSHELL_OHOS__!.startPickSaveText!(reqId, defaultName, content)
      );
      return res.path ?? null;
    }
    const saved = await bridge.saveTextToPath(defaultName, content);
    return typeof saved === "string" && saved ? saved : defaultName;
  },

  async exportLocalFileToSystem(
    sourcePath: string,
    defaultName: string
  ): Promise<string | null> {
    if (isOhosRuntime() && window.__ARCSHELL_OHOS__?.startExportLocalFile) {
      const res = await runOhosDialog<{ path?: string | null }>((reqId) =>
        window.__ARCSHELL_OHOS__!.startExportLocalFile!(reqId, sourcePath, defaultName)
      );
      return res.path ?? null;
    }
    return null;
  },

  async saveTextToPath(path: string, content: string): Promise<string | void> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<string | void>("save_text_to_path", { path, content });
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
    return filename;
  },

  // Window controls
  async showWindow(): Promise<void> {
    if (isTauriRuntime()) await getCurrentWindow().show();
  },
  async minimizeWindow(): Promise<void> {
    if (isTauriRuntime()) await getCurrentWindow().minimize();
  },
  async toggleMaximizeWindow(): Promise<void> {
    if (isTauriRuntime()) await getCurrentWindow().toggleMaximize();
  },
  async closeWindow(): Promise<void> {
    if (isTauriRuntime()) {
      await getCurrentWindow().close();
    } else if (isOhosRuntime()) {
      window.__ARCSHELL_OHOS__?.closeWindow?.();
    }
  },
  setWindowTheme(theme: string): void {
    if (isOhosRuntime()) {
      window.__ARCSHELL_OHOS__?.setWindowTheme?.(theme);
    }
  },
  setCanConsumeBack(canConsume: boolean): void {
    if (isOhosRuntime()) {
      window.__ARCSHELL_OHOS__?.setCanConsumeBack?.(canConsume);
    }
  },

  async getDataDir(): Promise<string> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<string>("get_data_dir");
    }
    return "<exe_dir>/config (Browser LocalStorage Sandbox)";
  },

  async openDataDir(): Promise<void> {
    if (isTauriRuntime()) {
      return callBackend<void>("open_data_dir");
    }
    throw new Error(translate("bridge.desktopOnly.openDataDir", getActiveLocale()));
  },

  async getAppMeta(): Promise<AppMeta> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<AppMeta>("get_app_meta");
    }
    return {
      version: APP_VERSION,
      identifier: "cn.fwpt.arcshell",
      os: "browser",
      arch: "web",
      portable: false,
      dataDir: "Browser localStorage (Demo Preview)",
      logsDir: "Browser Console",
    };
  },

  async openLogsDir(): Promise<void> {
    if (isTauriRuntime()) {
      return callBackend<void>("open_logs_dir");
    }
    throw new Error(translate("bridge.desktopOnly.openLogsDir", getActiveLocale()));
  },

  async exportDiagnosticsReport(): Promise<string> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<string>("export_diagnostics_report");
    }
    return [
      "======================================================================",
      "ArcShell 浏览器预览模式诊断报告 / Browser Preview Diagnostics Report",
      "======================================================================",
      `Generated (UTC): ${new Date().toISOString()}`,
      `App Version:     ${APP_VERSION}`,
      `User-Agent:      ${typeof navigator !== "undefined" ? navigator.userAgent : "unknown"}`,
      "Note: Desktop/HarmonyOS native builds include rolling logs and crash reports.",
    ].join("\n");
  },

  async getLicenseStatus(): Promise<LicenseStatus> {
    if (isTauriRuntime() || isOhosRuntime()) {
      const status = await callBackend<LicenseStatus>("get_license_status");
      if (status.state === "active") {
        void this.verifyLicenseLeaseIfNeeded().catch(() => {});
      }
      return status;
    }
    return {
      state: "community_noncommercial",
      edition: "community",
      commercialAllowed: false,
      licenseId: null,
      orderId: null,
      licensee: null,
      email: null,
      seats: null,
      issuedAt: null,
      expiresAt: null,
      daysRemaining: null,
      features: [],
      machineFingerprint: "AS-DEMO-WEB0-PREV-0000",
      boundToThisMachine: false,
      message: translate("bridge.license.communityMessage", getActiveLocale()),
    };
  },

  async verifyLicenseLeaseIfNeeded(options?: {
    force?: boolean;
    timeoutMs?: number;
  }): Promise<LicenseStatus | null> {
    if (!(isTauriRuntime() || isOhosRuntime())) {
      return null;
    }
    if (leaseCheckInFlight) {
      return leaseCheckInFlight;
    }
    if (
      !options?.force &&
      leaseLastNetworkFailAt > 0 &&
      Date.now() - leaseLastNetworkFailAt < LICENSE_LEASE_ERROR_BACKOFF_MS
    ) {
      return null;
    }

    const task = (async (): Promise<LicenseStatus | null> => {
      let revokedStatus: LicenseStatus | null = null;
      const outcome = await verifyOnlineLicenseLease({
        force: options?.force,
        timeoutMs: options?.timeoutMs,
        onRevoked: async () => {
          revokedStatus = await callBackend<LicenseStatus>("remove_license");
        },
      });
      if (outcome.status === "offline") {
        leaseLastNetworkFailAt = Date.now();
      } else if (outcome.status !== "skipped") {
        leaseLastNetworkFailAt = 0;
      }
      return revokedStatus;
    })();

    leaseCheckInFlight = task;
    try {
      return await task;
    } finally {
      if (leaseCheckInFlight === task) {
        leaseCheckInFlight = null;
      }
    }
  },

  async activateLicense(licenseKey: string): Promise<LicenseStatus> {
    if (isTauriRuntime() || isOhosRuntime()) {
      const trimmed = licenseKey.trim();
      let resolvedKey = trimmed;
      if (/^(AS|FWP|FWPT)-[A-Z0-9-]{8,}$/i.test(trimmed) && !trimmed.toUpperCase().startsWith("ARCSHELL-LIC-V1.")) {
        const cur = await this.getLicenseStatus().catch(() => null);
        let deviceId = (cur?.machineFingerprint || "").trim();
        if (!deviceId) {
          try {
            deviceId = localStorage.getItem("arcshell_device_id_v1") || "";
            if (!deviceId) {
              const rnd =
                typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
                  ? crypto.randomUUID().replace(/-/g, "")
                  : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 14)}`;
              deviceId = `AS-${rnd.slice(0, 16).toUpperCase()}`;
              localStorage.setItem("arcshell_device_id_v1", deviceId);
            }
          } catch {
            deviceId = `AS-${Date.now().toString(36).toUpperCase()}`;
          }
        }
        const ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : "";
        const platform = /Windows/i.test(ua)
          ? "windows"
          : /Macintosh|Mac OS/i.test(ua)
            ? "macos"
            : /Linux/i.test(ua)
              ? "linux"
              : isOhosRuntime()
                ? "harmony"
                : "desktop";
        const resp = await fetch("https://fwpt.cn/api/v1/inquiry/license/activate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            appKey: "arcshell",
            licenseCode: trimmed,
            deviceId,
            deviceName: `ArcShell (${platform})-${deviceId.slice(-6)}`,
            platform,
            appVersion: APP_VERSION,
          }),
        });
        const json = (await resp.json().catch(() => ({}))) as {
          code?: string;
          message?: string;
          data?: { signedToken?: string; licenseCode?: string };
        };
        if (!resp.ok || json.code !== "00000" || !json.data?.signedToken) {
          throw new Error(
            json.message ||
              translate("bridge.license.verifyFailed", getActiveLocale(), { status: resp.status })
          );
        }
        resolvedKey = json.data.signedToken;
        writeStoredOnlineLicense({
          licenseCode: json.data.licenseCode || trimmed,
          deviceId,
        });
      }
      return callBackend<LicenseStatus>("activate_license", { licenseKey: resolvedKey });
    }
    throw new Error(translate("bridge.license.desktopOnly", getActiveLocale()));
  },

  async removeLicense(): Promise<LicenseStatus> {
    try {
      const saved = readStoredOnlineLicense();
      if (saved) {
        if (saved.licenseCode && saved.deviceId) {
          await fetch("https://fwpt.cn/api/v1/inquiry/license/deactivate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              appKey: "arcshell",
              licenseCode: saved.licenseCode,
              deviceId: saved.deviceId,
            }),
          }).catch(() => {});
        }
        clearStoredOnlineLicense();
      }
    } catch {
      // ignore
    }
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<LicenseStatus>("remove_license");
    }
    return this.getLicenseStatus();
  },

  async listActiveSshSessions(): Promise<ActiveSessionSummary[]> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<ActiveSessionSummary[]>("list_active_ssh_sessions");
    }
    return [];
  },

  async openSftpWindow(sessionId?: string): Promise<string> {
    if (isTauriRuntime()) {
      return callBackend<string>("open_sftp_window", { sessionId: sessionId ?? null });
    }
    if (isOhosRuntime()) {
      const launched = window.__ARCSHELL_OHOS__?.openSftpWindow?.(sessionId ?? "") ?? false;
      return launched ? "sftp-ohos" : "fallback-tab";
    }
    const url = new URL(window.location.href);
    url.searchParams.set("mode", "sftp");
    if (sessionId) url.searchParams.set("session", sessionId);
    else url.searchParams.delete("session");
    window.open(url.toString(), "_blank", "noopener,noreferrer");
    return "sftp-browser";
  },

  async subscribeSftpSelectSession(cb: (sessionId: string) => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<string>("sftp-select-session", (e) => cb(e.payload));
    }
    if (isOhosRuntime()) {
      return subscribeOhosEvent<string>("sftp-select-session", (payload) => {
        cb(typeof payload === "string" ? payload : "");
      });
    }
    return () => {};
  },

  async subscribeHostsUpdated(cb: () => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen("hosts-updated", () => cb());
    }
    if (isOhosRuntime()) {
      return subscribeOhosEvent("hosts-updated", () => cb());
    }
    return () => {};
  },

  async subscribeSettingsUpdated(cb: () => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen("settings-updated", () => cb());
    }
    if (isOhosRuntime()) {
      return subscribeOhosEvent("settings-updated", () => cb());
    }
    return () => {};
  },

  async subscribeSessionsUpdated(cb: () => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen("sessions-updated", () => cb());
    }
    if (isOhosRuntime()) {
      return subscribeOhosEvent("sessions-updated", () => cb());
    }
    return () => {};
  },

  async subscribeLicenseUpdated(cb: (status: LicenseStatus) => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<LicenseStatus>("license-updated", (e) => cb(e.payload));
    }
    if (isOhosRuntime()) {
      return subscribeOhosEvent<LicenseStatus>("license-updated", (payload) => cb(payload));
    }
    return () => {};
  },

  async subscribeVaultLockChanged(cb: (locked: boolean) => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<boolean>("vault-lock-changed", (e) => cb(Boolean(e.payload)));
    }
    return () => {};
  },

  async openUrl(url: string): Promise<void> {
    const clean = url.trim();
    if (!/^https?:\/\//i.test(clean)) return;
    let target = clean;
    try {
      const parsed = new URL(clean);
      if (
        (parsed.hostname === "fwpt.cn" || parsed.hostname === "www.fwpt.cn") &&
        parsed.pathname.startsWith("/downloads/arcshell/") &&
        !parsed.pathname.endsWith("/latest.json") &&
        !parsed.pathname.endsWith("/SHA256SUMS.txt")
      ) {
        const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
        const platform = isOhosRuntime()
          ? "harmonyos"
          : /Macintosh|Mac OS X/i.test(ua)
            ? "macos"
            : /Linux/i.test(ua)
              ? "linux"
              : "windows";
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 5000);
        try {
          const resp = await fetch("https://fwpt.cn/api/v1/downloads/client-update-ticket", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-FWPT-Client-App": "arcshell",
              "X-FWPT-Client-Version": APP_VERSION,
              "X-FWPT-Client-Platform": platform,
              "X-FWPT-Client-Intent": "self-update",
            },
            body: JSON.stringify({
              app: "arcshell",
              version: APP_VERSION,
              platform,
              path: parsed.pathname,
            }),
            signal: ctrl.signal,
          });
          if (resp.ok) {
            const payload = (await resp.json()) as { data?: { download_url?: string } };
            const dl = payload?.data?.download_url;
            if (typeof dl === "string" && dl.startsWith("https://fwpt.cn/")) {
              target = dl;
            }
          }
        } finally {
          clearTimeout(timer);
        }
      }
    } catch {
      // Offline fallback to original URL
    }
    if (isTauriRuntime()) {
      await openerOpenUrl(target);
      return;
    }
    if (isOhosRuntime() && window.__ARCSHELL_OHOS__?.openUrl) {
      window.__ARCSHELL_OHOS__.openUrl(target);
      return;
    }
    window.open(target, "_blank", "noopener,noreferrer");
  },

  async exportSshConfig(opts?: {
    hostIds?: string[];
    sessionId?: string;
    includeNotes?: boolean;
  }): Promise<string> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<string>("export_ssh_config", {
        hostIds: opts?.hostIds ?? null,
        sessionId: opts?.sessionId ?? null,
        includeNotes: opts?.includeNotes ?? true,
      });
    }
    const hosts = await bridge.listHosts();
    const idMap = new Map(hosts.map((h) => [h.id, h]));
    const selected =
      opts?.hostIds && opts.hostIds.length > 0
        ? hosts.filter((h) => opts.hostIds?.includes(h.id))
        : hosts;
    const sanitizeAlias = (name: string, host: string) =>
      (name.trim() || host.trim()).replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") ||
      "arcshell-host";
    const lines = ["# Exported by ArcShell SSH Workbench\n"];
    for (const h of selected) {
      if (h.protocol === "telnet") {
        lines.push(`# Skipped Telnet session: ${h.name} (${h.host}:${h.port})\n`);
        continue;
      }
      const alias = sanitizeAlias(h.name, h.host);
      if (opts?.includeNotes !== false) {
        lines.push(`# ${h.name} [${h.group}]`);
      }
      lines.push(`Host ${alias}`);
      lines.push(`    HostName ${h.host}`);
      if (h.port !== 22) lines.push(`    Port ${h.port}`);
      if (h.username) lines.push(`    User ${h.username}`);
      if (h.privateKeyPath) {
        lines.push(`    IdentityFile ${h.privateKeyPath}`);
        lines.push(`    IdentitiesOnly yes`);
      }
      if (h.keepaliveSec > 0) lines.push(`    ServerAliveInterval ${h.keepaliveSec}`);
      if (h.jumpHostId && idMap.has(h.jumpHostId)) {
        const j = idMap.get(h.jumpHostId)!;
        lines.push(`    ProxyJump ${sanitizeAlias(j.name, j.host)}`);
      }
      lines.push("");
    }
    return lines.join("\n");
  },

  async exportXshellXsh(hostId: string): Promise<string> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<string>("export_xshell_xsh", { hostId });
    }
    const hosts = await bridge.listHosts();
    const h = hosts.find((x) => x.id === hostId);
    if (!h) throw new Error(`Host not found: ${hostId}`);
    return [
      "[SessionInfo]",
      "Version=7.0",
      "",
      "[CONNECTION]",
      `Host=${h.host}`,
      `Port=${h.port}`,
      `Protocol=${h.protocol === "telnet" ? "TELNET" : "SSH"}`,
      `Description=${(h.notes || "").replace(/\r?\n/g, " ")}`,
      `KeepAliveInterval=${h.keepaliveSec}`,
      "",
      "[CONNECTION:AUTHENTICATION]",
      `UserName=${h.username}`,
      `Method=${h.authType === "private_key" ? "Public Key" : "Password"}`,
      ...(h.privateKeyPath ? [`UserKey=${h.privateKeyPath}`] : []),
      "",
      "[TERMINAL]",
      `Type=${h.termType || "xterm-256color"}`,
      "",
    ].join("\n");
  },

  async exportConfigBundle(options: ConfigBundleExportOptions = {}): Promise<string> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<string>("export_config_bundle", { options });
    }
    const [hosts, snippets, settings, knownHosts] = await Promise.all([
      options.includeHosts !== false ? bridge.listHosts() : Promise.resolve(undefined),
      options.includeSnippets !== false ? bridge.listSnippets() : Promise.resolve(undefined),
      options.includeSettings !== false ? bridge.getSettings() : Promise.resolve(undefined),
      options.includeKnownHosts !== false ? bridge.listKnownHosts() : Promise.resolve(undefined),
    ]);
    return JSON.stringify(
      {
        format: "arcshell.config.bundle",
        version: 1,
        configVersion: 1,
        exportedAt: Math.floor(Date.now() / 1000),
        encrypted: false,
        includesSecrets: Boolean(options.includeSecrets),
        payload: { hosts, snippets, settings, knownHosts },
      },
      null,
      2
    );
  },

  async importConfigBundle(
    rawJson: string,
    passphrase?: string,
    merge = true
  ): Promise<ConfigBundleImportResult> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<ConfigBundleImportResult>("import_config_bundle", {
        rawJson,
        passphrase: passphrase || null,
        merge,
      });
    }
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (Array.isArray(parsed)) {
      const imported = await bridge.importHostsJson(rawJson, merge);
      return {
        hostsImported: imported.length,
        snippetsImported: 0,
        knownHostsImported: 0,
        settingsUpdated: false,
        merge,
      };
    }
    if (parsed.format !== "arcshell.config.bundle") {
      throw new Error("不支持的配置文件格式");
    }
    if (parsed.encrypted) {
      throw new Error("AES-256-GCM 加密备份包解密需要在桌面端运行");
    }
    const payload = (parsed.payload || {}) as {
      hosts?: HostPublicView[];
      snippets?: Snippet[];
      settings?: AppSettings;
      knownHosts?: KnownHostRecord[];
    };
    let hostsImported = 0;
    let snippetsImported = 0;
    let knownHostsImported = 0;
    let settingsUpdated = false;
    if (Array.isArray(payload.hosts)) {
      await bridge.importHostsJson(JSON.stringify(payload.hosts), merge);
      hostsImported = payload.hosts.length;
    }
    if (Array.isArray(payload.snippets)) {
      await bridge.importSnippetsJson(JSON.stringify(payload.snippets), merge);
      snippetsImported = payload.snippets.length;
    }
    if (Array.isArray(payload.knownHosts)) {
      localStorage.setItem(LS_KNOWN_HOSTS, JSON.stringify(payload.knownHosts));
      knownHostsImported = payload.knownHosts.length;
    }
    if (payload.settings) {
      await bridge.saveSettings(payload.settings);
      settingsUpdated = true;
    }
    return {
      hostsImported,
      snippetsImported,
      knownHostsImported,
      settingsUpdated,
      merge,
    };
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

  async subscribeAuthPrompt(cb: (evt: AuthPromptEvent) => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<AuthPromptEvent>("ssh-auth-prompt", (e) => cb(e.payload));
    }
    if (isOhosRuntime()) {
      return subscribeOhosEvent<AuthPromptEvent>("ssh-auth-prompt", cb);
    }
    return () => {};
  },

  async subscribeMcpApprovalPrompt(
    cb: (evt: McpApprovalPromptEvent) => void
  ): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<McpApprovalPromptEvent>("mcp-approval-prompt", (e) => cb(e.payload));
    }
    if (isOhosRuntime()) {
      return subscribeOhosEvent<McpApprovalPromptEvent>("mcp-approval-prompt", cb);
    }
    return () => {};
  },

  async subscribeMcpAudit(cb: (entry: McpAuditEntry) => void): Promise<UnlistenFn> {
    webMcpAuditListeners.add(cb);
    const offWeb = () => {
      webMcpAuditListeners.delete(cb);
    };
    if (isTauriRuntime()) {
      const offTauri = await listen<McpAuditEntry>("mcp-audit", (e) => cb(e.payload));
      return () => {
        offWeb();
        offTauri();
      };
    }
    if (isOhosRuntime()) {
      const offOhos = subscribeOhosEvent<McpAuditEntry>("mcp-audit", cb);
      return () => {
        offWeb();
        offOhos();
      };
    }
    return offWeb;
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

  async setAiApiKey(apiKey: string | null): Promise<AppSettings> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<AppSettings>("set_ai_api_key", { apiKey });
    }
    const cur = await bridge.getSettings();
    const next: AppSettings = {
      ...cur,
      ai: {
        provider: cur.ai?.provider || "deepseek",
        baseUrl: cur.ai?.baseUrl || "https://api.deepseek.com/v1",
        model: cur.ai?.model || "deepseek-chat",
        temperature: cur.ai?.temperature ?? 0.2,
        maxTokens: cur.ai?.maxTokens ?? 1200,
        redactContext: cur.ai?.redactContext ?? true,
        hasApiKey: Boolean(apiKey && apiKey.trim().length > 0),
      },
    };
    return bridge.saveSettings(next);
  },

  async aiChatStream(
    req: AiChatRequest,
    onChunk: (delta: string) => void,
    signal?: AbortSignal
  ): Promise<AiChatResponse> {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    if (isTauriRuntime()) {
      const streamId = `ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      let cancelled = false;
      const unlisten = await listen<{ streamId: string; delta: string }>(
        "ai-stream-chunk",
        (e) => {
          if (!cancelled && e.payload?.streamId === streamId && e.payload.delta) {
            onChunk(e.payload.delta);
          }
        }
      );
      let onAbort: (() => void) | null = null;
      const abortPromise = signal
        ? new Promise<never>((_, reject) => {
            onAbort = () => {
              cancelled = true;
              unlisten();
              reject(new DOMException("Aborted", "AbortError"));
            };
            if (signal.aborted) {
              onAbort();
            } else {
              signal.addEventListener("abort", onAbort, { once: true });
            }
          })
        : null;
      try {
        const reqPromise = callBackend<AiChatResponse>("ai_chat_stream", { req, streamId });
        if (abortPromise) {
          void reqPromise.catch(() => {});
          return await Promise.race([reqPromise, abortPromise]);
        }
        return await reqPromise;
      } finally {
        cancelled = true;
        if (signal && onAbort) {
          signal.removeEventListener("abort", onAbort);
        }
        unlisten();
      }
    }
    const res = await bridge.aiChat(req);
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    if (res.reply) onChunk(res.reply);
    return res;
  },

  async aiChat(req: AiChatRequest): Promise<AiChatResponse> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<AiChatResponse>("ai_chat", { req });
    }
    // Interactive Browser Demo fallback
    const started = Date.now();
    const p = req.prompt.toLowerCase();
    let reply = "";
    let commands: AiChatResponse["commands"] = [];
    if (req.mode === "explain" || p.includes("报错") || p.includes("error") || p.includes("502")) {
      reply =
        "【Demo 离线诊断】根据终端上下文，常见根因是上游服务进程未启动或监听端口拒绝连接。建议按以下顺序排查（已开启自动脱敏）：\n\n```bash\nsystemctl status nginx --no-pager\nss -tulnp | grep -E ':(80|443|8080)\\b'\ntail -n 80 /var/log/nginx/error.log\n```";
      commands = [
        { command: "systemctl status nginx --no-pager", riskLevel: "low", riskReasons: [] },
        { command: "ss -tulnp | grep -E ':(80|443|8080)\\b'", riskLevel: "low", riskReasons: [] },
        { command: "tail -n 80 /var/log/nginx/error.log", riskLevel: "low", riskReasons: [] },
      ];
    } else if (p.includes("磁盘") || p.includes("disk") || p.includes("空间")) {
      reply =
        "【Demo 助手】查看各挂载点使用率并定位前 10 大目录：\n\n```bash\ndf -hT\ndu -xh --max-depth=2 /var 2>/dev/null | sort -hr | head -n 10\n```";
      commands = [
        { command: "df -hT", riskLevel: "low", riskReasons: [] },
        {
          command: "du -xh --max-depth=2 /var 2>/dev/null | sort -hr | head -n 10",
          riskLevel: "low",
          riskReasons: [],
        },
      ];
    } else {
      reply =
        "【Demo 离线模式】桌面端将通过本地安全代理直连 DeepSeek / 通义千问 / OpenAI / 本地 Ollama，并自动脱敏终端凭据。下面是一条常用系统健康检查命令：\n\n```bash\nuptime && free -h && df -h /\n```";
      commands = [
        { command: "uptime && free -h && df -h /", riskLevel: "low", riskReasons: [] },
      ];
    }
    return {
      reply,
      model: "demo-sandbox",
      provider: "demo",
      commands,
      redactedSecretCount: 0,
      durationMs: Math.max(12, Date.now() - started),
    };
  },

  async batchExec(req: BatchExecRequest): Promise<BatchExecSummary> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<BatchExecSummary>("batch_exec", { req });
    }
    const hosts = await bridge.listHosts();
    const batchId = `demo-batch-${Date.now()}`;
    const started = Date.now();
    const results: BatchHostResult[] = req.hostIds.map((hid, idx) => {
      const h = hosts.find((x) => x.id === hid);
      return {
        batchId,
        hostId: hid,
        hostName: h?.name || hid,
        hostAddr: h ? `${h.host}:${h.port}` : "127.0.0.1:22",
        group: h?.group || "Demo",
        ok: true,
        exitCode: 0,
        stdout: `[demo ${h?.name || hid}] $ ${req.command}\nload average: 0.${12 + idx}, 0.18, 0.15 | disk /: ${38 + idx * 7}% used\n`,
        stderr: "",
        durationMs: 45 + idx * 18,
        reusedSession: idx === 0,
        error: null,
      };
    });
    return {
      batchId,
      command: req.command,
      startedAtMs: started,
      finishedAtMs: Date.now(),
      total: results.length,
      succeeded: results.length,
      failed: 0,
      results,
    };
  },

  async subscribeBatchProgress(cb: (evt: BatchHostResult) => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<BatchHostResult>("batch-exec-progress", (e) => cb(e.payload));
    }
    if (isOhosRuntime()) {
      return subscribeOhosEvent<BatchHostResult>("batch-exec-progress", cb);
    }
    return () => {};
  },

  async probeHostsTcp(hostIds?: string[], timeoutMs = 2000): Promise<HostProbeResult[]> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<HostProbeResult[]>("probe_hosts_tcp", {
        hostIds: hostIds && hostIds.length > 0 ? hostIds : null,
        timeoutMs,
      });
    }
    const hosts = await bridge.listHosts();
    const targets =
      hostIds && hostIds.length > 0 ? hosts.filter((h) => hostIds.includes(h.id)) : hosts;
    return targets.map((h, i) => ({
      hostId: h.id,
      reachable: i % 5 !== 4,
      rttMs: i % 5 !== 4 ? 12 + i * 9 : null,
      error: i % 5 === 4 ? "timeout (demo)" : null,
    }));
  },

  async importCompetitorHosts(format: string, content: string): Promise<HostPublicView[]> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<HostPublicView[]>("import_competitor_hosts", { format, content });
    }
    // Lightweight CSV/JSON fallback in browser demo
    const lines = content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
    const imported: HostPublicView[] = [];
    for (const line of lines.slice(1)) {
      const cols = line.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
      if (cols.length >= 2 && cols[1]) {
        const saved = await bridge.upsertHost({
          name: cols[0] || cols[1],
          group: cols[4] || `${format.toUpperCase()} Import`,
          host: cols[1],
          port: Number(cols[2]) || 22,
          username: cols[3] || "root",
          authType: "password",
        });
        imported.push(saved);
      }
    }
    return imported;
  },

  async listDockerContainers(kind: "ssh" | "local" | "demo", sessionId: string): Promise<DockerContainerInfo[]> {
    if (kind === "ssh" && (isTauriRuntime() || isOhosRuntime())) {
      return callBackend<DockerContainerInfo[]>("list_docker_containers", { sessionId });
    }
    return [
      {
        id: "7f4a21c8e901",
        name: "arcshell-gateway",
        image: "nginx:1.27-alpine",
        status: "Up 14 days (healthy)",
        state: "running",
        ports: "0.0.0.0:80->80/tcp, 0.0.0.0:443->443/tcp",
        cpuPercent: "0.84%",
        memUsage: "38.2MiB / 16GiB",
      },
      {
        id: "3b9e01aa4420",
        name: "redis-cache",
        image: "redis:7.4-alpine",
        status: "Up 14 days",
        state: "running",
        ports: "127.0.0.1:6379->6379/tcp",
        cpuPercent: "0.42%",
        memUsage: "112MiB / 16GiB",
      },
      {
        id: "a1c922fe8011",
        name: "worker-cron",
        image: "python:3.12-slim",
        status: "Exited (0) 2 hours ago",
        state: "exited",
        ports: "",
        cpuPercent: "-",
        memUsage: "-",
      },
    ];
  },

  async dockerContainerAction(
    kind: "ssh" | "local" | "demo",
    sessionId: string,
    containerId: string,
    action: "start" | "stop" | "restart" | "pause" | "unpause"
  ): Promise<string> {
    if (kind === "ssh" && (isTauriRuntime() || isOhosRuntime())) {
      return callBackend<string>("docker_container_action", { sessionId, containerId, action });
    }
    return `[demo] docker ${action} ${containerId} OK`;
  },

  async listSystemdServices(kind: "ssh" | "local" | "demo", sessionId: string): Promise<SystemdServiceInfo[]> {
    if (kind === "ssh" && (isTauriRuntime() || isOhosRuntime())) {
      return callBackend<SystemdServiceInfo[]>("list_systemd_services", { sessionId });
    }
    return [
      {
        unit: "nginx.service",
        loadState: "loaded",
        activeState: "active",
        subState: "running",
        description: "A high performance web server and a reverse proxy server",
      },
      {
        unit: "docker.service",
        loadState: "loaded",
        activeState: "active",
        subState: "running",
        description: "Docker Application Container Engine",
      },
      {
        unit: "sshd.service",
        loadState: "loaded",
        activeState: "active",
        subState: "running",
        description: "OpenBSD Secure Shell server",
      },
      {
        unit: "backup-sync.service",
        loadState: "loaded",
        activeState: "failed",
        subState: "failed",
        description: "Nightly Offsite Backup Job",
      },
    ];
  },

  async systemdServiceAction(
    kind: "ssh" | "local" | "demo",
    sessionId: string,
    unit: string,
    action: "start" | "stop" | "restart" | "reload"
  ): Promise<string> {
    if (kind === "ssh" && (isTauriRuntime() || isOhosRuntime())) {
      return callBackend<string>("systemd_service_action", { sessionId, unit, action });
    }
    return `[demo] systemctl ${action} ${unit} OK`;
  },

  async sftpSearchRemote(
    kind: "ssh" | "local" | "demo",
    sessionId: string,
    baseDir: string,
    query: string,
    searchContent: boolean,
    maxResults = 100
  ): Promise<RemoteSearchMatch[]> {
    if (kind === "ssh" && (isTauriRuntime() || isOhosRuntime())) {
      return callBackend<RemoteSearchMatch[]>("sftp_search_remote", {
        sessionId,
        baseDir,
        query,
        searchContent,
        maxResults,
      });
    }
    const q = query.trim().toLowerCase();
    const demoMatches: RemoteSearchMatch[] = [
      {
        path: `${baseDir.replace(/\/$/, "") || ""}/nginx.conf`,
        lineNumber: searchContent ? 18 : null,
        preview: searchContent ? `proxy_pass http://127.0.0.1:8080; # matches ${query}` : "",
        isDir: false,
      },
      {
        path: `${baseDir.replace(/\/$/, "") || ""}/docker-compose.yml`,
        lineNumber: searchContent ? 12 : null,
        preview: searchContent ? `image: nginx:1.27-alpine` : "",
        isDir: false,
      },
    ];
    return demoMatches.filter(
      (m) => !q || m.path.toLowerCase().includes(q) || m.preview.toLowerCase().includes(q)
    );
  },

  async listCrontabJobs(kind: "ssh" | "local" | "demo", sessionId: string): Promise<CrontabJob[]> {
    if (kind === "ssh" && (isTauriRuntime() || isOhosRuntime())) {
      return callBackend<CrontabJob[]>("list_crontab_jobs", { sessionId });
    }
    return [
      {
        id: "demo-cron-0",
        schedule: "0 3 * * *",
        command: "/opt/scripts/mysql-backup.sh >> /var/log/backup.log 2>&1",
        comment: "每日凌晨 03:00 数据库全量备份",
        enabled: true,
      },
      {
        id: "demo-cron-1",
        schedule: "*/5 * * * *",
        command: "/usr/local/bin/health-check.sh",
        comment: "每 5 分钟服务健康探活",
        enabled: true,
      },
      {
        id: "demo-cron-2",
        schedule: "0 4 * * 0",
        command: "docker image prune -af",
        comment: "每周日清理悬空容器镜像（已暂停）",
        enabled: false,
      },
    ];
  },

  async saveCrontabJobs(
    kind: "ssh" | "local" | "demo",
    sessionId: string,
    jobs: CrontabJob[]
  ): Promise<CrontabJob[]> {
    if (kind === "ssh" && (isTauriRuntime() || isOhosRuntime())) {
      return callBackend<CrontabJob[]>("save_crontab_jobs", { sessionId, jobs });
    }
    return jobs;
  },

  async setCloudSyncSecrets(
    password?: string | null,
    passphrase?: string | null
  ): Promise<AppSettings> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<AppSettings>("set_cloud_sync_secrets", {
        password: password ?? null,
        passphrase: passphrase ?? null,
      });
    }
    const cur = await bridge.getSettings();
    const prev = cur.cloudSync ?? {
      enabled: false,
      provider: "webdav",
      endpointUrl: "",
      username: "",
      remoteFileName: "arcshell-vault-e2ee.json",
      syncSecrets: true,
      syncSettings: true,
    };
    const next: AppSettings = {
      ...cur,
      cloudSync: {
        ...prev,
        hasPassword:
          password !== undefined && password !== null
            ? password !== "__CLEAR__" && password.trim().length > 0
            : prev.hasPassword,
        hasPassphrase:
          passphrase !== undefined && passphrase !== null
            ? passphrase !== "__CLEAR__" && passphrase.trim().length > 0
            : prev.hasPassphrase,
      },
    };
    return bridge.saveSettings(next);
  },

  async cloudSyncTest(): Promise<CloudSyncResult> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<CloudSyncResult>("cloud_sync_test");
    }
    return {
      action: "test",
      ok: true,
      revision: 1,
      hostsCount: (await bridge.listHosts()).length,
      snippetsCount: (await bridge.listSnippets()).length,
      knownHostsCount: (await bridge.listKnownHosts()).length,
      remoteUrl: "https://dav.example.com/ArcShell/arcshell-vault-e2ee.json",
      timestampSec: Math.floor(Date.now() / 1000),
      message: "【Demo 模式】桌面/鸿蒙端将通过本地安全代理直连 WebDAV 并端到端加密同步",
    };
  },

  async cloudSyncPush(): Promise<CloudSyncResult> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<CloudSyncResult>("cloud_sync_push");
    }
    const hosts = await bridge.listHosts();
    const snippets = await bridge.listSnippets();
    return {
      action: "push",
      ok: true,
      revision: 1,
      hostsCount: hosts.length,
      snippetsCount: snippets.length,
      knownHostsCount: 0,
      remoteUrl: "https://dav.example.com/ArcShell/arcshell-vault-e2ee.json",
      timestampSec: Math.floor(Date.now() / 1000),
      message: `【Demo 模拟推送】已端到端加密打包 ${hosts.length} 主机 / ${snippets.length} 片段`,
    };
  },

  async cloudSyncPull(merge = true): Promise<CloudSyncResult> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<CloudSyncResult>("cloud_sync_pull", { merge });
    }
    const hosts = await bridge.listHosts();
    return {
      action: "pull",
      ok: true,
      revision: 1,
      hostsCount: hosts.length,
      snippetsCount: 0,
      knownHostsCount: 0,
      remoteUrl: "https://dav.example.com/ArcShell/arcshell-vault-e2ee.json",
      timestampSec: Math.floor(Date.now() / 1000),
      message: `【Demo 模拟拉取】已解密${merge ? "合并" : "恢复"}云端密库`,
    };
  },

  async getFwptAccount(): Promise<FwptAccountView> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<FwptAccountView>("get_fwpt_account");
    }
    return { loggedIn: false, sub: "", name: "", email: "", role: "" };
  },

  async loginFwptAccount(account: string, password: string): Promise<FwptAccountView> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<FwptAccountView>("login_fwpt_account", { account, password });
    }
    throw new Error("请在桌面客户端或鸿蒙客户端登录 FWPT 通行证账号");
  },

  async registerFwptAccount(
    username: string,
    password: string,
    email: string
  ): Promise<FwptAccountView> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<FwptAccountView>("register_fwpt_account", { username, password, email });
    }
    throw new Error("请在桌面客户端或鸿蒙客户端注册 FWPT 通行证账号");
  },

  async logoutFwptAccount(): Promise<void> {
    if (isTauriRuntime() || isOhosRuntime()) {
      await callBackend<void>("logout_fwpt_account");
    }
  },

  async deleteFwptAccount(password: string): Promise<string> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<string>("delete_fwpt_account", { password });
    }
    throw new Error("请在桌面客户端或官网个人中心执行注销账号");
  },

  async submitAppFeedback(input: FeedbackSubmitInput): Promise<{ data?: { ticket_no?: string } }> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<{ data?: { ticket_no?: string } }>("submit_app_feedback", { input });
    }
    throw new Error("请先登录 FWPT 账号后再提交意见反馈");
  },

  async listMyFeedbacks(): Promise<FeedbackMineResponse> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<FeedbackMineResponse>("list_my_feedbacks");
    }
    return { items: [], unread_count: 0 };
  },

  async markFeedbackRead(feedbackId: number | null, all = false): Promise<void> {
    if (isTauriRuntime() || isOhosRuntime()) {
      await callBackend<void>("mark_feedback_read", { feedbackId, all });
    }
  },

  async getInitialLocale(): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    try {
      return await callBackend<string | null>("get_initial_locale");
    } catch {
      return null;
    }
  },
};
