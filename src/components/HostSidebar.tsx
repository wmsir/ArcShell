import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Archive,
  ArrowLeftRight,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  Edit3,
  FileCode2,
  FileDown,
  FileInput,
  FolderKanban,
  KeyRound,
  Layers,
  Lock,
  Play,
  Plus,
  Search,
  Server,
  Sparkles,
  Tag,
  Terminal,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { bridge, isOhosRuntime, isTauriRuntime } from "../lib/bridge";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import type { HostPublicView } from "../types";

export const HostSidebar: React.FC = () => {
  const {
    hosts,
    sessions,
    connectSavedHost,
    connectHostGroup,
    cloneHost,
    quickConnect,
    openHostModal,
    removeHost,
    importSshConfig,
    importXshellSessions,
    importXshellFilesBrowser,
    exportHostsJson,
    importHostsJson,
    openDemoSession,
    openLocalSession,
    openSftpTab,
    exportSshConfig,
    exportXshellXsh,
    openSettingsTab,
    hostProbes,
    probingHosts,
    probeAllHosts,
    importCompetitorHosts,
    settings,
    saveCurrentWorkspace,
    launchWorkspace,
    deleteWorkspace,
    setBatchModalOpen,
  } = useAppStore(
    useShallow((s) => ({
      hosts: s.hosts,
      sessions: s.sessions,
      connectSavedHost: s.connectSavedHost,
      connectHostGroup: s.connectHostGroup,
      cloneHost: s.cloneHost,
      quickConnect: s.quickConnect,
      openHostModal: s.openHostModal,
      removeHost: s.removeHost,
      importSshConfig: s.importSshConfig,
      importXshellSessions: s.importXshellSessions,
      importXshellFilesBrowser: s.importXshellFilesBrowser,
      exportHostsJson: s.exportHostsJson,
      importHostsJson: s.importHostsJson,
      openDemoSession: s.openDemoSession,
      openLocalSession: s.openLocalSession,
      openSftpTab: s.openSftpTab,
      exportSshConfig: s.exportSshConfig,
      exportXshellXsh: s.exportXshellXsh,
      openSettingsTab: s.openSettingsTab,
      hostProbes: s.hostProbes,
      probingHosts: s.probingHosts,
      probeAllHosts: s.probeAllHosts,
      importCompetitorHosts: s.importCompetitorHosts,
      settings: s.settings,
      saveCurrentWorkspace: s.saveCurrentWorkspace,
      launchWorkspace: s.launchWorkspace,
      deleteWorkspace: s.deleteWorkspace,
      setBatchModalOpen: s.setBatchModalOpen,
    }))
  );

  const [query, setQuery] = useState("");
  const [recentOnly, setRecentOnly] = useState(false);
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [bulkMode, setBulkMode] = useState(false);
  const [bulkSelected, setBulkSelected] = useState<Record<string, boolean>>({});
  const [wsOpen, setWsOpen] = useState(false);
  const [wsDraftName, setWsDraftName] = useState("");
  const [quickInput, setQuickInput] = useState("");
  const [quickPass, setQuickPass] = useState("");
  const [showQuickPass, setShowQuickPass] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [hostCtxMenu, setHostCtxMenu] = useState<{
    x: number;
    y: number;
    host: HostPublicView;
  } | null>(null);
  const [confirmDeleteHost, setConfirmDeleteHost] = useState<HostPublicView | null>(null);
  const xshInputRef = useRef<HTMLInputElement>(null);
  const jsonImportRef = useRef<HTMLInputElement>(null);
  const competitorImportRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!hostCtxMenu) return;
    const close = () => setHostCtxMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [hostCtxMenu]);

  const connectedHostIds = useMemo(() => {
    const set = new Set<string>();
    Object.values(sessions).forEach((s) => {
      if (s.hostId && s.status === "connected") set.add(s.hostId);
    });
    return set;
  }, [sessions]);

  const allTagCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const h of hosts) {
      for (const raw of h.tags ?? []) {
        const t = raw.trim();
        if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [hosts]);

  const bulkSelectedIds = useMemo(
    () => hosts.filter((h) => bulkSelected[h.id]).map((h) => h.id),
    [hosts, bulkSelected]
  );

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    let filtered = hosts.filter(
      (h) =>
        (!activeTag || (h.tags ?? []).some((t) => t.trim() === activeTag)) &&
        (!q ||
          h.name.toLowerCase().includes(q) ||
          h.host.toLowerCase().includes(q) ||
          h.username.toLowerCase().includes(q) ||
          h.group.toLowerCase().includes(q) ||
          (h.tags ?? []).some((t) => t.toLowerCase().includes(q)) ||
          (h.notes ?? "").toLowerCase().includes(q))
    );
    if (recentOnly) {
      filtered = [...filtered]
        .filter((h) => Boolean(h.lastConnectedAt))
        .sort((a, b) => (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0));
      return filtered.length > 0 ? [["最近连接", filtered] as [string, HostPublicView[]]] : [];
    }
    const map = new Map<string, HostPublicView[]>();
    for (const h of filtered) {
      const g = h.group || "Default";
      const arr = map.get(g) || [];
      arr.push(h);
      map.set(g, arr);
    }
    return Array.from(map.entries());
  }, [hosts, query, recentOnly, activeTag]);

  const handleQuickConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = quickInput.trim();
    if (!raw) return;
    let user = "root";
    let rest = raw;
    const atIdx = raw.lastIndexOf("@");
    if (atIdx >= 0) {
      const u = raw.slice(0, atIdx).trim();
      if (u) user = u;
      rest = raw.slice(atIdx + 1).trim();
    }
    let host = rest;
    let port = 22;
    if (rest.startsWith("[")) {
      const m = rest.match(/^\[([^\]]+)\](?::(\d+))?$/);
      if (m) {
        host = m[1];
        const parsedPort = Number(m[2]);
        if (parsedPort > 0 && parsedPort <= 65535) port = parsedPort;
      }
    } else {
      const firstColon = rest.indexOf(":");
      const lastColon = rest.lastIndexOf(":");
      if (firstColon >= 0 && firstColon === lastColon) {
        host = rest.slice(0, firstColon).trim();
        const parsedPort = Number(rest.slice(firstColon + 1));
        if (parsedPort > 0 && parsedPort <= 65535) port = parsedPort;
      }
    }
    if (!host) return;
    await quickConnect({
      host,
      port,
      username: user,
      authType: "password",
      password: quickPass,
    });
    setQuickPass("");
    setShowQuickPass(false);
  };

  const handleImportXshClick = async () => {
    if (isTauriRuntime() || isOhosRuntime()) {
      const paths = await bridge.pickXshFiles();
      if (paths && paths.length > 0) {
        await importXshellSessions(paths);
      }
      return;
    }
    xshInputRef.current?.click();
  };

  const handleExportHosts = async () => {
    try {
      const jsonStr = await exportHostsJson(false);
      const defaultName = `arcshell-hosts-${new Date().toISOString().slice(0, 10)}.json`;
      const saved = await bridge.saveTextWithPicker(defaultName, jsonStr, [
        { name: "JSON", extensions: ["json"] },
      ]);
      if (saved) toast.success(`已导出主机配置 → ${saved}`);
    } catch (err) {
      toast.error(`导出主机失败: ${String(err)}`);
    }
  };

  const handleImportHostsJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      await importHostsJson(text, true);
    } catch (err) {
      toast.error(`导入主机 JSON 失败: ${String(err)}`);
    }
  };

  return (
    <div className="flex flex-col h-full bg-[var(--bg-surface)] select-none">
      {/* Hidden file inputs for browser mode */}
      <input
        ref={xshInputRef}
        type="file"
        multiple
        accept=".xsh"
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = "";
          if (files.length > 0) void importXshellFilesBrowser(files);
        }}
        className="hidden"
      />
      <input
        ref={jsonImportRef}
        type="file"
        accept=".json,application/json"
        onChange={(e) => void handleImportHostsJson(e)}
        className="hidden"
      />
      <input
        ref={competitorImportRef}
        type="file"
        accept=".mxtsessions,.csv,.json,.txt"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          const text = await file.text();
          const lower = file.name.toLowerCase();
          const fmt = lower.endsWith(".mxtsessions")
            ? "mobaxterm"
            : lower.endsWith(".csv")
              ? "csv"
              : lower.endsWith(".json")
                ? "finalshell"
                : "auto";
          await importCompetitorHosts(fmt, text);
        }}
        className="hidden"
      />

      {/* Header */}
      <div className="px-3 py-2.5 border-b border-[var(--border-hairline)] flex items-center justify-between gap-1.5 min-w-0">
        <span className="text-[12px] font-semibold text-[var(--text-primary)] tracking-wide truncate min-w-0">
          服务器资产
        </span>
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            disabled={probingHosts}
            onClick={() => void probeAllHosts()}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--sig-emerald)] cursor-pointer disabled:opacity-50"
            title="TCP 批量探活与延迟检测"
          >
            <Activity className={`w-3.5 h-3.5 ${probingHosts ? "animate-pulse text-[var(--accent)]" : ""}`} />
          </button>
          <button
            type="button"
            onClick={() => void handleImportXshClick()}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            title="导入 .xsh 会话文件 (兼容 Xshell INI 格式，支持多选)"
          >
            <FileInput className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => competitorImportRef.current?.click()}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--accent)] cursor-pointer"
            title="从 MobaXterm (.mxtsessions) / FinalShell (.json) / Termius (.csv) 一键导入"
          >
            <FileCode2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void importSshConfig()}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            title="从 ~/.ssh/config 导入主机"
          >
            <FileDown className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => jsonImportRef.current?.click()}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            title="导入主机 JSON 备份"
          >
            <Upload className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => openSettingsTab("backup")}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--accent)] cursor-pointer"
            title="导出 SSH 配置 / 全量备份迁移"
          >
            <Archive className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void handleExportHosts()}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            title="快速导出主机 JSON 备份 (脱敏)"
          >
            <Download className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => openHostModal(null)}
            className="p-1 rounded bg-[var(--accent-soft)] text-[var(--accent)] hover:brightness-110 cursor-pointer"
            title="新增服务器连接 (Alt+N)"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Inline Quick Connect */}
      <form
        onSubmit={handleQuickConnect}
        className="p-2.5 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)]/40 space-y-1.5"
      >
        <div className="flex items-center gap-1 min-w-0">
          <div className="relative flex-1 min-w-0">
            <Zap className="w-3.5 h-3.5 text-[var(--accent)] absolute left-2 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={quickInput}
              onChange={(e) => setQuickInput(e.target.value)}
              onFocus={() => setShowQuickPass(true)}
              placeholder="root@10.0.0.1:22"
              className="w-full h-7 pl-7 pr-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[11.5px] font-mono-code text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
          </div>
          <button
            type="submit"
            className="h-7 px-2 rounded-[5px] bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] font-semibold hover:brightness-110 cursor-pointer shrink-0"
          >
            直连
          </button>
        </div>
        {showQuickPass && (
          <input
            type="password"
            value={quickPass}
            onChange={(e) => setQuickPass(e.target.value)}
            placeholder="密码 (留空则尝试默认凭证或跳过)"
            className="w-full h-7 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
        )}
      </form>

      {/* Search + Recent filter */}
      <div className="px-2.5 pt-2 pb-1 flex items-center gap-1">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="筛选主机名 / IP / 分组..."
            className="w-full h-7 pl-8 pr-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--border-strong)] outline-none text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
        </div>
        <button
          type="button"
          onClick={() => setRecentOnly((v) => !v)}
          className={`h-7 px-2 rounded-[5px] border text-[10.5px] flex items-center gap-1 shrink-0 cursor-pointer transition-colors ${
            recentOnly
              ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)] font-semibold"
              : "bg-[var(--bg-void)] border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
          title="仅查看最近连接的主机"
        >
          <Clock className="w-3 h-3" />
          <span>最近</span>
        </button>
        <button
          type="button"
          onClick={() => setWsOpen((v) => !v)}
          className={`h-7 px-1.5 rounded-[5px] border text-[10.5px] flex items-center gap-1 shrink-0 cursor-pointer transition-colors ${
            wsOpen || (settings.workspaces?.length ?? 0) > 0
              ? "bg-[var(--sig-violet)]/12 border-[var(--sig-violet)]/40 text-[var(--sig-violet)]"
              : "bg-[var(--bg-void)] border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
          title="工作区快照：一键保存或恢复多台主机组合"
        >
          <FolderKanban className="w-3 h-3" />
          {(settings.workspaces?.length ?? 0) > 0 && (
            <span className="font-mono-code text-[9.5px]">{settings.workspaces?.length}</span>
          )}
        </button>
        <button
          type="button"
          onClick={() => {
            setBulkMode((v) => {
              if (v) setBulkSelected({});
              return !v;
            });
          }}
          className={`h-7 px-1.5 rounded-[5px] border text-[10.5px] flex items-center gap-1 shrink-0 cursor-pointer transition-colors ${
            bulkMode
              ? "bg-[var(--sig-amber)]/15 border-[var(--sig-amber)] text-[var(--sig-amber)] font-semibold"
              : "bg-[var(--bg-void)] border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
          title="多选批量操作（批量执行 / 测速 / 导出 SSH Config）"
        >
          <CheckSquare className="w-3 h-3" />
        </button>
      </div>

      {/* Tag Filter Chips */}
      {allTagCounts.length > 0 && (
        <div className="px-2.5 pb-1.5 flex items-center gap-1 flex-wrap">
          <Tag className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
          {allTagCounts.slice(0, 10).map(([tag, cnt]) => {
            const active = activeTag === tag;
            return (
              <button
                key={tag}
                type="button"
                onClick={() => setActiveTag(active ? null : tag)}
                className={`px-1.5 py-0.5 rounded-[4px] text-[10px] font-mono-code transition-colors cursor-pointer ${
                  active
                    ? "bg-[var(--accent)] text-[var(--accent-fg)] font-semibold"
                    : "bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                #{tag} <span className="opacity-70">{cnt}</span>
              </button>
            );
          })}
          {activeTag && (
            <>
              <button
                type="button"
                onClick={() => {
                  const sshIds = hosts
                    .filter((h) => (h.protocol || "ssh") === "ssh" && (h.tags ?? []).some((t) => t.trim() === activeTag))
                    .map((h) => h.id);
                  if (sshIds.length === 0) {
                    toast.info(`标签 #${activeTag} 下没有 SSH 主机`);
                    return;
                  }
                  setBatchModalOpen(true, sshIds);
                }}
                className="px-1.5 py-0.5 rounded-[4px] bg-[var(--sig-emerald)]/15 text-[var(--sig-emerald)] hover:bg-[var(--sig-emerald)]/25 text-[10px] font-medium flex items-center gap-0.5 cursor-pointer"
                title={`对 #${activeTag} 全部 SSH 主机批量执行命令`}
              >
                <Layers className="w-2.5 h-2.5" />
                <span>批量执行</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTag(null)}
                className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer"
                title="清除标签筛选"
              >
                <X className="w-3 h-3" />
              </button>
            </>
          )}
        </div>
      )}

      {/* Collapsible Workspace Snapshots Strip */}
      {wsOpen && (
        <div className="mx-2.5 mb-1.5 p-2 rounded-[6px] bg-[var(--bg-void)] border border-[var(--sig-violet)]/35 space-y-1.5 text-[11px]">
          <div className="flex items-center justify-between text-[10.5px] text-[var(--text-secondary)]">
            <span className="font-semibold text-[var(--text-primary)] flex items-center gap-1">
              <FolderKanban className="w-3 h-3 text-[var(--sig-violet)]" />
              工作区快照
            </span>
            <span className="text-[9.5px] text-[var(--text-muted)]">一键启动多主机</span>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!wsDraftName.trim()) return;
              void saveCurrentWorkspace(wsDraftName).then(() => setWsDraftName(""));
            }}
            className="flex items-center gap-1"
          >
            <input
              type="text"
              value={wsDraftName}
              onChange={(e) => setWsDraftName(e.target.value)}
              placeholder="将当前已开会话存为工作区..."
              className="flex-1 h-6 px-2 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[10.5px] text-[var(--text-primary)] outline-none"
            />
            <button
              type="submit"
              className="h-6 px-2 rounded bg-[var(--sig-violet)] text-[var(--accent-fg)] text-[10px] font-semibold cursor-pointer shrink-0"
            >
              保存
            </button>
          </form>
          {(settings.workspaces ?? []).length === 0 ? (
            <div className="text-[10px] text-[var(--text-muted)] text-center py-1">
              打开多台主机后输入名称保存，下次一键全开
            </div>
          ) : (
            <div className="space-y-1 max-h-[120px] overflow-y-auto">
              {(settings.workspaces ?? []).map((ws) => (
                <div
                  key={ws.id}
                  className="px-2 py-1 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] flex items-center justify-between gap-1"
                >
                  <button
                    type="button"
                    onClick={() => void launchWorkspace(ws.id)}
                    className="flex-1 min-w-0 text-left flex items-center gap-1.5 hover:text-[var(--accent)] cursor-pointer"
                    title={`一键连接「${ws.name}」内的 ${ws.hostIds.length} 台主机`}
                  >
                    <Play className="w-2.5 h-2.5 text-[var(--sig-emerald)] fill-current shrink-0" />
                    <span className="truncate font-medium text-[var(--text-primary)]">{ws.name}</span>
                    <span className="text-[9.5px] font-mono-code text-[var(--text-muted)] shrink-0">
                      ({ws.hostIds.length})
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void deleteWorkspace(ws.id)}
                    className="p-0.5 rounded hover:bg-[var(--sig-crimson)]/15 text-[var(--text-muted)] hover:text-[var(--sig-crimson)] cursor-pointer"
                    title="删除工作区"
                  >
                    <Trash2 className="w-2.5 h-2.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Host List */}
      <div className="flex-1 overflow-y-auto px-2 py-1 space-y-2">
        {grouped.map(([groupName, items]) => {
          const collapsed = Boolean(collapsedGroups[groupName]);
          return (
            <div key={groupName}>
              <div className="group/grp flex items-center justify-between px-1.5 py-1">
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedGroups((prev) => ({ ...prev, [groupName]: !prev[groupName] }))
                  }
                  className="flex items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer min-w-0"
                >
                  {collapsed ? (
                    <ChevronRight className="w-3 h-3 shrink-0" />
                  ) : (
                    <ChevronDown className="w-3 h-3 shrink-0" />
                  )}
                  <span className="truncate">{groupName}</span>
                  <span className="tabular-nums text-[10px] text-[var(--text-muted)] ml-0.5">
                    ({items.length})
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void connectHostGroup(groupName)}
                  className="opacity-0 group-hover/grp:opacity-100 px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] hover:brightness-110 text-[10px] font-medium flex items-center gap-1 cursor-pointer transition-opacity shrink-0"
                  title={`一键连接「${groupName}」全部 ${items.length} 台主机`}
                >
                  <Play className="w-2.5 h-2.5 fill-current" />
                  <span>连接整组</span>
                </button>
              </div>

              {!collapsed && (
                <div className="space-y-0.5 mt-0.5">
                  {items.map((h) => {
                    const isOnline = connectedHostIds.has(h.id);
                    const isTelnet = h.protocol === "telnet";
                    const isSerial = h.protocol === "serial";
                    const probe = hostProbes[h.id];
                    return (
                      <div
                        key={h.id}
                        onClick={() => {
                          if (bulkMode) {
                            setBulkSelected((prev) => ({ ...prev, [h.id]: !prev[h.id] }));
                          }
                        }}
                        onDoubleClick={() => {
                          if (!bulkMode) void connectSavedHost(h);
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setHostCtxMenu({ x: e.clientX, y: e.clientY, host: h });
                        }}
                        className={`group px-2 py-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] border flex items-center gap-2 cursor-pointer transition-colors ${
                          bulkMode && bulkSelected[h.id]
                            ? "bg-[var(--accent-soft)]/50 border-[var(--accent)]/50"
                            : "border-transparent hover:border-[var(--border-hairline)]"
                        }`}
                      >
                        {bulkMode && (
                          <input
                            type="checkbox"
                            checked={Boolean(bulkSelected[h.id])}
                            onChange={() =>
                              setBulkSelected((prev) => ({ ...prev, [h.id]: !prev[h.id] }))
                            }
                            onClick={(e) => e.stopPropagation()}
                            className="accent-[var(--accent)] shrink-0 cursor-pointer"
                          />
                        )}
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: isOnline ? "#10B981" : h.colorTag }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1">
                            <span className="text-[12px] font-medium text-[var(--text-primary)] truncate">
                              {h.name}
                            </span>
                            {probe && (
                              <span
                                className={`px-1 rounded text-[9px] font-mono-code shrink-0 tabular-nums ${
                                  probe.reachable
                                    ? (probe.rttMs ?? 0) > 150
                                      ? "bg-[var(--sig-amber)]/15 text-[var(--sig-amber)]"
                                      : "bg-[var(--sig-emerald)]/15 text-[var(--sig-emerald)]"
                                    : "bg-[var(--sig-crimson)]/15 text-[var(--sig-crimson)]"
                                }`}
                                title={probe.error || `TCP RTT ${probe.rttMs ?? 0}ms`}
                              >
                                {probe.reachable ? `${probe.rttMs ?? 1}ms` : "离线"}
                              </span>
                            )}
                            {isTelnet ? (
                              <span className="px-1 rounded text-[9px] font-mono-code bg-[var(--sig-amber)]/15 text-[var(--sig-amber)] shrink-0">
                                TELNET
                              </span>
                            ) : isSerial ? (
                              <span className="px-1 rounded text-[9px] font-mono-code bg-[var(--sig-emerald)]/15 text-[var(--sig-emerald)] shrink-0">
                                SERIAL
                              </span>
                            ) : h.authType === "private_key" ? (
                              <KeyRound className="w-2.5 h-2.5 text-[var(--sig-amber)] shrink-0" />
                            ) : (
                              <Lock className="w-2.5 h-2.5 text-[var(--text-muted)] shrink-0" />
                            )}
                          </div>
                          <div className="text-[10.5px] font-mono-code text-[var(--text-muted)] truncate tabular-nums">
                            {isTelnet
                              ? `telnet://${h.host}:${h.port}`
                              : isSerial
                                ? `${h.host} @ ${h.serialBaud ?? 115200} bps`
                                : `${h.username}@${h.host}:${h.port}`}
                          </div>
                        </div>

                        <div className="opacity-0 group-hover:opacity-100 flex items-center gap-0.5 transition-opacity shrink-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void connectSavedHost(h);
                            }}
                            className="p-1 rounded hover:bg-[var(--accent-soft)] text-[var(--accent)] cursor-pointer"
                            title="连接"
                          >
                            <Play className="w-3 h-3 fill-current" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void cloneHost(h);
                            }}
                            className="p-1 rounded hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)] cursor-pointer"
                            title="克隆主机"
                          >
                            <Copy className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openHostModal(h);
                            }}
                            className="p-1 rounded hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)] cursor-pointer"
                            title="编辑"
                          >
                            <Edit3 className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmDeleteHost(h);
                            }}
                            className="p-1 rounded hover:bg-[var(--sig-crimson)]/15 text-[var(--sig-crimson)] cursor-pointer"
                            title="删除"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}

        {grouped.length === 0 && (
          <div className="px-3 py-6 text-center space-y-2">
            <Server className="w-7 h-7 mx-auto text-[var(--text-muted)]" />
            <p className="text-[11.5px] text-[var(--text-secondary)]">暂无匹配的服务器</p>
            <button
              type="button"
              onClick={() => openHostModal(null)}
              className="text-[11.5px] text-[var(--accent)] hover:underline cursor-pointer"
            >
              添加第一台主机
            </button>
          </div>
        )}
      </div>

      {/* Bulk Selection Action Bar */}
      {bulkMode && (
        <div className="px-2 py-1.5 border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)]/85 space-y-1.5">
          <div className="flex items-center justify-between text-[10.5px] text-[var(--text-secondary)]">
            <span>已选 {bulkSelectedIds.length} 台主机</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  const next: Record<string, boolean> = {};
                  for (const [, list] of grouped) {
                    for (const h of list) next[h.id] = true;
                  }
                  setBulkSelected(next);
                }}
                className="text-[var(--accent)] hover:underline cursor-pointer"
              >
                全选
              </button>
              <button
                type="button"
                onClick={() => setBulkSelected({})}
                className="text-[var(--text-muted)] hover:underline cursor-pointer"
              >
                清空
              </button>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-1">
            <button
              type="button"
              disabled={bulkSelectedIds.length === 0}
              onClick={() => {
                const sshIds = hosts
                  .filter((h) => bulkSelected[h.id] && (h.protocol || "ssh") === "ssh")
                  .map((h) => h.id);
                if (sshIds.length === 0) {
                  toast.info("请至少选择一台 SSH 主机");
                  return;
                }
                setBatchModalOpen(true, sshIds);
              }}
              className="h-6 rounded-[4px] bg-[var(--accent)] text-[var(--accent-fg)] disabled:opacity-40 text-[10.5px] font-semibold flex items-center justify-center gap-1 cursor-pointer"
            >
              <Layers className="w-3 h-3" />
              <span>批量执行</span>
            </button>
            <button
              type="button"
              disabled={bulkSelectedIds.length === 0 || probingHosts}
              onClick={() => void probeAllHosts(bulkSelectedIds)}
              className="h-6 rounded-[4px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[var(--sig-emerald)] disabled:opacity-40 text-[10.5px] flex items-center justify-center gap-1 cursor-pointer"
            >
              <Activity className="w-3 h-3" />
              <span>测速</span>
            </button>
            <button
              type="button"
              disabled={bulkSelectedIds.length === 0}
              onClick={() => {
                void exportSshConfig({ hostIds: bulkSelectedIds, includeNotes: true })
                  .then((cfg) => bridge.copyText(cfg))
                  .then(() =>
                    toast.success(`已复制 ${bulkSelectedIds.length} 台主机的 OpenSSH 配置到剪贴板`)
                  )
                  .catch((err) => toast.error(`导出配置失败: ${String(err)}`));
              }}
              className="h-6 rounded-[4px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[var(--text-primary)] disabled:opacity-40 text-[10.5px] flex items-center justify-center gap-1 cursor-pointer"
            >
              <FileDown className="w-3 h-3" />
              <span>导出</span>
            </button>
          </div>
        </div>
      )}

      {/* Footer quick launchers */}
      <div className="p-2 border-t border-[var(--border-hairline)] grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => openDemoSession()}
          className="h-7 px-2 rounded-[5px] bg-[var(--sig-emerald)]/12 border border-[var(--sig-emerald)]/30 text-[var(--sig-emerald)] hover:bg-[var(--sig-emerald)]/20 text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer"
        >
          <Sparkles className="w-3 h-3" />
          <span>演示服务器</span>
        </button>
        {isOhosRuntime() ? (
          <button
            type="button"
            onClick={() => openSftpTab()}
            className="h-7 px-2 rounded-[5px] bg-[var(--accent-soft)] border border-[var(--accent)]/30 text-[var(--accent)] hover:brightness-110 text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer"
          >
            <ArrowLeftRight className="w-3 h-3" />
            <span>SFTP 双栏</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void openLocalSession()}
            className="h-7 px-2 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer"
          >
            <Terminal className="w-3 h-3" />
            <span>本地终端</span>
          </button>
        )}
      </div>

      {/* Host Item Context Menu */}
      {hostCtxMenu && (
        <div
          style={{
            left: Math.min(hostCtxMenu.x, window.innerWidth - 205),
            top: Math.min(hostCtxMenu.y, window.innerHeight - 280),
          }}
          className="fixed z-50 w-[196px] py-1 rounded-[7px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] shadow-xl text-[12px]"
        >
          <button
            type="button"
            onClick={() => void connectSavedHost(hostCtxMenu.host)}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--accent)] font-medium cursor-pointer text-left"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>连接主机</span>
          </button>
          {hostCtxMenu.host.protocol !== "telnet" && hostCtxMenu.host.protocol !== "serial" && (
            <button
              type="button"
              onClick={async () => {
                const targetHost = hostCtxMenu.host;
                const before = new Set(Object.keys(useAppStore.getState().sessions));
                await connectSavedHost(targetHost);
                const created = Object.values(useAppStore.getState().sessions).find(
                  (s) => !before.has(s.sessionId) && s.protocol !== "telnet" && s.protocol !== "serial"
                );
                if (created) openSftpTab(created.sessionId);
              }}
              className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
            >
              <ArrowLeftRight className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>连接并打开 SFTP 双栏</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => openHostModal(hostCtxMenu.host)}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <Edit3 className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
            <span>编辑连接</span>
          </button>
          <button
            type="button"
            onClick={() => void cloneHost(hostCtxMenu.host)}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
            <span>克隆副本</span>
          </button>
          <button
            type="button"
            onClick={() => {
              void exportSshConfig({ hostIds: [hostCtxMenu.host.id], includeNotes: true })
                .then((txt) => bridge.copyText(txt))
                .then(() => toast.success(`已复制「${hostCtxMenu.host.name}」OpenSSH 配置`))
                .catch((err) => toast.error(`导出失败: ${String(err)}`));
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <FileCode2 className="w-3.5 h-3.5 text-[var(--sig-emerald)]" />
            <span>复制 OpenSSH 配置</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = hostCtxMenu.host;
              void exportXshellXsh(target.id)
                .then(async (xsh) => {
                  const defaultName = `${target.name || target.host}.xsh`;
                  const saved = await bridge.saveTextWithPicker(defaultName, xsh, [
                    { name: "Session File (.xsh)", extensions: ["xsh"] },
                  ]);
                  if (saved) toast.success(`已导出 .xsh → ${saved}`);
                })
                .catch((err) => toast.error(`导出 .xsh 失败: ${String(err)}`));
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <FileDown className="w-3.5 h-3.5 text-[var(--sig-amber)]" />
            <span>导出为 .xsh 会话</span>
          </button>
          <div className="my-1 h-px bg-[var(--border-hairline)]" />
          <button
            type="button"
            onClick={() => setConfirmDeleteHost(hostCtxMenu.host)}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--sig-crimson)]/15 text-[var(--sig-crimson)] cursor-pointer text-left"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>删除主机</span>
          </button>
        </div>
      )}

      {/* Host Delete Confirmation Modal */}
      {confirmDeleteHost && (
        <div
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setConfirmDeleteHost(null);
          }}
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="w-full max-w-[360px] rounded-[10px] bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-2xl p-4 space-y-3">
            <div className="text-[13px] font-semibold text-[var(--sig-crimson)]">
              确认删除主机「{confirmDeleteHost.name}」？
            </div>
            <p className="text-[11.5px] font-mono-code text-[var(--text-secondary)]">
              {confirmDeleteHost.username}@{confirmDeleteHost.host}:{confirmDeleteHost.port}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteHost(null)}
                className="h-7 px-3 rounded-[5px] border border-[var(--border-strong)] text-[11.5px] text-[var(--text-secondary)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={async () => {
                  const id = confirmDeleteHost.id;
                  setConfirmDeleteHost(null);
                  await removeHost(id);
                }}
                className="h-7 px-3 rounded-[5px] bg-[var(--sig-crimson)] text-white text-[11.5px] font-semibold cursor-pointer"
              >
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
