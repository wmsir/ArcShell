import React, { useEffect, useMemo, useRef, useState } from "react";
import { Archive, ArrowLeftRight, Cable, Cloud, Code2, Cpu, ExternalLink, FolderKanban, Info, Keyboard, KeyRound, Layers, Lock, Maximize2, Play, Search, Server, Sparkles, Terminal, X, Zap } from "lucide-react";
import { extractTemplateVariables } from "../lib/format";
import { isOhosRuntime } from "../lib/bridge";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";

type PaletteItem = {
  id: string;
  kind: string;
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  run: () => void;
};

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
    setKeyManagerOpen,
    openSftpTab,
    openSftpWindow,
    openSettingsTab,
    setShortcutsOpen,
    setAboutOpen,
    togglePaneLock,
    updateSettings,
    toggleAi,
    setBatchModalOpen,
    probeAllHosts,
    toggleZenMode,
    launchWorkspace,
    settings,
  } = useAppStore(
    useShallow((s) => ({
      commandPaletteOpen: s.commandPaletteOpen,
      setCommandPaletteOpen: s.setCommandPaletteOpen,
      hosts: s.hosts,
      snippets: s.snippets,
      connectSavedHost: s.connectSavedHost,
      openDemoSession: s.openDemoSession,
      openLocalSession: s.openLocalSession,
      sendCommandToActive: s.sendCommandToActive,
      setSnippetVarPrompt: s.setSnippetVarPrompt,
      splitActivePane: s.splitActivePane,
      toggleTelemetry: s.toggleTelemetry,
      setSidebarView: s.setSidebarView,
      setKeyManagerOpen: s.setKeyManagerOpen,
      openSftpTab: s.openSftpTab,
      openSftpWindow: s.openSftpWindow,
      openSettingsTab: s.openSettingsTab,
      setShortcutsOpen: s.setShortcutsOpen,
      setAboutOpen: s.setAboutOpen,
      togglePaneLock: s.togglePaneLock,
      updateSettings: s.updateSettings,
      toggleAi: s.toggleAi,
      setBatchModalOpen: s.setBatchModalOpen,
      probeAllHosts: s.probeAllHosts,
      toggleZenMode: s.toggleZenMode,
      launchWorkspace: s.launchWorkspace,
      settings: s.settings,
    }))
  );

  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (commandPaletteOpen) {
      setQuery("");
      setSelectedIdx(0);
    }
  }, [commandPaletteOpen]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list: PaletteItem[] = [];

    list.push({
      id: "act-ai-assistant",
      kind: "AI",
      title: "打开应用内 AI 运维助手 (Ctrl+I)",
      subtitle: "BYOK 直连 DeepSeek / 通义千问 / OpenAI / Ollama，自动脱敏生成与诊断命令",
      icon: <Sparkles className="w-4 h-4 text-[var(--sig-violet)]" />,
      run: () => toggleAi(),
    });
    list.push({
      id: "act-batch-exec",
      kind: "Cluster",
      title: "打开多机批量执行 & 集群巡检台 (Ctrl+Shift+B)",
      subtitle: "按分组多选主机并发执行巡检命令，实时汇总结果并导出 Markdown / CSV 报告",
      icon: <Layers className="w-4 h-4 text-[var(--accent)]" />,
      run: () => setBatchModalOpen(true),
    });
    list.push({
      id: "act-cloud-sync",
      kind: "Sync",
      title: "端到端加密云同步设置 (WebDAV E2EE)",
      subtitle: "跨 Windows / macOS / Linux / 鸿蒙全端安全同步加密主机库与片段",
      icon: <Cloud className="w-4 h-4 text-[var(--accent)]" />,
      run: () => openSettingsTab("sync"),
    });
    list.push({
      id: "act-zen-mode",
      kind: "View",
      title: "切换全屏专注模式 (Alt+Z)",
      subtitle: "一键隐藏侧边栏与辅助工具栏，让终端独占全部视野",
      icon: <Maximize2 className="w-4 h-4 text-[var(--sig-violet)]" />,
      run: () => toggleZenMode(),
    });
    for (const ws of settings.workspaces ?? []) {
      list.push({
        id: `ws-${ws.id}`,
        kind: "Workspace",
        title: `启动工作区：${ws.name}`,
        subtitle: `一键打开 ${ws.hostIds.length} 台主机${ws.openSftp ? " + SFTP 工作区" : ""}`,
        icon: <FolderKanban className="w-4 h-4 text-[var(--sig-violet)]" />,
        run: () => void launchWorkspace(ws.id),
      });
    }
    list.push({
      id: "act-probe-hosts",
      kind: "Network",
      title: "批量 TCP 连通探活与延迟检测",
      subtitle: "并发探测主机资产库中所有服务器的 TCP 端口连通性与 RTT 毫秒延迟",
      icon: <Zap className="w-4 h-4 text-[var(--sig-emerald)]" />,
      run: () => void probeAllHosts(),
    });
    list.push({
      id: "act-sftp",
      kind: "SFTP",
      title: "打开 SFTP 双栏文件传输工作区 (Alt+F)",
      subtitle: "本地与远程大表格对比、同步浏览、多选拖拽与传输队列管理",
      icon: <ArrowLeftRight className="w-4 h-4 text-[var(--accent)]" />,
      run: () => openSftpTab(),
    });
    list.push({
      id: "act-sftp-window",
      kind: "File",
      title: "在独立窗口打开 SFTP 双栏文件传输",
      subtitle: "将 SFTP 双栏传输作为独立桌面窗口打开并共享实时 SSH 会话",
      icon: <ExternalLink className="w-4 h-4 text-[var(--accent)]" />,
      run: () => void openSftpWindow(),
    });
    list.push({
      id: "act-backup-export",
      kind: "Backup",
      title: "导出 SSH 配置 / 全量备份迁移",
      subtitle: "导出 OpenSSH ssh_config、.xsh 会话文件或 AES-256-GCM 加密迁移包",
      icon: <Archive className="w-4 h-4 text-[var(--sig-emerald)]" />,
      run: () => openSettingsTab("backup"),
    });
    list.push({
      id: "act-mcp",
      kind: "AI / MCP",
      title: "配置 AI / MCP 大模型调用接口",
      subtitle: "启用本地 Streamable HTTP / arcshell-mcp Stdio 协议与令牌管理",
      icon: <Cpu className="w-4 h-4 text-[var(--sig-emerald)]" />,
      run: () => openSettingsTab("mcp"),
    });
    list.push({
      id: "act-shortcuts",
      kind: "Help",
      title: "查看全部快捷键一览 (Ctrl+/)",
      subtitle: "浏览全局工作区、终端窗格与 SFTP 双栏文件管理快捷键",
      icon: <Keyboard className="w-4 h-4 text-[var(--accent)]" />,
      run: () => setShortcutsOpen(true),
    });
    list.push({
      id: "act-about",
      kind: "Help",
      title: "关于 ArcShell · 检查更新与导出脱敏诊断包",
      subtitle: "查看版本信息、授权状态、检测国内镜像更新或导出脱敏日志报告",
      icon: <Info className="w-4 h-4 text-[var(--accent)]" />,
      run: () => setAboutOpen(true),
    });
    list.push({
      id: "act-demo",
      kind: "Action",
      title: "启动交互式演示服务器 (Demo Prod 01)",
      subtitle: "免配置体验终端、SFTP 拖拽与服务器监控大盘",
      icon: <Sparkles className="w-4 h-4 text-[var(--sig-emerald)]" />,
      run: () => openDemoSession(),
    });
    if (!isOhosRuntime()) {
      list.push({
        id: "act-local",
        kind: "Action",
        title: "新建本地终端 (PowerShell / Bash)",
        subtitle: "打开原生本机 PTY 终端标签",
        icon: <Terminal className="w-4 h-4 text-[var(--sig-violet)]" />,
        run: () => openLocalSession(),
      });
    }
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
      title: "打开 SSH 隧道转发面板 (-L / -R / -D)",
      subtitle: "管理本地转发、远程反向转发与 SOCKS5 动态代理",
      icon: <Cable className="w-4 h-4 text-[var(--accent)]" />,
      run: () => setSidebarView("tunnels"),
    });
    list.push({
      id: "act-keys",
      kind: "Security",
      title: "打开用户密钥管理器 (Key Manager & ssh-copy-id)",
      subtitle: "生成 Ed25519 / RSA 密钥对并一键部署公钥至服务器",
      icon: <KeyRound className="w-4 h-4 text-[var(--sig-amber)]" />,
      run: () => setKeyManagerOpen(true),
    });
    list.push({
      id: "act-compose",
      kind: "Workbench",
      title: "切换命令行编排栏 (Alt+C)",
      subtitle: "支持多行命令编排、历史搜索与全部会话广播",
      icon: <Terminal className="w-4 h-4 text-[var(--accent)]" />,
      run: () => {
        const cur = useAppStore.getState().settings.composeBarOpen;
        void updateSettings({ composeBarOpen: !cur });
      },
    });
    list.push({
      id: "act-quickbar",
      kind: "Workbench",
      title: "切换快捷命令栏 (Alt+Q)",
      subtitle: "顶部单行收藏命令速发栏",
      icon: <Zap className="w-4 h-4 text-[var(--sig-amber)]" />,
      run: () => {
        const cur = useAppStore.getState().settings.quickCommandBarOpen;
        void updateSettings({ quickCommandBarOpen: !cur });
      },
    });
    list.push({
      id: "act-lock",
      kind: "Security",
      title: "锁定 / 解锁当前终端窗格输入 (Alt+Shift+L)",
      subtitle: "防止生产环境误敲键盘或误粘贴",
      icon: <Lock className="w-4 h-4 text-[var(--sig-crimson)]" />,
      run: () => togglePaneLock(),
    });
    list.push({
      id: "act-replay",
      kind: "Audit",
      title: "会话录像与审计回放 (Asciicast v2)",
      subtitle: "查看或回放已录制的终端操作录像",
      icon: <Code2 className="w-4 h-4 text-[var(--sig-violet)]" />,
      run: () => useAppStore.getState().setReplayModalOpen(true),
    });

    const hostItems: PaletteItem[] = hosts.map((h) => ({
      id: `host-${h.id}`,
      kind: h.protocol === "serial" ? "Serial" : h.protocol === "telnet" ? "Telnet" : "SSH Host",
      title: h.name,
      subtitle:
        h.protocol === "serial"
          ? `${h.host} @ ${h.serialBaud || 115200} (${h.group})`
          : `${h.username ? `${h.username}@` : ""}${h.host}:${h.port} (${h.group})`,
      icon: <Server className="w-4 h-4 text-[var(--accent)]" />,
      run: () => void connectSavedHost(h),
    }));

    const snippetItems: PaletteItem[] = snippets.map((s) => ({
      id: `snp-${s.id}`,
      kind: "Snippet",
      title: s.title,
      subtitle: s.command,
      icon: <Code2 className="w-4 h-4 text-[var(--sig-amber)]" />,
      run: () => {
        const vars = extractTemplateVariables(s.command);
        if (vars.length > 0) setSnippetVarPrompt({ snippet: s, scope: "pane" });
        else void sendCommandToActive(s.command, s.autoEnter);
      },
    }));

    if (!q) {
      return [
        ...hostItems.slice(0, 6),
        ...snippetItems.slice(0, 4),
        ...list.slice(0, 8),
      ];
    }
    const all = [...hostItems, ...snippetItems, ...list];
    return all
      .filter(
        (it) =>
          it.title.toLowerCase().includes(q) ||
          it.subtitle.toLowerCase().includes(q) ||
          it.kind.toLowerCase().includes(q)
      )
      .slice(0, 16);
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
    setKeyManagerOpen,
    openSftpTab,
    openSftpWindow,
    openSettingsTab,
    setShortcutsOpen,
    setAboutOpen,
    togglePaneLock,
    updateSettings,
  ]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  useEffect(() => {
    if (selectedIdx >= items.length && items.length > 0) {
      setSelectedIdx(items.length - 1);
    }
  }, [items.length, selectedIdx]);

  useEffect(() => {
    itemRefs.current[selectedIdx]?.scrollIntoView({ block: "nearest" });
  }, [selectedIdx]);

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
              if (e.key === "Escape") {
                setCommandPaletteOpen(false);
              } else if (e.key === "ArrowDown") {
                if (items.length > 0) {
                  e.preventDefault();
                  setSelectedIdx((prev) => (prev + 1) % items.length);
                }
              } else if (e.key === "ArrowUp") {
                if (items.length > 0) {
                  e.preventDefault();
                  setSelectedIdx((prev) => (prev - 1 + items.length) % items.length);
                }
              } else if (e.key === "Enter") {
                const chosen = items[selectedIdx] ?? items[0];
                if (chosen) {
                  e.preventDefault();
                  chosen.run();
                  setCommandPaletteOpen(false);
                }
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
          {items.map((item, idx) => {
            const active = idx === selectedIdx;
            return (
              <button
                key={item.id}
                ref={(el) => {
                  itemRefs.current[idx] = el;
                }}
                type="button"
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => {
                  item.run();
                  setCommandPaletteOpen(false);
                }}
                className={`w-full px-3.5 py-2.5 flex items-center gap-3 text-left cursor-pointer transition-colors ${
                  active
                    ? "bg-[var(--accent-soft)] ring-1 ring-inset ring-[var(--accent)]/40"
                    : "hover:bg-[var(--bg-hover)]"
                }`}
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
            );
          })}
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
