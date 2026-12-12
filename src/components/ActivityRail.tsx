import React from "react";
import {
  Activity,
  ArrowLeftRight,
  Cable,
  Code2,
  FolderTree,
  KeyRound,
  Layers,
  Radio,
  Server,
  Sparkles,
  TerminalSquare,
} from "lucide-react";
import { useAppStore, type SidebarView } from "../store/useAppStore";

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
  } = useAppStore();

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
          "主机资产管理",
          <Server className="w-[18px] h-[18px]" />,
          () => (compactLayout && onSelectSidebar ? onSelectSidebar("hosts") : setSidebarView("hosts"))
        )}
        {navBtn(
          sidebarView === "sftp",
          "SFTP 远程目录树 (支持拖拽上传下载)",
          <FolderTree className="w-[18px] h-[18px]" />,
          () => (compactLayout && onSelectSidebar ? onSelectSidebar("sftp") : setSidebarView("sftp"))
        )}
        {navBtn(
          activeTab?.viewMode === "sftp",
          "SFTP 双栏文件传输工作区 (Alt+F)",
          <ArrowLeftRight className="w-[18px] h-[18px]" />,
          () => openSftpTab()
        )}
        {navBtn(
          sidebarView === "tunnels",
          "SSH 端口转发隧道 (-L / -R / -D)",
          <Cable className="w-[18px] h-[18px]" />,
          () => (compactLayout && onSelectSidebar ? onSelectSidebar("tunnels") : setSidebarView("tunnels"))
        )}
        {navBtn(
          keyManagerOpen,
          "用户密钥管理 (生成 / ssh-copy-id 部署)",
          <KeyRound className="w-[18px] h-[18px]" />,
          () => setKeyManagerOpen(true),
          "var(--sig-amber)"
        )}

        <div className="w-5 h-px bg-[var(--border-hairline)] my-1" />

        {navBtn(
          false,
          "左右分屏当前终端",
          <TerminalSquare className="w-[18px] h-[18px]" />,
          () => splitActivePane("horizontal")
        )}
        {navBtn(
          Boolean(activeTab?.broadcastMode),
          "集群广播输入 (向当前标签所有分屏同时键入)",
          <Radio className="w-[18px] h-[18px]" />,
          () => {
            if (activeTab) toggleBroadcastMode(activeTab.id);
          },
          "var(--sig-amber)"
        )}
        {navBtn(
          batchModalOpen,
          "多机批量执行 & 集群巡检台 (Ctrl+Shift+B)",
          <Layers className="w-[18px] h-[18px]" />,
          () => setBatchModalOpen(true),
          "var(--accent)"
        )}
      </div>

      <div className="flex flex-col items-center gap-1.5">
        {navBtn(
          aiOpen,
          "AI 运维助手 (Ctrl+I · 自然语言生成命令 / 诊断报错)",
          <Sparkles className="w-[18px] h-[18px]" />,
          toggleAi,
          "var(--sig-violet)"
        )}
        {navBtn(
          telemetryExpanded,
          "服务器实时负载仪表盘",
          <Activity className="w-[18px] h-[18px]" />,
          toggleTelemetry,
          "var(--sig-emerald)"
        )}
        {navBtn(
          snippetsOpen,
          "命令片段 (Snippets) 抽屉",
          <Code2 className="w-[18px] h-[18px]" />,
          toggleSnippets
        )}
      </div>
    </aside>
  );
};
