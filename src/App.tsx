import React, { Suspense, lazy, useEffect, useRef, useState } from "react";
import { Toaster } from "sonner";
import { ActivityRail } from "./components/ActivityRail";
import { ComposeBar } from "./components/ComposeBar";
import { HostSidebar } from "./components/HostSidebar";
import { QuickCommandBar } from "./components/QuickCommandBar";
import { SftpPanel } from "./components/SftpPanel";
import { SnippetsPanel } from "./components/SnippetsPanel";
import { StatusBar } from "./components/StatusBar";
import { TelemetryPanel } from "./components/TelemetryPanel";
import { TerminalStage } from "./components/TerminalStage";
import { TitleBar } from "./components/TitleBar";
import { TunnelsPanel } from "./components/TunnelsPanel";
import { bridge } from "./lib/bridge";
import { writeToPaneTerminal } from "./lib/terminalRegistry";
import { collectLeafPanes, useAppStore } from "./store/useAppStore";

const HostModal = lazy(() =>
  import("./components/HostModal").then((m) => ({ default: m.HostModal }))
);
const CommandPalette = lazy(() =>
  import("./components/CommandPalette").then((m) => ({ default: m.CommandPalette }))
);
const SettingsModal = lazy(() =>
  import("./components/SettingsModal").then((m) => ({ default: m.SettingsModal }))
);
const FileEditorModal = lazy(() =>
  import("./components/FileEditorModal").then((m) => ({ default: m.FileEditorModal }))
);
const ChmodModal = lazy(() =>
  import("./components/ChmodModal").then((m) => ({ default: m.ChmodModal }))
);
const HostKeyModal = lazy(() =>
  import("./components/HostKeyModal").then((m) => ({ default: m.HostKeyModal }))
);
const KeyManagerModal = lazy(() =>
  import("./components/KeyManagerModal").then((m) => ({ default: m.KeyManagerModal }))
);
const PasteConfirmModal = lazy(() =>
  import("./components/PasteConfirmModal").then((m) => ({ default: m.PasteConfirmModal }))
);

export const App: React.FC = () => {
  const {
    bootstrap,
    sidebarView,
    sidebarWidth,
    setSidebarWidth,
    setCommandPaletteOpen,
    pushTransferEvent,
    markPaneClosed,
    enqueueHostKeyPrompt,
    upsertTunnelUpdate,
    pushMcpAudit,
    updateSettings,
    openHostModal,
    openXftpTab,
    setActiveTab,
    togglePaneLock,
    tabs,
    activeTabId,
    settings,
    hostModalOpen,
    commandPaletteOpen,
    settingsOpen,
    keyManagerOpen,
    pendingMultilinePaste,
    editorState,
    chmodState,
    hostKeyPrompt,
  } = useAppStore();

  const [resizingSidebar, setResizingSidebar] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // Global event subscriptions (terminal stream, transfer queue, host key verify)
  useEffect(() => {
    let cancelled = false;
    const unsubs: Array<() => void> = [];

    const register = (promise: Promise<() => void>) => {
      void promise.then((fn) => {
        if (cancelled) fn();
        else unsubs.push(fn);
      });
    };

    register(
      bridge.subscribeTerminalData(({ paneId, data }) => {
        const state = useAppStore.getState();
        const cur = state.settings;
        const onCwdDetected = cur.autoFollowCwd
          ? (cwd: string) => {
              const latest = useAppStore.getState();
              for (const tab of latest.tabs) {
                const leaf = collectLeafPanes(tab.root).find((p) => p.paneId === paneId);
                if (leaf) {
                  const sess = latest.sessions[leaf.sessionId];
                  if (
                    sess &&
                    (sess.kind === "ssh" || sess.kind === "demo") &&
                    sess.protocol !== "telnet"
                  ) {
                    latest.setSftpTargetPath(leaf.sessionId, cwd);
                  }
                  break;
                }
              }
            }
          : undefined;
        writeToPaneTerminal(
          paneId,
          data,
          {
            enabled: cur.highlightEnabled,
            rules: cur.highlightRules,
          },
          onCwdDetected
        );
      })
    );
    register(
      bridge.subscribeTerminalClosed(({ paneId }) => {
        markPaneClosed(paneId);
      })
    );
    register(
      bridge.subscribeTransferProgress((evt) => {
        pushTransferEvent(evt);
      })
    );
    register(
      bridge.subscribeHostKeyVerify((evt) => {
        enqueueHostKeyPrompt(evt);
      })
    );
    register(
      bridge.subscribeTunnelUpdate((info) => {
        upsertTunnelUpdate(info);
      })
    );
    register(
      bridge.subscribeMcpAudit((entry) => {
        pushMcpAudit(entry);
      })
    );

    return () => {
      cancelled = true;
      unsubs.forEach((fn) => fn());
    };
  }, [markPaneClosed, pushTransferEvent, enqueueHostKeyPrompt, upsertTunnelUpdate, pushMcpAudit]);

  // Global Xshell & App shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Ctrl+K / Cmd+K -> Command Palette
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen(true);
        return;
      }

      // Ctrl+Shift+T or Alt+N -> New Host Modal
      if (
        ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "t") ||
        (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "n")
      ) {
        e.preventDefault();
        openHostModal(null);
        return;
      }

      // Ctrl+Tab / Ctrl+Shift+Tab -> cycle tabs
      if (e.ctrlKey && e.key === "Tab") {
        const { tabs, activeTabId } = useAppStore.getState();
        if (tabs.length > 1) {
          e.preventDefault();
          const idx = tabs.findIndex((t) => t.id === activeTabId);
          const delta = e.shiftKey ? -1 : 1;
          const nextIdx = (idx + delta + tabs.length) % tabs.length;
          setActiveTab(tabs[nextIdx].id);
        }
        return;
      }

      // Alt+1..9 -> switch tabs
      if (e.altKey && !e.ctrlKey && !e.metaKey && /^[1-9]$/.test(e.key)) {
        const { tabs } = useAppStore.getState();
        const target = tabs[Number(e.key) - 1];
        if (target) {
          e.preventDefault();
          setActiveTab(target.id);
        }
        return;
      }

      // Alt+C -> Compose Bar toggle
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "c") {
        e.preventDefault();
        const cur = useAppStore.getState().settings.composeBarOpen;
        void updateSettings({ composeBarOpen: !cur });
        return;
      }

      // Alt+Q -> Quick Command Bar toggle
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "q") {
        e.preventDefault();
        const cur = useAppStore.getState().settings.quickCommandBarOpen;
        void updateSettings({ quickCommandBarOpen: !cur });
        return;
      }

      // Alt+L -> Lock Input toggle on active pane
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        togglePaneLock();
        return;
      }

      // Alt+F -> Open Xftp full-workspace transfer tab
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        openXftpTab();
        return;
      }

      // Font Zoom (Ctrl+=/Ctrl+-/Ctrl+0)
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const target = e.target as HTMLElement | null;
        const isEditable =
          target &&
          (target.tagName === "INPUT" || target.tagName === "TEXTAREA") &&
          !target.classList.contains("xterm-helper-textarea");
        if (isEditable) return;

        if (e.key === "=" || e.key === "+") {
          e.preventDefault();
          const cur = useAppStore.getState().settings.fontSize;
          void updateSettings({ fontSize: Math.min(24, cur + 1) });
        } else if (e.key === "-") {
          e.preventDefault();
          const cur = useAppStore.getState().settings.fontSize;
          void updateSettings({ fontSize: Math.max(10, cur - 1) });
        } else if (e.key === "0") {
          e.preventDefault();
          void updateSettings({ fontSize: 13 });
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openHostModal, openXftpTab, setActiveTab, setCommandPaletteOpen, togglePaneLock, updateSettings]);

  const activeTab = tabs.find((t) => t.id === activeTabId);
  const isXftpActive = activeTab?.viewMode === "xftp";

  const handleSidebarResize = (e: React.PointerEvent) => {
    e.preventDefault();
    setResizingSidebar(true);
    const onMove = (ev: PointerEvent) => {
      // 46px is ActivityRail width
      setSidebarWidth(ev.clientX - 46);
    };
    const onUp = () => {
      setResizingSidebar(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <div
      ref={rootRef}
      className="h-screen w-screen flex flex-col bg-[var(--bg-void)] text-[var(--text-primary)] overflow-hidden"
    >
      <TitleBar />

      <div className="flex-1 min-h-0 flex overflow-hidden">
        <ActivityRail />

        {/* Left Resizable Sidebar: Hosts / SFTP / Tunnels */}
        <aside
          style={{ width: `${sidebarWidth}px` }}
          className="shrink-0 h-full border-r border-[var(--border-hairline)] overflow-hidden flex flex-col"
        >
          {sidebarView === "hosts" ? (
            <HostSidebar />
          ) : sidebarView === "tunnels" ? (
            <TunnelsPanel />
          ) : (
            <SftpPanel dualMode={sidebarView === "dual_sftp"} />
          )}
        </aside>

        {/* Sidebar Drag Handle */}
        <div
          onPointerDown={handleSidebarResize}
          data-dragging={resizingSidebar ? "true" : "false"}
          className="split-gutter-h shrink-0"
        />

        {/* Center Stage: Split Terminal / Xftp + Quick Command Bar + Compose Bar + Server Load Telemetry */}
        <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
          <TerminalStage />
          {!isXftpActive && <QuickCommandBar />}
          {!isXftpActive && <ComposeBar />}
          <TelemetryPanel />
        </main>

        {/* Right Drawer: Snippets */}
        <SnippetsPanel />
      </div>

      <StatusBar />

      {/* Lazy Modals & Notifications */}
      <Suspense fallback={null}>
        {hostModalOpen && <HostModal />}
        {commandPaletteOpen && <CommandPalette />}
        {settingsOpen && <SettingsModal />}
        {keyManagerOpen && <KeyManagerModal />}
        {pendingMultilinePaste && <PasteConfirmModal />}
        {editorState && <FileEditorModal />}
        {chmodState && <ChmodModal />}
        {hostKeyPrompt && <HostKeyModal />}
      </Suspense>
      <Toaster
        position="bottom-right"
        theme={settings.theme === "light" ? "light" : "dark"}
        richColors
      />
    </div>
  );
};

export default App;
