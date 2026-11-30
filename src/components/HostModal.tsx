import React, { useEffect, useState } from "react";
import { FolderOpen, KeyRound, Lock, Shield, X } from "lucide-react";
import { bridge } from "../lib/bridge";
import { useAppStore } from "../store/useAppStore";
import type { AuthType } from "../types";

const COLOR_SWATCHES = ["#38BDF8", "#10B981", "#F59E0B", "#A78BFA", "#F43F5E", "#94A3B8"];

export const HostModal: React.FC = () => {
  const { hostModalOpen, editingHost, closeHostModal, saveHost, hosts } = useAppStore();

  const [name, setName] = useState("");
  const [group, setGroup] = useState("Production");
  const [host, setHost] = useState("");
  const [port, setPort] = useState(22);
  const [username, setUsername] = useState("root");
  const [authType, setAuthType] = useState<AuthType>("password");
  const [password, setPassword] = useState("");
  const [privateKeyPath, setPrivateKeyPath] = useState("");
  const [privateKeyPem, setPrivateKeyPem] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [jumpHostId, setJumpHostId] = useState("");
  const [colorTag, setColorTag] = useState("#38BDF8");
  const [keepaliveSec, setKeepaliveSec] = useState(15);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!hostModalOpen) return;
    if (editingHost) {
      setName(editingHost.name);
      setGroup(editingHost.group);
      setHost(editingHost.host);
      setPort(editingHost.port);
      setUsername(editingHost.username);
      setAuthType(editingHost.authType);
      setPassword("");
      setPrivateKeyPath(editingHost.privateKeyPath ?? "");
      setPrivateKeyPem("");
      setPassphrase("");
      setJumpHostId(editingHost.jumpHostId ?? "");
      setColorTag(editingHost.colorTag || "#38BDF8");
      setKeepaliveSec(editingHost.keepaliveSec || 15);
      setNotes(editingHost.notes ?? "");
    } else {
      setName("");
      setGroup("Production");
      setHost("");
      setPort(22);
      setUsername("root");
      setAuthType("password");
      setPassword("");
      setPrivateKeyPath("");
      setPrivateKeyPem("");
      setPassphrase("");
      setJumpHostId("");
      setColorTag("#38BDF8");
      setKeepaliveSec(15);
      setNotes("");
    }
  }, [hostModalOpen, editingHost]);

  if (!hostModalOpen) return null;

  const handleBrowseKey = async () => {
    const picked = await bridge.pickPrivateKeyFile();
    if (picked) setPrivateKeyPath(picked);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!host.trim() || !username.trim()) return;
    setSaving(true);
    try {
      await saveHost({
        id: editingHost?.id,
        name: name.trim() || `${username.trim()}@${host.trim()}`,
        group: group.trim() || "Default",
        host: host.trim(),
        port: Number(port) || 22,
        username: username.trim(),
        authType,
        password: password || undefined,
        privateKeyPath: privateKeyPath.trim() || undefined,
        privateKeyPem: privateKeyPem.trim() || undefined,
        passphrase: passphrase || undefined,
        jumpHostId: jumpHostId || undefined,
        colorTag,
        keepaliveSec: Number(keepaliveSec) || 15,
        notes: notes.trim() || undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4">
      <div className="w-full max-w-[540px] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border-hairline)] flex items-center justify-between bg-[var(--bg-elevated)]">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-[var(--accent)]" />
            <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
              {editingHost ? "编辑 SSH 服务器" : "新建 SSH 服务器"}
            </h2>
          </div>
          <button
            type="button"
            onClick={closeHostModal}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-3.5 max-h-[78vh] overflow-y-auto">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                显示名称
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如: 华东生产 API-01"
                className="w-full h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[12.5px] text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                所属分组
              </label>
              <input
                type="text"
                value={group}
                onChange={(e) => setGroup(e.target.value)}
                placeholder="Production / Staging"
                className="w-full h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[12.5px] text-[var(--text-primary)]"
              />
            </div>
          </div>

          <div className="grid grid-cols-12 gap-2.5">
            <div className="col-span-6">
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                主机地址 / IP *
              </label>
              <input
                type="text"
                required
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="192.168.1.100 或 server.domain.com"
                className="w-full h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[12.5px] font-mono-code text-[var(--text-primary)]"
              />
            </div>
            <div className="col-span-2">
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                端口
              </label>
              <input
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                className="w-full h-8 px-2 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[12.5px] font-mono-code tabular-nums text-[var(--text-primary)]"
              />
            </div>
            <div className="col-span-4">
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                用户名 *
              </label>
              <input
                type="text"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="root"
                className="w-full h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[12.5px] font-mono-code text-[var(--text-primary)]"
              />
            </div>
          </div>

          {/* Auth type switcher */}
          <div>
            <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
              认证方式 (本地 AES-256-GCM 加密存储)
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setAuthType("password")}
                className={`h-8 rounded-[6px] border text-[12px] flex items-center justify-center gap-1.5 cursor-pointer ${
                  authType === "password"
                    ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)] font-medium"
                    : "bg-[var(--bg-void)] border-[var(--border-hairline)] text-[var(--text-secondary)]"
                }`}
              >
                <Lock className="w-3.5 h-3.5" />
                密码认证
              </button>
              <button
                type="button"
                onClick={() => setAuthType("private_key")}
                className={`h-8 rounded-[6px] border text-[12px] flex items-center justify-center gap-1.5 cursor-pointer ${
                  authType === "private_key"
                    ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)] font-medium"
                    : "bg-[var(--bg-void)] border-[var(--border-hairline)] text-[var(--text-secondary)]"
                }`}
              >
                <KeyRound className="w-3.5 h-3.5" />
                SSH 私钥认证
              </button>
            </div>
          </div>

          {authType === "password" ? (
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                登录密码 {editingHost?.hasPassword ? "(已保存加密密码，留空保持不变)" : ""}
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={editingHost?.hasPassword ? "••••••••" : "输入 SSH 密码"}
                className="w-full h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[12.5px] text-[var(--text-primary)]"
              />
            </div>
          ) : (
            <div className="space-y-2.5">
              <div>
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                  私钥文件路径
                </label>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={privateKeyPath}
                    onChange={(e) => setPrivateKeyPath(e.target.value)}
                    placeholder="~/.ssh/id_ed25519"
                    className="flex-1 h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[12px] font-mono-code text-[var(--text-primary)]"
                  />
                  <button
                    type="button"
                    onClick={() => void handleBrowseKey()}
                    className="h-8 px-2.5 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] text-[11.5px] text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    选择
                  </button>
                </div>
              </div>
              <div>
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                  或直接粘贴私钥内容 (OpenSSH / PEM)
                </label>
                <textarea
                  rows={3}
                  value={privateKeyPem}
                  onChange={(e) => setPrivateKeyPem(e.target.value)}
                  placeholder={
                    editingHost?.hasPrivateKeyPem
                      ? "已加密保存私钥 PEM (留空保持不变)"
                      : "-----BEGIN OPENSSH PRIVATE KEY-----"
                  }
                  className="w-full p-2 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[11.5px] font-mono-code text-[var(--text-primary)] resize-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                  私钥口令 (Passphrase，可选)
                </label>
                <input
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="无口令请留空"
                  className="w-full h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[12px] text-[var(--text-primary)]"
                />
              </div>
            </div>
          )}

          {/* Jump Host + Keepalive + Color */}
          <div className="grid grid-cols-12 gap-2.5 pt-1">
            <div className="col-span-6">
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                跳板机 (Bastion / ProxyJump)
              </label>
              <select
                value={jumpHostId}
                onChange={(e) => setJumpHostId(e.target.value)}
                className="w-full h-8 px-2 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[12px] text-[var(--text-primary)]"
              >
                <option value="">直连 (不使用跳板机)</option>
                {hosts
                  .filter((h) => h.id !== editingHost?.id && h.id !== "demo-host-template")
                  .map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name} ({h.host})
                    </option>
                  ))}
              </select>
            </div>
            <div className="col-span-2">
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                心跳 (秒)
              </label>
              <input
                type="number"
                min={0}
                max={300}
                value={keepaliveSec}
                onChange={(e) => setKeepaliveSec(Number(e.target.value))}
                className="w-full h-8 px-2 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] font-mono-code tabular-nums text-[var(--text-primary)]"
              />
            </div>
            <div className="col-span-4">
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                标签色标
              </label>
              <div className="h-8 flex items-center gap-1.5">
                {COLOR_SWATCHES.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColorTag(c)}
                    className={`w-5 h-5 rounded-full cursor-pointer transition-transform ${
                      colorTag === c ? "scale-115 ring-2 ring-white/80" : "opacity-75 hover:opacity-100"
                    }`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
            </div>
          </div>

          <div className="pt-2 border-t border-[var(--border-hairline)] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={closeHostModal}
              className="h-8 px-3.5 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-8 px-4 rounded-[6px] bg-[var(--accent)] text-[#06101B] text-[12px] font-semibold hover:brightness-110 disabled:opacity-60 cursor-pointer"
            >
              {saving ? "保存中..." : "保存主机"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
