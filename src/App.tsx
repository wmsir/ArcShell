import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Download, HardDrive, Minus, Settings, Square, SunMoon, X } from "lucide-react";
import { Toaster, toast } from "sonner";
import { ActivityRail } from "./components/ActivityRail";
import { AiAssistantPanel } from "./components/AiAssistantPanel";
import { ComposeBar } from "./components/ComposeBar";
import { HostSidebar } from "./components/HostSidebar";
import { QuickCommandBar } from "./components/QuickCommandBar";
import { SftpPanel } from "./components/SftpPanel";
import { SnippetsPanel } from "./components/SnippetsPanel";
import { StatusBar } from "./components/StatusBar";
import { TelemetryPanel } from "./components/TelemetryPanel";
import { TerminalStage } from "./components/TerminalStage";
import { TerminalVirtualKeys } from "./components/TerminalVirtualKeys";
import { TitleBar } from "./components/TitleBar";
import { TunnelsPanel } from "./components/TunnelsPanel";
import {
  applyArcShellLocale,
  initArcShellHostLocale,
  useI18n,
} from "./lib/i18n";
import { getUiThemeLabel } from "./lib/themes";
import {
  bridge,
  getOhosPlatformInfo,
  isOhosRuntime,
  isOhosTouchDevice,
  isTauriRuntime,
} from "./lib/bridge";
import { APP_VERSION } from "./lib/appVersion";
import {
  checkForUpdates,
  formatAssetSize,
  getSkippedUpdateVersion,
  setSkippedUpdateVersion,
  type UpdateCheckResult,
} from "./lib/updater";
import {
  cancelPaneZmodemCapture,
  encodeBytesToBase64,
  setPaneFlowController,
  writeToPaneTerminal,
} from "./lib/terminalRegistry";
import { collectLeafPanes, useAppStore, type SidebarView } from "./store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import type { TabItem, TransferProgressEvent } from "./types";

const HostModal = lazy(() =>
  import("./components/HostModal").then((m) => ({ default: m.HostModal }))
);
const CommandPalette = lazy(() =>
  import("./components/CommandPalette").then((m) => ({ default: m.CommandPalette }))
);
const SettingsModal = lazy(() =>
  import("./components/SettingsModal").then((m) => ({ default: m.SettingsModal }))
);
const FileEditorModal = lazy(() =>
  import("./components/FileEditorModal").then((m) => ({ default: m.FileEditorModal }))
);
const ChmodModal = lazy(() =>
  import("./components/ChmodModal").then((m) => ({ default: m.ChmodModal }))
);
const HostKeyModal = lazy(() =>
  import("./components/HostKeyModal").then((m) => ({ default: m.HostKeyModal }))
);
const AuthPromptModal = lazy(() =>
  import("./components/AuthPromptModal").then((m) => ({ default: m.AuthPromptModal }))
);
const LockScreenModal = lazy(() =>
  import("./components/LockScreenModal").then((m) => ({ default: m.LockScreenModal }))
);
const McpApprovalModal = lazy(() =>
  import("./components/McpApprovalModal").then((m) => ({ default: m.McpApprovalModal }))
);
const KeyManagerModal = lazy(() =>
  import("./components/KeyManagerModal").then((m) => ({ default: m.KeyManagerModal }))
);
const PasteConfirmModal = lazy(() =>
  import("./components/PasteConfirmModal").then((m) => ({ default: m.PasteConfirmModal }))
);
const SftpWorkspace = lazy(() =>
  import("./components/SftpWorkspace").then((m) => ({ default: m.SftpWorkspace }))
);
const ShortcutsModal = lazy(() =>
  import("./components/ShortcutsModal").then((m) => ({ default: m.ShortcutsModal }))
);
const AboutModal = lazy(() =>
  import("./components/AboutModal").then((m) => ({ default: m.AboutModal }))
);
const AccountFeedbackModal = lazy(() =>
  import("./components/AccountFeedbackModal").then((m) => ({ default: m.AccountFeedbackModal }))
);
const SessionReplayModal = lazy(() =>
  import("./components/SessionReplayModal").then((m) => ({ default: m.SessionReplayModal }))
);
const PrivacyConsentModal = lazy(() =>
  import("./components/PrivacyConsentModal").then((m) => ({ default: m.PrivacyConsentModal }))
);
const OnboardingModal = lazy(() =>
  import("./components/OnboardingModal").then((m) => ({ default: m.OnboardingModal }))
);
const BatchExecModal = lazy(() =>
  import("./components/BatchExecModal").then((m) => ({ default: m.BatchExecModal }))
);

export const App: React.FC = () => {
  const { locale, t } = useI18n();
  const {
    bootstrap,
    syncActiveBackendSessions,
    refreshHostsFromBackend,
    refreshSettingsFromBackend,
    sidebarView,
    setSidebarView,
    sidebarWidth,
    setSidebarWidth,
    setCommandPaletteOpen,
    setSettingsOpen,
    setShortcutsOpen,
    setAboutOpen,
    setFeedbackModalOpen,
    setFeedbackUnreadCount,
    setReplayModalOpen,
    toggleAi,
    setBatchModalOpen,
    toggleZenMode,
    zenMode,
    cycleUiTheme,
    markPaneClosed,
    enqueueHostKeyPrompt,
    enqueueAuthPrompt,
    enqueueMcpApprovalPrompt,
    setAppLocked,
    upsertTunnelUpdate,
    pushMcpAudit,
    updateSettings,
    openHostModal,
    closeHostModal,
    openSftpTab,
    setActiveTab,
    togglePaneLock,
    setKeyManagerOpen,
    setEditorState,
    setChmodState,
    setPendingMultilinePaste,
    closeSnippetModal,
    initialized,
    tabs,
    sessions,
    activeTabId,
    settings,
    hostModalOpen,
    snippetModalOpen,
    commandPaletteOpen,
    settingsOpen,
    shortcutsOpen,
    aboutOpen,
    feedbackModalOpen,
    replayModalOpen,
    batchModalOpen,
    keyManagerOpen,
    pendingMultilinePaste,
    editorState,
    chmodState,
    hostKeyPrompt,
    authPrompt,
    appLocked,
    mcpApprovalPrompt,
  } = useAppStore(
    useShallow((s) => ({
      bootstrap: s.bootstrap,
      syncActiveBackendSessions: s.syncActiveBackendSessions,
      refreshHostsFromBackend: s.refreshHostsFromBackend,
      refreshSettingsFromBackend: s.refreshSettingsFromBackend,
      sidebarView: s.sidebarView,
      setSidebarView: s.setSidebarView,
      sidebarWidth: s.sidebarWidth,
      setSidebarWidth: s.setSidebarWidth,
      setCommandPaletteOpen: s.setCommandPaletteOpen,
      setSettingsOpen: s.setSettingsOpen,
      setShortcutsOpen: s.setShortcutsOpen,
      setAboutOpen: s.setAboutOpen,
      setFeedbackModalOpen: s.setFeedbackModalOpen,
      setFeedbackUnreadCount: s.setFeedbackUnreadCount,
      setReplayModalOpen: s.setReplayModalOpen,
      toggleAi: s.toggleAi,
      setBatchModalOpen: s.setBatchModalOpen,
      toggleZenMode: s.toggleZenMode,
      zenMode: s.zenMode,
      cycleUiTheme: s.cycleUiTheme,
      markPaneClosed: s.markPaneClosed,
      enqueueHostKeyPrompt: s.enqueueHostKeyPrompt,
      enqueueAuthPrompt: s.enqueueAuthPrompt,
      enqueueMcpApprovalPrompt: s.enqueueMcpApprovalPrompt,
      setAppLocked: s.setAppLocked,
      upsertTunnelUpdate: s.upsertTunnelUpdate,
      pushMcpAudit: s.pushMcpAudit,
      updateSettings: s.updateSettings,
      openHostModal: s.openHostModal,
      closeHostModal: s.closeHostModal,
      openSftpTab: s.openSftpTab,
      setActiveTab: s.setActiveTab,
      togglePaneLock: s.togglePaneLock,
      setKeyManagerOpen: s.setKeyManagerOpen,
      setEditorState: s.setEditorState,
      setChmodState: s.setChmodState,
      setPendingMultilinePaste: s.setPendingMultilinePaste,
      closeSnippetModal: s.closeSnippetModal,
      initialized: s.initialized,
      tabs: s.tabs,
      sessions: s.sessions,
      activeTabId: s.activeTabId,
      settings: s.settings,
      hostModalOpen: s.hostModalOpen,
      snippetModalOpen: s.snippetModalOpen,
      commandPaletteOpen: s.commandPaletteOpen,
      settingsOpen: s.settingsOpen,
      shortcutsOpen: s.shortcutsOpen,
      aboutOpen: s.aboutOpen,
      feedbackModalOpen: s.feedbackModalOpen,
      replayModalOpen: s.replayModalOpen,
      batchModalOpen: s.batchModalOpen,
      keyManagerOpen: s.keyManagerOpen,
      pendingMultilinePaste: s.pendingMultilinePaste,
      editorState: s.editorState,
      chmodState: s.chmodState,
      hostKeyPrompt: s.hostKeyPrompt,
      authPrompt: s.authPrompt,
      appLocked: s.appLocked,
      mcpApprovalPrompt: s.mcpApprovalPrompt,
    }))
  );

  const ohosInfo = useMemo(() => getOhosPlatformInfo(), []);
  const isStandaloneSftp = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    const mode = params.get("mode");
    return mode === "sftp" || ohosInfo?.launchMode === "sftp";
  }, [ohosInfo]);
  const isMac = useMemo(
    () => typeof navigator !== "undefined" && /Mac|Darwin/i.test(navigator.platform || navigator.userAgent),
    []
  );
  const initialStandaloneSession = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("session") || ohosInfo?.initialSession || "";
  }, [ohosInfo]);
  const [standaloneSessionId, setStandaloneSessionId] = useState(initialStandaloneSession);

  const [resizingSidebar, setResizingSidebar] = useState(false);
  const [compactLayout, setCompactLayout] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth < 900 : false
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [virtualKeysOpen, setVirtualKeysOpen] = useState(() => {
    if (isOhosTouchDevice()) return true;
    return typeof window !== "undefined" && Boolean(window.matchMedia?.("(pointer: coarse)")?.matches);
  });
  const prevSidebarViewRef = useRef(sidebarView);
  const prevActiveTabRef = useRef(activeTabId);
  const rootRef = useRef<HTMLDivElement>(null);
  const sidebarResizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let revealed = false;
    const reveal = () => {
      if (revealed) return;
      revealed = true;
      void bridge.showWindow().catch(() => {});
    };
    const t0 = window.setTimeout(reveal, 0);
    const tFallback = window.setTimeout(reveal, 600);
    return () => {
      window.clearTimeout(t0);
      window.clearTimeout(tFallback);
    };
  }, []);

  useEffect(() => {
    return () => {
      sidebarResizeCleanupRef.current?.();
      sidebarResizeCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    const onResize = () => {
      const compact = window.innerWidth < 900;
      setCompactLayout(compact);
      if (!compact) setDrawerOpen(false);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (compactLayout && prevSidebarViewRef.current !== sidebarView) {
      setDrawerOpen(true);
    }
    prevSidebarViewRef.current = sidebarView;
  }, [compactLayout, sidebarView]);

  useEffect(() => {
    if (compactLayout && prevActiveTabRef.current !== activeTabId && activeTabId) {
      setDrawerOpen(false);
    }
    prevActiveTabRef.current = activeTabId;
  }, [compactLayout, activeTabId]);

  useEffect(() => {
    const canConsume = Boolean(
      pendingMultilinePaste ||
        chmodState ||
        editorState ||
        commandPaletteOpen ||
        shortcutsOpen ||
        aboutOpen ||
        feedbackModalOpen ||
        batchModalOpen ||
        replayModalOpen ||
        settingsOpen ||
        keyManagerOpen ||
        hostModalOpen ||
        snippetModalOpen ||
        (compactLayout && drawerOpen)
    );
    bridge.setCanConsumeBack(canConsume);
    window.__ARCSHELL_HANDLE_BACK__ = () => {
      if (pendingMultilinePaste) {
        setPendingMultilinePaste(null);
        return true;
      }
      if (chmodState) {
        setChmodState(null);
        return true;
      }
      if (editorState) {
        setEditorState(null);
        return true;
      }
      if (commandPaletteOpen) {
        setCommandPaletteOpen(false);
        return true;
      }
      if (shortcutsOpen) {
        setShortcutsOpen(false);
        return true;
      }
      if (aboutOpen) {
        setAboutOpen(false);
        return true;
      }
      if (feedbackModalOpen) {
        setFeedbackModalOpen(false);
        return true;
      }
      if (batchModalOpen) {
        setBatchModalOpen(false);
        return true;
      }
      if (replayModalOpen) {
        setReplayModalOpen(false);
        return true;
      }
      if (settingsOpen) {
        setSettingsOpen(false);
        return true;
      }
      if (keyManagerOpen) {
        setKeyManagerOpen(false);
        return true;
      }
      if (hostModalOpen) {
        closeHostModal();
        return true;
      }
      if (snippetModalOpen) {
        closeSnippetModal();
        return true;
      }
      if (compactLayout && drawerOpen) {
        setDrawerOpen(false);
        return true;
      }
      return false;
    };
    return () => {
      bridge.setCanConsumeBack(false);
      delete window.__ARCSHELL_HANDLE_BACK__;
    };
  }, [
    pendingMultilinePaste,
    chmodState,
    editorState,
    commandPaletteOpen,
    shortcutsOpen,
    aboutOpen,
    feedbackModalOpen,
    batchModalOpen,
    replayModalOpen,
    settingsOpen,
    keyManagerOpen,
    hostModalOpen,
    snippetModalOpen,
    compactLayout,
    drawerOpen,
    setPendingMultilinePaste,
    setChmodState,
    setEditorState,
    setCommandPaletteOpen,
    setShortcutsOpen,
    setAboutOpen,
    setFeedbackModalOpen,
    setBatchModalOpen,
    setReplayModalOpen,
    setSettingsOpen,
    setKeyManagerOpen,
    closeHostModal,
    closeSnippetModal,
  ]);

  useEffect(() => {
    void bootstrap().then(() => {
      void bridge
        .getInitialLocale()
        .then((hostLoc) => {
          initArcShellHostLocale(hostLoc, useAppStore.getState().settings.locale);
        })
        .catch(() => {
          applyArcShellLocale(useAppStore.getState().settings.locale);
        });
      if (isTauriRuntime() || isOhosRuntime()) {
        void bridge
          .getFwptAccount()
          .then((acc) => {
            if (acc.loggedIn) {
              return bridge.listMyFeedbacks().then((d) => setFeedbackUnreadCount(d.unread_count || 0));
            }
          })
          .catch(() => {});
      }
      if (isStandaloneSftp) {
        void syncActiveBackendSessions();
      }
    });
  }, [bootstrap, isStandaloneSftp, syncActiveBackendSessions]);

  useEffect(() => {
    applyArcShellLocale(settings.locale);
  }, [settings.locale]);

  useEffect(() => {
    if (!isStandaloneSftp) return;
    let disposed = false;
    let unsub: (() => void) | undefined;
    void bridge
      .subscribeSftpSelectSession((sid) => {
        if (sid) setStandaloneSessionId(sid);
        void syncActiveBackendSessions();
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unsub = fn;
        }
      });
    const onFocus = () => {
      void syncActiveBackendSessions();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      disposed = true;
      unsub?.();
      window.removeEventListener("focus", onFocus);
    };
  }, [isStandaloneSftp, syncActiveBackendSessions]);

  // Quiet startup update check on desktop after privacy consent (main window only, single weak-network retry)
  const updateCheckedRef = useRef(false);
  const [updateNotice, setUpdateNotice] = useState<UpdateCheckResult | null>(null);
  useEffect(() => {
    if (
      updateCheckedRef.current ||
      isStandaloneSftp ||
      isOhosRuntime() ||
      !isTauriRuntime() ||
      !initialized ||
      !settings.privacyConsentAccepted ||
      settings.checkUpdates === false
    ) {
      return;
    }
    updateCheckedRef.current = true;
    const currentVer = APP_VERSION;
    const channel = settings.updateChannel === "beta" ? "beta" : "stable";
    let cancelled = false;
    let retryTimer: number | null = null;

    const runCheck = (allowRetry: boolean) => {
      void checkForUpdates(currentVer, channel, 8000)
        .then((res) => {
          if (cancelled || !res.hasUpdate) return;
          const skipped = getSkippedUpdateVersion();
          if (!res.mandatoryUpgrade && skipped && skipped === res.latestVersion) return;
          setUpdateNotice(res);
        })
        .catch(() => {
          if (!cancelled && allowRetry) {
            retryTimer = window.setTimeout(() => {
              if (!cancelled) runCheck(false);
            }, 12000);
          }
        });
    };

    const timer = window.setTimeout(() => runCheck(true), 1800);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
    };
  }, [
    initialized,
    isStandaloneSftp,
    settings.privacyConsentAccepted,
    settings.checkUpdates,
    settings.updateChannel,
  ]);

  // Suppress WebView2 / Chromium default browser context menu ("Web capture", "Save as", "Print", "Inspect")
  // outside editable text inputs while keeping native Copy/Cut/Paste inside form fields and custom menus.
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const editable = target?.closest(
        'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), textarea:not(.xterm-helper-textarea), [contenteditable="true"]'
      );
      if (editable) return;
      e.preventDefault();
    };
    document.addEventListener("contextmenu", onContextMenu);
    return () => document.removeEventListener("contextmenu", onContextMenu);
  }, []);

  // Global event subscriptions (terminal stream, transfer queue, host key verify)
  useEffect(() => {
    let cancelled = false;
    const unsubs: Array<() => void> = [];

    const register = (promise: Promise<() => void>) => {
      void promise.then((fn) => {
        if (cancelled) fn();
        else unsubs.push(fn);
      });
    };

    // Forward terminal backpressure (xterm backlog high / drained) to the backend readers.
    setPaneFlowController((paneId, paused) => {
      void bridge.setPaneFlowPaused(paneId, paused);
    });

    register(
      bridge.subscribeTerminalData(({ paneId, data }) => {
        const state = useAppStore.getState();
        const cur = state.settings;
        const onCwdDetected = cur.autoFollowCwd
          ? (cwd: string) => {
              const latest = useAppStore.getState();
              for (const tab of latest.tabs) {
                const leaf = collectLeafPanes(tab.root).find((p) => p.paneId === paneId);
                if (leaf) {
                  const sess = latest.sessions[leaf.sessionId];
                  if (
                    sess &&
                    (sess.kind === "ssh" || sess.kind === "demo") &&
                    sess.protocol !== "telnet" &&
                    sess.protocol !== "serial"
                  ) {
                    latest.setSftpTargetPath(leaf.sessionId, cwd);
                  }
                  break;
                }
              }
            }
          : undefined;
        writeToPaneTerminal(
          paneId,
          data,
          {
            enabled: cur.highlightEnabled,
            rules: cur.highlightRules,
          },
          onCwdDetected,
          {
            onCwdDetected,
            onZmodemTrigger: (pid, kind) => {
              if (kind === "sz_receive") {
                toast.info("检测到 ZMODEM (sz) 文件传输，正在自动接收至下载目录...");
                void bridge.zmodemSendZrinit(pid).catch((err) => {
                  cancelPaneZmodemCapture(pid);
                  toast.error(`ZMODEM 初始化失败: ${String(err)}`);
                });
              } else if (kind === "rz_send") {
                toast.info("检测到 ZMODEM (rz) 上传请求，请选择要发送的本地文件");
                void bridge
                  .pickLocalFiles()
                  .then(async (paths) => {
                    if (!paths || paths.length === 0) {
                      await bridge.zmodemAbort(pid);
                      toast.info("已取消 ZMODEM 上传");
                      return;
                    }
                    for (const filePath of paths) {
                      const tId = toast.loading(`正在通过 ZMODEM 发送 ${filePath}...`);
                      try {
                        const res = await bridge.zmodemSendFile(pid, filePath);
                        toast.success(`ZMODEM 上传完成：${res.fileName} (${res.size} B)`, {
                          id: tId,
                        });
                      } catch (err) {
                        await bridge.zmodemAbort(pid);
                        toast.error(`ZMODEM 上传失败: ${String(err)}`, { id: tId });
                      }
                    }
                  })
                  .catch(() => {
                    void bridge.zmodemAbort(pid);
                  });
              } else {
                toast.info(
                  "检测到 trzsz 传输协议：请确认已使用内置 SFTP 双栏传输或经典 rz/sz ZMODEM 传输"
                );
              }
            },
            onZmodemReceiveComplete: (pid, payload) => {
              const b64 = encodeBytesToBase64(payload);
              void bridge
                .zmodemFinishReceive(pid, b64)
                .then((saved) => {
                  if (saved.length > 0) {
                    const first = saved[0];
                    toast.success(`ZMODEM (sz) 接收完成 → ${first.path} (${first.size} B)`);
                  } else {
                    toast.info("ZMODEM (sz) 会话结束");
                  }
                })
                .catch((err) => {
                  toast.error(`ZMODEM 接收解码失败: ${String(err)}`);
                });
            },
          }
        );
      })
    );
    register(
      bridge.subscribeTerminalClosed(({ paneId }) => {
        markPaneClosed(paneId);
      })
    );
    // The backend reports each running transfer about every 80 ms. Coalesce those ticks into
    // one store update every 200 ms (latest event per task wins); status changes such as
    // completed / failed / paused flush at once so the UI reacts immediately.
    const pendingTransfers = new Map<string, TransferProgressEvent>();
    let transferFlushTimer: ReturnType<typeof setTimeout> | null = null;
    const flushTransfers = () => {
      if (transferFlushTimer !== null) {
        clearTimeout(transferFlushTimer);
        transferFlushTimer = null;
      }
      if (pendingTransfers.size === 0) return;
      const batch = Array.from(pendingTransfers.values());
      pendingTransfers.clear();
      useAppStore.getState().pushTransferEvents(batch);
    };
    register(
      bridge.subscribeTransferProgress((evt) => {
        pendingTransfers.set(evt.taskId, evt);
        if (evt.status !== "running") {
          flushTransfers();
        } else if (transferFlushTimer === null) {
          transferFlushTimer = setTimeout(flushTransfers, 200);
        }
      })
    );
    register(
      bridge.subscribeHostKeyVerify((evt) => {
        enqueueHostKeyPrompt(evt);
      })
    );
    register(
      bridge.subscribeAuthPrompt((evt) => {
        enqueueAuthPrompt(evt);
      })
    );
    register(
      bridge.subscribeMcpApprovalPrompt((evt) => {
        enqueueMcpApprovalPrompt(evt);
      })
    );
    register(
      bridge.subscribeTunnelUpdate((info) => {
        upsertTunnelUpdate(info);
      })
    );
    register(
      bridge.subscribeMcpAudit((entry) => {
        pushMcpAudit(entry);
      })
    );
    register(
      bridge.subscribeHostsUpdated(() => {
        void refreshHostsFromBackend();
      })
    );
    register(
      bridge.subscribeSettingsUpdated(() => {
        void refreshSettingsFromBackend();
      })
    );
    register(
      bridge.subscribeSessionsUpdated(() => {
        void syncActiveBackendSessions();
      })
    );

    return () => {
      cancelled = true;
      setPaneFlowController(null);
      if (transferFlushTimer !== null) clearTimeout(transferFlushTimer);
      unsubs.forEach((fn) => fn());
    };
  }, [
    markPaneClosed,
    enqueueHostKeyPrompt,
    enqueueAuthPrompt,
    enqueueMcpApprovalPrompt,
    upsertTunnelUpdate,
    pushMcpAudit,
    refreshHostsFromBackend,
    refreshSettingsFromBackend,
    syncActiveBackendSessions,
  ]);

  // Idle auto-lock timer when appLockPinHash & vaultLockTimeoutMin are configured
  useEffect(() => {
    const minutes = settings.vaultLockTimeoutMin ?? 0;
    if (!initialized || !settings.appLockPinHash || minutes <= 0 || appLocked) {
      return;
    }
    const timeoutMs = minutes * 60 * 1000;
    let timer = window.setTimeout(() => setAppLocked(true), timeoutMs);
    const reset = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setAppLocked(true), timeoutMs);
    };
    const events: Array<keyof WindowEventMap> = ["mousemove", "keydown", "pointerdown", "wheel"];
    events.forEach((ev) => window.addEventListener(ev, reset, { passive: true }));
    return () => {
      window.clearTimeout(timer);
      events.forEach((ev) => window.removeEventListener(ev, reset));
    };
  }, [initialized, settings.appLockPinHash, settings.vaultLockTimeoutMin, appLocked, setAppLocked]);

  // Global Workbench & App shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Never intercept IME composition (Chinese/Japanese/Korean input methods)
      if (e.isComposing || e.keyCode === 229) return;

      const targetEl = e.target as HTMLElement | null;
      const inTerminal = Boolean(targetEl?.classList?.contains("xterm-helper-textarea"));
      const k = e.key.toLowerCase();

      // Ctrl+Shift+P / Ctrl+Shift+K (always) or Ctrl+K / Cmd+K (outside terminal so bash kill-to-EOL works!)
      if (
        ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && (k === "p" || k === "k")) ||
        ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && k === "k" && !inTerminal)
      ) {
        e.preventDefault();
        setCommandPaletteOpen(true);
        return;
      }

      // Ctrl+Shift+I (always) or Ctrl+I (outside terminal so Tab/vim jump-forward works!) -> In-App AI Assistant
      if (
        ((e.ctrlKey || e.metaKey) && !e.altKey && e.shiftKey && k === "i") ||
        ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && k === "i" && !inTerminal)
      ) {
        e.preventDefault();
        toggleAi();
        return;
      }

      // Ctrl+Shift+B / Cmd+Shift+B -> Multi-Host Batch Execution Workbench
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.shiftKey && k === "b") {
        e.preventDefault();
        setBatchModalOpen(true);
        return;
      }

      // Ctrl+Shift+/ or Ctrl+/ (outside terminal so emacs/bash undo Ctrl+_ works!) -> Shortcuts Cheatsheet
      if (
        ((e.ctrlKey || e.metaKey) && !e.altKey && e.shiftKey && (e.key === "?" || e.key === "/")) ||
        ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === "/" && !inTerminal)
      ) {
        e.preventDefault();
        setShortcutsOpen(!useAppStore.getState().shortcutsOpen);
        return;
      }

      // Ctrl+Shift+T or Alt+Shift+N (or Alt+N outside terminal) -> New Host Modal
      if (
        ((e.ctrlKey || e.metaKey) && e.shiftKey && k === "t") ||
        (e.altKey && !e.ctrlKey && !e.metaKey && k === "n" && (e.shiftKey || !inTerminal))
      ) {
        e.preventDefault();
        openHostModal(null);
        return;
      }

      // Ctrl+Tab / Ctrl+Shift+Tab -> cycle tabs
      if (e.ctrlKey && e.key === "Tab") {
        const { tabs, activeTabId } = useAppStore.getState();
        if (tabs.length > 1) {
          e.preventDefault();
          const idx = tabs.findIndex((t) => t.id === activeTabId);
          const delta = e.shiftKey ? -1 : 1;
          const nextIdx = (idx + delta + tabs.length) % tabs.length;
          setActiveTab(tabs[nextIdx].id);
        }
        return;
      }

      // Alt+1..9 -> switch tabs
      if (e.altKey && !e.ctrlKey && !e.metaKey && /^[1-9]$/.test(e.key)) {
        const { tabs } = useAppStore.getState();
        const target = tabs[Number(e.key) - 1];
        if (target) {
          e.preventDefault();
          setActiveTab(target.id);
        }
        return;
      }

      // Alt+Shift+C/Q/L/F/Z (always) or Alt+C/Q/L/F/Z (outside terminal so bash/readline Alt+F/C/L still work!)
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.shiftKey || !inTerminal)) {
        if (k === "c") {
          e.preventDefault();
          const cur = useAppStore.getState().settings.composeBarOpen;
          void updateSettings({ composeBarOpen: !cur });
          return;
        }
        if (k === "q") {
          e.preventDefault();
          const cur = useAppStore.getState().settings.quickCommandBarOpen;
          void updateSettings({ quickCommandBarOpen: !cur });
          return;
        }
        if (k === "l") {
          e.preventDefault();
          togglePaneLock();
          return;
        }
        if (k === "f") {
          e.preventDefault();
          openSftpTab();
          return;
        }
        if (k === "z") {
          e.preventDefault();
          toggleZenMode();
          return;
        }
      }

      // Font Zoom (Ctrl+=/Ctrl+-/Ctrl+0)
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const target = e.target as HTMLElement | null;
        const isEditable =
          target &&
          (target.tagName === "INPUT" || target.tagName === "TEXTAREA") &&
          !target.classList.contains("xterm-helper-textarea");
        if (isEditable) return;

        if (e.key === "=" || e.key === "+") {
          e.preventDefault();
          const cur = useAppStore.getState().settings.fontSize;
          void updateSettings({ fontSize: Math.min(24, cur + 1) });
        } else if (e.key === "-") {
          e.preventDefault();
          const cur = useAppStore.getState().settings.fontSize;
          void updateSettings({ fontSize: Math.max(10, cur - 1) });
        } else if (e.key === "0") {
          e.preventDefault();
          void updateSettings({ fontSize: 13 });
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    openHostModal,
    openSftpTab,
    setActiveTab,
    setCommandPaletteOpen,
    setShortcutsOpen,
    setBatchModalOpen,
    toggleAi,
    toggleZenMode,
    togglePaneLock,
    updateSettings,
  ]);

  const activeTab = tabs.find((t) => t.id === activeTabId);
  const isSftpActive = activeTab?.viewMode === "sftp";

  const standaloneTab: TabItem = useMemo(() => {
    const meta = standaloneSessionId ? sessions[standaloneSessionId] : undefined;
    return {
      id: "sftp-standalone",
      title: meta ? `SFTP · ${meta.label}` : "SFTP · 独立文件传输",
      colorTag: meta?.colorTag || "#0284C7",
      kind: meta?.kind || "ssh",
      protocol: "ssh",
      viewMode: "sftp",
      primarySessionId: standaloneSessionId,
      root: {
        type: "leaf",
        paneId: "sftp-standalone-pane",
        sessionId: standaloneSessionId,
        kind: meta?.kind || "ssh",
        title: "SFTP",
        status: meta?.status || "connected",
      },
      activePaneId: "sftp-standalone-pane",
      maximizedPaneId: null,
      broadcastMode: false,
    };
  }, [standaloneSessionId, sessions]);

  if (isStandaloneSftp) {
    return (
      <div
        ref={rootRef}
        className="h-screen w-screen flex flex-col bg-[var(--bg-void)] text-[var(--text-primary)] overflow-hidden select-none"
      >
        <header
          data-tauri-drag-region
          className={`h-[38px] shrink-0 flex items-center justify-between bg-[var(--bg-surface)] border-b border-[var(--border-hairline)] shadow-[var(--shadow-xs)] ${
            isTauriRuntime() && isMac ? "pl-[76px]" : ""
          }`}
        >
          <div data-tauri-drag-region className="flex items-center gap-2 px-3 min-w-0">
            <HardDrive className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <span className="text-[12.5px] font-semibold tracking-tight text-[var(--text-primary)] whitespace-nowrap">
              ArcShell SFTP
            </span>
            <span className="text-[11px] text-[var(--text-muted)] truncate">
              独立双栏文件传输工作区
            </span>
          </div>
          <div className="flex items-center h-full shrink-0 border-l border-[var(--border-hairline)]">
            <button
              type="button"
              onClick={() => void cycleUiTheme()}
              className="h-full px-2.5 flex items-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors cursor-pointer"
              title={t("title.switchTheme", { theme: getUiThemeLabel(settings.theme, locale) })}
            >
              <SunMoon className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="h-full px-2.5 flex items-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors cursor-pointer"
              title="全局设置与备份迁移"
            >
              <Settings className="w-3.5 h-3.5" />
            </button>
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
                  title="关闭独立窗口"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        </header>

        <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
          <Suspense fallback={null}>
            <SftpWorkspace
              tab={standaloneTab}
              standalone
              onSwitchStandaloneSession={setStandaloneSessionId}
            />
          </Suspense>
        </main>

        <StatusBar standalone standaloneSessionId={standaloneSessionId} />

        <Suspense fallback={null}>
          {settingsOpen && <SettingsModal />}
          {shortcutsOpen && <ShortcutsModal />}
          {editorState && <FileEditorModal />}
          {chmodState && <ChmodModal />}
          {hostKeyPrompt && <HostKeyModal />}
          {authPrompt && <AuthPromptModal />}
          {mcpApprovalPrompt && <McpApprovalModal />}
          {appLocked && <LockScreenModal />}
        </Suspense>
        <Toaster
          position="bottom-right"
          theme={settings.theme === "light" ? "light" : "dark"}
          richColors
        />
      </div>
    );
  }

  const handleSidebarResize = (e: React.PointerEvent) => {
    e.preventDefault();
    sidebarResizeCleanupRef.current?.();
    setResizingSidebar(true);
    const onMove = (ev: PointerEvent) => {
      // 46px is ActivityRail width
      setSidebarWidth(ev.clientX - 46);
    };
    const cleanup = () => {
      setResizingSidebar(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      if (sidebarResizeCleanupRef.current === cleanup) {
        sidebarResizeCleanupRef.current = null;
      }
    };
    sidebarResizeCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  };

  return (
    <div
      ref={rootRef}
      className="h-screen w-screen flex flex-col bg-[var(--bg-void)] text-[var(--text-primary)] overflow-hidden"
    >
      <TitleBar
        compactLayout={compactLayout}
        drawerOpen={drawerOpen}
        onToggleDrawer={() => setDrawerOpen((v) => !v)}
      />

      <div className="relative flex-1 min-h-0 flex overflow-hidden">
        {!zenMode && (
          <ActivityRail
            compactLayout={compactLayout}
            onSelectSidebar={(view: SidebarView) => {
              if (sidebarView === view) {
                setDrawerOpen((v) => !v);
              } else {
                setSidebarView(view);
                setDrawerOpen(true);
              }
            }}
          />
        )}

        {/* Left Sidebar: pinned resizable on desktop, slide-over drawer on compact HarmonyOS tablet/phone */}
        {!zenMode && !compactLayout ? (
          <>
            <aside
              style={{ width: `${sidebarWidth}px` }}
              className="shrink-0 h-full border-r border-[var(--border-hairline)] overflow-hidden flex flex-col"
            >
              {sidebarView === "hosts" ? (
                <HostSidebar />
              ) : sidebarView === "tunnels" ? (
                <TunnelsPanel />
              ) : (
                <SftpPanel dualMode={sidebarView === "dual_sftp"} />
              )}
            </aside>

            {/* Sidebar Drag Handle */}
            <div
              onPointerDown={handleSidebarResize}
              data-dragging={resizingSidebar ? "true" : "false"}
              className="split-gutter-h shrink-0"
            />
          </>
        ) : (
          !zenMode && drawerOpen && (
            <>
              <div
                onClick={() => setDrawerOpen(false)}
                data-testid="compact-drawer-backdrop"
                className="fixed inset-x-0 top-[38px] bottom-[24px] left-[46px] z-30 bg-black/35 backdrop-blur-[1px]"
              />
              <aside
                data-testid="compact-sidebar-drawer"
                style={{ width: `${Math.min(sidebarWidth, Math.max(260, window.innerWidth - 56))}px` }}
                className="fixed left-[46px] top-[38px] bottom-[24px] z-40 border-r border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-[var(--shadow-popover)] overflow-hidden flex flex-col"
              >
                {sidebarView === "hosts" ? (
                  <HostSidebar />
                ) : sidebarView === "tunnels" ? (
                  <TunnelsPanel />
                ) : (
                  <SftpPanel dualMode={sidebarView === "dual_sftp"} />
                )}
              </aside>
            </>
          )
        )}

        {/* Center Stage: Split Terminal / SFTP + Quick Command Bar + Compose Bar + Server Load Telemetry */}
        <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
          <TerminalStage />
          {!zenMode && !isSftpActive && <QuickCommandBar />}
          {!zenMode && !isSftpActive && <ComposeBar />}
          {!zenMode && <TelemetryPanel />}
        </main>

        {/* Right Drawer: Snippets / AI Assistant */}
        {!zenMode && <SnippetsPanel />}
        {!zenMode && <AiAssistantPanel />}
      </div>

      {virtualKeysOpen && activeTab && !isSftpActive && (
        <TerminalVirtualKeys onClose={() => setVirtualKeysOpen(false)} />
      )}

      <StatusBar
        virtualKeysOpen={virtualKeysOpen}
        onToggleVirtualKeys={() => setVirtualKeysOpen((v) => !v)}
      />

      {/* Lazy Modals & Notifications */}
      <Suspense fallback={null}>
        {hostModalOpen && <HostModal />}
        {commandPaletteOpen && <CommandPalette />}
        {settingsOpen && <SettingsModal />}
        {shortcutsOpen && <ShortcutsModal />}
        {aboutOpen && <AboutModal />}
        {feedbackModalOpen && <AccountFeedbackModal />}
        {replayModalOpen && <SessionReplayModal />}
        {batchModalOpen && <BatchExecModal />}
        {keyManagerOpen && <KeyManagerModal />}
        {pendingMultilinePaste && <PasteConfirmModal />}
        {editorState && <FileEditorModal />}
        {chmodState && <ChmodModal />}
        {hostKeyPrompt && <HostKeyModal />}
        {authPrompt && <AuthPromptModal />}
        {mcpApprovalPrompt && <McpApprovalModal />}
        {appLocked && <LockScreenModal />}
        <PrivacyConsentModal />
        <OnboardingModal />
      </Suspense>
      {updateNotice && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-8 right-4 z-40 w-[336px] max-w-[calc(100vw-2rem)] rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl p-3.5 space-y-2.5 text-[12px]"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0">
              {updateNotice.mandatoryUpgrade ? (
                <AlertTriangle className="w-4 h-4 text-[var(--sig-crimson)] shrink-0 mt-0.5" />
              ) : (
                <Download className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                <div className="font-semibold text-[var(--text-primary)] leading-snug">
                  {updateNotice.mandatoryUpgrade
                    ? `ArcShell 安全更新 v${updateNotice.latestVersion} 已发布`
                    : `ArcShell v${updateNotice.latestVersion} 已发布`}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                  当前版本 v{updateNotice.currentVersion} ·{" "}
                  {updateNotice.source === "fwpt"
                    ? t("about.update.sourceFwpt")
                    : t("about.update.sourceOfficial")}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setUpdateNotice(null)}
              aria-label="关闭更新提示"
              className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => {
                const targetUrl = updateNotice.assetUrl || updateNotice.releaseUrl;
                void bridge.openUrl(targetUrl);
              }}
              className="h-7 px-3 rounded-[5px] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3 h-3" />
              <span>
                {updateNotice.assetUrl
                  ? `下载安装包${formatAssetSize(updateNotice.assetSize) ? ` (${formatAssetSize(updateNotice.assetSize)})` : ""}`
                  : "立即下载"}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setAboutOpen(true);
                setUpdateNotice(null);
              }}
              className="h-7 px-2.5 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[11.5px] text-[var(--text-primary)] cursor-pointer"
            >
              详情
            </button>
            {!updateNotice.mandatoryUpgrade && (
              <button
                type="button"
                onClick={() => {
                  setSkippedUpdateVersion(updateNotice.latestVersion);
                  setUpdateNotice(null);
                }}
                className="h-7 px-2 rounded-[5px] text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer ml-auto"
              >
                跳过此版本
              </button>
            )}
          </div>
        </div>
      )}
      <Toaster
        position="bottom-right"
        theme={settings.theme === "light" ? "light" : "dark"}
        richColors
      />
    </div>
  );
};

export default App;
