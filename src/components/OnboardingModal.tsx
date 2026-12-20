import React, { useCallback, useEffect, useState } from "react";
import { Cpu, FileCode2, FolderUp, Plus, Rocket, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import { bridge, isOhosRuntime, isTauriRuntime } from "../lib/bridge";
import { useI18n } from "../lib/i18n";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";

export const OnboardingModal: React.FC = () => {
  const {
    initialized,
    hosts,
    settings,
    updateSettings,
    importSshConfig,
    importXshellSessions,
    openHostModal,
    openSettingsTab,
    openDemoSession,
  } = useAppStore(
    useShallow((s) => ({
      initialized: s.initialized,
      hosts: s.hosts,
      settings: s.settings,
      updateSettings: s.updateSettings,
      importSshConfig: s.importSshConfig,
      importXshellSessions: s.importXshellSessions,
      openHostModal: s.openHostModal,
      openSettingsTab: s.openSettingsTab,
      openDemoSession: s.openDemoSession,
    }))
  );
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);

  const realHostCount = hosts.filter((h) => !h.id.startsWith("demo-")).length;
  const shouldShow =
    initialized &&
    Boolean(settings.privacyConsentAccepted) &&
    !settings.onboardingCompleted &&
    realHostCount === 0;

  const complete = useCallback(async () => {
    await updateSettings({ onboardingCompleted: true });
  }, [updateSettings]);

  useEffect(() => {
    if (!shouldShow) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        void complete();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shouldShow, busy, complete]);

  if (!shouldShow) return null;

  const handleImportSsh = async () => {
    setBusy(true);
    try {
      await importSshConfig();
      await complete();
    } finally {
      setBusy(false);
    }
  };

  const handleImportXsh = async () => {
    setBusy(true);
    try {
      if (isTauriRuntime() || isOhosRuntime()) {
        const paths = await bridge.pickXshFiles();
        if (paths && paths.length > 0) {
          await importXshellSessions(paths);
          await complete();
        }
      } else {
        toast.info("请在左侧主机栏菜单中选择本地 .xsh 会话文件导入");
        await complete();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) {
          void complete();
        }
      }}
      className="fixed inset-0 z-[55] bg-black/65 backdrop-blur-[2px] flex items-center justify-center p-4"
    >
      <div className="w-full max-w-[600px] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[12px] shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-[var(--accent)]">
              <Rocket className="w-4 h-4" />
              <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                {t("onboarding.title")}
              </h2>
            </div>
            <p className="text-[11.5px] text-[var(--text-secondary)] leading-relaxed">
              {t("onboarding.subtitle")}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void complete()}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleImportSsh()}
            className="p-3.5 rounded-[8px] bg-[var(--bg-void)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-left space-y-1.5 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]">
              <FileCode2 className="w-4 h-4 text-[var(--accent)]" />
              <span>{t("onboarding.importSsh")}</span>
            </div>
            <p className="text-[11px] text-[var(--text-muted)]">
              自动解析 Host、IdentityFile 与 ProxyJump 跳板链，10 秒迁移既有配置。
            </p>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleImportXsh()}
            className="p-3.5 rounded-[8px] bg-[var(--bg-void)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-left space-y-1.5 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]">
              <FolderUp className="w-4 h-4 text-[var(--sig-amber)]" />
              <span>{t("onboarding.importXsh")}</span>
            </div>
            <p className="text-[11px] text-[var(--text-muted)]">
              原生支持 UTF-8 / UTF-16LE 会话文件批量导入，自动保留代理与终端类型。
            </p>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void complete();
              openHostModal(null);
            }}
            className="p-3.5 rounded-[8px] bg-[var(--bg-void)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-left space-y-1.5 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]">
              <Plus className="w-4 h-4 text-[var(--sig-emerald)]" />
              <span>{t("onboarding.newHost")}</span>
            </div>
            <p className="text-[11px] text-[var(--text-muted)]">
              支持 SSH（含 2FA/TOTP、SSH Agent、旧设备兼容）、Telnet 与串口 Console。
            </p>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void complete();
              openSettingsTab("mcp");
            }}
            className="p-3.5 rounded-[8px] bg-[var(--bg-void)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-left space-y-1.5 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]">
              <Cpu className="w-4 h-4 text-[#A78BFA]" />
              <span>{t("onboarding.setupMcp")}</span>
            </div>
            <p className="text-[11px] text-[var(--text-muted)]">
              一键接入 DeepSeek Harness、WorkBuddy、Claude Code、Cursor、Trae、通义灵码。
            </p>
          </button>
        </div>

        <div className="px-5 py-3 border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              void complete();
              openDemoSession({ protocol: "ssh", title: "Demo Prod 01" });
              toast.success("已开启交互式沙箱演示终端");
            }}
            className="text-[11.5px] text-[var(--accent)] hover:underline flex items-center gap-1 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>先体验内置沙箱演示终端</span>
          </button>
          <button
            type="button"
            onClick={() => void complete()}
            className="h-8 px-4 rounded-[6px] bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-medium hover:opacity-95 cursor-pointer"
          >
            {t("onboarding.skip")}
          </button>
        </div>
      </div>
    </div>
  );
};
