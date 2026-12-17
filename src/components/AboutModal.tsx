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
import { bridge, isOhosRuntime, isTauriRuntime } from "../lib/bridge";
import {
  checkForUpdates,
  DOMESTIC_DOWNLOAD_PAGE,
  formatAssetSize,
  getCachedUpdateResult,
  subscribeUpdateResult,
  type UpdateCheckResult,
} from "../lib/updater";
import type { LegalDocTab } from "../lib/legalDocs";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import type { AppMeta, LicenseStatus, UpdateChannel } from "../types";
import { LegalDocModal } from "./LegalDocModal";

const THIRD_PARTY_NOTICES_URL =
  "https://github.com/wmsir/ArcShell/blob/main/THIRD-PARTY-NOTICES.md";
const COMMERCIAL_LICENSE_URL =
  "https://github.com/wmsir/ArcShell/blob/main/COMMERCIAL-LICENSE.md";

export const AboutModal: React.FC = () => {
  const {
    aboutOpen,
    setAboutOpen,
    setFeedbackModalOpen,
    settings,
    updateSettings,
  } = useAppStore(
    useShallow((s) => ({
      aboutOpen: s.aboutOpen,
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
  const [showLicBox, setShowLicBox] = useState(false);
  const licFileRef = useRef<HTMLInputElement>(null);
  const [checking, setChecking] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(() =>
    getCachedUpdateResult()
  );
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [exportingDiag, setExportingDiag] = useState(false);
  const [legalDocTab, setLegalDocTab] = useState<LegalDocTab | null>(null);

  const isOhos = isOhosRuntime();
  const isDesktop = isTauriRuntime();
  const currentVersion =
    meta?.version || (typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.9.1");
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
      return;
    }
    void bridge
      .getAppMeta()
      .then((m) => setMeta(m))
      .catch(() => {});
    void bridge
      .getLicenseStatus()
      .then((st) => setLicenseStatus(st))
      .catch(() => {});
  }, [aboutOpen]);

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

  const handleCheckUpdate = async () => {
    setChecking(true);
    setUpdateError(null);
    try {
      const res = await checkForUpdates(currentVersion, channel);
      setUpdateResult(res);
      if (res.hasUpdate) {
        toast.info(`发现新版本 v${res.latestVersion}（来源：${res.source === "fwpt" ? "fwpt.cn 国内镜像" : "GitHub Releases"}）`);
      } else {
        toast.success(`当前已是最新版本 (v${res.currentVersion})`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setUpdateError(`检查更新失败：${msg}`);
      toast.error(`检查更新失败：${msg}`);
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
        toast.success(`已导出脱敏诊断报告 → ${saved}`);
      }
    } catch (err) {
      toast.error(`导出诊断报告失败：${String(err)}`);
    } finally {
      setExportingDiag(false);
    }
  };

  const handleActivateLicense = async (raw?: string) => {
    const token = (raw ?? licenseDraft).trim();
    if (!token) {
      toast.error("请先粘贴或导入 Ed25519 商业授权码");
      return;
    }
    setActivatingLic(true);
    try {
      const next = await bridge.activateLicense(token);
      setLicenseStatus(next);
      setLicenseDraft("");
      setShowLicBox(false);
      toast.success(next.message || "商业授权已激活");
    } catch (err) {
      toast.error(`授权激活失败：${String(err)}`);
    } finally {
      setActivatingLic(false);
    }
  };

  const handleRemoveLicense = async () => {
    try {
      const next = await bridge.removeLicense();
      setLicenseStatus(next);
      toast.info("已移除本地商业授权文件，恢复为个人非商业版");
    } catch (err) {
      toast.error(`移除授权失败：${String(err)}`);
    }
  };

  const licenseBadge = (() => {
    if (licenseStatus?.state === "active" && licenseStatus.commercialAllowed) {
      const label =
        licenseStatus.edition === "enterprise"
          ? "企业商业授权"
          : licenseStatus.edition === "team"
          ? "团队商业版"
          : "个人商业 Pro 版";
      return {
        text: label,
        cls: "bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)]",
      };
    }
    if (licenseStatus?.state === "expired") {
      return {
        text: "商业授权已到期",
        cls: "bg-[var(--sig-crimson)]/12 border-[var(--sig-crimson)]/40 text-[var(--sig-crimson)]",
      };
    }
    return {
      text: "个人非商业免费版（商用需付费）",
      cls: "bg-[var(--sig-emerald)]/12 border-[var(--sig-emerald)]/30 text-[var(--sig-emerald)]",
    };
  })();

  const modeLabel = isOhos
    ? "HarmonyOS 原生端"
    : !isDesktop
    ? "浏览器演示预览"
    : meta?.portable
    ? "绿色便携模式 (<exe>/config)"
    : "标准安装版 (系统 AppData)";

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
              关于 ArcShell · 版本更新与本地诊断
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
                  跨平台 SSH / Telnet 终端、SFTP 双栏文件传输与服务器实时监控工作台
                </p>
              </div>
              <span className={`px-2 py-0.5 rounded-[5px] border text-[10.5px] font-medium whitespace-nowrap ${licenseBadge.cls}`}>
                {licenseBadge.text}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 pt-2 border-t border-[var(--border-hairline)] text-[11px] text-[var(--text-secondary)]">
              <div>
                应用标识：<code className="font-mono-code text-[var(--text-primary)]">{meta?.identifier || "cn.fwpt.arcshell"}</code>
              </div>
              <div>
                运行平台：<code className="font-mono-code text-[var(--text-primary)]">{meta ? `${meta.os} / ${meta.arch}` : "detecting..."}</code>
              </div>
              <div className="sm:col-span-2">
                运行形态：<span className="text-[var(--text-primary)]">{modeLabel}</span>
              </div>
              <div className="sm:col-span-2">
                版权主体：<span className="text-[var(--text-primary)]">fwpt.cn（陕ICP备2026025219号-1）</span>
              </div>
              <div className="sm:col-span-2 text-[10.5px] text-[var(--text-muted)]">
                遵循 PolyForm Noncommercial 1.0.0 协议：个人非商业免费；企业内部运维、商业项目交付及 AI/MCP 插件商用须付费授权（
                <code className="font-mono-code text-[var(--accent)]">admin@fwpt.cn</code>）
              </div>
            </div>
          </div>

          {/* Commercial Ed25519 Offline License Section */}
          <div className="p-3.5 rounded-[8px] bg-[var(--bg-void)] border border-[var(--border-hairline)] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                <Award className="w-3.5 h-3.5 text-[var(--sig-amber)]" />
                <span>商业授权与离线激活 (Ed25519)</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void bridge.openUrl(COMMERCIAL_LICENSE_URL)}
                  className="inline-flex items-center gap-0.5 text-[11px] text-[var(--accent)] hover:underline cursor-pointer"
                >
                  <span>商用报价与条款</span>
                  <ExternalLink className="w-2.5 h-2.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowLicBox((v) => !v)}
                  className="h-6 px-2.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-strong)] hover:border-[var(--accent)] text-[11px] font-medium text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
                >
                  <KeyRound className="w-3 h-3 text-[var(--accent)]" />
                  <span>{showLicBox ? "收起激活框" : "导入/激活授权码"}</span>
                </button>
              </div>
            </div>

            <div className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
              {licenseStatus?.message ||
                "当前为个人非商业免费版（PolyForm Noncommercial 1.0.0）；企业或商业用途请购买商业授权。"}
            </div>

            {licenseStatus?.state === "active" && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 p-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--accent)]/30 text-[11px]">
                <div>
                  授权主体：<span className="font-semibold text-[var(--text-primary)]">{licenseStatus.licensee}</span>
                </div>
                <div>
                  授权编号：<code className="font-mono-code text-[var(--accent)]">{licenseStatus.licenseId}</code>
                </div>
                <div>
                  席位规模：
                  <span className="text-[var(--text-primary)]">
                    {licenseStatus.seats === 0 ? "站点不限席位" : `${licenseStatus.seats ?? 1} 席位`}
                  </span>
                </div>
                <div>
                  有效期：
                  <span className="text-[var(--text-primary)]">
                    {licenseStatus.daysRemaining == null
                      ? "永久授权"
                      : `剩余 ${licenseStatus.daysRemaining} 天`}
                  </span>
                </div>
                <div className="sm:col-span-2 pt-1 flex justify-end">
                  <button
                    type="button"
                    onClick={() => void handleRemoveLicense()}
                    className="inline-flex items-center gap-1 text-[10.5px] text-[var(--text-muted)] hover:text-[var(--sig-crimson)] cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>移除本地授权</span>
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[var(--text-muted)]">
              <div className="flex items-center gap-1.5 min-w-0">
                <span>本机设备指纹：</span>
                <code className="font-mono-code text-[var(--text-primary)]">
                  {licenseStatus?.machineFingerprint || "computing..."}
                </code>
              </div>
              {licenseStatus?.machineFingerprint && (
                <button
                  type="button"
                  onClick={() => {
                    void bridge.copyText(licenseStatus.machineFingerprint);
                    toast.success("已复制本机设备指纹，可随采购邮件发送至 admin@fwpt.cn");
                  }}
                  className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline cursor-pointer shrink-0"
                >
                  <Copy className="w-3 h-3" />
                  <span>复制设备指纹</span>
                </button>
              )}
            </div>

            {showLicBox && (
              <div className="space-y-2 pt-2 border-t border-[var(--border-hairline)]">
                <textarea
                  rows={3}
                  value={licenseDraft}
                  onChange={(e) => setLicenseDraft(e.target.value)}
                  placeholder="粘贴激活码（AS-XXXX-XXXX-XXXX-XXXX）或离线证书（ARCSHELL-LIC-V1.<payload>.<signature>）..."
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
                          .catch((err) => toast.error(`读取授权文件失败：${String(err)}`));
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => licFileRef.current?.click()}
                      className="h-7 px-2.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[11px] text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
                    >
                      <Upload className="w-3 h-3 text-[var(--accent)]" />
                      <span>选择 .lic 授权文件</span>
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={activatingLic}
                    onClick={() => void handleActivateLicense()}
                    className="h-7 px-3.5 rounded-[5px] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 disabled:opacity-50 text-[11.5px] font-semibold cursor-pointer"
                  >
                    {activatingLic ? "验签中..." : "立即离线激活"}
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
                <span>版本更新（优先国内镜像 fwpt.cn，自动回退 GitHub）</span>
              </div>
            </div>

            {isOhos ? (
              <p className="text-[11.5px] text-[var(--text-secondary)]">
                当前为 HarmonyOS 原生端，请通过华为应用市场官方渠道获取版本更新。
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
                      <span>启动时检查更新</span>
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
                      <option value="stable">稳定通道 (stable)</option>
                      <option value="beta">预览通道 (beta)</option>
                    </select>
                  </div>

                  <button
                    type="button"
                    disabled={checking}
                    onClick={() => void handleCheckUpdate()}
                    className="h-7 px-3 rounded-[5px] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 disabled:opacity-50 text-[11.5px] font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${checking ? "animate-spin" : ""}`} />
                    <span>{checking ? "检查中..." : "检查更新"}</span>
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
                          ? `重要安全更新：建议立即升级至 v${updateResult.latestVersion}`
                          : updateResult.hasUpdate
                          ? `发现新版本：v${updateResult.latestVersion}`
                          : `当前已是最新版本 (v${updateResult.currentVersion})`}
                      </span>
                      <span className="text-[10.5px] font-mono-code text-[var(--text-muted)]">
                        {updateResult.source === "fwpt" ? "fwpt.cn" : "GitHub"} · {updateResult.channel}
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
                              下载安装包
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
                          <span>打开发布页面</span>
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
              <span>本地诊断日志与崩溃记录（自动脱敏 · 绝不自动上传）</span>
            </div>
            <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
              遇到连接失败或闪退时，可一键导出包含近期运行日志与崩溃堆栈的纯文本诊断报告。导出前系统已自动过滤密码、私钥 PEM、Bearer Token 与代理凭据。
            </p>
            {meta?.logsDir && (
              <div className="text-[10.5px] font-mono-code text-[var(--text-muted)] truncate">
                日志目录：{meta.logsDir}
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
                <span>{exportingDiag ? "正在生成..." : "导出脱敏诊断包"}</span>
              </button>
              {isDesktop && (
                <button
                  type="button"
                  onClick={() =>
                    void bridge
                      .openLogsDir()
                      .catch((err) => toast.error(`打开日志目录失败：${String(err)}`))
                  }
                  className="h-7 px-3 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-1.5 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>打开日志目录</span>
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
              <span>产品官网</span>
            </button>
            <button
              type="button"
              aria-label="在软件内查看隐私政策"
              onClick={() => setLegalDocTab("privacy")}
              className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline cursor-pointer"
            >
              <FileText className="w-3 h-3" />
              <span>隐私政策</span>
            </button>
            <button
              type="button"
              aria-label="在软件内查看用户协议 (EULA)"
              onClick={() => setLegalDocTab("terms")}
              className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline cursor-pointer"
            >
              <FileText className="w-3 h-3" />
              <span>用户协议 (EULA)</span>
            </button>
            <button
              type="button"
              onClick={() => void bridge.openUrl(THIRD_PARTY_NOTICES_URL)}
              className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline cursor-pointer"
            >
              <ExternalLink className="w-3 h-3" />
              <span>第三方开源声明</span>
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
              <span>意见反馈 / 官方工单</span>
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
