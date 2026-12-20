import React, { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Box,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Cpu,
  FileText,
  Globe,
  HardDrive,
  MemoryStick,
  Network,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCw,
  ServerCog,
  Skull,
  Square,
  Terminal,
  Timer,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { bridge } from "../lib/bridge";
import { formatKb, formatSpeed, formatUptime } from "../lib/format";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import type { CrontabJob, DockerContainerInfo, SystemdServiceInfo } from "../types";

function describeCronSchedule(sched: string): string {
  const s = sched.trim();
  if (s === "@reboot") return "系统开机时执行";
  if (s === "@daily" || s === "@midnight" || s === "0 0 * * *") return "每天 00:00";
  if (s === "@hourly" || s === "0 * * * *") return "每小时整点";
  if (s === "@weekly") return "每周日 00:00";
  if (s === "@monthly") return "每月 1 日 00:00";
  const mStep = s.match(/^\*\/(\d+)\s+\*\s+\*\s+\*\s+\*$/);
  if (mStep) return `每 ${mStep[1]} 分钟`;
  const daily = s.match(/^(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+\*$/);
  if (daily) return `每天 ${daily[2].padStart(2, "0")}:${daily[1].padStart(2, "0")}`;
  return s;
}

const Sparkline: React.FC<{
  values: number[];
  max?: number;
  color: string;
  width?: number;
  height?: number;
}> = ({ values, max = 100, color, width = 72, height = 18 }) => {
  const pts = useMemo(() => {
    const arr = values.length > 1 ? values : [0, values[0] ?? 0];
    const ceil = Math.max(max, ...arr, 1);
    return arr
      .map((v, idx) => {
        const x = (idx / (arr.length - 1)) * width;
        const y = height - (Math.max(0, v) / ceil) * (height - 2) - 1;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  }, [values, max, width, height]);

  return (
    <svg width={width} height={height} className="overflow-visible shrink-0">
      <polyline fill="none" stroke={color} strokeWidth="1.5" points={pts} />
    </svg>
  );
};

const AreaChart: React.FC<{
  seriesA: number[];
  seriesB?: number[];
  colorA: string;
  colorB?: string;
  max?: number;
  height?: number;
}> = ({ seriesA, seriesB, colorA, colorB = "#A78BFA", max, height = 76 }) => {
  const width = 320;
  const computedMax = useMemo(() => {
    const all = [...seriesA, ...(seriesB ?? [])];
    return Math.max(max ?? 0, ...all, 1);
  }, [seriesA, seriesB, max]);

  const toPoints = (arr: number[]) => {
    const list = arr.length > 1 ? arr : [0, arr[0] ?? 0];
    return list
      .map((v, i) => {
        const x = (i / (list.length - 1)) * width;
        const y = height - (Math.max(0, v) / computedMax) * (height - 6) - 3;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  };

  const ptsA = toPoints(seriesA);
  const ptsB = seriesB ? toPoints(seriesB) : "";

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-[76px] preserve-3d">
      <line x1="0" y1={height * 0.5} x2={width} y2={height * 0.5} stroke="var(--border-hairline)" strokeDasharray="3 3" />
      <polygon points={`0,${height} ${ptsA} ${width},${height}`} fill={colorA} fillOpacity="0.14" />
      <polyline fill="none" stroke={colorA} strokeWidth="1.8" points={ptsA} />
      {seriesB && (
        <>
          <polygon points={`0,${height} ${ptsB} ${width},${height}`} fill={colorB} fillOpacity="0.10" />
          <polyline fill="none" stroke={colorB} strokeWidth="1.6" points={ptsB} />
        </>
      )}
    </svg>
  );
};

export const TelemetryPanel: React.FC = () => {
  const {
    tabs,
    activeTabId,
    sessions,
    settings,
    telemetryExpanded,
    toggleTelemetry,
    telemetryHistory,
    latestTelemetry,
    pushTelemetry,
    sendCommandToScope,
  } = useAppStore(
    useShallow((s) => ({
      tabs: s.tabs,
      activeTabId: s.activeTabId,
      sessions: s.sessions,
      settings: s.settings,
      telemetryExpanded: s.telemetryExpanded,
      toggleTelemetry: s.toggleTelemetry,
      telemetryHistory: s.telemetryHistory,
      latestTelemetry: s.latestTelemetry,
      pushTelemetry: s.pushTelemetry,
      sendCommandToScope: s.sendCommandToScope,
    }))
  );

  const activeTab = tabs.find((t) => t.id === activeTabId);
  const activeSession = activeTab ? sessions[activeTab.primarySessionId] : undefined;
  const sessionId = activeSession?.sessionId ?? "";
  const kind = activeSession?.kind ?? "ssh";
  const isConnected = activeSession?.status !== "disconnected";
  const isRemote = Boolean(
    activeSession &&
      (kind === "ssh" || kind === "demo") &&
      activeSession.protocol !== "telnet" &&
      activeSession.protocol !== "serial"
  );

  const [procFilter, setProcFilter] = useState("");
  const [rightTab, setRightTab] = useState<"processes" | "ports" | "docker" | "services" | "cron">("processes");
  const [confirmKillPid, setConfirmKillPid] = useState<number | null>(null);
  const [pendingConfirmKey, setPendingConfirmKey] = useState<string | null>(null);
  const [busyKeys, setBusyKeys] = useState<Record<string, boolean>>({});
  const [containers, setContainers] = useState<DockerContainerInfo[]>([]);
  const [dockerLoading, setDockerLoading] = useState(false);
  const [dockerError, setDockerError] = useState<string | null>(null);
  const [services, setServices] = useState<SystemdServiceInfo[]>([]);
  const [servicesLoading, setServicesLoading] = useState(false);
  const [servicesError, setServicesError] = useState<string | null>(null);
  const [failedOnly, setFailedOnly] = useState(false);
  const [cronJobs, setCronJobs] = useState<CrontabJob[]>([]);
  const [cronLoading, setCronLoading] = useState(false);
  const [cronAdding, setCronAdding] = useState(false);
  const [newCronSched, setNewCronSched] = useState("0 3 * * *");
  const [newCronCmd, setNewCronCmd] = useState("");
  const [newCronComment, setNewCronComment] = useState("");

  const loadCron = React.useCallback(async () => {
    if (!sessionId || !isConnected) return;
    setCronLoading(true);
    try {
      const list = await bridge.listCrontabJobs(kind, sessionId);
      setCronJobs(list);
    } catch (err) {
      toast.error(`读取 crontab 失败: ${String(err)}`);
    } finally {
      setCronLoading(false);
    }
  }, [kind, sessionId, isConnected]);

  const persistCronJobs = async (next: CrontabJob[], msg: string, lockKey?: string) => {
    if (lockKey && busyKeys[lockKey]) return;
    if (lockKey) setBusyKeys((prev) => ({ ...prev, [lockKey]: true }));
    try {
      const saved = await bridge.saveCrontabJobs(kind, sessionId, next);
      setCronJobs(saved);
      toast.success(msg);
    } catch (err) {
      toast.error(`写入 crontab 失败: ${String(err)}`);
    } finally {
      if (lockKey) {
        setBusyKeys((prev) => {
          const copy = { ...prev };
          delete copy[lockKey];
          return copy;
        });
      }
    }
  };

  const loadDocker = React.useCallback(async () => {
    if (!sessionId || !isConnected) return;
    setDockerLoading(true);
    setDockerError(null);
    try {
      const list = await bridge.listDockerContainers(kind, sessionId);
      setContainers(list);
    } catch (err) {
      setContainers([]);
      setDockerError(String(err));
    } finally {
      setDockerLoading(false);
    }
  }, [kind, sessionId, isConnected]);

  const loadServices = React.useCallback(async () => {
    if (!sessionId || !isConnected) return;
    setServicesLoading(true);
    setServicesError(null);
    try {
      const list = await bridge.listSystemdServices(kind, sessionId);
      setServices(list);
    } catch (err) {
      setServices([]);
      setServicesError(String(err));
    } finally {
      setServicesLoading(false);
    }
  }, [kind, sessionId, isConnected]);

  useEffect(() => {
    setContainers([]);
    setDockerError(null);
    setServices([]);
    setServicesError(null);
    setCronJobs([]);
    setCronAdding(false);
    setConfirmKillPid(null);
    setPendingConfirmKey(null);
    setBusyKeys({});
  }, [sessionId]);

  useEffect(() => {
    if (!telemetryExpanded || !isRemote || !sessionId || !isConnected) return;
    if (rightTab === "docker") void loadDocker();
    if (rightTab === "services") void loadServices();
    if (rightTab === "cron") void loadCron();
  }, [telemetryExpanded, rightTab, isRemote, sessionId, isConnected, loadDocker, loadServices, loadCron]);

  useEffect(() => {
    setConfirmKillPid(null);
    if (!isRemote || !sessionId || !isConnected) return;
    let alive = true;
    let inFlight = false;

    const poll = async () => {
      if (!alive || document.hidden || inFlight) return;
      inFlight = true;
      try {
        const m = await bridge.pollMetrics(kind, sessionId);
        if (alive) pushTelemetry(sessionId, m);
      } catch {
        // silent transient telemetry failure
      } finally {
        inFlight = false;
      }
    };

    const onVisibility = () => {
      if (!document.hidden && alive) {
        void poll();
      }
    };

    if (!document.hidden) {
      void poll();
    }
    const timer = setInterval(poll, Math.max(1200, settings.telemetryIntervalMs || 2000));
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [isRemote, sessionId, kind, isConnected, settings.telemetryIntervalMs, pushTelemetry]);

  if (!isRemote) return null;

  const metrics = latestTelemetry[sessionId];
  const history = telemetryHistory[sessionId] ?? [];
  const cpuSeries = history.map((h) => h.cpuPercent);
  const memSeries = history.map((h) =>
    h.memTotalKb > 0 ? Math.round((h.memUsedKb / h.memTotalKb) * 100) : 0
  );
  const rxSeries = history.map((h) => h.netRxBps);
  const txSeries = history.map((h) => h.netTxBps);

  const memPct =
    metrics && metrics.memTotalKb > 0
      ? Math.round((metrics.memUsedKb / metrics.memTotalKb) * 100)
      : 0;
  const rootDisk = metrics?.disks.find((d) => d.mountPoint === "/") ?? metrics?.disks[0];
  const cpuThreshold = settings.alertCpuThreshold ?? 85;
  const memThreshold = settings.alertMemThreshold ?? 90;
  const diskThreshold = settings.alertDiskThreshold ?? 90;
  const cpuAlert = Boolean(metrics && metrics.cpuPercent >= cpuThreshold);
  const memAlert = Boolean(metrics && memPct >= memThreshold);
  const diskAlert = Boolean(rootDisk && rootDisk.usePercent >= diskThreshold);
  const hasAnyAlert = cpuAlert || memAlert || diskAlert;

  const handleDockerAction = async (
    c: DockerContainerInfo,
    action: "start" | "stop" | "restart"
  ) => {
    const lockKey = `docker:${c.id}`;
    if (busyKeys[lockKey]) return;
    setBusyKeys((prev) => ({ ...prev, [lockKey]: true }));
    try {
      await bridge.dockerContainerAction(kind, sessionId, c.id, action);
      toast.success(`容器 ${c.name} 已执行 ${action}`);
      void loadDocker();
    } catch (err) {
      toast.error(`Docker 操作失败: ${String(err)}`);
    } finally {
      setBusyKeys((prev) => {
        const copy = { ...prev };
        delete copy[lockKey];
        return copy;
      });
    }
  };

  const handleServiceAction = async (
    s: SystemdServiceInfo,
    action: "start" | "stop" | "restart" | "reload"
  ) => {
    const lockKey = `svc:${s.unit}`;
    if (busyKeys[lockKey]) return;
    setBusyKeys((prev) => ({ ...prev, [lockKey]: true }));
    try {
      await bridge.systemdServiceAction(kind, sessionId, s.unit, action);
      toast.success(`服务 ${s.unit} 已执行 ${action}`);
      void loadServices();
    } catch (err) {
      toast.error(`服务操作失败: ${String(err)}`);
    } finally {
      setBusyKeys((prev) => {
        const copy = { ...prev };
        delete copy[lockKey];
        return copy;
      });
    }
  };

  const handleKill = async (pid: number, cmd: string) => {
    try {
      await bridge.killProcess(kind, sessionId, pid);
      toast.success(`已发送 SIGTERM 至进程 ${pid} (${cmd})`);
      const m = await bridge.pollMetrics(kind, sessionId);
      pushTelemetry(sessionId, m);
    } catch (err) {
      toast.error(`终止进程失败: ${String(err)}`);
    }
  };

  return (
    <section className="shrink-0 bg-[var(--bg-surface)] border-t border-[var(--border-hairline)] select-none">
      {/* Compact 34px Live Telemetry Strip */}
      <div
        onClick={toggleTelemetry}
        className="h-[34px] px-3 flex items-center justify-between gap-2 cursor-pointer hover:bg-[var(--bg-elevated)]/60 transition-colors overflow-hidden"
      >
        <div className="flex items-center gap-3 min-w-0 flex-1 overflow-hidden text-[11px] tabular-nums">
          <div className="flex items-center gap-1.5 text-[var(--text-primary)] font-medium shrink-0">
            <Activity className="w-3.5 h-3.5 text-[var(--sig-emerald)]" />
            <span className="truncate max-w-[110px]">
              {metrics?.hostname || activeSession?.label}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <Cpu className={`w-3.5 h-3.5 ${cpuAlert ? "text-[var(--sig-crimson)] animate-pulse" : "text-[var(--accent)]"}`} />
            <span className="text-[var(--text-secondary)]">CPU</span>
            <span className={`font-mono-code font-semibold ${cpuAlert ? "text-[var(--sig-crimson)]" : "text-[var(--text-primary)]"}`}>
              {metrics ? `${metrics.cpuPercent.toFixed(1)}%` : "--"}
            </span>
            <span className="hidden xl:inline-flex">
              <Sparkline values={cpuSeries} max={100} color={cpuAlert ? "var(--sig-crimson)" : "var(--accent)"} width={48} height={14} />
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <MemoryStick className={`w-3.5 h-3.5 ${memAlert ? "text-[var(--sig-crimson)] animate-pulse" : "text-[var(--sig-violet)]"}`} />
            <span className="text-[var(--text-secondary)]">RAM</span>
            <span className={`font-mono-code ${memAlert ? "text-[var(--sig-crimson)] font-semibold" : "text-[var(--text-primary)]"}`}>
              {metrics ? `${memPct}%` : "--"}
            </span>
            <span className="hidden 2xl:inline-flex">
              <Sparkline values={memSeries} max={100} color={memAlert ? "var(--sig-crimson)" : "var(--sig-violet)"} width={40} height={14} />
            </span>
            <span className="hidden 2xl:inline font-mono-code text-[var(--text-muted)]">
              {metrics ? `(${formatKb(metrics.memUsedKb, 1)}/${formatKb(metrics.memTotalKb, 0)})` : ""}
            </span>
          </div>

          <div className="hidden lg:flex items-center gap-1 shrink-0">
            <HardDrive className={`w-3.5 h-3.5 ${diskAlert ? "text-[var(--sig-crimson)] animate-pulse" : "text-[var(--sig-amber)]"}`} />
            <span className={`font-mono-code ${diskAlert ? "text-[var(--sig-crimson)] font-semibold" : "text-[var(--text-primary)]"}`}>
              {rootDisk ? `${rootDisk.usePercent.toFixed(0)}%` : "--"}
            </span>
          </div>

          {hasAnyAlert && (
            <span className="px-1.5 py-0.5 rounded bg-[var(--sig-crimson)]/15 border border-[var(--sig-crimson)]/45 text-[var(--sig-crimson)] text-[10px] font-semibold inline-flex items-center gap-1 shrink-0">
              <AlertTriangle className="w-2.5 h-2.5" />
              <span>
                {[cpuAlert ? "CPU高" : "", memAlert ? "内存高" : "", diskAlert ? "磁盘满" : ""]
                  .filter(Boolean)
                  .join("/")}
              </span>
            </span>
          )}

          <div className="hidden md:flex items-center gap-1.5 shrink-0">
            <Network className="w-3.5 h-3.5 text-[var(--sig-emerald)]" />
            <span className="font-mono-code text-[var(--sig-emerald)]">
              ↓{metrics ? formatSpeed(metrics.netRxBps) : "--"}
            </span>
            <span className="hidden xl:inline font-mono-code text-[var(--sig-violet)]">
              ↑{metrics ? formatSpeed(metrics.netTxBps) : "--"}
            </span>
          </div>

          <div className="hidden 2xl:flex items-center gap-1.5 shrink-0">
            <Timer className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span className="font-mono-code text-[var(--text-secondary)]">
              {metrics ? metrics.loadAvg.map((v) => v.toFixed(2)).join(" ") : "--"}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[10.5px] text-[var(--sig-emerald)]">
              {metrics ? `${metrics.rttMs} ms` : "--"}
            </span>
          </div>
        </div>

        <button
          type="button"
          className="flex items-center gap-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] shrink-0 whitespace-nowrap cursor-pointer"
        >
          <span>{telemetryExpanded ? "收起仪表盘" : "负载仪表盘"}</span>
          {telemetryExpanded ? (
            <ChevronDown className="w-3.5 h-3.5" />
          ) : (
            <ChevronUp className="w-3.5 h-3.5" />
          )}
        </button>
      </div>

      {/* Expandable Full Server Load Dashboard */}
      {telemetryExpanded && !metrics && (
        <div className="border-t border-[var(--border-hairline)] bg-[var(--bg-void)]/75 px-3 py-3 text-[11.5px] text-[var(--text-secondary)] flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-[var(--accent)] animate-pulse" />
          <span>正在采集服务器实时负载与进程指标...</span>
        </div>
      )}
      {telemetryExpanded && metrics && (
        <div className="border-t border-[var(--border-hairline)] bg-[var(--bg-void)]/75">
          {/* Quick Diagnostic Bar */}
          <div className="px-3 py-1.5 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)]/70 flex items-center justify-between gap-2 flex-wrap">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">
              一键运维诊断
            </span>
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => {
                  void sendCommandToScope(
                    "du -sh /* 2>/dev/null | sort -hr | head -n 10",
                    "pane",
                    true
                  );
                  toast.success("已发送「大文件 Top10」排查指令");
                }}
                className="h-6 px-2 rounded-[4px] bg-[var(--bg-void)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[10.5px] text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
              >
                <HardDrive className="w-3 h-3 text-[var(--sig-amber)]" />
                <span>大文件 Top10</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  void sendCommandToScope(
                    "getent hosts example.com || nslookup example.com; ping -c 2 -W 3 1.1.1.1 || ping -c 2 -W 3 223.5.5.5",
                    "pane",
                    true
                  );
                  toast.success("已发送「检查 DNS/外网」诊断指令");
                }}
                className="h-6 px-2 rounded-[4px] bg-[var(--bg-void)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[10.5px] text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
              >
                <Globe className="w-3 h-3 text-[var(--accent)]" />
                <span>检查 DNS/外网</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  void sendCommandToScope(
                    "systemctl list-units --type=service --state=running,failed --no-pager | head -n 25",
                    "pane",
                    true
                  );
                  toast.success("已发送「查看系统服务」指令");
                }}
                className="h-6 px-2 rounded-[4px] bg-[var(--bg-void)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[10.5px] text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
              >
                <ServerCog className="w-3 h-3 text-[var(--sig-emerald)]" />
                <span>查看系统服务</span>
              </button>
            </div>
          </div>

          <div className="@container max-h-[270px] p-3 overflow-y-auto grid grid-cols-1 @3xl:grid-cols-3 gap-3 tabular-nums">
          {/* CPU + Per-core */}
          <div className="min-w-0 p-2.5 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] flex flex-col justify-between space-y-2 overflow-hidden">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-[11px] text-[var(--text-secondary)]">CPU 实时负载</div>
                <div className="text-[18px] font-semibold font-mono-code text-[var(--accent)]">
                  {metrics.cpuPercent.toFixed(1)}%
                </div>
              </div>
              <div className="text-right text-[10.5px] text-[var(--text-muted)]">
                <div>{metrics.cpuCores.length || 1} vCPU</div>
                <div className="truncate max-w-[140px]">{metrics.cpuModel || metrics.arch}</div>
              </div>
            </div>
            <AreaChart seriesA={cpuSeries} colorA="var(--accent)" max={100} />
            {metrics.cpuCores.length > 0 && (
              <div className="grid grid-cols-4 gap-1">
                {metrics.cpuCores.slice(0, 8).map((val, idx) => (
                  <div key={idx} className="text-[10px] font-mono-code">
                    <div className="flex justify-between text-[var(--text-muted)]">
                      <span>C{idx}</span>
                      <span>{val.toFixed(0)}%</span>
                    </div>
                    <div className="h-1 rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                      <div
                        className="h-full bg-[var(--accent)]"
                        style={{ width: `${Math.min(100, val)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Memory + Network */}
          <div className="min-w-0 p-2.5 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] flex flex-col justify-between space-y-2 overflow-hidden">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  网络吞吐 (TCP {metrics.tcpEstablished} conn)
                </div>
                <div className="flex items-center gap-3 text-[13px] font-mono-code font-semibold mt-0.5">
                  <span className="text-[var(--sig-emerald)]">↓ {formatSpeed(metrics.netRxBps)}</span>
                  <span className="text-[var(--sig-violet)]">↑ {formatSpeed(metrics.netTxBps)}</span>
                </div>
              </div>
              <div className="text-right text-[10.5px] font-mono-code text-[var(--text-muted)]">
                <div>Up {formatUptime(metrics.uptimeSec)}</div>
                <div className="truncate max-w-[130px]">{metrics.osName}</div>
              </div>
            </div>

            <AreaChart seriesA={rxSeries} seriesB={txSeries} colorA="var(--sig-emerald)" colorB="var(--sig-violet)" />

            {/* Memory & Swap Bars */}
            <div className="space-y-1.5 pt-1 border-t border-[var(--border-hairline)]">
              <div className="flex justify-between text-[11px]">
                <span className="text-[var(--text-secondary)]">物理内存</span>
                <span className="font-mono-code text-[var(--text-primary)]">
                  {formatKb(metrics.memUsedKb)} / {formatKb(metrics.memTotalKb)} ({memPct}%)
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                <div
                  className="h-full bg-[var(--sig-violet)]"
                  style={{ width: `${Math.min(100, memPct)}%` }}
                />
              </div>
              {metrics.swapTotalKb > 0 && (
                <div className="flex justify-between text-[10.5px] text-[var(--text-muted)] font-mono-code">
                  <span>Swap</span>
                  <span>
                    {formatKb(metrics.swapUsedKb)} / {formatKb(metrics.swapTotalKb)}
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Disks & Top Processes / Listening Ports / Docker / Systemd */}
          <div className="min-w-0 p-2.5 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] flex flex-col min-h-0 space-y-2 overflow-hidden">
            <div className="flex items-center justify-between gap-1.5 min-w-0 flex-wrap">
              <div className="flex items-center gap-0.5 rounded-[4px] bg-[var(--bg-void)] p-0.5 border border-[var(--border-hairline)] text-[10px]">
                <button
                  type="button"
                  onClick={() => setRightTab("processes")}
                  className={`px-1.5 py-0.5 rounded-[3px] cursor-pointer ${
                    rightTab === "processes"
                      ? "bg-[var(--accent)] text-[var(--accent-fg)] font-semibold"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  进程
                </button>
                <button
                  type="button"
                  onClick={() => setRightTab("ports")}
                  className={`px-1.5 py-0.5 rounded-[3px] flex items-center gap-0.5 cursor-pointer ${
                    rightTab === "ports"
                      ? "bg-[var(--sig-emerald)] text-[var(--accent-fg)] font-semibold"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Radio className="w-2.5 h-2.5" />
                  <span>端口({metrics.listeningPorts?.length ?? 0})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setRightTab("docker")}
                  className={`px-1.5 py-0.5 rounded-[3px] flex items-center gap-0.5 cursor-pointer ${
                    rightTab === "docker"
                      ? "bg-[var(--sig-violet)] text-[var(--accent-fg)] font-semibold"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Box className="w-2.5 h-2.5" />
                  <span>Docker</span>
                </button>
                <button
                  type="button"
                  onClick={() => setRightTab("services")}
                  className={`px-1.5 py-0.5 rounded-[3px] flex items-center gap-0.5 cursor-pointer ${
                    rightTab === "services"
                      ? "bg-[var(--sig-amber)] text-[var(--accent-fg)] font-semibold"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <ServerCog className="w-2.5 h-2.5" />
                  <span>服务</span>
                </button>
                <button
                  type="button"
                  onClick={() => setRightTab("cron")}
                  className={`px-1.5 py-0.5 rounded-[3px] flex items-center gap-0.5 cursor-pointer ${
                    rightTab === "cron"
                      ? "bg-[var(--accent)] text-[var(--accent-fg)] font-semibold"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <CalendarClock className="w-2.5 h-2.5" />
                  <span>定时</span>
                </button>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {(rightTab === "docker" || rightTab === "services" || rightTab === "cron") && (
                  <button
                    type="button"
                    onClick={() =>
                      rightTab === "docker"
                        ? void loadDocker()
                        : rightTab === "services"
                        ? void loadServices()
                        : void loadCron()
                    }
                    className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                    title="刷新列表"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${
                        (rightTab === "docker" && dockerLoading) ||
                        (rightTab === "services" && servicesLoading) ||
                        (rightTab === "cron" && cronLoading)
                          ? "animate-spin text-[var(--accent)]"
                          : ""
                      }`}
                    />
                  </button>
                )}
                {rightTab === "cron" && (
                  <button
                    type="button"
                    onClick={() => setCronAdding((v) => !v)}
                    className="h-5 px-1.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] text-[9.5px] font-semibold flex items-center gap-0.5 cursor-pointer"
                  >
                    <Plus className="w-2.5 h-2.5" />
                    <span>新增</span>
                  </button>
                )}
                {rightTab === "services" && (
                  <button
                    type="button"
                    onClick={() => setFailedOnly((v) => !v)}
                    className={`h-5 px-1.5 rounded border text-[9.5px] cursor-pointer ${
                      failedOnly
                        ? "bg-[var(--sig-crimson)]/15 border-[var(--sig-crimson)] text-[var(--sig-crimson)] font-semibold"
                        : "bg-[var(--bg-void)] border-[var(--border-hairline)] text-[var(--text-muted)]"
                    }`}
                  >
                    仅异常
                  </button>
                )}
                <input
                  type="text"
                  value={procFilter}
                  onChange={(e) => setProcFilter(e.target.value)}
                  placeholder="筛选..."
                  className="w-20 shrink-0 h-5 px-1.5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[10px] outline-none text-[var(--text-primary)]"
                />
              </div>
            </div>

            {/* Disk summary pills */}
            <div className="flex flex-wrap gap-1.5">
              {metrics.disks.slice(0, 3).map((d) => (
                <div
                  key={d.mountPoint}
                  className="px-2 py-0.5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[10.5px] font-mono-code flex items-center gap-1.5"
                >
                  <span className="text-[var(--text-secondary)]">{d.mountPoint}</span>
                  <span
                    className={
                      d.usePercent > 85
                        ? "text-[var(--sig-crimson)]"
                        : d.usePercent > 70
                        ? "text-[var(--sig-amber)]"
                        : "text-[var(--sig-emerald)]"
                    }
                  >
                    {d.usePercent.toFixed(0)}%
                  </span>
                </div>
              ))}
            </div>

            {/* Process / Listening Ports / Docker / Systemd / Crontab Table */}
            <div className="flex-1 overflow-y-auto text-[11px] font-mono-code">
              {rightTab === "cron" ? (
                <div className="space-y-1.5">
                  {cronAdding && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!newCronSched.trim() || !newCronCmd.trim()) return;
                        const next: CrontabJob[] = [
                          ...cronJobs,
                          {
                            id: `cron-new-${Date.now()}`,
                            schedule: newCronSched.trim(),
                            command: newCronCmd.trim(),
                            comment: newCronComment.trim(),
                            enabled: true,
                          },
                        ];
                        void persistCronJobs(next, "已写入新定时任务（已自动备份原 crontab）").then(() => {
                          setNewCronCmd("");
                          setNewCronComment("");
                          setCronAdding(false);
                        });
                      }}
                      className="p-2 rounded bg-[var(--bg-void)] border border-[var(--accent)]/45 space-y-1.5"
                    >
                      <div className="flex items-center gap-1 flex-wrap text-[9.5px]">
                        {[
                          ["每5分", "*/5 * * * *"],
                          ["每小时", "0 * * * *"],
                          ["每天3点", "0 3 * * *"],
                          ["开机", "@reboot"],
                        ].map(([lbl, expr]) => (
                          <button
                            key={lbl}
                            type="button"
                            onClick={() => setNewCronSched(expr)}
                            className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--accent)] cursor-pointer"
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                      <div className="flex gap-1">
                        <input
                          type="text"
                          value={newCronSched}
                          onChange={(e) => setNewCronSched(e.target.value)}
                          placeholder="0 3 * * *"
                          className="w-24 h-6 px-1.5 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[10.5px] text-[var(--text-primary)] outline-none"
                        />
                        <input
                          type="text"
                          value={newCronCmd}
                          onChange={(e) => setNewCronCmd(e.target.value)}
                          placeholder="执行命令，如 /opt/backup.sh"
                          className="flex-1 h-6 px-1.5 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[10.5px] text-[var(--text-primary)] outline-none"
                        />
                      </div>
                      <div className="flex gap-1 items-center">
                        <input
                          type="text"
                          value={newCronComment}
                          onChange={(e) => setNewCronComment(e.target.value)}
                          placeholder="任务备注（可选）"
                          className="flex-1 h-6 px-1.5 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[10px] text-[var(--text-secondary)] outline-none"
                        />
                        <button
                          type="submit"
                          className="h-6 px-2.5 rounded bg-[var(--accent)] text-[var(--accent-fg)] text-[10px] font-semibold cursor-pointer"
                        >
                          保存
                        </button>
                      </div>
                    </form>
                  )}
                  {cronLoading && cronJobs.length === 0 ? (
                    <div className="py-4 text-center text-[11px] text-[var(--text-muted)]">
                      正在读取服务器 Crontab...
                    </div>
                  ) : cronJobs.length === 0 ? (
                    <div className="py-4 text-center text-[11px] text-[var(--text-muted)]">
                      当前用户暂无定时任务，点击上方「+ 新增」创建
                    </div>
                  ) : (
                    cronJobs
                      .filter(
                        (j) =>
                          !procFilter ||
                          j.command.toLowerCase().includes(procFilter.toLowerCase()) ||
                          j.comment.toLowerCase().includes(procFilter.toLowerCase())
                      )
                      .map((j) => (
                        <div
                          key={j.id}
                          className={`px-2 py-1 rounded bg-[var(--bg-void)]/75 border border-[var(--border-hairline)] flex items-center justify-between gap-1.5 ${
                            j.enabled ? "" : "opacity-55"
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="px-1 rounded bg-[var(--accent-soft)] text-[var(--accent)] text-[9.5px] shrink-0">
                                {j.schedule}
                              </span>
                              <span className="text-[9.5px] text-[var(--sig-emerald)] truncate">
                                {describeCronSchedule(j.schedule)}
                              </span>
                              {j.comment && (
                                <span className="text-[9.5px] text-[var(--text-muted)] truncate">
                                  · {j.comment}
                                </span>
                              )}
                            </div>
                            <div className="text-[10.5px] text-[var(--text-primary)] truncate">
                              {j.command}
                            </div>
                          </div>
                          <div className="flex items-center gap-0.5 shrink-0">
                            {(() => {
                              const lockKey = `cron:${j.id}`;
                              const delConfirmKey = `cron:delete:${j.id}`;
                              const isBusy = Boolean(busyKeys[lockKey]);
                              if (pendingConfirmKey === delConfirmKey) {
                                return (
                                  <span className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => {
                                        setPendingConfirmKey(null);
                                        void persistCronJobs(
                                          cronJobs.filter((x) => x.id !== j.id),
                                          "已删除该定时任务",
                                          lockKey
                                        );
                                      }}
                                      className="px-1.5 py-0.5 rounded bg-[var(--sig-crimson)] text-white text-[9.5px] font-semibold disabled:opacity-50 cursor-pointer"
                                    >
                                      确认删除
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => setPendingConfirmKey(null)}
                                      className="px-1.5 py-0.5 rounded border border-[var(--border-hairline)] text-[var(--text-muted)] text-[9.5px] disabled:opacity-50 cursor-pointer"
                                    >
                                      取消
                                    </button>
                                  </span>
                                );
                              }
                              return (
                                <>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() =>
                                      void persistCronJobs(
                                        cronJobs.map((x) =>
                                          x.id === j.id ? { ...x, enabled: !x.enabled } : x
                                        ),
                                        j.enabled ? "已暂停该定时任务" : "已恢复启用该定时任务",
                                        lockKey
                                      )
                                    }
                                    className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--accent)] disabled:opacity-45 cursor-pointer"
                                    title={j.enabled ? "暂停此定时任务" : "启用此定时任务"}
                                  >
                                    {j.enabled ? (
                                      <Square className="w-3 h-3" />
                                    ) : (
                                      <Play className="w-3 h-3" />
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => {
                                      void sendCommandToScope(j.command, "pane", true);
                                      toast.success("已在当前终端立即试跑该任务命令");
                                    }}
                                    className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--sig-emerald)] disabled:opacity-45 cursor-pointer"
                                    title="在终端立即执行一次"
                                  >
                                    <Terminal className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => setPendingConfirmKey(delConfirmKey)}
                                    className="p-1 rounded hover:bg-[var(--sig-crimson)]/15 text-[var(--text-muted)] hover:text-[var(--sig-crimson)] disabled:opacity-45 cursor-pointer"
                                    title="删除定时任务"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                </>
                              );
                            })()}
                          </div>
                        </div>
                      ))
                  )}
                </div>
              ) : rightTab === "docker" ? (
                dockerError ? (
                  <div className="py-4 text-center text-[11px] text-[var(--text-muted)]">
                    {dockerError}
                  </div>
                ) : dockerLoading && containers.length === 0 ? (
                  <div className="py-4 text-center text-[11px] text-[var(--text-muted)]">
                    正在获取 Docker 容器列表...
                  </div>
                ) : containers.length === 0 ? (
                  <div className="py-4 text-center text-[11px] text-[var(--text-muted)]">
                    暂无 Docker 容器
                  </div>
                ) : (
                  <div className="space-y-1">
                    {containers
                      .filter(
                        (c) =>
                          !procFilter ||
                          c.name.toLowerCase().includes(procFilter.toLowerCase()) ||
                          c.image.toLowerCase().includes(procFilter.toLowerCase())
                      )
                      .map((c) => {
                        const isUp = c.state === "running";
                        return (
                          <div
                            key={c.id}
                            className="px-2 py-1 rounded bg-[var(--bg-void)]/75 border border-[var(--border-hairline)] flex items-center justify-between gap-1.5"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                    isUp ? "bg-[var(--sig-emerald)]" : "bg-[var(--text-muted)]"
                                  }`}
                                />
                                <span className="text-[11px] font-semibold text-[var(--text-primary)] truncate">
                                  {c.name}
                                </span>
                                <span className="text-[9.5px] text-[var(--text-muted)] truncate">
                                  {c.image}
                                </span>
                              </div>
                              <div className="text-[9.5px] text-[var(--text-secondary)] truncate">
                                {c.status} {isUp ? `· CPU ${c.cpuPercent} · ${c.memUsage}` : ""}
                              </div>
                            </div>
                            <div className="flex items-center gap-0.5 shrink-0">
                              {(() => {
                                const lockKey = `docker:${c.id}`;
                                const isBusy = Boolean(busyKeys[lockKey]);
                                const stopKey = `docker:stop:${c.id}`;
                                const restartKey = `docker:restart:${c.id}`;
                                const confirmingStop = pendingConfirmKey === stopKey;
                                const confirmingRestart = pendingConfirmKey === restartKey;
                                if (confirmingStop || confirmingRestart) {
                                  const action = confirmingStop ? "stop" : "restart";
                                  return (
                                    <span className="inline-flex items-center gap-1">
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => {
                                          setPendingConfirmKey(null);
                                          void handleDockerAction(c, action);
                                        }}
                                        className={`px-1.5 py-0.5 rounded text-white text-[9.5px] font-semibold disabled:opacity-50 cursor-pointer ${
                                          confirmingStop
                                            ? "bg-[var(--sig-crimson)]"
                                            : "bg-[var(--sig-amber)]"
                                        }`}
                                      >
                                        {confirmingStop ? "确认停止" : "确认重启"}
                                      </button>
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => setPendingConfirmKey(null)}
                                        className="px-1.5 py-0.5 rounded border border-[var(--border-hairline)] text-[var(--text-muted)] text-[9.5px] disabled:opacity-50 cursor-pointer"
                                      >
                                        取消
                                      </button>
                                    </span>
                                  );
                                }
                                return (
                                  <>
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => {
                                        if (isUp) {
                                          setPendingConfirmKey(stopKey);
                                        } else {
                                          void handleDockerAction(c, "start");
                                        }
                                      }}
                                      className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--accent)] disabled:opacity-45 cursor-pointer"
                                      title={isUp ? "停止容器" : "启动容器"}
                                    >
                                      {isUp ? (
                                        <Square className="w-3 h-3" />
                                      ) : (
                                        <Play className="w-3 h-3" />
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => setPendingConfirmKey(restartKey)}
                                      className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--sig-amber)] disabled:opacity-45 cursor-pointer"
                                      title="重启容器"
                                    >
                                      <RotateCw
                                        className={`w-3 h-3 ${isBusy ? "animate-spin" : ""}`}
                                      />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        void sendCommandToScope(
                                          `docker logs -f --tail 100 ${c.name}`,
                                          "pane",
                                          true
                                        );
                                        toast.success(`已在终端追踪容器 ${c.name} 日志`);
                                      }}
                                      className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--sig-emerald)] cursor-pointer"
                                      title="在终端实时追踪日志"
                                    >
                                      <FileText className="w-3 h-3" />
                                    </button>
                                    {isUp && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          void sendCommandToScope(
                                            `docker exec -it ${c.name} sh -c 'command -v bash >/dev/null && exec bash || exec sh'`,
                                            "pane",
                                            true
                                          );
                                          toast.success(`正在进入容器 ${c.name} 终端`);
                                        }}
                                        className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--sig-violet)] cursor-pointer"
                                        title="进入容器交互终端 (docker exec -it)"
                                      >
                                        <Terminal className="w-3 h-3" />
                                      </button>
                                    )}
                                  </>
                                );
                              })()}
                            </div>
                          </div>
                        );
                      })}
                  </div>
                )
              ) : rightTab === "services" ? (
                servicesError ? (
                  <div className="py-4 text-center text-[11px] text-[var(--text-muted)]">
                    {servicesError}
                  </div>
                ) : servicesLoading && services.length === 0 ? (
                  <div className="py-4 text-center text-[11px] text-[var(--text-muted)]">
                    正在读取 Systemd 服务列表...
                  </div>
                ) : (
                  <div className="space-y-1">
                    {services
                      .filter((s) => {
                        if (failedOnly && s.activeState !== "failed") return false;
                        if (!procFilter) return true;
                        const q = procFilter.toLowerCase();
                        return (
                          s.unit.toLowerCase().includes(q) ||
                          s.description.toLowerCase().includes(q)
                        );
                      })
                      .slice(0, 40)
                      .map((s) => {
                        const isFailed = s.activeState === "failed";
                        const isActive = s.activeState === "active";
                        return (
                          <div
                            key={s.unit}
                            className="px-2 py-1 rounded bg-[var(--bg-void)]/75 border border-[var(--border-hairline)] flex items-center justify-between gap-1.5"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`px-1 rounded text-[9px] shrink-0 ${
                                    isFailed
                                      ? "bg-[var(--sig-crimson)]/20 text-[var(--sig-crimson)] font-semibold"
                                      : isActive
                                      ? "bg-[var(--sig-emerald)]/15 text-[var(--sig-emerald)]"
                                      : "bg-[var(--bg-elevated)] text-[var(--text-muted)]"
                                  }`}
                                >
                                  {s.activeState}
                                </span>
                                <span className="text-[11px] text-[var(--text-primary)] truncate">
                                  {s.unit}
                                </span>
                              </div>
                              {s.description && (
                                <div className="text-[9.5px] text-[var(--text-muted)] truncate">
                                  {s.description}
                                </div>
                              )}
                            </div>
                            <div className="flex items-center gap-0.5 shrink-0">
                              {(() => {
                                const lockKey = `svc:${s.unit}`;
                                const isBusy = Boolean(busyKeys[lockKey]);
                                const stopKey = `svc:stop:${s.unit}`;
                                const restartKey = `svc:restart:${s.unit}`;
                                const confirmingStop = pendingConfirmKey === stopKey;
                                const confirmingRestart = pendingConfirmKey === restartKey;
                                if (confirmingStop || confirmingRestart) {
                                  const action = confirmingStop ? "stop" : "restart";
                                  return (
                                    <span className="inline-flex items-center gap-1">
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => {
                                          setPendingConfirmKey(null);
                                          void handleServiceAction(s, action);
                                        }}
                                        className={`px-1.5 py-0.5 rounded text-white text-[9.5px] font-semibold disabled:opacity-50 cursor-pointer ${
                                          confirmingStop
                                            ? "bg-[var(--sig-crimson)]"
                                            : "bg-[var(--sig-amber)]"
                                        }`}
                                      >
                                        {confirmingStop ? "确认停止" : "确认重启"}
                                      </button>
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => setPendingConfirmKey(null)}
                                        className="px-1.5 py-0.5 rounded border border-[var(--border-hairline)] text-[var(--text-muted)] text-[9.5px] disabled:opacity-50 cursor-pointer"
                                      >
                                        取消
                                      </button>
                                    </span>
                                  );
                                }
                                return (
                                  <>
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => setPendingConfirmKey(restartKey)}
                                      className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--sig-amber)] disabled:opacity-45 cursor-pointer"
                                      title={`重启 ${s.unit}`}
                                    >
                                      <RotateCw
                                        className={`w-3 h-3 ${isBusy ? "animate-spin" : ""}`}
                                      />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => {
                                        if (isActive) {
                                          setPendingConfirmKey(stopKey);
                                        } else {
                                          void handleServiceAction(s, "start");
                                        }
                                      }}
                                      className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--accent)] disabled:opacity-45 cursor-pointer"
                                      title={isActive ? `停止 ${s.unit}` : `启动 ${s.unit}`}
                                    >
                                      {isActive ? (
                                        <Square className="w-3 h-3" />
                                      ) : (
                                        <Play className="w-3 h-3" />
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        void sendCommandToScope(
                                          `journalctl -u ${s.unit} -n 100 -f`,
                                          "pane",
                                          true
                                        );
                                        toast.success(`已在终端追踪 ${s.unit} 日志`);
                                      }}
                                      className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--sig-emerald)] cursor-pointer"
                                      title="在终端实时追踪 journalctl 日志"
                                    >
                                      <FileText className="w-3 h-3" />
                                    </button>
                                  </>
                                );
                              })()}
                            </div>
                          </div>
                        );
                      })}
                  </div>
                )
              ) : rightTab === "ports" ? (
                <table className="w-full text-left border-collapse">
                  <thead className="text-[10px] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
                    <tr>
                      <th className="py-1 font-normal">协议</th>
                      <th className="py-1 font-normal">监听地址</th>
                      <th className="py-1 font-normal">端口</th>
                      <th className="py-1 font-normal">进程</th>
                      <th className="py-1 font-normal text-right">PID</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)]/50">
                    {(metrics.listeningPorts ?? [])
                      .filter(
                        (lp) =>
                          !procFilter ||
                          String(lp.port).includes(procFilter) ||
                          lp.process.toLowerCase().includes(procFilter.toLowerCase()) ||
                          lp.localAddr.includes(procFilter)
                      )
                      .map((lp, idx) => (
                        <tr key={`${lp.protocol}-${lp.localAddr}-${lp.port}-${idx}`} className="hover:bg-[var(--bg-hover)]">
                          <td className="py-1 text-[var(--text-muted)] uppercase">{lp.protocol}</td>
                          <td className="py-1 text-[var(--text-secondary)] truncate max-w-[90px]">{lp.localAddr}</td>
                          <td className="py-1 text-[var(--accent)] font-semibold">{lp.port}</td>
                          <td className="py-1 text-[var(--sig-emerald)] truncate max-w-[90px]">{lp.process}</td>
                          <td className="py-1 text-right text-[var(--text-muted)]">{lp.pid ?? "-"}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              ) : (
                <table className="w-full text-left border-collapse">
                  <thead className="text-[10px] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
                    <tr>
                      <th className="py-1 font-normal">PID</th>
                      <th className="py-1 font-normal">CPU%</th>
                      <th className="py-1 font-normal">MEM%</th>
                      <th className="py-1 font-normal">CMD</th>
                      <th className="py-1 font-normal text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)]/50">
                    {metrics.processes
                      .filter(
                        (p) =>
                          !procFilter ||
                          p.command.toLowerCase().includes(procFilter.toLowerCase()) ||
                          String(p.pid).includes(procFilter)
                      )
                      .slice(0, 8)
                      .map((p) => (
                        <tr key={p.pid} className="hover:bg-[var(--bg-hover)]">
                          <td className="py-1 text-[var(--text-muted)]">{p.pid}</td>
                          <td className="py-1 text-[var(--accent)]">{p.cpuPercent.toFixed(1)}</td>
                          <td className="py-1 text-[var(--sig-violet)]">{p.memPercent.toFixed(1)}</td>
                          <td className="py-1 text-[var(--text-primary)] truncate max-w-[110px]">
                            {p.command}
                          </td>
                          <td className="py-1 text-right">
                            {confirmKillPid === p.pid ? (
                              <span className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmKillPid(null);
                                    void handleKill(p.pid, p.command);
                                  }}
                                  className="px-1 rounded bg-[var(--sig-crimson)] text-white text-[9.5px] font-semibold cursor-pointer"
                                >
                                  确认
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmKillPid(null)}
                                  className="px-1 rounded border border-[var(--border-hairline)] text-[var(--text-muted)] text-[9.5px] cursor-pointer"
                                >
                                  取消
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmKillPid(p.pid)}
                                className="p-0.5 rounded hover:bg-[var(--sig-crimson)]/20 text-[var(--text-muted)] hover:text-[var(--sig-crimson)] cursor-pointer"
                                title={`结束进程 ${p.pid}`}
                              >
                                <Skull className="w-3 h-3" />
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
          </div>
        </div>
      )}
    </section>
  );
};
