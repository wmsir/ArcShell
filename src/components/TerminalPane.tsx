import React, { useCallback, useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { SearchAddon } from "@xterm/addon-search";
import {
  ArrowDown,
  ArrowUp,
  CircleDot,
  ClipboardPaste,
  Columns2,
  Copy,
  FileDown,
  Maximize2,
  Minimize2,
  RotateCw,
  Rows2,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { bridge, isTauriRuntime } from "../lib/bridge";
import {
  disposePaneTerminal,
  getPaneAuditLog,
  hasPaneAuditLog,
  isPaneRecording,
  setPaneRecording,
  termRegistry,
} from "../lib/terminalRegistry";
import { TERMINAL_THEMES } from "../lib/themes";
import { collectLeafPanes, useAppStore } from "../store/useAppStore";
import type { SessionKind } from "../types";

interface TerminalPaneProps {
  tabId: string;
  paneId: string;
  sessionId: string;
  kind: SessionKind;
  title: string;
  status: "connected" | "connecting" | "disconnected";
  reconnectNonce: number;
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
  reconnectNonce,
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
    reconnectPane,
  } = useAppStore();

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [recording, setRecording] = useState(() => isPaneRecording(paneId));
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);

  const handleExportLog = useCallback(async () => {
    const content = getPaneAuditLog(paneId);
    if (!content.trim()) {
      toast.info("当前审计日志为空，请先开启 Rec 录制终端输出");
      return;
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const safeTitle = title.replace(/[^a-zA-Z0-9._-]+/g, "_") || "session";
    const defaultName = `arcshell-${safeTitle}-${stamp}.log`;

    try {
      if (isTauriRuntime()) {
        const picked = await bridge.pickSaveFile(defaultName, [
          { name: "Session Log", extensions: ["log", "txt"] },
        ]);
        if (!picked) return;
        await bridge.saveTextToPath(picked, content);
        toast.success(`已导出审计日志 → ${picked}`);
      } else {
        await bridge.saveTextToPath(defaultName, content);
        toast.success(`已导出审计日志 ${defaultName}`);
      }
    } catch (err) {
      toast.error(`导出日志失败: ${String(err)}`);
    }
  }, [paneId, title]);

  const handleToggleRec = useCallback(() => {
    const next = !isPaneRecording(paneId);
    setPaneRecording(paneId, next);
    setRecording(next);
    toast.success(next ? "已开启会话审计日志录制 (Rec)" : "已暂停会话审计日志录制");
  }, [paneId]);

  const handlePasteToPane = useCallback(async () => {
    const rec = termRegistry.get(paneId);
    if (!rec) return;
    try {
      const text = await bridge.readText();
      if (text) {
        rec.term.paste(text);
        rec.term.focus();
      }
    } catch {
      toast.error("读取剪贴板失败，请检查权限或使用 Ctrl+Shift+V");
    }
  }, [paneId]);

  // Create or re-attach persistent xterm instance
  useEffect(() => {
    const mount = containerRef.current;
    if (!mount) return;

    let rec = termRegistry.get(paneId);
    if (!rec) {
      const hostEl = document.createElement("div");
      hostEl.style.width = "100%";
      hostEl.style.height = "100%";

      const curSettings = useAppStore.getState().settings;
      const palette =
        TERMINAL_THEMES[curSettings.terminalTheme]?.theme ?? TERMINAL_THEMES["arc-obsidian"].theme;

      const term = new Terminal({
        fontFamily: curSettings.fontFamily,
        fontSize: curSettings.fontSize,
        lineHeight: curSettings.lineHeight,
        cursorStyle: curSettings.cursorStyle,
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

      term.attachCustomKeyEventHandler((e) => {
        if (e.type !== "keydown") return true;
        const mod = e.ctrlKey || e.metaKey;
        if (!mod) return true;

        const key = e.key.toLowerCase();
        // Let global shortcuts (Ctrl+K, font zoom Ctrl+=/+/ -/0) bubble to window
        if (!e.altKey && (key === "k" || key === "=" || key === "+" || key === "-" || key === "0")) {
          return false;
        }
        // Ctrl+F -> open inline terminal find bar
        if (key === "f" && !e.shiftKey) {
          e.preventDefault();
          setSearchOpen(true);
          return false;
        }
        // Ctrl+Shift+C -> copy selection
        if (key === "c" && e.shiftKey) {
          const sel = term.getSelection();
          if (sel) {
            void bridge.copyText(sel);
            term.clearSelection();
          }
          return false;
        }
        // Ctrl+Shift+V -> paste clipboard
        if (key === "v" && e.shiftKey) {
          void bridge
            .readText()
            .then((text) => {
              if (text) term.paste(text);
            })
            .catch(() => {});
          return false;
        }
        return true;
      });

      rec = {
        term,
        fit,
        search,
        hostEl,
        opened: false,
        openedSessionId: sessionId,
        reconnectNonce,
        recording: false,
        auditChunks: [],
        auditBytes: 0,
        decoder: new TextDecoder("utf-8", { fatal: false }),
      };
      termRegistry.set(paneId, rec);
    }

    mount.innerHTML = "";
    mount.appendChild(rec.hostEl);

    if (!rec.opened) {
      rec.term.open(rec.hostEl);
      rec.opened = true;
      rec.openedSessionId = sessionId;
      rec.reconnectNonce = reconnectNonce;
      try {
        rec.fit.fit();
      } catch {
        // ignore initial zero-size frame
      }
      void bridge.openShellPane(kind, sessionId, paneId, rec.term.cols || 96, rec.term.rows || 28);
    } else if (rec.openedSessionId !== sessionId || rec.reconnectNonce !== reconnectNonce) {
      rec.openedSessionId = sessionId;
      rec.reconnectNonce = reconnectNonce;
      rec.term.write("\r\n\x1b[36m[ArcShell] Reconnecting session...\x1b[0m\r\n");
      try {
        rec.fit.fit();
      } catch {
        // ignore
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
      // Dispose only if this pane was actually removed from all tabs (avoid disposing on maximize/StrictMode)
      const stillPresent = useAppStore
        .getState()
        .tabs.some((t) => collectLeafPanes(t.root).some((p) => p.paneId === paneId));
      if (!stillPresent) {
        disposePaneTerminal(paneId);
      }
    };
  }, [paneId, sessionId, kind, tabId, reconnectNonce]);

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
      void bridge.resizeShellPane(kind, paneId, rec.term.cols, rec.term.rows);
    } catch {
      // ignore
    }
  }, [
    paneId,
    kind,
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

  // Close context menu on outside click
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [ctxMenu]);

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const rec = termRegistry.get(paneId);
    if (!rec) return;

    if (settings.rightClickPaste) {
      if (rec.term.hasSelection()) {
        const sel = rec.term.getSelection();
        void bridge.copyText(sel);
        rec.term.clearSelection();
        toast.success("已复制选中文本");
      } else {
        void handlePasteToPane();
      }
      return;
    }

    setCtxMenu({ x: e.clientX, y: e.clientY });
  };

  const bgColor =
    TERMINAL_THEMES[settings.terminalTheme]?.theme.background ?? "var(--bg-void)";

  return (
    <div
      onMouseDown={() => setActivePane(tabId, paneId)}
      className={`flex flex-col h-full w-full min-w-0 min-h-0 overflow-hidden transition-shadow relative ${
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
          {status === "disconnected" && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void reconnectPane(tabId, paneId);
              }}
              className="ml-1 px-1.5 py-0.2 rounded bg-[var(--sig-amber)]/18 text-[var(--sig-amber)] hover:bg-[var(--sig-amber)]/30 text-[10px] font-medium flex items-center gap-1 cursor-pointer shrink-0"
              title="一键重新连接终端"
            >
              <RotateCw className="w-2.5 h-2.5" />
              <span>重连</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          {/* Session Audit Log Rec Toggle + .log Export */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleToggleRec();
            }}
            className={`px-1.5 h-5 rounded flex items-center gap-1 text-[10px] font-mono-code cursor-pointer transition-colors ${
              recording
                ? "bg-[var(--sig-crimson)]/20 text-[var(--sig-crimson)] font-semibold"
                : "hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
            title={recording ? "停止会话审计日志录制" : "开启会话审计日志录制 (Rec)"}
          >
            <CircleDot className={`w-2.5 h-2.5 ${recording ? "animate-pulse" : ""}`} />
            <span>Rec</span>
          </button>
          {(recording || hasPaneAuditLog(paneId)) && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void handleExportLog();
              }}
              className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--accent)] cursor-pointer"
              title="导出会话审计日志 (.log)"
            >
              <FileDown className="w-3 h-3" />
            </button>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void reconnectPane(tabId, paneId);
            }}
            disabled={status === "connecting"}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
            title="重新连接当前窗格"
          >
            <RotateCw className={`w-3 h-3 ${status === "connecting" ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setSearchOpen((v) => !v);
            }}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            title="搜索终端输出 (Ctrl+F)"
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
      <div
        ref={containerRef}
        onContextMenu={handleContextMenu}
        className="flex-1 min-h-0 min-w-0 relative"
      />

      {/* Right-click Context Menu (when rightClickPaste is disabled) */}
      {ctxMenu && (
        <div
          style={{
            left: Math.min(ctxMenu.x, window.innerWidth - 180),
            top: Math.min(ctxMenu.y, window.innerHeight - 200),
          }}
          className="fixed z-50 w-[170px] py-1 rounded-[7px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] shadow-xl text-[12px]"
        >
          <button
            type="button"
            onClick={() => {
              const rec = termRegistry.get(paneId);
              if (rec?.term.hasSelection()) {
                void bridge.copyText(rec.term.getSelection());
                rec.term.clearSelection();
                toast.success("已复制选中文本");
              }
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <Copy className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>复制 (Ctrl+Shift+C)</span>
          </button>
          <button
            type="button"
            onClick={() => void handlePasteToPane()}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <ClipboardPaste className="w-3.5 h-3.5 text-[var(--sig-emerald)]" />
            <span>粘贴 (Ctrl+Shift+V)</span>
          </button>
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <Search className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
            <span>搜索输出 (Ctrl+F)</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExportLog()}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <FileDown className="w-3.5 h-3.5 text-[var(--sig-amber)]" />
            <span>导出日志 (.log)</span>
          </button>
          <div className="my-1 h-px bg-[var(--border-hairline)]" />
          <button
            type="button"
            onClick={() => termRegistry.get(paneId)?.term.clear()}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer text-left"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>清空缓冲区</span>
          </button>
        </div>
      )}
    </div>
  );
};
