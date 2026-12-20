import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  ExternalLink,
  Server,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { formatApprovalHeadline, getMcpToolMeta } from "../generated/mcpCatalog";
import { bridge } from "../lib/bridge";
import { useI18n } from "../lib/i18n";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import type { McpApprovalScope, McpRiskLevel } from "../types";

const RISK_META: Record<
  McpRiskLevel,
  { label: string; badgeClass: string; borderClass: string }
> = {
  critical: {
    label: "严重风险 CRITICAL",
    badgeClass: "bg-[var(--sig-crimson)]/15 text-[var(--sig-crimson)] border-[var(--sig-crimson)]/40",
    borderClass: "border-[var(--sig-crimson)]/50",
  },
  high: {
    label: "高风险 HIGH",
    badgeClass: "bg-[var(--sig-amber)]/15 text-[var(--sig-amber)] border-[var(--sig-amber)]/40",
    borderClass: "border-[var(--sig-amber)]/50",
  },
  medium: {
    label: "中风险 MEDIUM",
    badgeClass: "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/35",
    borderClass: "border-[var(--border-strong)]",
  },
  low: {
    label: "低风险 LOW",
    badgeClass: "bg-[var(--sig-emerald)]/15 text-[var(--sig-emerald)] border-[var(--sig-emerald)]/35",
    borderClass: "border-[var(--border-strong)]",
  },
};

export const McpApprovalModal: React.FC = () => {
  const {
    mcpApprovalPrompt,
    mcpApprovalQueue,
    shiftMcpApprovalPrompt,
    refreshSettingsFromBackend,
  } = useAppStore(
    useShallow((s) => ({
      mcpApprovalPrompt: s.mcpApprovalPrompt,
      mcpApprovalQueue: s.mcpApprovalQueue,
      shiftMcpApprovalPrompt: s.shiftMcpApprovalPrompt,
      refreshSettingsFromBackend: s.refreshSettingsFromBackend,
    }))
  );
  const { locale } = useI18n();
  const [remainingSec, setRemainingSec] = useState(120);
  const [submitting, setSubmitting] = useState(false);
  const [showRawPreview, setShowRawPreview] = useState(true);
  const resolvedPromptIdRef = useRef<string | null>(null);

  const respond = useCallback(
    async (scope: McpApprovalScope) => {
      if (!mcpApprovalPrompt || submitting) return;
      const promptId = mcpApprovalPrompt.promptId;
      if (resolvedPromptIdRef.current === promptId) return;
      resolvedPromptIdRef.current = promptId;
      setSubmitting(true);
      try {
        await bridge.mcpResolveApproval(promptId, scope);
        shiftMcpApprovalPrompt(promptId);
        if (scope === "command_pattern") {
          void refreshSettingsFromBackend();
          toast.success("已批准并记住同类安全操作规则");
        } else if (scope === "deny") {
          toast.info("已拒绝本次 AI 操作请求");
        }
      } catch (err) {
        if (resolvedPromptIdRef.current === promptId) {
          resolvedPromptIdRef.current = null;
        }
        toast.error(`提交审批结果失败：${String(err)}`);
      } finally {
        setSubmitting(false);
      }
    },
    [mcpApprovalPrompt, refreshSettingsFromBackend, shiftMcpApprovalPrompt, submitting]
  );

  useEffect(() => {
    if (!mcpApprovalPrompt) return;
    const promptId = mcpApprovalPrompt.promptId;
    setShowRawPreview(
      mcpApprovalPrompt.riskLevel === "high" || mcpApprovalPrompt.riskLevel === "critical"
    );
    const calc = () => {
      const elapsed = Math.floor((Date.now() - mcpApprovalPrompt.createdAtMs) / 1000);
      return Math.max(0, (mcpApprovalPrompt.timeoutSec || 120) - elapsed);
    };
    setRemainingSec(calc());
    const timer = window.setInterval(() => {
      const next = calc();
      setRemainingSec(next);
      if (next <= 0) {
        window.clearInterval(timer);
        if (resolvedPromptIdRef.current !== promptId) {
          resolvedPromptIdRef.current = promptId;
          void bridge.mcpResolveApproval(promptId, "deny").catch(() => {});
          shiftMcpApprovalPrompt(promptId);
        }
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [mcpApprovalPrompt, shiftMcpApprovalPrompt]);

  useEffect(() => {
    if (!mcpApprovalPrompt) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        void respond("deny");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mcpApprovalPrompt, respond]);

  if (!mcpApprovalPrompt) return null;

  const risk = RISK_META[mcpApprovalPrompt.riskLevel] ?? RISK_META.medium;
  const toolMeta = getMcpToolMeta(mcpApprovalPrompt.tool);
  const previewOneLine = (mcpApprovalPrompt.commandPreview || "")
    .replace(/\s+/g, " ")
    .trim();
  const compactSummary =
    previewOneLine.length > 88 ? `${previewOneLine.slice(0, 88)}...` : previewOneLine;
  const catalogLang: "zh" | "en" =
    locale === "zh-CN" || locale === "zh-TW" ? "zh" : "en";
  const plainHeadline = formatApprovalHeadline(
    mcpApprovalPrompt.tool,
    mcpApprovalPrompt.clientName || (catalogLang === "zh" ? "AI 客户端" : "AI Client"),
    mcpApprovalPrompt.hostLabel || (catalogLang === "zh" ? "目标主机" : "Target Host"),
    compactSummary,
    catalogLang
  );

  return (
    <div className="fixed inset-0 z-[65] bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div
        className={`w-full max-w-[580px] bg-[var(--bg-surface)] border ${risk.borderClass} rounded-[10px] shadow-2xl overflow-hidden flex flex-col`}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {mcpApprovalPrompt.riskLevel === "critical" ? (
              <ShieldAlert className="w-4.5 h-4.5 text-[var(--sig-crimson)] shrink-0" />
            ) : mcpApprovalPrompt.riskLevel === "high" ? (
              <AlertTriangle className="w-4.5 h-4.5 text-[var(--sig-amber)] shrink-0" />
            ) : (
              <ShieldCheck className="w-4.5 h-4.5 text-[var(--accent)] shrink-0" />
            )}
            <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
              AI / MCP 操作人工审批确认
            </span>
            <span
              className={`px-1.5 py-0.5 rounded border text-[10px] font-mono-code font-semibold shrink-0 ${risk.badgeClass}`}
            >
              {risk.label}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {mcpApprovalQueue.length > 1 && (
              <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] text-[10.5px] font-mono-code">
                待审批 1 / {mcpApprovalQueue.length}
              </span>
            )}
            <span className="flex items-center gap-1 text-[11px] font-mono-code text-[var(--text-muted)]">
              <Clock className="w-3 h-3" />
              {remainingSec}s
            </span>
          </div>
        </div>

        {/* Body */}
        <div className="p-4 space-y-3 text-[12px]">
          {/* Plain-Chinese Human Summary Banner (from single-source MCP catalog) */}
          <div className="p-3 rounded-[7px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] space-y-1">
            <div className="text-[12.5px] font-semibold text-[var(--text-primary)] leading-snug break-words">
              {plainHeadline}
            </div>
            {toolMeta && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
                <span>{locale === "zh-CN" || locale === "zh-TW" ? toolMeta.summary.zh : toolMeta.summary.en}</span>
                <button
                  type="button"
                  onClick={() => void bridge.openUrl(toolMeta.docsUrl)}
                  className="inline-flex items-center gap-0.5 text-[10.5px] text-[var(--accent)] hover:underline cursor-pointer shrink-0"
                >
                  <span>查看工具说明</span>
                  <ExternalLink className="w-2.5 h-2.5" />
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-2.5 rounded-[7px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[11.5px]">
            <div className="flex items-center gap-1.5 min-w-0">
              <Cpu className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span className="text-[var(--text-muted)] shrink-0">AI 客户端：</span>
              <span className="font-mono-code text-[var(--text-primary)] truncate">
                {mcpApprovalPrompt.clientName || "unknown"}
              </span>
            </div>
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[var(--text-muted)] shrink-0">调用工具：</span>
              <span className="text-[var(--text-primary)] font-medium truncate">
                {toolMeta
                  ? locale === "zh-CN" || locale === "zh-TW"
                    ? toolMeta.title.zh
                    : toolMeta.title.en
                  : mcpApprovalPrompt.tool}
              </span>
              <code className="font-mono-code text-[10.5px] text-[var(--accent)] shrink-0">
                ({mcpApprovalPrompt.tool})
              </code>
            </div>
            <div className="sm:col-span-2 flex flex-wrap items-center gap-1.5 min-w-0">
              <Server className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
              <span className="text-[var(--text-muted)] shrink-0">目标主机：</span>
              <span className="font-mono-code text-[var(--text-primary)] break-all">
                {mcpApprovalPrompt.hostLabel}
              </span>
              {mcpApprovalPrompt.hostGroup && (
                <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[10px] text-[var(--text-secondary)]">
                  {mcpApprovalPrompt.hostGroup}
                </span>
              )}
              {mcpApprovalPrompt.hostTags.map((tag) => (
                <span
                  key={tag}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono-code ${
                    /prod|生产|线上/i.test(tag)
                      ? "bg-[var(--sig-crimson)]/15 text-[var(--sig-crimson)] font-semibold"
                      : "bg-[var(--accent-soft)] text-[var(--accent)]"
                  }`}
                >
                  #{tag}
                </span>
              ))}
            </div>
          </div>

          {mcpApprovalPrompt.riskReasons.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {mcpApprovalPrompt.riskReasons.map((reason) => (
                <span
                  key={reason}
                  className="px-2 py-0.5 rounded-[5px] bg-[var(--sig-amber)]/12 border border-[var(--sig-amber)]/30 text-[11px] text-[var(--sig-amber)]"
                >
                  ⚠ {reason}
                </span>
              ))}
            </div>
          )}

          <div className="space-y-1">
            <button
              type="button"
              onClick={() => setShowRawPreview((v) => !v)}
              className="flex items-center gap-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium cursor-pointer"
            >
              {showRawPreview ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
              <span>{showRawPreview ? "收起原始命令与参数明细" : "展开原始命令与参数明细"}</span>
            </button>
            {showRawPreview && (
              <pre className="p-3 rounded-[7px] bg-[var(--bg-void)] border border-[var(--border-strong)] font-mono-code text-[11.5px] text-[var(--text-primary)] max-h-[200px] overflow-auto whitespace-pre-wrap break-all leading-relaxed">
                {mcpApprovalPrompt.commandPreview || "(empty)"}
              </pre>
            )}
          </div>

          <p className="text-[11px] text-[var(--text-muted)]">
            请核对上方目标主机与命令内容；若超时未确认（{remainingSec} 秒）将自动拒绝执行并记入哈希链审计日志。
          </p>
        </div>

        {/* Footer with 4 Approval Scopes + Deny */}
        <div className="px-4 py-3 border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)]/60 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            disabled={submitting}
            onClick={() => void respond("deny")}
            className="h-8 px-3.5 rounded-[6px] bg-[var(--sig-crimson)]/12 border border-[var(--sig-crimson)]/40 text-[var(--sig-crimson)] hover:bg-[var(--sig-crimson)] hover:text-white text-[12px] font-semibold flex items-center gap-1 cursor-pointer transition-colors"
          >
            <X className="w-3.5 h-3.5" />
            <span>拒绝执行</span>
          </button>

          <div className="flex flex-wrap items-center gap-1.5">
            {mcpApprovalPrompt.allowRememberPattern && mcpApprovalPrompt.suggestedPattern && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void respond("command_pattern")}
                title={`记住规则：${mcpApprovalPrompt.tool} "${mcpApprovalPrompt.suggestedPattern}"`}
                className="h-8 px-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-strong)] hover:border-[var(--accent)] text-[11.5px] text-[var(--text-primary)] cursor-pointer"
              >
                记住同类 ({mcpApprovalPrompt.suggestedPattern})
              </button>
            )}
            {mcpApprovalPrompt.allowHost30m && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void respond("host_30m")}
                className="h-8 px-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-strong)] hover:border-[var(--accent)] text-[11.5px] text-[var(--text-primary)] cursor-pointer"
              >
                本主机 30 分钟
              </button>
            )}
            <button
              type="button"
              disabled={submitting}
              onClick={() => void respond("session")}
              className="h-8 px-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-strong)] hover:border-[var(--accent)] text-[11.5px] text-[var(--text-primary)] cursor-pointer"
            >
              本次会话
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void respond("once")}
              className="h-8 px-3.5 rounded-[6px] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 text-[12px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>仅批准本次</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
