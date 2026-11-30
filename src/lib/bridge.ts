import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { writeText as copyClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { demoEngine, WEB_DEFAULT_HOSTS, WEB_DEFAULT_SNIPPETS } from "./demoEngine";
import type {
  AppSettings,
  ConnectResult,
  HostInput,
  HostKeyPromptEvent,
  HostPublicView,
  LocalFsEntry,
  QuickConnectRequest,
  ServerMetrics,
  SftpEntry,
  Snippet,
  TransferProgressEvent,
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
  autoAcceptUnknownHostKey: true,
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
    if (sessionId.startsWith("demo-") || sessionId.startsWith("local-")) return;
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<void>("disconnect_session", { sessionId });
    }
  },

  async openShellPane(
    kind: "ssh" | "local" | "demo",
    sessionId: string,
    paneId: string,
    cols: number,
    rows: number
  ): Promise<void> {
    if (kind === "demo") {
      demoEngine.openPane(paneId);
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
    if (kind === "demo") return;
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
      for (const lp of localPaths) {
        const name = lp.split(/[/\\]/).pop() || "upload.txt";
        const cleanRemote = `${remoteDir.replace(/\/+$/, "")}/${name}`;
        demoEngine.simulateTransfer(sessionId, "upload", name, lp, cleanRemote);
      }
      return [];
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
      demoEngine.simulateTransfer(
        sessionId,
        "download",
        name,
        `${localDir}/${name}`,
        remotePath,
        isDir ? 4_200_000 : 1_280_000
      );
      return [];
    }
    return callBackend<string[]>("sftp_download", { sessionId, remotePath, localDir, isDir });
  },

  async sftpCancelTransfer(taskId: string): Promise<void> {
    if (isTauriRuntime() || isOhosRuntime()) {
      return callBackend<void>("sftp_cancel_transfer", { taskId });
    }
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
    cb: (payload: { paneId: string; data: number[] }) => void
  ): Promise<UnlistenFn> {
    const offDemo = demoEngine.onTerminalData(cb);
    if (isTauriRuntime()) {
      const offTauri = await listen<{ paneId: string; data: number[] }>("terminal-data", (e) =>
        cb(e.payload)
      );
      return () => {
        offDemo();
        offTauri();
      };
    }
    if (isOhosRuntime()) {
      const offOhos = subscribeOhosEvent("terminal-data", cb);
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
