import React, { useMemo, useState } from "react";
import { Plus, Star, X, Zap } from "lucide-react";
import { toast } from "sonner";
import { extractTemplateVariables } from "../lib/format";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import type { Snippet } from "../types";

export const QuickCommandBar: React.FC = () => {
  const {
    settings,
    updateSettings,
    snippets,
    sendCommandToScope,
    setSnippetVarPrompt,
    openSnippetModal,
    tabs,
  } = useAppStore(
    useShallow((s) => ({
      settings: s.settings,
      updateSettings: s.updateSettings,
      snippets: s.snippets,
      sendCommandToScope: s.sendCommandToScope,
      setSnippetVarPrompt: s.setSnippetVarPrompt,
      openSnippetModal: s.openSnippetModal,
      tabs: s.tabs,
    }))
  );

  const [category, setCategory] = useState<string>("★ 收藏");
  const [scope, setScope] = useState<"pane" | "all">("pane");

  const categories = useMemo(() => {
    const set = new Set<string>(["★ 收藏", "ALL"]);
    for (const s of snippets) {
      if (s.category) set.add(s.category);
    }
    return Array.from(set);
  }, [snippets]);

  const items = useMemo(() => {
    return snippets.filter((s) => {
      if (category === "★ 收藏") return s.favorite;
      if (category === "ALL") return true;
      return s.category === category;
    });
  }, [snippets, category]);

  if (!settings.quickCommandBarOpen) return null;

  const handleRun = async (s: Snippet) => {
    const vars = extractTemplateVariables(s.command);
    if (vars.length > 0) {
      setSnippetVarPrompt({ snippet: s, scope });
      return;
    }
    await sendCommandToScope(s.command, scope, s.autoEnter);
    toast.success(`已快捷发送「${s.title}」${scope === "all" ? " (全部会话)" : ""}`);
  };

  return (
    <section className="h-[32px] shrink-0 px-2.5 bg-[var(--bg-elevated)]/75 border-t border-[var(--border-hairline)] flex items-center gap-2 select-none">
      <div className="flex items-center gap-1 shrink-0">
        <Zap className="w-3.5 h-3.5 text-[var(--sig-amber)]" />
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="h-6 px-1.5 rounded-[4px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[11px] text-[var(--text-primary)] outline-none cursor-pointer"
          title="筛选快捷命令分类"
        >
          {categories.map((cat) => (
            <option key={cat} value={cat}>
              {cat === "ALL" ? "全部分类" : cat}
            </option>
          ))}
        </select>
      </div>

      {/* Horizontal scrollable quick-send pills */}
      <div className="flex-1 min-w-0 flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
        {items.length === 0 ? (
          <span className="text-[11px] text-[var(--text-muted)]">
            当前分类暂无快捷命令，点击右侧 + 添加
          </span>
        ) : (
          items.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => void handleRun(s)}
              title={`${s.command}${s.description ? `\n${s.description}` : ""}`}
              className="h-6 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] text-[11px] text-[var(--text-primary)] flex items-center gap-1 shrink-0 cursor-pointer transition-colors"
            >
              {s.favorite && <Star className="w-2.5 h-2.5 text-[var(--sig-amber)] fill-current shrink-0" />}
              <span className="truncate max-w-[140px]">{s.title}</span>
            </button>
          ))
        )}
      </div>

      {/* Scope Switch + Add + Close */}
      <div className="flex items-center gap-1 shrink-0">
        <div className="flex items-center rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-void)] overflow-hidden text-[10.5px]">
          <button
            type="button"
            onClick={() => setScope("pane")}
            className={`px-1.5 h-5 cursor-pointer ${
              scope === "pane"
                ? "bg-[var(--accent)] text-[var(--accent-fg)] font-semibold"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            当前
          </button>
          <button
            type="button"
            onClick={() => setScope("all")}
            className={`px-1.5 h-5 cursor-pointer ${
              scope === "all"
                ? "bg-[var(--sig-amber)] text-white font-semibold"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
            title={`全部终端会话 (${tabs.filter((t) => t.viewMode !== "sftp").length})`}
          >
            全部
          </button>
        </div>

        <button
          type="button"
          onClick={() => openSnippetModal(null)}
          className="h-6 w-6 rounded-[4px] bg-[var(--bg-void)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[var(--accent)] flex items-center justify-center cursor-pointer"
          title="新增快捷命令"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => void updateSettings({ quickCommandBarOpen: false })}
          className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
          title="收起快捷命令栏 (Alt+Q)"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </section>
  );
};
