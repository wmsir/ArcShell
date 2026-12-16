import React from "react";
import {
  Activity,
  ArrowLeftRight,
  Cable,
  Code2,
  FolderTree,
  Film,
  KeyRound,
  Layers,
  MessageSquarePlus,
  Radio,
  Server,
  Sparkles,
  TerminalSquare,
} from "lucide-react";
import { useI18n } from "../lib/i18n";
import { useAppStore, type SidebarView } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";

interface ActivityRailProps {
  compactLayout?: boolean;
  onSelectSidebar?: (view: SidebarView) => void;
}

export const ActivityRail: React.FC<ActivityRailProps> = ({
  compactLayout = false,
  onSelectSidebar,
}) => {
  const {
    sidebarView,
    setSidebarView,
    snippetsOpen,
    toggleSnippets,
    aiOpen,
    toggleAi,
    batchModalOpen,
    setBatchModalOpen,
    telemetryExpanded,
    toggleTelemetry,
    tabs,
    activeTabId,
    toggleBroadcastMode,
    splitActivePane,
    openSftpTab,
    keyManagerOpen,
    setKeyManagerOpen,
    replayModalOpen,
    setReplayModalOpen,
    feedbackModalOpen,
    setFeedbackModalOpen,
    feedbackUnreadCount,
  } = useAppStore(
    useShallow((s) => ({
      sidebarView: s.sidebarView,
      setSidebarView: s.setSidebarView,
      snippetsOpen: s.snippetsOpen,
      toggleSnippets: s.toggleSnippets,
      aiOpen: s.aiOpen,
      toggleAi: s.toggleAi,
      batchModalOpen: s.batchModalOpen,
      setBatchModalOpen: s.setBatchModalOpen,
      telemetryExpanded: s.telemetryExpanded,
      toggleTelemetry: s.toggleTelemetry,
      tabs: s.tabs,
      activeTabId: s.activeTabId,
      toggleBroadcastMode: s.toggleBroadcastMode,
      splitActivePane: s.splitActivePane,
      openSftpTab: s.openSftpTab,
      keyManagerOpen: s.keyManagerOpen,
      setKeyManagerOpen: s.setKeyManagerOpen,
      replayModalOpen: s.replayModalOpen,
      setReplayModalOpen: s.setReplayModalOpen,
      feedbackModalOpen: s.feedbackModalOpen,
      setFeedbackModalOpen: s.setFeedbackModalOpen,
      feedbackUnreadCount: s.feedbackUnreadCount,
    }))
  );

  const { t } = useI18n();
  const activeTab = tabs.find((t) => t.id === activeTabId);

  const navBtn = (
    active: boolean,
    label: string,
    icon: React.ReactNode,
    onClick: () => void,
    accentColor?: string
  ) => (
    <button
      type="button"
      onClick={onClick}
      title={label}
      className={`relative w-9 h-9 rounded-[7px] flex items-center justify-center transition-colors cursor-pointer ${
        active
          ? "bg-[var(--accent-soft)] text-[var(--accent)]"
          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
      }`}
      style={active && accentColor ? { color: accentColor } : undefined}
    >
      {active && (
        <span
          className="absolute left-0 top-2 bottom-2 w-[2.5px] rounded-r"
          style={{ backgroundColor: accentColor || "var(--accent)" }}
        />
      )}
      {icon}
    </button>
  );

  return (
    <aside className="w-[46px] shrink-0 bg-[var(--bg-surface)] border-r border-[var(--border-hairline)] flex flex-col items-center py-2 justify-between select-none">
      <div className="flex flex-col items-center gap-1.5">
        {navBtn(
          sidebarView === "hosts",
          t("rail.hosts"),
          <Server className="w-[18px] h-[18px]" />,
          () => (compactLayout && onSelectSidebar ? onSelectSidebar("hosts") : setSidebarView("hosts"))
        )}
        {navBtn(
          sidebarView === "sftp",
          t("rail.sftpTree"),
          <FolderTree className="w-[18px] h-[18px]" />,
          () => (compactLayout && onSelectSidebar ? onSelectSidebar("sftp") : setSidebarView("sftp"))
        )}
        {navBtn(
          activeTab?.viewMode === "sftp",
          t("rail.dualSftp"),
          <ArrowLeftRight className="w-[18px] h-[18px]" />,
          () => openSftpTab()
        )}
        {navBtn(
          sidebarView === "tunnels",
          t("rail.tunnels"),
          <Cable className="w-[18px] h-[18px]" />,
          () => (compactLayout && onSelectSidebar ? onSelectSidebar("tunnels") : setSidebarView("tunnels"))
        )}
        {navBtn(
          keyManagerOpen,
          t("rail.keys"),
          <KeyRound className="w-[18px] h-[18px]" />,
          () => setKeyManagerOpen(true),
          "var(--sig-amber)"
        )}

        <div className="w-5 h-px bg-[var(--border-hairline)] my-1" />

        {navBtn(
          false,
          t("rail.split"),
          <TerminalSquare className="w-[18px] h-[18px]" />,
          () => splitActivePane("horizontal")
        )}
        {navBtn(
          Boolean(activeTab?.broadcastMode),
          t("rail.broadcast"),
          <Radio className="w-[18px] h-[18px]" />,
          () => {
            if (activeTab) toggleBroadcastMode(activeTab.id);
          },
          "var(--sig-amber)"
        )}
        {navBtn(
          batchModalOpen,
          t("rail.batch"),
          <Layers className="w-[18px] h-[18px]" />,
          () => setBatchModalOpen(true),
          "var(--accent)"
        )}
      </div>

      <div className="flex flex-col items-center gap-1.5">
        {navBtn(
          aiOpen,
          t("rail.ai"),
          <Sparkles className="w-[18px] h-[18px]" />,
          toggleAi,
          "var(--sig-violet)"
        )}
        {navBtn(
          telemetryExpanded,
          t("rail.telemetry"),
          <Activity className="w-[18px] h-[18px]" />,
          toggleTelemetry,
          "var(--sig-emerald)"
        )}
        {navBtn(
          snippetsOpen,
          t("rail.snippets"),
          <Code2 className="w-[18px] h-[18px]" />,
          toggleSnippets
        )}
        {navBtn(
          replayModalOpen,
          "会话录像与审计回放 (Asciicast v2)",
          <Film className="w-[18px] h-[18px]" />,
          () => setReplayModalOpen(true),
          "var(--sig-violet)"
        )}
        <button
          type="button"
          onClick={() => setFeedbackModalOpen(true)}
          title="登录 / 意见反馈与官方回复"
          aria-label="意见反馈与官方回复"
          className={`relative w-9 h-9 rounded-[7px] flex items-center justify-center transition-colors cursor-pointer ${
            feedbackModalOpen
              ? "bg-[var(--accent-soft)] text-[var(--accent)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
          }`}
        >
          <MessageSquarePlus className="w-[18px] h-[18px]" />
          {feedbackUnreadCount > 0 && (
            <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-[var(--sig-crimson)]" />
          )}
        </button>
      </div>
    </aside>
  );
};
