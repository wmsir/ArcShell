import React from "react";
import { ShieldCheck, Wifi } from "lucide-react";
import { collectLeafPanes, useAppStore } from "../store/useAppStore";

export const StatusBar: React.FC = () => {
  const { tabs, activeTabId, sessions, latestTelemetry, transfers } = useAppStore();
  const activeTab = tabs.find((t) => t.id === activeTabId);
  const activeSession = activeTab ? sessions[activeTab.primarySessionId] : undefined;
  const metrics = activeSession ? latestTelemetry[activeSession.sessionId] : undefined;
  const runningTx = transfers.filter((t) => t.status === "running").length;
  const paneCount = activeTab ? collectLeafPanes(activeTab.root).length : 0;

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

      <div className="flex items-center gap-3 shrink-0 font-mono-code">
        {metrics && (
          <span className="flex items-center gap-1 text-[var(--sig-emerald)]">
            <Wifi className="w-3 h-3" />
            <span>{metrics.rttMs} ms</span>
          </span>
        )}
        <span className="flex items-center gap-1 text-[var(--text-muted)]">
          <ShieldCheck className="w-3 h-3 text-[var(--accent)]" />
          <span>AES-256-GCM Vault</span>
        </span>
      </div>
    </footer>
  );
};
