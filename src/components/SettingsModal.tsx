import React, { useEffect } from "react";
import { RefreshCw, Settings, ShieldCheck, Trash2, X } from "lucide-react";
import { formatDateShort } from "../lib/format";
import { TERMINAL_THEMES, UI_THEMES } from "../lib/themes";
import { useAppStore } from "../store/useAppStore";
import type { TerminalThemeId, UiThemeId } from "../types";

export const SettingsModal: React.FC = () => {
  const {
    settingsOpen,
    setSettingsOpen,
    settings,
    updateSettings,
    knownHosts,
    loadKnownHosts,
    removeKnownHost,
  } = useAppStore();

  useEffect(() => {
    if (settingsOpen) {
      void loadKnownHosts();
    }
  }, [settingsOpen, loadKnownHosts]);

  if (!settingsOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4">
      <div className="w-full max-w-[500px] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between">
          <span className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
            <Settings className="w-4 h-4 text-[var(--accent)]" />
            ArcShell 全局设置
          </span>
          <button
            type="button"
            onClick={() => setSettingsOpen(false)}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 max-h-[75vh] overflow-y-auto">
          {/* UI Theme */}
          <div>
            <label className="block text-[11.5px] font-medium text-[var(--text-secondary)] mb-1.5">
              工作台界面主题
            </label>
            <div className="grid grid-cols-3 gap-2">
              {UI_THEMES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => void updateSettings({ theme: t.id as UiThemeId })}
                  className={`h-9 px-2.5 rounded-[6px] border text-[12px] flex items-center gap-2 cursor-pointer ${
                    settings.theme === t.id
                      ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--text-primary)] font-medium"
                      : "bg-[var(--bg-void)] border-[var(--border-hairline)] text-[var(--text-secondary)]"
                  }`}
                >
                  <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: t.dot }} />
                  <span className="truncate">{t.label}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Terminal Color Scheme */}
          <div>
            <label className="block text-[11.5px] font-medium text-[var(--text-secondary)] mb-1.5">
              终端配色方案 (xterm.js)
            </label>
            <div className="grid grid-cols-2 gap-2">
              {(Object.keys(TERMINAL_THEMES) as TerminalThemeId[]).map((tid) => (
                <button
                  key={tid}
                  type="button"
                  onClick={() => void updateSettings({ terminalTheme: tid })}
                  className={`h-9 px-3 rounded-[6px] border text-[12px] flex items-center justify-between cursor-pointer ${
                    settings.terminalTheme === tid
                      ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--text-primary)] font-medium"
                      : "bg-[var(--bg-void)] border-[var(--border-hairline)] text-[var(--text-secondary)]"
                  }`}
                >
                  <span>{TERMINAL_THEMES[tid].label}</span>
                  <span
                    className="w-4 h-4 rounded border border-white/20"
                    style={{ backgroundColor: TERMINAL_THEMES[tid].theme.background }}
                  />
                </button>
              ))}
            </div>
          </div>

          {/* Font & Cursor */}
          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                终端字号 (px)
              </label>
              <input
                type="number"
                min={10}
                max={24}
                value={settings.fontSize}
                onChange={(e) => void updateSettings({ fontSize: Number(e.target.value) || 13 })}
                className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] font-mono-code text-[var(--text-primary)] outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                光标样式
              </label>
              <select
                value={settings.cursorStyle}
                onChange={(e) =>
                  void updateSettings({
                    cursorStyle: e.target.value as "bar" | "block" | "underline",
                  })
                }
                className="w-full h-8 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-primary)] outline-none"
              >
                <option value="bar">竖线 (Bar)</option>
                <option value="block">方块 (Block)</option>
                <option value="underline">下划线 (Underline)</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                监控采样间隔 (ms)
              </label>
              <input
                type="number"
                min={1000}
                max={10000}
                step={500}
                value={settings.telemetryIntervalMs}
                onChange={(e) =>
                  void updateSettings({ telemetryIntervalMs: Number(e.target.value) || 2000 })
                }
                className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] font-mono-code text-[var(--text-primary)] outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
              默认 SFTP 本地下载目录
            </label>
            <input
              type="text"
              value={settings.defaultDownloadDir}
              onChange={(e) => void updateSettings({ defaultDownloadDir: e.target.value })}
              className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[12px] text-[var(--text-primary)] outline-none"
            />
          </div>

          <div className="space-y-2 pt-1">
            <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={settings.rightClickPaste}
                onChange={(e) =>
                  void updateSettings({ rightClickPaste: e.target.checked })
                }
                className="accent-[var(--accent)]"
              />
              <span>终端右键快捷复制/粘贴 (选中时复制，未选中时直接粘贴)</span>
            </label>

            <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={settings.autoAcceptUnknownHostKey}
                onChange={(e) =>
                  void updateSettings({ autoAcceptUnknownHostKey: e.target.checked })
                }
                className="accent-[var(--accent)]"
              />
              <span>首次连接未知服务器时自动信任 Host Key (关闭则严格弹窗校验 TOFU)</span>
            </label>
          </div>

          {/* Known Hosts Management */}
          <div className="pt-2 border-t border-[var(--border-hairline)] space-y-2">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-primary)]">
                <ShieldCheck className="w-3.5 h-3.5 text-[var(--sig-emerald)]" />
                <span>已信任主机指纹 (Known Hosts · {knownHosts.length})</span>
              </span>
              <button
                type="button"
                onClick={() => void loadKnownHosts()}
                className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                title="刷新已知主机列表"
              >
                <RefreshCw className="w-3 h-3" />
              </button>
            </div>

            <div className="max-h-[150px] overflow-y-auto rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] divide-y divide-[var(--border-hairline)]">
              {knownHosts.length === 0 ? (
                <div className="py-4 text-center text-[11.5px] text-[var(--text-muted)]">
                  暂无已信任的主机公钥记录
                </div>
              ) : (
                knownHosts.map((kh) => (
                  <div
                    key={`${kh.host}:${kh.port}`}
                    className="px-2.5 py-2 flex items-center justify-between gap-2 text-[11px]"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-mono-code font-medium text-[var(--text-primary)] truncate">
                          {kh.host}:{kh.port}
                        </span>
                        <span className="px-1 py-0.2 rounded bg-[var(--bg-elevated)] text-[10px] font-mono-code text-[var(--accent)] shrink-0">
                          {kh.algorithm}
                        </span>
                      </div>
                      <div className="font-mono-code text-[10px] text-[var(--text-muted)] truncate">
                        {kh.fingerprint} · 信任于 {formatDateShort(kh.trustedAt)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void removeKnownHost(kh.host, kh.port)}
                      className="px-2 py-1 rounded bg-[var(--sig-crimson)]/10 hover:bg-[var(--sig-crimson)]/20 text-[var(--sig-crimson)] text-[10.5px] flex items-center gap-1 shrink-0 cursor-pointer"
                      title="吊销并移除此主机指纹"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>吊销</span>
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        <div className="px-4 py-2.5 border-t border-[var(--border-hairline)] flex justify-end bg-[var(--bg-elevated)]/50">
          <button
            type="button"
            onClick={() => setSettingsOpen(false)}
            className="h-7 px-4 rounded-[5px] bg-[var(--accent)] text-[#06101B] text-[12px] font-semibold cursor-pointer"
          >
            完成
          </button>
        </div>
      </div>
    </div>
  );
};
