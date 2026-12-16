import React from "react";
import { Cloud, Cpu, Highlighter, Keyboard, Lock, Maximize2, Minimize2, ShieldCheck, Smartphone, Terminal, Unlock, Wifi, Zap } from "lucide-react";
import { getOhosPlatformInfo, isOhosRuntime } from "../lib/bridge";
import { useI18n } from "../lib/i18n";
import { collectLeafPanes, useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";

interface StatusBarProps {
  standalone?: boolean;
  standaloneSessionId?: string;
  virtualKeysOpen?: boolean;
  onToggleVirtualKeys?: () => void;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  standalone = false,
  standaloneSessionId,
  virtualKeysOpen = false,
  onToggleVirtualKeys,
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
    zenMode,
    toggleZenMode,
  } = useAppStore(
    useShallow((s) => ({
      tabs: s.tabs,
      activeTabId: s.activeTabId,
      sessions: s.sessions,
      latestTelemetry: s.latestTelemetry,
      transfers: s.transfers,
      settings: s.settings,
      updateSettings: s.updateSettings,
      lockedPanes: s.lockedPanes,
      togglePaneLock: s.togglePaneLock,
      mcpStatus: s.mcpStatus,
      openSettingsTab: s.openSettingsTab,
      zenMode: s.zenMode,
      toggleZenMode: s.toggleZenMode,
    }))
  );
  const { t } = useI18n();
  const activeTab = tabs.find((t) => t.id === activeTabId);
  const focusedPane =
    !standalone && activeTab && activeTab.viewMode !== "sftp"
      ? collectLeafPanes(activeTab.root).find((p) => p.paneId === activeTab.activePaneId)
      : undefined;
  const activeSession = standalone
    ? standaloneSessionId
      ? sessions[standaloneSessionId]
      : undefined
    : focusedPane
    ? sessions[focusedPane.sessionId] ?? (activeTab ? sessions[activeTab.primarySessionId] : undefined)
    : activeTab
    ? sessions[activeTab.primarySessionId]
    : undefined;
  const metrics = activeSession ? latestTelemetry[activeSession.sessionId] : undefined;
  const runningTx = transfers.filter((t) => t.status === "running").length;
  const paneCount =
    !standalone && activeTab && activeTab.viewMode !== "sftp"
      ? collectLeafPanes(activeTab.root).length
      : 0;
  const activePaneLocked = !standalone && activeTab ? Boolean(lockedPanes[activeTab.activePaneId]) : false;
  const mcpEnabled = Boolean(settings.mcp?.enabled);
  const mcpPort = mcpStatus?.port || settings.mcp?.port || 17890;
  const ohosInfo = isOhosRuntime() ? getOhosPlatformInfo() : null;
  const ohosLabel =
    ohosInfo?.deviceType === "tablet"
      ? "HarmonyOS Tablet"
      : ohosInfo?.deviceType === "default" || ohosInfo?.deviceType === "phone"
      ? "HarmonyOS Phone"
      : "HarmonyOS";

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
            {activeSession ? activeSession.hostLabel : t("status.idle")}
          </span>
        </span>

        {paneCount > 0 && (
          <span className="text-[var(--text-muted)] font-mono-code">
            {paneCount} {t("status.panes")}
          </span>
        )}

        {runningTx > 0 && (
          <span className="text-[var(--accent)] font-mono-code">
            {t("status.transferring")} {runningTx}
          </span>
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0 font-mono-code">
        {!standalone && (
          <>
            <button
              type="button"
              onClick={() => void updateSettings({ quickCommandBarOpen: !settings.quickCommandBarOpen })}
              className={`px-1.5 py-0.5 rounded flex items-center gap-1 cursor-pointer transition-colors ${
                settings.quickCommandBarOpen
                  ? "text-[var(--sig-amber)] bg-[var(--sig-amber)]/12"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
              title={t("status.quickBarTip")}
            >
              <Zap className="w-3 h-3" />
              <span className="hidden sm:inline">{t("status.quickBar")}</span>
            </button>

            <button
              type="button"
              onClick={() => void updateSettings({ composeBarOpen: !settings.composeBarOpen })}
              className={`px-1.5 py-0.5 rounded flex items-center gap-1 cursor-pointer transition-colors ${
                settings.composeBarOpen
                  ? "text-[var(--accent)] bg-[var(--accent-soft)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
              title={t("status.composeBarTip")}
            >
              <Terminal className="w-3 h-3" />
              <span className="hidden sm:inline">{t("status.composeBar")}</span>
            </button>

            <button
              type="button"
              onClick={() => void updateSettings({ highlightEnabled: !settings.highlightEnabled })}
              className={`px-1.5 py-0.5 rounded flex items-center gap-1 cursor-pointer transition-colors ${
                settings.highlightEnabled
                  ? "text-[var(--sig-emerald)] bg-[var(--sig-emerald)]/12"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
              title={t("status.highlightTip")}
            >
              <Highlighter className="w-3 h-3" />
              <span className="hidden md:inline">{t("status.highlight")}</span>
            </button>

            {activeTab && activeTab.viewMode !== "sftp" && onToggleVirtualKeys && (
              <button
                type="button"
                onClick={onToggleVirtualKeys}
                data-testid="toggle-virtual-keys"
                className={`px-1.5 py-0.5 rounded flex items-center gap-1 cursor-pointer transition-colors ${
                  virtualKeysOpen
                    ? "text-[var(--accent)] bg-[var(--accent-soft)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
                title={t("status.virtualKeysTip")}
              >
                <Keyboard className="w-3 h-3" />
                <span className="hidden md:inline">{t("status.virtualKeys")}</span>
              </button>
            )}

            {activeTab && activeTab.viewMode !== "sftp" && (
              <button
                type="button"
                onClick={() => togglePaneLock(activeTab.activePaneId)}
                className={`px-1.5 py-0.5 rounded flex items-center gap-1 cursor-pointer transition-colors ${
                  activePaneLocked
                    ? "text-[var(--sig-crimson)] bg-[var(--sig-crimson)]/15"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
                title={t("status.lockTip")}
              >
                {activePaneLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                <span className="hidden md:inline">{activePaneLocked ? t("status.locked") : t("status.unlocked")}</span>
              </button>
            )}

            <button
              type="button"
              onClick={toggleZenMode}
              className={`px-1.5 py-0.5 rounded flex items-center gap-1 cursor-pointer transition-colors ${
                zenMode
                  ? "text-[var(--sig-violet)] bg-[var(--sig-violet)]/15 font-semibold"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
              title={t("status.zenTip")}
            >
              {zenMode ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
              <span className="hidden md:inline">{zenMode ? t("status.exitZen") : t("status.zen")}</span>
            </button>
          </>
        )}

        <button
          type="button"
          onClick={() => openSettingsTab("sync")}
          className={`px-1.5 py-0.5 rounded flex items-center gap-1 cursor-pointer transition-colors ${
            settings.cloudSync?.enabled
              ? "text-[var(--accent)] bg-[var(--accent-soft)]"
              : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          }`}
          title={t("status.cloudSyncTip")}
        >
          <Cloud className="w-3 h-3" />
          <span className="hidden lg:inline">{t("status.cloudSync")}</span>
        </button>

        <button
          type="button"
          onClick={() => openSettingsTab("mcp")}
          className={`px-1.5 py-0.5 rounded flex items-center gap-1 cursor-pointer transition-colors ${
            mcpEnabled
              ? "text-[var(--sig-emerald)] bg-[var(--sig-emerald)]/12"
              : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          }`}
          title={t("status.mcpTip")}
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
        {isOhosRuntime() && (
          <span
            data-testid="ohos-platform-badge"
            className="hidden sm:flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)]"
          >
            <Smartphone className="w-3 h-3" />
            <span>{ohosLabel}</span>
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
