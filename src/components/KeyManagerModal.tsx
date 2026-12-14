import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { bridge, isOhosRuntime } from "../lib/bridge";
import { formatDateShort } from "../lib/format";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import type { GenerateKeyRequest, SshKeyInfo } from "../types";

export const KeyManagerModal: React.FC = () => {
  const {
    keyManagerOpen,
    setKeyManagerOpen,
    tabs,
    activeTabId,
    sessions,
  } = useAppStore(
    useShallow((s) => ({
      keyManagerOpen: s.keyManagerOpen,
      setKeyManagerOpen: s.setKeyManagerOpen,
      tabs: s.tabs,
      activeTabId: s.activeTabId,
      sessions: s.sessions,
    }))
  );

  const [keys, setKeys] = useState<SshKeyInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [deployingId, setDeployingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);

  const [name, setName] = useState("arcshell_ed25519");
  const [algorithm, setAlgorithm] = useState<GenerateKeyRequest["algorithm"]>("ed25519");
  const [passphrase, setPassphrase] = useState("");
  const [comment, setComment] = useState("arcshell@workstation");
  const [saveToSshDir, setSaveToSshDir] = useState(() => !isOhosRuntime());

  const remoteSessions = useMemo(
    () =>
      Object.values(sessions).filter(
        (s) =>
          (s.kind === "ssh" || s.kind === "demo") &&
          s.status === "connected" &&
          s.protocol !== "telnet" &&
          s.protocol !== "serial"
      ),
    [sessions]
  );

  const activeTab = tabs.find((t) => t.id === activeTabId);
  const activeRemoteSession =
    activeTab &&
    (activeTab.kind === "ssh" || activeTab.kind === "demo") &&
    activeTab.protocol !== "telnet" &&
    activeTab.protocol !== "serial"
      ? sessions[activeTab.primarySessionId]
      : undefined;

  const [targetSessionId, setTargetSessionId] = useState(
    () => activeRemoteSession?.sessionId ?? remoteSessions[0]?.sessionId ?? ""
  );

  useEffect(() => {
    if (activeRemoteSession?.sessionId) {
      setTargetSessionId(activeRemoteSession.sessionId);
    }
  }, [activeRemoteSession?.sessionId]);

  useEffect(() => {
    if (remoteSessions.length > 0 && !remoteSessions.some((s) => s.sessionId === targetSessionId)) {
      setTargetSessionId(remoteSessions[0].sessionId);
    }
  }, [remoteSessions, targetSessionId]);

  const loadKeys = useCallback(async () => {
    setLoading(true);
    try {
      const list = await bridge.listSshKeys();
      setKeys(list);
    } catch (err) {
      toast.error(`读取密钥列表失败: ${String(err)}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (keyManagerOpen) {
      setConfirmDeletePath(null);
      void loadKeys();
    }
  }, [keyManagerOpen, loadKeys]);

  useEffect(() => {
    if (!keyManagerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setConfirmDeletePath(null);
        setKeyManagerOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keyManagerOpen, setKeyManagerOpen]);

  if (!keyManagerOpen) return null;

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      toast.error("请输入密钥名称");
      return;
    }
    setGenerating(true);
    try {
      const created = await bridge.generateSshKey({
        name: name.trim(),
        algorithm,
        passphrase: passphrase || undefined,
        comment: comment.trim() || undefined,
        saveToSshDir,
      });
      setKeys((prev) => [created, ...prev.filter((k) => k.path !== created.path)]);
      setPassphrase("");
      toast.success(`已生成 ${created.algorithm} 密钥: ${created.name}`);
    } catch (err) {
      toast.error(`生成密钥失败: ${String(err)}`);
    } finally {
      setGenerating(false);
    }
  };

  const handleCopyPub = async (k: SshKeyInfo) => {
    await bridge.copyText(k.publicKey);
    setCopiedId(k.id);
    setTimeout(() => setCopiedId((cur) => (cur === k.id ? null : cur)), 1500);
    toast.success(`已复制 ${k.name}.pub 公钥`);
  };

  const handleDelete = async (k: SshKeyInfo) => {
    try {
      await bridge.deleteSshKey(k.path);
      setConfirmDeletePath(null);
      setKeys((prev) => prev.filter((item) => item.path !== k.path));
      toast.success(`已删除密钥 ${k.name}`);
    } catch (err) {
      toast.error(`删除密钥失败: ${String(err)}`);
    }
  };

  const handleDeploy = async (k: SshKeyInfo) => {
    const sid = targetSessionId || remoteSessions[0]?.sessionId;
    if (!sid) {
      toast.error("请先连接一台 SSH 服务器再部署公钥");
      return;
    }
    setDeployingId(k.id);
    try {
      await bridge.deploySshKey(sid, k.publicKey);
      const label = sessions[sid]?.label || sid;
      toast.success(`已将 ${k.name} 公钥部署至 ${label} (~/.ssh/authorized_keys)`);
    } catch (err) {
      toast.error(`部署公钥失败: ${String(err)}`);
    } finally {
      setDeployingId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4">
      <div className="w-full max-w-[740px] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl overflow-hidden flex flex-col max-h-[84vh]">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[var(--sig-amber)]" />
            <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
              用户密钥管理 (User Key Manager &amp; ssh-copy-id)
            </h2>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void loadKeys()}
              className="p-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
              title="刷新密钥列表"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={() => setKeyManagerOpen(false)}
              className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-4 overflow-y-auto space-y-4">
          {/* Generate New Keypair Form */}
          <form
            onSubmit={handleGenerate}
            className="p-3 rounded-[8px] bg-[var(--bg-elevated)]/50 border border-[var(--border-hairline)] space-y-2.5"
          >
            <div className="text-[12px] font-medium text-[var(--text-primary)] flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>生成新 SSH 密钥对</span>
            </div>

            <div className="grid grid-cols-12 gap-2.5">
              <div className="col-span-4">
                <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                  密钥名称 *
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="id_ed25519_prod"
                  className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[12px] font-mono-code text-[var(--text-primary)]"
                />
              </div>

              <div className="col-span-3">
                <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                  加密算法
                </label>
                <select
                  value={algorithm}
                  onChange={(e) => setAlgorithm(e.target.value as GenerateKeyRequest["algorithm"])}
                  className="w-full h-8 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-primary)] outline-none"
                >
                  <option value="ed25519">Ed25519 (推荐)</option>
                  <option value="ecdsa-p256">ECDSA NIST P-256</option>
                  <option value="ecdsa-p384">ECDSA NIST P-384</option>
                  <option value="rsa2048">RSA 2048</option>
                  <option value="rsa4096">RSA 4096</option>
                </select>
              </div>

              <div className="col-span-5">
                <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                  密钥注释 (Comment)
                </label>
                <input
                  type="text"
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="ops@company.com"
                  className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] font-mono-code text-[var(--text-primary)] outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-12 gap-2.5 items-end">
              <div className="col-span-5">
                <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                  私钥保护口令 (Passphrase，可选)
                </label>
                <input
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="留空则不设置口令"
                  className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-primary)] outline-none"
                />
              </div>

              <div className="col-span-4 h-8 flex items-center">
                <label className="flex items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={saveToSshDir}
                    disabled={isOhosRuntime()}
                    onChange={(e) => setSaveToSshDir(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>
                    {isOhosRuntime()
                      ? "保存至应用沙箱托管目录 (config/keys)"
                      : "保存至 ~/.ssh 目录"}
                  </span>
                </label>
              </div>

              <div className="col-span-3 flex justify-end">
                <button
                  type="submit"
                  disabled={generating}
                  className="w-full h-8 px-3 rounded-[5px] bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold hover:brightness-110 disabled:opacity-50 cursor-pointer"
                >
                  {generating ? "生成中..." : "生成密钥对"}
                </button>
              </div>
            </div>
          </form>

          {/* Target session bar for ssh-copy-id */}
          <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)]">
            <span className="text-[11.5px] text-[var(--text-secondary)] shrink-0">
              一键部署目标会话 (ssh-copy-id):
            </span>
            <select
              value={targetSessionId}
              onChange={(e) => setTargetSessionId(e.target.value)}
              disabled={remoteSessions.length === 0}
              className="flex-1 max-w-[360px] h-7 px-2 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[11.5px] text-[var(--text-primary)] outline-none"
            >
              {remoteSessions.length === 0 ? (
                <option value="">暂无已连接的 SSH 会话</option>
              ) : (
                remoteSessions.map((s) => (
                  <option key={s.sessionId} value={s.sessionId}>
                    {s.label} ({s.hostLabel})
                  </option>
                ))
              )}
            </select>
          </div>

          {/* Keys List */}
          <div className="space-y-2">
            {keys.map((k) => (
              <div
                key={k.id}
                className="p-3 rounded-[7px] bg-[var(--bg-void)]/80 border border-[var(--border-hairline)] space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                        {k.name}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] text-[10px] font-mono-code">
                        {k.algorithm}
                      </span>
                      {k.encrypted && (
                        <span className="px-1.5 py-0.5 rounded bg-[var(--sig-amber)]/15 text-[var(--sig-amber)] text-[10px] flex items-center gap-1">
                          <Lock className="w-2.5 h-2.5" />
                          <span>口令保护</span>
                        </span>
                      )}
                      <span className="text-[10px] text-[var(--text-muted)]">
                        {k.managed ? "ArcShell 托管" : "~/.ssh 本地"} · {formatDateShort(k.createdAt)}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono-code text-[var(--text-muted)] truncate">
                      {k.path} · {k.fingerprint}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleCopyPub(k)}
                      className="h-7 px-2.5 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] text-[11px] text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
                      title="复制 .pub 公钥文本"
                    >
                      {copiedId === k.id ? (
                        <Check className="w-3 h-3 text-[var(--sig-emerald)]" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      <span>复制公钥</span>
                    </button>

                    <button
                      type="button"
                      disabled={remoteSessions.length === 0 || deployingId === k.id}
                      onClick={() => void handleDeploy(k)}
                      className="h-7 px-2.5 rounded-[5px] bg-[var(--sig-emerald)]/15 border border-[var(--sig-emerald)]/40 text-[var(--sig-emerald)] hover:bg-[var(--sig-emerald)]/25 disabled:opacity-45 text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                      title="一键写入目标服务器 ~/.ssh/authorized_keys"
                    >
                      <Send className="w-3 h-3" />
                      <span>{deployingId === k.id ? "部署中..." : "部署到当前会话"}</span>
                    </button>

                    {confirmDeletePath === k.path ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleDelete(k)}
                          className="h-7 px-2 rounded-[5px] bg-[var(--sig-crimson)] text-white text-[10.5px] font-semibold cursor-pointer"
                        >
                          确认删除
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeletePath(null)}
                          className="h-7 px-2 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[10.5px] text-[var(--text-secondary)] cursor-pointer"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeletePath(k.path)}
                        className="p-1.5 rounded-[5px] hover:bg-[var(--sig-crimson)]/15 text-[var(--sig-crimson)] cursor-pointer"
                        title="删除密钥文件"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="px-2 py-1 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] font-mono-code text-[10.5px] text-[var(--text-secondary)] truncate">
                  {k.publicKey}
                </div>
              </div>
            ))}

            {keys.length === 0 && !loading && (
              <div className="py-8 text-center text-[12px] text-[var(--text-muted)]">
                暂未发现 SSH 密钥，请在上方生成新的 Ed25519 / RSA 密钥对。
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
