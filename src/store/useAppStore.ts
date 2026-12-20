import { create } from "zustand";
import { toast } from "sonner";
import { bridge, DEFAULT_WEB_MCP_SETTINGS } from "../lib/bridge";
import { DEFAULT_HIGHLIGHT_RULES } from "../lib/highlightEngine";
import { disposePaneTerminal } from "../lib/terminalRegistry";
import type {
  AppSettings,
  AuthPromptEvent,
  ConfigBundleExportOptions,
  ConfigBundleImportResult,
  CreateTunnelRequest,
  HostInput,
  HostKeyPromptEvent,
  HostProbeResult,
  HostProtocol,
  HostPublicView,
  KnownHostRecord,
  LocalFsEntry,
  LocalRootItem,
  McpApprovalPromptEvent,
  McpAuditEntry,
  McpServerStatus,
  PaneNode,
  PendingMultilinePaste,
  QuickConnectRequest,
  ServerMetrics,
  SessionKind,
  SessionMeta,
  Snippet,
  SplitDirection,
  TabItem,
  TransferProgressEvent,
  TunnelInfo,
  SftpLogEntry,
  WorkspaceProfile,
} from "../types";

const LS_CMD_HISTORY = "arcshell_cmd_history_v1";
const MAX_CMD_HISTORY = 200;
const autoReconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
const autoReconnectAttempts = new Map<string, number>();

function clearAutoReconnect(paneId: string, resetAttempts = true): void {
  const timer = autoReconnectTimers.get(paneId);
  if (timer) {
    clearTimeout(timer);
    autoReconnectTimers.delete(paneId);
  }
  if (resetAttempts) {
    autoReconnectAttempts.delete(paneId);
  }
}

function loadCommandHistory(): string[] {
  try {
    const raw = localStorage.getItem(LS_CMD_HISTORY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string").slice(0, MAX_CMD_HISTORY)
      : [];
  } catch {
    return [];
  }
}

function saveCommandHistory(items: string[]): void {
  try {
    localStorage.setItem(LS_CMD_HISTORY, JSON.stringify(items.slice(0, MAX_CMD_HISTORY)));
  } catch {
    // ignore storage quota errors
  }
}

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
  aiOpen: boolean;
  aiDraft: { prompt?: string; context?: string; mode?: "chat" | "generate" | "explain"; nonce: number } | null;
  batchModalOpen: boolean;
  batchPreselectedHostIds: string[] | null;
  composeDraft: { text: string; nonce: number } | null;
  hostProbes: Record<string, HostProbeResult>;
  probingHosts: boolean;
  telemetryExpanded: boolean;

  telemetryHistory: Record<string, ServerMetrics[]>;
  latestTelemetry: Record<string, ServerMetrics>;
  transfers: TransferProgressEvent[];
  transferDrawerOpen: boolean;
  tunnels: TunnelInfo[];
  knownHosts: KnownHostRecord[];

  localDirPath: string;
  localEntries: LocalFsEntry[];
  localRoots: LocalRootItem[];
  sftpLogs: SftpLogEntry[];
  sftpRefreshTick: number;
  sftpTargetPathBySession: Record<string, string>;

  // MCP (Model Context Protocol) state
  mcpStatus: McpServerStatus | null;
  mcpAuditLogs: McpAuditEntry[];
  settingsInitialTab: "general" | "highlight" | "security" | "backup" | "sync" | "mcp";
  zenMode: boolean;

  // Workbench UX states
  commandHistory: string[];
  lockedPanes: Record<string, boolean>;
  connectingHostIds: Record<string, boolean>;
  pendingMultilinePaste: PendingMultilinePaste | null;

  // Modals & prompts
  hostModalOpen: boolean;
  editingHost: HostPublicView | null;
  commandPaletteOpen: boolean;
  settingsOpen: boolean;
  shortcutsOpen: boolean;
  aboutOpen: boolean;
  aboutExpandLicense: boolean;
  feedbackModalOpen: boolean;
  feedbackUnreadCount: number;
  replayModalOpen: boolean;
  keyManagerOpen: boolean;
  editorState: EditorState | null;
  chmodState: ChmodState | null;
  hostKeyPrompt: HostKeyPromptEvent | null;
  hostKeyQueue: HostKeyPromptEvent[];
  authPrompt: AuthPromptEvent | null;
  authPromptQueue: AuthPromptEvent[];
  appLocked: boolean;
  mcpApprovalPrompt: McpApprovalPromptEvent | null;
  mcpApprovalQueue: McpApprovalPromptEvent[];
  snippetModalOpen: boolean;
  editingSnippet: Snippet | null;
  snippetVarPrompt: { snippet: Snippet; scope: "pane" | "tab" | "all" } | null;

  // Actions
  bootstrap: () => Promise<void>;
  setSidebarView: (v: SidebarView) => void;
  setSidebarWidth: (w: number) => void;
  toggleSnippets: () => void;
  toggleAi: () => void;
  setAiOpen: (open: boolean) => void;
  openAiWithDraft: (draft: { prompt?: string; context?: string; mode?: "chat" | "generate" | "explain" }) => void;
  clearAiDraft: () => void;
  setBatchModalOpen: (open: boolean, preselectedHostIds?: string[] | null) => void;
  markTabBell: (tabId: string) => void;
  pushComposeDraft: (text: string) => void;
  clearComposeDraft: () => void;
  probeAllHosts: (hostIds?: string[]) => Promise<void>;
  importCompetitorHosts: (format: string, content: string) => Promise<void>;
  toggleSftpBookmark: (hostKey: string, remotePath: string) => Promise<void>;
  saveAiApiKey: (apiKey: string | null) => Promise<void>;
  saveCloudSyncSecrets: (password?: string | null, passphrase?: string | null) => Promise<void>;
  saveCurrentWorkspace: (name: string, description?: string) => Promise<void>;
  launchWorkspace: (workspaceId: string) => Promise<void>;
  deleteWorkspace: (workspaceId: string) => Promise<void>;
  toggleZenMode: () => void;
  toggleTelemetry: () => void;
  setTransferDrawerOpen: (open: boolean) => void;

  // Hosts & Settings
  saveHost: (input: HostInput) => Promise<void>;
  removeHost: (hostId: string) => Promise<void>;
  refreshHostsFromBackend: () => Promise<void>;
  refreshSettingsFromBackend: () => Promise<void>;
  cloneHost: (host: HostPublicView) => Promise<void>;
  connectHostGroup: (groupName: string) => Promise<void>;
  importSshConfig: () => Promise<void>;
  importXshellSessions: (paths: string[]) => Promise<void>;
  importXshellFilesBrowser: (files: File[]) => Promise<void>;
  exportHostsJson: (includeSecrets?: boolean) => Promise<string>;
  importHostsJson: (jsonStr: string, merge?: boolean) => Promise<number>;
  updateSettings: (partial: Partial<AppSettings>) => Promise<void>;
  cycleUiTheme: () => Promise<void>;

  // Snippets & Command Execution
  saveSnippet: (snippet: Snippet) => Promise<void>;
  removeSnippet: (id: string) => Promise<void>;
  exportSnippetsJson: () => Promise<string>;
  importSnippetsJson: (jsonStr: string, merge?: boolean) => Promise<number>;
  sendCommandToScope: (
    cmd: string,
    scope: "pane" | "tab" | "all",
    autoEnter: boolean
  ) => Promise<void>;
  sendCommandToActive: (command: string, autoEnter: boolean, broadcast?: boolean) => Promise<void>;
  clearCommandHistory: () => void;
  togglePaneLock: (paneId?: string) => void;
  setPendingMultilinePaste: (p: PendingMultilinePaste | null) => void;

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
  openDemoSession: (opts?: { protocol?: HostProtocol; title?: string; hostLabel?: string }) => void;
  openLocalSession: (shellId?: string, shellLabel?: string) => void;
  reconnectPane: (tabId: string, paneId: string, fromAutoReconnect?: boolean) => Promise<void>;
  setActiveTab: (tabId: string) => void;
  setActivePane: (tabId: string, paneId: string) => void;
  splitActivePane: (direction: SplitDirection, targetPaneId?: string) => void;
  updateSplitRatio: (tabId: string, splitId: string, ratio: number) => void;
  toggleMaximizePane: (tabId: string, paneId: string) => void;
  toggleBroadcastMode: (tabId: string) => void;
  duplicateTab: (tabId: string) => Promise<void>;
  renameTab: (tabId: string, title: string) => void;
  closeOtherTabs: (tabId: string) => Promise<void>;
  closeTabsToRight: (tabId: string) => Promise<void>;
  closeAllTabs: () => Promise<void>;
  closePane: (tabId: string, paneId: string) => Promise<void>;
  closeTab: (tabId: string) => Promise<void>;
  markPaneClosed: (paneId: string) => void;

  // Telemetry & Transfers & Local FS & SFTP & MCP
  pushTelemetry: (sessionId: string, metrics: ServerMetrics) => void;
  pushTransferEvent: (evt: TransferProgressEvent) => void;
  /** Applies a batch of progress events in a single store update (one render per batch). */
  pushTransferEvents: (evts: TransferProgressEvent[]) => void;
  cancelTransfer: (taskId: string) => Promise<void>;
  pauseTransfer: (taskId: string) => Promise<void>;
  resumeTransfer: (taskId: string) => Promise<void>;
  clearCompletedTransfers: () => void;
  loadLocalDir: (path?: string) => Promise<void>;
  loadLocalRoots: () => Promise<void>;
  pushSftpLog: (entry: Omit<SftpLogEntry, "id" | "timestampMs">) => void;
  clearSftpLogs: () => void;
  openSftpTab: (sessionId?: string) => void;
  openSftpWindow: (sessionId?: string) => Promise<void>;
  syncActiveBackendSessions: () => Promise<void>;
  switchSftpTabSession: (tabId: string, sessionId: string) => void;
  openTerminalForSession: (sessionId: string) => void;
  exportSshConfig: (opts?: { hostIds?: string[]; sessionId?: string; includeNotes?: boolean }) => Promise<string>;
  exportXshellXsh: (hostId: string) => Promise<string>;
  exportConfigBundle: (opts?: ConfigBundleExportOptions) => Promise<string>;
  importConfigBundle: (
    rawJson: string,
    passphrase?: string,
    merge?: boolean
  ) => Promise<ConfigBundleImportResult>;
  bumpSftpRefresh: () => void;
  setSftpTargetPath: (sessionId: string, path: string) => void;
  refreshMcpState: () => Promise<void>;
  pushMcpAudit: (entry: McpAuditEntry) => void;
  clearMcpAuditLogs: () => Promise<void>;
  regenerateMcpToken: () => Promise<void>;
  removeMcpApprovedPattern: (patternId: string) => Promise<void>;
  openSettingsTab: (tab: "general" | "highlight" | "security" | "backup" | "sync" | "mcp") => void;

  // Modal controls
  openHostModal: (host?: HostPublicView | null) => void;
  closeHostModal: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  setAboutOpen: (open: boolean, opts?: { expandLicense?: boolean }) => void;
  setFeedbackModalOpen: (open: boolean) => void;
  setFeedbackUnreadCount: (count: number) => void;
  setReplayModalOpen: (open: boolean) => void;
  setKeyManagerOpen: (open: boolean) => void;
  setEditorState: (s: EditorState | null) => void;
  setChmodState: (s: ChmodState | null) => void;
  setHostKeyPrompt: (evt: HostKeyPromptEvent | null) => void;
  enqueueHostKeyPrompt: (evt: HostKeyPromptEvent) => void;
  shiftHostKeyPrompt: (promptId?: string) => void;
  enqueueAuthPrompt: (evt: AuthPromptEvent) => void;
  shiftAuthPrompt: (promptId?: string) => void;
  setAppLocked: (locked: boolean) => void;
  enqueueMcpApprovalPrompt: (evt: McpApprovalPromptEvent) => void;
  shiftMcpApprovalPrompt: (promptId?: string) => void;
  openSnippetModal: (snippet?: Snippet | null) => void;
  closeSnippetModal: () => void;
  setSnippetVarPrompt: (v: { snippet: Snippet; scope: "pane" | "tab" | "all" } | null) => void;
}

const THEME_CACHE_KEY = "arcshell.theme";
const inflightHostConnects = new Set<string>();

function readCachedThemePreference(): AppSettings["theme"] {
  try {
    const saved =
      typeof localStorage !== "undefined" ? localStorage.getItem(THEME_CACHE_KEY) : null;
    if (saved === "light" || saved === "obsidian" || saved === "amber") {
      return saved;
    }
  } catch {
    // ignore storage access issues
  }
  return "light";
}

function applyAndCacheTheme(theme: AppSettings["theme"]): void {
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.setAttribute("data-theme", theme);
    document.documentElement.style.colorScheme = theme === "light" ? "light" : "dark";
    document.documentElement.style.backgroundColor =
      theme === "obsidian" ? "#0B0E16" : theme === "amber" ? "#07080B" : "#FAF8FF";
  }
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(THEME_CACHE_KEY, theme);
    }
  } catch {
    // ignore storage access issues
  }
  bridge.setWindowTheme(theme);
}

const DEFAULT_SETTINGS: AppSettings = {
  theme: readCachedThemePreference(),
  terminalTheme: "nord-light",
  fontFamily: '"JetBrains Mono", "Cascadia Code", "Fira Code", Consolas, monospace',
  fontSize: 13,
  lineHeight: 1.32,
  cursorStyle: "bar",
  telemetryIntervalMs: 2000,
  terminalScrollback: 10000,
  defaultDownloadDir: "",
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
  alertCpuThreshold: 85,
  alertMemThreshold: 90,
  alertDiskThreshold: 90,
  bellNotificationEnabled: true,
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
  aiOpen: false,
  aiDraft: null,
  batchModalOpen: false,
  batchPreselectedHostIds: null,
  composeDraft: null,
  hostProbes: {},
  probingHosts: false,
  telemetryExpanded: false,

  telemetryHistory: {},
  latestTelemetry: {},
  transfers: [],
  transferDrawerOpen: false,
  tunnels: [],
  knownHosts: [],

  localDirPath: "",
  localEntries: [],
  localRoots: [],
  sftpLogs: [],
  sftpRefreshTick: 0,
  sftpTargetPathBySession: {},

  mcpStatus: null,
  mcpAuditLogs: [],
  settingsInitialTab: "general",
  zenMode: false,

  commandHistory: loadCommandHistory(),
  lockedPanes: {},
  connectingHostIds: {},
  pendingMultilinePaste: null,

  hostModalOpen: false,
  editingHost: null,
  commandPaletteOpen: false,
  settingsOpen: false,
  shortcutsOpen: false,
  aboutOpen: false,
  aboutExpandLicense: false,
  feedbackModalOpen: false,
  feedbackUnreadCount: 0,
  replayModalOpen: false,
  keyManagerOpen: false,
  editorState: null,
  chmodState: null,
  hostKeyPrompt: null,
  hostKeyQueue: [],
  authPrompt: null,
  authPromptQueue: [],
  appLocked: false,
  mcpApprovalPrompt: null,
  mcpApprovalQueue: [],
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
      const settings: AppSettings = {
        ...DEFAULT_SETTINGS,
        ...fetchedSettings,
        mcp: {
          ...DEFAULT_WEB_MCP_SETTINGS,
          ...(fetchedSettings.mcp ?? {}),
        },
        highlightRules:
          Array.isArray(fetchedSettings.highlightRules) && fetchedSettings.highlightRules.length > 0
            ? fetchedSettings.highlightRules
            : DEFAULT_HIGHLIGHT_RULES,
      };
      const theme = settings.theme || "light";
      applyAndCacheTheme(theme);
      set({ initialized: true, hosts, snippets, settings, knownHosts, tunnels });
      await Promise.all([
        get().loadLocalDir(settings.defaultDownloadDir || undefined),
        get().loadLocalRoots(),
        get().refreshMcpState(),
      ]);
    } catch (err) {
      toast.error(`初始化失败: ${String(err)}`);
      set({ initialized: true });
    }
  },

  setSidebarView: (v) => set({ sidebarView: v }),
  setSidebarWidth: (w) => set({ sidebarWidth: Math.max(220, Math.min(520, w)) }),
  toggleSnippets: () =>
    set((s) => ({ snippetsOpen: !s.snippetsOpen, aiOpen: s.snippetsOpen ? s.aiOpen : false })),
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

  refreshHostsFromBackend: async () => {
    try {
      const hosts = await bridge.listHosts();
      set({ hosts });
    } catch {
      // ignore transient cross-window sync error
    }
  },

  refreshSettingsFromBackend: async () => {
    try {
      const fetched = await bridge.getSettings();
      const merged: AppSettings = {
        ...DEFAULT_SETTINGS,
        ...fetched,
        mcp: {
          ...DEFAULT_WEB_MCP_SETTINGS,
          ...(fetched.mcp ?? {}),
        },
        highlightRules:
          Array.isArray(fetched.highlightRules) && fetched.highlightRules.length > 0
            ? fetched.highlightRules
            : DEFAULT_HIGHLIGHT_RULES,
      };
      const theme = merged.theme || "light";
      applyAndCacheTheme(theme);
      set({ settings: merged });
      await get().refreshMcpState();
    } catch {
      // ignore transient cross-window sync error
    }
  },

  cloneHost: async (host) => {
    const saved = await bridge.upsertHost({
      name: `${host.name} (副本)`,
      group: host.group,
      host: host.host,
      port: host.port,
      username: host.username,
      authType: host.authType,
      privateKeyPath: host.privateKeyPath ?? undefined,
      jumpHostId: host.jumpHostId ?? undefined,
      colorTag: host.colorTag,
      tags: host.tags,
      keepaliveSec: host.keepaliveSec,
      notes: host.notes ?? undefined,
      protocol: host.protocol ?? "ssh",
      proxyUrl: host.proxyUrl ?? undefined,
      startupCommand: host.startupCommand ?? undefined,
      termType: host.termType ?? undefined,
      encoding: host.encoding ?? undefined,
      legacyCompat: Boolean(host.legacyCompat),
      forwardAgent: Boolean(host.forwardAgent),
      serialBaud: host.serialBaud ?? undefined,
      serialDataBits: host.serialDataBits ?? undefined,
      serialParity: host.serialParity ?? undefined,
      serialStopBits: host.serialStopBits ?? undefined,
      serialFlowControl: host.serialFlowControl ?? undefined,
      autoTunnels: host.autoTunnels ?? [],
      loginTriggers: (host.loginTriggers ?? []).map((t) => ({
        ...t,
        id: "",
      })),
    });
    set((s) => ({ hosts: [...s.hosts, saved] }));
    toast.success(`已克隆主机「${saved.name}」`);
  },

  connectHostGroup: async (groupName) => {
    const targets = get().hosts.filter((h) => (h.group || "Default") === groupName);
    if (targets.length === 0) {
      toast.info(`分组「${groupName}」暂无主机`);
      return;
    }
    toast.info(`正在批量连接分组「${groupName}」(${targets.length} 台)...`);
    for (const h of targets) {
      await get().connectSavedHost(h);
    }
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

  importXshellSessions: async (paths) => {
    if (paths.length === 0) return;
    try {
      const imported = await bridge.importXshellSessions(paths);
      const hosts = await bridge.listHosts();
      set({ hosts });
      toast.success(
        imported.length > 0
          ? `成功导入 ${imported.length} 个 .xsh 会话`
          : "未解析到有效的 .xsh 会话"
      );
    } catch (err) {
      toast.error(`.xsh 导入失败: ${String(err)}`);
    }
  },

  importXshellFilesBrowser: async (files) => {
    if (files.length === 0) return;
    try {
      const imported = await bridge.importXshellFilesBrowser(files);
      const hosts = await bridge.listHosts();
      set({ hosts });
      toast.success(
        imported.length > 0
          ? `成功导入 ${imported.length} 个 .xsh 会话`
          : "未解析到有效的 .xsh 会话"
      );
    } catch (err) {
      toast.error(`.xsh 导入失败: ${String(err)}`);
    }
  },

  exportHostsJson: async (includeSecrets = false) => {
    return bridge.exportHostsJson(includeSecrets);
  },

  importHostsJson: async (jsonStr, merge = true) => {
    const prevCount = get().hosts.length;
    const updated = await bridge.importHostsJson(jsonStr, merge);
    set({ hosts: updated });
    const diff = updated.length - prevCount;
    toast.success(
      merge
        ? `已导入并合并主机配置 (当前共 ${updated.length} 台${diff > 0 ? `，新增 ${diff} 台` : ""})`
        : `已导入替换主机配置 (共 ${updated.length} 台)`
    );
    return updated.length;
  },

  updateSettings: async (partial) => {
    const prev = get().settings;
    const merged: AppSettings = {
      ...prev,
      ...partial,
      mcp: partial.mcp
        ? { ...(prev.mcp ?? DEFAULT_WEB_MCP_SETTINGS), ...partial.mcp }
        : prev.mcp ?? DEFAULT_WEB_MCP_SETTINGS,
    };
    applyAndCacheTheme(merged.theme);
    const saved = await bridge.saveSettings(merged);
    set({ settings: saved });
    if (partial.mcp) {
      await get().refreshMcpState();
    }
  },

  cycleUiTheme: async () => {
    const order: Array<AppSettings["theme"]> = ["light", "obsidian", "amber"];
    const cur = get().settings.theme;
    const curTerm = get().settings.terminalTheme;
    const next = order[(order.indexOf(cur) + 1) % order.length];
    const nextTerm =
      next === "light" && curTerm === "arc-obsidian"
        ? "nord-light"
        : next !== "light" && curTerm === "nord-light"
        ? "arc-obsidian"
        : curTerm;
    await get().updateSettings({ theme: next, terminalTheme: nextTerm });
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
      const desc =
        info.kind === "dynamic"
          ? `已启动 SOCKS5 动态代理 (-D) ${info.localHost}:${info.localPort}`
          : info.kind === "remote"
          ? `已启动远程转发 (-R) ${info.remoteHost}:${info.remotePort} → ${info.localHost}:${info.localPort}`
          : `已启动本地转发 (-L) ${info.localHost}:${info.localPort} → ${info.remoteHost}:${info.remotePort}`;
      toast.success(desc);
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

  sendCommandToScope: async (cmd, scope, autoEnter) => {
    const { tabs, activeTabId, lockedPanes, commandHistory } = get();
    if (tabs.length === 0) {
      toast.error("请先打开或连接一个终端会话");
      return;
    }

    const trimmed = cmd.trim();
    if (trimmed) {
      const nextHistory = [trimmed, ...commandHistory.filter((c) => c !== trimmed)].slice(
        0,
        MAX_CMD_HISTORY
      );
      saveCommandHistory(nextHistory);
      set({ commandHistory: nextHistory });
    }

    let rawTargets: Array<Extract<PaneNode, { type: "leaf" }>> = [];
    if (scope === "all") {
      rawTargets = tabs
        .filter((t) => t.viewMode !== "sftp")
        .flatMap((t) => collectLeafPanes(t.root));
    } else {
      const tab = tabs.find((t) => t.id === activeTabId);
      if (!tab || tab.viewMode === "sftp") {
        toast.error("请先选择一个活动终端标签");
        return;
      }
      const leaves = collectLeafPanes(tab.root);
      rawTargets =
        scope === "tab" ? leaves : leaves.filter((p) => p.paneId === tab.activePaneId);
    }

    const unlocked = rawTargets.filter((p) => !lockedPanes[p.paneId]);
    const skippedCount = rawTargets.length - unlocked.length;

    if (unlocked.length === 0) {
      toast.warning("目标终端窗格已锁定输入，请先解锁 (Alt+L)");
      return;
    }

    const payload = autoEnter ? `${cmd}\r` : cmd;
    const { sessions } = get();
    for (const p of unlocked) {
      const enc = sessions[p.sessionId]?.encoding;
      await bridge.writeShellPane(p.kind, p.paneId, payload, enc);
    }

    if (skippedCount > 0) {
      toast.info(`已跳过 ${skippedCount} 个已锁定的窗格`);
    }
  },

  sendCommandToActive: async (command, autoEnter, forceBroadcast = false) => {
    const { tabs, activeTabId } = get();
    const tab = tabs.find((t) => t.id === activeTabId);
    const scope = forceBroadcast || tab?.broadcastMode ? "tab" : "pane";
    await get().sendCommandToScope(command, scope, autoEnter);
  },

  clearCommandHistory: () => {
    saveCommandHistory([]);
    set({ commandHistory: [] });
  },

  togglePaneLock: (paneId) => {
    const { tabs, activeTabId, lockedPanes } = get();
    const tab = tabs.find((t) => t.id === activeTabId);
    const targetId = paneId || tab?.activePaneId;
    if (!targetId) return;
    const nextLocked = !lockedPanes[targetId];
    set({ lockedPanes: { ...lockedPanes, [targetId]: nextLocked } });
    toast.info(nextLocked ? "已锁定当前窗格输入 (仅允许滚动/复制)" : "已解除窗格输入锁定");
  },

  setPendingMultilinePaste: (p) => set({ pendingMultilinePaste: p }),

  connectSavedHost: async (host) => {
    if (host.id === "demo-host-template") {
      get().openDemoSession({ protocol: "ssh", title: "Demo Prod 01" });
      return;
    }
    if (host.id === "demo-telnet-template") {
      get().openDemoSession({
        protocol: "telnet",
        title: host.name,
        hostLabel: `${host.host}:${host.port}`,
      });
      return;
    }
    if (inflightHostConnects.has(host.id)) {
      return;
    }
    inflightHostConnects.add(host.id);
    set((s) => ({ connectingHostIds: { ...s.connectingHostIds, [host.id]: true } }));
    const protocol: HostProtocol =
      host.protocol === "telnet"
        ? "telnet"
        : host.protocol === "serial"
          ? "serial"
          : "ssh";
    const toastId = toast.loading(
      protocol === "serial"
        ? `正在打开串口 ${host.host} @ ${host.serialBaud ?? 115200} baud...`
        : `正在通过 ${protocol.toUpperCase()} 连接 ${host.username}@${host.host}:${host.port}...`
    );
    try {
      const res = await bridge.connectHost(host.id);
      const paneId = uid("pane");
      const tabId = uid("tab");
      const sessionMeta: SessionMeta = {
        sessionId: res.sessionId,
        kind: "ssh",
        protocol,
        encoding: host.encoding || "utf-8",
        label: host.name,
        hostLabel:
          protocol === "serial"
            ? `${host.host} @ ${host.serialBaud ?? 115200}`
            : `${host.username}@${host.host}:${host.port}`,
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
        protocol,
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
        sidebarView: protocol === "ssh" ? "sftp" : "hosts",
      }));
      toast.success(`已连接 ${host.name}`, { id: toastId });

      // Start configured auto-tunnels for SSH sessions
      if (protocol === "ssh" && Array.isArray(host.autoTunnels) && host.autoTunnels.length > 0) {
        for (const spec of host.autoTunnels) {
          if (!spec.enabled) continue;
          await get().createTunnel({
            sessionId: res.sessionId,
            name: spec.name ?? undefined,
            kind: spec.kind,
            localHost: spec.localHost,
            localPort: spec.localPort,
            remoteHost: spec.remoteHost,
            remotePort: spec.remotePort,
          });
        }
      }
    } catch (err) {
      toast.error(`连接失败: ${String(err)}`, { id: toastId });
    } finally {
      inflightHostConnects.delete(host.id);
      set((s) => {
        if (!s.connectingHostIds[host.id]) return s;
        const next = { ...s.connectingHostIds };
        delete next[host.id];
        return { connectingHostIds: next };
      });
    }
  },

  quickConnect: async (req) => {
    const protocol: HostProtocol =
      req.protocol === "telnet"
        ? "telnet"
        : req.protocol === "serial"
          ? "serial"
          : "ssh";
    const label = protocol === "serial" ? req.host : `${req.username}@${req.host}`;
    const toastId = toast.loading(
      protocol === "serial"
        ? `正在打开串口 ${req.host} @ ${req.serialBaud ?? 115200}...`
        : `正在连接 ${label}:${req.port}...`
    );
    try {
      const res = await bridge.quickConnect(req);
      const paneId = uid("pane");
      const tabId = uid("tab");
      const sessionMeta: SessionMeta = {
        sessionId: res.sessionId,
        kind: "ssh",
        protocol,
        encoding: req.encoding || "utf-8",
        label,
        hostLabel:
          protocol === "serial"
            ? `${req.host} @ ${req.serialBaud ?? 115200}`
            : `${label}:${req.port}`,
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
        protocol,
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
        sidebarView: protocol === "ssh" ? "sftp" : "hosts",
      }));
      toast.success(`已连接 ${label}`, { id: toastId });
    } catch (err) {
      toast.error(`连接失败: ${String(err)}`, { id: toastId });
    }
  },

  openDemoSession: (opts) => {
    const protocol: HostProtocol = opts?.protocol ?? "ssh";
    const isTelnet = protocol === "telnet";
    const sessionId = uid("demo");
    const paneId = uid("pane");
    const tabId = uid("tab");
    const title = opts?.title || (isTelnet ? "Core Switch 01 (Telnet)" : "Demo Prod 01");
    const hostLabel =
      opts?.hostLabel || (isTelnet ? "10.0.4.25:23 (Telnet)" : "ops@demo-prod-01.arcshell.io:22");
    const sessionMeta: SessionMeta = {
      sessionId,
      kind: "demo",
      protocol,
      label: isTelnet ? "core-switch-01" : "demo-prod-01",
      hostLabel,
      colorTag: isTelnet ? "#F59E0B" : "#10B981",
      homeDir: "/var/www/arcshell",
      status: "connected",
    };
    const leaf: Extract<PaneNode, { type: "leaf" }> = {
      type: "leaf",
      paneId,
      sessionId,
      kind: "demo",
      title: isTelnet ? "telnet://10.0.4.25 · #1" : "ops@demo-prod-01 · #1",
      status: "connected",
    };
    const tab: TabItem = {
      id: tabId,
      title,
      colorTag: isTelnet ? "#F59E0B" : "#10B981",
      kind: "demo",
      protocol,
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
      sidebarView: isTelnet ? "hosts" : "sftp",
    }));
    toast.success(
      isTelnet
        ? "已启动 Telnet 演示会话 (RFC 854/1073)"
        : "已启动交互式演示服务器 (SFTP + 监控 + 终端就绪)"
    );
  },

  openLocalSession: (shellId, shellLabel) => {
    const sessionId = uid("local");
    const paneId = uid("pane");
    const tabId = uid("tab");
    const cleanLabel = shellLabel?.trim() || (shellId && shellId !== "auto" ? `Local · ${shellId}` : "Local Shell");
    const sessionMeta: SessionMeta = {
      sessionId,
      kind: "local",
      localShell: shellId && shellId !== "auto" ? shellId : undefined,
      label: cleanLabel,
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
      title: `${cleanLabel} · #1`,
      status: "connected",
    };
    const tab: TabItem = {
      id: tabId,
      title: cleanLabel,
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

  setActiveTab: (tabId) =>
    set((s) => ({
      activeTabId: tabId,
      tabs: s.tabs.map((t) => (t.id === tabId && t.hasBell ? { ...t, hasBell: false } : t)),
    })),

  markTabBell: (tabId) =>
    set((s) => {
      if (s.activeTabId === tabId) return s;
      return {
        tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, hasBell: true } : t)),
      };
    }),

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
    const proto = meta?.protocol ?? tab.protocol;
    if (proto === "telnet" || proto === "serial") {
      toast.info(
        proto === "serial"
          ? "串口 (Serial) 为独占设备连接，无法在同一会话下分屏"
          : "Telnet 为单连接协议，已为您打开新会话标签"
      );
      if (proto === "telnet") {
        void get().duplicateTab(tab.id);
      }
      return;
    }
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

  duplicateTab: async (tabId) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab) return;
    if (tab.kind === "demo") {
      get().openDemoSession({
        protocol: tab.protocol ?? "ssh",
        title: `${tab.title} (副本)`,
      });
      return;
    }
    if (tab.kind === "local") {
      get().openLocalSession();
      return;
    }
    const meta = get().sessions[tab.primarySessionId];
    if (meta?.hostId) {
      const host = get().hosts.find((h) => h.id === meta.hostId);
      if (host) {
        await get().connectSavedHost(host);
        return;
      }
    }
    if (meta?.quickConnectReq) {
      await get().quickConnect(meta.quickConnectReq);
      return;
    }
    toast.error("找不到原始连接配置，无法复制会话");
  },

  renameTab: (tabId, title) => {
    const clean = title.trim();
    if (!clean) return;
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, title: clean } : t)),
    }));
  },

  closeOtherTabs: async (tabId) => {
    const others = get().tabs.filter((t) => t.id !== tabId).map((t) => t.id);
    for (const id of others) {
      await get().closeTab(id);
    }
  },

  closeTabsToRight: async (tabId) => {
    const tabs = get().tabs;
    const idx = tabs.findIndex((t) => t.id === tabId);
    if (idx < 0) return;
    const right = tabs.slice(idx + 1).map((t) => t.id);
    for (const id of right) {
      await get().closeTab(id);
    }
  },

  closeAllTabs: async () => {
    const ids = get().tabs.map((t) => t.id);
    for (const id of ids) {
      await get().closeTab(id);
    }
  },

  reconnectPane: async (tabId, paneId, fromAutoReconnect = false) => {
    clearAutoReconnect(paneId, !fromAutoReconnect);
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab) return;
    const target = collectLeafPanes(tab.root).find((l) => l.paneId === paneId);
    if (!target) return;

    if (target.kind === "demo") {
      clearAutoReconnect(paneId, true);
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
      clearAutoReconnect(paneId, true);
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

      clearAutoReconnect(paneId, true);

      const newSessionMeta: SessionMeta = {
        ...oldMeta,
        sessionId: res.sessionId,
        homeDir: res.homeDir || oldMeta.homeDir,
        status: "connected",
      };

      const oldStillUsed = get().tabs.some(
        (t) =>
          (t.viewMode === "sftp" && t.primarySessionId === oldSessionId) ||
          (t.viewMode !== "sftp" &&
            collectLeafPanes(t.root).some(
              (p) => !(t.id === tabId && p.paneId === paneId) && p.sessionId === oldSessionId
            ))
      );
      if (!oldStillUsed && oldSessionId !== res.sessionId) {
        await bridge.disconnectSession(oldSessionId).catch(() => {});
      }

      set((s) => {
        const nextSessions = { ...s.sessions, [res.sessionId]: newSessionMeta };
        const shouldDropOld = !oldStillUsed && oldSessionId !== res.sessionId;
        if (shouldDropOld) {
          delete nextSessions[oldSessionId];
        }
        return {
          sessions: nextSessions,
          tunnels: shouldDropOld
            ? s.tunnels.filter((t) => t.sessionId !== oldSessionId)
            : s.tunnels,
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

      if (oldMeta.protocol !== "telnet" && oldMeta.hostId) {
        const host = get().hosts.find((h) => h.id === oldMeta.hostId);
        if (host && Array.isArray(host.autoTunnels) && host.autoTunnels.length > 0) {
          for (const spec of host.autoTunnels) {
            if (!spec.enabled) continue;
            await get().createTunnel({
              sessionId: res.sessionId,
              name: spec.name ?? undefined,
              kind: spec.kind,
              localHost: spec.localHost,
              localPort: spec.localPort,
              remoteHost: spec.remoteHost,
              remotePort: spec.remotePort,
            });
          }
        }
      }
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
    clearAutoReconnect(paneId, true);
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

    let dropSessionId: string | null = null;
    if (target) {
      const stillUsed = get().tabs.some((other) => {
        if (other.id === tabId) {
          return nextLeaves.some((l) => l.sessionId === target.sessionId);
        }
        return (
          (other.viewMode === "sftp" && other.primarySessionId === target.sessionId) ||
          (other.viewMode !== "sftp" &&
            collectLeafPanes(other.root).some((p) => p.sessionId === target.sessionId))
        );
      });
      if (!stillUsed) {
        dropSessionId = target.sessionId;
        await bridge.disconnectSession(dropSessionId).catch(() => {});
      }
    }

    set((s) => {
      const nextLocked = { ...s.lockedPanes };
      delete nextLocked[paneId];
      const nextSessions = { ...s.sessions };
      const nextTelemetryHistory = { ...s.telemetryHistory };
      const nextLatestTelemetry = { ...s.latestTelemetry };
      const nextSftpPaths = { ...s.sftpTargetPathBySession };
      if (dropSessionId) {
        delete nextSessions[dropSessionId];
        delete nextTelemetryHistory[dropSessionId];
        delete nextLatestTelemetry[dropSessionId];
        delete nextSftpPaths[dropSessionId];
      }
      return {
        lockedPanes: nextLocked,
        sessions: nextSessions,
        telemetryHistory: nextTelemetryHistory,
        latestTelemetry: nextLatestTelemetry,
        sftpTargetPathBySession: nextSftpPaths,
        tunnels: dropSessionId
          ? s.tunnels.filter((t) => t.sessionId !== dropSessionId)
          : s.tunnels,
        tabs: s.tabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                primarySessionId:
                  target && t.primarySessionId === target.sessionId
                    ? nextLeaves[0]?.sessionId ?? t.primarySessionId
                    : t.primarySessionId,
                root: nextRoot,
                activePaneId:
                  t.activePaneId === paneId ? nextLeaves[0]?.paneId ?? "" : t.activePaneId,
                maximizedPaneId: t.maximizedPaneId === paneId ? null : t.maximizedPaneId,
              }
            : t
        ),
      };
    });
  },

  closeTab: async (tabId) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab) return;
    const isSftpTab = tab.viewMode === "sftp";
    const leaves = isSftpTab ? [] : collectLeafPanes(tab.root);
    const uniqueSessions = new Set(
      isSftpTab
        ? tab.primarySessionId
          ? [tab.primarySessionId]
          : []
        : leaves.map((l) => l.sessionId)
    );
    for (const l of leaves) {
      clearAutoReconnect(l.paneId);
      disposePaneTerminal(l.paneId);
      await bridge.closeShellPane(l.kind, l.paneId).catch(() => {});
    }

    const closedSessions: string[] = [];
    for (const sid of uniqueSessions) {
      // Only disconnect if no other terminal OR sftp tab references this sessionId
      const usedElsewhere = get().tabs.some(
        (other) =>
          other.id !== tabId &&
          (other.primarySessionId === sid ||
            (other.viewMode !== "sftp" &&
              collectLeafPanes(other.root).some((p) => p.sessionId === sid)))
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

      const nextLocked = { ...s.lockedPanes };
      for (const l of leaves) {
        delete nextLocked[l.paneId];
      }

      if (closedSessions.length === 0) {
        return { tabs: remaining, activeTabId: nextActive, lockedPanes: nextLocked };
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
        lockedPanes: nextLocked,
        sessions: nextSessions,
        telemetryHistory: nextTelemetryHistory,
        latestTelemetry: nextLatestTelemetry,
        sftpTargetPathBySession: nextSftpPaths,
        tunnels: s.tunnels.filter((t) => !closedSet.has(t.sessionId)),
      };
    });
  },

  markPaneClosed: (paneId) => {
    set((s) => {
      const nextTabs = s.tabs.map((t) =>
        t.viewMode === "sftp"
          ? t
          : {
              ...t,
              root: updateLeafStatus(t.root, paneId, "disconnected"),
            }
      );
      const nextSessions = { ...s.sessions };
      for (const sid of Object.keys(nextSessions)) {
        const panes = nextTabs
          .filter((t) => t.viewMode !== "sftp")
          .flatMap((t) => collectLeafPanes(t.root))
          .filter((p) => p.sessionId === sid);
        if (panes.length > 0 && panes.every((p) => p.status === "disconnected")) {
          nextSessions[sid] = { ...nextSessions[sid], status: "disconnected" };
        }
      }
      return { tabs: nextTabs, sessions: nextSessions };
    });

    const cur = get();
    if (!cur.settings.autoReconnect) return;
    let ownerTabId: string | null = null;
    let ownerKind: SessionKind | null = null;
    for (const t of cur.tabs) {
      const leaf = collectLeafPanes(t.root).find((p) => p.paneId === paneId);
      if (leaf) {
        ownerTabId = t.id;
        ownerKind = leaf.kind;
        break;
      }
    }
    if (!ownerTabId || ownerKind !== "ssh") return;

    const attempts = (autoReconnectAttempts.get(paneId) ?? 0) + 1;
    if (attempts > 3) {
      autoReconnectTimers.delete(paneId);
      autoReconnectAttempts.delete(paneId);
      return;
    }
    clearAutoReconnect(paneId, false);
    autoReconnectAttempts.set(paneId, attempts);
    const delayMs = 2000 * Math.pow(2, attempts - 1);
    const tabIdCopy = ownerTabId;
    const timer = setTimeout(() => {
      autoReconnectTimers.delete(paneId);
      const latest = get();
      const stillExists = latest.tabs.some(
        (t) =>
          t.viewMode !== "sftp" &&
          t.id === tabIdCopy &&
          collectLeafPanes(t.root).some((p) => p.paneId === paneId && p.status === "disconnected")
      );
      if (!stillExists || !latest.settings.autoReconnect) {
        autoReconnectAttempts.delete(paneId);
        return;
      }
      toast.info(`检测到连接断开，正在第 ${attempts}/3 次自动重连...`);
      void latest.reconnectPane(tabIdCopy, paneId, true);
    }, delayMs);
    autoReconnectTimers.set(paneId, timer);
  },

  pushTelemetry: (sessionId, metrics) =>
    set((s) => {
      const prev = s.telemetryHistory[sessionId] ?? [];
      const nextHist = [...prev.slice(-59), metrics];
      return {
        telemetryHistory: { ...s.telemetryHistory, [sessionId]: nextHist },
        latestTelemetry: { ...s.latestTelemetry, [sessionId]: metrics },
      };
    }),

  pushTransferEvent: (evt) => get().pushTransferEvents([evt]),

  pushTransferEvents: (evts) => {
    if (evts.length === 0) return;
    set((s) => {
      let next = s.transfers;
      let drawerOpen = s.transferDrawerOpen;
      let refreshTick = s.sftpRefreshTick;
      for (const evt of evts) {
        const idx = next.findIndex((t) => t.taskId === evt.taskId);
        const prevStatus = idx >= 0 ? next[idx].status : null;
        next =
          idx >= 0
            ? next.map((t, i) => (i === idx ? evt : t))
            : [evt, ...next].slice(0, 60);
        // Open the drawer when a task starts or resumes, not on every progress tick,
        // so the user can close it while a long transfer keeps running.
        if (evt.status === "running" && prevStatus !== "running") {
          drawerOpen = true;
        }
        if (evt.status === "completed" && evt.direction === "upload") {
          refreshTick += 1;
        }
      }
      return {
        transfers: next,
        transferDrawerOpen: drawerOpen,
        sftpRefreshTick: refreshTick,
      };
    });
  },

  cancelTransfer: async (taskId) => {
    try {
      await bridge.sftpCancelTransfer(taskId);
    } catch (err) {
      toast.error(`取消传输失败: ${String(err)}`);
    }
  },

  pauseTransfer: async (taskId) => {
    try {
      await bridge.sftpPauseTransfer(taskId);
    } catch (err) {
      toast.error(`暂停传输失败: ${String(err)}`);
    }
  },

  resumeTransfer: async (taskId) => {
    try {
      await bridge.sftpResumeTransfer(taskId);
    } catch (err) {
      toast.error(`恢复传输失败: ${String(err)}`);
    }
  },

  clearCompletedTransfers: () =>
    set((s) => ({
      transfers: s.transfers.filter(
        (t) => t.status === "running" || t.status === "queued" || t.status === "paused"
      ),
    })),

  loadLocalDir: async (path) => {
    try {
      const res = await bridge.localListDir(path);
      set({ localDirPath: res.path, localEntries: res.entries });
    } catch {
      // ignore if browser fallback
    }
  },

  loadLocalRoots: async () => {
    try {
      const roots = await bridge.localListRoots();
      set({ localRoots: roots });
    } catch {
      // ignore
    }
  },

  pushSftpLog: (entry) =>
    set((s) => ({
      sftpLogs: [
        {
          id: uid("slog"),
          timestampMs: Date.now(),
          ...entry,
        },
        ...s.sftpLogs,
      ].slice(0, 120),
    })),

  clearSftpLogs: () => set({ sftpLogs: [] }),

  openSftpTab: (sessionId) => {
    const { tabs, activeTabId, sessions } = get();
    const remoteList = Object.values(sessions).filter(
      (s) =>
        (s.kind === "ssh" || s.kind === "demo") &&
        s.protocol !== "telnet" &&
        s.protocol !== "serial"
    );
    const activeTab = tabs.find((t) => t.id === activeTabId);
    const fallbackSid =
      activeTab &&
      (activeTab.kind === "ssh" || activeTab.kind === "demo") &&
      activeTab.protocol !== "telnet" &&
      activeTab.protocol !== "serial"
        ? activeTab.primarySessionId
        : remoteList[0]?.sessionId ?? "";

    const targetSid = sessionId ?? fallbackSid;
    const existing = tabs.find(
      (t) => t.viewMode === "sftp" && t.primarySessionId === targetSid
    );
    if (existing) {
      set({ activeTabId: existing.id });
      return;
    }

    const meta = targetSid ? sessions[targetSid] : undefined;
    const tabId = uid("sftp");
    const dummyPaneId = uid("sftp-pane");
    const tab: TabItem = {
      id: tabId,
      title: meta ? `SFTP · ${meta.label}` : "SFTP 双栏文件传输",
      colorTag: meta?.colorTag || "#0284C7",
      kind: meta?.kind || "demo",
      protocol: "ssh",
      viewMode: "sftp",
      primarySessionId: targetSid,
      root: {
        type: "leaf",
        paneId: dummyPaneId,
        sessionId: targetSid,
        kind: meta?.kind || "demo",
        title: "SFTP",
        status: "connected",
      },
      activePaneId: dummyPaneId,
      maximizedPaneId: null,
      broadcastMode: false,
    };
    set((s) => ({
      tabs: [...s.tabs, tab],
      activeTabId: tabId,
    }));
  },

  openSftpWindow: async (sessionId) => {
    try {
      const outcome = await bridge.openSftpWindow(sessionId);
      if (outcome === "fallback-tab") {
        get().openSftpTab(sessionId);
        toast.info("当前设备为单窗口模式，已在新标签页打开 SFTP 双栏工作区");
      }
    } catch (err) {
      toast.error(`打开独立 SFTP 窗口失败: ${String(err)}`);
    }
  },

  syncActiveBackendSessions: async () => {
    try {
      const list = await bridge.listActiveSshSessions();
      const activeIds = new Set(list.map((i) => i.sessionId));
      set((s) => {
        const nextSessions = { ...s.sessions };
        const tabUsedSids = new Set(
          s.tabs
            .filter((t) => t.viewMode !== "sftp")
            .flatMap((t) => collectLeafPanes(t.root).map((p) => p.sessionId))
        );
        for (const [sid, meta] of Object.entries(nextSessions)) {
          if (meta.kind === "ssh" && !activeIds.has(sid)) {
            if (tabUsedSids.has(sid)) {
              nextSessions[sid] = { ...meta, status: "disconnected" };
            } else {
              delete nextSessions[sid];
            }
          }
        }
        for (const item of list) {
          const prev = nextSessions[item.sessionId];
          nextSessions[item.sessionId] = {
            sessionId: item.sessionId,
            kind: "ssh",
            protocol: "ssh",
            label: prev?.label || item.hostLabel,
            hostLabel: `${item.username}@${item.host}:${item.port}`,
            hostId: prev?.hostId || item.sourceHostId || undefined,
            colorTag: prev?.colorTag || "#38BDF8",
            homeDir: item.homeDir || prev?.homeDir || "/",
            status: "connected",
          };
        }
        return { sessions: nextSessions };
      });
    } catch {
      // ignore in demo/browser mode
    }
  },

  exportSshConfig: async (opts) => bridge.exportSshConfig(opts),
  exportXshellXsh: async (hostId) => bridge.exportXshellXsh(hostId),
  exportConfigBundle: async (opts) => bridge.exportConfigBundle(opts),
  importConfigBundle: async (rawJson, passphrase, merge = true) => {
    const res = await bridge.importConfigBundle(rawJson, passphrase, merge);
    const [hosts, snippets, fetchedSettings, knownHosts] = await Promise.all([
      bridge.listHosts(),
      bridge.listSnippets(),
      bridge.getSettings(),
      bridge.listKnownHosts().catch(() => []),
    ]);
    const settings: AppSettings = {
      ...DEFAULT_SETTINGS,
      ...fetchedSettings,
      mcp: {
        ...DEFAULT_WEB_MCP_SETTINGS,
        ...(fetchedSettings.mcp ?? {}),
      },
      highlightRules:
        Array.isArray(fetchedSettings.highlightRules) && fetchedSettings.highlightRules.length > 0
          ? fetchedSettings.highlightRules
          : DEFAULT_HIGHLIGHT_RULES,
    };
    const theme = settings.theme || "light";
    document.documentElement.setAttribute("data-theme", theme);
    bridge.setWindowTheme(theme);
    set({ hosts, snippets, settings, knownHosts });
    await get().refreshMcpState();
    return res;
  },

  switchSftpTabSession: (tabId, sessionId) => {
    const meta = get().sessions[sessionId];
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tabId && t.viewMode === "sftp"
          ? {
              ...t,
              primarySessionId: sessionId,
              kind: meta?.kind || t.kind,
              colorTag: meta?.colorTag || t.colorTag,
              title: meta ? `SFTP · ${meta.label}` : "SFTP 双栏文件传输",
            }
          : t
      ),
    }));
  },

  openTerminalForSession: (sessionId) => {
    const { tabs, sessions } = get();
    const existing = tabs.find(
      (t) =>
        t.viewMode !== "sftp" &&
        (t.primarySessionId === sessionId ||
          collectLeafPanes(t.root).some((p) => p.sessionId === sessionId))
    );
    if (existing) {
      set({ activeTabId: existing.id });
      return;
    }
    const meta = sessions[sessionId];
    if (!meta) return;
    const paneId = uid("pane");
    const tabId = uid("tab");
    const tab: TabItem = {
      id: tabId,
      title: meta.label,
      colorTag: meta.colorTag,
      kind: meta.kind,
      protocol: meta.protocol,
      viewMode: "terminal",
      primarySessionId: sessionId,
      root: {
        type: "leaf",
        paneId,
        sessionId,
        kind: meta.kind,
        title: `${meta.label} · #1`,
        status: meta.status,
      },
      activePaneId: paneId,
      maximizedPaneId: null,
      broadcastMode: false,
    };
    set((s) => ({
      tabs: [...s.tabs, tab],
      activeTabId: tabId,
    }));
  },

  bumpSftpRefresh: () => set((s) => ({ sftpRefreshTick: s.sftpRefreshTick + 1 })),

  setSftpTargetPath: (sessionId, path) =>
    set((s) => ({
      sftpTargetPathBySession: { ...s.sftpTargetPathBySession, [sessionId]: path },
    })),

  refreshMcpState: async () => {
    try {
      const [status, logs] = await Promise.all([
        bridge.mcpGetStatus(),
        bridge.mcpGetAuditLog(),
      ]);
      set({ mcpStatus: status, mcpAuditLogs: logs });
    } catch {
      // ignore
    }
  },

  pushMcpAudit: (entry) =>
    set((s) => ({
      mcpAuditLogs: [...s.mcpAuditLogs.slice(-199), entry],
    })),

  clearMcpAuditLogs: async () => {
    await bridge.mcpClearAuditLog();
    set({ mcpAuditLogs: [] });
  },

  regenerateMcpToken: async () => {
    const status = await bridge.mcpRegenerateToken();
    set((s) => ({
      mcpStatus: status,
      settings: {
        ...s.settings,
        mcp: {
          ...(s.settings.mcp ?? DEFAULT_WEB_MCP_SETTINGS),
          authToken: status.authToken,
        },
      },
    }));
    toast.success("已重新生成 MCP Bearer Token");
  },

  removeMcpApprovedPattern: async (patternId) => {
    const saved = await bridge.mcpRemoveApprovedPattern(patternId);
    set((s) => ({
      settings: {
        ...s.settings,
        ...saved,
        mcp: {
          ...DEFAULT_WEB_MCP_SETTINGS,
          ...(saved.mcp ?? {}),
        },
      },
    }));
    toast.success("已撤销该自动批准规则");
  },

  openSettingsTab: (tab) => set({ settingsInitialTab: tab, settingsOpen: true }),

  openHostModal: (host = null) => set({ hostModalOpen: true, editingHost: host }),
  closeHostModal: () => set({ hostModalOpen: false, editingHost: null }),
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  setSettingsOpen: (open) =>
    set((s) => ({
      settingsOpen: open,
      settingsInitialTab: open ? s.settingsInitialTab : "general",
    })),
  setShortcutsOpen: (open) => set({ shortcutsOpen: open }),
  setAboutOpen: (open, opts) =>
    set({
      aboutOpen: open,
      aboutExpandLicense: open ? Boolean(opts?.expandLicense) : false,
    }),
  setFeedbackModalOpen: (open) => set({ feedbackModalOpen: open }),
  setFeedbackUnreadCount: (count) => set({ feedbackUnreadCount: Math.max(0, count) }),
  setReplayModalOpen: (open) => set({ replayModalOpen: open }),
  setKeyManagerOpen: (open) => set({ keyManagerOpen: open }),
  setEditorState: (s) => set({ editorState: s }),
  setChmodState: (s) => set({ chmodState: s }),
  setHostKeyPrompt: (evt) => {
    if (evt) get().enqueueHostKeyPrompt(evt);
    else get().shiftHostKeyPrompt();
  },
  enqueueHostKeyPrompt: (evt) =>
    set((s) => {
      if (s.hostKeyQueue.some((q) => q.promptId === evt.promptId)) {
        return s;
      }
      const next = [...s.hostKeyQueue, evt];
      return { hostKeyQueue: next, hostKeyPrompt: next[0] ?? null };
    }),
  shiftHostKeyPrompt: (promptId) =>
    set((s) => {
      const next = promptId
        ? s.hostKeyQueue.filter((q) => q.promptId !== promptId)
        : s.hostKeyQueue.slice(1);
      return { hostKeyQueue: next, hostKeyPrompt: next[0] ?? null };
    }),
  enqueueAuthPrompt: (evt) =>
    set((s) => {
      if (s.authPromptQueue.some((q) => q.promptId === evt.promptId)) {
        return s;
      }
      const next = [...s.authPromptQueue, evt];
      return { authPromptQueue: next, authPrompt: next[0] ?? null };
    }),
  shiftAuthPrompt: (promptId) =>
    set((s) => {
      const next = promptId
        ? s.authPromptQueue.filter((q) => q.promptId !== promptId)
        : s.authPromptQueue.slice(1);
      return { authPromptQueue: next, authPrompt: next[0] ?? null };
    }),
  setAppLocked: (locked) => {
    if (locked) {
      void bridge.lockVault().catch(() => {});
    }
    set({ appLocked: locked });
  },
  enqueueMcpApprovalPrompt: (evt) =>
    set((s) => {
      if (s.mcpApprovalQueue.some((q) => q.promptId === evt.promptId)) {
        return s;
      }
      const next = [...s.mcpApprovalQueue, evt];
      return { mcpApprovalQueue: next, mcpApprovalPrompt: next[0] ?? null };
    }),
  shiftMcpApprovalPrompt: (promptId) =>
    set((s) => {
      const next = promptId
        ? s.mcpApprovalQueue.filter((q) => q.promptId !== promptId)
        : s.mcpApprovalQueue.slice(1);
      return { mcpApprovalQueue: next, mcpApprovalPrompt: next[0] ?? null };
    }),
  openSnippetModal: (snippet = null) =>
    set({ snippetModalOpen: true, editingSnippet: snippet }),
  closeSnippetModal: () => set({ snippetModalOpen: false, editingSnippet: null }),
  setSnippetVarPrompt: (v) => set({ snippetVarPrompt: v }),

  toggleAi: () => set((s) => ({ aiOpen: !s.aiOpen, snippetsOpen: s.aiOpen ? s.snippetsOpen : false })),
  setAiOpen: (open) => set((s) => ({ aiOpen: open, snippetsOpen: open ? false : s.snippetsOpen })),
  openAiWithDraft: (draft) =>
    set({
      aiOpen: true,
      snippetsOpen: false,
      aiDraft: { ...draft, nonce: Date.now() },
    }),
  clearAiDraft: () => set({ aiDraft: null }),
  setBatchModalOpen: (open, preselectedHostIds = null) =>
    set({
      batchModalOpen: open,
      batchPreselectedHostIds: open ? preselectedHostIds : null,
    }),
  pushComposeDraft: (text) => {
    const cur = get().settings;
    if (!cur.composeBarOpen) {
      void get().updateSettings({ composeBarOpen: true });
    }
    set({ composeDraft: { text, nonce: Date.now() } });
  },
  clearComposeDraft: () => set({ composeDraft: null }),
  probeAllHosts: async (hostIds) => {
    if (get().probingHosts) return;
    set({ probingHosts: true });
    try {
      const results = await bridge.probeHostsTcp(hostIds, 2000);
      const next: Record<string, HostProbeResult> = { ...get().hostProbes };
      let online = 0;
      for (const r of results) {
        next[r.hostId] = r;
        if (r.reachable) online++;
      }
      set({ hostProbes: next });
      toast.success(`TCP 连通探测完成：${online}/${results.length} 台主机在线`);
    } catch (err) {
      toast.error(`探测失败: ${String(err)}`);
    } finally {
      set({ probingHosts: false });
    }
  },
  importCompetitorHosts: async (format, content) => {
    try {
      const imported = await bridge.importCompetitorHosts(format, content);
      await get().refreshHostsFromBackend();
      toast.success(`成功导入 ${imported.length} 台主机`);
    } catch (err) {
      toast.error(`导入失败: ${String(err)}`);
    }
  },
  toggleSftpBookmark: async (hostKey, remotePath) => {
    const clean = remotePath.trim();
    if (!clean) return;
    const curMap = { ...(get().settings.sftpBookmarks ?? {}) };
    const list = [...(curMap[hostKey] ?? [])];
    const idx = list.indexOf(clean);
    if (idx >= 0) {
      list.splice(idx, 1);
      toast.info(`已移除目录书签: ${clean}`);
    } else {
      list.unshift(clean);
      if (list.length > 20) list.pop();
      toast.success(`已收藏目录书签: ${clean}`);
    }
    curMap[hostKey] = list;
    await get().updateSettings({ sftpBookmarks: curMap });
  },
  saveAiApiKey: async (apiKey) => {
    const saved = await bridge.setAiApiKey(apiKey);
    set((s) => ({
      settings: {
        ...s.settings,
        ...saved,
        mcp: {
          ...DEFAULT_WEB_MCP_SETTINGS,
          ...(saved.mcp ?? {}),
        },
      },
    }));
  },
  saveCloudSyncSecrets: async (password, passphrase) => {
    const saved = await bridge.setCloudSyncSecrets(password, passphrase);
    set((s) => ({
      settings: {
        ...s.settings,
        ...saved,
        mcp: {
          ...DEFAULT_WEB_MCP_SETTINGS,
          ...(saved.mcp ?? {}),
        },
      },
    }));
  },
  saveCurrentWorkspace: async (name, description = "") => {
    const cleanName = name.trim();
    if (!cleanName) return;
    const { tabs, sessions, settings } = get();
    const hostIdSet = new Set<string>();
    let hasSftp = false;
    for (const tab of tabs) {
      if (tab.viewMode === "sftp") {
        hasSftp = true;
        continue;
      }
      const sess = sessions[tab.primarySessionId];
      if (sess?.hostId) hostIdSet.add(sess.hostId);
    }
    const hostIds = Array.from(hostIdSet);
    if (hostIds.length === 0) {
      toast.warning("当前未打开已保存的主机连接，请先连接至少一台主机后再保存工作区快照");
      return;
    }
    const profile: WorkspaceProfile = {
      id: uid("ws"),
      name: cleanName,
      description: description.trim(),
      hostIds,
      openSftp: hasSftp,
      createdAt: Math.floor(Date.now() / 1000),
    };
    const nextList = [profile, ...(settings.workspaces ?? []).filter((w) => w.name !== cleanName)];
    await get().updateSettings({ workspaces: nextList });
    toast.success(`已保存工作区快照「${cleanName}」(${hostIds.length} 台主机)`);
  },
  launchWorkspace: async (workspaceId) => {
    const { settings, hosts, connectSavedHost, openSftpTab } = get();
    const ws = (settings.workspaces ?? []).find((w) => w.id === workspaceId);
    if (!ws) return;
    const targets = ws.hostIds
      .map((id) => hosts.find((h) => h.id === id))
      .filter((h): h is HostPublicView => Boolean(h));
    if (targets.length === 0) {
      toast.warning(`工作区「${ws.name}」内的主机已不存在`);
      return;
    }
    toast.info(`正在启动工作区「${ws.name}」(${targets.length} 台主机)...`);
    await Promise.allSettled(targets.map((h) => connectSavedHost(h)));
    if (ws.openSftp) {
      openSftpTab();
    }
  },
  deleteWorkspace: async (workspaceId) => {
    const list = (get().settings.workspaces ?? []).filter((w) => w.id !== workspaceId);
    await get().updateSettings({ workspaces: list });
    toast.info("已删除工作区快照");
  },
  toggleZenMode: () =>
    set((s) => {
      const next = !s.zenMode;
      toast.info(next ? "已进入全屏专注模式 (Alt+Z 还原)" : "已退出专注模式");
      return { zenMode: next };
    }),
}));
