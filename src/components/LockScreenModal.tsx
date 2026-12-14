import React, { useEffect, useRef, useState } from "react";
import { Lock, ShieldCheck } from "lucide-react";
import { bridge } from "../lib/bridge";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";

export const LockScreenModal: React.FC = () => {
  const {
    appLocked,
    setAppLocked,
    settings,
  } = useAppStore(
    useShallow((s) => ({
      appLocked: s.appLocked,
      setAppLocked: s.setAppLocked,
      settings: s.settings,
    }))
  );
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!appLocked) return;
    setPin("");
    setError("");
    const t = window.setTimeout(() => inputRef.current?.focus(), 40);
    return () => window.clearTimeout(t);
  }, [appLocked]);

  if (!appLocked || !settings.appLockPinHash) return null;

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pin.trim() || checking) return;
    setChecking(true);
    setError("");
    try {
      const ok = await bridge.verifyAppLockPin(pin);
      if (ok) {
        setPin("");
        setAppLocked(false);
      } else {
        setError("解锁口令不正确，请重试");
        setPin("");
        inputRef.current?.focus();
      }
    } catch (err) {
      setError(`校验失败：${String(err)}`);
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[95] bg-[var(--bg-void)]/95 backdrop-blur-md flex items-center justify-center p-4">
      <div className="w-full max-w-[380px] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[12px] shadow-2xl p-6 space-y-4">
        <div className="flex flex-col items-center text-center space-y-2">
          <div className="w-12 h-12 rounded-full bg-[var(--accent-soft)] border border-[var(--accent)]/40 flex items-center justify-center text-[var(--accent)]">
            <Lock className="w-6 h-6" />
          </div>
          <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
            ArcShell 工作台已锁定
          </h2>
          <p className="text-[11.5px] text-[var(--text-secondary)]">
            为保护活跃 SSH 会话与凭据密库，请输入解锁口令继续操作
          </p>
        </div>

        <form onSubmit={(e) => void handleUnlock(e)} className="space-y-3">
          <div>
            <input
              ref={inputRef}
              type="password"
              value={pin}
              onChange={(e) => {
                setPin(e.target.value);
                if (error) setError("");
              }}
              placeholder="输入解锁口令 / PIN"
              autoComplete="current-password"
              className="w-full h-10 px-3 rounded-[7px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[13px] text-center tracking-widest text-[var(--text-primary)]"
            />
            {error && (
              <div className="mt-1.5 text-[11px] text-[var(--sig-crimson)] text-center">
                {error}
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={checking || !pin.trim()}
            className="w-full h-9 rounded-[7px] bg-[var(--accent)] text-[var(--accent-fg)] font-medium text-[12.5px] flex items-center justify-center gap-1.5 hover:opacity-95 disabled:opacity-50 cursor-pointer"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>{checking ? "Argon2id 校验中..." : "解锁工作台"}</span>
          </button>
        </form>
      </div>
    </div>
  );
};
