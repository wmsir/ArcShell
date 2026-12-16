import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Code2,
  Download,
  Edit3,
  Play,
  Plus,
  Radio,
  Search,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { bridge } from "../lib/bridge";
import { applyTemplateVariables, extractTemplateVariables } from "../lib/format";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import type { Snippet } from "../types";

export const SnippetsPanel: React.FC = () => {
  const {
    snippets,
    snippetsOpen,
    toggleSnippets,
    sendCommandToActive,
    sendCommandToScope,
    saveSnippet,
    removeSnippet,
    exportSnippetsJson,
    importSnippetsJson,
    snippetModalOpen,
    editingSnippet,
    openSnippetModal,
    closeSnippetModal,
    snippetVarPrompt,
    setSnippetVarPrompt,
  } = useAppStore(
    useShallow((s) => ({
      snippets: s.snippets,
      snippetsOpen: s.snippetsOpen,
      toggleSnippets: s.toggleSnippets,
      sendCommandToActive: s.sendCommandToActive,
      sendCommandToScope: s.sendCommandToScope,
      saveSnippet: s.saveSnippet,
      removeSnippet: s.removeSnippet,
      exportSnippetsJson: s.exportSnippetsJson,
      importSnippetsJson: s.importSnippetsJson,
      snippetModalOpen: s.snippetModalOpen,
      editingSnippet: s.editingSnippet,
      openSnippetModal: s.openSnippetModal,
      closeSnippetModal: s.closeSnippetModal,
      snippetVarPrompt: s.snippetVarPrompt,
      setSnippetVarPrompt: s.setSnippetVarPrompt,
    }))
  );

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("ALL");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

  const handleExportJson = async () => {
    try {
      const jsonStr = await exportSnippetsJson();
      const defaultName = `arcshell-snippets-${new Date().toISOString().slice(0, 10)}.json`;
      const saved = await bridge.saveTextWithPicker(defaultName, jsonStr, [
        { name: "JSON", extensions: ["json"] },
      ]);
      if (saved) toast.success(`已导出命令片段 → ${saved}`);
    } catch (err) {
      toast.error(`导出失败: ${String(err)}`);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      await importSnippetsJson(text, true);
    } catch (err) {
      toast.error(`导入失败: ${String(err)}`);
    }
  };

  const categories = useMemo(() => {
    const set = new Set<string>(["ALL", "★ 收藏"]);
    snippets.forEach((s) => {
      if (s.category) set.add(s.category);
    });
    return Array.from(set);
  }, [snippets]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return snippets.filter((s) => {
      if (category === "★ 收藏" && !s.favorite) return false;
      if (category !== "ALL" && category !== "★ 收藏" && s.category !== category) return false;
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        s.command.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q)
      );
    });
  }, [snippets, query, category]);

  const handleTrigger = async (snippet: Snippet, broadcast = false) => {
    const vars = extractTemplateVariables(snippet.command);
    if (vars.length > 0) {
      setSnippetVarPrompt({ snippet, scope: broadcast ? "tab" : "pane" });
      return;
    }
    await sendCommandToActive(snippet.command, snippet.autoEnter, broadcast);
    toast.success(`已发送「${snippet.title}」${broadcast ? " (广播)" : ""}`);
  };

  return (
    <>
      {snippetsOpen && (
      <aside className="w-[272px] shrink-0 bg-[var(--bg-surface)] border-l border-[var(--border-hairline)] flex flex-col select-none">
        {/* Header */}
        <div className="px-3 py-2.5 border-b border-[var(--border-hairline)] flex items-center justify-between">
          <div className="flex items-center gap-1.5 min-w-0">
            <Code2 className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <span className="text-[12px] font-semibold text-[var(--text-primary)] truncate">
              命令片段 Snippets
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <input
              ref={importInputRef}
              type="file"
              accept=".json,application/json"
              onChange={(e) => void handleImportFile(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              title="导入 JSON 命令片段"
            >
              <Upload className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void handleExportJson()}
              className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              title="导出 JSON 命令片段"
            >
              <Download className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => openSnippetModal(null)}
              className="p-1 rounded bg-[var(--accent-soft)] text-[var(--accent)] hover:brightness-110 cursor-pointer"
              title="新建命令片段"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={toggleSnippets}
              className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
              title="收起面板"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Search + Category Pills */}
        <div className="p-2 border-b border-[var(--border-hairline)] space-y-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索片段名称或命令..."
              className="w-full h-7 pl-8 pr-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
          </div>
          <div className="flex flex-wrap gap-1">
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className={`px-2 py-0.5 rounded-[4px] text-[10.5px] cursor-pointer transition-colors ${
                  category === cat
                    ? "bg-[var(--accent)] text-[var(--accent-fg)] font-semibold"
                    : "bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {cat === "ALL" ? "全部" : cat}
              </button>
            ))}
          </div>
        </div>

        {/* Snippet List */}
        <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
          {filtered.map((s) => (
            <div
              key={s.id}
              className="group p-2 rounded-[6px] bg-[var(--bg-void)]/65 border border-[var(--border-hairline)] hover:border-[var(--border-strong)] space-y-1.5 transition-colors"
            >
              <div className="flex items-start justify-between gap-1.5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1">
                    {s.favorite && (
                      <Star className="w-3 h-3 text-[var(--sig-amber)] fill-current shrink-0" />
                    )}
                    <span className="text-[12px] font-medium text-[var(--text-primary)] truncate">
                      {s.title}
                    </span>
                  </div>
                  {s.description && (
                    <p className="text-[10.5px] text-[var(--text-muted)] line-clamp-1 mt-0.5">
                      {s.description}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleTrigger(s, false)}
                    className="h-6 px-2 rounded bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--accent-fg)] text-[10.5px] font-semibold flex items-center gap-1 cursor-pointer transition-colors"
                    title="一键发送到当前终端"
                  >
                    <Play className="w-2.5 h-2.5 fill-current" />
                    <span>执行</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleTrigger(s, true)}
                    className="p-1 rounded hover:bg-[var(--sig-amber)]/15 text-[var(--text-muted)] hover:text-[var(--sig-amber)] cursor-pointer"
                    title="广播发送到所有分屏"
                  >
                    <Radio className="w-3 h-3" />
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-1">
                <code className="text-[10.5px] font-mono-code text-[var(--text-secondary)] truncate flex-1 bg-[var(--bg-surface)] px-1.5 py-0.5 rounded">
                  {s.command}
                </code>
                <div className="opacity-0 group-hover:opacity-100 flex items-center gap-0.5 transition-opacity">
                  <button
                    type="button"
                    onClick={() => openSnippetModal(s)}
                    className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                    title="编辑片段"
                  >
                    <Edit3 className="w-3 h-3" />
                  </button>
                  {confirmDeleteId === s.id ? (
                    <span className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteId(null);
                          void removeSnippet(s.id);
                        }}
                        className="px-1.5 py-0.5 rounded bg-[var(--sig-crimson)] text-white text-[9.5px] font-semibold cursor-pointer"
                      >
                        确认
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-1.5 py-0.5 rounded border border-[var(--border-hairline)] text-[var(--text-secondary)] text-[9.5px] cursor-pointer"
                      >
                        取消
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(s.id)}
                      className="p-0.5 rounded hover:bg-[var(--sig-crimson)]/15 text-[var(--sig-crimson)] cursor-pointer"
                      title="删除片段"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </aside>
      )}

      {/* Snippet Create/Edit Modal */}
      {snippetModalOpen && (
        <SnippetEditorModal
          initial={editingSnippet}
          onClose={closeSnippetModal}
          onSave={saveSnippet}
        />
      )}

      {/* Parameterized Variable Prompt Modal */}
      {snippetVarPrompt && (
        <SnippetVariableModal
          snippet={snippetVarPrompt.snippet}
          scope={snippetVarPrompt.scope}
          onClose={() => setSnippetVarPrompt(null)}
          onRun={async (resolved) => {
            await sendCommandToScope(
              resolved,
              snippetVarPrompt.scope,
              snippetVarPrompt.snippet.autoEnter
            );
            const scopeLabel =
              snippetVarPrompt.scope === "all"
                ? " (全部会话)"
                : snippetVarPrompt.scope === "tab"
                ? " (当前标签分屏)"
                : "";
            toast.success(`已执行「${snippetVarPrompt.snippet.title}」${scopeLabel}`);
            setSnippetVarPrompt(null);
          }}
        />
      )}
    </>
  );
};

const SnippetEditorModal: React.FC<{
  initial: Snippet | null;
  onClose: () => void;
  onSave: (s: Snippet) => Promise<void>;
}> = ({ initial, onClose, onSave }) => {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [category, setCategory] = useState(initial?.category ?? "Custom");
  const [command, setCommand] = useState(initial?.command ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [autoEnter, setAutoEnter] = useState(initial?.autoEnter ?? true);
  const [favorite, setFavorite] = useState(initial?.favorite ?? false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !command.trim()) return;
    await onSave({
      id: initial?.id ?? "",
      title: title.trim(),
      category: category.trim() || "Custom",
      command: command.trim(),
      description: description.trim(),
      autoEnter,
      tags: initial?.tags ?? [],
      favorite,
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-[460px] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl overflow-hidden"
      >
        <div className="px-4 py-2.5 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between">
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">
            {initial ? "编辑命令片段" : "新建命令片段"}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                片段名称 *
              </label>
              <input
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如: 重启 API 服务"
                className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-primary)] outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                分类
              </label>
              <input
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="Docker / System / Deploy"
                className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-primary)] outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
              命令内容 * <span className="text-[var(--text-muted)]">(支持 {"{{变量:默认值}}"} 参数占位)</span>
            </label>
            <textarea
              required
              rows={3}
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="journalctl -u {{service:nginx}} -n {{lines:100}} -f"
              className="w-full p-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[12px] text-[var(--text-primary)] outline-none resize-none"
            />
          </div>

          <div>
            <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
              说明备注
            </label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="简短说明用途"
              className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-primary)] outline-none"
            />
          </div>

          <div className="flex items-center gap-4 text-[12px] text-[var(--text-secondary)]">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={autoEnter}
                onChange={(e) => setAutoEnter(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <span>发送后自动回车执行</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={favorite}
                onChange={(e) => setFavorite(e.target.checked)}
                className="accent-[var(--sig-amber)]"
              />
              <span>设为星标收藏</span>
            </label>
          </div>
        </div>

        <div className="px-4 py-2.5 border-t border-[var(--border-hairline)] flex justify-end gap-2 bg-[var(--bg-elevated)]/50">
          <button
            type="button"
            onClick={onClose}
            className="h-7 px-3 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-secondary)] cursor-pointer"
          >
            取消
          </button>
          <button
            type="submit"
            className="h-7 px-3.5 rounded-[5px] bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold cursor-pointer"
          >
            保存片段
          </button>
        </div>
      </form>
    </div>
  );
};

const SnippetVariableModal: React.FC<{
  snippet: Snippet;
  scope: "pane" | "tab" | "all";
  onClose: () => void;
  onRun: (resolvedCommand: string) => Promise<void>;
}> = ({ snippet, scope, onClose, onRun }) => {
  const vars = useMemo(() => extractTemplateVariables(snippet.command), [snippet.command]);
  const [values, setValues] = useState<Record<string, string>>({});

  useEffect(() => {
    const init: Record<string, string> = {};
    vars.forEach((v) => {
      init[v.key] = v.defaultValue;
    });
    setValues(init);
  }, [vars]);

  const preview = applyTemplateVariables(snippet.command, values);

  return (
    <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void onRun(preview);
        }}
        className="w-full max-w-[440px] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl overflow-hidden"
      >
        <div className="px-4 py-2.5 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between">
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">
            填写命令参数 · {snippet.title}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          {vars.map((v, idx) => (
            <div key={v.key}>
              <label className="block text-[11px] font-mono-code text-[var(--text-secondary)] mb-1">
                {v.key}
              </label>
              <input
                autoFocus={idx === 0}
                value={values[v.key] ?? ""}
                onChange={(e) => setValues((prev) => ({ ...prev, [v.key]: e.target.value }))}
                className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] font-mono-code text-[12px] text-[var(--text-primary)] outline-none"
              />
            </div>
          ))}
          <div className="p-2 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] text-[var(--accent)] break-all">
            {preview}
          </div>
        </div>

        <div className="px-4 py-2.5 border-t border-[var(--border-hairline)] flex justify-end gap-2 bg-[var(--bg-elevated)]/50">
          <button
            type="button"
            onClick={onClose}
            className="h-7 px-3 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-secondary)] cursor-pointer"
          >
            取消
          </button>
          <button
            type="submit"
            className="h-7 px-3.5 rounded-[5px] bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold cursor-pointer"
          >
            {scope === "all" ? "全部会话执行" : scope === "tab" ? "本页广播执行" : "发送执行"}
          </button>
        </div>
      </form>
    </div>
  );
};
