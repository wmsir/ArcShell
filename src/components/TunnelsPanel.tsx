import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  Cable,
  Copy,
  Plus,
  RefreshCw,
  Square,
} from "lucide-react";
import { toast } from "sonner";
import { bridge } from "../lib/bridge";
import { formatBytes } from "../lib/format";
import { useAppStore } from "../store/useAppStore";

export const TunnelsPanel: React.FC = () => {
  const {
    tabs,
    activeTabId,
    sessions,
    tunnels,
    refreshTunnels,
    createTunnel,
    stopTunnel,
  } = useAppStore();

  const remoteSessions = useMemo(
    () =>
      Object.values(sessions).filter(
        (s) => (s.kind === "ssh" || s.kind === "demo") && s.status === "connected"
      ),
    [sessions]
  );

  const activeTab = tabs.find((t) => t.id === activeTabId);
  const activeRemoteSession =
    activeTab && (activeTab.kind === "ssh" || activeTab.kind === "demo")
      ? sessions[activeTab.primarySessionId]
      : undefined;

  const [selectedSessionId, setSelectedSessionId] = useState<string>("");
  const [name, setName] = useState("");
  const [localHost, setLocalHost] = useState("127.0.0.1");
  const [localPort, setLocalPort] = useState("13306");
  const [remoteHost, setRemoteHost] = useState("127.0.0.1");
  const [remotePort, setRemotePort] = useState("3306");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (activeRemoteSession?.sessionId) {
      setSelectedSessionId(activeRemoteSession.sessionId);
    } else if (remoteSessions.length > 0 && !remoteSessions.some((s) => s.sessionId === selectedSessionId)) {
      setSelectedSessionId(remoteSessions[0].sessionId);
    }
  }, [activeRemoteSession?.sessionId, remoteSessions, selectedSessionId]);

  useEffect(() => {
    void refreshTunnels(null);
  }, [refreshTunnels]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetSessionId = selectedSessionId || remoteSessions[0]?.sessionId;
    if (!targetSessionId) {
      toast.error("请先连接一台 SSH 或演示服务器");
      return;
    }
    const lp = Number(localPort);
    const rp = Number(remotePort);
    if (!Number.isInteger(lp) || lp < 1 || lp > 65535 || !Number.isInteger(rp) || rp < 1 || rp > 65535) {
      toast.error("本地和远程端口必须在 1-65535 之间");
      return;
    }

    setSubmitting(true);
    try {
      const created = await createTunnel({
        sessionId: targetSessionId,
        name: name.trim() || undefined,
        localHost: localHost.trim() || "127.0.0.1",
        localPort: lp,
        remoteHost: remoteHost.trim() || "127.0.0.1",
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
      <div className="px-3 py-2.5 border-b border-[var(--border-hairline)] flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <Cable className="w-4 h-4 text-[var(--accent)]" />
          <span className="text-[12px] font-semibold text-[var(--text-primary)] tracking-wide">
            端口转发 (-L)
          </span>
        </div>
        <button
          type="button"
          onClick={() => void refreshTunnels(null)}
          className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          title="刷新隧道列表"
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Create Local Forward Form */}
      <form
        onSubmit={handleCreate}
        className="p-2.5 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)]/40 space-y-2"
      >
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
              <option value="">暂无已连接的远程会话</option>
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
          placeholder="隧道别名 (可选，如: Prod MySQL)"
          className="w-full h-7 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
        />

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
            placeholder="本地端口"
            title="本地端口"
            className="col-span-5 h-7 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] tabular-nums text-[var(--text-primary)] outline-none"
          />
        </div>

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
            placeholder="远端端口"
            title="远端端口"
            className="col-span-5 h-7 px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] tabular-nums text-[var(--text-primary)] outline-none"
          />
        </div>

        <button
          type="submit"
          disabled={submitting || remoteSessions.length === 0}
          className="w-full h-7 rounded-[5px] bg-[var(--accent)] text-[#06101B] text-[11.5px] font-semibold flex items-center justify-center gap-1 hover:brightness-110 disabled:opacity-50 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{submitting ? "启动中..." : "创建本地转发 (-L)"}</span>
        </button>
      </form>

      {/* Active & Stopped Tunnels */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1.5 tabular-nums">
        {tunnels.map((tun) => {
          const sess = sessions[tun.sessionId];
          const isActive = tun.status === "active";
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
                      void bridge.copyText(`${tun.localHost}:${tun.localPort}`);
                      toast.success(`已复制 ${tun.localHost}:${tun.localPort}`);
                    }}
                    className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                    title="复制本地转发地址"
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
                <span className="truncate text-[var(--accent)]">
                  {tun.localHost}:{tun.localPort}
                </span>
                <ArrowRight className="w-3 h-3 shrink-0 text-[var(--text-muted)]" />
                <span className="truncate text-[var(--text-primary)]">
                  {tun.remoteHost}:{tun.remotePort}
                </span>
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
              连接服务器后，可将远端内网数据库、Redis 或 Web 管理端口安全映射至本机。
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
