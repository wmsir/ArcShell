import React, { useEffect, useRef, useState } from "react";
import {
  Archive,
  Check,
  Cloud,
  CloudDownload,
  CloudUpload,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode2,
  FolderOpen,
  Highlighter,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  ShieldCheck,
  Terminal,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import {
  formatAuditHumanSummary,
  getMcpToolMeta,
  MCP_PROMPTS,
  MCP_SERVER_META,
  MCP_TOOL_CATALOG,
} from "../generated/mcpCatalog";
import { bridge, DEFAULT_WEB_MCP_SETTINGS, isOhosRuntime, isTauriRuntime } from "../lib/bridge";
import { formatLocaleNumber, normalizeLocale, SUPPORTED_LOCALES, useI18n } from "../lib/i18n";
import { formatDateShort } from "../lib/format";
import { DEFAULT_HIGHLIGHT_RULES, validateHighlightPattern } from "../lib/highlightEngine";
import {
  buildMcpClientConfigSnippet,
  MCP_CLIENT_PRESETS,
  type McpClientPresetId,
} from "../lib/mcpPresets";
import {
  getTerminalThemeLabel,
  getUiThemeLabel,
  TERMINAL_THEMES,
  UI_THEMES,
} from "../lib/themes";
import { resolveScrollbackLines } from "../lib/terminalRegistry";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import type {
  HighlightRule,
  LocalShellOption,
  McpDefaultPolicy,
  McpHostAccessMode,
  McpSettings,
  TerminalThemeId,
  UiThemeId,
} from "../types";

type SettingsTabId = "general" | "highlight" | "security" | "backup" | "sync" | "mcp";

const CLOUD_SYNC_PRESETS = [
  {
    id: "jianguoyun",
    label: "坚果云 WebDAV (国内推荐)",
    endpointUrl: "https://dav.jianguoyun.com/dav/ArcShell",
    hint: "请使用坚果云「安全选项 → 第三方应用管理」生成的应用密码",
  },
  {
    id: "nextcloud",
    label: "Nextcloud / ownCloud WebDAV",
    endpointUrl: "https://your-nextcloud.example.com/remote.php/dav/files/USERNAME/ArcShell",
    hint: "在 Nextcloud 个人安全设置创建专用应用密码",
  },
  {
    id: "synology",
    label: "群晖 NAS / Alist WebDAV",
    endpointUrl: "https://nas.example.com:5006/ArcShell",
    hint: "支持群晖 WebDAV Server、Alist 或任意标准 WebDAV 服务端",
  },
  {
    id: "custom_http",
    label: "自定义 WebDAV / HTTP(S) 端点",
    endpointUrl: "",
    hint: "支持 Basic Auth（填写用户名+密码）或 Bearer Token（留空用户名，密码填 Token）",
  },
];

export const SettingsModal: React.FC = () => {
  const {
    settingsOpen,
    setSettingsOpen,
    settingsInitialTab,
    setKeyManagerOpen,
    hosts,
    sessions,
    settings,
    updateSettings,
    knownHosts,
    loadKnownHosts,
    removeKnownHost,
    exportSshConfig,
    exportXshellXsh,
    exportConfigBundle,
    importConfigBundle,
    mcpStatus,
    mcpAuditLogs,
    refreshMcpState,
    clearMcpAuditLogs,
    regenerateMcpToken,
    removeMcpApprovedPattern,
    setAppLocked,
    setReplayModalOpen,
    refreshSettingsFromBackend,
    refreshHostsFromBackend,
    saveCloudSyncSecrets,
  } = useAppStore(
    useShallow((s) => ({
      settingsOpen: s.settingsOpen,
      setSettingsOpen: s.setSettingsOpen,
      settingsInitialTab: s.settingsInitialTab,
      setKeyManagerOpen: s.setKeyManagerOpen,
      hosts: s.hosts,
      sessions: s.sessions,
      settings: s.settings,
      updateSettings: s.updateSettings,
      knownHosts: s.knownHosts,
      loadKnownHosts: s.loadKnownHosts,
      removeKnownHost: s.removeKnownHost,
      exportSshConfig: s.exportSshConfig,
      exportXshellXsh: s.exportXshellXsh,
      exportConfigBundle: s.exportConfigBundle,
      importConfigBundle: s.importConfigBundle,
      mcpStatus: s.mcpStatus,
      mcpAuditLogs: s.mcpAuditLogs,
      refreshMcpState: s.refreshMcpState,
      clearMcpAuditLogs: s.clearMcpAuditLogs,
      regenerateMcpToken: s.regenerateMcpToken,
      removeMcpApprovedPattern: s.removeMcpApprovedPattern,
      setAppLocked: s.setAppLocked,
      setReplayModalOpen: s.setReplayModalOpen,
      refreshSettingsFromBackend: s.refreshSettingsFromBackend,
      refreshHostsFromBackend: s.refreshHostsFromBackend,
      saveCloudSyncSecrets: s.saveCloudSyncSecrets,
    }))
  );

  const { locale, t } = useI18n();
  const [activeTab, setActiveTab] = useState<SettingsTabId>("general");
  const [newRuleName, setNewRuleName] = useState("");
  const [newRulePattern, setNewRulePattern] = useState("");
  const [newRuleColor, setNewRuleColor] = useState("#0284C7");
  const [newRuleBold, setNewRuleBold] = useState(true);
  const [newRuleRegex, setNewRuleRegex] = useState(true);

  const [showToken, setShowToken] = useState(false);
  const [clientMode, setClientMode] = useState<"http" | "stdio">("http");
  const [clientPreset, setClientPreset] = useState<McpClientPresetId>("cursor");
  const [portDraft, setPortDraft] = useState("17890");
  const [pinging, setPinging] = useState(false);

  const [dataDir, setDataDir] = useState("");
  const [vaultMode, setVaultMode] = useState("");
  const [localShells, setLocalShells] = useState<LocalShellOption[]>([]);
  const [currentPinInput, setCurrentPinInput] = useState("");
  const [newPinInput, setNewPinInput] = useState("");
  const [pinSaving, setPinSaving] = useState(false);
  const [sshExportScope, setSshExportScope] = useState<"all" | "active">("all");
  const [sshExportPreview, setSshExportPreview] = useState("");
  const [selectedXshHostId, setSelectedXshHostId] = useState("");
  const [bundleIncludeHosts, setBundleIncludeHosts] = useState(true);
  const [bundleIncludeSnippets, setBundleIncludeSnippets] = useState(true);
  const [bundleIncludeSettings, setBundleIncludeSettings] = useState(true);
  const [bundleIncludeKnownHosts, setBundleIncludeKnownHosts] = useState(true);
  const [bundleEncrypt, setBundleEncrypt] = useState(false);
  const [bundlePassphrase, setBundlePassphrase] = useState("");
  const [importPassphrase, setImportPassphrase] = useState("");
  const [importMerge, setImportMerge] = useState(true);
  const backupFileInputRef = useRef<HTMLInputElement>(null);

  const [syncProvider, setSyncProvider] = useState("jianguoyun");
  const [syncEndpoint, setSyncEndpoint] = useState("");
  const [syncUsername, setSyncUsername] = useState("");
  const [syncPasswordInput, setSyncPasswordInput] = useState("");
  const [syncPassphraseInput, setSyncPassphraseInput] = useState("");
  const [syncRemoteFile, setSyncRemoteFile] = useState("arcshell-vault-e2ee.json");
  const [syncSecrets, setSyncSecrets] = useState(true);
  const [syncSettingsFlag, setSyncSettingsFlag] = useState(true);
  const [syncBusy, setSyncBusy] = useState<"test" | "push" | "pull" | "save" | null>(null);
  const [syncLastMsg, setSyncLastMsg] = useState("");
  const [downloadDirDraft, setDownloadDirDraft] = useState(settings.defaultDownloadDir);
  const [verifyingChain, setVerifyingChain] = useState(false);

  useEffect(() => {
    setDownloadDirDraft(settings.defaultDownloadDir);
  }, [settings.defaultDownloadDir]);

  useEffect(() => {
    if (!settingsOpen) return;
    const cs = settings.cloudSync;
    setSyncProvider(cs?.provider || "jianguoyun");
    setSyncEndpoint(cs?.endpointUrl || "");
    setSyncUsername(cs?.username || "");
    setSyncRemoteFile(cs?.remoteFileName || "arcshell-vault-e2ee.json");
    setSyncSecrets(cs?.syncSecrets ?? true);
    setSyncSettingsFlag(cs?.syncSettings ?? true);
  }, [settingsOpen, settings.cloudSync]);

  useEffect(() => {
    if (!settingsOpen) {
      setSyncPasswordInput("");
      setSyncPassphraseInput("");
    }
  }, [settingsOpen]);

  const handlePersistCloudSync = async (silent = false) => {
    await updateSettings({
      cloudSync: {
        enabled: Boolean(syncEndpoint.trim()),
        provider: syncProvider,
        endpointUrl: syncEndpoint.trim(),
        username: syncUsername.trim(),
        remoteFileName: syncRemoteFile.trim() || "arcshell-vault-e2ee.json",
        syncSecrets,
        syncSettings: syncSettingsFlag,
        hasPassword: settings.cloudSync?.hasPassword,
        hasPassphrase: settings.cloudSync?.hasPassphrase,
        lastSyncAt: settings.cloudSync?.lastSyncAt,
        lastSyncDirection: settings.cloudSync?.lastSyncDirection,
        lastRevision: settings.cloudSync?.lastRevision,
      },
    });
    if (syncPasswordInput.trim() || syncPassphraseInput.trim()) {
      await saveCloudSyncSecrets(
        syncPasswordInput.trim() ? syncPasswordInput.trim() : null,
        syncPassphraseInput.trim() ? syncPassphraseInput.trim() : null
      );
      setSyncPasswordInput("");
      setSyncPassphraseInput("");
    }
    if (!silent) {
      toast.success("端到端云同步配置已保存（密码与同步口令均已加密入系统钥匙串密库）");
    }
  };

  const handleCloudSyncAction = async (action: "test" | "push" | "pull", merge = true) => {
    setSyncBusy(action);
    try {
      await handlePersistCloudSync(true);
      const res =
        action === "test"
          ? await bridge.cloudSyncTest()
          : action === "push"
          ? await bridge.cloudSyncPush()
          : await bridge.cloudSyncPull(merge);
      setSyncLastMsg(res.message);
      toast.success(res.message);
      await refreshSettingsFromBackend();
      if (action === "pull") {
        await refreshHostsFromBackend();
      }
    } catch (err) {
      const msg = String(err);
      setSyncLastMsg(`失败：${msg}`);
      toast.error(msg);
    } finally {
      setSyncBusy(null);
    }
  };

  const mcpCfg: McpSettings = settings.mcp ?? DEFAULT_WEB_MCP_SETTINGS;

  useEffect(() => {
    if (!settingsOpen) return;
    setActiveTab(settingsInitialTab || "general");
    void loadKnownHosts();
    void refreshMcpState();
    void bridge
      .getDataDir()
      .then((dir) => setDataDir(dir))
      .catch(() => {});
    void bridge
      .getAppMeta()
      .then((meta) => setVaultMode(meta.vaultProtectionMode || ""))
      .catch(() => {});
    void bridge
      .listAvailableLocalShells()
      .then((shells) => setLocalShells(shells))
      .catch(() => setLocalShells([]));
  }, [settingsOpen, settingsInitialTab, loadKnownHosts, refreshMcpState]);

  useEffect(() => {
    if (!settingsOpen) return;
    setPortDraft(String(mcpCfg.port || 17890));
  }, [settingsOpen, mcpCfg.port]);

  useEffect(() => {
    if (!selectedXshHostId && hosts.length > 0) {
      setSelectedXshHostId(hosts[0].id);
    }
  }, [hosts, selectedXshHostId]);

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

  const activePresetMeta =
    MCP_CLIENT_PRESETS.find((p) => p.id === clientPreset) ?? MCP_CLIENT_PRESETS[0];
  const clientConfigSnippet = buildMcpClientConfigSnippet(
    clientPreset,
    clientMode,
    effectiveUrl,
    effectiveToken
  );

  const hostPolicies = mcpCfg.hostPolicies ?? {};
  const approvedPatterns = mcpCfg.approvedPatterns ?? [];
  const defaultPolicy: McpDefaultPolicy = mcpCfg.defaultPolicy ?? "ask";
  const allowAdhocConnect = Boolean(mcpCfg.allowAdhocConnect);
  const requireApprovalForHighRisk = mcpCfg.requireApprovalForHighRisk !== false;
  const redactOutputSecrets = mcpCfg.redactOutputSecrets !== false;

  const handleHostPolicyChange = async (hostId: string, mode: McpHostAccessMode) => {
    const next = { ...hostPolicies };
    if (mode === "inherit") {
      delete next[hostId];
    } else {
      next[hostId] = mode;
    }
    await updateMcp({ hostPolicies: next });
  };

  const handleVerifyAuditChain = async () => {
    setVerifyingChain(true);
    try {
      const res = await bridge.mcpVerifyAuditChain();
      if (res.valid) {
        toast.success(`SHA-256 哈希审计链完好无篡改（共校验 ${res.count} 条记录）`);
      } else {
        toast.error(
          `警告：审计链在第 ${(res.brokenIndex ?? 0) + 1} 条记录处检测到异常或篡改（共 ${res.count} 条）`
        );
      }
      await refreshMcpState();
    } catch (err) {
      toast.error(`校验审计链失败：${String(err)}`);
    } finally {
      setVerifyingChain(false);
    }
  };

  const handleExportAuditCsv = async () => {
    try {
      const csv = await bridge.mcpExportAuditCsv();
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      const saved = await bridge.saveTextWithPicker(`arcshell-mcp-audit-${stamp}.csv`, csv, [
        { name: "CSV Audit Log", extensions: ["csv"] },
      ]);
      if (saved) toast.success(`已导出 MCP 哈希链审计日志 → ${saved}`);
    } catch (err) {
      toast.error(`导出审计日志失败：${String(err)}`);
    }
  };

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
            {t("settings.title")}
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
              { id: "general", label: t("settings.tab.general") },
              { id: "highlight", label: t("settings.tab.highlight") },
              { id: "security", label: t("settings.tab.security") },
              { id: "backup", label: t("settings.tab.backup") },
              { id: "sync", label: t("settings.tab.sync") },
              { id: "mcp", label: t("settings.tab.mcp") },
            ] as const
          ).map((tabItem) => (
            <button
              key={tabItem.id}
              type="button"
              onClick={() => setActiveTab(tabItem.id)}
              className={`px-3 py-1.5 text-[12px] rounded-t-[6px] border-t border-x transition-colors cursor-pointer whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                activeTab === tabItem.id
                  ? "bg-[var(--bg-surface)] border-[var(--border-hairline)] text-[var(--accent)] font-semibold -mb-px pb-2"
                  : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {tabItem.id === "backup" && <Archive className="w-3.5 h-3.5" />}
              {tabItem.id === "sync" && <Cloud className="w-3.5 h-3.5" />}
              {tabItem.id === "mcp" && <Cpu className="w-3.5 h-3.5" />}
              <span>{tabItem.label}</span>
              {tabItem.id === "sync" && settings.cloudSync?.enabled && (
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />
              )}
              {tabItem.id === "mcp" && mcpCfg.enabled && (
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--sig-emerald)]" />
              )}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="p-4 space-y-4 flex-1 overflow-y-auto">
          {activeTab === "general" && (
            <>
              {/* Interface Language & Opt-In Anonymous Analytics */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-center p-3 rounded-[7px] bg-[var(--bg-void)] border border-[var(--border-hairline)]">
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    {t("settings.language")}
                  </label>
                  <select
                    value={
                      !settings.locale || settings.locale === "auto"
                        ? "auto"
                        : normalizeLocale(settings.locale)
                    }
                    onChange={(e) => void updateSettings({ locale: e.target.value })}
                    className="w-full h-8 px-2 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-primary)] outline-none"
                  >
                    <option value="auto">{t("settings.languageAuto")}</option>
                    {SUPPORTED_LOCALES.map((loc) => (
                      <option key={loc.code} value={loc.code} data-i18n-skip="">
                        {loc.nativeName}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-[10.5px] text-[var(--text-muted)] leading-snug">
                    {t("settings.languageHint")}
                  </p>
                </div>
                <label className="flex items-start gap-2 text-[11.5px] text-[var(--text-secondary)] cursor-pointer pt-4 sm:pt-0">
                  <input
                    type="checkbox"
                    checked={Boolean(settings.anonymousAnalytics)}
                    onChange={(e) =>
                      void updateSettings({ anonymousAnalytics: e.target.checked })
                    }
                    className="accent-[var(--accent)] mt-0.5"
                  />
                  <span>
                    匿名使用统计（默认关闭；同意后仅记录脱敏功能频次，绝不采集主机、命令或凭据）
                  </span>
                </label>
              </div>

              <div>
                <label className="block text-[11.5px] font-medium text-[var(--text-secondary)] mb-1.5">
                  {t("settings.uiTheme")}
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {UI_THEMES.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => void updateSettings({ theme: item.id as UiThemeId })}
                      className={`h-9 px-2.5 rounded-[6px] border text-[12px] flex items-center gap-2 cursor-pointer ${
                        settings.theme === item.id
                          ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--text-primary)] font-medium"
                          : "bg-[var(--bg-void)] border-[var(--border-hairline)] text-[var(--text-secondary)]"
                      }`}
                    >
                      <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: item.dot }} />
                      <span className="truncate">{getUiThemeLabel(item.id, locale)}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-[11.5px] font-medium text-[var(--text-secondary)] mb-1.5">
                  {t("settings.terminalColorScheme")}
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
                      <span>{getTerminalThemeLabel(tid, locale)}</span>
                      <span
                        className="w-4 h-4 rounded border border-[var(--border-strong)]"
                        style={{ backgroundColor: TERMINAL_THEMES[tid].theme.background }}
                      />
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    终端字号 (px)
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={24}
                    value={settings.fontSize}
                    onChange={(e) => {
                      const raw = Number(e.target.value);
                      if (!Number.isFinite(raw)) return;
                      void updateSettings({ fontSize: Math.min(24, Math.max(10, Math.round(raw))) });
                    }}
                    className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] font-mono-code text-[var(--text-primary)] outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    {t("settings.cursorStyle")}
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
                    <option value="bar">{t("settings.cursor.bar")}</option>
                    <option value="block">{t("settings.cursor.block")}</option>
                    <option value="underline">{t("settings.cursor.underline")}</option>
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
                    onChange={(e) => {
                      const raw = Number(e.target.value);
                      if (!Number.isFinite(raw)) return;
                      void updateSettings({
                        telemetryIntervalMs: Math.min(10000, Math.max(1000, Math.round(raw))),
                      });
                    }}
                    className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] font-mono-code text-[var(--text-primary)] outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    回滚缓冲 (行)
                  </label>
                  <select
                    value={String(resolveScrollbackLines(settings.terminalScrollback))}
                    onChange={(e) =>
                      void updateSettings({ terminalScrollback: Number(e.target.value) })
                    }
                    title="每个终端面板保留的历史行数；行数越多，占用内存越多"
                    className="w-full h-8 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-primary)] outline-none"
                  >
                    {[1000, 5000, 10000, 20000, 50000, 100000].map((n) => (
                      <option key={n} value={String(n)}>
                        {formatLocaleNumber(n, locale)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    CPU 告警阈值 (%)
                  </label>
                  <input
                    type="number"
                    min={50}
                    max={99}
                    value={settings.alertCpuThreshold ?? 85}
                    onChange={(e) => {
                      const v = Math.min(99, Math.max(50, Math.round(Number(e.target.value) || 85)));
                      void updateSettings({ alertCpuThreshold: v });
                    }}
                    className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] font-mono-code text-[var(--text-primary)] outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    内存告警阈值 (%)
                  </label>
                  <input
                    type="number"
                    min={50}
                    max={99}
                    value={settings.alertMemThreshold ?? 90}
                    onChange={(e) => {
                      const v = Math.min(99, Math.max(50, Math.round(Number(e.target.value) || 90)));
                      void updateSettings({ alertMemThreshold: v });
                    }}
                    className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] font-mono-code text-[var(--text-primary)] outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    磁盘告警阈值 (%)
                  </label>
                  <input
                    type="number"
                    min={50}
                    max={99}
                    value={settings.alertDiskThreshold ?? 90}
                    onChange={(e) => {
                      const v = Math.min(99, Math.max(50, Math.round(Number(e.target.value) || 90)));
                      void updateSettings({ alertDiskThreshold: v });
                    }}
                    className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] font-mono-code text-[var(--text-primary)] outline-none"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-[12px] text-[var(--text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.bellNotificationEnabled !== false}
                  onChange={(e) => void updateSettings({ bellNotificationEnabled: e.target.checked })}
                  className="accent-[var(--accent)]"
                />
                <span>后台终端响铃 (BEL \x07) 时在标签栏高亮并弹出提醒（适合编译/备份完成通知）</span>
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    默认 SFTP / ZMODEM 本地下载目录
                  </label>
                  <input
                    type="text"
                    value={downloadDirDraft}
                    onChange={(e) => setDownloadDirDraft(e.target.value)}
                    onBlur={() => {
                      const trimmed = downloadDirDraft.trim();
                      if (trimmed !== settings.defaultDownloadDir) {
                        void updateSettings({ defaultDownloadDir: trimmed });
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        const trimmed = downloadDirDraft.trim();
                        if (trimmed !== settings.defaultDownloadDir) {
                          void updateSettings({ defaultDownloadDir: trimmed });
                        }
                        (e.target as HTMLInputElement).blur();
                      }
                    }}
                    className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[12px] text-[var(--text-primary)] outline-none"
                  />
                </div>
                {isTauriRuntime() && (
                  <div>
                    <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                      本地终端 Shell（PowerShell / CMD / WSL / Git Bash）
                    </label>
                    <select
                      value={settings.localShell || "auto"}
                      onChange={(e) => void updateSettings({ localShell: e.target.value })}
                      className="w-full h-8 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-primary)] outline-none"
                    >
                      {(localShells.length > 0
                        ? localShells
                        : [
                            { id: "auto", label: "自动检测 (默认)", available: true },
                            { id: "pwsh", label: "PowerShell 7 (pwsh)", available: true },
                            { id: "powershell", label: "Windows PowerShell 5.1", available: true },
                            { id: "cmd", label: "命令提示符 (CMD)", available: true },
                            { id: "wsl", label: "WSL (Linux 子系统)", available: true },
                            { id: "git-bash", label: "Git Bash", available: true },
                          ]
                      ).map((sh) => (
                        <option key={sh.id} value={sh.id} disabled={!sh.available}>
                          {sh.label}
                          {!sh.available ? " (未安装)" : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {/* SFTP Transfer Performance & Resume Tuning */}
              <div className="p-3 rounded-[7px] bg-[var(--bg-void)] border border-[var(--border-hairline)] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                    SFTP 传输引擎参数（支持 .part 断点续传）
                  </span>
                  <span className="text-[10.5px] text-[var(--text-muted)]">
                    中断后重试自动续传
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                      最大并发数 (1–16)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={16}
                      value={settings.sftpConcurrency ?? 3}
                      onChange={(e) => {
                        const v = Math.max(1, Math.min(16, Math.round(Number(e.target.value) || 3)));
                        void updateSettings({ sftpConcurrency: v });
                      }}
                      className="w-full h-7 px-2 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[11.5px] font-mono-code text-[var(--text-primary)] outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                      分块大小 (KB)
                    </label>
                    <select
                      value={settings.sftpChunkSizeKb ?? 256}
                      onChange={(e) =>
                        void updateSettings({ sftpChunkSizeKb: Number(e.target.value) })
                      }
                      className="w-full h-7 px-2 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[11.5px] font-mono-code text-[var(--text-primary)] outline-none"
                    >
                      <option value={64}>64 KB</option>
                      <option value={128}>128 KB</option>
                      <option value={256}>256 KB (默认)</option>
                      <option value={512}>512 KB</option>
                      <option value={1024}>1024 KB</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                      传输限速 (KB/s · 0不限)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step={256}
                      value={settings.sftpSpeedLimitKbps ?? 0}
                      onChange={(e) => {
                        const v = Math.max(0, Math.round(Number(e.target.value) || 0));
                        void updateSettings({ sftpSpeedLimitKbps: v });
                      }}
                      className="w-full h-7 px-2 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[11.5px] font-mono-code text-[var(--text-primary)] outline-none"
                    />
                  </div>
                </div>
              </div>

              {/* Portable Config Directory Card */}
              <div className="p-3 rounded-[7px] bg-[var(--bg-void)] border border-[var(--border-hairline)] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                    <FolderOpen className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span>
                      {isOhosRuntime()
                        ? "鸿蒙应用沙箱配置目录 (filesDir/config)"
                        : "便携配置目录 (Exe 同级目录)"}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        if (!dataDir) return;
                        void bridge.copyText(dataDir);
                        toast.success("已复制配置目录路径");
                      }}
                      className="h-6 px-2 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[10.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <Copy className="w-3 h-3" />
                      <span>复制路径</span>
                    </button>
                    {isTauriRuntime() && (
                      <button
                        type="button"
                        onClick={() =>
                          void bridge
                            .openDataDir()
                            .catch((err) => toast.error(`无法打开目录: ${String(err)}`))
                        }
                        className="h-6 px-2 rounded bg-[var(--accent-soft)] border border-[var(--accent)]/35 text-[var(--accent)] text-[10.5px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <FolderOpen className="w-3 h-3" />
                        <span>打开文件夹</span>
                      </button>
                    )}
                  </div>
                </div>
                <div
                  data-testid="portable-config-dir"
                  className="px-2.5 py-1.5 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] font-mono-code text-[11px] text-[var(--text-primary)] break-all select-all"
                >
                  {dataDir || "正在读取配置路径..."}
                </div>
                <p className="text-[10.5px] text-[var(--text-muted)] leading-relaxed">
                  {isOhosRuntime()
                    ? "配置默认保存在鸿蒙应用沙箱 filesDir/config 目录中；可通过下方「备份与迁移」随时通过系统文件选择器导出或恢复 AES-256-GCM 加密迁移包。"
                    : (
                      <>
                        配置默认存放在可执行程序同级{" "}
                        <code className="font-mono-code">config/</code>{" "}
                        目录中；升级新版覆盖程序或从旧版本安装目录迁入时，会自动识别并无缝继承原有主机库、AES-256-GCM 密钥库、命令片段与设置。
                      </>
                    )}
                </p>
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
                    checked={settings.selectionToolbarEnabled !== false}
                    onChange={(e) =>
                      void updateSettings({ selectionToolbarEnabled: e.target.checked })
                    }
                    className="accent-[var(--accent)]"
                  />
                  <span>选中文本弹出快捷浮条 (复制 / AI 解释 / 查找 / 存为片段)</span>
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
                  <span>终端 cd 自动同步 SFTP 目录</span>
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
              {/* Vault Master Key & App Lock Card */}
              <div className="p-3 rounded-[7px] bg-[var(--bg-void)] border border-[var(--border-hairline)] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                    <Lock className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>凭据密库主密钥 & 闲置锁屏</span>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded text-[10.5px] font-mono-code ${
                      vaultMode === "windows-dpapi" ||
                      vaultMode === "macos-keychain" ||
                      vaultMode === "linux-secret-service"
                        ? "bg-[var(--sig-emerald)]/15 text-[var(--sig-emerald)]"
                        : "bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {vaultMode === "windows-dpapi"
                      ? "Windows DPAPI 系统级保护"
                      : vaultMode === "macos-keychain"
                        ? "macOS Keychain 系统钥匙串"
                        : vaultMode === "linux-secret-service"
                          ? "Linux Secret Service 钥匙串"
                          : "本地 AES-256-GCM (0600)"}
                  </span>
                </div>
                <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                  所有密码、私钥与 TOTP 密钥均使用 AES-256-GCM 加密，备份导出已升级为 Argon2id（pwenc:v2）抗暴力破解派生。可在此设置工作台解锁口令（Argon2id 哈希校验）与无操作自动锁屏。
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                  {settings.appLockPinHash && (
                    <div className="sm:col-span-3">
                      <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                        当前口令
                      </label>
                      <input
                        type="password"
                        value={currentPinInput}
                        onChange={(e) => setCurrentPinInput(e.target.value)}
                        placeholder="输入旧口令"
                        className="w-full h-8 px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[11.5px] text-[var(--text-primary)] outline-none"
                      />
                    </div>
                  )}
                  <div className={settings.appLockPinHash ? "sm:col-span-4" : "sm:col-span-5"}>
                    <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                      {settings.appLockPinHash ? "新解锁口令 (留空则清除)" : "设置工作台解锁口令 / PIN"}
                    </label>
                    <input
                      type="password"
                      value={newPinInput}
                      onChange={(e) => setNewPinInput(e.target.value)}
                      placeholder="至少 4 位口令或 PIN"
                      className="w-full h-8 px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[11.5px] text-[var(--text-primary)] outline-none"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                      闲置自动锁屏
                    </label>
                    <select
                      value={settings.vaultLockTimeoutMin ?? 0}
                      onChange={(e) =>
                        void updateSettings({ vaultLockTimeoutMin: Number(e.target.value) })
                      }
                      className="w-full h-8 px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[11.5px] text-[var(--text-primary)] outline-none"
                    >
                      <option value={0}>关闭自动锁屏</option>
                      <option value={5}>5 分钟无操作</option>
                      <option value={15}>15 分钟无操作</option>
                      <option value={30}>30 分钟无操作</option>
                      <option value={60}>60 分钟无操作</option>
                    </select>
                  </div>
                  <div className={settings.appLockPinHash ? "sm:col-span-2" : "sm:col-span-4"}>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={pinSaving}
                        onClick={async () => {
                          const trimmed = newPinInput.trim();
                          if (trimmed && trimmed.length < 4) {
                            toast.error("解锁口令至少需要 4 个字符");
                            return;
                          }
                          setPinSaving(true);
                          try {
                            await bridge.setAppLockPin(trimmed || null, currentPinInput || null);
                            await refreshSettingsFromBackend();
                            setCurrentPinInput("");
                            setNewPinInput("");
                            toast.success(trimmed ? "工作台解锁口令已生效" : "已清除工作台解锁口令");
                          } catch (err) {
                            toast.error(`设置口令失败：${String(err)}`);
                          } finally {
                            setPinSaving(false);
                          }
                        }}
                        className="flex-1 h-8 px-2.5 rounded-[6px] bg-[var(--accent)] text-[var(--accent-fg)] text-[11.5px] font-medium hover:opacity-95 cursor-pointer"
                      >
                        {settings.appLockPinHash ? (newPinInput.trim() ? "更新" : "清除") : "启用锁屏"}
                      </button>
                      {settings.appLockPinHash && (
                        <button
                          type="button"
                          onClick={() => {
                            setSettingsOpen(false);
                            setAppLocked(true);
                          }}
                          className="h-8 px-2 rounded-[6px] border border-[var(--border-hairline)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-primary)] shrink-0 cursor-pointer"
                          title="立即锁定工作台"
                        >
                          立即锁定
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Persistent Asciicast v2 Session Audit Recording */}
              <div className="p-3 rounded-[7px] bg-[var(--bg-void)] border border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-[12px] text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(settings.autoRecordSessions)}
                    onChange={(e) =>
                      void updateSettings({ autoRecordSessions: e.target.checked })
                    }
                    className="accent-[var(--accent)]"
                  />
                  <span>自动持久化录制所有 SSH/Telnet/串口会话到磁盘（Asciicast v2 .cast · 自动脱敏）</span>
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setSettingsOpen(false);
                    setReplayModalOpen(true);
                  }}
                  className="h-7 px-2.5 rounded-[5px] bg-[var(--accent-soft)] border border-[var(--accent)]/40 text-[var(--accent)] hover:opacity-90 text-[11px] font-medium cursor-pointer"
                >
                  打开录像回放器
                </button>
              </div>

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
                            <span className="px-1 py-0.5 rounded bg-[var(--bg-elevated)] text-[10px] font-mono-code text-[var(--accent)] shrink-0">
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

          {activeTab === "backup" && (
            <div className="space-y-4">
              {/* 1. OpenSSH ~/.ssh/config Export */}
              <div className="p-3 rounded-[7px] bg-[var(--bg-void)] border border-[var(--border-hairline)] space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                    <FileCode2 className="w-4 h-4 text-[var(--accent)] shrink-0" />
                    <span>OpenSSH Config 导出 (可用于 ~/.ssh/config、Git / SCP / VS Code)</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setSshExportScope("all")}
                      className={`h-6 px-2 rounded text-[10.5px] border cursor-pointer whitespace-nowrap ${
                        sshExportScope === "all"
                          ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)] font-medium"
                          : "bg-[var(--bg-surface)] border-[var(--border-hairline)] text-[var(--text-secondary)]"
                      }`}
                    >
                      全部已保存主机 ({hosts.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setSshExportScope("active")}
                      className={`h-6 px-2 rounded text-[10.5px] border cursor-pointer whitespace-nowrap ${
                        sshExportScope === "active"
                          ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)] font-medium"
                          : "bg-[var(--bg-surface)] border-[var(--border-hairline)] text-[var(--text-secondary)]"
                      }`}
                    >
                      当前已连接 SSH (
                      {
                        Object.values(sessions).filter(
                          (s) => s.kind === "ssh" && s.status === "connected"
                        ).length
                      }
                      )
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {(() => {
                    const buildSshExportText = async (): Promise<string> => {
                      if (sshExportScope === "active") {
                        const activeSsh = Object.values(sessions).filter(
                          (s) => s.kind === "ssh" && s.status === "connected"
                        );
                        if (activeSsh.length === 0) {
                          toast.info("当前无活跃真实 SSH 会话，已回退展示全部已保存主机配置");
                          return exportSshConfig({ includeNotes: true });
                        }
                        const chunks = await Promise.all(
                          activeSsh.map((s) =>
                            exportSshConfig({ sessionId: s.sessionId, includeNotes: true })
                          )
                        );
                        return chunks.join("\n");
                      }
                      return exportSshConfig({ includeNotes: true });
                    };
                    return (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            void buildSshExportText()
                              .then((txt) => setSshExportPreview(txt))
                              .catch((err) => toast.error(`生成 SSH 配置失败: ${String(err)}`));
                          }}
                          className="h-7 px-2.5 rounded-[5px] bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <RefreshCw className="w-3 h-3" />
                          <span>生成 / 刷新预览</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void (async () => {
                              const txt = await buildSshExportText();
                              setSshExportPreview(txt);
                              await bridge.copyText(txt);
                              toast.success("已复制 OpenSSH 配置到剪贴板");
                            })().catch((err) => toast.error(`复制失败: ${String(err)}`));
                          }}
                          className="h-7 px-2.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[11px] text-[var(--text-primary)] flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <Copy className="w-3 h-3" />
                          <span>复制配置</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void (async () => {
                              const txt = await buildSshExportText();
                              setSshExportPreview(txt);
                              const saved = await bridge.saveTextWithPicker("ssh_config", txt);
                              if (saved) toast.success(`已导出 OpenSSH 配置 → ${saved}`);
                            })().catch((err) => toast.error(`保存失败: ${String(err)}`));
                          }}
                          className="h-7 px-2.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[11px] text-[var(--text-primary)] flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <Download className="w-3 h-3 text-[var(--sig-emerald)]" />
                          <span>保存为文件</span>
                        </button>
                      </>
                    );
                  })()}
                </div>

                {sshExportPreview && (
                  <textarea
                    readOnly
                    rows={6}
                    value={sshExportPreview}
                    data-testid="ssh-config-preview"
                    className="w-full p-2.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] font-mono-code text-[11px] text-[var(--text-primary)] outline-none resize-y"
                  />
                )}
              </div>

              {/* 2. .xsh Session Export */}
              <div className="p-3 rounded-[7px] bg-[var(--bg-void)] border border-[var(--border-hairline)] space-y-2">
                <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                  会话文件 (.xsh) 导出
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={selectedXshHostId}
                    onChange={(e) => setSelectedXshHostId(e.target.value)}
                    className="flex-1 min-w-[180px] h-7 px-2 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[11.5px] text-[var(--text-primary)] outline-none"
                  >
                    {hosts.length === 0 && <option value="">暂无已保存主机</option>}
                    {hosts.map((h) => (
                      <option key={h.id} value={h.id}>
                        {h.name} ({h.username}@{h.host}:{h.port})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!selectedXshHostId}
                    onClick={() => {
                      const target = hosts.find((h) => h.id === selectedXshHostId);
                      const base = (target?.name || "arcshell-session").replace(
                        /[^a-zA-Z0-9._\u4e00-\u9fa5-]+/g,
                        "_"
                      );
                      const run = async () => {
                        const xsh = await exportXshellXsh(selectedXshHostId);
                        const saved = await bridge.saveTextWithPicker(`${base}.xsh`, xsh, [
                          { name: "Session File (.xsh)", extensions: ["xsh"] },
                        ]);
                        if (saved) toast.success(`已导出 .xsh 会话 → ${saved}`);
                      };
                      void run().catch((err) => toast.error(`导出 .xsh 失败: ${String(err)}`));
                    }}
                    className="h-7 px-2.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-strong)] hover:border-[var(--accent)] disabled:opacity-45 text-[11px] font-medium text-[var(--text-primary)] flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-3 h-3 text-[var(--accent)]" />
                    <span>导出 .xsh 文件</span>
                  </button>
                </div>
                <p className="text-[10.5px] text-[var(--text-muted)]">
                  兼容常见 .xsh (INI) 会话格式；为防止明文泄露，.xsh 导出仅包含主机地址、端口、用户名、公钥路径与 KeepAlive 参数，不包含明文密码。
                </p>
              </div>

              {/* 3. Full Config Bundle Export & Cross-Machine Import */}
              <div className="p-3 rounded-[7px] bg-[var(--bg-void)] border border-[var(--border-hairline)] space-y-2.5">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                  <Archive className="w-4 h-4 text-[var(--sig-emerald)] shrink-0" />
                  <span>全量配置备份与跨机迁移 (.arcshell.json)</span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11.5px] text-[var(--text-secondary)]">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bundleIncludeHosts}
                      onChange={(e) => setBundleIncludeHosts(e.target.checked)}
                      className="accent-[var(--accent)]"
                    />
                    <span>主机资产</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bundleIncludeSnippets}
                      onChange={(e) => setBundleIncludeSnippets(e.target.checked)}
                      className="accent-[var(--accent)]"
                    />
                    <span>命令片段</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bundleIncludeSettings}
                      onChange={(e) => setBundleIncludeSettings(e.target.checked)}
                      className="accent-[var(--accent)]"
                    />
                    <span>全局设置</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bundleIncludeKnownHosts}
                      onChange={(e) => setBundleIncludeKnownHosts(e.target.checked)}
                      className="accent-[var(--accent)]"
                    />
                    <span>主机指纹库</span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1.5 text-[11.5px] text-[var(--text-primary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bundleEncrypt}
                      onChange={(e) => setBundleEncrypt(e.target.checked)}
                      className="accent-[var(--sig-amber)]"
                    />
                    <Lock className="w-3.5 h-3.5 text-[var(--sig-amber)]" />
                    <span>使用 AES-256-GCM 口令加密导出 (含全部 SSH 密码与私钥)</span>
                  </label>
                  {bundleEncrypt && (
                    <input
                      type="password"
                      value={bundlePassphrase}
                      onChange={(e) => setBundlePassphrase(e.target.value)}
                      placeholder="输入备份加密口令..."
                      className="flex-1 min-w-[160px] h-7 px-2 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--sig-amber)]/60 text-[11.5px] text-[var(--text-primary)] outline-none"
                    />
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (bundleEncrypt && !bundlePassphrase.trim()) {
                        toast.error("开启口令加密导出时必须输入备份口令");
                        return;
                      }
                      const run = async () => {
                        const raw = await exportConfigBundle({
                          includeSecrets: bundleEncrypt,
                          encryptPassphrase: bundleEncrypt ? bundlePassphrase.trim() : null,
                          includeHosts: bundleIncludeHosts,
                          includeSnippets: bundleIncludeSnippets,
                          includeSettings: bundleIncludeSettings,
                          includeKnownHosts: bundleIncludeKnownHosts,
                        });
                        const fileName = `arcshell-backup-${new Date().toISOString().slice(0, 10)}.arcshell.json`;
                        const saved = await bridge.saveTextWithPicker(fileName, raw, [
                          { name: "ArcShell Backup", extensions: ["json"] },
                        ]);
                        if (saved) toast.success(`已导出配置备份 → ${saved}`);
                      };
                      void run().catch((err) => toast.error(`导出备份失败: ${String(err)}`));
                    }}
                    className="h-7 px-3 rounded-[5px] bg-[var(--sig-emerald)] text-[var(--accent-fg)] font-semibold text-[11.5px] flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>导出全量配置备份</span>
                  </button>
                </div>

                <div className="pt-2.5 border-t border-[var(--border-hairline)] space-y-2">
                  <div className="text-[11.5px] font-medium text-[var(--text-primary)]">
                    从备份文件或旧版 hosts.json 恢复配置
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={importMerge}
                        onChange={(e) => setImportMerge(e.target.checked)}
                        className="accent-[var(--accent)]"
                      />
                      <span>与现有配置合并 (取消勾选则覆盖替换)</span>
                    </label>
                    <input
                      type="password"
                      value={importPassphrase}
                      onChange={(e) => setImportPassphrase(e.target.value)}
                      placeholder="若导入加密备份包请在此输入口令..."
                      className="flex-1 min-w-[180px] h-7 px-2 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[11.5px] text-[var(--text-primary)] outline-none"
                    />
                    <input
                      ref={backupFileInputRef}
                      type="file"
                      accept=".json,application/json"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (!file) return;
                        void file
                          .text()
                          .then((text) =>
                            importConfigBundle(
                              text,
                              importPassphrase.trim() || undefined,
                              importMerge
                            )
                          )
                          .then((res) =>
                            toast.success(
                              `已导入 ${res.hostsImported} 台主机、${res.snippetsImported} 条片段、${res.knownHostsImported} 条指纹${
                                res.settingsUpdated ? " 及全局设置" : ""
                              }`
                            )
                          )
                          .catch((err) => toast.error(`导入备份失败: ${String(err)}`));
                      }}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => backupFileInputRef.current?.click()}
                      className="h-7 px-3 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-strong)] hover:border-[var(--accent)] text-[11.5px] font-medium text-[var(--text-primary)] flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <Upload className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>选择备份文件导入</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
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
                    支持 DeepSeek Harness / WorkBuddy / Claude Code / Claude Desktop / Cursor / Trae / 通义灵码 / Cline 通过 Stdio 或 Streamable HTTP 接入（协议默认 {MCP_SERVER_META.defaultProtocolVersion}，兼容 2024-11-05 ~ 2026-07-28）。
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[10.5px]">
                    <button
                      type="button"
                      onClick={() => void bridge.openUrl(MCP_SERVER_META.referenceUrl)}
                      className="inline-flex items-center gap-0.5 text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      <span>MCP 使用手册</span>
                      <ExternalLink className="w-2.5 h-2.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void bridge.openUrl(MCP_SERVER_META.securityModelUrl)}
                      className="inline-flex items-center gap-0.5 text-[var(--sig-emerald)] hover:underline cursor-pointer"
                    >
                      <span>安全模型白皮书</span>
                      <ExternalLink className="w-2.5 h-2.5" />
                    </button>
                    <span className="text-[var(--text-muted)]">
                      内置 {MCP_PROMPTS.length} 套只读排障剧本（prompts/list）
                    </span>
                  </div>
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

              {/* Security Guardrails & Default Policy (Stage 0) */}
              <div className="p-3 rounded-[7px] bg-[var(--bg-void)] border border-[var(--border-hairline)] space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                    <ShieldCheck className="w-3.5 h-3.5 text-[var(--sig-emerald)]" />
                    <span>AI 操作安全护栏与审批策略（默认执行/写操作需人工确认）</span>
                  </div>
                  <select
                    value={defaultPolicy}
                    onChange={(e) =>
                      void updateMcp({ defaultPolicy: e.target.value as McpDefaultPolicy })
                    }
                    className="h-7 px-2 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[11px] text-[var(--text-primary)] outline-none"
                    title="未单独配置策略的主机默认执行与写入模式"
                  >
                    <option value="ask">默认：执行/写操作每次询问（推荐）</option>
                    <option value="readonly">默认：全局只读（禁止执行与写入）</option>
                    <option value="allow">默认：允许非高危操作（高危/prod 仍询问）</option>
                  </select>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
                  <label className="flex items-center gap-2 text-[var(--text-secondary)] p-1.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={mcpCfg.allowExec}
                      onChange={(e) => void updateMcp({ allowExec: e.target.checked })}
                      className="accent-[var(--accent)]"
                    />
                    <span>允许 AI 执行命令与脚本（受审批策略约束）</span>
                  </label>
                  <label className="flex items-center gap-2 text-[var(--text-secondary)] p-1.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={mcpCfg.allowSftpWrite}
                      onChange={(e) => void updateMcp({ allowSftpWrite: e.target.checked })}
                      className="accent-[var(--accent)]"
                    />
                    <span>允许 AI 上传与修改远程文件（受审批策略约束）</span>
                  </label>
                  <label className="flex items-center gap-2 text-[var(--text-secondary)] p-1.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={requireApprovalForHighRisk}
                      onChange={(e) =>
                        void updateMcp({ requireApprovalForHighRisk: e.target.checked })
                      }
                      className="accent-[var(--accent)]"
                    />
                    <span>高危命令与 prod 生产主机强制人工审批</span>
                  </label>
                  <label className="flex items-center gap-2 text-[var(--text-secondary)] p-1.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={redactOutputSecrets}
                      onChange={(e) => void updateMcp({ redactOutputSecrets: e.target.checked })}
                      className="accent-[var(--accent)]"
                    />
                    <span>返回给 AI 的命令/文件输出自动脱敏凭据</span>
                  </label>
                  <label className="flex items-center gap-2 text-[var(--text-secondary)] p-1.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allowAdhocConnect}
                      onChange={(e) => void updateMcp({ allowAdhocConnect: e.target.checked })}
                      className="accent-[var(--accent)]"
                    />
                    <span>允许 AI 临时直连未保存主机（默认关闭更安全）</span>
                  </label>
                  <label className="flex items-center gap-2 text-[var(--text-secondary)] p-1.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={mcpCfg.autoTrustKnownHosts}
                      onChange={(e) => void updateMcp({ autoTrustKnownHosts: e.target.checked })}
                      className="accent-[var(--accent)]"
                    />
                    <span>无头模式自动信任新指纹（仅首次）</span>
                  </label>
                </div>

                {/* Per-Host Access Policy Matrix */}
                {hosts.length > 0 && (
                  <div className="pt-2 border-t border-[var(--border-hairline)] space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium text-[var(--text-primary)]">
                        按主机细粒度授权（{hosts.length} 台已保存主机）
                      </span>
                      <span className="text-[10.5px] text-[var(--text-muted)]">
                        含 prod/生产 标签的主机变更始终强制询问
                      </span>
                    </div>
                    <div className="max-h-[135px] overflow-y-auto divide-y divide-[var(--border-hairline)] rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
                      {hosts.map((h) => {
                        const mode: McpHostAccessMode = hostPolicies[h.id] ?? "inherit";
                        return (
                          <div
                            key={h.id}
                            className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                          >
                            <div className="min-w-0 flex items-center gap-1.5">
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: h.colorTag }}
                              />
                              <span className="font-medium text-[var(--text-primary)] truncate">
                                {h.name}
                              </span>
                              <span className="font-mono-code text-[10px] text-[var(--text-muted)] truncate">
                                {h.username}@{h.host}
                              </span>
                              {h.group && (
                                <span className="px-1 rounded bg-[var(--bg-elevated)] text-[9.5px] text-[var(--text-secondary)] shrink-0">
                                  {h.group}
                                </span>
                              )}
                            </div>
                            <select
                              value={mode}
                              onChange={(e) =>
                                void handleHostPolicyChange(
                                  h.id,
                                  e.target.value as McpHostAccessMode
                                )
                              }
                              className="h-6 px-1.5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[10.5px] text-[var(--text-primary)] outline-none shrink-0"
                            >
                              <option value="inherit">继承默认</option>
                              <option value="ask">每次询问</option>
                              <option value="readonly">仅只读</option>
                              <option value="allow">允许非高危</option>
                              <option value="deny">禁止访问</option>
                            </select>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Remembered Safe Approval Patterns */}
                {approvedPatterns.length > 0 && (
                  <div className="pt-2 border-t border-[var(--border-hairline)] space-y-1.5">
                    <div className="text-[11px] font-medium text-[var(--text-primary)]">
                      已记住的自动批准规则（{approvedPatterns.length}）
                    </div>
                    <div className="max-h-[95px] overflow-y-auto space-y-1">
                      {approvedPatterns.map((p) => {
                        const targetHost = p.hostId
                          ? hosts.find((h) => h.id === p.hostId)?.name || p.hostId
                          : "全部非生产主机";
                        return (
                          <div
                            key={p.id}
                            className="px-2 py-1 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] flex items-center justify-between gap-2 text-[10.5px] font-mono-code"
                          >
                            <span className="truncate text-[var(--text-primary)]">
                              <span className="text-[var(--accent)]">{p.tool}</span> ·{" "}
                              {p.commandPrefix}{" "}
                              <span className="text-[var(--text-muted)]">({targetHost})</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => void removeMcpApprovedPattern(p.id)}
                              className="p-0.5 text-[var(--text-muted)] hover:text-[var(--sig-crimson)] cursor-pointer shrink-0"
                              title="撤销该规则"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* One-click Client JSON Config */}
              <div className="rounded-[7px] border border-[var(--border-hairline)] bg-[var(--bg-void)] overflow-hidden">
                <div className="px-3 py-1.5 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <Terminal className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span className="font-medium text-[var(--text-primary)]">一键接入配置</span>
                    <select
                      value={clientPreset}
                      onChange={(e) => {
                        const nextId = e.target.value as McpClientPresetId;
                        setClientPreset(nextId);
                        const meta = MCP_CLIENT_PRESETS.find((x) => x.id === nextId);
                        if (meta) setClientMode(meta.recommendedTransport);
                      }}
                      className="h-6 px-1.5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[10.5px] text-[var(--text-primary)] outline-none"
                    >
                      {MCP_CLIENT_PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                    <div className="flex items-center gap-0.5 p-0.5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)]">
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
                      void bridge.copyText(clientConfigSnippet);
                      toast.success(`已复制 ${activePresetMeta.label} MCP 配置`);
                    }}
                    className="h-6 px-2 rounded bg-[var(--accent-soft)] text-[var(--accent)] text-[10.5px] font-medium flex items-center gap-1 cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                    <span>{activePresetMeta.format === "yaml" ? "复制 YAML" : "复制 JSON"}</span>
                  </button>
                </div>
                <div className="px-3 pt-1.5 text-[10px] text-[var(--text-muted)]">
                  目标位置：{activePresetMeta.configHint}
                </div>
                <pre className="p-2.5 text-[10.5px] font-mono-code text-[var(--text-primary)] overflow-x-auto leading-relaxed">
                  {clientConfigSnippet}
                </pre>
              </div>

              {/* Human-Readable Tool Catalog + Persistent Hash-Chained Audit Log */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                <div className="rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-void)] p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-1 text-[11px]">
                    <span className="font-medium text-[var(--text-primary)]">
                      MCP 工具目录 ({MCP_TOOL_CATALOG.length})
                    </span>
                    <span className="text-[10px] text-[var(--text-muted)]">
                      只读自动放行 · 写操作需审批
                    </span>
                  </div>
                  <div className="max-h-[185px] overflow-y-auto space-y-1.5 pr-1">
                    {MCP_TOOL_CATALOG.map((item) => {
                      const riskClass =
                        item.risk === "high" || item.risk === "critical"
                          ? "bg-[var(--sig-amber)]/15 text-[var(--sig-amber)]"
                          : item.risk === "medium"
                          ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                          : "bg-[var(--sig-emerald)]/15 text-[var(--sig-emerald)]";
                      const riskText =
                        item.risk === "critical"
                          ? "严重"
                          : item.risk === "high"
                          ? "高风险"
                          : item.risk === "medium"
                          ? "中风险"
                          : "低风险";
                      return (
                        <div
                          key={item.name}
                          className="p-1.5 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] space-y-0.5 text-[10.5px]"
                        >
                          <div className="flex items-center justify-between gap-1">
                            <div className="flex items-center gap-1 min-w-0">
                              <span className="font-semibold text-[var(--text-primary)] truncate">
                                {locale === "zh-CN" || locale === "zh-TW" ? item.title.zh : item.title.en}
                              </span>
                              <code className="font-mono-code text-[9.5px] text-[var(--accent)] shrink-0">
                                {item.name}
                              </code>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <span
                                className={`px-1 rounded text-[9px] font-medium ${
                                  item.annotations.readOnlyHint
                                    ? "bg-[var(--sig-emerald)]/15 text-[var(--sig-emerald)]"
                                    : item.annotations.destructiveHint
                                    ? "bg-[var(--sig-amber)]/15 text-[var(--sig-amber)]"
                                    : "bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
                                }`}
                              >
                                {item.annotations.readOnlyHint
                                  ? "只读"
                                  : item.annotations.destructiveHint
                                  ? "写/变更"
                                  : "会话"}
                              </span>
                              <span className={`px-1 rounded text-[9px] font-medium ${riskClass}`}>
                                {riskText}
                              </span>
                              <button
                                type="button"
                                onClick={() => void bridge.openUrl(item.docsUrl)}
                                className="text-[var(--text-muted)] hover:text-[var(--accent)] cursor-pointer"
                                title={`查看 ${item.name} 详细文档`}
                              >
                                <ExternalLink className="w-2.5 h-2.5" />
                              </button>
                            </div>
                          </div>
                          <div className="text-[10px] text-[var(--text-muted)] leading-snug">
                            {locale === "zh-CN" || locale === "zh-TW" ? item.summary.zh : item.summary.en}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-void)] p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-1 text-[11px]">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-medium text-[var(--text-primary)] truncate">
                        防篡改审计 ({mcpAuditLogs.length})
                      </span>
                      <span
                        className={`px-1 py-0.5 rounded text-[9.5px] font-mono-code shrink-0 ${
                          mcpStatus?.auditChainValid === false
                            ? "bg-[var(--sig-crimson)]/15 text-[var(--sig-crimson)]"
                            : "bg-[var(--sig-emerald)]/15 text-[var(--sig-emerald)]"
                        }`}
                        title="mcp_audit.jsonl SHA-256 哈希链完整性校验"
                      >
                        {mcpStatus?.auditChainValid === false ? "链异常" : "SHA-256完好"}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={verifyingChain}
                        onClick={() => void handleVerifyAuditChain()}
                        className="text-[var(--sig-emerald)] hover:underline disabled:opacity-50 cursor-pointer"
                      >
                        {verifyingChain ? "校验中..." : "验证审计链"}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleExportAuditCsv()}
                        className="text-[var(--accent)] hover:underline cursor-pointer"
                      >
                        导出CSV
                      </button>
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
                  <div className="max-h-[185px] overflow-y-auto space-y-1 text-[10px]">
                    {mcpAuditLogs.length === 0 ? (
                      <div className="py-6 text-center font-mono-code text-[var(--text-muted)]">
                        暂无外部 AI 工具调用记录（持久化于 mcp_audit.jsonl）
                      </div>
                    ) : (
                      [...mcpAuditLogs].reverse().map((a) => {
                        const toolMeta = getMcpToolMeta(a.tool);
                        const humanLine = formatAuditHumanSummary(
                          a.tool,
                          a.hostLabel || "",
                          a.summary,
                          "zh"
                        );
                        return (
                          <div
                            key={a.id}
                            className="p-1.5 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] space-y-0.5"
                          >
                            <div className="flex items-center justify-between gap-1">
                              <div className="flex items-center gap-1 min-w-0">
                                <span className="font-semibold text-[var(--text-primary)] truncate">
                                  {toolMeta ? (locale === "zh-CN" || locale === "zh-TW" ? toolMeta.title.zh : toolMeta.title.en) : a.tool}
                                </span>
                                <code className="font-mono-code text-[9.5px] text-[var(--accent)] shrink-0">
                                  {a.tool}
                                </code>
                                {a.decision && (
                                  <span
                                    className={`px-1 rounded text-[9px] font-mono-code shrink-0 ${
                                      a.decision === "denied" || a.decision === "ask_timeout"
                                        ? "bg-[var(--sig-crimson)]/15 text-[var(--sig-crimson)]"
                                        : a.decision === "approved"
                                        ? "bg-[var(--sig-amber)]/15 text-[var(--sig-amber)]"
                                        : "bg-[var(--sig-emerald)]/15 text-[var(--sig-emerald)]"
                                    }`}
                                  >
                                    {a.decision}
                                  </span>
                                )}
                              </div>
                              <span
                                className={`flex items-center gap-0.5 font-mono-code shrink-0 ${
                                  a.ok ? "text-[var(--sig-emerald)]" : "text-[var(--sig-crimson)]"
                                }`}
                              >
                                {a.ok && <Check className="w-2.5 h-2.5" />}
                                {a.ok ? `${a.durationMs}ms` : "ERR"}
                              </span>
                            </div>
                            <div className="text-[10.5px] text-[var(--text-secondary)] truncate">
                              {humanLine}
                            </div>
                            {(a.clientName || a.hostLabel) && (
                              <div className="text-[9.5px] font-mono-code text-[var(--text-muted)] truncate">
                                {a.clientName || "mcp"} → {a.hostLabel || "local"}
                              </div>
                            )}
                            {a.error && (
                              <div className="font-mono-code text-[var(--sig-crimson)] truncate">
                                {a.error}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === "sync" && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-[8px] bg-[var(--bg-void)] border border-[var(--border-hairline)] space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    <Cloud className="w-4 h-4 text-[var(--accent)]" />
                    <span>端到端零知识加密云同步 (WebDAV / 自托管)</span>
                  </div>
                  <span className="px-2 py-0.5 rounded bg-[var(--sig-emerald)]/15 text-[var(--sig-emerald)] text-[10.5px] font-medium flex items-center gap-1">
                    <ShieldCheck className="w-3 h-3" />
                    Argon2id + AES-256-GCM (pwenc:v2)
                  </span>
                </div>
                <p className="text-[11.5px] text-[var(--text-secondary)] leading-relaxed">
                  跨 Windows / macOS / Linux / HarmonyOS 全端安全同步主机库、加密凭据、命令片段与工作区配置。所有数据均在本地使用您的专属同步口令端到端加密后再上传，云端网盘永远无法看到任何明文 IP、密码或私钥。
                </p>
                {settings.cloudSync?.lastSyncAt && (
                  <div className="text-[11px] font-mono-code text-[var(--text-muted)] pt-1 border-t border-[var(--border-hairline)]/60 flex items-center gap-3 flex-wrap">
                    <span>
                      上次同步：{formatDateShort(settings.cloudSync.lastSyncAt)}
                    </span>
                    <span>
                      方向：{settings.cloudSync.lastSyncDirection === "push" ? "推送至云端" : "从云端拉取"}
                    </span>
                    <span>版本：Rev #{settings.cloudSync.lastRevision ?? 0}</span>
                  </div>
                )}
              </div>

              <div className="p-3.5 rounded-[8px] bg-[var(--bg-void)] border border-[var(--border-hairline)] space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                      云存储预设 (WebDAV 提供商)
                    </label>
                    <select
                      value={syncProvider}
                      onChange={(e) => {
                        const id = e.target.value;
                        setSyncProvider(id);
                        const preset = CLOUD_SYNC_PRESETS.find((p) => p.id === id);
                        if (preset && preset.endpointUrl && !syncEndpoint.trim()) {
                          setSyncEndpoint(preset.endpointUrl);
                        }
                      }}
                      className="w-full h-8 px-2 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-primary)] outline-none"
                    >
                      {CLOUD_SYNC_PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                      远端密库文件名
                    </label>
                    <input
                      type="text"
                      value={syncRemoteFile}
                      onChange={(e) => setSyncRemoteFile(e.target.value)}
                      placeholder="arcshell-vault-e2ee.json"
                      className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] font-mono-code text-[12px] text-[var(--text-primary)] outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    WebDAV 目录地址 / 完整端点 URL *
                  </label>
                  <input
                    type="text"
                    value={syncEndpoint}
                    onChange={(e) => setSyncEndpoint(e.target.value)}
                    placeholder="https://dav.jianguoyun.com/dav/ArcShell"
                    className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] focus:border-[var(--accent)] font-mono-code text-[12px] text-[var(--text-primary)] outline-none"
                  />
                  <p className="text-[10.5px] text-[var(--text-muted)] mt-1">
                    {CLOUD_SYNC_PRESETS.find((p) => p.id === syncProvider)?.hint}
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                      WebDAV 账号（Bearer Token 模式请留空）
                    </label>
                    <input
                      type="text"
                      value={syncUsername}
                      onChange={(e) => setSyncUsername(e.target.value)}
                      placeholder="user@example.com"
                      className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] font-mono-code text-[12px] text-[var(--text-primary)] outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                      WebDAV 应用密码 / Token{" "}
                      {settings.cloudSync?.hasPassword ? "(已加密保存)" : ""}
                    </label>
                    <input
                      type="password"
                      value={syncPasswordInput}
                      onChange={(e) => setSyncPasswordInput(e.target.value)}
                      placeholder={
                        settings.cloudSync?.hasPassword
                          ? "已入密库（留空保持不变）"
                          : "输入应用密码或 Bearer Token"
                      }
                      className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] font-mono-code text-[12px] text-[var(--text-primary)] outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    端到端加密同步主口令 (E2EE Passphrase，至少 6 位，多端需保持一致){" "}
                    {settings.cloudSync?.hasPassphrase ? "(已加密保存)" : ""}
                  </label>
                  <input
                    type="password"
                    value={syncPassphraseInput}
                    onChange={(e) => setSyncPassphraseInput(e.target.value)}
                    placeholder={
                      settings.cloudSync?.hasPassphrase
                        ? "已入钥匙串密库（留空保持不变）"
                        : "用于本地 Argon2id + AES-256-GCM 加解密的专属口令"
                    }
                    className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] focus:border-[var(--sig-emerald)] font-mono-code text-[12px] text-[var(--text-primary)] outline-none"
                  />
                </div>

                <div className="flex items-center gap-5 flex-wrap text-[11.5px] text-[var(--text-secondary)]">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={syncSecrets}
                      onChange={(e) => setSyncSecrets(e.target.checked)}
                      className="accent-[var(--accent)]"
                    />
                    <span>同步主机密码、私钥与 TOTP（经 E2EE 口令二次加密）</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={syncSettingsFlag}
                      onChange={(e) => setSyncSettingsFlag(e.target.checked)}
                      className="accent-[var(--accent)]"
                    />
                    <span>同步界面偏好、工作区与书签</span>
                  </label>
                </div>

                <div className="flex items-center gap-2 flex-wrap pt-1 border-t border-[var(--border-hairline)]">
                  <button
                    type="button"
                    disabled={syncBusy !== null}
                    onClick={async () => {
                      setSyncBusy("save");
                      try {
                        await handlePersistCloudSync(false);
                      } finally {
                        setSyncBusy(null);
                      }
                    }}
                    className="h-8 px-3 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] text-[12px] text-[var(--text-primary)] cursor-pointer disabled:opacity-50"
                  >
                    保存配置
                  </button>
                  <button
                    type="button"
                    disabled={syncBusy !== null}
                    onClick={() => void handleCloudSyncAction("test")}
                    className="h-8 px-3 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[12px] text-[var(--accent)] flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncBusy === "test" ? "animate-spin" : ""}`} />
                    <span>测试连接</span>
                  </button>
                  <button
                    type="button"
                    disabled={syncBusy !== null}
                    onClick={() => void handleCloudSyncAction("push")}
                    className="h-8 px-3.5 rounded-[5px] bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer hover:brightness-110 disabled:opacity-50"
                  >
                    <CloudUpload className="w-3.5 h-3.5" />
                    <span>{syncBusy === "push" ? "加密推送中..." : "加密推送至云端"}</span>
                  </button>
                  <button
                    type="button"
                    disabled={syncBusy !== null}
                    onClick={() => void handleCloudSyncAction("pull", true)}
                    className="h-8 px-3.5 rounded-[5px] bg-[var(--sig-emerald)]/15 border border-[var(--sig-emerald)]/45 text-[var(--sig-emerald)] text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer hover:brightness-110 disabled:opacity-50"
                  >
                    <CloudDownload className="w-3.5 h-3.5" />
                    <span>{syncBusy === "pull" ? "解密拉取中..." : "从云端拉取并合并"}</span>
                  </button>
                </div>

                {syncLastMsg && (
                  <div className="px-2.5 py-2 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[11px] font-mono-code text-[var(--text-secondary)]">
                    {syncLastMsg}
                  </div>
                )}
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
