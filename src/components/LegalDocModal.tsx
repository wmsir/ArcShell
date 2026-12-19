import React, { useEffect, useRef, useState } from "react";
import { Check, Copy, FileText, ShieldCheck, X } from "lucide-react";
import { toast } from "sonner";
import { bridge } from "../lib/bridge";
import { useI18n } from "../lib/i18n";
import {
  getArcShellLegalDoc,
  LEGAL_OPERATOR,
  LEGAL_SUPPORT_EMAIL,
  type LegalDocTab,
} from "../lib/legalDocs";

export interface LegalDocModalProps {
  initialTab: LegalDocTab;
  onClose: () => void;
}

export const LegalDocModal: React.FC<LegalDocModalProps> = ({ initialTab, onClose }) => {
  const { locale, t } = useI18n();
  const [activeTab, setActiveTab] = useState<LegalDocTab>(initialTab);
  const [copiedEmail, setCopiedEmail] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, [activeTab]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, [onClose]);

  const doc = getArcShellLegalDoc(activeTab, locale);

  const handleJumpToSection = (sectionId: string) => {
    const container = bodyRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(`[data-section-id="${sectionId}"]`);
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  const handleCopyEmail = async () => {
    try {
      await bridge.copyText(LEGAL_SUPPORT_EMAIL);
    } catch {
      try {
        await navigator.clipboard.writeText(LEGAL_SUPPORT_EMAIL);
      } catch {
        toast.info(t("legal.contactEmailToast", { email: LEGAL_SUPPORT_EMAIL }));
        return;
      }
    }
    setCopiedEmail(true);
    toast.success(t("legal.copiedToast", { email: LEGAL_SUPPORT_EMAIL }));
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => setCopiedEmail(false), 1800);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={doc.title}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-[90] bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-[780px] max-h-[86vh] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {activeTab === "privacy" ? (
              <ShieldCheck className="w-4 h-4 text-[var(--sig-emerald)] shrink-0" />
            ) : (
              <FileText className="w-4 h-4 text-[var(--accent)] shrink-0" />
            )}
            <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">
              {doc.title}
            </h2>
            <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] font-mono-code text-[10.5px] shrink-0">
              {doc.version}
            </span>
          </div>
          <button
            type="button"
            aria-label={t("legal.closeAria")}
            onClick={onClose}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Dual-tab bar + Section quick-jump pills */}
        <div className="px-4 py-2.5 border-b border-[var(--border-hairline)] bg-[var(--bg-void)] space-y-2 shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1 p-0.5 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-hairline)]">
              <button
                type="button"
                aria-label={t("legal.tabPrivacyAria")}
                aria-pressed={activeTab === "privacy"}
                onClick={() => setActiveTab("privacy")}
                className={`h-7 px-3 rounded-[5px] text-[12px] font-medium transition-colors cursor-pointer ${
                  activeTab === "privacy"
                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {t("legal.tabPrivacy")}
              </button>
              <button
                type="button"
                aria-label={t("legal.tabTermsAria")}
                aria-pressed={activeTab === "terms"}
                onClick={() => setActiveTab("terms")}
                className={`h-7 px-3 rounded-[5px] text-[12px] font-medium transition-colors cursor-pointer ${
                  activeTab === "terms"
                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {t("legal.tabTerms")}
              </button>
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              {t("legal.metaDate", { date: doc.updatedAt })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {doc.sections.map((sec) => (
              <button
                key={sec.id}
                type="button"
                aria-label={t("legal.jumpAria", { title: sec.title })}
                onClick={() => handleJumpToSection(sec.id)}
                className="px-2 py-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
              >
                {sec.title}
              </button>
            ))}
          </div>
        </div>

        {/* Scrollable Selectable Body */}
        <div
          ref={bodyRef}
          className="flex-1 overflow-y-auto px-5 py-4 space-y-4 text-[12px] text-[var(--text-secondary)] leading-relaxed select-text"
        >
          <div className="p-3 rounded-[8px] bg-[var(--accent-soft)] border border-[var(--accent)]/30 text-[12px] text-[var(--text-primary)] leading-relaxed">
            {doc.summary}
          </div>

          {doc.sections.map((sec) => (
            <section
              key={sec.id}
              data-section-id={sec.id}
              className="space-y-2 scroll-mt-3"
            >
              <h3 className="text-[13px] font-semibold text-[var(--text-primary)] border-b border-[var(--border-hairline)] pb-1">
                {sec.title}
              </h3>

              {sec.paragraphs?.map((para, idx) => (
                <p key={idx} className="text-[12px] text-[var(--text-secondary)]">
                  {para}
                </p>
              ))}

              {sec.bullets && sec.bullets.length > 0 && (
                <ul className="list-disc pl-5 space-y-1.5 text-[12px] text-[var(--text-secondary)]">
                  {sec.bullets.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              )}

              {sec.table && (
                <div className="overflow-x-auto rounded-[6px] border border-[var(--border-hairline)]">
                  <table className="w-full border-collapse text-[11px] text-left">
                    <thead>
                      <tr className="bg-[var(--bg-elevated)] text-[var(--text-primary)]">
                        {sec.table.headers.map((h) => (
                          <th
                            key={h}
                            className="px-2.5 py-2 font-semibold border-b border-[var(--border-hairline)] whitespace-nowrap"
                          >
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {sec.table.rows.map((row, rIdx) => (
                        <tr
                          key={rIdx}
                          className="border-b last:border-b-0 border-[var(--border-hairline)] odd:bg-[var(--bg-void)]/45"
                        >
                          {row.map((cell, cIdx) => (
                            <td
                              key={cIdx}
                              className="px-2.5 py-2 align-top text-[var(--text-secondary)]"
                            >
                              {cell}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {sec.crossRef && (
                <div className="pt-1">
                  <button
                    type="button"
                    aria-label={sec.crossRef.label}
                    onClick={() => setActiveTab(sec.crossRef!.targetTab)}
                    className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>{sec.crossRef.label}</span>
                  </button>
                </div>
              )}
            </section>
          ))}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)] select-text">
            <span>
              {LEGAL_OPERATOR} · {t("legal.icp")} · {LEGAL_SUPPORT_EMAIL}
            </span>
            <button
              type="button"
              aria-label={t("legal.copyEmailAria", { email: LEGAL_SUPPORT_EMAIL })}
              onClick={() => void handleCopyEmail()}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[11px] text-[var(--text-primary)] cursor-pointer"
            >
              {copiedEmail ? (
                <Check className="w-3 h-3 text-[var(--sig-emerald)]" />
              ) : (
                <Copy className="w-3 h-3 text-[var(--accent)]" />
              )}
              <span>{copiedEmail ? t("legal.copiedEmail") : t("legal.copyEmail")}</span>
            </button>
          </div>
          <button
            type="button"
            aria-label={t("legal.closeAria")}
            onClick={onClose}
            className="h-7 px-4 rounded-[6px] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 text-[12px] font-medium cursor-pointer"
          >
            {t("legal.gotIt")}
          </button>
        </div>
      </div>
    </div>
  );
};
