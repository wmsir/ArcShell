import React, { useEffect, useState } from "react";
import {
  Check,
  Copy,
  Cpu,
  Eye,
  EyeOff,
  Highlighter,
  KeyRound,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { bridge, DEFAULT_WEB_MCP_SETTINGS } from "../lib/bridge";
import { formatDateShort } from "../lib/format";
import { DEFAULT_HIGHLIGHT_RULES, validateHighlightPattern } from "../lib/highlightEngine";
import { TERMINAL_THEMES, UI_THEMES } from "../lib/themes";
import { useAppStore } from "../store/useAppStore";
import type { HighlightRule, McpSettings, TerminalThemeId, UiThemeId } from "../types";

type SettingsTabId = "general" | "highlight" | "security" | "mcp";

export const SettingsModal: React.FC = () => {
  const {
    settingsOpen,
    setSettingsOpen,
    settingsInitialTab,
    setKeyManagerOpen,
    settings,
    updateSettings,
    knownHosts,
    loadKnownHosts,
    removeKnownHost,
    mcpStatus,
    mcpAuditLogs,
    refreshMcpState,
    clearMcpAuditLogs,
    regenerateMcpToken,
  } = useAppStore();

  const [activeTab, setActiveTab] = useState<SettingsTabId>("general");
  const [newRuleName, setNewRuleName] = useState("");
  const [newRulePattern, setNewRulePattern] = useState("");
  const [newRuleColor, setNewRuleColor] = useState("#0284C7");
  const [newRuleBold, setNewRuleBold] = useState(true);
  const [newRuleRegex, setNewRuleRegex] = useState(true);

  const [showToken, setShowToken] = useState(false);
  const [clientMode, setClientMode] = useState<"http" | "stdio">("http");
  const [toolsList, setToolsList] = useState<Array<{ name: string; description: string }>>([]);
  const [portDraft, setPortDraft] = useState("17890");
  const [pinging, setPinging] = useState(false);

  const mcpCfg: McpSettings = settings.mcp ?? DEFAULT_WEB_MCP_SETTINGS;

  useEffect(() => {
    if (!settingsOpen) return;
    setActiveTab(settingsInitialTab || "general");
    setPortDraft(String(mcpCfg.port || 17890));
    void loadKnownHosts();
    void refreshMcpState();
    void bridge
      .mcpListTools()
      .then((list) => setToolsList(list))
      .catch(() => {});
  }, [settingsOpen, settingsInitialTab, loadKnownHosts, refreshMcpState, mcpCfg.port]);

  useEffect(() => {
    if (!settingsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setSettingsOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [settingsOpen, setSettingsOpen]);

  if (!settingsOpen) return null;

  const rules = settings.highlightRules ?? DEFAULT_HIGHLIGHT_RULES;

  const updateMcp = async (patch: Partial<McpSettings>) => {
    await updateSettings({ mcp: { ...mcpCfg, ...patch } });
  };

  const handlePortApply = async () => {
    const num = Number(portDraft);
    if (!Number.isInteger(num) || num < 1024 || num > 65535) {
      toast.error("MCP 监听端口必须在 1024 - 65535 之间");
      return;
    }
    await updateMcp({ port: num });
    toast.success(`MCP 端口已更新为 ${num}`);
  };

  const handlePingMcp = async () => {
    setPinging(true);
    try {
      const res = await bridge.mcpTestPing();
      await refreshMcpState();
      toast.success(`MCP 协议引擎自检通过：${res.toolCount} 个工具已就绪`);
    } catch (err) {
      toast.error(`MCP 自检失败: ${String(err)}`);
    } finally {
      setPinging(false);
    }
  };

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    const err = validateHighlightPattern(newRulePattern, newRuleRegex);
    if (err) {
      toast.error(err);
      return;
    }
    const nextRule: HighlightRule = {
      id: `hl-${Date.now().toString(36)}`,
      name: newRuleName.trim() || newRulePattern.trim(),
      pattern: newRulePattern.trim(),
      color: newRuleColor,
      background: null,
      bold: newRuleBold,
      enabled: true,
      isRegex: newRuleRegex,
    };
    await updateSettings({ highlightRules: [...rules, nextRule] });
    setNewRuleName("");
    setNewRulePattern("");
    toast.success(`已添加高亮规则「${nextRule.name}」`);
  };

  const handleToggleRule = async (id: string) => {
    const next = rules.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r));
    await updateSettings({ highlightRules: next });
  };

  const handleToggleRuleBold = async (id: string) => {
    const next = rules.map((r) => (r.id === id ? { ...r, bold: !r.bold } : r));
    await updateSettings({ highlightRules: next });
  };

  const handleUpdateRuleColor = async (id: string, color: string) => {
    const next = rules.map((r) => (r.id === id ? { ...r, color } : r));
    await updateSettings({ highlightRules: next });
  };

  const handleDeleteRule = async (id: string) => {
    const next = rules.filter((r) => r.id !== id);
    await updateSettings({ highlightRules: next });
  };

  const handleResetDefaultRules = async () => {
    await updateSettings({ highlightRules: DEFAULT_HIGHLIGHT_RULES });
    toast.success("已恢复 5 条默认运维关键字高亮规则");
  };

  const effectiveUrl =
    mcpStatus?.url || `http://${mcpCfg.bindHost || "127.0.0.1"}:${mcpCfg.port || 17890}/mcp`;
  const effectiveToken = mcpStatus?.authToken || mcpCfg.authToken || "<your-token>";

  const httpSnippet = JSON.stringify(
    {
      mcpServers: {
        arcshell: {
          url: effectiveUrl,
          headers: {
            Authorization: `Bearer ${effectiveToken}`,
          },
        },
      },
    },
    null,
    2
  );

  const stdioSnippet = JSON.stringify(
    {
      mcpServers: {
        arcshell: {
          command: "arcshell-mcp",
          args: [],
        },
      },
    },
    null,
    2
  );

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setSettingsOpen(false);
      }}
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
    >
      <div className="w-full max-w-[680px] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between shrink-0">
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

        {/* Navigation Tabs */}
        <div className="px-4 pt-2 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)]/45 flex items-center gap-1.5 shrink-0 overflow-x-auto no-scrollbar">
          {(
            [
              { id: "general", label: "外观与终端" },
              { id: "highlight", label: "交互与高亮" },
              { id: "security", label: "安全与密钥" },
              { id: "mcp", label: "AI / MCP 接口" },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`px-3 py-1.5 text-[12px] rounded-t-[6px] border-t border-x transition-colors cursor-pointer shrink-0 flex items-center gap-1.5 ${
                activeTab === t.id
                  ? "bg-[var(--bg-surface)] border-[var(--border-hairline)] text-[var(--accent)] font-semibold -mb-px pb-2"
                  : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {t.id === "mcp" && <Cpu className="w-3.5 h-3.5" />}
              <span>{t.label}</span>
              {t.id === "mcp" && mcpCfg.enabled && (
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--sig-emerald)]" />
              )}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="p-4 space-y-4 flex-1 overflow-y-auto">
          {activeTab === "general" && (
            <>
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
                      <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: t.dot }} />
                      <span className="truncate">{t.label}</span>
                    </button>
                  ))}
                </div>
              </div>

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
                        className="w-4 h-4 rounded border border-[var(--border-strong)]"
                        style={{ backgroundColor: TERMINAL_THEMES[tid].theme.background }}
                      />
                    </button>
                  ))}
                </div>
              </div>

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
                  默认 SFTP / Xftp 本地下载目录
                </label>
                <input
                  type="text"
                  value={settings.defaultDownloadDir}
                  onChange={(e) => void updateSettings({ defaultDownloadDir: e.target.value })}
                  className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[12px] text-[var(--text-primary)] outline-none"
                />
              </div>
            </>
          )}

          {activeTab === "highlight" && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.copyOnSelect}
                    onChange={(e) => void updateSettings({ copyOnSelect: e.target.checked })}
                    className="accent-[var(--accent)]"
                  />
                  <span>选中文本自动复制 (Copy on Select)</span>
                </label>

                <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.pasteConfirmMultiline}
                    onChange={(e) =>
                      void updateSettings({ pasteConfirmMultiline: e.target.checked })
                    }
                    className="accent-[var(--accent)]"
                  />
                  <span>多行粘贴安全弹窗确认</span>
                </label>

                <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.rightClickPaste}
                    onChange={(e) =>
                      void updateSettings({ rightClickPaste: e.target.checked })
                    }
                    className="accent-[var(--accent)]"
                  />
                  <span>终端右键快捷复制/粘贴</span>
                </label>

                <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.highlightEnabled}
                    onChange={(e) =>
                      void updateSettings({ highlightEnabled: e.target.checked })
                    }
                    className="accent-[var(--accent)]"
                  />
                  <span>开启终端关键字实时高亮</span>
                </label>

                <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.composeBarOpen}
                    onChange={(e) =>
                      void updateSettings({ composeBarOpen: e.target.checked })
                    }
                    className="accent-[var(--accent)]"
                  />
                  <span>显示命令行编排栏 (Alt+C)</span>
                </label>

                <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.quickCommandBarOpen}
                    onChange={(e) =>
                      void updateSettings({ quickCommandBarOpen: e.target.checked })
                    }
                    className="accent-[var(--accent)]"
                  />
                  <span>显示快捷命令栏 (Alt+Q)</span>
                </label>

                <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.autoFollowCwd}
                    onChange={(e) =>
                      void updateSettings({ autoFollowCwd: e.target.checked })
                    }
                    className="accent-[var(--accent)]"
                  />
                  <span>终端 cd 自动同步 SFTP / Xftp 目录</span>
                </label>

                <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.autoReconnect}
                    onChange={(e) =>
                      void updateSettings({ autoReconnect: e.target.checked })
                    }
                    className="accent-[var(--accent)]"
                  />
                  <span>SSH 意外断线自动重连 (最多 3 次退避重试)</span>
                </label>
              </div>

              <div className="pt-2 border-t border-[var(--border-hairline)] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-primary)]">
                    <Highlighter className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>关键字高亮规则 ({rules.length})</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleResetDefaultRules()}
                    className="h-6 px-2 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] text-[10.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>恢复默认规则</span>
                  </button>
                </div>

                <div className="max-h-[180px] overflow-y-auto rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] divide-y divide-[var(--border-hairline)]">
                  {rules.map((r) => (
                    <div
                      key={r.id}
                      className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <input
                          type="checkbox"
                          checked={r.enabled}
                          onChange={() => void handleToggleRule(r.id)}
                          className="accent-[var(--accent)] shrink-0"
                        />
                        <input
                          type="color"
                          value={r.color}
                          onChange={(e) => void handleUpdateRuleColor(r.id, e.target.value)}
                          className="w-5 h-5 rounded border-0 bg-transparent cursor-pointer shrink-0"
                          title="修改高亮前景色"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="font-medium text-[var(--text-primary)] truncate">
                            {r.name}
                          </div>
                          <div className="font-mono-code text-[10px] text-[var(--text-muted)] truncate">
                            {r.isRegex ? `/${r.pattern}/` : r.pattern}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleToggleRuleBold(r.id)}
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold border cursor-pointer ${
                            r.bold
                              ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]"
                              : "bg-[var(--bg-elevated)] border-[var(--border-hairline)] text-[var(--text-muted)]"
                          }`}
                          title="切换加粗"
                        >
                          B
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteRule(r.id)}
                          className="p-1 rounded hover:bg-[var(--sig-crimson)]/15 text-[var(--sig-crimson)] cursor-pointer"
                          title="删除规则"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <form onSubmit={handleAddRule} className="grid grid-cols-12 gap-1.5 items-center">
                  <input
                    type="text"
                    value={newRuleName}
                    onChange={(e) => setNewRuleName(e.target.value)}
                    placeholder="规则名称"
                    className="col-span-3 h-7 px-2 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[11px] text-[var(--text-primary)] outline-none"
                  />
                  <input
                    type="text"
                    value={newRulePattern}
                    onChange={(e) => setNewRulePattern(e.target.value)}
                    placeholder="匹配正则或关键字 (如: OOM|Killed)"
                    className="col-span-5 h-7 px-2 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] text-[var(--text-primary)] outline-none"
                  />
                  <input
                    type="color"
                    value={newRuleColor}
                    onChange={(e) => setNewRuleColor(e.target.value)}
                    className="col-span-1 h-7 w-full rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] cursor-pointer"
                  />
                  <button
                    type="button"
                    onClick={() => setNewRuleRegex((v) => !v)}
                    className={`col-span-1 h-7 rounded border text-[10px] font-mono-code cursor-pointer ${
                      newRuleRegex
                        ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]"
                        : "bg-[var(--bg-void)] border-[var(--border-hairline)] text-[var(--text-muted)]"
                    }`}
                    title="切换正则表达式模式"
                  >
                    .*
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewRuleBold((v) => !v)}
                    className={`col-span-1 h-7 rounded border text-[10px] font-bold cursor-pointer ${
                      newRuleBold
                        ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]"
                        : "bg-[var(--bg-void)] border-[var(--border-hairline)] text-[var(--text-muted)]"
                    }`}
                    title="加粗"
                  >
                    B
                  </button>
                  <button
                    type="submit"
                    className="col-span-1 h-7 rounded bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center cursor-pointer"
                    title="添加规则"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </form>
              </div>
            </>
          )}

          {activeTab === "security" && (
            <>
              <label className="flex items-center gap-2 text-[12px] text-[var(--text-primary)] cursor-pointer p-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)]">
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

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-primary)]">
                    <ShieldCheck className="w-3.5 h-3.5 text-[var(--sig-emerald)]" />
                    <span>已信任主机指纹 (Known Hosts · {knownHosts.length})</span>
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setKeyManagerOpen(true)}
                      className="h-6 px-2 rounded bg-[var(--sig-amber)]/15 text-[var(--sig-amber)] hover:bg-[var(--sig-amber)]/25 text-[10.5px] font-medium flex items-center gap-1 cursor-pointer"
                    >
                      <KeyRound className="w-3 h-3" />
                      <span>用户密钥管理</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void loadKnownHosts()}
                      className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                      title="刷新已知主机列表"
                    >
                      <RefreshCw className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                <div className="max-h-[260px] overflow-y-auto rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] divide-y divide-[var(--border-hairline)]">
                  {knownHosts.length === 0 ? (
                    <div className="py-6 text-center text-[11.5px] text-[var(--text-muted)]">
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
            </>
          )}

          {activeTab === "mcp" && (
            <div className="space-y-3.5">
              {/* Status Banner & Master Enable */}
              <div className="p-3 rounded-[8px] bg-[var(--bg-void)] border border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-2 h-2 rounded-full ${
                        mcpCfg.enabled && (mcpStatus?.running ?? true)
                          ? "bg-[var(--sig-emerald)] animate-pulse"
                          : "bg-[var(--text-muted)]"
                      }`}
                    />
                    <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                      {mcpCfg.enabled ? `MCP 服务已启用 (${effectiveUrl})` : "MCP 服务未启用"}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)]">
                    支持 Claude Desktop / Antigravity / Cursor / Cline 通过 Streamable HTTP 或 Stdio 桥接程序直接登录主机、执行脚本与传输文件。
                  </p>
                  {mcpStatus?.lastError && (
                    <div className="text-[11px] text-[var(--sig-crimson)] font-mono-code">
                      {mcpStatus.lastError}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handlePingMcp()}
                    disabled={pinging}
                    className="h-7 px-2.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-strong)] hover:border-[var(--accent)] text-[11px] font-medium text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
                  >
                    <Zap className="w-3 h-3 text-[var(--sig-emerald)]" />
                    <span>{pinging ? "自检中..." : "自检连通性 (Ping)"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void updateMcp({ enabled: !mcpCfg.enabled })}
                    className={`h-7 px-3 rounded-[5px] text-[11.5px] font-semibold cursor-pointer ${
                      mcpCfg.enabled
                        ? "bg-[var(--sig-emerald)] text-[var(--accent-fg)]"
                        : "bg-[var(--accent)] text-[var(--accent-fg)]"
                    }`}
                  >
                    {mcpCfg.enabled ? "已开启" : "启用 MCP"}
                  </button>
                </div>
              </div>

              {/* Endpoint Port & Bearer Token */}
              <div className="grid grid-cols-12 gap-2.5">
                <div className="col-span-4">
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    本地回环监听 (仅 127.0.0.1)
                  </label>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={1024}
                      max={65535}
                      value={portDraft}
                      onChange={(e) => setPortDraft(e.target.value)}
                      className="w-full h-8 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[12px] text-[var(--text-primary)] outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void handlePortApply()}
                      className="h-8 px-2.5 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[11px] text-[var(--text-primary)] shrink-0 cursor-pointer"
                    >
                      应用
                    </button>
                  </div>
                </div>

                <div className="col-span-8">
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    Bearer Token 鉴权密钥 (防跨站与未授权调用)
                  </label>
                  <div className="flex items-center gap-1">
                    <input
                      type={showToken ? "text" : "password"}
                      readOnly
                      value={effectiveToken}
                      className="flex-1 h-8 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11.5px] text-[var(--text-primary)] outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowToken((v) => !v)}
                      className="h-8 px-2 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[var(--text-secondary)] cursor-pointer"
                      title={showToken ? "隐藏 Token" : "显示 Token"}
                    >
                      {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void bridge.copyText(effectiveToken);
                        toast.success("已复制 MCP Bearer Token");
                      }}
                      className="h-8 px-2 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--accent)] cursor-pointer"
                      title="复制 Token"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void regenerateMcpToken()}
                      className="h-8 px-2.5 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[11px] text-[var(--text-primary)] hover:border-[var(--accent)] shrink-0 cursor-pointer"
                      title="轮换新的随机密钥"
                    >
                      重置
                    </button>
                  </div>
                </div>
              </div>

              {/* Permission Guards */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <label className="flex items-center gap-2 text-[11.5px] text-[var(--text-secondary)] p-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={mcpCfg.allowExec}
                    onChange={(e) => void updateMcp({ allowExec: e.target.checked })}
                    className="accent-[var(--accent)]"
                  />
                  <span>允许 AI 执行命令与脚本</span>
                </label>
                <label className="flex items-center gap-2 text-[11.5px] text-[var(--text-secondary)] p-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={mcpCfg.allowSftpWrite}
                    onChange={(e) => void updateMcp({ allowSftpWrite: e.target.checked })}
                    className="accent-[var(--accent)]"
                  />
                  <span>允许 AI 上传与修改远程文件</span>
                </label>
                <label className="flex items-center gap-2 text-[11.5px] text-[var(--text-secondary)] p-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={mcpCfg.autoTrustKnownHosts}
                    onChange={(e) => void updateMcp({ autoTrustKnownHosts: e.target.checked })}
                    className="accent-[var(--accent)]"
                  />
                  <span>无头模式自动信任新指纹</span>
                </label>
              </div>

              {/* One-click Client JSON Config */}
              <div className="rounded-[7px] border border-[var(--border-hairline)] bg-[var(--bg-void)] overflow-hidden">
                <div className="px-3 py-1.5 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <Terminal className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span className="font-medium text-[var(--text-primary)]">一键复制大模型接入配置</span>
                    <div className="flex items-center gap-0.5 ml-2 p-0.5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)]">
                      <button
                        type="button"
                        onClick={() => setClientMode("http")}
                        className={`px-2 py-0.5 rounded text-[10px] cursor-pointer ${
                          clientMode === "http"
                            ? "bg-[var(--accent)] text-[var(--accent-fg)] font-semibold"
                            : "text-[var(--text-secondary)]"
                        }`}
                      >
                        Streamable HTTP
                      </button>
                      <button
                        type="button"
                        onClick={() => setClientMode("stdio")}
                        className={`px-2 py-0.5 rounded text-[10px] cursor-pointer ${
                          clientMode === "stdio"
                            ? "bg-[var(--accent)] text-[var(--accent-fg)] font-semibold"
                            : "text-[var(--text-secondary)]"
                        }`}
                      >
                        Stdio (arcshell-mcp)
                      </button>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void bridge.copyText(clientMode === "http" ? httpSnippet : stdioSnippet);
                      toast.success("已复制 MCP 客户端 JSON 配置");
                    }}
                    className="h-6 px-2 rounded bg-[var(--accent-soft)] text-[var(--accent)] text-[10.5px] font-medium flex items-center gap-1 cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                    <span>复制 JSON</span>
                  </button>
                </div>
                <pre className="p-2.5 text-[10.5px] font-mono-code text-[var(--text-primary)] overflow-x-auto leading-relaxed">
                  {clientMode === "http" ? httpSnippet : stdioSnippet}
                </pre>
              </div>

              {/* Reserved Tools Grid + Live Audit Log */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                <div className="rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-void)] p-2.5 space-y-1.5">
                  <div className="text-[11px] font-medium text-[var(--text-primary)]">
                    已预留 MCP 工具 ({toolsList.length || 15})
                  </div>
                  <div className="max-h-[140px] overflow-y-auto space-y-1 pr-1">
                    {toolsList.map((t) => (
                      <div key={t.name} className="text-[10.5px] leading-snug">
                        <span className="font-mono-code font-semibold text-[var(--accent)]">
                          {t.name}
                        </span>
                        <span className="text-[var(--text-muted)]"> — {t.description}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-void)] p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-medium text-[var(--text-primary)]">
                      MCP 调用审计 ({mcpAuditLogs.length})
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void refreshMcpState()}
                        className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        刷新
                      </button>
                      <button
                        type="button"
                        onClick={() => void clearMcpAuditLogs()}
                        className="text-[var(--text-secondary)] hover:text-[var(--sig-crimson)] cursor-pointer"
                      >
                        清空
                      </button>
                    </div>
                  </div>
                  <div className="max-h-[140px] overflow-y-auto space-y-1 font-mono-code text-[10px]">
                    {mcpAuditLogs.length === 0 ? (
                      <div className="py-6 text-center text-[var(--text-muted)]">
                        暂无外部 AI 工具调用记录
                      </div>
                    ) : (
                      [...mcpAuditLogs].reverse().map((a) => (
                        <div
                          key={a.id}
                          className="p-1.5 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] space-y-0.5"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-[var(--accent)]">{a.tool}</span>
                            <span
                              className={`flex items-center gap-0.5 ${
                                a.ok ? "text-[var(--sig-emerald)]" : "text-[var(--sig-crimson)]"
                              }`}
                            >
                              {a.ok && <Check className="w-2.5 h-2.5" />}
                              {a.ok ? `${a.durationMs}ms` : "ERR"}
                            </span>
                          </div>
                          <div className="text-[var(--text-secondary)] truncate">{a.summary}</div>
                          {a.error && <div className="text-[var(--sig-crimson)] truncate">{a.error}</div>}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-[var(--border-hairline)] flex justify-end bg-[var(--bg-elevated)]/50 shrink-0">
          <button
            type="button"
            onClick={() => setSettingsOpen(false)}
            className="h-7 px-4 rounded-[5px] bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold cursor-pointer"
          >
            完成
          </button>
        </div>
      </div>
    </div>
  );
};
