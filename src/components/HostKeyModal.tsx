import React, { useEffect, useState } from "react";
import { AlertTriangle, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { bridge } from "../lib/bridge";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";

export const HostKeyModal: React.FC = () => {
  const {
    hostKeyPrompt,
    hostKeyQueue,
    shiftHostKeyPrompt,
  } = useAppStore(
    useShallow((s) => ({
      hostKeyPrompt: s.hostKeyPrompt,
      hostKeyQueue: s.hostKeyQueue,
      shiftHostKeyPrompt: s.shiftHostKeyPrompt,
    }))
  );
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setSubmitting(false);
  }, [hostKeyPrompt?.promptId]);

  if (!hostKeyPrompt) return null;

  const respond = async (trust: boolean) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await bridge.resolveHostKeyPrompt(hostKeyPrompt.promptId, trust);
      shiftHostKeyPrompt(hostKeyPrompt.promptId);
    } catch (err) {
      toast.error(`提交指纹确认失败: ${String(err)}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-[460px] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {hostKeyPrompt.mismatch ? (
              <ShieldAlert className="w-4 h-4 text-[var(--sig-crimson)]" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-[var(--sig-amber)]" />
            )}
            <span className="text-[13px] font-semibold text-[var(--text-primary)]">
              {hostKeyPrompt.mismatch
                ? "警告：远程主机密钥指纹已发生变化！"
                : "验证远程主机公钥指纹"}
            </span>
          </div>
          {hostKeyQueue.length > 1 && (
            <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] text-[10.5px] font-mono-code shrink-0">
              待确认 1 / {hostKeyQueue.length}
            </span>
          )}
        </div>

        <div className="p-4 space-y-3 text-[12px] text-[var(--text-secondary)]">
          <p>
            正在连接{" "}
            <span className="font-mono-code text-[var(--text-primary)]">
              {hostKeyPrompt.host}:{hostKeyPrompt.port}
            </span>
          </p>
          <div className="p-2.5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] space-y-1 break-all">
            <div>算法: {hostKeyPrompt.algorithm}</div>
            <div className="text-[var(--accent)]">当前指纹: {hostKeyPrompt.fingerprint}</div>
            {hostKeyPrompt.previousFingerprint && (
              <div className="text-[var(--sig-crimson)]">
                历史指纹: {hostKeyPrompt.previousFingerprint}
              </div>
            )}
          </div>
          <p className="text-[11.5px]">
            {hostKeyPrompt.mismatch
              ? "若非服务器重装或轮换密钥，请拒绝连接以防中间人攻击。"
              : "是否信任该指纹并将其添加到本地 known_hosts？"}
          </p>
        </div>

        <div className="px-4 py-2.5 border-t border-[var(--border-hairline)] flex justify-end gap-2 bg-[var(--bg-elevated)]/50">
          <button
            type="button"
            disabled={submitting}
            onClick={() => void respond(false)}
            className="h-7 px-3 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-secondary)] disabled:opacity-50 cursor-pointer"
          >
            拒绝连接
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void respond(true)}
            className={`h-7 px-3.5 rounded-[5px] text-[12px] font-semibold disabled:opacity-50 cursor-pointer ${
              hostKeyPrompt.mismatch
                ? "bg-[var(--sig-crimson)] text-white"
                : "bg-[var(--accent)] text-[var(--accent-fg)]"
            }`}
          >
            信任并继续
          </button>
        </div>
      </div>
    </div>
  );
};
