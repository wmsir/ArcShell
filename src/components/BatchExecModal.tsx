import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Layers,
  Loader2,
  Play,
  Search,
  Server,
  Square,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { bridge } from "../lib/bridge";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import type { BatchExecSummary, BatchHostResult } from "../types";

const PRESET_INSPECTIONS = [
  { label: "系统健康巡检", cmd: "hostname && uptime && free -h && df -h /" },
  { label: "磁盘高水位 (>80%)", cmd: "df -hP | awk 'NR==1 || int($5)>=80'" },
  { label: "异常 Systemd 服务", cmd: "systemctl --failed --no-pager || true" },
  { label: "Docker 运行容器", cmd: "docker ps --format 'table {{.Names}}\\t{{.Status}}\\t{{.Ports}}' 2>/dev/null || echo 'no docker'" },
  { label: "监听端口清单", cmd: "ss -tulnp 2>/dev/null | head -n 30" },
  { label: "内核与系统版本", cmd: "uname -a && (cat /etc/os-release 2>/dev/null | grep PRETTY_NAME || true)" },
];

const DANGEROUS_RE =
  /\b(rm\s+-[^\n]*r[^\n]*f|mkfs|shutdown|reboot|poweroff|halt|dd\s+if=|wipefs|chmod\s+-R\s+777\s+\/|iptables\s+-F)\b/i;

export const BatchExecModal: React.FC = () => {
  const {
    batchModalOpen,
    batchPreselectedHostIds,
    setBatchModalOpen,
    hosts,
    snippets,
    sessions,
  } = useAppStore(
    useShallow((s) => ({
      batchModalOpen: s.batchModalOpen,
      batchPreselectedHostIds: s.batchPreselectedHostIds,
      setBatchModalOpen: s.setBatchModalOpen,
      hosts: s.hosts,
      snippets: s.snippets,
      sessions: s.sessions,
    }))
  );

  const sshHosts = useMemo(
    () => hosts.filter((h) => (h.protocol || "ssh") === "ssh"),
    [hosts]
  );

  const [hostQuery, setHostQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [command, setCommand] = useState("hostname && uptime && df -h /");
  const [concurrency, setConcurrency] = useState(5);
  const [timeoutSec, setTimeoutSec] = useState(45);
  const [running, setRunning] = useState(false);
  const [confirmDangerous, setConfirmDangerous] = useState(false);
  const [liveResults, setLiveResults] = useState<BatchHostResult[]>([]);
  const [summary, setSummary] = useState<BatchExecSummary | null>(null);
  const [statusFilter, setStatusFilter] = useState<"all" | "ok" | "fail">("all");
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const runningRef = useRef(false);
  const runSeqRef = useRef(0);

  useEffect(() => {
    runningRef.current = running;
  }, [running]);

  const connectedHostIds = useMemo(() => {
    const s = new Set<string>();
    Object.values(sessions).forEach((sess) => {
      if (sess.hostId && sess.status === "connected") s.add(sess.hostId);
    });
    return s;
  }, [sessions]);

  useEffect(() => {
    if (!batchModalOpen) return;
    if (batchPreselectedHostIds && batchPreselectedHostIds.length > 0) {
      const next: Record<string, boolean> = {};
      for (const id of batchPreselectedHostIds) next[id] = true;
      setSelectedIds(next);
    }
  }, [batchModalOpen, batchPreselectedHostIds]);

  useEffect(() => {
    if (!batchModalOpen) return;
    let disposed = false;
    let unsub: (() => void) | undefined;
    void bridge
      .subscribeBatchProgress((evt) => {
        if (disposed || !runningRef.current) return;
        setLiveResults((prev) => {
          const idx = prev.findIndex((x) => x.hostId === evt.hostId);
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = evt;
            return copy;
          }
          return [...prev, evt];
        });
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unsub = fn;
        }
      });
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        if (runningRef.current) return;
        e.preventDefault();
        setBatchModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      disposed = true;
      unsub?.();
      window.removeEventListener("keydown", onKey);
    };
  }, [batchModalOpen, setBatchModalOpen]);

  const groupedHosts = useMemo(() => {
    const q = hostQuery.trim().toLowerCase();
    const filtered = sshHosts.filter(
      (h) =>
        !q ||
        h.name.toLowerCase().includes(q) ||
        h.host.toLowerCase().includes(q) ||
        h.group.toLowerCase().includes(q) ||
        (h.tags ?? []).some((t) => t.toLowerCase().includes(q))
    );
    const map = new Map<string, typeof filtered>();
    for (const h of filtered) {
      const g = h.group || "Default";
      const arr = map.get(g) ?? [];
      arr.push(h);
      map.set(g, arr);
    }
    return Array.from(map.entries());
  }, [sshHosts, hostQuery]);

  const chosenIds = useMemo(
    () => sshHosts.filter((h) => selectedIds[h.id]).map((h) => h.id),
    [sshHosts, selectedIds]
  );

  const displayedResults = useMemo(() => {
    const src = summary ? summary.results : liveResults;
    return src.filter((r) => {
      if (statusFilter === "ok") return r.ok;
      if (statusFilter === "fail") return !r.ok;
      return true;
    });
  }, [summary, liveResults, statusFilter]);

  if (!batchModalOpen) return null;

  const toggleGroup = (groupHosts: typeof sshHosts) => {
    const allSelected = groupHosts.every((h) => selectedIds[h.id]);
    setSelectedIds((prev) => {
      const next = { ...prev };
      groupHosts.forEach((h) => {
        next[h.id] = !allSelected;
      });
      return next;
    });
  };

  const handleRun = async (bypassDanger = false) => {
    if (running) return;
    if (chosenIds.length === 0) {
      toast.warning("请先在左侧勾选至少一台 SSH 主机");
      return;
    }
    if (!command.trim()) {
      toast.warning("请输入要批量执行的命令");
      return;
    }
    if (!bypassDanger && DANGEROUS_RE.test(command)) {
      setConfirmDangerous(true);
      toast.warning("检测到高危指令将在多台主机并发执行，请点击确认按钮继续");
      return;
    }
    const seq = ++runSeqRef.current;
    runningRef.current = true;
    setConfirmDangerous(false);
    setRunning(true);
    setSummary(null);
    setLiveResults([]);
    setExpandedIds({});

    try {
      const res = await bridge.batchExec({
        hostIds: chosenIds,
        command: command.trim(),
        concurrency,
        timeoutSec,
      });
      if (runSeqRef.current !== seq) return;
      setSummary(res);
      setLiveResults(res.results);
      // Auto-expand first 5 or failed hosts for immediate review
      const autoExp: Record<string, boolean> = {};
      res.results.forEach((r, idx) => {
        if (!r.ok || idx < 3) autoExp[r.hostId] = true;
      });
      setExpandedIds(autoExp);
      toast.success(`批量巡检完成：成功 ${res.succeeded}/${res.total} 台`);
    } catch (err) {
      if (runSeqRef.current !== seq) return;
      toast.error(`批量执行失败: ${String(err)}`);
    } finally {
      if (runSeqRef.current === seq) {
        runningRef.current = false;
        setRunning(false);
      }
    }
  };

  const handleCancelRun = () => {
    if (!runningRef.current) return;
    runSeqRef.current += 1;
    runningRef.current = false;
    setRunning(false);
    toast.info("已取消本次批量执行（已完成的主机结果已保留）");
  };

  const handleExportReport = async (fmt: "md" | "csv") => {
    const list = summary?.results ?? liveResults;
    if (list.length === 0) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    let content = "";
    if (fmt === "md") {
      const lines = [
        `# ArcShell 集群批量巡检报告`,
        ``,
        `- 执行时间: ${new Date().toLocaleString()}`,
        `- 命令: \`${command.trim()}\``,
        `- 总计: ${list.length} 台 · 成功: ${list.filter((r) => r.ok).length} · 失败: ${list.filter((r) => !r.ok).length}`,
        ``,
      ];
      for (const r of list) {
        lines.push(`## ${r.ok ? "✅" : "❌"} ${r.hostName} (${r.hostAddr}) [${r.group}]`);
        lines.push(`- 退出码: ${r.exitCode ?? "-"} · 耗时: ${r.durationMs}ms${r.error ? ` · 错误: ${r.error}` : ""}`);
        if (r.stdout.trim()) {
          lines.push("```text", r.stdout.trim(), "```");
        }
        if (r.stderr.trim()) {
          lines.push("```stderr", r.stderr.trim(), "```");
        }
        lines.push("");
      }
      content = lines.join("\n");
    } else {
      const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
      const rows = [
        "Host,Address,Group,Status,ExitCode,DurationMs,Error,Stdout",
        ...list.map((r) =>
          [
            esc(r.hostName),
            esc(r.hostAddr),
            esc(r.group),
            r.ok ? "OK" : "FAILED",
            r.exitCode ?? "",
            r.durationMs,
            esc(r.error || ""),
            esc(r.stdout.trim()),
          ].join(",")
        ),
      ];
      content = rows.join("\n");
    }
    try {
      const saved = await bridge.saveTextWithPicker(
        `arcshell-batch-${stamp}.${fmt}`,
        content,
        [{ name: fmt.toUpperCase(), extensions: [fmt] }]
      );
      if (saved) toast.success(`已导出巡检报告 → ${saved}`);
    } catch (err) {
      toast.error(`导出失败: ${String(err)}`);
    }
  };

  const progressDone = liveResults.length;
  const progressTotal = chosenIds.length || 1;
  const progressPct = Math.min(100, Math.round((progressDone / progressTotal) * 100));

  return (
    <div
      onClick={() => !running && setBatchModalOpen(false)}
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[1060px] h-[84vh] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-4 py-2.5 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[var(--accent)]" />
            <span className="text-[13px] font-semibold text-[var(--text-primary)]">
              多机批量执行 & 集群巡检台
            </span>
            <span className="text-[11px] text-[var(--text-muted)]">
              复用活跃会话 · 离线主机自动按密库建连并释放
            </span>
          </div>
          <button
            type="button"
            disabled={running}
            onClick={() => setBatchModalOpen(false)}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left: Host Picker */}
          <div className="w-[280px] shrink-0 border-r border-[var(--border-hairline)] flex flex-col bg-[var(--bg-surface)]">
            <div className="p-2.5 border-b border-[var(--border-hairline)] space-y-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={hostQuery}
                  onChange={(e) => setHostQuery(e.target.value)}
                  placeholder="按名称 / IP / 分组 / 标签筛选..."
                  className="w-full h-7 pl-8 pr-2 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[11.5px] text-[var(--text-primary)] outline-none"
                />
              </div>
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[var(--text-secondary)]">
                  已选 <strong className="text-[var(--accent)]">{chosenIds.length}</strong> / {sshHosts.length}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const all: Record<string, boolean> = {};
                      sshHosts.forEach((h) => (all[h.id] = true));
                      setSelectedIds(all);
                    }}
                    className="text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    全选
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedIds({})}
                    className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    清空
                  </button>
                </div>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-2">
              {groupedHosts.length === 0 ? (
                <div className="py-8 text-center text-[11.5px] text-[var(--text-muted)]">
                  暂无可选的 SSH 主机
                </div>
              ) : (
                groupedHosts.map(([group, list]) => {
                  const allIn = list.every((h) => selectedIds[h.id]);
                  return (
                    <div key={group} className="space-y-1">
                      <div className="flex items-center justify-between px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--text-secondary)]">
                        <span className="truncate">{group} ({list.length})</span>
                        <button
                          type="button"
                          onClick={() => toggleGroup(list)}
                          className="text-[var(--accent)] hover:underline cursor-pointer shrink-0"
                        >
                          {allIn ? "取消整组" : "选整组"}
                        </button>
                      </div>
                      {list.map((h) => {
                        const checked = Boolean(selectedIds[h.id]);
                        const online = connectedHostIds.has(h.id);
                        return (
                          <label
                            key={h.id}
                            className={`flex items-center gap-2 px-2 py-1.5 rounded-[5px] border text-[11.5px] cursor-pointer transition-colors ${
                              checked
                                ? "bg-[var(--accent-soft)] border-[var(--accent)]/50 text-[var(--text-primary)]"
                                : "bg-[var(--bg-void)]/50 border-transparent hover:border-[var(--border-hairline)] text-[var(--text-secondary)]"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setSelectedIds((prev) => ({ ...prev, [h.id]: !prev[h.id] }))
                              }
                            />
                            <Server className="w-3 h-3 shrink-0" style={{ color: h.colorTag }} />
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-medium text-[var(--text-primary)] flex items-center gap-1">
                                <span className="truncate">{h.name}</span>
                                {online && (
                                  <span
                                    className="w-1.5 h-1.5 rounded-full bg-[var(--sig-emerald)] shrink-0"
                                    title="复用当前已连接会话"
                                  />
                                )}
                              </div>
                              <div className="text-[10px] font-mono-code text-[var(--text-muted)] truncate">
                                {h.username}@{h.host}:{h.port}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Right: Command + Results */}
          <div className="flex-1 min-w-0 flex flex-col bg-[var(--bg-void)]/60">
            {/* Command Editor */}
            <div className="p-3 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] space-y-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[10.5px] text-[var(--text-muted)]">巡检模板：</span>
                {PRESET_INSPECTIONS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      setCommand(p.cmd);
                      setConfirmDangerous(false);
                    }}
                    className="px-2 py-0.5 rounded bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-hairline)] text-[10.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    {p.label}
                  </button>
                ))}
                {snippets.length > 0 && (
                  <select
                    value=""
                    onChange={(e) => {
                      const found = snippets.find((s) => s.id === e.target.value);
                      if (found) setCommand(found.command);
                    }}
                    className="h-6 px-2 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[10.5px] text-[var(--text-secondary)] outline-none"
                  >
                    <option value="">从命令片段载入...</option>
                    {snippets.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <textarea
                rows={3}
                value={command}
                onChange={(e) => {
                  setCommand(e.target.value);
                  setConfirmDangerous(false);
                }}
                placeholder="输入要在目标主机上并发执行的非交互 Shell 命令..."
                className="w-full p-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none font-mono-code text-[12px] text-[var(--text-primary)] resize-none"
              />

              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-3 text-[11px] text-[var(--text-secondary)]">
                  <label className="flex items-center gap-1.5">
                    <span>并发数</span>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={concurrency}
                      onChange={(e) => setConcurrency(Math.max(1, Math.min(20, Number(e.target.value) || 5)))}
                      className="w-14 h-6 px-1.5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] text-center font-mono-code text-[var(--text-primary)]"
                    />
                  </label>
                  <label className="flex items-center gap-1.5">
                    <span>单机超时(s)</span>
                    <input
                      type="number"
                      min={5}
                      max={300}
                      value={timeoutSec}
                      onChange={(e) => setTimeoutSec(Math.max(5, Math.min(300, Number(e.target.value) || 45)))}
                      className="w-16 h-6 px-1.5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] text-center font-mono-code text-[var(--text-primary)]"
                    />
                  </label>
                </div>

                <div className="flex items-center gap-2">
                  {confirmDangerous && (
                    <button
                      type="button"
                      onClick={() => void handleRun(true)}
                      className="h-7 px-3 rounded-[5px] bg-[var(--sig-crimson)] text-white text-[11.5px] font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>确认执行高危命令 ({chosenIds.length}台)</span>
                    </button>
                  )}
                  {running && (
                    <button
                      type="button"
                      onClick={handleCancelRun}
                      className="h-7 px-3 rounded-[5px] bg-[var(--sig-crimson)]/15 border border-[var(--sig-crimson)]/45 text-[var(--sig-crimson)] hover:bg-[var(--sig-crimson)]/25 text-[11.5px] font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <Square className="w-3 h-3 fill-current" />
                      <span>取消执行</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={running || chosenIds.length === 0}
                    onClick={() => void handleRun(false)}
                    className="h-7 px-3.5 rounded-[5px] bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold flex items-center gap-1.5 disabled:opacity-45 cursor-pointer hover:brightness-110"
                  >
                    {running ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Play className="w-3.5 h-3.5 fill-current" />
                    )}
                    <span>{running ? `执行中 (${progressDone}/${chosenIds.length})` : `并发执行 (${chosenIds.length}台)`}</span>
                  </button>
                </div>
              </div>

              {(running || liveResults.length > 0) && (
                <div className="space-y-1.5 pt-1">
                  <div className="h-1.5 w-full rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                    <div
                      className="h-full bg-[var(--accent)] transition-all duration-200"
                      style={{ width: `${summary ? 100 : progressPct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <div className="flex items-center gap-1.5">
                      {(
                        [
                          ["all", `全部 (${(summary?.results ?? liveResults).length})`],
                          ["ok", `成功 (${(summary?.results ?? liveResults).filter((r) => r.ok).length})`],
                          ["fail", `失败 (${(summary?.results ?? liveResults).filter((r) => !r.ok).length})`],
                        ] as const
                      ).map(([k, lbl]) => (
                        <button
                          key={k}
                          type="button"
                          onClick={() => setStatusFilter(k)}
                          className={`px-2 py-0.5 rounded text-[10.5px] cursor-pointer ${
                            statusFilter === k
                              ? "bg-[var(--accent-soft)] text-[var(--accent)] font-semibold"
                              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>

                    {liveResults.length > 0 && !running && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleExportReport("md")}
                          className="h-6 px-2 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[10.5px] text-[var(--text-primary)] flex items-center gap-1 cursor-pointer hover:border-[var(--accent)]"
                        >
                          <Download className="w-3 h-3" />
                          <span>导出 Markdown</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleExportReport("csv")}
                          className="h-6 px-2 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[10.5px] text-[var(--text-primary)] flex items-center gap-1 cursor-pointer hover:border-[var(--accent)]"
                        >
                          <Download className="w-3 h-3" />
                          <span>导出 CSV</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Results List */}
            <div className="flex-1 overflow-y-auto p-3 space-y-2 select-text">
              {displayedResults.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-[12px] text-[var(--text-muted)] space-y-1">
                  <Layers className="w-7 h-7 opacity-35" />
                  <span>在左侧勾选主机并点击「并发执行」，每台主机结果将在此实时汇总</span>
                </div>
              ) : (
                displayedResults.map((r) => {
                  const open = Boolean(expandedIds[r.hostId]);
                  return (
                    <div
                      key={r.hostId}
                      className="rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedIds((prev) => ({ ...prev, [r.hostId]: !prev[r.hostId] }))
                        }
                        className="w-full px-3 py-2 flex items-center justify-between gap-2 hover:bg-[var(--bg-elevated)]/60 cursor-pointer text-left"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {open ? (
                            <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                          )}
                          {r.ok ? (
                            <CheckCircle2 className="w-4 h-4 text-[var(--sig-emerald)] shrink-0" />
                          ) : (
                            <XCircle className="w-4 h-4 text-[var(--sig-crimson)] shrink-0" />
                          )}
                          <span className="text-[12px] font-semibold text-[var(--text-primary)] truncate">
                            {r.hostName}
                          </span>
                          <span className="text-[10.5px] font-mono-code text-[var(--text-muted)] truncate">
                            {r.hostAddr}
                          </span>
                          {r.reusedSession && (
                            <span className="px-1.5 py-0.5 rounded bg-[var(--sig-emerald)]/12 text-[var(--sig-emerald)] text-[9.5px]">
                              复用会话
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 text-[10.5px] font-mono-code shrink-0">
                          <span
                            className={
                              r.ok ? "text-[var(--sig-emerald)]" : "text-[var(--sig-crimson)]"
                            }
                          >
                            exit {r.exitCode ?? "-"}
                          </span>
                          <span className="text-[var(--text-muted)]">{r.durationMs}ms</span>
                        </div>
                      </button>

                      {open && (
                        <div className="px-3 pb-2.5 pt-1 border-t border-[var(--border-hairline)]/60 bg-[var(--bg-void)] space-y-1.5">
                          {r.error && (
                            <div className="text-[11px] text-[var(--sig-crimson)] font-mono-code">
                              Error: {r.error}
                            </div>
                          )}
                          {r.stdout.trim() && (
                            <pre className="text-[11px] font-mono-code text-[var(--text-primary)] whitespace-pre-wrap break-all max-h-[260px] overflow-y-auto">
                              {r.stdout.trimEnd()}
                            </pre>
                          )}
                          {r.stderr.trim() && (
                            <pre className="text-[11px] font-mono-code text-[var(--sig-amber)] whitespace-pre-wrap break-all max-h-[160px] overflow-y-auto">
                              {r.stderr.trimEnd()}
                            </pre>
                          )}
                          {!r.stdout.trim() && !r.stderr.trim() && !r.error && (
                            <div className="text-[11px] text-[var(--text-muted)]">(无输出)</div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
