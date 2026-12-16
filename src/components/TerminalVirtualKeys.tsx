import React, { useState } from "react";
import { ClipboardPaste, Keyboard } from "lucide-react";
import { toast } from "sonner";
import { bridge } from "../lib/bridge";
import { termRegistry } from "../lib/terminalRegistry";
import { collectLeafPanes, useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";

interface TerminalVirtualKeysProps {
  onClose?: () => void;
}

export const TerminalVirtualKeys: React.FC<TerminalVirtualKeysProps> = ({ onClose }) => {
  const {
    tabs,
    activeTabId,
    sessions,
    settings,
    lockedPanes,
    setPendingMultilinePaste,
  } = useAppStore(
    useShallow((s) => ({
      tabs: s.tabs,
      activeTabId: s.activeTabId,
      sessions: s.sessions,
      settings: s.settings,
      lockedPanes: s.lockedPanes,
      setPendingMultilinePaste: s.setPendingMultilinePaste,
    }))
  );
  const [ctrlArmed, setCtrlArmed] = useState(false);
  const [altArmed, setAltArmed] = useState(false);

  const activeTab = tabs.find((t) => t.id === activeTabId);
  if (!activeTab || activeTab.viewMode === "sftp") {
    return null;
  }

  const sendSequence = async (rawSeq: string) => {
    const leaves = collectLeafPanes(activeTab.root);
    const targets = activeTab.broadcastMode
      ? leaves
      : leaves.filter((p) => p.paneId === activeTab.activePaneId);
    const unlocked = targets.filter((p) => !lockedPanes[p.paneId]);
    if (unlocked.length === 0) {
      toast.warning("当前终端窗格已锁定输入，请先解锁 (Alt+L)");
      return;
    }

    let payload = rawSeq;
    if (ctrlArmed && rawSeq.length === 1) {
      const code = rawSeq.toUpperCase().charCodeAt(0);
      if (code >= 64 && code <= 95) {
        payload = String.fromCharCode(code - 64);
      }
      setCtrlArmed(false);
    } else if (ctrlArmed) {
      setCtrlArmed(false);
    }

    if (altArmed) {
      payload = `\x1b${payload}`;
      setAltArmed(false);
    }

    for (const pane of unlocked) {
      const enc = sessions[pane.sessionId]?.encoding;
      await bridge.writeShellPane(pane.kind, pane.paneId, payload, enc);
    }
    termRegistry.get(activeTab.activePaneId)?.term.focus();
  };

  const handlePaste = async () => {
    try {
      const text = await bridge.readText();
      if (!text) return;
      const lineCount = text.split(/\r?\n/).length;
      if (settings.pasteConfirmMultiline && lineCount > 1) {
        setPendingMultilinePaste({
          paneId: activeTab.activePaneId,
          text,
          lineCount,
        });
        return;
      }
      await sendSequence(text);
    } catch {
      toast.error("读取剪贴板失败");
    }
  };

  const keyBtn = (label: string, title: string, seq: string, mono = true) => (
    <button
      key={label}
      type="button"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => void sendSequence(seq)}
      title={title}
      className={`h-7 min-w-[34px] px-2 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] hover:border-[var(--accent)] active:bg-[var(--accent-soft)] text-[11px] text-[var(--text-primary)] flex items-center justify-center shrink-0 cursor-pointer ${
        mono ? "font-mono-code" : ""
      }`}
    >
      {label}
    </button>
  );

  return (
    <div
      data-testid="terminal-virtual-keys"
      className="h-[36px] shrink-0 px-2 bg-[var(--bg-surface)] border-t border-[var(--border-hairline)] flex items-center gap-1 overflow-x-auto no-scrollbar select-none"
    >
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          title="隐藏触控虚拟键盘栏"
          className="h-7 px-1.5 rounded-[5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] shrink-0 cursor-pointer"
        >
          <Keyboard className="w-3.5 h-3.5" />
        </button>
      )}
      {keyBtn("ESC", "Escape (\\x1b)", "\x1b")}
      {keyBtn("TAB", "Tab 补全", "\t")}
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setCtrlArmed((v) => !v)}
        className={`h-7 px-2 rounded-[5px] border text-[11px] font-mono-code shrink-0 cursor-pointer transition-colors ${
          ctrlArmed
            ? "bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-fg)] font-semibold"
            : "bg-[var(--bg-elevated)] border-[var(--border-hairline)] text-[var(--text-secondary)]"
        }`}
        title="切换粘滞 CTRL 修饰键"
      >
        CTRL
      </button>
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setAltArmed((v) => !v)}
        className={`h-7 px-2 rounded-[5px] border text-[11px] font-mono-code shrink-0 cursor-pointer transition-colors ${
          altArmed
            ? "bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-fg)] font-semibold"
            : "bg-[var(--bg-elevated)] border-[var(--border-hairline)] text-[var(--text-secondary)]"
        }`}
        title="切换粘滞 ALT 修饰键"
      >
        ALT
      </button>
      {keyBtn("^C", "中断信号 SIGINT (Ctrl+C)", "\x03")}
      {keyBtn("^D", "EOF / 退出 (Ctrl+D)", "\x04")}
      {keyBtn("^Z", "挂起进程 (Ctrl+Z)", "\x1a")}
      {keyBtn("^L", "清屏 (Ctrl+L)", "\x0c")}
      {keyBtn("↑", "上方向键 / 上一条历史命令", "\x1b[A")}
      {keyBtn("↓", "下方向键 / 下一条历史命令", "\x1b[B")}
      {keyBtn("←", "左方向键", "\x1b[D")}
      {keyBtn("→", "右方向键", "\x1b[C")}
      {keyBtn("|", "管道符 |", "|")}
      {keyBtn("/", "斜杠 /", "/")}
      {keyBtn("~", "波浪号 ~", "~")}
      {keyBtn("-", "连字符 -", "-")}
      {keyBtn("_", "下划线 _", "_")}
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void handlePaste()}
        className="h-7 px-2 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[11px] text-[var(--accent)] flex items-center gap-1 shrink-0 cursor-pointer"
        title="从系统剪贴板粘贴"
      >
        <ClipboardPaste className="w-3 h-3" />
        <span>粘贴</span>
      </button>
    </div>
  );
};
