import React, { useCallback, useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { SearchAddon } from "@xterm/addon-search";
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  BookmarkPlus,
  CircleDot,
  ClipboardPaste,
  Columns2,
  Copy,
  Eraser,
  FileDown,
  Highlighter,
  Lock,
  Maximize2,
  Minimize2,
  RotateCcw,
  RotateCw,
  Rows2,
  Search,
  Sparkles,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { bridge } from "../lib/bridge";
import {
  disposePaneTerminal,
  getPaneAuditLog,
  getPaneEncoding,
  getPaneRecentText,
  hasPaneAuditLog,
  isPaneRecording,
  normalizeTerminalEncoding,
  resetPaneParserState,
  resolveScrollbackLines,
  setPaneEncoding,
  setPaneRecording,
  termRegistry,
  type TerminalEncodingId,
} from "../lib/terminalRegistry";
import { TERMINAL_THEMES } from "../lib/themes";
import { collectLeafPanes, useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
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
    updateSettings,
    lockedPanes,
    togglePaneLock,
    setPendingMultilinePaste,
    setActivePane,
    splitActivePane,
    toggleMaximizePane,
    closePane,
    reconnectPane,
    openSftpTab,
    openAiWithDraft,
    openSnippetModal,
    sessions,
  } = useAppStore(
    useShallow((s) => ({
      settings: s.settings,
      updateSettings: s.updateSettings,
      lockedPanes: s.lockedPanes,
      togglePaneLock: s.togglePaneLock,
      setPendingMultilinePaste: s.setPendingMultilinePaste,
      setActivePane: s.setActivePane,
      splitActivePane: s.splitActivePane,
      toggleMaximizePane: s.toggleMaximizePane,
      closePane: s.closePane,
      reconnectPane: s.reconnectPane,
      openSftpTab: s.openSftpTab,
      openAiWithDraft: s.openAiWithDraft,
      openSnippetModal: s.openSnippetModal,
      sessions: s.sessions,
    }))
  );

  const isLocked = Boolean(lockedPanes[paneId]);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);
  const [searchRegex, setSearchRegex] = useState(false);
  const [searchWholeWord, setSearchWholeWord] = useState(false);
  const [searchResult, setSearchResult] = useState<{ index: number; count: number } | null>(null);
  const lastBellToastRef = useRef<number>(0);
  const [recording, setRecording] = useState(() => isPaneRecording(paneId));
  const [paneEncoding, setPaneEncodingState] = useState<TerminalEncodingId>(() =>
    normalizeTerminalEncoding(sessions[sessionId]?.encoding || getPaneEncoding(paneId))
  );
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [selPill, setSelPill] = useState<{ x: number; y: number; text: string } | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [retryingOpen, setRetryingOpen] = useState(false);

  useEffect(() => {
    if (!selPill) return;
    const hide = () => setSelPill(null);
    window.addEventListener("mousedown", hide);
    window.addEventListener("keydown", hide);
    return () => {
      window.removeEventListener("mousedown", hide);
      window.removeEventListener("keydown", hide);
    };
  }, [selPill]);

  const attemptPasteText = useCallback(
    (text: string) => {
      if (!text) return;
      const state = useAppStore.getState();
      if (state.lockedPanes[paneId]) {
        toast.warning("当前窗格已锁定输入，请先解锁 (Alt+L)");
        return;
      }
      if (state.settings.pasteConfirmMultiline && /\r?\n/.test(text)) {
        const lineCount = text.split(/\r?\n/).length;
        setPendingMultilinePaste({ paneId, text, lineCount });
        return;
      }
      const rec = termRegistry.get(paneId);
      if (rec) {
        rec.term.paste(text);
        rec.term.focus();
      }
    },
    [paneId, setPendingMultilinePaste]
  );

  const handleExportLog = useCallback(async () => {
    let content = getPaneAuditLog(paneId);
    if (!content.trim()) {
      const rec = termRegistry.get(paneId);
      if (rec) {
        const buf = rec.term.buffer.active;
        const lines: string[] = [];
        for (let i = 0; i < buf.length; i++) {
          lines.push(buf.getLine(i)?.translateToString(true) ?? "");
        }
        while (lines.length > 0 && lines[lines.length - 1] === "") {
          lines.pop();
        }
        if (lines.length > 0) {
          content = `=== ArcShell Terminal Scrollback Export (${new Date().toISOString()}) ===\n${lines.join("\n")}\n`;
        }
      }
    }
    if (!content.trim()) {
      toast.info("当前终端缓冲与审计日志均为空");
      return;
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const safeTitle = title.replace(/[^a-zA-Z0-9._-]+/g, "_") || "session";
    const defaultName = `arcshell-${safeTitle}-${stamp}.log`;

    try {
      const saved = await bridge.saveTextWithPicker(defaultName, content, [
        { name: "Session Log", extensions: ["log", "txt"] },
      ]);
      if (saved) toast.success(`已导出审计日志 → ${saved}`);
    } catch (err) {
      toast.error(`导出日志失败: ${String(err)}`);
    }
  }, [paneId, title]);

  const handleToggleRec = useCallback(() => {
    const next = !isPaneRecording(paneId);
    setPaneRecording(paneId, next);
    setRecording(next);
    const rec = termRegistry.get(paneId);
    if (next) {
      void bridge
        .startPaneRecording(paneId, title, rec?.term.cols || 100, rec?.term.rows || 30)
        .then((fname) => {
          toast.success(
            fname
              ? `已开启会话审计录制（磁盘 .cast: ${fname}）`
              : "已开启会话审计日志录制 (Rec)"
          );
        })
        .catch(() => {
          toast.success("已开启会话审计日志录制 (Rec)");
        });
    } else {
      void bridge
        .stopPaneRecording(paneId)
        .then((fname) => {
          toast.success(
            fname ? `录像已落盘保存 → recordings/${fname}` : "已暂停会话审计日志录制"
          );
        })
        .catch(() => {
          toast.success("已暂停会话审计日志录制");
        });
    }
  }, [paneId, title]);

  const handlePasteToPane = useCallback(async () => {
    try {
      const text = await bridge.readText();
      if (text) {
        attemptPasteText(text);
      }
    } catch {
      toast.error("读取剪贴板失败，请检查权限或使用 Ctrl+Shift+V");
    }
  }, [attemptPasteText]);

  const handleClearBuffer = useCallback(() => {
    const rec = termRegistry.get(paneId);
    if (!rec) return;
    rec.term.clear();
  }, [paneId]);

  const handleResetTerminal = useCallback(() => {
    const rec = termRegistry.get(paneId);
    if (!rec) return;
    resetPaneParserState(paneId);
    rec.term.reset();
    toast.info("已重置终端状态");
  }, [paneId]);

  const handleRetryOpenShell = useCallback(async () => {
    const rec = termRegistry.get(paneId);
    if (!rec || retryingOpen) return;
    setRetryingOpen(true);
    setOpenError(null);
    const sessMeta = useAppStore.getState().sessions[sessionId];
    try {
      await bridge.openShellPane(
        kind,
        sessionId,
        paneId,
        rec.term.cols || 96,
        rec.term.rows || 28,
        sessMeta?.protocol ?? "ssh",
        sessMeta?.hostLabel,
        sessMeta?.localShell
      );
      rec.term.focus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setOpenError(msg || "终端会话启动失败");
    } finally {
      setRetryingOpen(false);
    }
  }, [kind, paneId, retryingOpen, sessionId]);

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
        scrollback: resolveScrollbackLines(curSettings.terminalScrollback),
        allowProposedApi: true,
        theme: palette,
      });

      const fit = new FitAddon();
      const search = new SearchAddon();
      term.loadAddon(fit);
      term.loadAddon(search);
      term.loadAddon(
        new WebLinksAddon((_, uri) => {
          void bridge.openUrl(uri);
        })
      );

      const initialEnc = normalizeTerminalEncoding(
        useAppStore.getState().sessions[sessionId]?.encoding
      );
      const initialDecoder = (() => {
        try {
          return new TextDecoder(initialEnc, { fatal: false });
        } catch {
          return new TextDecoder("utf-8", { fatal: false });
        }
      })();
      const initialHlDecoder = (() => {
        try {
          return new TextDecoder(initialEnc, { fatal: false });
        } catch {
          return new TextDecoder("utf-8", { fatal: false });
        }
      })();

      rec = {
        term,
        fit,
        search,
        hostEl,
        opened: false,
        openedSessionId: sessionId,
        reconnectNonce,
        encoding: initialEnc,
        recording: false,
        auditChunks: [],
        auditBytes: 0,
        decoder: initialDecoder,
        highlightDecoder: initialHlDecoder,
        altScreen: false,
        pendingAnsiTail: "",
        auditPendingTail: "",
        zmodemReceiving: false,
        zmodemChunks: [],
        zmodemBytes: 0,
        zmodemLastTriggerAt: 0,
        flowPendingBytes: 0,
        flowPaused: false,
        flowPauseSentAt: 0,
      };
      termRegistry.set(paneId, rec);
      setPaneEncodingState(initialEnc);
    }

    // Bind custom key handler on every mount so split/reorder remounts use fresh closures
    rec.term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      // Match App.tsx !inTerminal policy: bubble Alt+1..9 and Alt+Shift+(C/Q/L/N/F/Z);
      // forward plain Alt+F/C/L/N/Q/Z natively to the SSH PTY.
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        const k = e.key.toLowerCase();
        if (
          /^[1-9]$/.test(k) ||
          (e.shiftKey && (k === "c" || k === "q" || k === "l" || k === "n" || k === "f" || k === "z"))
        ) {
          return false;
        }
      }
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return true;

      const key = e.key.toLowerCase();
      // Match App.tsx !inTerminal policy: bubble Shift-qualified global shortcuts (Ctrl+Shift+P/K/I/B/T/?),
      // Ctrl+Tab, and font zoom Ctrl+=/+/-/0; forward plain Ctrl+K, Ctrl+I, and Ctrl+/ to SSH PTY.
      if (
        e.key === "Tab" ||
        (!e.altKey &&
          e.shiftKey &&
          (key === "p" || key === "k" || key === "i" || key === "b" || key === "t" || e.key === "?" || key === "/")) ||
        (!e.altKey && (key === "=" || key === "+" || key === "-" || key === "0"))
      ) {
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
        const sel = rec.term.getSelection();
        if (sel) {
          void bridge.copyText(sel);
          rec.term.clearSelection();
        }
        return false;
      }
      // Ctrl+Shift+V -> paste clipboard with multiline safety check
      if (key === "v" && e.shiftKey) {
        void bridge
          .readText()
          .then((text) => {
            if (text) attemptPasteText(text);
          })
          .catch(() => {});
        return false;
      }
      return true;
    });

    mount.innerHTML = "";
    mount.appendChild(rec.hostEl);

    let effectDisposed = false;
    const sessMeta = useAppStore.getState().sessions[sessionId];
    const openShellWithErrorHandling = (targetRec: typeof rec) => {
      setOpenError(null);
      void bridge
        .openShellPane(
          kind,
          sessionId,
          paneId,
          targetRec.term.cols || 96,
          targetRec.term.rows || 28,
          sessMeta?.protocol ?? "ssh",
          sessMeta?.hostLabel,
          sessMeta?.localShell
        )
        .then(() => {
          if (!effectDisposed) setOpenError(null);
        })
        .catch((err) => {
          if (effectDisposed) return;
          const msg = err instanceof Error ? err.message : String(err);
          setOpenError(msg || "终端会话启动失败");
          targetRec.term.write(`\r\n\x1b[31m[ArcShell] 打开终端失败: ${msg}\x1b[0m\r\n`);
        });
    };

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
      openShellWithErrorHandling(rec);
    } else if (rec.openedSessionId !== sessionId || rec.reconnectNonce !== reconnectNonce) {
      rec.openedSessionId = sessionId;
      rec.reconnectNonce = reconnectNonce;
      resetPaneParserState(paneId);
      rec.term.write("\r\n\x1b[36m[ArcShell] Reconnecting session...\x1b[0m\r\n");
      try {
        rec.fit.fit();
      } catch {
        // ignore
      }
      openShellWithErrorHandling(rec);
    } else {
      try {
        rec.fit.fit();
      } catch {
        // ignore
      }
    }

    const onDataDisposable = rec.term.onData((data) => {
      const state = useAppStore.getState();
      if (state.lockedPanes[paneId]) {
        return;
      }
      const tab = state.tabs.find((t) => t.id === tabId);
      if (tab?.broadcastMode) {
        for (const leaf of collectLeafPanes(tab.root)) {
          if (!state.lockedPanes[leaf.paneId]) {
            void bridge.writeShellPane(
              leaf.kind,
              leaf.paneId,
              data,
              getPaneEncoding(leaf.paneId)
            );
          }
        }
      } else {
        void bridge.writeShellPane(kind, paneId, data, getPaneEncoding(paneId));
      }
    });

    // Copy on Select (debounced)
    let copyTimer: ReturnType<typeof setTimeout> | null = null;
    const onSelDisposable = rec.term.onSelectionChange(() => {
      if (copyTimer) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        const curState = useAppStore.getState();
        if (!curState.settings.copyOnSelect) return;
        const curRec = termRegistry.get(paneId);
        if (!curRec || !curRec.term.hasSelection()) return;
        const sel = curRec.term.getSelection();
        if (sel) {
          void bridge.copyText(sel).catch(() => {});
        }
      }, 150);
    });

    // Subscribe to @xterm/addon-search match count updates
    const onSearchResultsDisposable = rec.search.onDidChangeResults((ev) => {
      setSearchResult({ index: ev.resultIndex, count: ev.resultCount });
    });

    // Subscribe to terminal BEL (\x07) for background-tab completion alerts
    const onBellDisposable = rec.term.onBell(() => {
      const cur = useAppStore.getState();
      if (cur.settings.bellNotificationEnabled === false) return;
      if (cur.activeTabId !== tabId) {
        cur.markTabBell(tabId);
        const now = Date.now();
        if (now - lastBellToastRef.current > 4000) {
          lastBellToastRef.current = now;
          toast.info(`后台终端响铃：${title}`, { duration: 3200 });
        }
      }
    });

    // Intercept native browser / Ctrl+V paste events for Lock & Multiline safety
    const onPasteCapture = (e: ClipboardEvent) => {
      const state = useAppStore.getState();
      if (state.lockedPanes[paneId]) {
        e.preventDefault();
        e.stopPropagation();
        toast.warning("当前窗格已锁定输入，请先解锁 (Alt+L)");
        return;
      }
      const pasted = e.clipboardData?.getData("text/plain") ?? "";
      if (state.settings.pasteConfirmMultiline && /\r?\n/.test(pasted)) {
        e.preventDefault();
        e.stopPropagation();
        setPendingMultilinePaste({
          paneId,
          text: pasted,
          lineCount: pasted.split(/\r?\n/).length,
        });
      }
    };
    rec.hostEl.addEventListener("paste", onPasteCapture, true);

    let resizeRaf: number | null = null;
    let resizeIpcTimer: number | null = null;
    let lastSentCols = rec.term.cols;
    let lastSentRows = rec.term.rows;
    const observer = new ResizeObserver(() => {
      if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null;
        const current = termRegistry.get(paneId);
        if (!current) return;
        try {
          current.fit.fit();
          const cols = current.term.cols;
          const rows = current.term.rows;
          if (resizeIpcTimer !== null) window.clearTimeout(resizeIpcTimer);
          resizeIpcTimer = window.setTimeout(() => {
            resizeIpcTimer = null;
            const latest = termRegistry.get(paneId);
            const finalCols = latest?.term.cols ?? cols;
            const finalRows = latest?.term.rows ?? rows;
            if (finalCols === lastSentCols && finalRows === lastSentRows) return;
            lastSentCols = finalCols;
            lastSentRows = finalRows;
            void bridge.resizeShellPane(kind, paneId, finalCols, finalRows).catch(() => {});
          }, 100);
        } catch {
          // ignore resize errors when hidden
        }
      });
    });
    observer.observe(mount);

    return () => {
      effectDisposed = true;
      if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
      if (resizeIpcTimer !== null) window.clearTimeout(resizeIpcTimer);
      if (copyTimer) clearTimeout(copyTimer);
      onDataDisposable.dispose();
      onSelDisposable.dispose();
      onSearchResultsDisposable.dispose();
      onBellDisposable.dispose();
      rec?.hostEl.removeEventListener("paste", onPasteCapture, true);
      observer.disconnect();
      // Dispose only if this pane was actually removed from all tabs (avoid disposing on maximize/StrictMode)
      const stillPresent = useAppStore
        .getState()
        .tabs.some((t) => collectLeafPanes(t.root).some((p) => p.paneId === paneId));
      if (!stillPresent) {
        disposePaneTerminal(paneId);
      }
    };
  }, [paneId, sessionId, kind, tabId, reconnectNonce, attemptPasteText, setPendingMultilinePaste]);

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
    rec.term.options.scrollback = resolveScrollbackLines(settings.terminalScrollback);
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
    settings.terminalScrollback,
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
        isLocked
          ? "ring-1 ring-inset ring-[var(--sig-crimson)]/65"
          : broadcastMode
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
          {isLocked && (
            <span className="text-[9.5px] px-1 rounded bg-[var(--sig-crimson)]/20 text-[var(--sig-crimson)] font-mono-code">
              LOCKED
            </span>
          )}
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
              className="ml-1 px-1.5 py-0.5 rounded bg-[var(--sig-amber)]/18 text-[var(--sig-amber)] hover:bg-[var(--sig-amber)]/30 text-[10px] font-medium flex items-center gap-1 cursor-pointer shrink-0"
              title="一键重新连接终端"
            >
              <RotateCw className="w-2.5 h-2.5" />
              <span>重连</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          {kind !== "local" && (
            <select
              value={paneEncoding}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => {
                const nextEnc = setPaneEncoding(paneId, e.target.value);
                setPaneEncodingState(nextEnc);
                toast.info(`终端字符编码已切换为 ${nextEnc.toUpperCase()}`);
              }}
              className="h-5 px-1 mr-0.5 rounded bg-[var(--bg-void)]/75 border border-[var(--border-hairline)] text-[9.5px] font-mono-code text-[var(--text-secondary)] hover:text-[var(--text-primary)] outline-none cursor-pointer"
              title="切换终端字符编码（支持老旧网络设备/国产系统 GBK/GB18030/Big5）"
            >
              <option value="utf-8">UTF-8</option>
              <option value="gb18030">GB18030</option>
              <option value="gbk">GBK</option>
              <option value="big5">Big5</option>
            </select>
          )}
          {(kind === "ssh" || kind === "demo") &&
            sessions[sessionId]?.protocol !== "telnet" &&
            sessions[sessionId]?.protocol !== "serial" && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openSftpTab(sessionId);
              }}
              className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--accent)] cursor-pointer transition-colors"
              title="打开 SFTP 双栏文件传输 (Alt+F)"
            >
              <ArrowLeftRight className="w-3 h-3" />
            </button>
          )}
          {/* Lock Input Toggle */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              togglePaneLock(paneId);
            }}
            className={`p-1 rounded cursor-pointer transition-colors ${
              isLocked
                ? "bg-[var(--sig-crimson)]/20 text-[var(--sig-crimson)]"
                : "hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
            title={isLocked ? "解除输入锁定 (Alt+L)" : "锁定终端输入，防止误操作 (Alt+L)"}
          >
            {isLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
          </button>

          {/* Keyword Highlight Live Toggle */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void updateSettings({ highlightEnabled: !settings.highlightEnabled });
            }}
            className={`p-1 rounded cursor-pointer transition-colors ${
              settings.highlightEnabled
                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                : "hover:bg-[var(--bg-hover)] text-[var(--text-muted)]"
            }`}
            title={settings.highlightEnabled ? "关闭关键字高亮" : "开启关键字高亮"}
          >
            <Highlighter className="w-3 h-3" />
          </button>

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
              handleClearBuffer();
            }}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            title="清屏并清空缓冲"
          >
            <Eraser className="w-3 h-3" />
          </button>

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

      {/* Inline Find Bar (Regex / Case / WholeWord + Live Match Counter) */}
      {searchOpen && (() => {
        const searchOpts = {
          caseSensitive: searchCaseSensitive,
          regex: searchRegex,
          wholeWord: searchWholeWord,
          decorations: {
            matchBackground: "#F59E0B55",
            matchBorder: "#F59E0B88",
            matchOverviewRuler: "#F59E0B",
            activeMatchBackground: "#38BDF8AA",
            activeMatchBorder: "#38BDF8",
            activeMatchColorOverviewRuler: "#38BDF8",
          },
        };
        const runFind = (q: string, dir: "next" | "prev" = "next", override?: Partial<typeof searchOpts>) => {
          const addon = termRegistry.get(paneId)?.search;
          if (!addon) return;
          if (!q) {
            addon.clearDecorations();
            setSearchResult(null);
            return;
          }
          const opts = { ...searchOpts, ...override };
          if (dir === "prev") addon.findPrevious(q, opts);
          else addon.findNext(q, opts);
        };
        return (
          <div className="h-[30px] px-2 bg-[var(--bg-surface)] border-b border-[var(--border-hairline)] flex items-center gap-1 shrink-0">
            <Search className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
            <input
              autoFocus
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                runFind(e.target.value, "next");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  runFind(searchQuery, e.shiftKey ? "prev" : "next");
                } else if (e.key === "Escape") {
                  termRegistry.get(paneId)?.search.clearDecorations();
                  setSearchResult(null);
                  setSearchOpen(false);
                }
              }}
              placeholder={searchRegex ? "正则查找 (Enter 下一个)..." : "查找关键词 (Enter 下一个)..."}
              className="flex-1 min-w-[100px] h-5 bg-transparent outline-none text-[11.5px] font-mono-code text-[var(--text-primary)]"
            />
            {searchQuery && searchResult && (
              <span
                className={`px-1 text-[10px] font-mono-code tabular-nums shrink-0 ${
                  searchResult.count === 0 ? "text-[var(--sig-crimson)]" : "text-[var(--text-secondary)]"
                }`}
              >
                {searchResult.count === 0
                  ? "0/0"
                  : `${Math.max(0, searchResult.index) + 1}/${searchResult.count}`}
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                const next = !searchCaseSensitive;
                setSearchCaseSensitive(next);
                if (searchQuery) runFind(searchQuery, "next", { caseSensitive: next });
              }}
              title="区分大小写 (Case Sensitive)"
              className={`h-5 px-1 rounded text-[10px] font-mono-code cursor-pointer ${
                searchCaseSensitive
                  ? "bg-[var(--accent-soft)] text-[var(--accent)] font-semibold"
                  : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              Aa
            </button>
            <button
              type="button"
              onClick={() => {
                const next = !searchWholeWord;
                setSearchWholeWord(next);
                if (searchQuery) runFind(searchQuery, "next", { wholeWord: next });
              }}
              title="全词匹配 (Whole Word)"
              className={`h-5 px-1 rounded text-[10px] font-mono-code cursor-pointer ${
                searchWholeWord
                  ? "bg-[var(--accent-soft)] text-[var(--accent)] font-semibold"
                  : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              \b
            </button>
            <button
              type="button"
              onClick={() => {
                const next = !searchRegex;
                setSearchRegex(next);
                if (searchQuery) runFind(searchQuery, "next", { regex: next });
              }}
              title="正则表达式 (Regex)"
              className={`h-5 px-1 rounded text-[10px] font-mono-code cursor-pointer ${
                searchRegex
                  ? "bg-[var(--accent-soft)] text-[var(--accent)] font-semibold"
                  : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              .*
            </button>
            <button
              type="button"
              onClick={() => runFind(searchQuery, "prev")}
              title="上一个匹配 (Shift+Enter)"
              className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
            >
              <ArrowUp className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => runFind(searchQuery, "next")}
              title="下一个匹配 (Enter)"
              className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
            >
              <ArrowDown className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => {
                termRegistry.get(paneId)?.search.clearDecorations();
                setSearchResult(null);
                setSearchOpen(false);
              }}
              className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        );
      })()}

      {/* Shell Open Error Banner with Retry */}
      {openError && (
        <div
          role="alert"
          className="px-3 py-1.5 bg-[var(--sig-crimson)]/12 border-b border-[var(--sig-crimson)]/35 flex items-center justify-between gap-2 text-[11.5px] shrink-0"
        >
          <span className="text-[var(--sig-crimson)] truncate">
            打开终端会话失败：{openError}
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={retryingOpen}
              onClick={() => void handleRetryOpenShell()}
              className="h-6 px-2 rounded bg-[var(--sig-crimson)] text-white hover:brightness-110 disabled:opacity-50 inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer"
            >
              <RotateCw className={`w-3 h-3 ${retryingOpen ? "animate-spin" : ""}`} />
              <span>{retryingOpen ? "重试中..." : "重试"}</span>
            </button>
            {kind === "ssh" && (
              <button
                type="button"
                onClick={() => {
                  setOpenError(null);
                  void reconnectPane(tabId, paneId);
                }}
                className="h-6 px-2 rounded bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[var(--text-primary)] hover:border-[var(--accent)] text-[11px] cursor-pointer"
              >
                重新连接
              </button>
            )}
            <button
              type="button"
              onClick={() => setOpenError(null)}
              aria-label="关闭错误提示"
              className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}

      {/* xterm.js Canvas Mount */}
      <div
        ref={containerRef}
        onContextMenu={handleContextMenu}
        onMouseUp={(e) => {
          if (e.button !== 0 || settings.selectionToolbarEnabled === false) return;
          window.setTimeout(() => {
            const rec = termRegistry.get(paneId);
            const selected = rec?.term.getSelection().trim() ?? "";
            if (selected.length >= 2) {
              setSelPill({ x: e.clientX, y: e.clientY, text: selected });
            } else {
              setSelPill(null);
            }
          }, 15);
        }}
        className="flex-1 min-h-0 min-w-0 relative"
      />

      {/* Selection Floating Action Pill */}
      {selPill && (
        <div
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            left: Math.max(8, Math.min(selPill.x - 110, window.innerWidth - 285)),
            top: Math.max(46, selPill.y - 40),
          }}
          className="fixed z-50 px-1 py-0.5 rounded-[7px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] shadow-xl flex items-center gap-0.5 text-[11px]"
        >
          <button
            type="button"
            onClick={() => {
              void bridge.copyText(selPill.text);
              setSelPill(null);
              toast.success("已复制选中文本");
            }}
            className="h-6 px-2 rounded hover:bg-[var(--bg-hover)] text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
          >
            <Copy className="w-3 h-3 text-[var(--accent)]" />
            <span>复制</span>
          </button>
          <button
            type="button"
            onClick={() => {
              openAiWithDraft({
                mode: "explain",
                prompt: "请分析这段终端输出/日志，说明原因并给出建议排查或修复命令。",
                context: selPill.text,
              });
              setSelPill(null);
            }}
            className="h-6 px-2 rounded hover:bg-[var(--sig-violet)]/15 text-[var(--sig-violet)] font-medium flex items-center gap-1 cursor-pointer"
          >
            <Sparkles className="w-3 h-3" />
            <span>AI 解释</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setSearchQuery(selPill.text.split(/\r?\n/)[0].slice(0, 60));
              setSearchOpen(true);
              termRegistry.get(paneId)?.search.findNext(selPill.text.split(/\r?\n/)[0].slice(0, 60));
              setSelPill(null);
            }}
            className="h-6 px-2 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
          >
            <Search className="w-3 h-3" />
            <span>查找</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const clean = selPill.text.trim();
              openSnippetModal({
                id: "",
                title: clean.split(/\r?\n/)[0].slice(0, 32),
                category: "Custom",
                command: clean,
                description: "来自终端选区收藏",
                autoEnter: true,
                tags: ["terminal"],
                favorite: false,
              });
              setSelPill(null);
            }}
            className="h-6 px-2 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
            title="保存为命令片段"
          >
            <BookmarkPlus className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Right-click Context Menu (when rightClickPaste is disabled) */}
      {ctxMenu && (
        <div
          style={{
            left: Math.min(ctxMenu.x, window.innerWidth - 195),
            top: Math.min(ctxMenu.y, window.innerHeight - 270),
          }}
          className="fixed z-50 w-[186px] py-1 rounded-[7px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] shadow-xl text-[12px]"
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
            onClick={() => {
              const rec = termRegistry.get(paneId);
              const sel = rec?.term.getSelection().trim();
              const ctx = sel || getPaneRecentText(paneId, 60);
              openAiWithDraft({
                mode: "explain",
                prompt: sel
                  ? "请解释这段选中的终端输出，并给出处理建议。"
                  : "请分析最近终端输出里的异常或报错，给出排查与修复命令。",
                context: ctx,
              });
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--sig-violet)] cursor-pointer text-left"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>AI 诊断当前输出 (Ctrl+I)</span>
          </button>
          <button
            type="button"
            onClick={() => togglePaneLock(paneId)}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            {isLocked ? (
              <Unlock className="w-3.5 h-3.5 text-[var(--sig-emerald)]" />
            ) : (
              <Lock className="w-3.5 h-3.5 text-[var(--sig-amber)]" />
            )}
            <span>{isLocked ? "解除锁定 (Alt+L)" : "锁定输入 (Alt+L)"}</span>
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
            onClick={handleClearBuffer}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer text-left"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>清屏并清空缓冲</span>
          </button>
          <button
            type="button"
            onClick={handleResetTerminal}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer text-left"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>重置终端</span>
          </button>
        </div>
      )}
    </div>
  );
};
