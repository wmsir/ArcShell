import React, { useEffect } from "react";
import { Keyboard, X } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";

const isMac =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

const MOD = isMac ? "⌘" : "Ctrl";

interface ShortcutItem {
  keys: string;
  desc: string;
}

const GROUPS: Array<{ title: string; items: ShortcutItem[] }> = [
  {
    title: "全局工作区",
    items: [
      { keys: `${MOD} + Shift + P / K`, desc: "打开快速连接 / 命令面板（终端外亦支持 Ctrl+K）" },
      { keys: `${MOD} + Shift + I`, desc: "打开 / 收起应用内 AI 运维助手（终端外亦支持 Ctrl+I）" },
      { keys: `${MOD} + Shift + B`, desc: "打开多机批量执行 & 集群巡检台" },
      { keys: `${MOD} + Shift + /`, desc: "打开快捷键一览指南（终端外亦支持 Ctrl+/）" },
      { keys: `${MOD} + Shift + T / Alt + Shift + N`, desc: "新建服务器主机连接" },
      { keys: "Alt + Shift + F", desc: "打开 SFTP 双栏文件传输工作区（终端外亦支持 Alt+F）" },
      { keys: "Ctrl + Tab / Ctrl + Shift + Tab", desc: "切换下一个 / 上一个标签页" },
      { keys: "Alt + 1 .. 9", desc: "直接跳转第 1 - 9 个标签页" },
      { keys: "Alt + Shift + C", desc: "显示 / 隐藏命令行编排栏" },
      { keys: "Alt + Shift + Q", desc: "显示 / 隐藏快捷命令栏" },
      { keys: "Alt + Shift + L", desc: "锁定 / 解锁当前终端窗格输入" },
      { keys: "Alt + Shift + Z", desc: "切换全屏专注模式 (Zen Mode)" },
    ],
  },
  {
    title: "终端窗格交互",
    items: [
      { keys: `${MOD} + F`, desc: "在当前终端输出缓冲内搜索" },
      { keys: `${MOD} + Shift + C`, desc: "复制终端选中文本" },
      { keys: `${MOD} + Shift + V`, desc: "粘贴剪贴板文本 (含多行安全确认)" },
      { keys: `${MOD} + + / - / 0`, desc: "放大 / 缩小 / 重置终端字体大小" },
    ],
  },
  {
    title: "SFTP 双栏文件管理",
    items: [
      { keys: "F5", desc: "刷新当前聚焦面板目录" },
      { keys: "Backspace", desc: "返回当前面板上级目录" },
      { keys: "F2", desc: "重命名选中文件或目录" },
      { keys: "Delete", desc: "删除选中文件或目录 (二次确认)" },
      { keys: `${MOD} + A`, desc: "全选当前面板列表条目" },
      { keys: "Enter / Esc", desc: "打开文件/目录 · 关闭弹窗与菜单" },
    ],
  },
];

export const ShortcutsModal: React.FC = () => {
  const {
    shortcutsOpen,
    setShortcutsOpen,
  } = useAppStore(
    useShallow((s) => ({
      shortcutsOpen: s.shortcutsOpen,
      setShortcutsOpen: s.setShortcutsOpen,
    }))
  );

  useEffect(() => {
    if (!shortcutsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setShortcutsOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shortcutsOpen, setShortcutsOpen]);

  if (!shortcutsOpen) return null;

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setShortcutsOpen(false);
      }}
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-[660px] max-h-[85vh] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl flex flex-col overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-[var(--accent)]" />
            <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
              ArcShell 快捷键一览
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setShortcutsOpen(false)}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 overflow-y-auto">
          {GROUPS.map((g) => (
            <div key={g.title} className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                {g.title}
              </div>
              <div className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-void)]/60 divide-y divide-[var(--border-hairline)]/60">
                {g.items.map((item) => (
                  <div
                    key={item.keys}
                    className="px-3 py-2 flex items-center justify-between gap-3 text-[12px]"
                  >
                    <span className="text-[var(--text-primary)]">{item.desc}</span>
                    <kbd className="px-2 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[11px] font-mono-code text-[var(--accent)] whitespace-nowrap shrink-0">
                      {item.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
