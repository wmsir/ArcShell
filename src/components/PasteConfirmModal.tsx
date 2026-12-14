import React, { useEffect } from "react";
import { AlertTriangle, ClipboardPaste, CornerDownLeft, X } from "lucide-react";
import { toast } from "sonner";
import { bridge } from "../lib/bridge";
import { termRegistry } from "../lib/terminalRegistry";
import { collectLeafPanes, useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";

export const PasteConfirmModal: React.FC = () => {
  const {
    pendingMultilinePaste,
    setPendingMultilinePaste,
    tabs,
    sessions,
    lockedPanes,
  } = useAppStore(
    useShallow((s) => ({
      pendingMultilinePaste: s.pendingMultilinePaste,
      setPendingMultilinePaste: s.setPendingMultilinePaste,
      tabs: s.tabs,
      sessions: s.sessions,
      lockedPanes: s.lockedPanes,
    }))
  );

  useEffect(() => {
    if (!pendingMultilinePaste) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPendingMultilinePaste(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pendingMultilinePaste, setPendingMultilinePaste]);

  if (!pendingMultilinePaste) return null;

  const { paneId, text, lineCount } = pendingMultilinePaste;
  const lines = text.split(/\r?\n/);
  const previewLines = lines.slice(0, 14);

  const deliverText = async (payload: string) => {
    if (lockedPanes[paneId]) {
      toast.warning("目标窗格已锁定输入，无法粘贴");
      setPendingMultilinePaste(null);
      return;
    }

    const tab = tabs.find((t) => collectLeafPanes(t.root).some((p) => p.paneId === paneId));
    const rec = termRegistry.get(paneId);

    if (tab?.broadcastMode) {
      const normalized = payload.replace(/\r?\n/g, "\r");
      for (const leaf of collectLeafPanes(tab.root)) {
        if (!lockedPanes[leaf.paneId]) {
          const enc = sessions[leaf.sessionId]?.encoding;
          await bridge.writeShellPane(leaf.kind, leaf.paneId, normalized, enc);
        }
      }
    } else if (rec) {
      rec.term.paste(payload);
      rec.term.focus();
    } else {
      const leaf = tab ? collectLeafPanes(tab.root).find((p) => p.paneId === paneId) : undefined;
      if (leaf) {
        const enc = sessions[leaf.sessionId]?.encoding;
        await bridge.writeShellPane(leaf.kind, leaf.paneId, payload.replace(/\r?\n/g, "\r"), enc);
      }
    }
    setPendingMultilinePaste(null);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="w-full max-w-[520px] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[var(--sig-amber)]" />
            <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
              多行文本粘贴安全确认
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setPendingMultilinePaste(null)}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
            检测到剪贴板包含 <span className="font-mono-code font-semibold text-[var(--sig-amber)]">{lineCount}</span> 行内容（共 {text.length} 字符）。多行换行符可能会在终端中立即触发逐行执行，请确认后粘贴：
          </p>

          <div className="max-h-[200px] overflow-y-auto rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] p-2.5 font-mono-code text-[11.5px] space-y-0.5">
            {previewLines.map((line, i) => (
              <div key={i} className="flex gap-2">
                <span className="w-6 text-right text-[var(--text-muted)] select-none shrink-0">
                  {i + 1}
                </span>
                <span className="text-[var(--text-primary)] break-all whitespace-pre-wrap">
                  {line || " "}
                </span>
              </div>
            ))}
            {lines.length > previewLines.length && (
              <div className="pt-1 text-[10.5px] text-[var(--text-muted)] italic">
                ... 还有 {lines.length - previewLines.length} 行未展开 ...
              </div>
            )}
          </div>
        </div>

        <div className="px-4 py-3 border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)]/50 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setPendingMultilinePaste(null)}
            className="h-8 px-3 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void deliverText(text.replace(/\r?\n+/g, " ").trim())}
            className="h-8 px-3 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[12px] text-[var(--text-primary)] hover:border-[var(--accent)] flex items-center gap-1.5 cursor-pointer"
            title="将换行符替换为空格后作为单行发送（不立即回车）"
          >
            <CornerDownLeft className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>单行发送</span>
          </button>
          <button
            type="button"
            onClick={() => void deliverText(text)}
            className="h-8 px-3.5 rounded-[6px] bg-[var(--sig-amber)] text-[var(--accent-fg)] text-[12px] font-semibold hover:brightness-110 flex items-center gap-1.5 cursor-pointer"
          >
            <ClipboardPaste className="w-3.5 h-3.5" />
            <span>确认粘贴</span>
          </button>
        </div>
      </div>
    </div>
  );
};
