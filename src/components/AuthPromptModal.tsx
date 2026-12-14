import React, { useEffect, useRef, useState } from "react";
import { Eye, EyeOff, KeyRound, ShieldAlert, X } from "lucide-react";
import { bridge } from "../lib/bridge";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";

export const AuthPromptModal: React.FC = () => {
  const {
    authPrompt,
    authPromptQueue,
    shiftAuthPrompt,
  } = useAppStore(
    useShallow((s) => ({
      authPrompt: s.authPrompt,
      authPromptQueue: s.authPromptQueue,
      shiftAuthPrompt: s.shiftAuthPrompt,
    }))
  );
  const [values, setValues] = useState<string[]>([]);
  const [revealed, setRevealed] = useState<Record<number, boolean>>({});
  const [submitting, setSubmitting] = useState(false);
  const firstInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!authPrompt) return;
    setValues(authPrompt.prompts.map(() => ""));
    setRevealed({});
    setSubmitting(false);
    const t = window.setTimeout(() => firstInputRef.current?.focus(), 40);
    return () => window.clearTimeout(t);
  }, [authPrompt]);

  if (!authPrompt) return null;

  const handleCancel = async () => {
    if (submitting) return;
    setSubmitting(true);
    const id = authPrompt.promptId;
    shiftAuthPrompt(id);
    try {
      await bridge.resolveAuthPrompt(id, null);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    const id = authPrompt.promptId;
    const answers = authPrompt.prompts.map((_, idx) => values[idx] ?? "");
    shiftAuthPrompt(id);
    try {
      await bridge.resolveAuthPrompt(id, answers);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) void handleCancel();
      }}
      className="fixed inset-0 z-[70] bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4"
    >
      <div className="w-full max-w-[440px] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between">
          <div className="flex items-center gap-2 min-w-0">
            <KeyRound className="w-4 h-4 text-[var(--sig-amber)] shrink-0" />
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                {authPrompt.name.trim() || "二次验证 / 交互式认证 (2FA / OTP)"}
              </div>
              <div className="text-[11px] font-mono-code text-[var(--text-muted)] truncate">
                {authPrompt.username}@{authPrompt.host}:{authPrompt.port}
                {authPromptQueue.length > 1 ? ` · 待处理 ${authPromptQueue.length}` : ""}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleCancel()}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
            title="取消认证"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-4 space-y-3.5">
          {authPrompt.instructions.trim() && (
            <div className="p-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[11.5px] text-[var(--text-secondary)] whitespace-pre-wrap leading-relaxed">
              {authPrompt.instructions.trim()}
            </div>
          )}

          <div className="space-y-2.5">
            {authPrompt.prompts.map((item, idx) => {
              const showText = item.echo || Boolean(revealed[idx]);
              return (
                <div key={`${authPrompt.promptId}-${idx}`}>
                  <label className="block text-[11.5px] font-medium text-[var(--text-primary)] mb-1">
                    {item.prompt.trim() || `Verification #${idx + 1}`}
                  </label>
                  <div className="relative">
                    <input
                      ref={idx === 0 ? firstInputRef : undefined}
                      type={showText ? "text" : "password"}
                      value={values[idx] ?? ""}
                      onChange={(e) => {
                        const next = [...values];
                        next[idx] = e.target.value;
                        setValues(next);
                      }}
                      autoComplete="one-time-code"
                      placeholder={item.echo ? "请输入服务端提示内容" : "请输入验证码或动态口令"}
                      className="w-full h-9 pl-3 pr-9 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[13px] font-mono-code text-[var(--text-primary)]"
                    />
                    {!item.echo && (
                      <button
                        type="button"
                        onClick={() =>
                          setRevealed((prev) => ({ ...prev, [idx]: !prev[idx] }))
                        }
                        className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                        tabIndex={-1}
                      >
                        {showText ? (
                          <EyeOff className="w-3.5 h-3.5" />
                        ) : (
                          <Eye className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex items-start gap-2 text-[10.5px] text-[var(--text-muted)] bg-[var(--bg-void)]/60 px-2.5 py-2 rounded-[6px]">
            <ShieldAlert className="w-3.5 h-3.5 text-[var(--sig-amber)] shrink-0 mt-0.5" />
            <span>
              提示：支持堡垒机（JumpServer）、Google Authenticator、Duo 等多轮交互式认证。若常用 6 位 TOTP，可在主机配置中保存加密 TOTP 密钥实现自动填充。
            </span>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => void handleCancel()}
              disabled={submitting}
              className="h-8 px-3 rounded-[6px] border border-[var(--border-hairline)] hover:bg-[var(--bg-hover)] text-[12px] text-[var(--text-secondary)] cursor-pointer"
            >
              取消连接
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="h-8 px-4 rounded-[6px] bg-[var(--accent)] text-[var(--accent-fg)] font-medium text-[12px] hover:opacity-95 cursor-pointer"
            >
              提交验证
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
