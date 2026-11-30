import { create } from "zustand";
import { toast } from "sonner";
import { bridge } from "../lib/bridge";
import { disposePaneTerminal } from "../lib/terminalRegistry";
import type {
  AppSettings,
  CreateTunnelRequest,
  HostInput,
  HostKeyPromptEvent,
  HostPublicView,
  KnownHostRecord,
  LocalFsEntry,
  PaneNode,
  QuickConnectRequest,
  ServerMetrics,
  SessionKind,
  SessionMeta,
  Snippet,
  SplitDirection,
  TabItem,
  TransferProgressEvent,
  TunnelInfo,
} from "../types";

export type SidebarView = "hosts" | "sftp" | "dual_sftp" | "tunnels";

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function collectLeafPanes(node: PaneNode): Array<Extract<PaneNode, { type: "leaf" }>> {
  if (node.type === "leaf") return [node];
  return [...collectLeafPanes(node.first), ...collectLeafPanes(node.second)];
}

function splitNodeById(
  node: PaneNode,
  targetPaneId: string,
  direction: SplitDirection,
  newLeaf: Extract<PaneNode, { type: "leaf" }>
): PaneNode {
  if (node.type === "leaf") {
    if (node.paneId !== targetPaneId) return node;
    return {
      type: "split",
      id: uid("split"),
      direction,
      ratio: 0.5,
      first: node,
      second: newLeaf,
    };
  }
  return {
    ...node,
    first: splitNodeById(node.first, targetPaneId, direction, newLeaf),
    second: splitNodeById(node.second, targetPaneId, direction, newLeaf),
  };
}

function removeNodeById(node: PaneNode, targetPaneId: string): PaneNode | null {
  if (node.type === "leaf") {
    return node.paneId === targetPaneId ? null : node;
  }
  const first = removeNodeById(node.first, targetPaneId);
  const second = removeNodeById(node.second, targetPaneId);
  if (!first && !second) return null;
  if (!first) return second;
  if (!second) return first;
  return { ...node, first, second };
}

function updateRatioById(node: PaneNode, splitId: string, ratio: number): PaneNode {
  if (node.type === "leaf") return node;
  if (node.id === splitId) {
    return { ...node, ratio: Math.max(0.18, Math.min(0.82, ratio)) };
  }
  return {
    ...node,
    first: updateRatioById(node.first, splitId, ratio),
    second: updateRatioById(node.second, splitId, ratio),
  };
}

function updateLeafStatus(
  node: PaneNode,
  paneId: string,
  status: "connected" | "connecting" | "disconnected"
): PaneNode {
  if (node.type === "leaf") {
    return node.paneId === paneId ? { ...node, status } : node;
  }
  return {
    ...node,
    first: updateLeafStatus(node.first, paneId, status),
    second: updateLeafStatus(node.second, paneId, status),
  };
}

function updateLeafReconnect(
  node: PaneNode,
  paneId: string,
  patch: {
    sessionId?: string;
    status: "connected" | "connecting" | "disconnected";
    bumpNonce?: boolean;
  }
): PaneNode {
  if (node.type === "leaf") {
    if (node.paneId !== paneId) return node;
    return {
      ...node,
      sessionId: patch.sessionId ?? node.sessionId,
      status: patch.status,
      reconnectNonce: patch.bumpNonce ? (node.reconnectNonce ?? 0) + 1 : node.reconnectNonce,
    };
  }
  return {
    ...node,
    first: updateLeafReconnect(node.first, paneId, patch),
    second: updateLeafReconnect(node.second, paneId, patch),
  };
}

interface EditorState {
  sessionId: string;
  kind: SessionKind;
  path: string;
  content: string;
}

interface ChmodState {
  sessionId: string;
  kind: SessionKind;
  path: string;
  octal: string;
}

interface AppState {
  initialized: boolean;
  hosts: HostPublicView[];
  snippets: Snippet[];
  settings: AppSettings;

  sessions: Record<string, SessionMeta>;
  tabs: TabItem[];
  activeTabId: string | null;

  sidebarView: SidebarView;
  sidebarWidth: number;
  snippetsOpen: boolean;
  telemetryExpanded: boolean;

  telemetryHistory: Record<string, ServerMetrics[]>;
  latestTelemetry: Record<string, ServerMetrics>;
  transfers: TransferProgressEvent[];
  transferDrawerOpen: boolean;
  tunnels: TunnelInfo[];
  knownHosts: KnownHostRecord[];

  localDirPath: string;
  localEntries: LocalFsEntry[];
  sftpRefreshTick: number;
  sftpTargetPathBySession: Record<string, string>;

  // Modals & prompts
  hostModalOpen: boolean;
  editingHost: HostPublicView | null;
  commandPaletteOpen: boolean;
  settingsOpen: boolean;
  editorState: EditorState | null;
  chmodState: ChmodState | null;
  hostKeyPrompt: HostKeyPromptEvent | null;
  snippetModalOpen: boolean;
  editingSnippet: Snippet | null;
  snippetVarPrompt: { snippet: Snippet; broadcast: boolean } | null;

  // Actions
  bootstrap: () => Promise<void>;
  setSidebarView: (v: SidebarView) => void;
  setSidebarWidth: (w: number) => void;
  toggleSnippets: () => void;
  toggleTelemetry: () => void;
  setTransferDrawerOpen: (open: boolean) => void;

  // Hosts & Settings
  saveHost: (input: HostInput) => Promise<void>;
  removeHost: (hostId: string) => Promise<void>;
  importSshConfig: () => Promise<void>;
  updateSettings: (partial: Partial<AppSettings>) => Promise<void>;
  cycleUiTheme: () => Promise<void>;

  // Snippets
  saveSnippet: (snippet: Snippet) => Promise<void>;
  removeSnippet: (id: string) => Promise<void>;
  exportSnippetsJson: () => Promise<string>;
  importSnippetsJson: (jsonStr: string, merge?: boolean) => Promise<number>;
  sendCommandToActive: (command: string, autoEnter: boolean, broadcast?: boolean) => Promise<void>;

  // Known Hosts
  loadKnownHosts: () => Promise<void>;
  removeKnownHost: (host: string, port: number) => Promise<void>;

  // Tunnels
  refreshTunnels: (sessionId?: string | null) => Promise<void>;
  createTunnel: (req: CreateTunnelRequest) => Promise<TunnelInfo | null>;
  stopTunnel: (tunnelId: string) => Promise<void>;
  upsertTunnelUpdate: (info: TunnelInfo) => void;

  // Connections & Tabs & Panes
  connectSavedHost: (host: HostPublicView) => Promise<void>;
  quickConnect: (req: QuickConnectRequest) => Promise<void>;
  openDemoSession: () => void;
  openLocalSession: () => void;
  reconnectPane: (tabId: string, paneId: string) => Promise<void>;
  setActiveTab: (tabId: string) => void;
  setActivePane: (tabId: string, paneId: string) => void;
  splitActivePane: (direction: SplitDirection, targetPaneId?: string) => void;
  updateSplitRatio: (tabId: string, splitId: string, ratio: number) => void;
  toggleMaximizePane: (tabId: string, paneId: string) => void;
  toggleBroadcastMode: (tabId: string) => void;
  closePane: (tabId: string, paneId: string) => Promise<void>;
  closeTab: (tabId: string) => Promise<void>;
  markPaneClosed: (paneId: string) => void;

  // Telemetry & Transfers & Local FS
  pushTelemetry: (sessionId: string, metrics: ServerMetrics) => void;
  pushTransferEvent: (evt: TransferProgressEvent) => void;
  cancelTransfer: (taskId: string) => Promise<void>;
  clearCompletedTransfers: () => void;
  loadLocalDir: (path?: string) => Promise<void>;
  bumpSftpRefresh: () => void;
  setSftpTargetPath: (sessionId: string, path: string) => void;

  // Modal controls
  openHostModal: (host?: HostPublicView | null) => void;
  closeHostModal: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setEditorState: (s: EditorState | null) => void;
  setChmodState: (s: ChmodState | null) => void;
  setHostKeyPrompt: (evt: HostKeyPromptEvent | null) => void;
  openSnippetModal: (snippet?: Snippet | null) => void;
  closeSnippetModal: () => void;
  setSnippetVarPrompt: (v: { snippet: Snippet; broadcast: boolean } | null) => void;
}

const DEFAULT_SETTINGS: AppSettings = {
  theme: "obsidian",
  terminalTheme: "arc-obsidian",
  fontFamily: '"JetBrains Mono", "Cascadia Code", "Fira Code", Consolas, monospace',
  fontSize: 13,
  lineHeight: 1.32,
  cursorStyle: "bar",
  telemetryIntervalMs: 2000,
  defaultDownloadDir: "",
  sftpShowHidden: false,
  autoFollowCwd: true,
  autoAcceptUnknownHostKey: false,
  rightClickPaste: false,
};

export const useAppStore = create<AppState>((set, get) => ({
  initialized: false,
  hosts: [],
  snippets: [],
  settings: DEFAULT_SETTINGS,

  sessions: {},
  tabs: [],
  activeTabId: null,

  sidebarView: "hosts",
  sidebarWidth: 292,
  snippetsOpen: true,
  telemetryExpanded: false,

  telemetryHistory: {},
  latestTelemetry: {},
  transfers: [],
  transferDrawerOpen: false,
  tunnels: [],
  knownHosts: [],

  localDirPath: "",
  localEntries: [],
  sftpRefreshTick: 0,
  sftpTargetPathBySession: {},

  hostModalOpen: false,
  editingHost: null,
  commandPaletteOpen: false,
  settingsOpen: false,
  editorState: null,
  chmodState: null,
  hostKeyPrompt: null,
  snippetModalOpen: false,
  editingSnippet: null,
  snippetVarPrompt: null,

  bootstrap: async () => {
    try {
      const [hosts, snippets, fetchedSettings, knownHosts, tunnels] = await Promise.all([
        bridge.listHosts(),
        bridge.listSnippets(),
        bridge.getSettings(),
        bridge.listKnownHosts().catch(() => []),
        bridge.listTunnels(null).catch(() => []),
      ]);
      const settings: AppSettings = { ...DEFAULT_SETTINGS, ...fetchedSettings };
      document.documentElement.setAttribute("data-theme", settings.theme || "obsidian");
      set({ initialized: true, hosts, snippets, settings, knownHosts, tunnels });
      await get().loadLocalDir(settings.defaultDownloadDir || undefined);
    } catch (err) {
      toast.error(`初始化失败: ${String(err)}`);
      set({ initialized: true });
    }
  },

  setSidebarView: (v) => set({ sidebarView: v }),
  setSidebarWidth: (w) => set({ sidebarWidth: Math.max(220, Math.min(520, w)) }),
  toggleSnippets: () => set((s) => ({ snippetsOpen: !s.snippetsOpen })),
  toggleTelemetry: () => set((s) => ({ telemetryExpanded: !s.telemetryExpanded })),
  setTransferDrawerOpen: (open) => set({ transferDrawerOpen: open }),

  saveHost: async (input) => {
    const saved = await bridge.upsertHost(input);
    set((s) => {
      const exists = s.hosts.some((h) => h.id === saved.id);
      return {
        hosts: exists ? s.hosts.map((h) => (h.id === saved.id ? saved : h)) : [...s.hosts, saved],
        hostModalOpen: false,
        editingHost: null,
      };
    });
    toast.success(`已保存主机 ${saved.name}`);
  },

  removeHost: async (hostId) => {
    await bridge.deleteHost(hostId);
    set((s) => ({ hosts: s.hosts.filter((h) => h.id !== hostId) }));
    toast.success("已删除主机配置");
  },

  importSshConfig: async () => {
    try {
      const imported = await bridge.importSshConfig();
      const hosts = await bridge.listHosts();
      set({ hosts });
      toast.success(imported.length > 0 ? `成功导入 ${imported.length} 个 SSH 主机` : "未在 ~/.ssh/config 中发现新主机");
    } catch (err) {
      toast.error(`导入失败: ${String(err)}`);
    }
  },

  updateSettings: async (partial) => {
    const merged = { ...get().settings, ...partial };
    document.documentElement.setAttribute("data-theme", merged.theme);
    const saved = await bridge.saveSettings(merged);
    set({ settings: saved });
  },

  cycleUiTheme: async () => {
    const order: Array<AppSettings["theme"]> = ["obsidian", "amber", "light"];
    const cur = get().settings.theme;
    const next = order[(order.indexOf(cur) + 1) % order.length];
    await get().updateSettings({ theme: next });
  },

  saveSnippet: async (snippet) => {
    const saved = await bridge.upsertSnippet(snippet);
    set((s) => {
      const exists = s.snippets.some((x) => x.id === saved.id);
      return {
        snippets: exists
          ? s.snippets.map((x) => (x.id === saved.id ? saved : x))
          : [...s.snippets, saved],
        snippetModalOpen: false,
        editingSnippet: null,
      };
    });
    toast.success(`片段「${saved.title}」已保存`);
  },

  removeSnippet: async (id) => {
    await bridge.deleteSnippet(id);
    set((s) => ({ snippets: s.snippets.filter((x) => x.id !== id) }));
    toast.success("命令片段已删除");
  },

  exportSnippetsJson: async () => {
    return bridge.exportSnippetsJson();
  },

  importSnippetsJson: async (jsonStr, merge = true) => {
    const prevCount = get().snippets.length;
    const updated = await bridge.importSnippetsJson(jsonStr, merge);
    set({ snippets: updated });
    const diff = updated.length - prevCount;
    toast.success(
      merge
        ? `已导入并合并命令片段 (当前共 ${updated.length} 条${diff > 0 ? `，新增 ${diff} 条` : ""})`
        : `已导入替换命令片段 (共 ${updated.length} 条)`
    );
    return updated.length;
  },

  loadKnownHosts: async () => {
    const knownHosts = await bridge.listKnownHosts();
    set({ knownHosts });
  },

  removeKnownHost: async (host, port) => {
    await bridge.removeKnownHost(host, port);
    set((s) => ({
      knownHosts: s.knownHosts.filter((k) => !(k.host === host && k.port === port)),
    }));
    toast.success(`已吊销主机密钥 ${host}:${port}`);
  },

  refreshTunnels: async (sessionId = null) => {
    try {
      const tunnels = await bridge.listTunnels(sessionId);
      if (sessionId) {
        set((s) => ({
          tunnels: [
            ...s.tunnels.filter((t) => t.sessionId !== sessionId),
            ...tunnels,
          ],
        }));
      } else {
        set({ tunnels });
      }
    } catch {
      // ignore
    }
  },

  createTunnel: async (req) => {
    try {
      const info = await bridge.createTunnel(req);
      get().upsertTunnelUpdate(info);
      toast.success(`已启动本地端口转发 ${info.localHost}:${info.localPort} → ${info.remoteHost}:${info.remotePort}`);
      return info;
    } catch (err) {
      toast.error(`创建端口转发失败: ${String(err)}`);
      return null;
    }
  },

  stopTunnel: async (tunnelId) => {
    try {
      await bridge.stopTunnel(tunnelId);
      set((s) => ({
        tunnels: s.tunnels.map((t) =>
          t.id === tunnelId ? { ...t, status: "stopped", activeConnections: 0 } : t
        ),
      }));
      toast.success("端口转发已停止");
    } catch (err) {
      toast.error(`停止转发失败: ${String(err)}`);
    }
  },

  upsertTunnelUpdate: (info) =>
    set((s) => {
      const idx = s.tunnels.findIndex((t) => t.id === info.id);
      if (idx >= 0) {
        return { tunnels: s.tunnels.map((t, i) => (i === idx ? info : t)) };
      }
      return { tunnels: [info, ...s.tunnels] };
    }),

  sendCommandToActive: async (command, autoEnter, forceBroadcast = false) => {
    const { tabs, activeTabId } = get();
    const tab = tabs.find((t) => t.id === activeTabId);
    if (!tab) {
      toast.error("请先打开或连接一个终端会话");
      return;
    }
    const payload = autoEnter ? `${command}\r` : command;
    const targets =
      forceBroadcast || tab.broadcastMode
        ? collectLeafPanes(tab.root)
        : collectLeafPanes(tab.root).filter((p) => p.paneId === tab.activePaneId);

    for (const p of targets) {
      await bridge.writeShellPane(p.kind, p.paneId, payload);
    }
  },

  connectSavedHost: async (host) => {
    if (host.id === "demo-host-template") {
      get().openDemoSession();
      return;
    }
    const toastId = toast.loading(`正在连接 ${host.username}@${host.host}:${host.port}...`);
    try {
      const res = await bridge.connectHost(host.id);
      const paneId = uid("pane");
      const tabId = uid("tab");
      const sessionMeta: SessionMeta = {
        sessionId: res.sessionId,
        kind: "ssh",
        label: host.name,
        hostLabel: `${host.username}@${host.host}:${host.port}`,
        hostId: host.id,
        colorTag: host.colorTag || "#38BDF8",
        homeDir: res.homeDir || "/",
        status: "connected",
      };
      const leaf: Extract<PaneNode, { type: "leaf" }> = {
        type: "leaf",
        paneId,
        sessionId: res.sessionId,
        kind: "ssh",
        title: `${host.name} · #1`,
        status: "connected",
      };
      const tab: TabItem = {
        id: tabId,
        title: host.name,
        colorTag: host.colorTag || "#38BDF8",
        kind: "ssh",
        primarySessionId: res.sessionId,
        root: leaf,
        activePaneId: paneId,
        maximizedPaneId: null,
        broadcastMode: false,
      };
      set((s) => ({
        sessions: { ...s.sessions, [res.sessionId]: sessionMeta },
        tabs: [...s.tabs, tab],
        activeTabId: tabId,
        sidebarView: "sftp",
      }));
      toast.success(`已连接 ${host.name}`, { id: toastId });
    } catch (err) {
      toast.error(`连接失败: ${String(err)}`, { id: toastId });
    }
  },

  quickConnect: async (req) => {
    const label = `${req.username}@${req.host}`;
    const toastId = toast.loading(`正在连接 ${label}:${req.port}...`);
    try {
      const res = await bridge.quickConnect(req);
      const paneId = uid("pane");
      const tabId = uid("tab");
      const sessionMeta: SessionMeta = {
        sessionId: res.sessionId,
        kind: "ssh",
        label,
        hostLabel: `${label}:${req.port}`,
        quickConnectReq: req,
        colorTag: "#38BDF8",
        homeDir: res.homeDir || "/",
        status: "connected",
      };
      const leaf: Extract<PaneNode, { type: "leaf" }> = {
        type: "leaf",
        paneId,
        sessionId: res.sessionId,
        kind: "ssh",
        title: `${label} · #1`,
        status: "connected",
      };
      const tab: TabItem = {
        id: tabId,
        title: label,
        colorTag: "#38BDF8",
        kind: "ssh",
        primarySessionId: res.sessionId,
        root: leaf,
        activePaneId: paneId,
        maximizedPaneId: null,
        broadcastMode: false,
      };
      set((s) => ({
        sessions: { ...s.sessions, [res.sessionId]: sessionMeta },
        tabs: [...s.tabs, tab],
        activeTabId: tabId,
        sidebarView: "sftp",
      }));
      toast.success(`已连接 ${label}`, { id: toastId });
    } catch (err) {
      toast.error(`连接失败: ${String(err)}`, { id: toastId });
    }
  },

  openDemoSession: () => {
    const sessionId = uid("demo");
    const paneId = uid("pane");
    const tabId = uid("tab");
    const sessionMeta: SessionMeta = {
      sessionId,
      kind: "demo",
      label: "demo-prod-01",
      hostLabel: "ops@demo-prod-01.arcshell.io:22",
      colorTag: "#10B981",
      homeDir: "/var/www/arcshell",
      status: "connected",
    };
    const leaf: Extract<PaneNode, { type: "leaf" }> = {
      type: "leaf",
      paneId,
      sessionId,
      kind: "demo",
      title: "ops@demo-prod-01 · #1",
      status: "connected",
    };
    const tab: TabItem = {
      id: tabId,
      title: "Demo Prod 01",
      colorTag: "#10B981",
      kind: "demo",
      primarySessionId: sessionId,
      root: leaf,
      activePaneId: paneId,
      maximizedPaneId: null,
      broadcastMode: false,
    };
    set((s) => ({
      sessions: { ...s.sessions, [sessionId]: sessionMeta },
      tabs: [...s.tabs, tab],
      activeTabId: tabId,
      sidebarView: "sftp",
    }));
    toast.success("已启动交互式演示服务器 (SFTP + 监控 + 终端就绪)");
  },

  openLocalSession: () => {
    const sessionId = uid("local");
    const paneId = uid("pane");
    const tabId = uid("tab");
    const sessionMeta: SessionMeta = {
      sessionId,
      kind: "local",
      label: "Local Shell",
      hostLabel: "localhost",
      colorTag: "#A78BFA",
      homeDir: get().localDirPath || "~",
      status: "connected",
    };
    const leaf: Extract<PaneNode, { type: "leaf" }> = {
      type: "leaf",
      paneId,
      sessionId,
      kind: "local",
      title: "Local · #1",
      status: "connected",
    };
    const tab: TabItem = {
      id: tabId,
      title: "Local Shell",
      colorTag: "#A78BFA",
      kind: "local",
      primarySessionId: sessionId,
      root: leaf,
      activePaneId: paneId,
      maximizedPaneId: null,
      broadcastMode: false,
    };
    set((s) => ({
      sessions: { ...s.sessions, [sessionId]: sessionMeta },
      tabs: [...s.tabs, tab],
      activeTabId: tabId,
    }));
  },

  setActiveTab: (tabId) => set({ activeTabId: tabId }),

  setActivePane: (tabId, paneId) =>
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, activePaneId: paneId } : t)),
    })),

  splitActivePane: (direction, targetPaneId) => {
    const { tabs, activeTabId, sessions } = get();
    const tab = tabs.find((t) => t.id === activeTabId);
    if (!tab) return;
    const targetId = targetPaneId || tab.activePaneId;
    const leaves = collectLeafPanes(tab.root);
    const source = leaves.find((l) => l.paneId === targetId) || leaves[0];
    if (!source) return;

    const meta = sessions[source.sessionId];
    const newPaneId = uid("pane");
    const count = leaves.length + 1;
    const newLeaf: Extract<PaneNode, { type: "leaf" }> = {
      type: "leaf",
      paneId: newPaneId,
      sessionId: source.sessionId,
      kind: source.kind,
      title: `${meta?.label || tab.title} · #${count}`,
      status: "connected",
    };

    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tab.id
          ? {
              ...t,
              root: splitNodeById(t.root, source.paneId, direction, newLeaf),
              activePaneId: newPaneId,
              maximizedPaneId: null,
            }
          : t
      ),
    }));
  },

  updateSplitRatio: (tabId, splitId, ratio) =>
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tabId ? { ...t, root: updateRatioById(t.root, splitId, ratio) } : t
      ),
    })),

  toggleMaximizePane: (tabId, paneId) =>
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tabId
          ? { ...t, maximizedPaneId: t.maximizedPaneId === paneId ? null : paneId }
          : t
      ),
    })),

  toggleBroadcastMode: (tabId) =>
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tabId ? { ...t, broadcastMode: !t.broadcastMode } : t
      ),
    })),

  reconnectPane: async (tabId, paneId) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab) return;
    const target = collectLeafPanes(tab.root).find((l) => l.paneId === paneId);
    if (!target) return;

    if (target.kind === "demo") {
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                root: updateLeafReconnect(t.root, paneId, {
                  status: "connected",
                  bumpNonce: true,
                }),
              }
            : t
        ),
        sessions: s.sessions[target.sessionId]
          ? {
              ...s.sessions,
              [target.sessionId]: { ...s.sessions[target.sessionId], status: "connected" },
            }
          : s.sessions,
      }));
      toast.success("演示终端已重新连接");
      return;
    }

    if (target.kind === "local") {
      await bridge.closeShellPane("local", paneId).catch(() => {});
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                root: updateLeafReconnect(t.root, paneId, {
                  status: "connected",
                  bumpNonce: true,
                }),
              }
            : t
        ),
      }));
      toast.success("本地终端已重新连接");
      return;
    }

    // SSH reconnect
    const oldSessionId = target.sessionId;
    const oldMeta = get().sessions[oldSessionId];
    if (!oldMeta) {
      toast.error("找不到会话连接信息，请从左侧主机列表重新连接");
      return;
    }

    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tabId
          ? {
              ...t,
              root: updateLeafReconnect(t.root, paneId, { status: "connecting" }),
            }
          : t
      ),
    }));

    const toastId = toast.loading(`正在重连 ${oldMeta.hostLabel}...`);
    try {
      await bridge.closeShellPane("ssh", paneId).catch(() => {});

      let res;
      if (oldMeta.hostId) {
        res = await bridge.connectHost(oldMeta.hostId);
      } else if (oldMeta.quickConnectReq) {
        res = await bridge.quickConnect(oldMeta.quickConnectReq);
      } else {
        throw new Error("缺少主机连接凭证信息，请重新发起连接");
      }

      const newSessionMeta: SessionMeta = {
        ...oldMeta,
        sessionId: res.sessionId,
        homeDir: res.homeDir || oldMeta.homeDir,
        status: "connected",
      };

      const oldStillUsed = get().tabs.some(
        (t) =>
          t.id !== tabId &&
          collectLeafPanes(t.root).some((p) => p.paneId !== paneId && p.sessionId === oldSessionId)
      );
      if (!oldStillUsed && oldSessionId !== res.sessionId) {
        await bridge.disconnectSession(oldSessionId).catch(() => {});
      }

      set((s) => {
        const nextSessions = { ...s.sessions, [res.sessionId]: newSessionMeta };
        if (!oldStillUsed && oldSessionId !== res.sessionId) {
          delete nextSessions[oldSessionId];
        }
        return {
          sessions: nextSessions,
          tabs: s.tabs.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  primarySessionId:
                    t.primarySessionId === oldSessionId ? res.sessionId : t.primarySessionId,
                  root: updateLeafReconnect(t.root, paneId, {
                    sessionId: res.sessionId,
                    status: "connected",
                    bumpNonce: true,
                  }),
                }
              : t
          ),
        };
      });
      toast.success(`已重新连接 ${oldMeta.label}`, { id: toastId });
    } catch (err) {
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                root: updateLeafReconnect(t.root, paneId, { status: "disconnected" }),
              }
            : t
        ),
      }));
      toast.error(`重连失败: ${String(err)}`, { id: toastId });
    }
  },

  closePane: async (tabId, paneId) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab) return;
    const leaves = collectLeafPanes(tab.root);
    const target = leaves.find((l) => l.paneId === paneId);
    if (leaves.length <= 1) {
      await get().closeTab(tabId);
      return;
    }

    disposePaneTerminal(paneId);
    if (target) {
      await bridge.closeShellPane(target.kind, target.paneId).catch(() => {});
    }

    const nextRoot = removeNodeById(tab.root, paneId);
    if (!nextRoot) {
      await get().closeTab(tabId);
      return;
    }
    const nextLeaves = collectLeafPanes(nextRoot);
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tabId
          ? {
              ...t,
              root: nextRoot,
              activePaneId:
                t.activePaneId === paneId ? nextLeaves[0]?.paneId ?? "" : t.activePaneId,
              maximizedPaneId: t.maximizedPaneId === paneId ? null : t.maximizedPaneId,
            }
          : t
      ),
    }));
  },

  closeTab: async (tabId) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab) return;
    const leaves = collectLeafPanes(tab.root);
    const uniqueSessions = new Set(leaves.map((l) => l.sessionId));
    for (const l of leaves) {
      disposePaneTerminal(l.paneId);
      await bridge.closeShellPane(l.kind, l.paneId).catch(() => {});
    }

    const closedSessions: string[] = [];
    for (const sid of uniqueSessions) {
      // Only disconnect if no other tab references this sessionId
      const usedElsewhere = get().tabs.some(
        (other) =>
          other.id !== tabId && collectLeafPanes(other.root).some((p) => p.sessionId === sid)
      );
      if (!usedElsewhere) {
        closedSessions.push(sid);
        await bridge.disconnectSession(sid).catch(() => {});
      }
    }

    set((s) => {
      const remaining = s.tabs.filter((t) => t.id !== tabId);
      const nextActive =
        s.activeTabId === tabId ? remaining[remaining.length - 1]?.id ?? null : s.activeTabId;

      if (closedSessions.length === 0) {
        return { tabs: remaining, activeTabId: nextActive };
      }

      const nextSessions = { ...s.sessions };
      const nextTelemetryHistory = { ...s.telemetryHistory };
      const nextLatestTelemetry = { ...s.latestTelemetry };
      const nextSftpPaths = { ...s.sftpTargetPathBySession };
      const closedSet = new Set(closedSessions);

      for (const sid of closedSessions) {
        delete nextSessions[sid];
        delete nextTelemetryHistory[sid];
        delete nextLatestTelemetry[sid];
        delete nextSftpPaths[sid];
      }

      return {
        tabs: remaining,
        activeTabId: nextActive,
        sessions: nextSessions,
        telemetryHistory: nextTelemetryHistory,
        latestTelemetry: nextLatestTelemetry,
        sftpTargetPathBySession: nextSftpPaths,
        tunnels: s.tunnels.filter((t) => !closedSet.has(t.sessionId)),
      };
    });
  },

  markPaneClosed: (paneId) =>
    set((s) => {
      const nextTabs = s.tabs.map((t) => ({
        ...t,
        root: updateLeafStatus(t.root, paneId, "disconnected"),
      }));
      const nextSessions = { ...s.sessions };
      for (const sid of Object.keys(nextSessions)) {
        const panes = nextTabs.flatMap((t) => collectLeafPanes(t.root)).filter((p) => p.sessionId === sid);
        if (panes.length > 0 && panes.every((p) => p.status === "disconnected")) {
          nextSessions[sid] = { ...nextSessions[sid], status: "disconnected" };
        }
      }
      return { tabs: nextTabs, sessions: nextSessions };
    }),

  pushTelemetry: (sessionId, metrics) =>
    set((s) => {
      const prev = s.telemetryHistory[sessionId] ?? [];
      const nextHist = [...prev.slice(-59), metrics];
      return {
        telemetryHistory: { ...s.telemetryHistory, [sessionId]: nextHist },
        latestTelemetry: { ...s.latestTelemetry, [sessionId]: metrics },
      };
    }),

  pushTransferEvent: (evt) =>
    set((s) => {
      const idx = s.transfers.findIndex((t) => t.taskId === evt.taskId);
      const next =
        idx >= 0
          ? s.transfers.map((t, i) => (i === idx ? evt : t))
          : [evt, ...s.transfers].slice(0, 60);
      const shouldRefresh = evt.status === "completed" && evt.direction === "upload";
      return {
        transfers: next,
        transferDrawerOpen: evt.status === "running" ? true : s.transferDrawerOpen,
        sftpRefreshTick: shouldRefresh ? s.sftpRefreshTick + 1 : s.sftpRefreshTick,
      };
    }),

  cancelTransfer: async (taskId) => {
    try {
      await bridge.sftpCancelTransfer(taskId);
    } catch (err) {
      toast.error(`取消传输失败: ${String(err)}`);
    }
  },

  clearCompletedTransfers: () =>
    set((s) => ({
      transfers: s.transfers.filter((t) => t.status === "running" || t.status === "queued"),
    })),

  loadLocalDir: async (path) => {
    try {
      const res = await bridge.localListDir(path);
      set({ localDirPath: res.path, localEntries: res.entries });
    } catch {
      // ignore if browser fallback
    }
  },

  bumpSftpRefresh: () => set((s) => ({ sftpRefreshTick: s.sftpRefreshTick + 1 })),

  setSftpTargetPath: (sessionId, path) =>
    set((s) => ({
      sftpTargetPathBySession: { ...s.sftpTargetPathBySession, [sessionId]: path },
    })),

  openHostModal: (host = null) => set({ hostModalOpen: true, editingHost: host }),
  closeHostModal: () => set({ hostModalOpen: false, editingHost: null }),
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  setSettingsOpen: (open) => set({ settingsOpen: open }),
  setEditorState: (s) => set({ editorState: s }),
  setChmodState: (s) => set({ chmodState: s }),
  setHostKeyPrompt: (evt) => set({ hostKeyPrompt: evt }),
  openSnippetModal: (snippet = null) =>
    set({ snippetModalOpen: true, editingSnippet: snippet }),
  closeSnippetModal: () => set({ snippetModalOpen: false, editingSnippet: null }),
  setSnippetVarPrompt: (v) => set({ snippetVarPrompt: v }),
}));
