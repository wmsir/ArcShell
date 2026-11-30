import React, { Suspense, lazy, useEffect, useRef, useState } from "react";
import { Toaster } from "sonner";
import { ActivityRail } from "./components/ActivityRail";
import { HostSidebar } from "./components/HostSidebar";
import { SftpPanel } from "./components/SftpPanel";
import { SnippetsPanel } from "./components/SnippetsPanel";
import { StatusBar } from "./components/StatusBar";
import { TelemetryPanel } from "./components/TelemetryPanel";
import { TerminalStage } from "./components/TerminalStage";
import { TitleBar } from "./components/TitleBar";
import { TunnelsPanel } from "./components/TunnelsPanel";
import { bridge } from "./lib/bridge";
import { writeToPaneTerminal } from "./lib/terminalRegistry";
import { useAppStore } from "./store/useAppStore";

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

export const App: React.FC = () => {
  const {
    bootstrap,
    sidebarView,
    sidebarWidth,
    setSidebarWidth,
    setCommandPaletteOpen,
    pushTransferEvent,
    markPaneClosed,
    setHostKeyPrompt,
    upsertTunnelUpdate,
    updateSettings,
    settings,
    hostModalOpen,
    commandPaletteOpen,
    settingsOpen,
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
        writeToPaneTerminal(paneId, data);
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
        setHostKeyPrompt(evt);
      })
    );
    register(
      bridge.subscribeTunnelUpdate((info) => {
        upsertTunnelUpdate(info);
      })
    );

    return () => {
      cancelled = true;
      unsubs.forEach((fn) => fn());
    };
  }, [markPaneClosed, pushTransferEvent, setHostKeyPrompt, upsertTunnelUpdate]);

  // Global shortcuts: Ctrl+K / Cmd+K & Font Zoom (Ctrl+=/Ctrl+-/Ctrl+0)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen(true);
        return;
      }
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
  }, [setCommandPaletteOpen, updateSettings]);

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

        {/* Center Stage: Split Terminal + Bottom Server Load Telemetry */}
        <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
          <TerminalStage />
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
