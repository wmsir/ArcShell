import React, { useEffect, useState } from "react";
import { FileCode2, Save, X } from "lucide-react";
import { toast } from "sonner";
import { bridge } from "../lib/bridge";
import { useAppStore } from "../store/useAppStore";

export const FileEditorModal: React.FC = () => {
  const { editorState, setEditorState, bumpSftpRefresh } = useAppStore();
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (editorState) setText(editorState.content);
  }, [editorState]);

  if (!editorState) return null;

  const handleSave = async () => {
    setSaving(true);
    try {
      await bridge.sftpWriteText(editorState.kind, editorState.sessionId, editorState.path, text);
      toast.success(`已保存 ${editorState.path}`);
      bumpSftpRefresh();
      setEditorState(null);
    } catch (err) {
      toast.error(`保存失败: ${String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-5"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          void handleSave();
        }
      }}
    >
      <div className="w-full max-w-[880px] h-[78vh] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl flex flex-col overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between">
          <div className="flex items-center gap-2 min-w-0">
            <FileCode2 className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <span className="text-[12.5px] font-mono-code text-[var(--text-primary)] truncate">
              {editorState.path}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="h-7 px-3 rounded-[5px] bg-[var(--accent)] text-[#06101B] text-[12px] font-semibold flex items-center gap-1.5 hover:brightness-110 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? "保存中..." : "保存 (Ctrl+S)"}</span>
            </button>
            <button
              type="button"
              onClick={() => setEditorState(null)}
              className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          className="flex-1 w-full p-4 bg-[var(--bg-void)] text-[var(--text-primary)] font-mono-code text-[12.5px] leading-relaxed outline-none resize-none"
        />
      </div>
    </div>
  );
};
