import React, { useState } from "react";
import { FileText, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { bridge, isNativeRuntime, isOhosRuntime } from "../lib/bridge";
import { useI18n } from "../lib/i18n";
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

function renderRichTokens(
  template: string,
  renderers: Record<string, React.ReactNode>
): React.ReactNode[] {
  return template.split(/(\{[a-zA-Z0-9_.]+\})/g).map((part, idx) => {
    const match = part.match(/^\{([a-zA-Z0-9_.]+)\}$/);
    if (match && Object.prototype.hasOwnProperty.call(renderers, match[1])) {
      return <React.Fragment key={idx}>{renderers[match[1]]}</React.Fragment>;
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const PrivacyConsentModal: React.FC = () => {
  const { t } = useI18n();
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
      toast.error(t("consent.saveFailed", { error: String(err) }));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDecline = () => {
    if (isNativeRuntime()) {
      void bridge.closeWindow();
    } else {
      toast.info(t("consent.webDeclineHint"));
    }
  };

  return (
    <>
    <div className="fixed inset-0 z-[70] bg-black/65 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-[520px] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl overflow-hidden flex flex-col">
        <div className="px-5 py-3.5 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center gap-2">
          <ShieldCheck className="w-4.5 h-4.5 text-[var(--sig-emerald)] shrink-0" />
          <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
            {t("consent.title")}
          </h2>
        </div>

        <div className="p-5 space-y-3.5 text-[12px] text-[var(--text-secondary)] leading-relaxed">
          <p className="text-[var(--text-primary)]">
            {renderRichTokens(t("consent.intro"), {
              operator: <strong>fwpt.cn</strong>,
              app: <strong>ArcShell</strong>,
            })}
          </p>

          <ul className="list-disc pl-4 space-y-1.5 text-[11.5px]">
            <li>
              <strong>{t("consent.bulletLocalTitle")}</strong>:{" "}
              {t("consent.bulletLocalBody")}
            </li>
            <li>
              <strong>{t("consent.bulletNetTitle")}</strong>:{" "}
              {renderRichTokens(t("consent.bulletNetBody"), {
                domain: <code className="font-mono-code">fwpt.cn</code>,
              })}
            </li>
            <li>
              <strong>{t("consent.bulletLicTitle")}</strong>:{" "}
              {renderRichTokens(t("consent.bulletLicBody"), {
                license: <code className="font-mono-code">PolyForm Noncommercial 1.0.0</code>,
              })}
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
                {t("consent.allowUpdateCheck")}
              </span>
            </label>
          )}

          <div className="flex flex-wrap items-center gap-4 pt-1 text-[11.5px]">
            <button
              type="button"
              aria-label={t("consent.readPrivacy")}
              onClick={() => setLegalDocTab("privacy")}
              className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline cursor-pointer"
            >
              <FileText className="w-3 h-3" />
              <span>{t("consent.readPrivacy")}</span>
            </button>
            <button
              type="button"
              aria-label={t("consent.readTerms")}
              onClick={() => setLegalDocTab("terms")}
              className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline cursor-pointer"
            >
              <FileText className="w-3 h-3" />
              <span>{t("consent.readTerms")}</span>
            </button>
          </div>
        </div>

        <div className="px-5 py-3 border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={handleDecline}
            className="h-8 px-3.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            {isNativeRuntime() ? t("consent.declineExit") : t("consent.declineLater")}
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleAccept()}
            className="h-8 px-4 rounded-[6px] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 disabled:opacity-50 text-[12px] font-medium cursor-pointer"
          >
            {submitting ? t("consent.saving") : t("consent.accept")}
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
