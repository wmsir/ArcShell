import React, { Suspense, lazy, useRef, useState } from "react";
import {
  ArrowLeftRight,
  FileDown,
  FolderTree,
  Plus,
  Radio,
  Server,
  Sparkles,
  Terminal,
} from "lucide-react";
import { collectLeafPanes, useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import { isOhosRuntime } from "../lib/bridge";
import { useI18n } from "../lib/i18n";
import type { PaneNode, TabItem } from "../types";
import { TerminalPane } from "./TerminalPane";

const SftpWorkspace = lazy(() =>
  import("./SftpWorkspace").then((m) => ({ default: m.SftpWorkspace }))
);

interface SplitRendererProps {
  tab: TabItem;
  node: PaneNode;
}

const SplitRenderer: React.FC<SplitRendererProps> = ({ tab, node }) => {
  const updateSplitRatio = useAppStore((s) => s.updateSplitRatio);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);

  if (node.type === "leaf") {
    return (
      <TerminalPane
        tabId={tab.id}
        paneId={node.paneId}
        sessionId={node.sessionId}
        kind={node.kind}
        title={node.title}
        status={node.status}
        reconnectNonce={node.reconnectNonce ?? 0}
        isActive={tab.activePaneId === node.paneId}
        isMaximized={tab.maximizedPaneId === node.paneId}
        broadcastMode={tab.broadcastMode}
      />
    );
  }

  const isHorizontal = node.direction === "horizontal";

  const handlePointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    setDragging(true);
    const onMove = (ev: PointerEvent) => {
      const box = wrapperRef.current?.getBoundingClientRect();
      if (!box) return;
      const ratio = isHorizontal
        ? (ev.clientX - box.left) / box.width
        : (ev.clientY - box.top) / box.height;
      updateSplitRatio(tab.id, node.id, ratio);
    };
    const onUp = () => {
      setDragging(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <div
      ref={wrapperRef}
      className={`flex h-full w-full min-w-0 min-h-0 ${
        isHorizontal ? "flex-row" : "flex-col"
      }`}
    >
      <div
        className="min-w-0 min-h-0"
        style={{ flexBasis: `${node.ratio * 100}%`, flexGrow: 0, flexShrink: 0 }}
      >
        <SplitRenderer tab={tab} node={node.first} />
      </div>

      <div
        onPointerDown={handlePointerDown}
        data-dragging={dragging ? "true" : "false"}
        className={`${isHorizontal ? "split-gutter-h" : "split-gutter-v"} shrink-0`}
      />

      <div className="flex-1 min-w-0 min-h-0">
        <SplitRenderer tab={tab} node={node.second} />
      </div>
    </div>
  );
};

export const TerminalStage: React.FC = () => {
  const {
    tabs,
    activeTabId,
    hosts,
    connectSavedHost,
    openDemoSession,
    openLocalSession,
    openSftpTab,
    openHostModal,
    importSshConfig,
    toggleBroadcastMode,
    setSidebarView,
  } = useAppStore(
    useShallow((s) => ({
      tabs: s.tabs,
      activeTabId: s.activeTabId,
      hosts: s.hosts,
      connectSavedHost: s.connectSavedHost,
      openDemoSession: s.openDemoSession,
      openLocalSession: s.openLocalSession,
      openSftpTab: s.openSftpTab,
      openHostModal: s.openHostModal,
      importSshConfig: s.importSshConfig,
      toggleBroadcastMode: s.toggleBroadcastMode,
      setSidebarView: s.setSidebarView,
    }))
  );

  const { t } = useI18n();
  const activeTab = tabs.find((tab) => tab.id === activeTabId);

  if (tabs.length === 0) {
    return (
      <div className="flex-1 min-h-0 bg-[var(--bg-void)] flex items-center justify-center p-6 overflow-y-auto">
        <div className="w-full max-w-[680px] space-y-6">
          {/* Cockpit Header */}
          <div className="flex items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-5">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-[var(--sig-emerald)]" />
                <span className="text-[11px] font-mono-code text-[var(--text-secondary)]">
                  {isOhosRuntime()
                    ? "ArcShell · HarmonyOS Remote Workbench"
                    : "ArcShell · Cross-Platform Secure Terminal Workbench"}
                </span>
              </div>
              <h1 className="text-[22px] font-semibold tracking-tight text-[var(--text-primary)]">
                {t("stage.headline")}
              </h1>
              <p className="text-[12.5px] text-[var(--text-secondary)] leading-relaxed">
                {t("stage.subtitle")}
              </p>
            </div>
          </div>

          {/* Primary Actions */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <button
              type="button"
              onClick={() => openDemoSession()}
              className="p-3.5 rounded-[8px] bg-[var(--sig-emerald)]/10 border border-[var(--sig-emerald)]/35 hover:border-[var(--sig-emerald)] text-left space-y-1.5 transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between">
                <Sparkles className="w-4 h-4 text-[var(--sig-emerald)]" />
                <span className="text-[10px] font-mono-code px-1.5 py-0.5 rounded bg-[var(--sig-emerald)]/20 text-[var(--sig-emerald)]">
                  {t("stage.tryNow")}
                </span>
              </div>
              <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                {t("stage.demoTitle")}
              </div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                {t("stage.demoDesc")}
              </div>
            </button>

            <button
              type="button"
              onClick={() => openHostModal(null)}
              className="p-3.5 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-left space-y-1.5 transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4 text-[var(--accent)]" />
              <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                {t("stage.newHostTitle")}
              </div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                {t("stage.newHostDesc")}
              </div>
            </button>

            {isOhosRuntime() ? (
              <button
                type="button"
                onClick={() => openSftpTab()}
                className="p-3.5 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-left space-y-1.5 transition-colors cursor-pointer"
              >
                <ArrowLeftRight className="w-4 h-4 text-[var(--accent)]" />
                <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                  {t("stage.dualSftpTitle")}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  {t("stage.dualSftpDesc")}
                </div>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void openLocalSession()}
                className="p-3.5 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] hover:border-[var(--sig-violet)] text-left space-y-1.5 transition-colors cursor-pointer"
              >
                <Terminal className="w-4 h-4 text-[var(--sig-violet)]" />
                <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                  {t("stage.localTitle")}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  {t("stage.localDesc")}
                </div>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => openSftpTab()}
            className="w-full px-4 py-2.5 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] hover:border-[var(--accent)] flex items-center justify-between text-left transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2.5">
              <ArrowLeftRight className="w-4 h-4 text-[var(--accent)] shrink-0" />
              <div>
                <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                  打开 SFTP 全屏双栏文件传输工作区 (Alt+F)
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  本地与远程双向拖拽、目录对比、同步浏览、多文件队列与操作审计
                </div>
              </div>
            </div>
            <span className="text-[11px] font-medium text-[var(--accent)] shrink-0">打开 →</span>
          </button>

          {/* Saved Hosts Quick Pick + SSH Config Import */}
          <div className="rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] overflow-hidden">
            <div className="px-3.5 py-2.5 border-b border-[var(--border-hairline)] flex items-center justify-between">
              <span className="text-[12px] font-medium text-[var(--text-primary)] flex items-center gap-1.5">
                <Server className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>快速连接主机</span>
              </span>
              <button
                type="button"
                onClick={() => void importSshConfig()}
                className="text-[11px] text-[var(--accent)] hover:underline flex items-center gap-1 cursor-pointer"
              >
                <FileDown className="w-3 h-3" />
                <span>导入 ~/.ssh/config</span>
              </button>
            </div>
            <div className="divide-y divide-[var(--border-hairline)]">
              {hosts.slice(0, 5).map((h) => (
                <div
                  key={h.id}
                  onClick={() => void connectSavedHost(h)}
                  className="px-3.5 py-2 flex items-center justify-between gap-3 hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: h.colorTag }}
                    />
                    <span className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                      {h.name}
                    </span>
                    <span className="text-[11.5px] font-mono-code text-[var(--text-muted)] truncate">
                      {h.username}@{h.host}:{h.port}
                    </span>
                  </div>
                  <span className="text-[11px] text-[var(--accent)] shrink-0">连接</span>
                </div>
              ))}
              {hosts.length === 0 && (
                <div className="px-4 py-4 text-[12px] text-[var(--text-muted)] text-center">
                  点击上方「新建 SSH 主机」或直接在左侧输入 <code className="font-mono-code">user@host:port</code> 直连
                </div>
              )}
            </div>
          </div>

          {/* Shortcut hints */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
            <span className="flex items-center gap-1.5">
              <FolderTree className="w-3.5 h-3.5" />
              左侧支持本地文件直接拖入远程目录树上传
            </span>
            <span className="font-mono-code">Ctrl+K 命令面板 · 窗格右上角快速分屏</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 min-w-0 flex flex-col bg-[var(--bg-void)] relative">
      {/* Broadcast banner if enabled */}
      {activeTab?.broadcastMode && (
        <div className="h-[26px] shrink-0 px-3 bg-[var(--sig-amber)]/15 border-b border-[var(--sig-amber)]/40 flex items-center justify-between text-[11px] text-[var(--sig-amber)]">
          <span className="flex items-center gap-1.5 font-medium">
            <Radio className="w-3.5 h-3.5 animate-pulse" />
            集群广播输入已激活：当前键入内容和命令片段将同步发送至本标签页内所有分屏终端
          </span>
          <button
            type="button"
            onClick={() => toggleBroadcastMode(activeTab.id)}
            className="underline cursor-pointer"
          >
            关闭广播
          </button>
        </div>
      )}

      {/* Keep all tabs mounted (hidden when inactive) so xterm buffers stay intact */}
      <div className="flex-1 min-h-0 relative">
        {tabs.map((tab) => {
          const visible = tab.id === activeTabId;
          const maximizedLeaf = tab.maximizedPaneId
            ? collectLeafPanes(tab.root).find((l) => l.paneId === tab.maximizedPaneId)
            : null;

          return (
            <div
              key={tab.id}
              onClick={() => {
                if (tab.kind !== "local") {
                  // Ensure sidebar stays responsive
                  void setSidebarView;
                }
              }}
              className={`absolute inset-0 ${visible ? "flex" : "hidden"}`}
            >
              {tab.viewMode === "sftp" ? (
                <Suspense
                  fallback={
                    <div className="flex-1 flex items-center justify-center text-[12px] text-[var(--text-muted)]">
                      正在加载 SFTP 双栏文件传输工作区...
                    </div>
                  }
                >
                  <SftpWorkspace tab={tab} />
                </Suspense>
              ) : maximizedLeaf ? (
                <TerminalPane
                  tabId={tab.id}
                  paneId={maximizedLeaf.paneId}
                  sessionId={maximizedLeaf.sessionId}
                  kind={maximizedLeaf.kind}
                  title={maximizedLeaf.title}
                  status={maximizedLeaf.status}
                  reconnectNonce={maximizedLeaf.reconnectNonce ?? 0}
                  isActive={true}
                  isMaximized={true}
                  broadcastMode={tab.broadcastMode}
                />
              ) : (
                <SplitRenderer tab={tab} node={tab.root} />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
