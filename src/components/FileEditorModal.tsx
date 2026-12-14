import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, FileCode2, GitCompareArrows, Save, X } from "lucide-react";
import { toast } from "sonner";
import { bridge } from "../lib/bridge";
import { computeLineDiff } from "../lib/diff";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";

export const FileEditorModal: React.FC = () => {
  const {
    editorState,
    setEditorState,
    bumpSftpRefresh,
  } = useAppStore(
    useShallow((s) => ({
      editorState: s.editorState,
      setEditorState: s.setEditorState,
      bumpSftpRefresh: s.bumpSftpRefresh,
    }))
  );
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [viewMode, setViewMode] = useState<"edit" | "diff">("edit");
  const [changesOnly, setChangesOnly] = useState(false);

  useEffect(() => {
    if (editorState) {
      setText(editorState.content);
      setConfirmDiscard(false);
      setViewMode("edit");
      setChangesOnly(false);
    }
  }, [editorState]);

  const isDirty = Boolean(editorState && text !== editorState.content);

  const diffResult = useMemo(() => {
    if (!editorState || viewMode !== "diff") return null;
    return computeLineDiff(editorState.content, text);
  }, [editorState, text, viewMode]);

  const attemptClose = useCallback(() => {
    if (isDirty) {
      setConfirmDiscard(true);
    } else {
      setEditorState(null);
    }
  }, [isDirty, setEditorState]);

  useEffect(() => {
    if (!editorState) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        attemptClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editorState, attemptClose]);

  if (!editorState) return null;

  const handleSave = async () => {
    setSaving(true);
    try {
      await bridge.sftpWriteText(editorState.kind, editorState.sessionId, editorState.path, text);
      toast.success(`已保存 ${editorState.path}`);
      bumpSftpRefresh();
      setConfirmDiscard(false);
      setEditorState(null);
    } catch (err) {
      toast.error(`保存失败: ${String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = text.slice(0, start) + "  " + text.slice(end);
      setText(next);
      requestAnimationFrame(() => {
        el.selectionStart = el.selectionEnd = start + 2;
      });
    }
  };

  const lineCount = text.split(/\r?\n/).length;

  return (
    <div
      onClick={attemptClose}
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-5"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          void handleSave();
        }
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[880px] h-[78vh] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="px-4 py-2.5 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <FileCode2 className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <span className="text-[12.5px] font-mono-code text-[var(--text-primary)] truncate">
              {editorState.path}
            </span>
            {isDirty && (
              <span className="px-1.5 py-0.5 rounded bg-[var(--sig-amber)]/15 text-[var(--sig-amber)] text-[10px] font-medium shrink-0">
                ● 未保存
              </span>
            )}
            <div className="flex items-center gap-0.5 ml-2 p-0.5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[10.5px] shrink-0">
              <button
                type="button"
                onClick={() => setViewMode("edit")}
                className={`px-2 py-0.5 rounded cursor-pointer ${
                  viewMode === "edit"
                    ? "bg-[var(--accent)] text-[var(--accent-fg)] font-semibold"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                编辑
              </button>
              <button
                type="button"
                onClick={() => setViewMode("diff")}
                className={`px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer ${
                  viewMode === "diff"
                    ? "bg-[var(--sig-violet)] text-[var(--accent-fg)] font-semibold"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
                title="保存前逐行对比修改差异"
              >
                <GitCompareArrows className="w-3 h-3" />
                <span>保存前 Diff</span>
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {confirmDiscard ? (
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-[var(--sig-amber)] flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  放弃修改？
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDiscard(false);
                    setEditorState(null);
                  }}
                  className="h-7 px-2.5 rounded-[5px] bg-[var(--sig-crimson)] text-white text-[11.5px] font-semibold cursor-pointer"
                >
                  放弃未保存修改
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDiscard(false)}
                  className="h-7 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[11.5px] text-[var(--text-secondary)] cursor-pointer"
                >
                  继续编辑
                </button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSave()}
                  className="h-7 px-3 rounded-[5px] bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold flex items-center gap-1.5 hover:brightness-110 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{saving ? "保存中..." : "保存 (Ctrl+S)"}</span>
                </button>
                <button
                  type="button"
                  onClick={attemptClose}
                  className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                  title="关闭编辑器 (Esc)"
                >
                  <X className="w-4 h-4" />
                </button>
              </>
            )}
          </div>
        </div>

        {viewMode === "edit" ? (
          <textarea
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (confirmDiscard) setConfirmDiscard(false);
            }}
            onKeyDown={handleTextareaKeyDown}
            spellCheck={false}
            className="flex-1 w-full p-4 bg-[var(--bg-void)] text-[var(--text-primary)] font-mono-code text-[12.5px] leading-relaxed outline-none resize-none"
          />
        ) : (
          <div className="flex-1 flex flex-col min-h-0 bg-[var(--bg-void)]">
            <div className="px-3 py-1.5 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] flex items-center justify-between text-[11px]">
              <div className="flex items-center gap-3 font-mono-code">
                <span className="text-[var(--sig-emerald)]">
                  +{diffResult?.added ?? 0} 新增行
                </span>
                <span className="text-[var(--sig-crimson)]">
                  -{diffResult?.removed ?? 0} 删除行
                </span>
                {diffResult?.truncated && (
                  <span className="text-[var(--sig-amber)]">
                    (超大文件采用简化差异模式)
                  </span>
                )}
              </div>
              <label className="flex items-center gap-1.5 text-[var(--text-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={changesOnly}
                  onChange={(e) => setChangesOnly(e.target.checked)}
                />
                <span>仅看变更行</span>
              </label>
            </div>
            <div className="flex-1 overflow-auto font-mono-code text-[12px] leading-relaxed">
              {!isDirty ? (
                <div className="h-full flex items-center justify-center text-[var(--text-muted)]">
                  当前文件尚未修改，无差异变更
                </div>
              ) : (
                (diffResult?.lines ?? [])
                  .filter((l) => !changesOnly || l.kind !== "equal")
                  .map((line, idx) => (
                    <div
                      key={idx}
                      className={`px-3 py-0.5 flex items-start gap-2 whitespace-pre-wrap break-all ${
                        line.kind === "add"
                          ? "bg-[var(--sig-emerald)]/12 text-[var(--sig-emerald)]"
                          : line.kind === "remove"
                          ? "bg-[var(--sig-crimson)]/12 text-[var(--sig-crimson)]"
                          : "text-[var(--text-secondary)]"
                      }`}
                    >
                      <span className="w-9 text-right text-[10.5px] opacity-55 select-none shrink-0 tabular-nums">
                        {line.oldLine ?? ""}
                      </span>
                      <span className="w-9 text-right text-[10.5px] opacity-55 select-none shrink-0 tabular-nums">
                        {line.newLine ?? ""}
                      </span>
                      <span className="w-3 text-center font-bold select-none shrink-0">
                        {line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " "}
                      </span>
                      <span className="flex-1">{line.text || " "}</span>
                    </div>
                  ))
              )}
            </div>
          </div>
        )}

        <div className="h-[24px] px-4 border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)]/70 flex items-center justify-between text-[10.5px] font-mono-code text-[var(--text-muted)]">
          <span>
            行: {lineCount} · 字符: {text.length} · UTF-8
          </span>
          <span>Tab 缩进 2 空格 · Ctrl+S 保存 · Esc 关闭</span>
        </div>
      </div>
    </div>
  );
};
