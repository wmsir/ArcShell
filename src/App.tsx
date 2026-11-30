import React, { useEffect, useRef, useState } from "react";
import { Toaster } from "sonner";
import { ActivityRail } from "./components/ActivityRail";
import { ChmodModal } from "./components/ChmodModal";
import { CommandPalette } from "./components/CommandPalette";
import { FileEditorModal } from "./components/FileEditorModal";
import { HostKeyModal } from "./components/HostKeyModal";
import { HostModal } from "./components/HostModal";
import { HostSidebar } from "./components/HostSidebar";
import { SettingsModal } from "./components/SettingsModal";
import { SftpPanel } from "./components/SftpPanel";
import { SnippetsPanel } from "./components/SnippetsPanel";
import { StatusBar } from "./components/StatusBar";
import { TelemetryPanel } from "./components/TelemetryPanel";
import { writeToPaneTerminal } from "./components/TerminalPane";
import { TerminalStage } from "./components/TerminalStage";
import { TitleBar } from "./components/TitleBar";
import { bridge } from "./lib/bridge";
import { useAppStore } from "./store/useAppStore";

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
    settings,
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

    return () => {
      cancelled = true;
      unsubs.forEach((fn) => fn());
    };
  }, [markPaneClosed, pushTransferEvent, setHostKeyPrompt]);

  // Global shortcut: Ctrl+K / Cmd+K
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setCommandPaletteOpen]);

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

        {/* Left Resizable Sidebar: Hosts OR SFTP Directory Tree */}
        <aside
          style={{ width: `${sidebarWidth}px` }}
          className="shrink-0 h-full border-r border-[var(--border-hairline)] overflow-hidden flex flex-col"
        >
          {sidebarView === "hosts" ? (
            <HostSidebar />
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

      {/* Modals & Notifications */}
      <HostModal />
      <CommandPalette />
      <SettingsModal />
      <FileEditorModal />
      <ChmodModal />
      <HostKeyModal />
      <Toaster
        position="bottom-right"
        theme={settings.theme === "light" ? "light" : "dark"}
        richColors
      />
    </div>
  );
};

export default App;
