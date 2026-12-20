import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Info,
  KeyRound,
  MessageSquarePlus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { APP_VERSION } from "../lib/appVersion";
import { bridge, isOhosRuntime, isTauriRuntime } from "../lib/bridge";
import { useI18n } from "../lib/i18n";
import { localizeLicenseError } from "../lib/licenseLease";
import {
  checkForUpdates,
  DOMESTIC_DOWNLOAD_PAGE,
  formatAssetSize,
  getCachedUpdateResult,
  localizeUpdaterError,
  subscribeUpdateResult,
  type UpdateCheckResult,
} from "../lib/updater";
import type { LegalDocTab } from "../lib/legalDocs";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import type { AppMeta, LicenseStatus, UpdateChannel } from "../types";
import { LegalDocModal } from "./LegalDocModal";

const THIRD_PARTY_NOTICES_URL = "https://fwpt.cn/arcshell-terms.html";
const COMMERCIAL_LICENSE_URL = "https://fwpt.cn/arcshell.html#pricing";

export interface AboutModalProps {
  initialExpandLicense?: boolean;
}

export const AboutModal: React.FC<AboutModalProps> = ({ initialExpandLicense = false }) => {
  const { locale, t } = useI18n();
  const {
    aboutOpen,
    aboutExpandLicense,
    setAboutOpen,
    setFeedbackModalOpen,
    settings,
    updateSettings,
  } = useAppStore(
    useShallow((s) => ({
      aboutOpen: s.aboutOpen,
      aboutExpandLicense: s.aboutExpandLicense,
      setAboutOpen: s.setAboutOpen,
      setFeedbackModalOpen: s.setFeedbackModalOpen,
      settings: s.settings,
      updateSettings: s.updateSettings,
    }))
  );
  const [meta, setMeta] = useState<AppMeta | null>(null);
  const [licenseStatus, setLicenseStatus] = useState<LicenseStatus | null>(null);
  const [licenseDraft, setLicenseDraft] = useState("");
  const [activatingLic, setActivatingLic] = useState(false);
  const [removingLic, setRemovingLic] = useState(false);
  const [confirmRemoveLic, setConfirmRemoveLic] = useState(false);
  const [showLicBox, setShowLicBox] = useState(false);
  const licFileRef = useRef<HTMLInputElement>(null);
  const licTextareaRef = useRef<HTMLTextAreaElement>(null);
  const [checking, setChecking] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(() =>
    getCachedUpdateResult()
  );
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [exportingDiag, setExportingDiag] = useState(false);
  const [legalDocTab, setLegalDocTab] = useState<LegalDocTab | null>(null);

  const isOhos = isOhosRuntime();
  const isDesktop = isTauriRuntime();
  const currentVersion = meta?.version || APP_VERSION;
  const channel: UpdateChannel = settings.updateChannel === "beta" ? "beta" : "stable";
  const autoCheck = settings.checkUpdates !== false;

  useEffect(() => {
    return subscribeUpdateResult((next) => {
      if (next) setUpdateResult(next);
    });
  }, []);

  useEffect(() => {
    if (!aboutOpen) {
      setLegalDocTab(null);
      setConfirmRemoveLic(false);
      setShowLicBox(false);
      return;
    }
    const shouldExpand = Boolean(initialExpandLicense || aboutExpandLicense);
    if (shouldExpand) {
      setShowLicBox(true);
    }
    let disposed = false;
    let focusTimer: number | null = null;
    if (shouldExpand) {
      focusTimer = window.setTimeout(() => {
        if (!disposed) {
          licTextareaRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
          licTextareaRef.current?.focus();
        }
      }, 60);
    }
    let unsubLicense: (() => void) | null = null;
    void bridge
      .getAppMeta()
      .then((m) => {
        if (!disposed) setMeta(m);
      })
      .catch(() => {});
    void bridge
      .getLicenseStatus()
      .then((st) => {
        if (!disposed) setLicenseStatus(st);
      })
      .catch(() => {});
    void bridge
      .subscribeLicenseUpdated((st) => {
        if (!disposed) setLicenseStatus(st);
      })
      .then((fn) => {
        if (disposed) fn();
        else unsubLicense = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      if (focusTimer !== null) window.clearTimeout(focusTimer);
      unsubLicense?.();
    };
  }, [aboutOpen, aboutExpandLicense, initialExpandLicense]);

  useEffect(() => {
    if (!aboutOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !legalDocTab) {
        e.preventDefault();
        setAboutOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [aboutOpen, legalDocTab, setAboutOpen]);

  if (!aboutOpen) return null;

  const formatError = (err: unknown) => (err instanceof Error ? err.message : String(err));

  const handleCheckUpdate = async () => {
    setChecking(true);
    setUpdateError(null);
    try {
      const res = await checkForUpdates(currentVersion, channel);
      setUpdateResult(res);
      if (res.hasUpdate) {
        const source =
          res.source === "fwpt" ? t("about.update.sourceFwpt") : t("about.update.sourceGithub");
        toast.info(t("about.update.newVersionToast", { version: res.latestVersion, source }));
      } else {
        toast.success(t("about.update.upToDate", { version: res.currentVersion }));
      }
    } catch (err) {
      const msg = localizeUpdaterError(err, locale);
      const formatted = t("about.update.checkFailed", { error: msg });
      setUpdateError(formatted);
      toast.error(formatted);
    } finally {
      setChecking(false);
    }
  };

  const handleExportDiagnostics = async () => {
    setExportingDiag(true);
    try {
      const report = await bridge.exportDiagnosticsReport();
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      const saved = await bridge.saveTextWithPicker(
        `arcshell-diagnostics-${stamp}.txt`,
        report,
        [{ name: "Diagnostics Report", extensions: ["txt", "log"] }]
      );
      if (saved) {
        toast.success(t("about.diag.exportedToast", { path: saved }));
      }
    } catch (err) {
      toast.error(t("about.diag.exportFailed", { error: formatError(err) }));
    } finally {
      setExportingDiag(false);
    }
  };

  const handleActivateLicense = async (raw?: string) => {
    const token = (raw ?? licenseDraft).trim();
    if (!token) {
      toast.error(t("about.license.emptyError"));
      return;
    }
    setActivatingLic(true);
    try {
      const next = await bridge.activateLicense(token);
      setLicenseStatus(next);
      setLicenseDraft("");
      setShowLicBox(false);
      toast.success(t("about.license.activatedToast"));
    } catch (err) {
      toast.error(t("about.license.activateFailed", { error: localizeLicenseError(err, locale) }));
    } finally {
      setActivatingLic(false);
    }
  };

  const handleRemoveLicense = async () => {
    if (removingLic) return;
    setRemovingLic(true);
    try {
      const next = await bridge.removeLicense();
      setLicenseStatus(next);
      setConfirmRemoveLic(false);
      toast.info(t("about.license.removedToast"));
    } catch (err) {
      toast.error(t("about.license.removeFailed", { error: localizeLicenseError(err, locale) }));
    } finally {
      setRemovingLic(false);
    }
  };

  const activeEditionLabel =
    licenseStatus?.edition === "enterprise"
      ? t("about.license.badgeEnterprise")
      : licenseStatus?.edition === "team"
      ? t("about.license.badgeTeam")
      : t("about.license.badgePro");

  const licenseBadge = (() => {
    if (licenseStatus?.state === "active" && licenseStatus.commercialAllowed) {
      return {
        text: activeEditionLabel,
        cls: "bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)]",
      };
    }
    if (licenseStatus?.state === "expired") {
      return {
        text: t("about.license.badgeExpired"),
        cls: "bg-[var(--sig-crimson)]/12 border-[var(--sig-crimson)]/40 text-[var(--sig-crimson)]",
      };
    }
    return {
      text: t("about.license.badgeFree"),
      cls: "bg-[var(--sig-emerald)]/12 border-[var(--sig-emerald)]/30 text-[var(--sig-emerald)]",
    };
  })();

  const licenseSummaryText = (() => {
    if (!licenseStatus || licenseStatus.state === "community_noncommercial") {
      return t("about.license.defaultMessage");
    }
    if (licenseStatus.state === "active") {
      const licensee = licenseStatus.licensee || "-";
      return licenseStatus.daysRemaining == null
        ? t("about.license.activeSummaryPerpetual", {
            edition: activeEditionLabel,
            licensee,
          })
        : t("about.license.activeSummaryDays", {
            edition: activeEditionLabel,
            licensee,
            days: licenseStatus.daysRemaining,
          });
    }
    if (licenseStatus.state === "expired") {
      return t("about.license.expiredMessage");
    }
    return licenseStatus.message
      ? localizeLicenseError(licenseStatus.message, locale)
      : t("about.license.defaultMessage");
  })();

  const modeLabel = isOhos
    ? t("about.mode.ohos")
    : !isDesktop
    ? t("about.mode.browser")
    : meta?.portable
    ? t("about.mode.portable")
    : t("about.mode.installed");

  return (
    <>
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setAboutOpen(false);
      }}
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-[620px] max-h-[88vh] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Info className="w-4 h-4 text-[var(--accent)]" />
            <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
              {t("about.title")}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setAboutOpen(false)}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-4 overflow-y-auto text-[12px]">
          {/* Product Identity & License Card */}
          <div className="p-3.5 rounded-[8px] bg-[var(--bg-void)] border border-[var(--border-hairline)] space-y-2.5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-[16px] font-semibold text-[var(--text-primary)]">
                    ArcShell
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] font-mono-code text-[11px] font-semibold">
                    v{currentVersion}
                  </span>
                </div>
                <p className="text-[11.5px] text-[var(--text-secondary)] mt-0.5">
                  {t("about.tagline")}
                </p>
              </div>
              <span className={`px-2 py-0.5 rounded-[5px] border text-[10.5px] font-medium whitespace-nowrap ${licenseBadge.cls}`}>
                {licenseBadge.text}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 pt-2 border-t border-[var(--border-hairline)] text-[11px] text-[var(--text-secondary)]">
              <div>
                {t("about.appIdLabel")}{" "}
                <code className="font-mono-code text-[var(--text-primary)]">{meta?.identifier || "cn.fwpt.arcshell"}</code>
              </div>
              <div>
                {t("about.platformLabel")}{" "}
                <code className="font-mono-code text-[var(--text-primary)]">
                  {meta ? `${meta.os} / ${meta.arch}` : t("about.platformDetecting")}
                </code>
              </div>
              <div className="sm:col-span-2">
                {t("about.modeLabel")}{" "}
                <span className="text-[var(--text-primary)]">{modeLabel}</span>
              </div>
              <div className="sm:col-span-2">
                {t("about.copyrightLabel")}{" "}
                <span className="text-[var(--text-primary)]">{t("about.copyrightValue")}</span>
              </div>
              <div className="sm:col-span-2 text-[10.5px] text-[var(--text-muted)]">
                {t("about.licenseSummaryPrefix")}
                <code className="font-mono-code text-[var(--accent)]">admin@fwpt.cn</code>
                {t("about.licenseSummarySuffix")}
              </div>
            </div>
          </div>

          {/* Commercial License Section (Online AS-/FWP- Suite Pass + Ed25519 Offline) */}
          <div className="p-3.5 rounded-[8px] bg-[var(--bg-void)] border border-[var(--border-hairline)] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                <Award className="w-3.5 h-3.5 text-[var(--sig-amber)]" />
                <span>{t("about.license.sectionTitle")}</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void bridge.openUrl(COMMERCIAL_LICENSE_URL)}
                  className="inline-flex items-center gap-0.5 text-[11px] text-[var(--accent)] hover:underline cursor-pointer"
                >
                  <span>{t("about.license.pricingLink")}</span>
                  <ExternalLink className="w-2.5 h-2.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowLicBox((v) => !v)}
                  className="h-6 px-2.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-strong)] hover:border-[var(--accent)] text-[11px] font-medium text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
                >
                  <KeyRound className="w-3 h-3 text-[var(--accent)]" />
                  <span>{showLicBox ? t("about.license.hideBox") : t("about.license.openBox")}</span>
                </button>
              </div>
            </div>

            <div className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
              {licenseSummaryText}
            </div>

            {licenseStatus?.state === "active" && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 p-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--accent)]/30 text-[11px]">
                <div>
                  {t("about.license.licenseeLabel")}{" "}
                  <span className="font-semibold text-[var(--text-primary)]">{licenseStatus.licensee}</span>
                </div>
                <div>
                  {t("about.license.licenseIdLabel")}{" "}
                  <code className="font-mono-code text-[var(--accent)]">{licenseStatus.licenseId}</code>
                </div>
                <div>
                  {t("about.license.seatsLabel")}{" "}
                  <span className="text-[var(--text-primary)]">
                    {licenseStatus.seats === 0
                      ? t("about.license.seatsUnlimited")
                      : t("about.license.seatsCount", { count: licenseStatus.seats ?? 1 })}
                  </span>
                </div>
                <div>
                  {t("about.license.validityLabel")}{" "}
                  <span className="text-[var(--text-primary)]">
                    {licenseStatus.daysRemaining == null
                      ? t("about.license.perpetual")
                      : t("about.license.daysRemaining", { days: licenseStatus.daysRemaining })}
                  </span>
                </div>
                <div className="sm:col-span-2 pt-1 flex flex-wrap items-center justify-end gap-2">
                  {confirmRemoveLic ? (
                    <>
                      <span className="text-[10.5px] text-[var(--sig-crimson)]">
                        {t("about.license.confirmRemoveHint")}
                      </span>
                      <button
                        type="button"
                        disabled={removingLic}
                        onClick={() => void handleRemoveLicense()}
                        className="h-6 px-2 rounded bg-[var(--sig-crimson)] text-white hover:brightness-110 disabled:opacity-50 text-[10.5px] font-medium cursor-pointer"
                      >
                        {removingLic ? t("about.license.removing") : t("about.license.confirmRemove")}
                      </button>
                      <button
                        type="button"
                        disabled={removingLic}
                        onClick={() => setConfirmRemoveLic(false)}
                        className="h-6 px-2 rounded border border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50 text-[10.5px] cursor-pointer"
                      >
                        {t("about.license.cancel")}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={removingLic}
                      onClick={() => setConfirmRemoveLic(true)}
                      className="inline-flex items-center gap-1 text-[10.5px] text-[var(--text-muted)] hover:text-[var(--sig-crimson)] disabled:opacity-50 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>{t("about.license.removeBtn")}</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[var(--text-muted)]">
              <div className="flex items-center gap-1.5 min-w-0">
                <span>{t("about.license.fingerprintLabel")}</span>
                <code className="font-mono-code text-[var(--text-primary)]">
                  {licenseStatus?.machineFingerprint || t("about.license.fingerprintComputing")}
                </code>
              </div>
              {licenseStatus?.machineFingerprint && (
                <button
                  type="button"
                  onClick={() => {
                    void bridge.copyText(licenseStatus.machineFingerprint);
                    toast.success(t("about.license.fingerprintCopied"));
                  }}
                  className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline cursor-pointer shrink-0"
                >
                  <Copy className="w-3 h-3" />
                  <span>{t("about.license.copyFingerprint")}</span>
                </button>
              )}
            </div>

            {showLicBox && (
              <div className="space-y-2 pt-2 border-t border-[var(--border-hairline)]">
                <p className="text-[10.5px] text-[var(--text-muted)]">
                  {t("about.license.formatsHint")}
                </p>
                <textarea
                  ref={licTextareaRef}
                  rows={3}
                  value={licenseDraft}
                  onChange={(e) => setLicenseDraft(e.target.value)}
                  placeholder={t("about.license.placeholder")}
                  className="w-full p-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-strong)] font-mono-code text-[11px] text-[var(--text-primary)] outline-none resize-y"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <input
                      ref={licFileRef}
                      type="file"
                      accept=".lic,.txt"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (!file) return;
                        void file
                          .text()
                          .then((txt) => {
                            setLicenseDraft(txt.trim());
                            return handleActivateLicense(txt.trim());
                          })
                          .catch((err) =>
                            toast.error(t("about.license.readFileFailed", { error: formatError(err) }))
                          );
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => licFileRef.current?.click()}
                      className="h-7 px-2.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[11px] text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
                    >
                      <Upload className="w-3 h-3 text-[var(--accent)]" />
                      <span>{t("about.license.chooseFileBtn")}</span>
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={activatingLic}
                    onClick={() => void handleActivateLicense()}
                    className="h-7 px-3.5 rounded-[5px] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 disabled:opacity-50 text-[11.5px] font-semibold cursor-pointer"
                  >
                    {activatingLic ? t("about.license.activating") : t("about.license.activateBtn")}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Update Check Section */}
          <div className="p-3.5 rounded-[8px] bg-[var(--bg-void)] border border-[var(--border-hairline)] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                <RefreshCw className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>{t("about.update.sectionTitle")}</span>
              </div>
            </div>

            {isOhos ? (
              <p className="text-[11.5px] text-[var(--text-secondary)]">
                {t("about.update.ohosNote")}
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoCheck}
                        onChange={(e) => void updateSettings({ checkUpdates: e.target.checked })}
                        className="accent-[var(--accent)]"
                      />
                      <span>{t("about.update.autoCheckLabel")}</span>
                    </label>
                    <select
                      value={channel}
                      onChange={(e) =>
                        void updateSettings({
                          updateChannel: e.target.value === "beta" ? "beta" : "stable",
                        })
                      }
                      className="h-7 px-2 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[11.5px] text-[var(--text-primary)] outline-none"
                    >
                      <option value="stable">{t("about.update.channelStable")}</option>
                      <option value="beta">{t("about.update.channelBeta")}</option>
                    </select>
                  </div>

                  <button
                    type="button"
                    disabled={checking}
                    onClick={() => void handleCheckUpdate()}
                    className="h-7 px-3 rounded-[5px] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 disabled:opacity-50 text-[11.5px] font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${checking ? "animate-spin" : ""}`} />
                    <span>{checking ? t("about.update.checking") : t("about.update.checkBtn")}</span>
                  </button>
                </div>

                {updateError && (
                  <div className="p-2 rounded-[6px] bg-[var(--sig-crimson)]/10 border border-[var(--sig-crimson)]/30 text-[11px] text-[var(--sig-crimson)]">
                    {updateError}
                  </div>
                )}

                {updateResult && (
                  <div
                    className={`p-2.5 rounded-[6px] border space-y-1.5 text-[11.5px] ${
                      updateResult.mandatoryUpgrade
                        ? "bg-[var(--sig-crimson)]/10 border-[var(--sig-crimson)]/35"
                        : updateResult.hasUpdate
                        ? "bg-[var(--accent-soft)] border-[var(--accent)]/35"
                        : "bg-[var(--sig-emerald)]/10 border-[var(--sig-emerald)]/30"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                        {updateResult.mandatoryUpgrade ? (
                          <AlertTriangle className="w-3.5 h-3.5 text-[var(--sig-crimson)]" />
                        ) : updateResult.hasUpdate ? (
                          <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5 text-[var(--sig-emerald)]" />
                        )}
                        {updateResult.mandatoryUpgrade
                          ? t("about.update.mandatoryTitle", { version: updateResult.latestVersion })
                          : updateResult.hasUpdate
                          ? t("about.update.availableTitle", { version: updateResult.latestVersion })
                          : t("about.update.upToDate", { version: updateResult.currentVersion })}
                      </span>
                      <span className="text-[10.5px] font-mono-code text-[var(--text-muted)]">
                        {updateResult.source === "fwpt" ? "fwpt.cn" : t("about.update.sourceFwpt")} · {updateResult.channel}
                      </span>
                    </div>
                    {updateResult.releaseNotes && (
                      <p className="text-[11px] text-[var(--text-secondary)] whitespace-pre-line line-clamp-4">
                        {updateResult.releaseNotes}
                      </p>
                    )}
                    {updateResult.hasUpdate && (
                      <div className="flex flex-wrap items-center gap-3 pt-0.5">
                        {updateResult.assetUrl && (
                          <button
                            type="button"
                            onClick={() => void bridge.openUrl(updateResult.assetUrl!)}
                            className="h-7 px-3 rounded-[5px] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 inline-flex items-center gap-1.5 text-[11.5px] font-medium cursor-pointer"
                          >
                            <Download className="w-3 h-3" />
                            <span>
                              {t("about.update.downloadBtn")}
                              {formatAssetSize(updateResult.assetSize)
                                ? ` (${formatAssetSize(updateResult.assetSize)})`
                                : ""}
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void bridge.openUrl(updateResult.releaseUrl)}
                          className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>{t("about.update.openReleaseBtn")}</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Diagnostics & Logs Section */}
          <div className="p-3.5 rounded-[8px] bg-[var(--bg-void)] border border-[var(--border-hairline)] space-y-2.5">
            <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
              <ShieldCheck className="w-3.5 h-3.5 text-[var(--sig-emerald)]" />
              <span>{t("about.diag.sectionTitle")}</span>
            </div>
            <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
              {t("about.diag.description")}
            </p>
            {meta?.logsDir && (
              <div className="text-[10.5px] font-mono-code text-[var(--text-muted)] truncate">
                {t("about.diag.logsDirLabel")} {meta.logsDir}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={exportingDiag}
                onClick={() => void handleExportDiagnostics()}
                className="h-7 px-3 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-strong)] hover:border-[var(--accent)] text-[11.5px] font-medium text-[var(--text-primary)] flex items-center gap-1.5 cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>{exportingDiag ? t("about.diag.exporting") : t("about.diag.exportBtn")}</span>
              </button>
              {isDesktop && (
                <button
                  type="button"
                  onClick={() =>
                    void bridge
                      .openLogsDir()
                      .catch((err) =>
                        toast.error(t("about.diag.openLogsFailed", { error: formatError(err) }))
                      )
                  }
                  className="h-7 px-3 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-1.5 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>{t("about.diag.openLogsBtn")}</span>
                </button>
              )}
            </div>
          </div>

          {/* Compliance & Support Links */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-[11.5px]">
            <button
              type="button"
              onClick={() => void bridge.openUrl(DOMESTIC_DOWNLOAD_PAGE)}
              className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline cursor-pointer"
            >
              <ExternalLink className="w-3 h-3" />
              <span>{t("about.links.website")}</span>
            </button>
            <button
              type="button"
              aria-label={t("about.links.privacyAria")}
              onClick={() => setLegalDocTab("privacy")}
              className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline cursor-pointer"
            >
              <FileText className="w-3 h-3" />
              <span>{t("about.links.privacy")}</span>
            </button>
            <button
              type="button"
              aria-label={t("about.links.termsAria")}
              onClick={() => setLegalDocTab("terms")}
              className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline cursor-pointer"
            >
              <FileText className="w-3 h-3" />
              <span>{t("about.links.terms")}</span>
            </button>
            <button
              type="button"
              onClick={() => void bridge.openUrl(THIRD_PARTY_NOTICES_URL)}
              className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline cursor-pointer"
            >
              <ExternalLink className="w-3 h-3" />
              <span>{t("about.links.notices")}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setAboutOpen(false);
                setFeedbackModalOpen(true);
              }}
              className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline cursor-pointer"
            >
              <MessageSquarePlus className="w-3 h-3" />
              <span>{t("about.links.feedback")}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
    {legalDocTab && (
      <LegalDocModal initialTab={legalDocTab} onClose={() => setLegalDocTab(null)} />
    )}
    </>
  );
};
