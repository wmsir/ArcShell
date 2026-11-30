import React, { useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Edit3,
  FileDown,
  KeyRound,
  Lock,
  Play,
  Plus,
  Search,
  Server,
  Sparkles,
  Terminal,
  Trash2,
  Zap,
} from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import type { HostPublicView } from "../types";

export const HostSidebar: React.FC = () => {
  const {
    hosts,
    sessions,
    connectSavedHost,
    quickConnect,
    openHostModal,
    removeHost,
    importSshConfig,
    openDemoSession,
    openLocalSession,
  } = useAppStore();

  const [query, setQuery] = useState("");
  const [quickInput, setQuickInput] = useState("");
  const [quickPass, setQuickPass] = useState("");
  const [showQuickPass, setShowQuickPass] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  const connectedHostIds = useMemo(() => {
    const set = new Set<string>();
    Object.values(sessions).forEach((s) => {
      if (s.hostId && s.status === "connected") set.add(s.hostId);
    });
    return set;
  }, [sessions]);

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = hosts.filter(
      (h) =>
        !q ||
        h.name.toLowerCase().includes(q) ||
        h.host.toLowerCase().includes(q) ||
        h.username.toLowerCase().includes(q) ||
        h.group.toLowerCase().includes(q)
    );
    const map = new Map<string, HostPublicView[]>();
    for (const h of filtered) {
      const g = h.group || "Default";
      const arr = map.get(g) || [];
      arr.push(h);
      map.set(g, arr);
    }
    return Array.from(map.entries());
  }, [hosts, query]);

  const handleQuickConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = quickInput.trim();
    if (!raw) return;
    // Parse [user@]host[:port]
    let user = "root";
    let rest = raw;
    if (raw.includes("@")) {
      const [u, r] = raw.split("@", 2);
      if (u) user = u;
      rest = r;
    }
    let host = rest;
    let port = 22;
    if (rest.includes(":")) {
      const [h, p] = rest.split(":", 2);
      host = h;
      const parsedPort = Number(p);
      if (parsedPort > 0 && parsedPort <= 65535) port = parsedPort;
    }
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

  return (
    <div className="flex flex-col h-full bg-[var(--bg-surface)] select-none">
      {/* Header */}
      <div className="px-3 py-2.5 border-b border-[var(--border-hairline)] flex items-center justify-between">
        <span className="text-[12px] font-semibold text-[var(--text-primary)] tracking-wide">
          服务器资产
        </span>
        <div className="flex items-center gap-1">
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
            onClick={() => openHostModal(null)}
            className="p-1 rounded bg-[var(--accent-soft)] text-[var(--accent)] hover:brightness-110 cursor-pointer"
            title="新增服务器连接"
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
        <div className="flex items-center gap-1">
          <div className="relative flex-1">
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
            className="h-7 px-2 rounded-[5px] bg-[var(--accent)] text-[#06101B] text-[11px] font-semibold hover:brightness-110 cursor-pointer shrink-0"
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

      {/* Search */}
      <div className="px-2.5 pt-2 pb-1">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="筛选主机名 / IP / 分组..."
            className="w-full h-7 pl-8 pr-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--border-strong)] outline-none text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
        </div>
      </div>

      {/* Host List */}
      <div className="flex-1 overflow-y-auto px-2 py-1 space-y-2">
        {grouped.map(([groupName, items]) => {
          const collapsed = Boolean(collapsedGroups[groupName]);
          return (
            <div key={groupName}>
              <button
                type="button"
                onClick={() =>
                  setCollapsedGroups((prev) => ({ ...prev, [groupName]: !prev[groupName] }))
                }
                className="w-full flex items-center justify-between px-1.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <span className="flex items-center gap-1">
                  {collapsed ? (
                    <ChevronRight className="w-3 h-3" />
                  ) : (
                    <ChevronDown className="w-3 h-3" />
                  )}
                  {groupName}
                </span>
                <span className="tabular-nums text-[10px] text-[var(--text-muted)]">
                  {items.length}
                </span>
              </button>

              {!collapsed && (
                <div className="space-y-0.5 mt-0.5">
                  {items.map((h) => {
                    const isOnline = connectedHostIds.has(h.id);
                    return (
                      <div
                        key={h.id}
                        onDoubleClick={() => void connectSavedHost(h)}
                        className="group px-2 py-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] border border-transparent hover:border-[var(--border-hairline)] flex items-center gap-2 cursor-pointer transition-colors"
                      >
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: isOnline ? "#10B981" : h.colorTag }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1">
                            <span className="text-[12px] font-medium text-[var(--text-primary)] truncate">
                              {h.name}
                            </span>
                            {h.authType === "private_key" ? (
                              <KeyRound className="w-2.5 h-2.5 text-[var(--sig-amber)] shrink-0" />
                            ) : (
                              <Lock className="w-2.5 h-2.5 text-[var(--text-muted)] shrink-0" />
                            )}
                          </div>
                          <div className="text-[10.5px] font-mono-code text-[var(--text-muted)] truncate tabular-nums">
                            {h.username}@{h.host}:{h.port}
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
                              void removeHost(h.id);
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

      {/* Footer quick launchers */}
      <div className="p-2 border-t border-[var(--border-hairline)] grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={openDemoSession}
          className="h-7 px-2 rounded-[5px] bg-[var(--sig-emerald)]/12 border border-[var(--sig-emerald)]/30 text-[var(--sig-emerald)] hover:bg-[var(--sig-emerald)]/20 text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer"
        >
          <Sparkles className="w-3 h-3" />
          <span>演示服务器</span>
        </button>
        <button
          type="button"
          onClick={openLocalSession}
          className="h-7 px-2 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer"
        >
          <Terminal className="w-3 h-3" />
          <span>本地终端</span>
        </button>
      </div>
    </div>
  );
};
