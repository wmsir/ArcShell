import React from "react";
import { Cpu, Highlighter, Lock, ShieldCheck, Terminal, Unlock, Wifi, Zap } from "lucide-react";
import { collectLeafPanes, useAppStore } from "../store/useAppStore";

interface StatusBarProps {
  standalone?: boolean;
  standaloneSessionId?: string;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  standalone = false,
  standaloneSessionId,
}) => {
  const {
    tabs,
    activeTabId,
    sessions,
    latestTelemetry,
    transfers,
    settings,
    updateSettings,
    lockedPanes,
    togglePaneLock,
    mcpStatus,
    openSettingsTab,
  } = useAppStore();
  const activeTab = tabs.find((t) => t.id === activeTabId);
  const activeSession = standalone
    ? standaloneSessionId
      ? sessions[standaloneSessionId]
      : undefined
    : activeTab
    ? sessions[activeTab.primarySessionId]
    : undefined;
  const metrics = activeSession ? latestTelemetry[activeSession.sessionId] : undefined;
  const runningTx = transfers.filter((t) => t.status === "running").length;
  const paneCount =
    !standalone && activeTab && activeTab.viewMode !== "xftp"
      ? collectLeafPanes(activeTab.root).length
      : 0;
  const activePaneLocked = !standalone && activeTab ? Boolean(lockedPanes[activeTab.activePaneId]) : false;
  const mcpEnabled = Boolean(settings.mcp?.enabled);
  const mcpPort = mcpStatus?.port || settings.mcp?.port || 17890;

  return (
    <footer className="h-[24px] shrink-0 px-3 bg-[var(--bg-surface)] border-t border-[var(--border-hairline)] flex items-center justify-between text-[11px] text-[var(--text-secondary)] select-none tabular-nums">
      <div className="flex items-center gap-3 min-w-0">
        <span className="flex items-center gap-1.5">
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              activeSession ? "bg-[var(--sig-emerald)]" : "bg-[var(--text-muted)]"
            }`}
          />
          <span className="truncate font-mono-code">
            {activeSession ? activeSession.hostLabel : "就绪 · 未连接远程会话"}
          </span>
        </span>

        {paneCount > 0 && (
          <span className="text-[var(--text-muted)] font-mono-code">
            {paneCount} 窗格
          </span>
        )}

        {runningTx > 0 && (
          <span className="text-[var(--accent)] font-mono-code">
            正在传输 {runningTx} 项
          </span>
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0 font-mono-code">
        {!standalone && (
          <>
            <button
              type="button"
              onClick={() => void updateSettings({ quickCommandBarOpen: !settings.quickCommandBarOpen })}
              className={`px-1.5 py-0.2 rounded flex items-center gap-1 cursor-pointer transition-colors ${
                settings.quickCommandBarOpen
                  ? "text-[var(--sig-amber)] bg-[var(--sig-amber)]/12"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
              title="切换快捷命令栏 (Alt+Q)"
            >
              <Zap className="w-3 h-3" />
              <span className="hidden sm:inline">快捷栏</span>
            </button>

            <button
              type="button"
              onClick={() => void updateSettings({ composeBarOpen: !settings.composeBarOpen })}
              className={`px-1.5 py-0.2 rounded flex items-center gap-1 cursor-pointer transition-colors ${
                settings.composeBarOpen
                  ? "text-[var(--accent)] bg-[var(--accent-soft)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
              title="切换命令行编排栏 (Alt+C)"
            >
              <Terminal className="w-3 h-3" />
              <span className="hidden sm:inline">编排栏</span>
            </button>

            <button
              type="button"
              onClick={() => void updateSettings({ highlightEnabled: !settings.highlightEnabled })}
              className={`px-1.5 py-0.2 rounded flex items-center gap-1 cursor-pointer transition-colors ${
                settings.highlightEnabled
                  ? "text-[var(--sig-emerald)] bg-[var(--sig-emerald)]/12"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
              title="切换关键字高亮引擎"
            >
              <Highlighter className="w-3 h-3" />
              <span className="hidden md:inline">高亮</span>
            </button>

            {activeTab && activeTab.viewMode !== "xftp" && (
              <button
                type="button"
                onClick={() => togglePaneLock(activeTab.activePaneId)}
                className={`px-1.5 py-0.2 rounded flex items-center gap-1 cursor-pointer transition-colors ${
                  activePaneLocked
                    ? "text-[var(--sig-crimson)] bg-[var(--sig-crimson)]/15"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
                title="锁定/解锁当前窗格输入 (Alt+L)"
              >
                {activePaneLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                <span className="hidden md:inline">{activePaneLocked ? "已锁定" : "未锁"}</span>
              </button>
            )}
          </>
        )}

        <button
          type="button"
          onClick={() => openSettingsTab("mcp")}
          className={`px-1.5 py-0.2 rounded flex items-center gap-1 cursor-pointer transition-colors ${
            mcpEnabled
              ? "text-[var(--sig-emerald)] bg-[var(--sig-emerald)]/12"
              : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          }`}
          title="打开 AI / MCP 大模型接口配置"
        >
          <Cpu className="w-3 h-3" />
          <span>{mcpEnabled ? `MCP :${mcpPort}` : "MCP"}</span>
        </button>

        {metrics && (
          <span className="flex items-center gap-1 text-[var(--sig-emerald)] pl-1">
            <Wifi className="w-3 h-3" />
            <span>{metrics.rttMs} ms</span>
          </span>
        )}
        <span className="flex items-center gap-1 text-[var(--text-muted)] pl-1">
          <ShieldCheck className="w-3 h-3 text-[var(--accent)]" />
          <span className="hidden lg:inline">AES-256-GCM Vault</span>
        </span>
      </div>
    </footer>
  );
};
