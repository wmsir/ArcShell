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
import { useShallow } from "zustand/react/shallow";

type ComposeScope = "pane" | "tab" | "all";

const COMMON_LINUX_COMMANDS: Array<{ cmd: string; hint: string }> = [
  { cmd: "df -hT", hint: "查看磁盘分区使用率" },
  { cmd: "free -h", hint: "查看内存与 Swap 占用" },
  { cmd: "ss -tulnp", hint: "查看所有 TCP/UDP 监听端口及进程" },
  { cmd: "ps aux --sort=-%mem | head -n 15", hint: "内存占用 Top 15 进程" },
  { cmd: "ps aux --sort=-%cpu | head -n 15", hint: "CPU 占用 Top 15 进程" },
  { cmd: "systemctl --failed --no-pager", hint: "查看异常 systemd 服务" },
  { cmd: "journalctl -xe --no-pager | tail -n 80", hint: "查看系统最近错误日志" },
  { cmd: "docker ps -a", hint: "列出全部 Docker 容器" },
  { cmd: "docker stats --no-stream", hint: "查看 Docker 容器实时资源占用" },
  { cmd: "du -xh --max-depth=2 . 2>/dev/null | sort -hr | head -n 15", hint: "当前目录大文件排行" },
  { cmd: "tail -f /var/log/nginx/error.log", hint: "实时追踪 Nginx 错误日志" },
  { cmd: "nginx -t && nginx -s reload", hint: "校验并平滑重载 Nginx 配置" },
  { cmd: "lsof -i :8080", hint: "查看端口占用进程" },
  { cmd: "netstat -anp | grep ESTABLISHED | wc -l", hint: "统计活跃 TCP 连接数" },
  { cmd: "uptime && uname -a", hint: "查看运行时间、负载与内核版本" },
];

export const ComposeBar: React.FC = () => {
  const {
    settings,
    updateSettings,
    tabs,
    activeTabId,
    snippets,
    commandHistory,
    clearCommandHistory,
    sendCommandToScope,
    openSnippetModal,
    composeDraft,
    clearComposeDraft,
  } = useAppStore(
    useShallow((s) => ({
      settings: s.settings,
      updateSettings: s.updateSettings,
      tabs: s.tabs,
      activeTabId: s.activeTabId,
      snippets: s.snippets,
      commandHistory: s.commandHistory,
      clearCommandHistory: s.clearCommandHistory,
      sendCommandToScope: s.sendCommandToScope,
      openSnippetModal: s.openSnippetModal,
      composeDraft: s.composeDraft,
      clearComposeDraft: s.clearComposeDraft,
    }))
  );

  const [text, setText] = useState("");
  const [scope, setScope] = useState<ComposeScope>("pane");
  const [histIdx, setHistIdx] = useState<number>(-1);
  const [histOpen, setHistOpen] = useState(false);
  const [histQuery, setHistQuery] = useState("");
  const [confirmDangerous, setConfirmDangerous] = useState(false);
  const [acIdx, setAcIdx] = useState(0);
  const [acDismissed, setAcDismissed] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!composeDraft) return;
    setText(composeDraft.text);
    setAcDismissed(true);
    clearComposeDraft();
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [composeDraft, clearComposeDraft]);

  const suggestions = useMemo(() => {
    const q = text.trim().toLowerCase();
    if (!q || q.includes("\n") || acDismissed) return [];
    const seen = new Set<string>();
    const out: Array<{ cmd: string; source: string; hint: string }> = [];
    for (const h of commandHistory) {
      if (h.toLowerCase().includes(q) && h !== text.trim() && !seen.has(h)) {
        seen.add(h);
        out.push({ cmd: h, source: "历史", hint: "" });
      }
      if (out.length >= 4) break;
    }
    for (const s of snippets) {
      if (
        (s.command.toLowerCase().includes(q) || s.title.toLowerCase().includes(q)) &&
        !seen.has(s.command)
      ) {
        seen.add(s.command);
        out.push({ cmd: s.command, source: "片段", hint: s.title });
      }
      if (out.length >= 7) break;
    }
    for (const item of COMMON_LINUX_COMMANDS) {
      if (
        (item.cmd.toLowerCase().includes(q) || item.hint.toLowerCase().includes(q)) &&
        !seen.has(item.cmd)
      ) {
        seen.add(item.cmd);
        out.push({ cmd: item.cmd, source: "常用", hint: item.hint });
      }
      if (out.length >= 9) break;
    }
    return out;
  }, [text, commandHistory, snippets, acDismissed]);

  useEffect(() => {
    setAcIdx(0);
  }, [suggestions.length, text]);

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
    if (suggestions.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setAcIdx((i) => (i + 1) % suggestions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setAcIdx((i) => (i - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        const picked = suggestions[acIdx] ?? suggestions[0];
        if (picked) {
          setText(picked.cmd);
          setAcDismissed(true);
        }
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setAcDismissed(true);
        return;
      }
    }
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

      {/* Smart Command Autocomplete Popover */}
      {suggestions.length > 0 && (
        <div className="absolute left-2.5 right-24 bottom-[44px] z-40 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-xl overflow-hidden max-h-[210px] overflow-y-auto">
          <div className="px-2.5 py-1 bg-[var(--bg-elevated)] border-b border-[var(--border-hairline)] flex items-center justify-between text-[10px] text-[var(--text-muted)]">
            <span>智能命令补全（历史 / 片段 / 常用指令）</span>
            <span>Tab 补全 · Esc 关闭</span>
          </div>
          {suggestions.map((item, idx) => (
            <button
              key={`${item.source}-${item.cmd}`}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                setText(item.cmd);
                setAcDismissed(true);
                textareaRef.current?.focus();
              }}
              className={`w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left text-[11px] cursor-pointer ${
                idx === acIdx
                  ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                  : "hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
              }`}
            >
              <code className="font-mono-code text-[var(--text-primary)] truncate">
                {item.cmd}
              </code>
              <span className="flex items-center gap-1.5 shrink-0 text-[10px]">
                {item.hint && <span className="text-[var(--text-muted)] truncate max-w-[140px]">{item.hint}</span>}
                <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[var(--accent)]">
                  {item.source}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Input + Send Row */}
      <div className="flex items-end gap-2">
        <textarea
          ref={textareaRef}
          rows={lineCount}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setHistIdx(-1);
            setAcDismissed(false);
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
