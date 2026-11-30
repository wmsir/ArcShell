import React, { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { SearchAddon } from "@xterm/addon-search";
import {
  ArrowDown,
  ArrowUp,
  Columns2,
  Maximize2,
  Minimize2,
  Rows2,
  Search,
  X,
} from "lucide-react";
import { bridge } from "../lib/bridge";
import { TERMINAL_THEMES } from "../lib/themes";
import { collectLeafPanes, useAppStore } from "../store/useAppStore";
import type { SessionKind } from "../types";

interface TermRecord {
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  hostEl: HTMLDivElement;
  opened: boolean;
}

const termRegistry = new Map<string, TermRecord>();

export function writeToPaneTerminal(paneId: string, bytes: number[] | Uint8Array) {
  const rec = termRegistry.get(paneId);
  if (!rec) return;
  rec.term.write(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
}

export function disposePaneTerminal(paneId: string) {
  const rec = termRegistry.get(paneId);
  if (rec) {
    rec.term.dispose();
    rec.hostEl.remove();
    termRegistry.delete(paneId);
  }
}

interface TerminalPaneProps {
  tabId: string;
  paneId: string;
  sessionId: string;
  kind: SessionKind;
  title: string;
  status: "connected" | "connecting" | "disconnected";
  isActive: boolean;
  isMaximized: boolean;
  broadcastMode: boolean;
}

export const TerminalPane: React.FC<TerminalPaneProps> = ({
  tabId,
  paneId,
  sessionId,
  kind,
  title,
  status,
  isActive,
  isMaximized,
  broadcastMode,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const {
    settings,
    setActivePane,
    splitActivePane,
    toggleMaximizePane,
    closePane,
  } = useAppStore();

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  // Create or re-attach persistent xterm instance
  useEffect(() => {
    const mount = containerRef.current;
    if (!mount) return;

    let rec = termRegistry.get(paneId);
    if (!rec) {
      const hostEl = document.createElement("div");
      hostEl.style.width = "100%";
      hostEl.style.height = "100%";

      const palette =
        TERMINAL_THEMES[settings.terminalTheme]?.theme ?? TERMINAL_THEMES["arc-obsidian"].theme;

      const term = new Terminal({
        fontFamily: settings.fontFamily,
        fontSize: settings.fontSize,
        lineHeight: settings.lineHeight,
        cursorStyle: settings.cursorStyle,
        cursorBlink: true,
        scrollback: 10000,
        allowProposedApi: true,
        theme: palette,
      });

      const fit = new FitAddon();
      const search = new SearchAddon();
      term.loadAddon(fit);
      term.loadAddon(search);
      term.loadAddon(new WebLinksAddon());

      rec = { term, fit, search, hostEl, opened: false };
      termRegistry.set(paneId, rec);
    }

    mount.innerHTML = "";
    mount.appendChild(rec.hostEl);

    if (!rec.opened) {
      rec.term.open(rec.hostEl);
      rec.opened = true;
      try {
        rec.fit.fit();
      } catch {
        // ignore initial zero-size frame
      }
      void bridge.openShellPane(kind, sessionId, paneId, rec.term.cols || 96, rec.term.rows || 28);
    } else {
      try {
        rec.fit.fit();
      } catch {
        // ignore
      }
    }

    const onDataDisposable = rec.term.onData((data) => {
      const state = useAppStore.getState();
      const tab = state.tabs.find((t) => t.id === tabId);
      if (tab?.broadcastMode) {
        for (const leaf of collectLeafPanes(tab.root)) {
          void bridge.writeShellPane(leaf.kind, leaf.paneId, data);
        }
      } else {
        void bridge.writeShellPane(kind, paneId, data);
      }
    });

    const observer = new ResizeObserver(() => {
      const current = termRegistry.get(paneId);
      if (!current) return;
      try {
        current.fit.fit();
        void bridge.resizeShellPane(kind, paneId, current.term.cols, current.term.rows);
      } catch {
        // ignore resize errors when hidden
      }
    });
    observer.observe(mount);

    return () => {
      onDataDisposable.dispose();
      observer.disconnect();
    };
  }, [paneId, sessionId, kind, tabId]);

  // Live-update xterm theme / font settings
  useEffect(() => {
    const rec = termRegistry.get(paneId);
    if (!rec) return;
    const palette =
      TERMINAL_THEMES[settings.terminalTheme]?.theme ?? TERMINAL_THEMES["arc-obsidian"].theme;
    rec.term.options.theme = palette;
    rec.term.options.fontFamily = settings.fontFamily;
    rec.term.options.fontSize = settings.fontSize;
    rec.term.options.lineHeight = settings.lineHeight;
    rec.term.options.cursorStyle = settings.cursorStyle;
    try {
      rec.fit.fit();
    } catch {
      // ignore
    }
  }, [
    paneId,
    settings.terminalTheme,
    settings.fontFamily,
    settings.fontSize,
    settings.lineHeight,
    settings.cursorStyle,
  ]);

  // Focus xterm when clicked/activated
  useEffect(() => {
    if (isActive) {
      termRegistry.get(paneId)?.term.focus();
    }
  }, [isActive, paneId]);

  const bgColor =
    TERMINAL_THEMES[settings.terminalTheme]?.theme.background ?? "var(--bg-void)";

  return (
    <div
      onMouseDown={() => setActivePane(tabId, paneId)}
      className={`flex flex-col h-full w-full min-w-0 min-h-0 overflow-hidden transition-shadow ${
        broadcastMode
          ? "ring-1 ring-inset ring-[var(--sig-amber)]/70"
          : isActive
          ? "ring-1 ring-inset ring-[var(--accent)]/45"
          : "ring-1 ring-inset ring-[var(--border-hairline)]"
      }`}
      style={{ backgroundColor: bgColor }}
    >
      {/* Slim 28px Pane Header */}
      <div className="h-[28px] shrink-0 px-2 bg-[var(--bg-elevated)]/90 border-b border-[var(--border-hairline)] flex items-center justify-between gap-2 select-none">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              status === "connected"
                ? "bg-[var(--sig-emerald)]"
                : status === "connecting"
                ? "bg-[var(--sig-amber)] animate-pulse"
                : "bg-[var(--sig-crimson)]"
            }`}
          />
          <span className="text-[11px] font-medium text-[var(--text-primary)] truncate">
            {title}
          </span>
          {broadcastMode && (
            <span className="text-[9.5px] px-1 rounded bg-[var(--sig-amber)]/20 text-[var(--sig-amber)] font-mono-code">
              BROADCAST
            </span>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setSearchOpen((v) => !v);
            }}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            title="搜索终端输出"
          >
            <Search className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              splitActivePane("horizontal", paneId);
            }}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            title="左右分屏"
          >
            <Columns2 className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              splitActivePane("vertical", paneId);
            }}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            title="上下分屏"
          >
            <Rows2 className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              toggleMaximizePane(tabId, paneId);
            }}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            title={isMaximized ? "还原分屏" : "最大化当前窗格"}
          >
            {isMaximized ? (
              <Minimize2 className="w-3 h-3 text-[var(--accent)]" />
            ) : (
              <Maximize2 className="w-3 h-3" />
            )}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              disposePaneTerminal(paneId);
              void closePane(tabId, paneId);
            }}
            className="p-1 rounded hover:bg-[var(--sig-crimson)]/20 text-[var(--text-secondary)] hover:text-[var(--sig-crimson)] cursor-pointer"
            title="关闭窗格"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Inline Find Bar */}
      {searchOpen && (
        <div className="h-[30px] px-2 bg-[var(--bg-surface)] border-b border-[var(--border-hairline)] flex items-center gap-1.5 shrink-0">
          <Search className="w-3 h-3 text-[var(--text-muted)]" />
          <input
            autoFocus
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              if (e.target.value) termRegistry.get(paneId)?.search.findNext(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                if (e.shiftKey) termRegistry.get(paneId)?.search.findPrevious(searchQuery);
                else termRegistry.get(paneId)?.search.findNext(searchQuery);
              } else if (e.key === "Escape") {
                setSearchOpen(false);
              }
            }}
            placeholder="查找关键词 (Enter 下一个)..."
            className="flex-1 h-5 bg-transparent outline-none text-[11.5px] font-mono-code text-[var(--text-primary)]"
          />
          <button
            type="button"
            onClick={() => termRegistry.get(paneId)?.search.findPrevious(searchQuery)}
            className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
          >
            <ArrowUp className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => termRegistry.get(paneId)?.search.findNext(searchQuery)}
            className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
          >
            <ArrowDown className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => setSearchOpen(false)}
            className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* xterm.js Canvas Mount */}
      <div ref={containerRef} className="flex-1 min-h-0 min-w-0 relative" />
    </div>
  );
};
