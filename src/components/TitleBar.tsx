import React, { useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Bell,
  ChevronDown,
  CopyPlus,
  Cpu,
  Edit3,
  ExternalLink,
  FileCode2,
  Info,
  Keyboard,
  Minus,
  PanelLeft,
  Plus,
  Radio,
  RotateCw,
  Search,
  Settings,
  Sparkles,
  Square,
  SunMoon,
  Terminal,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { bridge, isOhosRuntime, isTauriRuntime } from "../lib/bridge";
import { useI18n } from "../lib/i18n";
import { getUiThemeLabel } from "../lib/themes";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import type { LocalShellOption } from "../types";

interface TitleBarProps {
  compactLayout?: boolean;
  drawerOpen?: boolean;
  onToggleDrawer?: () => void;
}

export const TitleBar: React.FC<TitleBarProps> = ({
  compactLayout = false,
  drawerOpen = false,
  onToggleDrawer,
}) => {
  const {
    tabs,
    activeTabId,
    setActiveTab,
    closeTab,
    duplicateTab,
    renameTab,
    closeOtherTabs,
    closeTabsToRight,
    closeAllTabs,
    reconnectPane,
    toggleBroadcastMode,
    openDemoSession,
    openLocalSession,
    openSftpTab,
    openSftpWindow,
    exportSshConfig,
    openHostModal,
    setCommandPaletteOpen,
    setSettingsOpen,
    setShortcutsOpen,
    setAboutOpen,
    cycleUiTheme,
    settings,
    hosts,
  } = useAppStore(
    useShallow((s) => ({
      tabs: s.tabs,
      activeTabId: s.activeTabId,
      setActiveTab: s.setActiveTab,
      closeTab: s.closeTab,
      duplicateTab: s.duplicateTab,
      renameTab: s.renameTab,
      closeOtherTabs: s.closeOtherTabs,
      closeTabsToRight: s.closeTabsToRight,
      closeAllTabs: s.closeAllTabs,
      reconnectPane: s.reconnectPane,
      toggleBroadcastMode: s.toggleBroadcastMode,
      openDemoSession: s.openDemoSession,
      openLocalSession: s.openLocalSession,
      openSftpTab: s.openSftpTab,
      openSftpWindow: s.openSftpWindow,
      exportSshConfig: s.exportSshConfig,
      openHostModal: s.openHostModal,
      setCommandPaletteOpen: s.setCommandPaletteOpen,
      setSettingsOpen: s.setSettingsOpen,
      setShortcutsOpen: s.setShortcutsOpen,
      setAboutOpen: s.setAboutOpen,
      cycleUiTheme: s.cycleUiTheme,
      settings: s.settings,
      hosts: s.hosts,
    }))
  );

  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; tabId: string } | null>(null);
  const [shellMenuOpen, setShellMenuOpen] = useState(false);
  const [localShells, setLocalShells] = useState<LocalShellOption[]>([]);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const { locale, t } = useI18n();
  const [licenseBadge, setLicenseBadge] = useState<{ tag: string | null; paid: boolean }>({
    tag: null,
    paid: false,
  });
  const cancelRenameRef = useRef(false);
  const commercialPromptShownRef = useRef(false);
  const isMac =
    typeof navigator !== "undefined" &&
    /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

  useEffect(() => {
    const applyStatus = (st: { state: string; commercialAllowed: boolean; edition: string }) => {
      if (st.state === "active" && st.commercialAllowed) {
        const tag =
          st.edition === "enterprise" ? "ENT" : st.edition === "team" ? "TEAM" : "PRO";
        setLicenseBadge({ tag, paid: true });
      } else {
        setLicenseBadge({ tag: null, paid: false });
      }
    };
    void bridge.getLicenseStatus().then(applyStatus).catch(() => {});
    let disposed = false;
    let unsub: (() => void) | undefined;
    void bridge.subscribeLicenseUpdated(applyStatus).then((fn) => {
      if (disposed) fn();
      else unsub = fn;
    });
    if (isTauriRuntime()) {
      void bridge
        .listAvailableLocalShells()
        .then((opts) => {
          if (!disposed) setLocalShells(opts.filter((o) => o.available));
        })
        .catch(() => {});
    }
    return () => {
      disposed = true;
      unsub?.();
    };
  }, []);

  useEffect(() => {
    if (commercialPromptShownRef.current || licenseBadge.paid || hosts.length <= 20) return;
    const key = "arcshell_commercial_20hosts_hint_v1";
    try {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, "1");
    } catch {
      // ignore
    }
    commercialPromptShownRef.current = true;
    toast.info(
      `已管理 ${hosts.length} 台服务器：如用于公司/企业或商业项目，请购买商业授权（关于 → 商业授权激活）`,
      {
        duration: 8000,
        action: {
          label: "了解商业授权",
          onClick: () => setAboutOpen(true, { expandLicense: true }),
        },
      }
    );
  }, [hosts.length, licenseBadge.paid, setAboutOpen]);

  useEffect(() => {
    if (!tabMenu && !shellMenuOpen) return;
    const close = () => {
      setTabMenu(null);
      setShellMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [tabMenu, shellMenuOpen]);

  const menuTab = tabMenu ? tabs.find((t) => t.id === tabMenu.tabId) : undefined;
  const menuTabIndex = tabMenu ? tabs.findIndex((t) => t.id === tabMenu.tabId) : -1;

  const isMacDesktop = isMac && isTauriRuntime();

  return (
    <header
      data-tauri-drag-region
      className={`h-[38px] shrink-0 flex items-center bg-[var(--bg-surface)] border-b border-[var(--border-hairline)] shadow-[var(--shadow-xs)] select-none ${
        isMacDesktop ? "pl-[76px]" : ""
      }`}
    >
      {/* Compact viewport sidebar drawer toggle */}
      {compactLayout && onToggleDrawer && (
        <button
          type="button"
          onClick={onToggleDrawer}
          data-testid="compact-drawer-toggle"
          aria-expanded={drawerOpen}
          className={`h-full px-2.5 flex items-center border-r border-[var(--border-hairline)] transition-colors cursor-pointer shrink-0 ${
            drawerOpen
              ? "bg-[var(--accent-soft)] text-[var(--accent)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
          }`}
          title="展开 / 收起左侧边栏"
        >
          <PanelLeft className="w-4 h-4" />
        </button>
      )}

      {/* Brand mark */}
      <div
        data-tauri-drag-region
        className="flex items-center gap-2 pl-3 pr-2.5 h-full border-r border-[var(--border-hairline)] shrink-0"
      >
        <svg className="w-5 h-5 shrink-0" viewBox="0 0 64 64" fill="none">
          <rect
            x="4"
            y="4"
            width="56"
            height="56"
            rx="14"
            fill="#0B0E14"
            stroke="#2E3B52"
            strokeWidth="2.5"
          />
          <path
            d="M22 15A18 18 0 0 1 50 32"
            stroke="#38BDF8"
            strokeOpacity="0.4"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          <path
            d="M18 23L29 32L18 41"
            stroke="#38BDF8"
            strokeWidth="4.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M33 41H46" stroke="#E6EDF7" strokeWidth="4.5" strokeLinecap="round" />
          <circle cx="46" cy="20" r="3.5" fill="#10B981" />
        </svg>
        <span className="text-[12.5px] font-semibold tracking-tight text-[var(--text-primary)]">
          ArcShell
        </span>
        <button
          type="button"
          onClick={() => setAboutOpen(true, { expandLicense: true })}
          title={
            licenseBadge.paid
              ? "已激活商业授权（点击查看授权详情）"
              : "个人非商业免费版 — 企业或商业用途须购买商业授权（点击激活）"
          }
          className={`px-1.5 py-0.5 rounded text-[9.5px] font-semibold leading-none border cursor-pointer transition-colors ${
            licenseBadge.paid
              ? "bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)]"
              : "bg-[var(--bg-elevated)] border-[var(--border-hairline)] text-[var(--text-muted)] hover:border-[var(--sig-amber)]/50 hover:text-[var(--sig-amber)]"
          }`}
        >
          {licenseBadge.paid && licenseBadge.tag ? licenseBadge.tag : t("license.noncommercial")}
        </button>
      </div>

      {/* Quick Connect Command Trigger */}
      <button
        type="button"
        onClick={() => setCommandPaletteOpen(true)}
        className="mx-2 h-[24px] px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] flex items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors shrink-0 cursor-pointer"
        title={`快速连接 / 命令面板 (${isMac ? "⌘K" : "Ctrl+K"})`}
      >
        <Search className="w-3 h-3 text-[var(--accent)]" />
        <span className="hidden sm:inline">{t("title.quickSearch")}</span>
        <kbd className="ml-1 px-1 py-0.5 rounded text-[10px] font-mono-code bg-[var(--bg-elevated)] text-[var(--text-muted)] border border-[var(--border-hairline)]">
          {isMac ? "⌘K" : "Ctrl+K"}
        </kbd>
      </button>

      {/* Session Tab Strip */}
      <div
        data-tauri-drag-region
        className="flex-1 flex items-end h-full overflow-x-auto overflow-y-hidden gap-0.5 pt-1 pr-2 min-w-0"
      >
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          const isRenaming = renamingTabId === tab.id;
          return (
            <div
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setTabMenu({ x: e.clientX, y: e.clientY, tabId: tab.id });
              }}
              className={`group relative h-[32px] max-w-[200px] min-w-[110px] px-2.5 rounded-t-[6px] flex items-center gap-1.5 text-[12px] cursor-pointer border-t border-x transition-colors shrink-0 ${
                active
                  ? "bg-[var(--bg-void)] border-[var(--border-hairline)] text-[var(--text-primary)] font-medium"
                  : "bg-transparent border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
              }`}
            >
              {active && (
                <span
                  className="absolute top-0 left-2 right-2 h-[2px] rounded-full"
                  style={{ backgroundColor: tab.colorTag }}
                />
              )}
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: tab.colorTag }}
              />
              {isRenaming ? (
                <input
                  autoFocus
                  type="text"
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === "Enter") {
                      cancelRenameRef.current = false;
                      renameTab(tab.id, renameValue);
                      setRenamingTabId(null);
                    } else if (e.key === "Escape") {
                      cancelRenameRef.current = true;
                      setRenamingTabId(null);
                    }
                  }}
                  onBlur={() => {
                    if (cancelRenameRef.current) {
                      cancelRenameRef.current = false;
                      return;
                    }
                    renameTab(tab.id, renameValue);
                    setRenamingTabId(null);
                  }}
                  className="flex-1 min-w-0 h-5 px-1 rounded bg-[var(--bg-surface)] border border-[var(--accent)] text-[11.5px] text-[var(--text-primary)] outline-none"
                />
              ) : (
                <span className="truncate flex-1">{tab.title}</span>
              )}
              {tab.viewMode === "sftp" && (
                <span className="px-1 rounded text-[9px] font-mono-code bg-[var(--accent-soft)] text-[var(--accent)] font-semibold">
                  SFTP
                </span>
              )}
              {tab.viewMode !== "sftp" && tab.protocol === "telnet" && (
                <span className="px-1 rounded text-[9px] font-mono-code bg-[var(--sig-amber)]/15 text-[var(--sig-amber)]">
                  TEL
                </span>
              )}
              {tab.viewMode !== "sftp" && tab.protocol === "serial" && (
                <span className="px-1 rounded text-[9px] font-mono-code bg-[var(--sig-violet)]/15 text-[var(--sig-violet)]">
                  SER
                </span>
              )}
              {tab.hasBell && !active && (
                <span
                  className="text-[var(--sig-amber)] animate-bounce shrink-0"
                  title="后台终端收到响铃 (BEL)"
                >
                  <Bell className="w-3 h-3 fill-current" />
                </span>
              )}
              {tab.broadcastMode && (
                <span
                  className="px-1 rounded text-[9px] font-mono-code bg-[var(--sig-amber)]/20 text-[var(--sig-amber)]"
                  title="多窗格广播输入已开启"
                >
                  ALL
                </span>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void closeTab(tab.id);
                }}
                className="opacity-60 group-hover:opacity-100 hover:bg-[var(--bg-hover)] rounded p-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                title="关闭标签页"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          );
        })}
      </div>

      {/* Pinned New Session Action Strip (never scrolled out by many tabs) */}
      <div className="flex items-center gap-1 px-1.5 h-full shrink-0">
          <button
            type="button"
            onClick={() => openHostModal(null)}
            className="h-[24px] px-2 rounded-[5px] text-[11px] flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors cursor-pointer whitespace-nowrap shrink-0"
            title="新建 SSH / Telnet 主机连接 (Alt+N)"
          >
            <Plus className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span className="hidden xl:inline">新建主机</span>
          </button>
          {!isOhosRuntime() && (
            <div className="relative flex items-center shrink-0">
              <button
                type="button"
                onClick={() => openLocalSession()}
                className="h-[24px] pl-2 pr-1.5 rounded-l-[5px] text-[11px] flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors cursor-pointer whitespace-nowrap"
                title="打开默认本地终端 (PowerShell / Bash)"
              >
                <Terminal className="w-3 h-3 shrink-0" />
                <span className="hidden xl:inline">{t("nav.localTerminal")}</span>
              </button>
              {localShells.length > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShellMenuOpen((o) => !o);
                  }}
                  className="h-[24px] px-1 rounded-r-[5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors cursor-pointer"
                  title="选择本地终端 Shell 配置 (PowerShell / CMD / WSL / Git Bash)"
                >
                  <ChevronDown className="w-3 h-3" />
                </button>
              )}
              {shellMenuOpen && localShells.length > 0 && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="fixed top-[40px] z-50 w-[210px] py-1 rounded-[7px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] shadow-[var(--shadow-popover)] text-[11.5px]"
                >
                  {localShells.map((sh) => (
                    <button
                      key={sh.id}
                      type="button"
                      onClick={() => {
                        setShellMenuOpen(false);
                        openLocalSession(sh.id, sh.label);
                      }}
                      className="w-full px-3 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
                    >
                      <Terminal className="w-3 h-3 text-[var(--accent)] shrink-0" />
                      <span className="truncate">{sh.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <button
            type="button"
            onClick={() => openDemoSession()}
            className="h-[24px] px-2 rounded-[5px] text-[11px] flex items-center gap-1 bg-[var(--sig-emerald)]/12 text-[var(--sig-emerald)] hover:bg-[var(--sig-emerald)]/22 border border-[var(--sig-emerald)]/30 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            title="一键启动交互式演示服务器 (终端 + SFTP + 监控)"
          >
            <Sparkles className="w-3 h-3 shrink-0" />
            <span>Demo</span>
          </button>
          <button
            type="button"
            onClick={() => openSftpTab()}
            className="h-[24px] px-2 rounded-[5px] text-[11px] flex items-center gap-1 bg-[var(--accent-soft)] text-[var(--accent)] hover:brightness-110 border border-[var(--accent)]/30 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            title="打开 SFTP 双栏文件传输工作区 (Alt+F)"
          >
            <ArrowLeftRight className="w-3 h-3 shrink-0" />
            <span className="hidden lg:inline">SFTP 双栏</span>
          </button>
      </div>

      {/* Right utilities + Window controls */}
      <div className="flex items-center h-full shrink-0 border-l border-[var(--border-hairline)]">
        <button
          type="button"
          onClick={() => setShortcutsOpen(true)}
          className="h-full px-2.5 flex items-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors cursor-pointer"
          title={`${t("nav.shortcuts")} (${isMac ? "⌘/" : "Ctrl+/"})`}
        >
          <Keyboard className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void cycleUiTheme()}
          className="h-full px-2.5 flex items-center gap-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors cursor-pointer"
          title={t("title.switchTheme", { theme: getUiThemeLabel(settings.theme, locale) })}
        >
          <SunMoon className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setAboutOpen(true)}
          className="h-full px-2.5 flex items-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors cursor-pointer"
          title={t("nav.about")}
        >
          <Info className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          className="h-full px-2.5 flex items-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors cursor-pointer"
          title={t("nav.settings")}
        >
          <Settings className="w-3.5 h-3.5" />
        </button>

        {/* Native window chrome controls (Windows/Linux Tauri only; macOS uses native overlay traffic lights, HarmonyOS uses system chrome) */}
        {isTauriRuntime() && !isMac && (
          <div
            data-testid="tauri-window-controls"
            className="flex items-center h-full border-l border-[var(--border-hairline)]"
          >
            <button
              type="button"
              onClick={() => void bridge.minimizeWindow()}
              className="h-full w-10 flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              title="最小化"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void bridge.toggleMaximizeWindow()}
              className="h-full w-10 flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              title="最大化 / 还原"
            >
              <Square className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => void bridge.closeWindow()}
              className="h-full w-10 flex items-center justify-center text-[var(--text-secondary)] hover:bg-[#EF4444] hover:text-white transition-colors cursor-pointer"
              title="关闭"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Tab Right-Click Context Menu */}
      {tabMenu && menuTab && (
        <div
          style={{
            left: Math.min(tabMenu.x, window.innerWidth - 215),
            top: Math.min(tabMenu.y, window.innerHeight - 295),
          }}
          className="fixed z-50 w-[205px] py-1 rounded-[7px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] shadow-[var(--shadow-popover)] text-[12px]"
        >
          {menuTab.viewMode !== "sftp" &&
            menuTab.kind !== "local" &&
            menuTab.protocol !== "telnet" &&
            menuTab.protocol !== "serial" && (
            <>
              <button
                type="button"
                onClick={() => openSftpTab(menuTab.primarySessionId)}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--accent)] cursor-pointer text-left"
              >
                <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" />
                <span>打开 SFTP 双栏传输</span>
              </button>
              <button
                type="button"
                onClick={() => void openSftpWindow(menuTab.primarySessionId)}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
              >
                <ExternalLink className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span>在独立窗口打开 SFTP</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  void exportSshConfig({ sessionId: menuTab.primarySessionId })
                    .then((txt) => bridge.copyText(txt))
                    .then(() => toast.success("已复制当前会话 OpenSSH 配置到剪贴板"))
                    .catch((err) => toast.error(`导出失败: ${String(err)}`));
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
              >
                <FileCode2 className="w-3.5 h-3.5 text-[var(--sig-emerald)] shrink-0" />
                <span>导出当前会话 SSH 配置</span>
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => void duplicateTab(menuTab.id)}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <CopyPlus className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>复制会话 (Duplicate)</span>
          </button>
          <button
            type="button"
            onClick={() => void reconnectPane(menuTab.id, menuTab.activePaneId)}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <RotateCw className="w-3.5 h-3.5 text-[var(--sig-emerald)]" />
            <span>重新连接</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setRenamingTabId(menuTab.id);
              setRenameValue(menuTab.title);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <Edit3 className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
            <span>重命名标签</span>
          </button>
          <button
            type="button"
            onClick={() => toggleBroadcastMode(menuTab.id)}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <Radio className="w-3.5 h-3.5 text-[var(--sig-amber)]" />
            <span>{menuTab.broadcastMode ? "关闭全标签广播" : "切换全标签广播"}</span>
          </button>
          <div className="my-1 h-px bg-[var(--border-hairline)]" />
          <button
            type="button"
            disabled={tabs.length <= 1}
            onClick={() => void closeOtherTabs(menuTab.id)}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] disabled:opacity-40 text-[var(--text-secondary)] cursor-pointer text-left"
          >
            <X className="w-3.5 h-3.5" />
            <span>关闭其他标签</span>
          </button>
          <button
            type="button"
            disabled={menuTabIndex < 0 || menuTabIndex >= tabs.length - 1}
            onClick={() => void closeTabsToRight(menuTab.id)}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] disabled:opacity-40 text-[var(--text-secondary)] cursor-pointer text-left"
          >
            <X className="w-3.5 h-3.5" />
            <span>关闭右侧标签</span>
          </button>
          <button
            type="button"
            onClick={() => void closeAllTabs()}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--sig-crimson)]/15 text-[var(--sig-crimson)] cursor-pointer text-left"
          >
            <XCircle className="w-3.5 h-3.5" />
            <span>关闭全部标签</span>
          </button>
        </div>
      )}

      {/* Hidden icon reference to keep Cpu available if needed */}
      <span className="hidden">
        <Cpu />
      </span>
    </header>
  );
};
