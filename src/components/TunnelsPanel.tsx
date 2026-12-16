import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Cable,
  Copy,
  Globe,
  Plus,
  RefreshCw,
  Square,
} from "lucide-react";
import { toast } from "sonner";
import { bridge } from "../lib/bridge";
import { formatBytes } from "../lib/format";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import type { TunnelKind } from "../types";

export const TunnelsPanel: React.FC = () => {
  const {
    tabs,
    activeTabId,
    sessions,
    tunnels,
    refreshTunnels,
    createTunnel,
    stopTunnel,
  } = useAppStore(
    useShallow((s) => ({
      tabs: s.tabs,
      activeTabId: s.activeTabId,
      sessions: s.sessions,
      tunnels: s.tunnels,
      refreshTunnels: s.refreshTunnels,
      createTunnel: s.createTunnel,
      stopTunnel: s.stopTunnel,
    }))
  );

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

  const [selectedSessionId, setSelectedSessionId] = useState<string>(
    () => activeRemoteSession?.sessionId ?? remoteSessions[0]?.sessionId ?? ""
  );
  const [kind, setKind] = useState<TunnelKind>("local");
  const [name, setName] = useState("");
  const [localHost, setLocalHost] = useState("127.0.0.1");
  const [localPort, setLocalPort] = useState("13306");
  const [remoteHost, setRemoteHost] = useState("127.0.0.1");
  const [remotePort, setRemotePort] = useState("3306");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (activeRemoteSession?.sessionId) {
      setSelectedSessionId(activeRemoteSession.sessionId);
    }
  }, [activeRemoteSession?.sessionId]);

  useEffect(() => {
    if (
      remoteSessions.length > 0 &&
      !remoteSessions.some((s) => s.sessionId === selectedSessionId)
    ) {
      setSelectedSessionId(remoteSessions[0].sessionId);
    }
  }, [remoteSessions, selectedSessionId]);

  useEffect(() => {
    void refreshTunnels(null);
  }, [refreshTunnels]);

  const handleKindChange = (nextKind: TunnelKind) => {
    setKind(nextKind);
    if (nextKind === "dynamic" && localPort === "13306") {
      setLocalPort("1080");
    } else if (nextKind !== "dynamic" && localPort === "1080") {
      setLocalPort("13306");
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetSessionId = selectedSessionId || remoteSessions[0]?.sessionId;
    if (!targetSessionId) {
      toast.error("请先连接一台 SSH 或演示服务器");
      return;
    }
    const lp = Number(localPort);
    const rp = kind === "dynamic" ? 0 : Number(remotePort);
    if (!Number.isInteger(lp) || lp < 1 || lp > 65535) {
      toast.error("本地端口必须在 1-65535 之间");
      return;
    }
    if (kind === "local" && (!Number.isInteger(rp) || rp < 1 || rp > 65535)) {
      toast.error("远程端口必须在 1-65535 之间");
      return;
    }
    if (kind === "remote" && (!Number.isInteger(rp) || rp < 0 || rp > 65535)) {
      toast.error("远程监听端口必须在 0-65535 之间 (0 表示由服务端自动分配)");
      return;
    }

    setSubmitting(true);
    try {
      const created = await createTunnel({
        sessionId: targetSessionId,
        name: name.trim() || undefined,
        kind,
        localHost: localHost.trim() || "127.0.0.1",
        localPort: lp,
        remoteHost: kind === "dynamic" ? "" : remoteHost.trim() || "127.0.0.1",
        remotePort: rp,
      });
      if (created) {
        setName("");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col h-full bg-[var(--bg-surface)] select-none">
      {/* Header */}
      <div className="px-3 py-2.5 border-b border-[var(--border-hairline)] flex items-center justify-between gap-1.5 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <Cable className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <span className="text-[12px] font-semibold text-[var(--text-primary)] tracking-wide truncate">
            SSH 隧道转发 (-L / -R / -D)
          </span>
        </div>
        <button
          type="button"
          onClick={() => void refreshTunnels(null)}
          className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
          title="刷新隧道列表"
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Create Tunnel Form */}
      <form
        onSubmit={handleCreate}
        className="p-2.5 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)]/40 space-y-2"
      >
        {/* 3-mode selector */}
        <div className="grid grid-cols-3 gap-1 p-0.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[10.5px]">
          <button
            type="button"
            onClick={() => handleKindChange("local")}
            className={`h-6 rounded-[4px] font-medium cursor-pointer transition-colors ${
              kind === "local"
                ? "bg-[var(--accent)] text-[var(--accent-fg)] font-semibold"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            本地 -L
          </button>
          <button
            type="button"
            onClick={() => handleKindChange("remote")}
            className={`h-6 rounded-[4px] font-medium cursor-pointer transition-colors ${
              kind === "remote"
                ? "bg-[var(--sig-amber)] text-[var(--accent-fg)] font-semibold"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            远程 -R
          </button>
          <button
            type="button"
            onClick={() => handleKindChange("dynamic")}
            className={`h-6 rounded-[4px] font-medium cursor-pointer transition-colors ${
              kind === "dynamic"
                ? "bg-[var(--sig-emerald)] text-[var(--accent-fg)] font-semibold"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            SOCKS5 -D
          </button>
        </div>

        {/* One-Click Common Tunnel Presets */}
        <div className="flex items-center gap-1 flex-wrap">
          {[
            { label: "MySQL", kind: "local" as TunnelKind, lp: "13306", rp: "3306", alias: "MySQL 转发" },
            { label: "Redis", kind: "local" as TunnelKind, lp: "16379", rp: "6379", alias: "Redis 转发" },
            { label: "PG", kind: "local" as TunnelKind, lp: "15432", rp: "5432", alias: "PostgreSQL" },
            { label: "SOCKS5", kind: "dynamic" as TunnelKind, lp: "1080", rp: "0", alias: "SOCKS5 代理" },
            { label: "穿透-R", kind: "remote" as TunnelKind, lp: "8080", rp: "8080", alias: "本地服务穿透" },
          ].map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => {
                setKind(p.kind);
                setName(p.alias);
                setLocalHost("127.0.0.1");
                setLocalPort(p.lp);
                setRemoteHost("127.0.0.1");
                setRemotePort(p.rp);
              }}
              className="px-1.5 py-0.5 rounded bg-[var(--bg-void)] hover:bg-[var(--bg-hover)] border border-[var(--border-hairline)] text-[10px] text-[var(--text-secondary)] hover:text-[var(--accent)] cursor-pointer"
            >
              {p.label}
            </button>
          ))}
        </div>

        <div>
          <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
            目标 SSH 会话
          </label>
          <select
            value={selectedSessionId}
            onChange={(e) => setSelectedSessionId(e.target.value)}
            disabled={remoteSessions.length === 0}
            className="w-full h-7 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[11.5px] text-[var(--text-primary)]"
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

        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={
            kind === "dynamic"
              ? "隧道别名 (如: Dev SOCKS5 Proxy)"
              : kind === "remote"
              ? "隧道别名 (如: Local Webhook Preview)"
              : "隧道别名 (如: Prod MySQL)"
          }
          className="w-full h-7 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
        />

        {/* Adaptive Fields */}
        {kind === "remote" ? (
          <>
            <div className="text-[10px] text-[var(--text-muted)] px-0.5">
              远端监听地址 &amp; 端口 (Remote Bind)
            </div>
            <div className="grid grid-cols-12 gap-1 items-center">
              <input
                type="text"
                value={remoteHost}
                onChange={(e) => setRemoteHost(e.target.value)}
                placeholder="127.0.0.1"
                className="col-span-7 h-7 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] text-[var(--text-primary)] outline-none"
              />
              <input
                type="number"
                min={0}
                max={65535}
                value={remotePort}
                onChange={(e) => setRemotePort(e.target.value)}
                placeholder="0 (自动)"
                title="填写 0 表示由远程 SSH 服务端自动分配监听端口"
                className="col-span-5 h-7 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] tabular-nums text-[var(--text-primary)] outline-none"
              />
            </div>
            <div className="flex items-center gap-1.5 text-[10px] text-[var(--text-muted)] px-0.5">
              <ArrowRight className="w-3 h-3 text-[var(--sig-amber)]" />
              <span>映射回本地服务目标 (Local Target)</span>
            </div>
            <div className="grid grid-cols-12 gap-1 items-center">
              <input
                type="text"
                value={localHost}
                onChange={(e) => setLocalHost(e.target.value)}
                placeholder="127.0.0.1"
                className="col-span-7 h-7 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] text-[var(--text-primary)] outline-none"
              />
              <input
                type="number"
                min={1}
                max={65535}
                value={localPort}
                onChange={(e) => setLocalPort(e.target.value)}
                placeholder="3000"
                className="col-span-5 h-7 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] tabular-nums text-[var(--text-primary)] outline-none"
              />
            </div>
          </>
        ) : (
          <>
            <div className="text-[10px] text-[var(--text-muted)] px-0.5">
              {kind === "dynamic" ? "本地 SOCKS5 监听端口" : "本地监听地址 & 端口"}
            </div>
            <div className="grid grid-cols-12 gap-1 items-center">
              <input
                type="text"
                value={localHost}
                onChange={(e) => setLocalHost(e.target.value)}
                placeholder="127.0.0.1"
                title="本地监听地址"
                className="col-span-7 h-7 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] text-[var(--text-primary)] outline-none"
              />
              <input
                type="number"
                min={1}
                max={65535}
                value={localPort}
                onChange={(e) => setLocalPort(e.target.value)}
                placeholder={kind === "dynamic" ? "1080" : "13306"}
                title="本地端口"
                className="col-span-5 h-7 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] tabular-nums text-[var(--text-primary)] outline-none"
              />
            </div>

            {kind === "local" ? (
              <>
                <div className="flex items-center gap-1.5 text-[10px] text-[var(--text-muted)] px-0.5">
                  <ArrowRight className="w-3 h-3 text-[var(--accent)]" />
                  <span>转发至远端内网目标</span>
                </div>
                <div className="grid grid-cols-12 gap-1 items-center">
                  <input
                    type="text"
                    value={remoteHost}
                    onChange={(e) => setRemoteHost(e.target.value)}
                    placeholder="127.0.0.1"
                    title="远端目标主机"
                    className="col-span-7 h-7 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] text-[var(--text-primary)] outline-none"
                  />
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={remotePort}
                    onChange={(e) => setRemotePort(e.target.value)}
                    placeholder="3306"
                    title="远端端口"
                    className="col-span-5 h-7 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] tabular-nums text-[var(--text-primary)] outline-none"
                  />
                </div>
              </>
            ) : (
              <div className="px-2 py-1.5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[10.5px] text-[var(--text-secondary)] flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 text-[var(--sig-emerald)] shrink-0" />
                <span>浏览器/CLI 配置 socks5h://{localHost || "127.0.0.1"}:{localPort || "1080"}</span>
              </div>
            )}
          </>
        )}

        <button
          type="submit"
          disabled={submitting || remoteSessions.length === 0}
          className="w-full h-7 rounded-[5px] bg-[var(--accent)] text-[var(--accent-fg)] text-[11.5px] font-semibold flex items-center justify-center gap-1 hover:brightness-110 disabled:opacity-50 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>
            {submitting
              ? "启动中..."
              : kind === "dynamic"
              ? "启动 SOCKS5 代理 (-D)"
              : kind === "remote"
              ? "创建远程转发 (-R)"
              : "创建本地转发 (-L)"}
          </span>
        </button>
      </form>

      {/* Active & Stopped Tunnels */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1.5 tabular-nums">
        {tunnels.map((tun) => {
          const sess = sessions[tun.sessionId];
          const isActive = tun.status === "active";
          const tKind = tun.kind || "local";
          const badgeStyle =
            tKind === "dynamic"
              ? "bg-[var(--sig-emerald)]/15 text-[var(--sig-emerald)]"
              : tKind === "remote"
              ? "bg-[var(--sig-amber)]/15 text-[var(--sig-amber)]"
              : "bg-[var(--accent-soft)] text-[var(--accent)]";
          const badgeLabel = tKind === "dynamic" ? "-D" : tKind === "remote" ? "-R" : "-L";
          const copyText =
            tKind === "dynamic"
              ? `socks5h://${tun.localHost}:${tun.localPort}`
              : `${tun.localHost}:${tun.localPort}`;

          return (
            <div
              key={tun.id}
              className="p-2.5 rounded-[6px] bg-[var(--bg-void)]/75 border border-[var(--border-hairline)] space-y-1.5"
            >
              <div className="flex items-start justify-between gap-1.5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        isActive
                          ? "bg-[var(--sig-emerald)] animate-pulse"
                          : tun.status === "error"
                          ? "bg-[var(--sig-crimson)]"
                          : "bg-[var(--text-muted)]"
                      }`}
                    />
                    <span className={`px-1 rounded text-[9.5px] font-mono-code font-semibold shrink-0 ${badgeStyle}`}>
                      {badgeLabel}
                    </span>
                    <span className="text-[12px] font-medium text-[var(--text-primary)] truncate">
                      {tun.name}
                    </span>
                  </div>
                  <div className="text-[10.5px] font-mono-code text-[var(--text-muted)] truncate mt-0.5">
                    {sess ? sess.label : tun.sessionId}
                  </div>
                </div>

                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      void bridge.copyText(copyText);
                      toast.success(`已复制 ${copyText}`);
                    }}
                    className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                    title="复制转发地址"
                  >
                    <Copy className="w-3 h-3" />
                  </button>
                  {isActive && (
                    <button
                      type="button"
                      onClick={() => void stopTunnel(tun.id)}
                      className="p-1 rounded hover:bg-[var(--sig-crimson)]/15 text-[var(--sig-crimson)] cursor-pointer"
                      title="停止隧道"
                    >
                      <Square className="w-3 h-3 fill-current" />
                    </button>
                  )}
                </div>
              </div>

              <div className="px-2 py-1 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[10.5px] font-mono-code text-[var(--text-secondary)] flex items-center justify-between gap-1">
                {tKind === "dynamic" ? (
                  <span className="truncate text-[var(--sig-emerald)]">
                    socks5h://{tun.localHost}:{tun.localPort} (动态代理)
                  </span>
                ) : tKind === "remote" ? (
                  <>
                    <span className="truncate text-[var(--sig-amber)]">
                      {tun.remoteHost}:{tun.remotePort}
                    </span>
                    <ArrowLeft className="w-3 h-3 shrink-0 text-[var(--text-muted)]" />
                    <span className="truncate text-[var(--text-primary)]">
                      {tun.localHost}:{tun.localPort}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="truncate text-[var(--accent)]">
                      {tun.localHost}:{tun.localPort}
                    </span>
                    <ArrowRight className="w-3 h-3 shrink-0 text-[var(--text-muted)]" />
                    <span className="truncate text-[var(--text-primary)]">
                      {tun.remoteHost}:{tun.remotePort}
                    </span>
                  </>
                )}
              </div>

              <div className="flex items-center justify-between text-[10.5px] font-mono-code text-[var(--text-muted)]">
                <span>
                  {isActive
                    ? `活跃连接: ${tun.activeConnections}`
                    : tun.status === "error"
                    ? "状态: 异常"
                    : "已停止"}
                </span>
                <span>
                  ↑{formatBytes(tun.bytesTx, 0)} · ↓{formatBytes(tun.bytesRx, 0)}
                </span>
              </div>

              {tun.error && (
                <div className="text-[10.5px] text-[var(--sig-crimson)] break-all">
                  {tun.error}
                </div>
              )}
            </div>
          );
        })}

        {tunnels.length === 0 && (
          <div className="py-8 px-3 text-center space-y-1.5">
            <Cable className="w-7 h-7 mx-auto text-[var(--text-muted)]" />
            <div className="text-[11.5px] text-[var(--text-secondary)]">暂无 SSH 端口转发隧道</div>
            <p className="text-[10.5px] text-[var(--text-muted)] leading-relaxed">
              支持本地端口转发 (-L)、远程反向转发 (-R) 与动态 SOCKS5 代理 (-D)。
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
