import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookmarkPlus,
  History,
  Search,
  Send,
  Terminal,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { collectLeafPanes, useAppStore } from "../store/useAppStore";

type ComposeScope = "pane" | "tab" | "all";

export const ComposeBar: React.FC = () => {
  const {
    settings,
    updateSettings,
    tabs,
    activeTabId,
    commandHistory,
    clearCommandHistory,
    sendCommandToScope,
    openSnippetModal,
  } = useAppStore();

  const [text, setText] = useState("");
  const [scope, setScope] = useState<ComposeScope>("pane");
  const [histIdx, setHistIdx] = useState<number>(-1);
  const [histOpen, setHistOpen] = useState(false);
  const [histQuery, setHistQuery] = useState("");
  const [confirmDangerous, setConfirmDangerous] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const totalSessions = tabs.filter((t) => t.viewMode !== "sftp").length;
  const activeTab = tabs.find((t) => t.id === activeTabId);
  const activeTabPanes =
    activeTab && activeTab.viewMode !== "sftp" ? collectLeafPanes(activeTab.root).length : 0;

  useEffect(() => {
    if (!histOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setHistOpen(false);
      }
    };
    window.addEventListener("mousedown", onOutside);
    return () => window.removeEventListener("mousedown", onOutside);
  }, [histOpen]);

  const filteredHistory = useMemo(() => {
    const q = histQuery.trim().toLowerCase();
    const list = q
      ? commandHistory.filter((c) => c.toLowerCase().includes(q))
      : commandHistory;
    return list.slice(0, 60);
  }, [commandHistory, histQuery]);

  if (!settings.composeBarOpen) return null;

  const isDangerousCommand = (cmd: string): boolean =>
    /\b(rm\s+-[^\n]*r[^\n]*f|mkfs|shutdown|reboot|poweroff|halt|dd\s+if=|wipefs|chmod\s+-R\s+777\s+\/)\b/i.test(
      cmd
    ) || /:\(\)\s*\{/.test(cmd);

  const handleSend = async (bypassConfirm = false) => {
    if (!text.trim()) return;
    if (!bypassConfirm && scope === "all" && totalSessions > 1 && isDangerousCommand(text)) {
      setConfirmDangerous(true);
      toast.warning("检测到高危命令将广播到全部会话，请点击确认按钮继续");
      return;
    }
    setConfirmDangerous(false);
    const toSend = text.replace(/\r?\n/g, "\r");
    await sendCommandToScope(toSend, scope, true);
    setText("");
    setHistIdx(-1);
  };

  const handleSaveAsSnippet = () => {
    const clean = text.trim();
    if (!clean) {
      toast.info("请先在输入框中填写要保存的命令");
      return;
    }
    const firstLine = clean.split(/\r?\n/)[0] || clean;
    openSnippetModal({
      id: "",
      title: firstLine.slice(0, 32),
      category: "Custom",
      command: clean,
      description: "来自命令行编排栏 (Compose Bar)",
      autoEnter: true,
      tags: ["compose"],
      favorite: true,
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void handleSend();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.altKey) {
      if (!text.includes("\n")) {
        e.preventDefault();
        void handleSend();
      }
      return;
    }
    if (e.key === "ArrowUp" && !text.includes("\n") && commandHistory.length > 0) {
      e.preventDefault();
      const nextIdx = Math.min(commandHistory.length - 1, histIdx + 1);
      setHistIdx(nextIdx);
      setText(commandHistory[nextIdx] ?? "");
      return;
    }
    if (e.key === "ArrowDown" && !text.includes("\n") && histIdx >= 0) {
      e.preventDefault();
      const nextIdx = histIdx - 1;
      setHistIdx(nextIdx);
      setText(nextIdx >= 0 ? commandHistory[nextIdx] ?? "" : "");
    }
  };

  const lineCount = Math.min(4, Math.max(1, text.split("\n").length));

  return (
    <section className="shrink-0 bg-[var(--bg-surface)] border-t border-[var(--border-hairline)] px-2.5 py-1.5 space-y-1.5 select-none relative">
      {/* Top Row: Scope Pills + Hints + History/Save/Close */}
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-1 flex-wrap">
          <span className="flex items-center gap-1 text-[var(--text-muted)] mr-1">
            <Terminal className="w-3 h-3 text-[var(--accent)]" />
            <span className="font-medium text-[var(--text-secondary)]">编排栏</span>
          </span>

          <button
            type="button"
            onClick={() => setScope("pane")}
            className={`px-2 py-0.5 rounded-[4px] border cursor-pointer transition-colors ${
              scope === "pane"
                ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)] font-medium"
                : "bg-[var(--bg-void)] border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            当前窗格
          </button>

          <button
            type="button"
            onClick={() => setScope("tab")}
            className={`px-2 py-0.5 rounded-[4px] border cursor-pointer transition-colors ${
              scope === "tab"
                ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)] font-medium"
                : "bg-[var(--bg-void)] border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            当前标签分屏{activeTabPanes > 1 ? ` (${activeTabPanes})` : ""}
          </button>

          <button
            type="button"
            onClick={() => setScope("all")}
            className={`px-2 py-0.5 rounded-[4px] border cursor-pointer transition-colors flex items-center gap-1 ${
              scope === "all"
                ? "bg-[var(--sig-amber)]/20 border-[var(--sig-amber)] text-[var(--sig-amber)] font-semibold"
                : "bg-[var(--bg-void)] border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span>全部会话 ({totalSessions})</span>
          </button>

          {scope === "all" && (
            <span className="px-1.5 py-0.5 rounded bg-[var(--sig-amber)]/15 border border-[var(--sig-amber)]/40 text-[var(--sig-amber)] text-[10px] font-medium flex items-center gap-1">
              <AlertTriangle className="w-2.5 h-2.5" />
              <span>全局广播警告</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span className="hidden xl:inline text-[10px] text-[var(--text-muted)]">
            Enter 发送 · Shift+Enter 换行 · ↑↓ 历史
          </span>

          <div className="relative" ref={popoverRef}>
            <button
              type="button"
              onClick={() => setHistOpen((v) => !v)}
              className={`h-6 px-2 rounded-[4px] border flex items-center gap-1 cursor-pointer ${
                histOpen
                  ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]"
                  : "bg-[var(--bg-elevated)] border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
              title="命令发送历史 (最多保存 200 条)"
            >
              <History className="w-3 h-3" />
              <span>历史</span>
              {commandHistory.length > 0 && (
                <span className="text-[9.5px] font-mono-code opacity-80">
                  ({commandHistory.length})
                </span>
              )}
            </button>

            {histOpen && (
              <div className="absolute right-0 bottom-8 z-50 w-[340px] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[8px] shadow-2xl overflow-hidden">
                <div className="p-2 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center gap-1.5">
                  <Search className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  <input
                    autoFocus
                    type="text"
                    value={histQuery}
                    onChange={(e) => setHistQuery(e.target.value)}
                    placeholder="搜索历史命令..."
                    className="flex-1 bg-transparent outline-none text-[11.5px] text-[var(--text-primary)]"
                  />
                  {commandHistory.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        clearCommandHistory();
                        setHistQuery("");
                        toast.info("已清空命令历史");
                      }}
                      className="text-[10.5px] text-[var(--sig-crimson)] hover:underline shrink-0 cursor-pointer"
                    >
                      清空历史
                    </button>
                  )}
                </div>
                <div className="max-h-[220px] overflow-y-auto divide-y divide-[var(--border-hairline)]/50">
                  {filteredHistory.length === 0 ? (
                    <div className="py-5 text-center text-[11px] text-[var(--text-muted)]">
                      暂无匹配的历史命令
                    </div>
                  ) : (
                    filteredHistory.map((cmd, idx) => (
                      <button
                        key={`${idx}-${cmd}`}
                        type="button"
                        onClick={() => {
                          setText(cmd);
                          setHistOpen(false);
                          textareaRef.current?.focus();
                        }}
                        className="w-full px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)] font-mono-code text-[11px] text-[var(--text-primary)] truncate cursor-pointer"
                        title={cmd}
                      >
                        {cmd}
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={handleSaveAsSnippet}
            className="h-6 px-2 rounded-[4px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
            title="将当前命令保存为命令片段"
          >
            <BookmarkPlus className="w-3 h-3" />
            <span>存为片段</span>
          </button>

          <button
            type="button"
            onClick={() => void updateSettings({ composeBarOpen: false })}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            title="收起编排栏 (Alt+C)"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Input + Send Row */}
      <div className="flex items-end gap-2">
        <textarea
          ref={textareaRef}
          rows={lineCount}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setHistIdx(-1);
            if (confirmDangerous) setConfirmDangerous(false);
          }}
          onKeyDown={handleKeyDown}
          placeholder={
            scope === "all"
              ? "输入要同时发送到全部会话的命令 (Ctrl+Enter 多行发送)..."
              : "输入待编排或批量下发的终端命令 (Enter 发送，Shift+Enter 换行)..."
          }
          className={`flex-1 px-2.5 py-1.5 rounded-[6px] bg-[var(--bg-void)] border outline-none font-mono-code text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] resize-none leading-snug ${
            scope === "all"
              ? "border-[var(--sig-amber)]/60 focus:border-[var(--sig-amber)]"
              : "border-[var(--border-hairline)] focus:border-[var(--accent)]"
          }`}
        />
        {confirmDangerous ? (
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void handleSend(true)}
              className="h-[32px] px-3 rounded-[6px] bg-[var(--sig-crimson)] text-white text-[11.5px] font-semibold flex items-center gap-1 cursor-pointer hover:brightness-110"
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>确认广播高危命令至 {totalSessions} 个会话</span>
            </button>
            <button
              type="button"
              onClick={() => setConfirmDangerous(false)}
              className="h-[32px] px-2.5 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[11.5px] text-[var(--text-secondary)] cursor-pointer"
            >
              取消
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => void handleSend()}
            disabled={!text.trim()}
            className={`h-[32px] px-3.5 rounded-[6px] text-[12px] font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-45 ${
              scope === "all"
                ? "bg-[var(--sig-amber)] text-[var(--accent-fg)] hover:brightness-110"
                : "bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110"
            }`}
            title="发送命令 (Ctrl+Enter)"
          >
            <Send className="w-3.5 h-3.5" />
            <span>发送</span>
          </button>
        )}
      </div>
    </section>
  );
};
