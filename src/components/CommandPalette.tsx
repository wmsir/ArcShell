import React, { useEffect, useMemo, useState } from "react";
import { Cable, Code2, Play, Search, Server, Sparkles, Terminal, X } from "lucide-react";
import { extractTemplateVariables } from "../lib/format";
import { useAppStore } from "../store/useAppStore";

export const CommandPalette: React.FC = () => {
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    hosts,
    snippets,
    connectSavedHost,
    openDemoSession,
    openLocalSession,
    sendCommandToActive,
    setSnippetVarPrompt,
    splitActivePane,
    toggleTelemetry,
    setSidebarView,
  } = useAppStore();

  const [query, setQuery] = useState("");

  useEffect(() => {
    if (commandPaletteOpen) setQuery("");
  }, [commandPaletteOpen]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list: Array<{
      id: string;
      kind: string;
      title: string;
      subtitle: string;
      icon: React.ReactNode;
      run: () => void;
    }> = [];

    list.push({
      id: "act-demo",
      kind: "Action",
      title: "启动交互式演示服务器 (Demo Prod 01)",
      subtitle: "免配置体验终端、SFTP 拖拽与服务器监控大盘",
      icon: <Sparkles className="w-4 h-4 text-[var(--sig-emerald)]" />,
      run: () => openDemoSession(),
    });
    list.push({
      id: "act-local",
      kind: "Action",
      title: "新建本地终端 (PowerShell / Bash)",
      subtitle: "打开原生本机 PTY 终端标签",
      icon: <Terminal className="w-4 h-4 text-[var(--sig-violet)]" />,
      run: () => openLocalSession(),
    });
    list.push({
      id: "act-split-h",
      kind: "Layout",
      title: "左右分屏当前终端",
      subtitle: "在当前会话右侧新建联动终端窗格",
      icon: <Terminal className="w-4 h-4 text-[var(--accent)]" />,
      run: () => splitActivePane("horizontal"),
    });
    list.push({
      id: "act-telemetry",
      kind: "View",
      title: "切换服务器负载仪表盘展开/收起",
      subtitle: "查看 CPU / 内存 / 网卡 / 磁盘与进程列表",
      icon: <Play className="w-4 h-4 text-[var(--sig-emerald)]" />,
      run: () => toggleTelemetry(),
    });
    list.push({
      id: "act-tunnels",
      kind: "View",
      title: "打开 SSH 本地端口转发面板 (-L)",
      subtitle: "管理 SSH 隧道映射、实时连接数与吞吐量",
      icon: <Cable className="w-4 h-4 text-[var(--accent)]" />,
      run: () => setSidebarView("tunnels"),
    });

    for (const h of hosts) {
      list.push({
        id: `host-${h.id}`,
        kind: "SSH Host",
        title: h.name,
        subtitle: `${h.username}@${h.host}:${h.port} (${h.group})`,
        icon: <Server className="w-4 h-4 text-[var(--accent)]" />,
        run: () => void connectSavedHost(h),
      });
    }

    for (const s of snippets) {
      list.push({
        id: `snp-${s.id}`,
        kind: "Snippet",
        title: s.title,
        subtitle: s.command,
        icon: <Code2 className="w-4 h-4 text-[var(--sig-amber)]" />,
        run: () => {
          const vars = extractTemplateVariables(s.command);
          if (vars.length > 0) setSnippetVarPrompt({ snippet: s, broadcast: false });
          else void sendCommandToActive(s.command, s.autoEnter);
        },
      });
    }

    if (!q) return list.slice(0, 14);
    return list
      .filter(
        (it) =>
          it.title.toLowerCase().includes(q) ||
          it.subtitle.toLowerCase().includes(q) ||
          it.kind.toLowerCase().includes(q)
      )
      .slice(0, 14);
  }, [
    query,
    hosts,
    snippets,
    connectSavedHost,
    openDemoSession,
    openLocalSession,
    sendCommandToActive,
    setSnippetVarPrompt,
    splitActivePane,
    toggleTelemetry,
    setSidebarView,
  ]);

  if (!commandPaletteOpen) return null;

  return (
    <div
      onClick={() => setCommandPaletteOpen(false)}
      className="fixed inset-0 z-50 bg-black/60 flex items-start justify-center pt-[12vh] px-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[580px] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl overflow-hidden"
      >
        <div className="h-11 px-3.5 border-b border-[var(--border-hairline)] flex items-center gap-2.5 bg-[var(--bg-elevated)]">
          <Search className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setCommandPaletteOpen(false);
              if (e.key === "Enter" && items[0]) {
                items[0].run();
                setCommandPaletteOpen(false);
              }
            }}
            placeholder="搜索 SSH 主机、命令片段或快捷操作..."
            className="flex-1 bg-transparent outline-none text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(false)}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[360px] overflow-y-auto divide-y divide-[var(--border-hairline)]/60">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                item.run();
                setCommandPaletteOpen(false);
              }}
              className="w-full px-3.5 py-2.5 flex items-center gap-3 hover:bg-[var(--bg-hover)] text-left cursor-pointer transition-colors"
            >
              <span className="shrink-0">{item.icon}</span>
              <div className="min-w-0 flex-1">
                <div className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                  {item.title}
                </div>
                <div className="text-[11px] font-mono-code text-[var(--text-muted)] truncate">
                  {item.subtitle}
                </div>
              </div>
              <span className="text-[10px] font-mono-code px-1.5 py-0.5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[var(--text-secondary)] shrink-0">
                {item.kind}
              </span>
            </button>
          ))}
          {items.length === 0 && (
            <div className="py-8 text-center text-[12px] text-[var(--text-muted)]">
              无匹配项
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
