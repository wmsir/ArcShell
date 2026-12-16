import React, { useEffect, useState } from "react";
import { Cable, FolderOpen, KeyRound, Lock, Plus, RefreshCw, Shield, Sparkles, Trash2, X } from "lucide-react";
import { bridge } from "../lib/bridge";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import type {
  AuthType,
  HostProtocol,
  LoginTriggerRule,
  SavedTunnelSpec,
  SerialPortInfo,
  TunnelKind,
} from "../types";

const COLOR_SWATCHES = ["#38BDF8", "#10B981", "#F59E0B", "#A78BFA", "#F43F5E", "#94A3B8"];

const TRIGGER_PRESETS: Array<{ label: string; rule: Omit<LoginTriggerRule, "id"> }> = [
  {
    label: "自动 sudo 输密",
    rule: {
      name: "自动 sudo 密码",
      expect: "[sudo] password for",
      send: "{{password}}",
      isRegex: false,
      autoEnter: true,
      once: true,
      maskSecret: true,
      enabled: true,
    },
  },
  {
    label: "华为/H3C 关分页",
    rule: {
      name: "华为/H3C 关闭分页",
      expect: ">",
      send: "screen-length 0 temporary",
      isRegex: false,
      autoEnter: true,
      once: true,
      maskSecret: false,
      enabled: true,
    },
  },
  {
    label: "--More-- 自动翻页",
    rule: {
      name: "自动翻页",
      expect: "--\\s*More\\s*--",
      send: " ",
      isRegex: true,
      autoEnter: false,
      once: false,
      maskSecret: false,
      enabled: true,
    },
  },
  {
    label: "Cisco enable 提权",
    rule: {
      name: "Cisco Enable",
      expect: ">",
      send: "enable",
      isRegex: false,
      autoEnter: true,
      once: true,
      maskSecret: false,
      enabled: true,
    },
  },
];

export const HostModal: React.FC = () => {
  const {
    hostModalOpen,
    editingHost,
    closeHostModal,
    saveHost,
    hosts,
    setKeyManagerOpen,
  } = useAppStore(
    useShallow((s) => ({
      hostModalOpen: s.hostModalOpen,
      editingHost: s.editingHost,
      closeHostModal: s.closeHostModal,
      saveHost: s.saveHost,
      hosts: s.hosts,
      setKeyManagerOpen: s.setKeyManagerOpen,
    }))
  );

  const [name, setName] = useState("");
  const [group, setGroup] = useState("Production");
  const [protocol, setProtocol] = useState<HostProtocol>("ssh");
  const [host, setHost] = useState("");
  const [port, setPort] = useState(22);
  const [username, setUsername] = useState("root");
  const [authType, setAuthType] = useState<AuthType>("password");
  const [password, setPassword] = useState("");
  const [privateKeyPath, setPrivateKeyPath] = useState("");
  const [privateKeyPem, setPrivateKeyPem] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [totpSecret, setTotpSecret] = useState("");
  const [clearTotp, setClearTotp] = useState(false);
  const [jumpHostId, setJumpHostId] = useState("");
  const [proxyUrl, setProxyUrl] = useState("");
  const [startupCommand, setStartupCommand] = useState("");
  const [termType, setTermType] = useState("xterm-256color");
  const [encoding, setEncoding] = useState("utf-8");
  const [legacyCompat, setLegacyCompat] = useState(false);
  const [forwardAgent, setForwardAgent] = useState(false);
  const [serialBaud, setSerialBaud] = useState(115200);
  const [serialDataBits, setSerialDataBits] = useState(8);
  const [serialParity, setSerialParity] = useState("none");
  const [serialStopBits, setSerialStopBits] = useState(1);
  const [serialFlowControl, setSerialFlowControl] = useState("none");
  const [serialPorts, setSerialPorts] = useState<SerialPortInfo[]>([]);
  const [autoTunnels, setAutoTunnels] = useState<SavedTunnelSpec[]>([]);
  const [loginTriggers, setLoginTriggers] = useState<LoginTriggerRule[]>([]);
  const [colorTag, setColorTag] = useState("#38BDF8");
  const [keepaliveSec, setKeepaliveSec] = useState(15);
  const [tagsInput, setTagsInput] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!hostModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeHostModal();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hostModalOpen, closeHostModal]);

  useEffect(() => {
    if (!hostModalOpen) return;
    if (editingHost) {
      setName(editingHost.name);
      setGroup(editingHost.group);
      setProtocol(editingHost.protocol ?? "ssh");
      setHost(editingHost.host);
      setPort(editingHost.port);
      setUsername(editingHost.username);
      setAuthType(editingHost.authType);
      setPassword("");
      setPrivateKeyPath(editingHost.privateKeyPath ?? "");
      setPrivateKeyPem("");
      setPassphrase("");
      setTotpSecret("");
      setClearTotp(false);
      setJumpHostId(editingHost.jumpHostId ?? "");
      setProxyUrl(editingHost.proxyUrl ?? "");
      setStartupCommand(editingHost.startupCommand ?? "");
      setTermType(editingHost.termType || "xterm-256color");
      setEncoding(editingHost.encoding || "utf-8");
      setLegacyCompat(Boolean(editingHost.legacyCompat));
      setForwardAgent(Boolean(editingHost.forwardAgent));
      setSerialBaud(editingHost.serialBaud || 115200);
      setSerialDataBits(editingHost.serialDataBits || 8);
      setSerialParity(editingHost.serialParity || "none");
      setSerialStopBits(editingHost.serialStopBits || 1);
      setSerialFlowControl(editingHost.serialFlowControl || "none");
      setAutoTunnels(editingHost.autoTunnels ?? []);
      setLoginTriggers(editingHost.loginTriggers ?? []);
      setColorTag(editingHost.colorTag || "#38BDF8");
      setKeepaliveSec(
        typeof editingHost.keepaliveSec === "number" ? editingHost.keepaliveSec : 15
      );
      setTagsInput((editingHost.tags ?? []).join(", "));
      setNotes(editingHost.notes ?? "");
    } else {
      setName("");
      setGroup("Production");
      setProtocol("ssh");
      setHost("");
      setPort(22);
      setUsername("root");
      setAuthType("password");
      setPassword("");
      setPrivateKeyPath("");
      setPrivateKeyPem("");
      setPassphrase("");
      setTotpSecret("");
      setClearTotp(false);
      setJumpHostId("");
      setProxyUrl("");
      setStartupCommand("");
      setTermType("xterm-256color");
      setEncoding("utf-8");
      setLegacyCompat(false);
      setForwardAgent(false);
      setSerialBaud(115200);
      setSerialDataBits(8);
      setSerialParity("none");
      setSerialStopBits(1);
      setSerialFlowControl("none");
      setAutoTunnels([]);
      setLoginTriggers([]);
      setColorTag("#38BDF8");
      setKeepaliveSec(15);
      setTagsInput("");
      setNotes("");
    }
  }, [hostModalOpen, editingHost]);

  const refreshSerialPorts = () => {
    void bridge
      .listSerialPorts()
      .then((ports) => {
        setSerialPorts(ports);
        if (!host && ports.length > 0) {
          setHost(ports[0].path);
        }
      })
      .catch(() => setSerialPorts([]));
  };

  useEffect(() => {
    if (hostModalOpen && protocol === "serial") {
      refreshSerialPorts();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostModalOpen, protocol]);

  if (!hostModalOpen) return null;

  const handleProtocolSwitch = (next: HostProtocol) => {
    setProtocol(next);
    if (next === "telnet" && (port === 22 || port === 0)) setPort(23);
    if (next === "ssh" && (port === 23 || port === 0)) setPort(22);
    if (next === "serial") {
      setPort(0);
      if (username === "root") setUsername("");
    }
  };

  const handleBrowseKey = async () => {
    const picked = await bridge.pickPrivateKeyFile();
    if (picked) setPrivateKeyPath(picked);
  };

  const handleAddAutoTunnel = () => {
    setAutoTunnels((prev) => [
      ...prev,
      {
        id: `atun-${Date.now().toString(36)}-${prev.length}`,
        name: "",
        kind: "local",
        localHost: "127.0.0.1",
        localPort: 13306,
        remoteHost: "127.0.0.1",
        remotePort: 3306,
        enabled: true,
      },
    ]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!host.trim()) return;
    const effectiveUser = username.trim() || "root";
    setSaving(true);
    try {
      const tags = tagsInput
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      await saveHost({
        id: editingHost?.id,
        name:
          name.trim() ||
          (protocol === "serial"
            ? `${host.trim()} @ ${serialBaud}`
            : `${effectiveUser}@${host.trim()}`),
        group: group.trim() || "Default",
        host: host.trim(),
        port: protocol === "serial" ? 0 : Number(port) || (protocol === "telnet" ? 23 : 22),
        username: protocol === "serial" ? "" : effectiveUser,
        authType,
        password: password || undefined,
        privateKeyPath: privateKeyPath.trim() || undefined,
        privateKeyPem: privateKeyPem.trim() || undefined,
        passphrase: passphrase || undefined,
        totpSecret: clearTotp ? "__CLEAR__" : totpSecret.trim() || undefined,
        jumpHostId: jumpHostId || undefined,
        colorTag,
        tags,
        keepaliveSec:
          Number.isFinite(keepaliveSec) && keepaliveSec >= 0 ? Math.min(300, keepaliveSec) : 15,
        notes: notes.trim() || undefined,
        protocol,
        proxyUrl: proxyUrl.trim(),
        startupCommand: startupCommand.trim() || undefined,
        termType: termType.trim() || "xterm-256color",
        encoding: encoding || "utf-8",
        legacyCompat,
        forwardAgent: protocol === "ssh" ? forwardAgent : false,
        serialBaud: protocol === "serial" ? Number(serialBaud) || 115200 : undefined,
        serialDataBits: protocol === "serial" ? serialDataBits : undefined,
        serialParity: protocol === "serial" ? serialParity : undefined,
        serialStopBits: protocol === "serial" ? serialStopBits : undefined,
        serialFlowControl: protocol === "serial" ? serialFlowControl : undefined,
        autoTunnels,
        loginTriggers,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeHostModal();
      }}
      className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4"
    >
      <div className="w-full max-w-[600px] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border-hairline)] flex items-center justify-between bg-[var(--bg-elevated)]">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-[var(--accent)]" />
            <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
              {editingHost ? "编辑服务器连接" : "新建服务器连接"}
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

        <form onSubmit={handleSubmit} className="p-4 space-y-3.5 max-h-[80vh] overflow-y-auto">
          {/* Protocol & Name & Group */}
          <div className="grid grid-cols-12 gap-2.5">
            <div className="col-span-4">
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                连接协议
              </label>
              <div className="grid grid-cols-3 gap-1 p-0.5 h-8 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[11px]">
                <button
                  type="button"
                  onClick={() => handleProtocolSwitch("ssh")}
                  className={`rounded-[4px] cursor-pointer ${
                    protocol === "ssh"
                      ? "bg-[var(--accent)] text-[var(--accent-fg)] font-semibold"
                      : "text-[var(--text-secondary)]"
                  }`}
                >
                  SSH
                </button>
                <button
                  type="button"
                  onClick={() => handleProtocolSwitch("telnet")}
                  className={`rounded-[4px] cursor-pointer ${
                    protocol === "telnet"
                      ? "bg-[var(--sig-amber)] text-[var(--accent-fg)] font-semibold"
                      : "text-[var(--text-secondary)]"
                  }`}
                >
                  Telnet
                </button>
                <button
                  type="button"
                  onClick={() => handleProtocolSwitch("serial")}
                  className={`rounded-[4px] cursor-pointer ${
                    protocol === "serial"
                      ? "bg-[var(--sig-emerald)] text-[var(--accent-fg)] font-semibold"
                      : "text-[var(--text-secondary)]"
                  }`}
                >
                  串口
                </button>
              </div>
            </div>
            <div className="col-span-4">
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                显示名称
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={protocol === "serial" ? "核心交换机 Console" : "例如: 华东生产 API-01"}
                className="w-full h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[12.5px] text-[var(--text-primary)]"
              />
            </div>
            <div className="col-span-4">
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                所属分组
              </label>
              <input
                type="text"
                value={group}
                onChange={(e) => setGroup(e.target.value)}
                placeholder="Production / Network"
                className="w-full h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[12.5px] text-[var(--text-primary)]"
              />
            </div>
          </div>

          {protocol === "serial" ? (
            <div className="grid grid-cols-12 gap-2.5">
              <div className="col-span-7">
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] text-[var(--text-secondary)]">
                    串口设备路径 (COM / ttyUSB / cu.*) *
                  </label>
                  <button
                    type="button"
                    onClick={refreshSerialPorts}
                    className="text-[10.5px] text-[var(--accent)] hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    刷新串口 ({serialPorts.length})
                  </button>
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    required
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    placeholder="COM3 或 /dev/ttyUSB0"
                    className="flex-1 h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[12px] font-mono-code text-[var(--text-primary)]"
                  />
                  {serialPorts.length > 0 && (
                    <select
                      value={serialPorts.some((p) => p.path === host) ? host : ""}
                      onChange={(e) => {
                        if (e.target.value) setHost(e.target.value);
                      }}
                      className="h-8 px-2 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[11.5px] font-mono-code text-[var(--text-primary)] outline-none"
                    >
                      <option value="">已检测串口...</option>
                      {serialPorts.map((p) => (
                        <option key={p.path} value={p.path}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
              <div className="col-span-5">
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                  波特率 (Baud Rate)
                </label>
                <select
                  value={serialBaud}
                  onChange={(e) => setSerialBaud(Number(e.target.value))}
                  className="w-full h-8 px-2 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] font-mono-code text-[var(--text-primary)] outline-none"
                >
                  {[9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600].map((b) => (
                    <option key={b} value={b}>
                      {b} bps {b === 9600 ? "(常见交换机 Console)" : b === 115200 ? "(默认)" : ""}
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-span-3">
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">数据位</label>
                <select
                  value={serialDataBits}
                  onChange={(e) => setSerialDataBits(Number(e.target.value))}
                  className="w-full h-8 px-2 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] font-mono-code text-[var(--text-primary)] outline-none"
                >
                  {[8, 7, 6, 5].map((bits) => (
                    <option key={bits} value={bits}>
                      {bits} bits
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-span-3">
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">校验位</label>
                <select
                  value={serialParity}
                  onChange={(e) => setSerialParity(e.target.value)}
                  className="w-full h-8 px-2 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-primary)] outline-none"
                >
                  <option value="none">无 (None)</option>
                  <option value="even">偶校验 (Even)</option>
                  <option value="odd">奇校验 (Odd)</option>
                </select>
              </div>
              <div className="col-span-3">
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">停止位</label>
                <select
                  value={serialStopBits}
                  onChange={(e) => setSerialStopBits(Number(e.target.value))}
                  className="w-full h-8 px-2 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-primary)] outline-none"
                >
                  <option value={1}>1 bit</option>
                  <option value={2}>2 bits</option>
                </select>
              </div>
              <div className="col-span-3">
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">流控</label>
                <select
                  value={serialFlowControl}
                  onChange={(e) => setSerialFlowControl(e.target.value)}
                  className="w-full h-8 px-2 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-primary)] outline-none"
                >
                  <option value="none">无 (None)</option>
                  <option value="hardware">RTS/CTS</option>
                  <option value="software">XON/XOFF</option>
                </select>
              </div>
            </div>
          ) : (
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
                  用户名 {protocol === "ssh" ? "*" : "(可选)"}
                </label>
                <input
                  type="text"
                  required={protocol === "ssh"}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="root"
                  className="w-full h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[12.5px] font-mono-code text-[var(--text-primary)]"
                />
              </div>
            </div>
          )}

          {/* Auth type switcher (SSH only) */}
          {protocol === "ssh" && (
            <>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] text-[var(--text-secondary)]">
                    认证方式 (本地 AES-256-GCM 加密存储)
                  </label>
                  <button
                    type="button"
                    onClick={() => setKeyManagerOpen(true)}
                    className="text-[11px] text-[var(--sig-amber)] hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <KeyRound className="w-3 h-3" />
                    <span>打开用户密钥管理器</span>
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-2">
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
                    SSH 私钥
                  </button>
                  <button
                    type="button"
                    onClick={() => setAuthType("agent")}
                    className={`h-8 rounded-[6px] border text-[12px] flex items-center justify-center gap-1.5 cursor-pointer ${
                      authType === "agent"
                        ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)] font-medium"
                        : "bg-[var(--bg-void)] border-[var(--border-hairline)] text-[var(--text-secondary)]"
                    }`}
                  >
                    <Shield className="w-3.5 h-3.5" />
                    SSH Agent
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
              ) : authType === "agent" ? (
                <div className="p-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[11.5px] text-[var(--text-secondary)] leading-relaxed">
                  自动连接系统运行中的 <span className="font-mono-code text-[var(--text-primary)]">ssh-agent</span>、Windows OpenSSH Agent、1Password / Bitwarden SSH Agent 或 PuTTY Pageant，支持 OpenSSH 证书与硬件密钥，私钥永不落盘到 ArcShell。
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
                      rows={2}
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

              {/* Optional TOTP 2FA auto-fill + Legacy SSH compatibility */}
              <div className="grid grid-cols-12 gap-2.5 items-end">
                <div className="col-span-7">
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] text-[var(--text-secondary)]">
                      TOTP 二次验证密钥 (可选，加密存储自动填 6 位 OTP)
                    </label>
                    {editingHost?.hasTotpSecret && (
                      <label className="flex items-center gap-1 text-[10.5px] text-[var(--sig-crimson)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={clearTotp}
                          onChange={(e) => setClearTotp(e.target.checked)}
                          className="accent-[var(--sig-crimson)]"
                        />
                        清除已存密钥
                      </label>
                    )}
                  </div>
                  <input
                    type="password"
                    disabled={clearTotp}
                    value={totpSecret}
                    onChange={(e) => setTotpSecret(e.target.value)}
                    placeholder={
                      editingHost?.hasTotpSecret
                        ? "已加密保存 TOTP 密钥（留空保持不变）"
                        : "Base32 密钥或 otpauth://totp/... URI"
                    }
                    className="w-full h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[11.5px] font-mono-code text-[var(--text-primary)] disabled:opacity-50"
                  />
                </div>
                <div className="col-span-5 space-y-1.5">
                  <label className="flex items-center gap-2 h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[11px] text-[var(--text-secondary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={legacyCompat}
                      onChange={(e) => setLegacyCompat(e.target.checked)}
                      className="accent-[var(--sig-amber)]"
                    />
                    <span className="truncate">兼容旧设备算法 (SHA-1/CBC)</span>
                  </label>
                  <label
                    className="flex items-center gap-2 h-7 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[11px] text-[var(--text-secondary)] cursor-pointer"
                    title="开启 ssh -A 代理转发，在远端或跳板机免放私钥即可拉取 Git / 二次 SSH"
                  >
                    <input
                      type="checkbox"
                      checked={forwardAgent}
                      onChange={(e) => setForwardAgent(e.target.checked)}
                      className="accent-[var(--accent)]"
                    />
                    <span className="truncate">启用 SSH Agent 转发 (ssh -A)</span>
                  </label>
                </div>
              </div>

              {/* Bastion + Proxy + TermType */}
              <div className="grid grid-cols-12 gap-2.5">
                <div className="col-span-5">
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
                      .filter(
                        (h) =>
                          h.id !== editingHost?.id &&
                          !h.id.startsWith("demo-") &&
                          h.protocol !== "telnet" &&
                          h.protocol !== "serial"
                      )
                      .map((h) => (
                        <option key={h.id} value={h.id}>
                          {h.name} ({h.host})
                        </option>
                      ))}
                  </select>
                </div>

                <div className="col-span-4">
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    代理服务器 (HTTP / SOCKS5)
                  </label>
                  <input
                    type="text"
                    value={proxyUrl}
                    onChange={(e) => setProxyUrl(e.target.value)}
                    placeholder="socks5://127.0.0.1:1080"
                    title={
                      editingHost?.proxyUrl
                        ? "若代理含账密且未修改，将保留已加密存储的凭证；清空可移除代理"
                        : "支持 socks5://user:pass@host:port 或 http://host:port"
                    }
                    className="w-full h-8 px-2 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[11.5px] font-mono-code text-[var(--text-primary)]"
                  />
                </div>

                <div className="col-span-3">
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    终端类型 (TERM)
                  </label>
                  <select
                    value={termType}
                    onChange={(e) => setTermType(e.target.value)}
                    className="w-full h-8 px-2 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[11.5px] font-mono-code text-[var(--text-primary)] outline-none"
                  >
                    <option value="xterm-256color">xterm-256color</option>
                    <option value="xterm">xterm</option>
                    <option value="vt100">vt100</option>
                    <option value="linux">linux</option>
                  </select>
                </div>
              </div>
            </>
          )}

          {/* Character Encoding + Startup Command + Keepalive + Color */}
          <div className="grid grid-cols-12 gap-2.5 pt-1">
            <div className="col-span-3">
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                终端字符编码
              </label>
              <select
                value={encoding}
                onChange={(e) => setEncoding(e.target.value)}
                className="w-full h-8 px-2 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[11.5px] font-mono-code text-[var(--text-primary)] outline-none"
              >
                <option value="utf-8">UTF-8 (默认)</option>
                <option value="gb18030">GB18030 / GBK</option>
                <option value="gbk">GBK</option>
                <option value="big5">Big5 (繁体)</option>
              </select>
            </div>
            <div className="col-span-5">
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                登录后自动执行命令 (Startup Command)
              </label>
              <input
                type="text"
                value={startupCommand}
                onChange={(e) => setStartupCommand(e.target.value)}
                placeholder="例如: cd /var/www && ls -la"
                className="w-full h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[11.5px] font-mono-code text-[var(--text-primary)]"
              />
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
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === "") {
                    setKeepaliveSec(0);
                    return;
                  }
                  const n = Number(val);
                  if (Number.isFinite(n)) setKeepaliveSec(Math.max(0, Math.min(300, Math.round(n))));
                }}
                className="w-full h-8 px-2 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[12px] font-mono-code tabular-nums text-[var(--text-primary)]"
              />
            </div>
            <div className="col-span-2">
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                色标
              </label>
              <div className="h-8 flex items-center gap-1">
                {COLOR_SWATCHES.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColorTag(c)}
                    className={`w-4 h-4 rounded-full cursor-pointer transition-transform ${
                      colorTag === c
                        ? "scale-115 ring-2 ring-offset-1 ring-offset-[var(--bg-surface)] ring-[var(--text-primary)]"
                        : "opacity-75 hover:opacity-100"
                    }`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-12 gap-2.5">
            <div className="col-span-5">
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                标签 (逗号分隔，支持搜索过滤)
              </label>
              <input
                type="text"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                placeholder="例如: prod, gpu, k8s"
                className="w-full h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[11.5px] text-[var(--text-primary)]"
              />
            </div>
            <div className="col-span-7">
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                备注信息 (Notes)
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="机房位置 / 用途说明 / 责任人..."
                className="w-full h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[11.5px] text-[var(--text-primary)]"
              />
            </div>
          </div>

          {/* Auto Tunnels Editor (SSH only) */}
          {protocol === "ssh" && (
            <div className="p-2.5 rounded-[7px] bg-[var(--bg-void)]/70 border border-[var(--border-hairline)] space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--text-primary)] flex items-center gap-1.5">
                  <Cable className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>连接后自动开启隧道 ({autoTunnels.length})</span>
                </span>
                <button
                  type="button"
                  onClick={handleAddAutoTunnel}
                  className="h-6 px-2 rounded-[4px] bg-[var(--accent-soft)] text-[var(--accent)] text-[10.5px] font-medium flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>添加隧道规则</span>
                </button>
              </div>

              {autoTunnels.map((spec, idx) => (
                <div key={spec.id || idx} className="grid grid-cols-12 gap-1 items-center text-[11px]">
                  <input
                    type="checkbox"
                    checked={spec.enabled}
                    onChange={(e) =>
                      setAutoTunnels((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, enabled: e.target.checked } : item
                        )
                      )
                    }
                    className="col-span-1 accent-[var(--accent)]"
                    title="启用此自动隧道"
                  />
                  <select
                    value={spec.kind}
                    onChange={(e) =>
                      setAutoTunnels((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, kind: e.target.value as TunnelKind } : item
                        )
                      )
                    }
                    className="col-span-2 h-7 px-1 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] font-mono-code text-[var(--text-primary)]"
                  >
                    <option value="local">-L</option>
                    <option value="remote">-R</option>
                    <option value="dynamic">-D</option>
                  </select>
                  <input
                    type="text"
                    value={spec.localHost}
                    onChange={(e) =>
                      setAutoTunnels((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, localHost: e.target.value } : item
                        )
                      )
                    }
                    placeholder="127.0.0.1"
                    className="col-span-2 h-7 px-1.5 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] font-mono-code text-[var(--text-primary)]"
                  />
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={spec.localPort}
                    onChange={(e) =>
                      setAutoTunnels((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, localPort: Number(e.target.value) || 0 } : item
                        )
                      )
                    }
                    placeholder="LPort"
                    className="col-span-2 h-7 px-1.5 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] font-mono-code text-[var(--text-primary)]"
                  />
                  {spec.kind !== "dynamic" ? (
                    <>
                      <input
                        type="text"
                        value={spec.remoteHost}
                        onChange={(e) =>
                          setAutoTunnels((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, remoteHost: e.target.value } : item
                            )
                          )
                        }
                        placeholder="127.0.0.1"
                        className="col-span-2 h-7 px-1.5 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] font-mono-code text-[var(--text-primary)]"
                      />
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        value={spec.remotePort}
                        onChange={(e) =>
                          setAutoTunnels((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, remotePort: Number(e.target.value) || 0 } : item
                            )
                          )
                        }
                        placeholder="RPort"
                        className="col-span-2 h-7 px-1.5 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] font-mono-code text-[var(--text-primary)]"
                      />
                    </>
                  ) : (
                    <span className="col-span-4 px-2 text-[10.5px] font-mono-code text-[var(--sig-emerald)]">
                      SOCKS5 动态代理
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setAutoTunnels((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="col-span-1 p-1 rounded hover:bg-[var(--sig-crimson)]/15 text-[var(--sig-crimson)] cursor-pointer flex justify-center"
                    title="移除"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Post-Connect Expect/Send Login Triggers */}
          <div className="p-2.5 rounded-[7px] bg-[var(--bg-void)]/70 border border-[var(--border-hairline)] space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-[11px] font-medium text-[var(--text-primary)] flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-[var(--sig-violet)]" />
                <span>登录自动交互触发器 Expect / Send ({loginTriggers.length})</span>
              </span>
              <div className="flex items-center gap-1 flex-wrap">
                {TRIGGER_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() =>
                      setLoginTriggers((prev) => [
                        ...prev,
                        { ...p.rule, id: `trig-${Date.now().toString(36)}-${prev.length}` },
                      ])
                    }
                    className="h-5 px-1.5 rounded bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-hairline)] text-[10px] text-[var(--text-secondary)] cursor-pointer"
                  >
                    +{p.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setLoginTriggers((prev) => [
                      ...prev,
                      {
                        id: `trig-${Date.now().toString(36)}-${prev.length}`,
                        name: "自定义规则",
                        expect: "",
                        send: "",
                        isRegex: false,
                        autoEnter: true,
                        once: true,
                        maskSecret: false,
                        enabled: true,
                      },
                    ])
                  }
                  className="h-5 px-2 rounded bg-[var(--accent-soft)] text-[var(--accent)] text-[10px] font-medium flex items-center gap-0.5 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>新增</span>
                </button>
              </div>
            </div>

            {loginTriggers.length > 0 && (
              <div className="text-[10px] text-[var(--text-muted)]">
                支持占位符 <code className="font-mono-code">{"{{password}}"}</code> /{" "}
                <code className="font-mono-code">{"{{totp}}"}</code> /{" "}
                <code className="font-mono-code">{"{{username}}"}</code>；勾选「密文」后响应内容仅在 Rust 密库加密保存。
              </div>
            )}

            {loginTriggers.map((rule, idx) => (
              <div
                key={rule.id || idx}
                className="p-2 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] space-y-1.5 text-[11px]"
              >
                <div className="grid grid-cols-12 gap-1.5 items-center">
                  <input
                    type="checkbox"
                    checked={rule.enabled}
                    onChange={(e) =>
                      setLoginTriggers((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, enabled: e.target.checked } : item
                        )
                      )
                    }
                    className="col-span-1 accent-[var(--accent)]"
                    title="启用规则"
                  />
                  <input
                    type="text"
                    value={rule.expect}
                    onChange={(e) =>
                      setLoginTriggers((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, expect: e.target.value } : item
                        )
                      )
                    }
                    placeholder="等待提示文本 / 正则 (Expect)"
                    className="col-span-5 h-7 px-2 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] text-[var(--text-primary)]"
                  />
                  <input
                    type={rule.maskSecret ? "password" : "text"}
                    value={rule.send}
                    onChange={(e) =>
                      setLoginTriggers((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, send: e.target.value } : item
                        )
                      )
                    }
                    placeholder={
                      rule.maskSecret && !rule.send && editingHost
                        ? "已加密保存密文（留空保持不变）"
                        : "发送内容 (Send，如 {{password}})"
                    }
                    className="col-span-5 h-7 px-2 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] text-[var(--text-primary)]"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setLoginTriggers((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="col-span-1 p-1 rounded hover:bg-[var(--sig-crimson)]/15 text-[var(--sig-crimson)] cursor-pointer flex justify-center"
                    title="删除触发器"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="flex items-center gap-3 pl-6 text-[10px] text-[var(--text-secondary)]">
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={rule.isRegex}
                      onChange={(e) =>
                        setLoginTriggers((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, isRegex: e.target.checked } : item
                          )
                        )
                      }
                    />
                    正则
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={rule.autoEnter}
                      onChange={(e) =>
                        setLoginTriggers((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, autoEnter: e.target.checked } : item
                          )
                        )
                      }
                    />
                    自动回车
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={rule.once}
                      onChange={(e) =>
                        setLoginTriggers((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, once: e.target.checked } : item
                          )
                        )
                      }
                    />
                    仅触发一次
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={rule.maskSecret}
                      onChange={(e) =>
                        setLoginTriggers((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, maskSecret: e.target.checked } : item
                          )
                        )
                      }
                    />
                    密文存储
                  </label>
                </div>
              </div>
            ))}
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
              className="h-8 px-4 rounded-[6px] bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold hover:brightness-110 disabled:opacity-60 cursor-pointer"
            >
              {saving ? "保存中..." : "保存主机"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
