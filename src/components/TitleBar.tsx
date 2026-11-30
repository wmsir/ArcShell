import React from "react";
import {
  Command,
  Cpu,
  Minus,
  Plus,
  Search,
  Settings,
  Sparkles,
  Square,
  SunMoon,
  Terminal,
  X,
} from "lucide-react";
import { bridge } from "../lib/bridge";
import { useAppStore } from "../store/useAppStore";

export const TitleBar: React.FC = () => {
  const {
    tabs,
    activeTabId,
    setActiveTab,
    closeTab,
    openDemoSession,
    openLocalSession,
    openHostModal,
    setCommandPaletteOpen,
    setSettingsOpen,
    cycleUiTheme,
    settings,
  } = useAppStore();

  return (
    <header
      data-tauri-drag-region
      className="h-[38px] shrink-0 flex items-center bg-[var(--bg-surface)] border-b border-[var(--border-hairline)] select-none"
    >
      {/* Brand mark */}
      <div
        data-tauri-drag-region
        className="flex items-center gap-2 pl-3 pr-2.5 h-full border-r border-[var(--border-hairline)] shrink-0"
      >
        <svg className="w-5 h-5 shrink-0" viewBox="0 0 64 64" fill="none">
          <rect
            x="4"
            y="4"
            width="56"
            height="56"
            rx="14"
            fill="#0B0E14"
            stroke="#2E3B52"
            strokeWidth="2.5"
          />
          <path
            d="M22 15A18 18 0 0 1 50 32"
            stroke="#38BDF8"
            strokeOpacity="0.4"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          <path
            d="M18 23L29 32L18 41"
            stroke="#38BDF8"
            strokeWidth="4.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M33 41H46" stroke="#E6EDF7" strokeWidth="4.5" strokeLinecap="round" />
          <circle cx="46" cy="20" r="3.5" fill="#10B981" />
        </svg>
        <span className="text-[12.5px] font-semibold tracking-tight text-[var(--text-primary)]">
          ArcShell
        </span>
      </div>

      {/* Quick Connect Command Trigger */}
      <button
        type="button"
        onClick={() => setCommandPaletteOpen(true)}
        className="mx-2 h-[24px] px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] flex items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors shrink-0 cursor-pointer"
        title="快速连接 / 命令面板 (Ctrl+K)"
      >
        <Search className="w-3 h-3 text-[var(--accent)]" />
        <span className="hidden sm:inline">快速连接 / 搜索</span>
        <kbd className="ml-1 px-1 py-0.2 rounded text-[10px] font-mono-code bg-[var(--bg-elevated)] text-[var(--text-muted)] border border-[var(--border-hairline)] flex items-center gap-0.5">
          <Command className="w-2.5 h-2.5" />K
        </kbd>
      </button>

      {/* Session Tab Strip */}
      <div
        data-tauri-drag-region
        className="flex-1 flex items-end h-full overflow-x-auto overflow-y-hidden gap-0.5 pt-1 pr-2 min-w-0"
      >
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          return (
            <div
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`group relative h-[32px] max-w-[190px] min-w-[110px] px-2.5 rounded-t-[6px] flex items-center gap-1.5 text-[12px] cursor-pointer border-t border-x transition-colors shrink-0 ${
                active
                  ? "bg-[var(--bg-void)] border-[var(--border-hairline)] text-[var(--text-primary)] font-medium"
                  : "bg-transparent border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
              }`}
            >
              {active && (
                <span
                  className="absolute top-0 left-2 right-2 h-[2px] rounded-full"
                  style={{ backgroundColor: tab.colorTag }}
                />
              )}
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: tab.colorTag }}
              />
              <span className="truncate flex-1">{tab.title}</span>
              {tab.broadcastMode && (
                <span
                  className="px-1 rounded text-[9px] font-mono-code bg-[var(--sig-amber)]/20 text-[var(--sig-amber)]"
                  title="多窗格广播输入已开启"
                >
                  ALL
                </span>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void closeTab(tab.id);
                }}
                className="opacity-60 group-hover:opacity-100 hover:bg-[var(--bg-hover)] rounded p-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                title="关闭标签页"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          );
        })}

        {/* New tab buttons */}
        <div className="flex items-center gap-1 ml-1 mb-1 shrink-0">
          <button
            type="button"
            onClick={() => openHostModal(null)}
            className="h-[24px] px-2 rounded-[5px] text-[11px] flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors cursor-pointer"
            title="新建 SSH 主机连接"
          >
            <Plus className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span className="hidden md:inline">新建主机</span>
          </button>
          <button
            type="button"
            onClick={openLocalSession}
            className="h-[24px] px-2 rounded-[5px] text-[11px] flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors cursor-pointer"
            title="打开本地终端 (PowerShell / Bash)"
          >
            <Terminal className="w-3 h-3" />
            <span className="hidden lg:inline">本地终端</span>
          </button>
          <button
            type="button"
            onClick={openDemoSession}
            className="h-[24px] px-2 rounded-[5px] text-[11px] flex items-center gap-1 bg-[var(--sig-emerald)]/12 text-[var(--sig-emerald)] hover:bg-[var(--sig-emerald)]/22 border border-[var(--sig-emerald)]/30 transition-colors cursor-pointer"
            title="一键启动交互式演示服务器 (终端 + SFTP + 监控)"
          >
            <Sparkles className="w-3 h-3" />
            <span>Demo</span>
          </button>
        </div>
      </div>

      {/* Right utilities + Window controls */}
      <div className="flex items-center h-full shrink-0 border-l border-[var(--border-hairline)]">
        <button
          type="button"
          onClick={() => void cycleUiTheme()}
          className="h-full px-2.5 flex items-center gap-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors cursor-pointer"
          title={`切换界面主题 (当前: ${settings.theme})`}
        >
          <SunMoon className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          className="h-full px-2.5 flex items-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors cursor-pointer"
          title="全局设置"
        >
          <Settings className="w-3.5 h-3.5" />
        </button>

        {/* Native window chrome controls */}
        <div className="flex items-center h-full border-l border-[var(--border-hairline)]">
          <button
            type="button"
            onClick={() => void bridge.minimizeWindow()}
            className="h-full w-10 flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            title="最小化"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void bridge.toggleMaximizeWindow()}
            className="h-full w-10 flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            title="最大化 / 还原"
          >
            <Square className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => void bridge.closeWindow()}
            className="h-full w-10 flex items-center justify-center text-[var(--text-secondary)] hover:bg-[#EF4444] hover:text-white transition-colors cursor-pointer"
            title="关闭"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Hidden icon reference to keep Cpu available if needed */}
      <span className="hidden">
        <Cpu />
      </span>
    </header>
  );
};
