import React, { useEffect, useState } from "react";
import { ShieldCheck, X } from "lucide-react";
import { toast } from "sonner";
import { bridge } from "../lib/bridge";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";

export const ChmodModal: React.FC = () => {
  const {
    chmodState,
    setChmodState,
    bumpSftpRefresh,
  } = useAppStore(
    useShallow((s) => ({
      chmodState: s.chmodState,
      setChmodState: s.setChmodState,
      bumpSftpRefresh: s.bumpSftpRefresh,
    }))
  );
  const [octal, setOctal] = useState("644");
  const [recursive, setRecursive] = useState(false);

  useEffect(() => {
    if (chmodState) {
      setOctal(chmodState.octal || "644");
      setRecursive(false);
    }
  }, [chmodState]);

  useEffect(() => {
    if (!chmodState) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setChmodState(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [chmodState, setChmodState]);

  if (!chmodState) return null;

  const bits = parseInt(octal || "0", 8) || 0;
  const toggleBit = (mask: number) => {
    const next = bits ^ mask;
    const special = (next & 0o7000) !== 0 || octal.length === 4;
    setOctal((next & 0o7777).toString(8).padStart(special ? 4 : 3, "0"));
  };

  const handleApply = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await bridge.sftpChmod(chmodState.kind, chmodState.sessionId, chmodState.path, octal, recursive);
      toast.success(recursive ? `权限已递归更新为 ${octal}` : `权限已更新为 ${octal}`);
      bumpSftpRefresh();
      setChmodState(null);
    } catch (err) {
      toast.error(`修改权限失败: ${String(err)}`);
    }
  };

  const roles: Array<{ label: string; r: number; w: number; x: number }> = [
    { label: "所有者 (Owner)", r: 0o400, w: 0o200, x: 0o100 },
    { label: "用户组 (Group)", r: 0o040, w: 0o020, x: 0o010 },
    { label: "其他 (Other)", r: 0o004, w: 0o002, x: 0o001 },
  ];

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setChmodState(null);
      }}
      className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4"
    >
      <form
        onSubmit={handleApply}
        className="w-full max-w-[380px] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl overflow-hidden"
      >
        <div className="px-4 py-2.5 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-primary)]">
            <ShieldCheck className="w-4 h-4 text-[var(--sig-amber)]" />
            修改文件权限
          </span>
          <button
            type="button"
            onClick={() => setChmodState(null)}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <div className="text-[11px] font-mono-code text-[var(--text-secondary)] truncate">
            {chmodState.path}
          </div>

          <div className="space-y-2">
            {roles.map((role) => (
              <div key={role.label} className="flex items-center justify-between text-[12px]">
                <span className="text-[var(--text-primary)]">{role.label}</span>
                <div className="flex items-center gap-3">
                  {[
                    ["读", role.r],
                    ["写", role.w],
                    ["执行", role.x],
                  ].map(([lbl, mask]) => (
                    <label key={String(lbl)} className="flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={(bits & Number(mask)) !== 0}
                        onChange={() => toggleBit(Number(mask))}
                        className="accent-[var(--accent)]"
                      />
                      <span className="text-[11.5px] text-[var(--text-secondary)]">{lbl}</span>
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-[var(--border-hairline)]">
            <span className="text-[12px] text-[var(--text-secondary)]">八进制模式</span>
            <input
              type="text"
              maxLength={4}
              value={octal}
              onChange={(e) => setOctal(e.target.value.replace(/[^0-7]/g, ""))}
              className="w-20 h-8 px-2 text-center rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[13px] text-[var(--accent)] outline-none"
            />
          </div>
          <label className="flex items-center gap-2 text-[11.5px] text-[var(--text-secondary)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={recursive}
              onChange={(e) => setRecursive(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span>若是目录，递归应用到所有子目录与文件 (chmod -R)</span>
          </label>
        </div>

        <div className="px-4 py-2.5 border-t border-[var(--border-hairline)] flex justify-end gap-2 bg-[var(--bg-elevated)]/50">
          <button
            type="button"
            onClick={() => setChmodState(null)}
            className="h-7 px-3 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-secondary)] cursor-pointer"
          >
            取消
          </button>
          <button
            type="submit"
            className="h-7 px-3.5 rounded-[5px] bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold cursor-pointer"
          >
            应用权限
          </button>
        </div>
      </form>
    </div>
  );
};
