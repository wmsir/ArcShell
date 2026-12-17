import React, { useState } from "react";
import { FileText, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { bridge, isNativeRuntime, isOhosRuntime } from "../lib/bridge";
import type { LegalDocTab } from "../lib/legalDocs";
import { CURRENT_PRIVACY_CONSENT_VERSION } from "../lib/updater";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import { LegalDocModal } from "./LegalDocModal";

const LS_CONSENT_KEY = "arcshell_privacy_consent_version";

export function isPrivacyConsentStored(): boolean {
  try {
    return localStorage.getItem(LS_CONSENT_KEY) === CURRENT_PRIVACY_CONSENT_VERSION;
  } catch {
    return false;
  }
}

export const PrivacyConsentModal: React.FC = () => {
  const {
    initialized,
    settings,
    updateSettings,
  } = useAppStore(
    useShallow((s) => ({
      initialized: s.initialized,
      settings: s.settings,
      updateSettings: s.updateSettings,
    }))
  );
  const isOhos = isOhosRuntime();
  const [allowUpdateCheck, setAllowUpdateCheck] = useState(!isOhos);
  const [submitting, setSubmitting] = useState(false);
  const [legalDocTab, setLegalDocTab] = useState<LegalDocTab | null>(null);

  const alreadyAccepted =
    Boolean(settings.privacyConsentAccepted) || isPrivacyConsentStored();

  if (!initialized || alreadyAccepted) {
    return null;
  }

  const handleAccept = async () => {
    setSubmitting(true);
    try {
      try {
        localStorage.setItem(LS_CONSENT_KEY, CURRENT_PRIVACY_CONSENT_VERSION);
      } catch {
        // ignore storage quota errors
      }
      await updateSettings({
        privacyConsentAccepted: true,
        privacyConsentVersion: CURRENT_PRIVACY_CONSENT_VERSION,
        checkUpdates: isOhos ? false : allowUpdateCheck,
      });
    } catch (err) {
      toast.error(`保存协议同意状态失败：${String(err)}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDecline = () => {
    if (isNativeRuntime()) {
      void bridge.closeWindow();
    } else {
      toast.info("您可随时关闭此预览标签页；继续使用前需先同意用户协议与隐私政策。");
    }
  };

  return (
    <>
    <div className="fixed inset-0 z-[70] bg-black/65 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-[520px] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl overflow-hidden flex flex-col">
        <div className="px-5 py-3.5 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center gap-2">
          <ShieldCheck className="w-4.5 h-4.5 text-[var(--sig-emerald)] shrink-0" />
          <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
            欢迎使用 ArcShell · 隐私保护与用户协议提示
          </h2>
        </div>

        <div className="p-5 space-y-3.5 text-[12px] text-[var(--text-secondary)] leading-relaxed">
          <p className="text-[var(--text-primary)]">
            感谢使用由 <strong>fwpt.cn</strong> 研发的{" "}
            <strong>ArcShell</strong> 跨平台运维工作台。在开始使用前，请确认以下隐私与授权说明：
          </p>

          <ul className="list-disc pl-4 space-y-1.5 text-[11.5px]">
            <li>
              <strong>本地优先、零凭据上传</strong>：您的主机配置、加密密库、已知指纹、命令片段与本地诊断日志仅保存在您的本地设备，<strong>绝不上传任何密码、私钥或终端会话内容</strong>，且不采集用户行为遥测。
            </li>
            <li>
              <strong>联网说明</strong>：除您主动发起的 SSH / Telnet / SFTP 连接外，桌面端仅在您允许检查更新时访问{" "}
              <code className="font-mono-code">fwpt.cn</code> 或 GitHub Releases 公开版本元数据（可在设置或下方随时关闭，物理隔离内网建议关闭）。
            </li>
            <li>
              <strong>开源与商业授权边界</strong>：个人学习与非商业自用依据{" "}
              <code className="font-mono-code">PolyForm Noncommercial 1.0.0</code> 免费使用；企业内部运维/研发及商业用途须先取得书面商业授权。
            </li>
          </ul>

          {!isOhos && (
            <label className="flex items-start gap-2 p-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] cursor-pointer text-[11.5px]">
              <input
                type="checkbox"
                checked={allowUpdateCheck}
                onChange={(e) => setAllowUpdateCheck(e.target.checked)}
                className="mt-0.5 accent-[var(--accent)]"
              />
              <span className="text-[var(--text-primary)]">
                允许桌面端启动时检查公开版本更新（优先访问国内镜像 fwpt.cn，无任何个人数据上报）
              </span>
            </label>
          )}

          <div className="flex flex-wrap items-center gap-4 pt-1 text-[11.5px]">
            <button
              type="button"
              aria-label="在软件内阅读 ArcShell 隐私政策"
              onClick={() => setLegalDocTab("privacy")}
              className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline cursor-pointer"
            >
              <FileText className="w-3 h-3" />
              <span>阅读《ArcShell 隐私政策》</span>
            </button>
            <button
              type="button"
              aria-label="在软件内阅读最终用户许可协议 (EULA)"
              onClick={() => setLegalDocTab("terms")}
              className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline cursor-pointer"
            >
              <FileText className="w-3 h-3" />
              <span>阅读《最终用户许可协议 (EULA)》</span>
            </button>
          </div>
        </div>

        <div className="px-5 py-3 border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={handleDecline}
            className="h-8 px-3.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            {isNativeRuntime() ? "不同意并退出" : "暂不同意"}
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleAccept()}
            className="h-8 px-4 rounded-[6px] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 disabled:opacity-50 text-[12px] font-medium cursor-pointer"
          >
            {submitting ? "保存中..." : "同意并继续使用"}
          </button>
        </div>
      </div>
    </div>
    {legalDocTab && (
      <LegalDocModal initialTab={legalDocTab} onClose={() => setLegalDocTab(null)} />
    )}
    </>
  );
};
