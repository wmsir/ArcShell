import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  ArrowUpFromLine,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  File,
  FileCode2,
  FilePlus,
  Folder,
  FolderPlus,
  GitCompare,
  HardDrive,
  Link2,
  PackageOpen,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  RotateCw,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { bridge, isOhosRuntime, isTauriRuntime } from "../lib/bridge";
import {
  formatBytes,
  formatDateShort,
  formatSpeed,
  joinPosix,
  parentLocalPath,
  parentPosix,
} from "../lib/format";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import type { LocalFsEntry, SftpEntry, TabItem } from "../types";

interface SftpWorkspaceProps {
  tab: TabItem;
  standalone?: boolean;
  onSwitchStandaloneSession?: (sessionId: string) => void;
}

type SortKey = "name" | "size" | "type" | "mtime";
type SortDir = "asc" | "desc";
type QueueTab = "all" | "completed" | "failed" | "logs";
type DiffKind = "unique-local" | "unique-remote" | "newer" | "diff-size" | "same";

function joinLocalPath(base: string, name: string): string {
  const cleanName = name.replace(/^[/\\]+/, "");
  if (!base) return cleanName;
  if (/^[A-Za-z]:/.test(base) || base.includes("\\")) {
    return `${base.replace(/[/\\]+$/, "")}\\${cleanName}`;
  }
  return joinPosix(base, cleanName);
}

function quotePosix(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function isArchiveName(name: string): boolean {
  return /\.(tar\.gz|tgz|tar|zip)$/i.test(name);
}

function buildLocalSegments(fullPath: string): Array<{ label: string; path: string }> {
  if (!fullPath) return [];
  // Windows C:\Users\Admin
  if (/^[A-Za-z]:/.test(fullPath)) {
    const drive = `${fullPath.slice(0, 2)}\\`;
    const rest = fullPath.slice(2).replace(/^[/\\]+/, "");
    const parts = rest ? rest.split(/[/\\]+/).filter(Boolean) : [];
    const segs: Array<{ label: string; path: string }> = [{ label: fullPath.slice(0, 2), path: drive }];
    let acc = drive;
    for (const p of parts) {
      acc = acc.endsWith("\\") ? `${acc}${p}` : `${acc}\\${p}`;
      segs.push({ label: p, path: acc });
    }
    return segs;
  }
  if (fullPath.startsWith("~/") || fullPath === "~") {
    const parts = fullPath === "~" ? [] : fullPath.slice(2).split("/").filter(Boolean);
    const segs = [{ label: "~", path: "~" }];
    let acc = "~";
    for (const p of parts) {
      acc = `${acc}/${p}`;
      segs.push({ label: p, path: acc });
    }
    return segs;
  }
  const parts = fullPath.split("/").filter(Boolean);
  const segs = [{ label: "/", path: "/" }];
  let acc = "";
  for (const p of parts) {
    acc = `${acc}/${p}`;
    segs.push({ label: p, path: acc });
  }
  return segs;
}

function buildPosixSegments(fullPath: string): Array<{ label: string; path: string }> {
  const parts = fullPath.split("/").filter(Boolean);
  const segs = [{ label: "/", path: "/" }];
  let acc = "";
  for (const p of parts) {
    acc = `${acc}/${p}`;
    segs.push({ label: p, path: acc });
  }
  return segs;
}

function formatTimeHmS(tsMs: number): string {
  const d = new Date(tsMs);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(
    d.getSeconds()
  ).padStart(2, "0")}`;
}

export const SftpWorkspace: React.FC<SftpWorkspaceProps> = ({
  tab,
  standalone = false,
  onSwitchStandaloneSession,
}) => {
  const {
    sessions,
    hosts,
    settings,
    updateSettings,
    connectSavedHost,
    openDemoSession,
    switchSftpTabSession,
    openSftpWindow,
    syncActiveBackendSessions,
    openTerminalForSession,
    localDirPath,
    localEntries,
    localRoots,
    loadLocalDir,
    loadLocalRoots,
    transfers,
    cancelTransfer,
    pauseTransfer,
    resumeTransfer,
    clearCompletedTransfers,
    sftpLogs,
    pushSftpLog,
    clearSftpLogs,
    sftpRefreshTick,
    sftpTargetPathBySession,
    setEditorState,
    setChmodState,
  } = useAppStore(
    useShallow((s) => ({
      sessions: s.sessions,
      hosts: s.hosts,
      settings: s.settings,
      updateSettings: s.updateSettings,
      connectSavedHost: s.connectSavedHost,
      openDemoSession: s.openDemoSession,
      switchSftpTabSession: s.switchSftpTabSession,
      openSftpWindow: s.openSftpWindow,
      syncActiveBackendSessions: s.syncActiveBackendSessions,
      openTerminalForSession: s.openTerminalForSession,
      localDirPath: s.localDirPath,
      localEntries: s.localEntries,
      localRoots: s.localRoots,
      loadLocalDir: s.loadLocalDir,
      loadLocalRoots: s.loadLocalRoots,
      transfers: s.transfers,
      cancelTransfer: s.cancelTransfer,
      pauseTransfer: s.pauseTransfer,
      resumeTransfer: s.resumeTransfer,
      clearCompletedTransfers: s.clearCompletedTransfers,
      sftpLogs: s.sftpLogs,
      pushSftpLog: s.pushSftpLog,
      clearSftpLogs: s.clearSftpLogs,
      sftpRefreshTick: s.sftpRefreshTick,
      sftpTargetPathBySession: s.sftpTargetPathBySession,
      setEditorState: s.setEditorState,
      setChmodState: s.setChmodState,
    }))
  );

  const remoteSessions = useMemo(
    () =>
      Object.values(sessions).filter(
        (s) =>
          (s.kind === "ssh" || s.kind === "demo") &&
          s.protocol !== "telnet" &&
          s.protocol !== "serial"
      ),
    [sessions]
  );

  const activeSession =
    (tab.primarySessionId &&
    sessions[tab.primarySessionId]?.protocol !== "telnet" &&
    sessions[tab.primarySessionId]?.protocol !== "serial"
      ? sessions[tab.primarySessionId]
      : undefined) || remoteSessions[0];

  const sessionId = activeSession?.sessionId ?? "";
  const sessionKind = activeSession?.kind ?? "demo";
  const isTelnetOnly =
    Boolean(tab.primarySessionId) &&
    (sessions[tab.primarySessionId]?.protocol === "telnet" ||
      sessions[tab.primarySessionId]?.protocol === "serial");

  // Split & Dock geometry
  const stageRef = useRef<HTMLDivElement>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const localScrollRef = useRef<HTMLDivElement>(null);
  const remoteScrollRef = useRef<HTMLDivElement>(null);
  const [localScrollTop, setLocalScrollTop] = useState(0);
  const [remoteScrollTop, setRemoteScrollTop] = useState(0);
  const [localViewportH, setLocalViewportH] = useState(520);
  const [remoteViewportH, setRemoteViewportH] = useState(520);
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [dockHeight, setDockHeight] = useState(190);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [draggingDock, setDraggingDock] = useState(false);
  const [queueTab, setQueueTab] = useState<QueueTab>("all");

  // Productivity toggles
  const [syncBrowse, setSyncBrowse] = useState(false);
  const [compareMode, setCompareMode] = useState(false);

  // Local explorer state
  const [localHist, setLocalHist] = useState<{ items: string[]; idx: number }>({
    items: [],
    idx: -1,
  });
  const [localFilter, setLocalFilter] = useState("");
  const [localEditPath, setLocalEditPath] = useState(false);
  const [localPathDraft, setLocalPathDraft] = useState("");
  const [localSelectedPaths, setLocalSelectedPaths] = useState<string[]>([]);
  const [localAnchorIdx, setLocalAnchorIdx] = useState<number | null>(null);
  const [localSort, setLocalSort] = useState<{ key: SortKey; dir: SortDir }>({
    key: "name",
    dir: "asc",
  });
  const [localDropActive, setLocalDropActive] = useState(false);
  const [localPrompt, setLocalPrompt] = useState<{
    mode: "mkdir" | "rename";
    targetPath?: string;
    value: string;
  } | null>(null);
  const [localDeleteTargets, setLocalDeleteTargets] = useState<LocalFsEntry[] | null>(null);
  const [localCtxMenu, setLocalCtxMenu] = useState<{
    x: number;
    y: number;
    entry: LocalFsEntry | null;
  } | null>(null);

  // Remote explorer state
  const [remotePath, setRemotePath] = useState("/");
  const [remoteEntries, setRemoteEntries] = useState<SftpEntry[]>([]);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteHist, setRemoteHist] = useState<{ items: string[]; idx: number }>({
    items: [],
    idx: -1,
  });
  const [remoteFilter, setRemoteFilter] = useState("");
  const [remoteEditPath, setRemoteEditPath] = useState(false);
  const [remotePathDraft, setRemotePathDraft] = useState("/");
  const [remoteSelectedPaths, setRemoteSelectedPaths] = useState<string[]>([]);
  const [remoteAnchorIdx, setRemoteAnchorIdx] = useState<number | null>(null);
  const [remoteSort, setRemoteSort] = useState<{ key: SortKey; dir: SortDir }>({
    key: "name",
    dir: "asc",
  });
  const [remoteDropDir, setRemoteDropDir] = useState<string | null>(null);
  const [remotePrompt, setRemotePrompt] = useState<{
    mode: "mkdir" | "mkfile" | "rename";
    parentOrOld: string;
    value: string;
  } | null>(null);
  const [remoteDeleteTargets, setRemoteDeleteTargets] = useState<SftpEntry[] | null>(null);
  const [remoteCtxMenu, setRemoteCtxMenu] = useState<{
    x: number;
    y: number;
    entry: SftpEntry | null;
  } | null>(null);
  const [checksumModal, setChecksumModal] = useState<{
    entry: SftpEntry;
    loading: boolean;
    sha256: string;
    md5: string;
    expected: string;
    error?: string;
  } | null>(null);

  const remotePathRef = useRef(remotePath);
  remotePathRef.current = remotePath;
  const localDirRef = useRef(localDirPath);
  localDirRef.current = localDirPath;

  // Initialize local roots + initial dir
  useEffect(() => {
    if (localRoots.length === 0) {
      void loadLocalRoots();
    }
    if (!localDirPath) {
      void loadLocalDir(settings.defaultDownloadDir || undefined);
    }
  }, [localRoots.length, loadLocalRoots, localDirPath, loadLocalDir, settings.defaultDownloadDir]);

  useEffect(() => {
    if (!localDirPath) return;
    setLocalPathDraft(localDirPath);
    setLocalHist((prev) =>
      prev.items.length === 0 ? { items: [localDirPath], idx: 0 } : prev
    );
  }, [localDirPath]);

  const navigateLocal = useCallback(
    async (path: string, recordHist = true, allowSync = true) => {
      const prevDir = localDirRef.current;
      await loadLocalDir(path);
      const nextDir = useAppStore.getState().localDirPath || path;
      setLocalSelectedPaths([]);
      setLocalAnchorIdx(null);
      if (recordHist && nextDir && nextDir !== prevDir) {
        setLocalHist((prev) => {
          const sliced = prev.items.slice(0, prev.idx + 1);
          if (sliced[sliced.length - 1] === nextDir) return prev;
          const updated = [...sliced, nextDir];
          return { items: updated, idx: updated.length - 1 };
        });
      }

      if (allowSync && syncBrowse && sessionId && prevDir && nextDir !== prevDir) {
        if (parentLocalPath(prevDir) === nextDir) {
          void fetchRemote(parentPosix(remotePathRef.current), true, false);
        } else if (parentLocalPath(nextDir) === prevDir) {
          const seg = nextDir.split(/[/\\]/).filter(Boolean).pop();
          if (seg) {
            const match = remoteEntries.find((e) => e.isDir && e.name === seg);
            if (match) {
              void fetchRemote(match.path, true, false);
            } else {
              toast.info(`同步浏览：远程不存在目录 "${seg}"`);
            }
          }
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loadLocalDir, syncBrowse, sessionId, remoteEntries]
  );

  const fetchRemote = useCallback(
    async (targetPath: string, recordHist = true, allowSync = true) => {
      if (!sessionId) return;
      const prevRemote = remotePathRef.current;
      setRemoteLoading(true);
      try {
        const res = await bridge.sftpListDir(sessionKind, sessionId, targetPath);
        setRemotePath(res.path);
        setRemotePathDraft(res.path);
        setRemoteEntries(res.entries);
        setRemoteSelectedPaths([]);
        setRemoteAnchorIdx(null);
        if (recordHist) {
          setRemoteHist((prev) => {
            if (prev.items.length === 0) {
              return { items: [res.path], idx: 0 };
            }
            const sliced = prev.items.slice(0, prev.idx + 1);
            if (sliced[sliced.length - 1] === res.path) return prev;
            const updated = [...sliced, res.path];
            return { items: updated, idx: updated.length - 1 };
          });
        }
        pushSftpLog({ op: "LIST", detail: res.path, ok: true });

        if (allowSync && syncBrowse && prevRemote && res.path !== prevRemote) {
          if (parentPosix(prevRemote) === res.path) {
            const upLocal = parentLocalPath(localDirRef.current);
            if (upLocal) void navigateLocal(upLocal, true, false);
          } else if (parentPosix(res.path) === prevRemote) {
            const seg = res.path.split("/").filter(Boolean).pop();
            if (seg) {
              const match = localEntries.find((e) => e.isDir && e.name === seg);
              if (match) {
                void navigateLocal(match.path, true, false);
              } else {
                toast.info(`同步浏览：本地不存在目录 "${seg}"`);
              }
            }
          }
        }
      } catch (err) {
        pushSftpLog({ op: "LIST", detail: `${targetPath}: ${String(err)}`, ok: false });
        toast.error(`读取远程目录失败: ${String(err)}`);
      } finally {
        setRemoteLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sessionId, sessionKind, syncBrowse, localEntries]
  );

  // Initial load on session switch
  useEffect(() => {
    if (!sessionId) return;
    setRemoteHist({ items: [], idx: -1 });
    void fetchRemote(activeSession?.homeDir || ".", true, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // Refresh after uploads complete
  useEffect(() => {
    if (sftpRefreshTick > 0 && sessionId) {
      void fetchRemote(remotePathRef.current, false, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sftpRefreshTick]);

  // Refresh local dir when any new download finishes (survives clearCompletedTransfers)
  const seenCompletedDownloadsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    let hasNewCompleted = false;
    for (const tx of transfers) {
      if (
        tx.direction === "download" &&
        tx.status === "completed" &&
        !seenCompletedDownloadsRef.current.has(tx.taskId)
      ) {
        seenCompletedDownloadsRef.current.add(tx.taskId);
        hasNewCompleted = true;
      }
    }
    if (hasNewCompleted) {
      void loadLocalDir(localDirRef.current || undefined);
    }
  }, [transfers, loadLocalDir]);

  // Follow terminal CWD when enabled
  const syncedCwd = sessionId ? sftpTargetPathBySession[sessionId] : undefined;
  useEffect(() => {
    if (!settings.autoFollowCwd || !sessionId || !syncedCwd) return;
    if (syncedCwd !== remotePathRef.current) {
      void fetchRemote(syncedCwd, true, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncedCwd, settings.autoFollowCwd, sessionId]);

  // Close context menus on click
  useEffect(() => {
    if (!localCtxMenu && !remoteCtxMenu) return;
    const close = () => {
      setLocalCtxMenu(null);
      setRemoteCtxMenu(null);
    };
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [localCtxMenu, remoteCtxMenu]);

  // Tauri native Explorer file drag-and-drop into Remote Explorer pane
  useEffect(() => {
    if (!isTauriRuntime() || !sessionId) return;
    let unlisten: (() => void) | undefined;
    let active = true;

    const resolveDropDir = (x: number, y: number): string | null => {
      const dpr = window.devicePixelRatio || 1;
      const coords: Array<[number, number]> =
        dpr > 1 ? [[x, y], [x / dpr, y / dpr]] : [[x, y]];
      for (const [cx, cy] of coords) {
        const el = document.elementFromPoint(cx, cy) as HTMLElement | null;
        const host = el?.closest<HTMLElement>("[data-sftp-remote-drop-dir]");
        if (host?.dataset.sftpRemoteDropDir) {
          return host.dataset.sftpRemoteDropDir;
        }
      }
      return null;
    };

    void bridge
      .subscribeNativeFileDrop((ev) => {
        if (ev.type === "enter" || ev.type === "over") {
          setRemoteDropDir(resolveDropDir(ev.x, ev.y));
        } else if (ev.type === "drop") {
          const dir = resolveDropDir(ev.x, ev.y);
          setRemoteDropDir(null);
          if (dir && ev.paths.length > 0) {
            void bridge
              .sftpUpload(sessionKind, sessionId, ev.paths, dir)
              .then(() => {
                pushSftpLog({ op: "UPLOAD", detail: `${ev.paths.length} 项 → ${dir}`, ok: true });
                toast.success(`已加入上传队列 (${ev.paths.length} 项) → ${dir}`);
              })
              .catch((err) => {
                pushSftpLog({ op: "UPLOAD", detail: String(err), ok: false });
                toast.error(`上传失败: ${String(err)}`);
              });
          }
        } else {
          setRemoteDropDir(null);
        }
      })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      });

    return () => {
      active = false;
      unlisten?.();
    };
  }, [sessionId, sessionKind, pushSftpLog]);

  // Visible sorted entries
  const visibleLocal = useMemo(() => {
    const q = localFilter.trim().toLowerCase();
    const list = localEntries.filter(
      (e) =>
        (settings.sftpShowHidden || !e.name.startsWith(".")) &&
        (!q || e.name.toLowerCase().includes(q))
    );
    return [...list].sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      let cmp = 0;
      if (localSort.key === "name") cmp = a.name.localeCompare(b.name);
      else if (localSort.key === "size") cmp = a.size - b.size;
      else if (localSort.key === "type") {
        const ea = a.isDir ? "" : a.name.split(".").pop() || "";
        const eb = b.isDir ? "" : b.name.split(".").pop() || "";
        cmp = ea.localeCompare(eb);
      } else {
        cmp = a.modifiedTs - b.modifiedTs;
      }
      return localSort.dir === "asc" ? cmp : -cmp;
    });
  }, [localEntries, settings.sftpShowHidden, localFilter, localSort]);

  const visibleRemote = useMemo(() => {
    const q = remoteFilter.trim().toLowerCase();
    const list = remoteEntries.filter(
      (e) =>
        (settings.sftpShowHidden || !e.name.startsWith(".")) &&
        (!q || e.name.toLowerCase().includes(q))
    );
    return [...list].sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      let cmp = 0;
      if (remoteSort.key === "name") cmp = a.name.localeCompare(b.name);
      else if (remoteSort.key === "size") cmp = a.size - b.size;
      else if (remoteSort.key === "type") cmp = a.permissionsOctal.localeCompare(b.permissionsOctal);
      else cmp = a.modifiedTs - b.modifiedTs;
      return remoteSort.dir === "asc" ? cmp : -cmp;
    });
  }, [remoteEntries, settings.sftpShowHidden, remoteFilter, remoteSort]);

  // O(1) selection lookups: rows used to call Array.includes per entry, which is
  // O(rows x selected) on every render and stalls the UI in directories with many files.
  const localSelectedSet = useMemo(() => new Set(localSelectedPaths), [localSelectedPaths]);
  const remoteSelectedSet = useMemo(() => new Set(remoteSelectedPaths), [remoteSelectedPaths]);

  // Directory comparison maps
  const { localDiffMap, remoteDiffMap, uploadDiffCandidates, downloadDiffCandidates } = useMemo(() => {
    const lMap = new Map<string, DiffKind>();
    const rMap = new Map<string, DiffKind>();
    const upCand: LocalFsEntry[] = [];
    const downCand: SftpEntry[] = [];
    if (!compareMode) {
      return {
        localDiffMap: lMap,
        remoteDiffMap: rMap,
        uploadDiffCandidates: upCand,
        downloadDiffCandidates: downCand,
      };
    }

    const rByName = new Map(visibleRemote.map((r) => [r.name, r]));
    const lByName = new Map(visibleLocal.map((l) => [l.name, l]));

    for (const l of visibleLocal) {
      const r = rByName.get(l.name);
      if (!r) {
        lMap.set(l.path, "unique-local");
        upCand.push(l);
      } else if (!l.isDir && !r.isDir) {
        if (l.modifiedTs - r.modifiedTs > 2) {
          lMap.set(l.path, "newer");
          upCand.push(l);
        } else if (l.size !== r.size) {
          lMap.set(l.path, "diff-size");
          upCand.push(l);
        } else {
          lMap.set(l.path, "same");
        }
      } else {
        lMap.set(l.path, "same");
      }
    }

    for (const r of visibleRemote) {
      const l = lByName.get(r.name);
      if (!l) {
        rMap.set(r.path, "unique-remote");
        downCand.push(r);
      } else if (!r.isDir && !l.isDir) {
        if (r.modifiedTs - l.modifiedTs > 2) {
          rMap.set(r.path, "newer");
          downCand.push(r);
        } else if (r.size !== l.size) {
          rMap.set(r.path, "diff-size");
          downCand.push(r);
        } else {
          rMap.set(r.path, "same");
        }
      } else {
        rMap.set(r.path, "same");
      }
    }

    return {
      localDiffMap: lMap,
      remoteDiffMap: rMap,
      uploadDiffCandidates: upCand,
      downloadDiffCandidates: downCand,
    };
  }, [compareMode, visibleLocal, visibleRemote]);

  // Transfer actions
  const uploadPathsTo = async (paths: string[], targetDir: string) => {
    if (!sessionId || paths.length === 0) return;
    try {
      await bridge.sftpUpload(sessionKind, sessionId, paths, targetDir);
      pushSftpLog({ op: "UPLOAD", detail: `${paths.length} 项 → ${targetDir}`, ok: true });
      toast.success(`已加入上传队列 (${paths.length} 项) → ${targetDir}`);
    } catch (err) {
      pushSftpLog({ op: "UPLOAD", detail: String(err), ok: false });
      toast.error(`上传失败: ${String(err)}`);
    }
  };

  const downloadEntriesTo = async (items: SftpEntry[], targetLocalDir: string) => {
    if (!sessionId || items.length === 0) return;
    try {
      for (const item of items) {
        await bridge.sftpDownload(sessionKind, sessionId, item.path, targetLocalDir, item.isDir);
      }
      pushSftpLog({
        op: "DOWNLOAD",
        detail: `${items.length} 项 → ${targetLocalDir}`,
        ok: true,
      });
      toast.success(`已加入下载队列 (${items.length} 项) → ${targetLocalDir}`);
    } catch (err) {
      pushSftpLog({ op: "DOWNLOAD", detail: String(err), ok: false });
      toast.error(`下载失败: ${String(err)}`);
    }
  };

  const handleUploadSelected = () => {
    if (localSelectedPaths.length === 0) {
      toast.info("请在左侧本地文件列表勾选或选择要上传的文件");
      return;
    }
    void uploadPathsTo(localSelectedPaths, remotePath);
  };

  const handleDownloadSelected = () => {
    const items = visibleRemote.filter((e) => remoteSelectedSet.has(e.path));
    if (items.length === 0) {
      toast.info("请在右侧远程文件列表勾选或选择要下载的文件");
      return;
    }
    void downloadEntriesTo(items, localDirPath || settings.defaultDownloadDir || ".");
  };

  const handleOpenRemoteEditor = async (entry: SftpEntry) => {
    if (!sessionId || entry.isDir) return;
    try {
      const content = await bridge.sftpReadText(sessionKind, sessionId, entry.path);
      setEditorState({ sessionId, kind: sessionKind, path: entry.path, content });
      pushSftpLog({ op: "EDIT", detail: entry.path, ok: true });
    } catch (err) {
      pushSftpLog({ op: "EDIT", detail: `${entry.path}: ${String(err)}`, ok: false });
      toast.error(`无法打开文件编辑器: ${String(err)}`);
    }
  };

  const handleCdTerminal = async (dirPath: string) => {
    if (!sessionId) return;
    const panes = Object.values(useAppStore.getState().tabs)
      .filter((t) => t.viewMode !== "sftp")
      .flatMap((t) => (t.primarySessionId === sessionId ? [t.activePaneId] : []));
    if (panes.length === 0) {
      openTerminalForSession(sessionId);
      setTimeout(() => {
        const latestTab = useAppStore
          .getState()
          .tabs.find((t) => t.viewMode !== "sftp" && t.primarySessionId === sessionId);
        if (latestTab) {
          void bridge.writeShellPane(sessionKind, latestTab.activePaneId, `cd ${quotePosix(dirPath)}\r`);
        }
      }, 350);
    } else {
      await bridge.writeShellPane(sessionKind, panes[0], `cd ${quotePosix(dirPath)}\r`);
      openTerminalForSession(sessionId);
    }
    toast.success(`终端已切换至 ${dirPath}`);
  };

  const handleTailRemoteFile = async (filePath: string) => {
    if (!sessionId) return;
    const cmd = `tail -n 100 -f ${quotePosix(filePath)}\r`;
    const panes = Object.values(useAppStore.getState().tabs)
      .filter((t) => t.viewMode !== "sftp")
      .flatMap((t) => (t.primarySessionId === sessionId ? [t.activePaneId] : []));
    if (panes.length === 0) {
      openTerminalForSession(sessionId);
      setTimeout(() => {
        const latestTab = useAppStore
          .getState()
          .tabs.find((t) => t.viewMode !== "sftp" && t.primarySessionId === sessionId);
        if (latestTab) {
          void bridge.writeShellPane(sessionKind, latestTab.activePaneId, cmd);
        }
      }, 350);
    } else {
      await bridge.writeShellPane(sessionKind, panes[0], cmd);
      openTerminalForSession(sessionId);
    }
    toast.success(`已在终端启动实时追踪：tail -f ${filePath}`);
  };

  const handleComputeRemoteChecksum = async (entry: SftpEntry) => {
    if (!sessionId || entry.isDir) return;
    setChecksumModal({
      entry,
      loading: true,
      sha256: "",
      md5: "",
      expected: "",
    });
    if (sessionKind === "demo") {
      setChecksumModal({
        entry,
        loading: false,
        sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        md5: "d41d8cd98f00b204e9800998ecf8427e",
        expected: "",
      });
      return;
    }
    try {
      const q = quotePosix(entry.path);
      const cmd = `sh -c 'S=$(sha256sum ${q} 2>/dev/null || shasum -a 256 ${q} 2>/dev/null); M=$(md5sum ${q} 2>/dev/null || md5 -q ${q} 2>/dev/null); echo "SHA256:$S"; echo "MD5:$M"'`;
      const res = await bridge.execRemoteCommand(sessionId, cmd);
      let sha256 = "";
      let md5 = "";
      for (const line of (res.stdout || "").split(/\r?\n/)) {
        if (line.startsWith("SHA256:")) {
          sha256 = line.slice(7).trim().split(/\s+/)[0] || "";
        } else if (line.startsWith("MD5:")) {
          md5 = line.slice(4).trim().split(/\s+/)[0] || "";
        }
      }
      setChecksumModal((prev) =>
        prev
          ? {
              ...prev,
              loading: false,
              sha256,
              md5,
              error: !sha256 && !md5 ? res.stderr || "远端主机未安装 sha256sum / md5sum" : undefined,
            }
          : null
      );
      pushSftpLog({ op: "HASH", detail: `${entry.name} (${sha256.slice(0, 12) || md5.slice(0, 12)})`, ok: Boolean(sha256 || md5) });
    } catch (err) {
      setChecksumModal((prev) =>
        prev ? { ...prev, loading: false, error: String(err) } : null
      );
    }
  };

  const handleRunRemoteExec = async (cmd: string, label: string) => {
    if (!sessionId) return;
    if (sessionKind === "demo") {
      toast.info(`演示模式下已模拟执行：${label}`);
      return;
    }
    const toastId = toast.loading(`正在远程执行：${label}...`);
    try {
      const res = await bridge.execRemoteCommand(sessionId, cmd);
      if (res.exitCode !== 0) {
        pushSftpLog({ op: "EXEC", detail: `${label}: ${res.stderr}`, ok: false });
        toast.error(`执行失败 (exit ${res.exitCode}): ${res.stderr || res.stdout}`, { id: toastId });
      } else {
        pushSftpLog({ op: "EXEC", detail: label, ok: true });
        toast.success(`已完成：${label}`, { id: toastId });
        void fetchRemote(remotePath, false, false);
      }
    } catch (err) {
      toast.error(`执行异常: ${String(err)}`, { id: toastId });
    }
  };

  // Multi-select handlers
  const selectLocalItem = (idx: number, e: React.MouseEvent) => {
    const entry = visibleLocal[idx];
    if (!entry) return;
    if (e.shiftKey && localAnchorIdx !== null) {
      const lo = Math.min(localAnchorIdx, idx);
      const hi = Math.max(localAnchorIdx, idx);
      setLocalSelectedPaths(visibleLocal.slice(lo, hi + 1).map((x) => x.path));
    } else if (e.ctrlKey || e.metaKey) {
      setLocalSelectedPaths((prev) =>
        prev.includes(entry.path) ? prev.filter((p) => p !== entry.path) : [...prev, entry.path]
      );
      setLocalAnchorIdx(idx);
    } else {
      setLocalSelectedPaths([entry.path]);
      setLocalAnchorIdx(idx);
    }
  };

  const selectRemoteItem = (idx: number, e: React.MouseEvent) => {
    const entry = visibleRemote[idx];
    if (!entry) return;
    if (e.shiftKey && remoteAnchorIdx !== null) {
      const lo = Math.min(remoteAnchorIdx, idx);
      const hi = Math.max(remoteAnchorIdx, idx);
      setRemoteSelectedPaths(visibleRemote.slice(lo, hi + 1).map((x) => x.path));
    } else if (e.ctrlKey || e.metaKey) {
      setRemoteSelectedPaths((prev) =>
        prev.includes(entry.path) ? prev.filter((p) => p !== entry.path) : [...prev, entry.path]
      );
      setRemoteAnchorIdx(idx);
    } else {
      setRemoteSelectedPaths([entry.path]);
      setRemoteAnchorIdx(idx);
    }
  };

  // Inline local/remote ops
  const handleLocalPromptSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!localPrompt) return;
    const val = localPrompt.value.trim();
    if (!val) return;
    try {
      if (localPrompt.mode === "mkdir") {
        const nextDir = joinLocalPath(localDirPath, val);
        await bridge.localMkdir(nextDir);
        pushSftpLog({ op: "L_MKDIR", detail: nextDir, ok: true });
        toast.success(`已创建本地文件夹 ${val}`);
      } else if (localPrompt.mode === "rename" && localPrompt.targetPath) {
        const parent = parentLocalPath(localPrompt.targetPath) || localDirPath;
        const nextPath = joinLocalPath(parent, val);
        await bridge.localRename(localPrompt.targetPath, nextPath);
        pushSftpLog({ op: "L_RENAME", detail: `${localPrompt.targetPath} → ${nextPath}`, ok: true });
        toast.success(`已重命名为 ${val}`);
      }
      setLocalPrompt(null);
      await loadLocalDir(localDirPath);
    } catch (err) {
      pushSftpLog({ op: "LOCAL", detail: String(err), ok: false });
      toast.error(`本地操作失败: ${String(err)}`);
    }
  };

  const handleConfirmLocalDelete = async () => {
    if (!localDeleteTargets || localDeleteTargets.length === 0) return;
    try {
      for (const item of localDeleteTargets) {
        await bridge.localDelete(item.path, item.isDir);
      }
      pushSftpLog({
        op: "L_DELETE",
        detail: `删除 ${localDeleteTargets.length} 项本地文件`,
        ok: true,
      });
      toast.success(`已删除 ${localDeleteTargets.length} 项本地文件`);
      setLocalDeleteTargets(null);
      setLocalSelectedPaths([]);
      await loadLocalDir(localDirPath);
    } catch (err) {
      pushSftpLog({ op: "L_DELETE", detail: String(err), ok: false });
      toast.error(`删除本地文件失败: ${String(err)}`);
    }
  };

  const handleRemotePromptSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!remotePrompt || !sessionId) return;
    const val = remotePrompt.value.trim();
    if (!val) return;
    try {
      if (remotePrompt.mode === "mkdir") {
        const target = joinPosix(remotePrompt.parentOrOld, val);
        await bridge.sftpMkdir(sessionKind, sessionId, target);
        pushSftpLog({ op: "MKDIR", detail: target, ok: true });
        toast.success(`已创建目录 ${target}`);
      } else if (remotePrompt.mode === "mkfile") {
        const target = joinPosix(remotePrompt.parentOrOld, val);
        await bridge.sftpCreateFile(sessionKind, sessionId, target);
        pushSftpLog({ op: "MKFILE", detail: target, ok: true });
        toast.success(`已创建文件 ${target}`);
      } else if (remotePrompt.mode === "rename") {
        const parent = parentPosix(remotePrompt.parentOrOld);
        const target = joinPosix(parent, val);
        await bridge.sftpRename(sessionKind, sessionId, remotePrompt.parentOrOld, target);
        pushSftpLog({ op: "RENAME", detail: `${remotePrompt.parentOrOld} → ${target}`, ok: true });
        toast.success(`已重命名为 ${val}`);
      }
      setRemotePrompt(null);
      await fetchRemote(remotePath, false, false);
    } catch (err) {
      pushSftpLog({ op: "REMOTE", detail: String(err), ok: false });
      toast.error(`远程操作失败: ${String(err)}`);
    }
  };

  const handleConfirmRemoteDelete = async () => {
    if (!remoteDeleteTargets || !sessionId) return;
    try {
      for (const item of remoteDeleteTargets) {
        await bridge.sftpDelete(sessionKind, sessionId, item.path, item.isDir);
      }
      pushSftpLog({
        op: "DELETE",
        detail: `删除 ${remoteDeleteTargets.length} 项远程条目`,
        ok: true,
      });
      toast.success(`已删除 ${remoteDeleteTargets.length} 项远程条目`);
      setRemoteDeleteTargets(null);
      setRemoteSelectedPaths([]);
      await fetchRemote(remotePath, false, false);
    } catch (err) {
      pushSftpLog({ op: "DELETE", detail: String(err), ok: false });
      toast.error(`远程删除失败: ${String(err)}`);
    }
  };

  // Connect a saved host from inside SFTP workspace without leaving
  const handleConnectFromSftp = async (hostId: string) => {
    if (hostId === "__demo__") {
      const before = new Set(Object.keys(useAppStore.getState().sessions));
      openDemoSession();
      const after = Object.values(useAppStore.getState().sessions).find(
        (s) => !before.has(s.sessionId)
      );
      if (after) {
        if (standalone && onSwitchStandaloneSession) {
          onSwitchStandaloneSession(after.sessionId);
        } else {
          switchSftpTabSession(tab.id, after.sessionId);
          useAppStore.getState().setActiveTab(tab.id);
        }
      }
      return;
    }
    const host = hosts.find((h) => h.id === hostId);
    if (!host) return;
    const before = new Set(Object.keys(useAppStore.getState().sessions));
    await connectSavedHost(host);
    const after = Object.values(useAppStore.getState().sessions).find(
      (s) => !before.has(s.sessionId) && s.protocol !== "telnet" && s.protocol !== "serial"
    );
    if (after) {
      if (standalone && onSwitchStandaloneSession) {
        onSwitchStandaloneSession(after.sessionId);
      } else {
        switchSftpTabSession(tab.id, after.sessionId);
        useAppStore.getState().setActiveTab(tab.id);
      }
    }
  };

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    const el = localScrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (el.clientHeight > 0) setLocalViewportH(el.clientHeight);
    });
    ro.observe(el);
    if (el.clientHeight > 0) setLocalViewportH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = remoteScrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (el.clientHeight > 0) setRemoteViewportH(el.clientHeight);
    });
    ro.observe(el);
    if (el.clientHeight > 0) setRemoteViewportH(el.clientHeight);
    return () => ro.disconnect();
  }, [sessionId]);

  useEffect(() => {
    setLocalScrollTop(0);
    if (localScrollRef.current) localScrollRef.current.scrollTop = 0;
  }, [localDirPath]);

  useEffect(() => {
    setRemoteScrollTop(0);
    if (remoteScrollRef.current) remoteScrollRef.current.scrollTop = 0;
  }, [remotePath, sessionId]);

  const SFTP_ROW_HEIGHT = 27;
  const SFTP_VIRTUAL_THRESHOLD = 120;
  const SFTP_OVERSCAN = 14;

  const localWindow = useMemo(() => {
    const total = visibleLocal.length;
    if (total <= SFTP_VIRTUAL_THRESHOLD) {
      return { start: 0, end: total, topPad: 0, bottomPad: 0 };
    }
    const start = Math.max(0, Math.floor(localScrollTop / SFTP_ROW_HEIGHT) - SFTP_OVERSCAN);
    const visibleCount = Math.ceil(localViewportH / SFTP_ROW_HEIGHT) + SFTP_OVERSCAN * 2;
    const end = Math.min(total, start + visibleCount);
    return {
      start,
      end,
      topPad: start * SFTP_ROW_HEIGHT,
      bottomPad: Math.max(0, (total - end) * SFTP_ROW_HEIGHT),
    };
  }, [visibleLocal.length, localScrollTop, localViewportH]);

  const remoteWindow = useMemo(() => {
    const total = visibleRemote.length;
    if (total <= SFTP_VIRTUAL_THRESHOLD) {
      return { start: 0, end: total, topPad: 0, bottomPad: 0 };
    }
    const start = Math.max(0, Math.floor(remoteScrollTop / SFTP_ROW_HEIGHT) - SFTP_OVERSCAN);
    const visibleCount = Math.ceil(remoteViewportH / SFTP_ROW_HEIGHT) + SFTP_OVERSCAN * 2;
    const end = Math.min(total, start + visibleCount);
    return {
      start,
      end,
      topPad: start * SFTP_ROW_HEIGHT,
      bottomPad: Math.max(0, (total - end) * SFTP_ROW_HEIGHT),
    };
  }, [visibleRemote.length, remoteScrollTop, remoteViewportH]);

  // Resize vertical split between Local & Remote
  const handleSplitPointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    dragCleanupRef.current?.();
    setDraggingSplit(true);
    const onMove = (ev: PointerEvent) => {
      const box = stageRef.current?.getBoundingClientRect();
      if (!box) return;
      const ratio = (ev.clientX - box.left) / box.width;
      setSplitRatio(Math.max(0.25, Math.min(0.75, ratio)));
    };
    const cleanup = () => {
      setDraggingSplit(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  };

  // Resize bottom queue dock
  const handleDockPointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    dragCleanupRef.current?.();
    setDraggingDock(true);
    const startY = e.clientY;
    const startH = dockHeight;
    const onMove = (ev: PointerEvent) => {
      const delta = startY - ev.clientY;
      setDockHeight(Math.max(110, Math.min(420, startH + delta)));
    };
    const cleanup = () => {
      setDraggingDock(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  };

  const isEditableTarget = (target: EventTarget | null): boolean => {
    const el = target as HTMLElement | null;
    if (!el) return false;
    return Boolean(
      el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')
    );
  };

  // Keyboard shortcuts inside local/remote tables
  const handleLocalKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      if (localPrompt) setLocalPrompt(null);
      if (localDeleteTargets) setLocalDeleteTargets(null);
      if (localCtxMenu) setLocalCtxMenu(null);
      return;
    }
    if (isEditableTarget(e.target)) return;
    if (e.key === "F5") {
      e.preventDefault();
      void loadLocalDir(localDirPath);
    } else if (e.key === "Backspace") {
      e.preventDefault();
      const up = parentLocalPath(localDirPath);
      if (up) void navigateLocal(up);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setLocalSelectedPaths(visibleLocal.map((x) => x.path));
    } else if (e.key === "F2" && localSelectedPaths.length === 1) {
      e.preventDefault();
      const sel = visibleLocal.find((x) => x.path === localSelectedPaths[0]);
      if (sel) setLocalPrompt({ mode: "rename", targetPath: sel.path, value: sel.name });
    } else if (e.key === "Delete" && localSelectedPaths.length > 0) {
      e.preventDefault();
      setLocalDeleteTargets(visibleLocal.filter((x) => localSelectedSet.has(x.path)));
    } else if (e.key === "Enter" && localSelectedPaths.length === 1) {
      const sel = visibleLocal.find((x) => x.path === localSelectedPaths[0]);
      if (sel?.isDir) void navigateLocal(sel.path);
    }
  };

  const handleRemoteKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      if (remotePrompt) setRemotePrompt(null);
      if (remoteDeleteTargets) setRemoteDeleteTargets(null);
      if (remoteCtxMenu) setRemoteCtxMenu(null);
      return;
    }
    if (isEditableTarget(e.target)) return;
    if (e.key === "F5") {
      e.preventDefault();
      void fetchRemote(remotePath, false, false);
    } else if (e.key === "Backspace") {
      e.preventDefault();
      void fetchRemote(parentPosix(remotePath));
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setRemoteSelectedPaths(visibleRemote.map((x) => x.path));
    } else if (e.key === "F2" && remoteSelectedPaths.length === 1) {
      e.preventDefault();
      const sel = visibleRemote.find((x) => x.path === remoteSelectedPaths[0]);
      if (sel) setRemotePrompt({ mode: "rename", parentOrOld: sel.path, value: sel.name });
    } else if (e.key === "Delete" && remoteSelectedPaths.length > 0) {
      e.preventDefault();
      setRemoteDeleteTargets(visibleRemote.filter((x) => remoteSelectedSet.has(x.path)));
    } else if (e.key === "Enter" && remoteSelectedPaths.length === 1) {
      const sel = visibleRemote.find((x) => x.path === remoteSelectedPaths[0]);
      if (sel?.isDir) void fetchRemote(sel.path);
      else if (sel) void handleOpenRemoteEditor(sel);
    }
  };

  const activeTransfers = transfers.filter((t) => t.status === "running" || t.status === "queued");
  const completedTransfers = transfers.filter((t) => t.status === "completed");
  const failedTransfers = transfers.filter(
    (t) => t.status === "failed" || t.status === "cancelled"
  );
  const visibleTransfers =
    queueTab === "completed"
      ? completedTransfers
      : queueTab === "failed"
      ? failedTransfers
      : transfers;

  const toggleSort = (
    setter: React.Dispatch<React.SetStateAction<{ key: SortKey; dir: SortDir }>>,
    key: SortKey
  ) => {
    setter((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { key, dir: "asc" }
    );
  };

  const diffBadge = (kind?: DiffKind) => {
    if (!kind || kind === "same") return null;
    if (kind === "unique-local")
      return (
        <span className="px-1 rounded text-[9px] font-medium bg-[var(--accent-soft)] text-[var(--accent)]">
          仅本地
        </span>
      );
    if (kind === "unique-remote")
      return (
        <span className="px-1 rounded text-[9px] font-medium bg-[var(--sig-violet)]/15 text-[var(--sig-violet)]">
          仅远端
        </span>
      );
    if (kind === "newer")
      return (
        <span className="px-1 rounded text-[9px] font-medium bg-[var(--sig-emerald)]/15 text-[var(--sig-emerald)]">
          较新
        </span>
      );
    return (
      <span className="px-1 rounded text-[9px] font-medium bg-[var(--sig-amber)]/15 text-[var(--sig-amber)]">
        大小不同
      </span>
    );
  };

  const localSegments = useMemo(() => buildLocalSegments(localDirPath), [localDirPath]);
  const remoteSegments = useMemo(() => buildPosixSegments(remotePath), [remotePath]);
  const localSelectedSize = useMemo(
    () =>
      visibleLocal
        .filter((e) => localSelectedSet.has(e.path) && !e.isDir)
        .reduce((acc, e) => acc + e.size, 0),
    [visibleLocal, localSelectedPaths]
  );
  const remoteSelectedSize = useMemo(
    () =>
      visibleRemote
        .filter((e) => remoteSelectedSet.has(e.path) && !e.isDir)
        .reduce((acc, e) => acc + e.size, 0),
    [visibleRemote, remoteSelectedPaths]
  );

  return (
    <div className="flex-1 h-full w-full min-w-0 min-h-0 flex flex-col bg-[var(--bg-void)] select-none">
      {/* Zone 1: Top SFTP Command Bar */}
      <div className="min-h-[42px] shrink-0 px-3 py-1.5 bg-[var(--bg-surface)] border-b border-[var(--border-hairline)] shadow-[var(--shadow-xs)] flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)] whitespace-nowrap shrink-0">
            <HardDrive className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <span>SFTP 双栏传输</span>
          </div>

          <select
            value={sessionId}
            onChange={(e) => {
              const v = e.target.value;
              if (v.startsWith("connect:")) {
                void handleConnectFromSftp(v.slice("connect:".length));
              } else if (v) {
                if (standalone && onSwitchStandaloneSession) {
                  onSwitchStandaloneSession(v);
                } else {
                  switchSftpTabSession(tab.id, v);
                }
              }
            }}
            className="h-7 px-2 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[11.5px] font-mono-code text-[var(--text-primary)] max-w-[240px] min-w-[140px]"
            title="切换已连接的远程 SSH 会话或快捷建立新连接"
          >
            {remoteSessions.length === 0 && (
              <option value="">请选择或连接 SSH 会话...</option>
            )}
            {remoteSessions.length > 0 && (
              <optgroup label="已连接会话">
                {remoteSessions.map((s) => (
                  <option key={s.sessionId} value={s.sessionId}>
                    ● {s.label} ({s.hostLabel})
                  </option>
                ))}
              </optgroup>
            )}
            {hosts.filter((h) => h.protocol !== "telnet" && h.protocol !== "serial").length > 0 && (
              <optgroup label="快捷连接已保存主机">
                {hosts
                  .filter((h) => h.protocol !== "telnet" && h.protocol !== "serial")
                  .map((h) => (
                    <option key={h.id} value={`connect:${h.id}`}>
                      + 连接 {h.name} ({h.host})
                    </option>
                  ))}
              </optgroup>
            )}
          </select>

          {standalone && (
            <button
              type="button"
              onClick={() => void syncActiveBackendSessions()}
              className="h-7 px-2 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              title="从主窗口同步最新已连接 SSH 会话"
            >
              <RefreshCw className="w-3.5 h-3.5 shrink-0" />
              <span>刷新会话</span>
            </button>
          )}

          {!standalone && activeSession ? (
            <button
              type="button"
              onClick={() => openTerminalForSession(activeSession.sessionId)}
              className="h-7 px-2.5 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[11.5px] text-[var(--text-primary)] flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              title="打开该会话的 SSH 命令行终端"
            >
              <Terminal className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span>打开 SSH 终端</span>
            </button>
          ) : !activeSession ? (
            <button
              type="button"
              onClick={() => void handleConnectFromSftp("__demo__")}
              className="h-7 px-2.5 rounded-[5px] bg-[var(--sig-emerald)]/12 border border-[var(--sig-emerald)]/35 text-[var(--sig-emerald)] text-[11.5px] font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>启动演示服务器</span>
            </button>
          ) : null}

          {!standalone && (
            <button
              type="button"
              onClick={() => void openSftpWindow(sessionId || undefined)}
              className="h-7 px-2.5 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--accent)] flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              title="在新独立窗口中打开 SFTP 双栏文件传输 (共享已连接会话)"
            >
              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
              <span>独立窗口</span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setSyncBrowse((v) => !v)}
            className={`h-7 px-2.5 rounded-[5px] border text-[11.5px] flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
              syncBrowse
                ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)] font-medium"
                : "bg-[var(--bg-elevated)] border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
            title="同步浏览：切换同级/上级子目录时两端同步进入"
          >
            <Repeat className="w-3.5 h-3.5 shrink-0" />
            <span>同步浏览</span>
          </button>

          <button
            type="button"
            onClick={() => setCompareMode((v) => !v)}
            className={`h-7 px-2.5 rounded-[5px] border text-[11.5px] flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
              compareMode
                ? "bg-[var(--sig-amber)]/15 border-[var(--sig-amber)] text-[var(--sig-amber)] font-medium"
                : "bg-[var(--bg-elevated)] border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
            title="目录对比：自动高亮仅本地、仅远端、较新与大小不一致文件"
          >
            <GitCompare className="w-3.5 h-3.5 shrink-0" />
            <span>目录对比</span>
          </button>

          {compareMode && uploadDiffCandidates.length > 0 && (
            <button
              type="button"
              onClick={() =>
                void uploadPathsTo(
                  uploadDiffCandidates.map((c) => c.path),
                  remotePath
                )
              }
              className="h-7 px-2 rounded-[5px] bg-[var(--sig-emerald)]/15 border border-[var(--sig-emerald)]/40 text-[var(--sig-emerald)] text-[11px] font-medium cursor-pointer whitespace-nowrap shrink-0"
              title="上传本地新增或更新的文件到远端"
            >
              上传差异 ({uploadDiffCandidates.length}) →
            </button>
          )}

          {compareMode && downloadDiffCandidates.length > 0 && (
            <button
              type="button"
              onClick={() =>
                void downloadEntriesTo(
                  downloadDiffCandidates,
                  localDirPath || settings.defaultDownloadDir || "."
                )
              }
              className="h-7 px-2 rounded-[5px] bg-[var(--sig-violet)]/15 border border-[var(--sig-violet)]/40 text-[var(--sig-violet)] text-[11px] font-medium cursor-pointer whitespace-nowrap shrink-0"
              title="下载远端新增或更新的文件到本地"
            >
              ← 下载差异 ({downloadDiffCandidates.length})
            </button>
          )}

          <button
            type="button"
            onClick={() => void updateSettings({ autoFollowCwd: !settings.autoFollowCwd })}
            className={`h-7 px-2 rounded-[5px] border text-[11px] flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${
              settings.autoFollowCwd
                ? "bg-[var(--sig-emerald)]/12 border-[var(--sig-emerald)]/40 text-[var(--sig-emerald)]"
                : "bg-[var(--bg-elevated)] border-[var(--border-hairline)] text-[var(--text-muted)]"
            }`}
            title="跟随终端 cd 目录联动"
          >
            <Link2 className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden xl:inline">跟随 CWD</span>
          </button>

          <button
            type="button"
            onClick={() => void updateSettings({ sftpShowHidden: !settings.sftpShowHidden })}
            className={`h-7 px-2 rounded-[5px] border text-[11px] flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${
              settings.sftpShowHidden
                ? "bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)]"
                : "bg-[var(--bg-elevated)] border-[var(--border-hairline)] text-[var(--text-muted)]"
            }`}
            title="显示/隐藏点文件 (.*)"
          >
            {settings.sftpShowHidden ? <Eye className="w-3.5 h-3.5 shrink-0" /> : <EyeOff className="w-3.5 h-3.5 shrink-0" />}
          </button>

          <div className="w-px h-5 bg-[var(--border-hairline)] mx-0.5 shrink-0" />

          <button
            type="button"
            disabled={!sessionId || localSelectedPaths.length === 0}
            onClick={handleUploadSelected}
            className="h-7 px-2.5 rounded-[5px] bg-[var(--accent)] text-[var(--accent-fg)] disabled:opacity-45 text-[11.5px] font-semibold flex items-center gap-1 hover:brightness-110 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5 shrink-0" />
            <span>上传 →{localSelectedPaths.length > 0 ? ` (${localSelectedPaths.length})` : ""}</span>
          </button>

          <button
            type="button"
            disabled={!sessionId || remoteSelectedPaths.length === 0}
            onClick={handleDownloadSelected}
            className="h-7 px-2.5 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:border-[var(--accent)] disabled:opacity-45 text-[11.5px] font-semibold text-[var(--text-primary)] flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 text-[var(--sig-emerald)] shrink-0" />
            <span>← 下载{remoteSelectedPaths.length > 0 ? ` (${remoteSelectedPaths.length})` : ""}</span>
          </button>
        </div>
      </div>

      {/* Zone 2: Resizable Dual Panes (Local Left | Remote Right) */}
      <div ref={stageRef} className="flex-1 min-h-0 flex overflow-hidden">
        {/* LEFT PANE: LOCAL COMPUTER */}
        <section
          tabIndex={0}
          onKeyDown={handleLocalKeyDown}
          style={{ flexBasis: `${splitRatio * 100}%`, flexGrow: 0, flexShrink: 0 }}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("application/x-arcshell-remote-batch")) {
              e.preventDefault();
              setLocalDropActive(true);
            }
          }}
          onDragLeave={() => setLocalDropActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setLocalDropActive(false);
            const raw = e.dataTransfer.getData("application/x-arcshell-remote-batch");
            if (!raw) return;
            try {
              const items = JSON.parse(raw) as SftpEntry[];
              void downloadEntriesTo(items, localDirPath || settings.defaultDownloadDir || ".");
            } catch {
              // ignore
            }
          }}
          className={`min-w-0 h-full flex flex-col bg-[var(--bg-surface)] outline-none ${
            localDropActive ? "ring-2 ring-inset ring-[var(--sig-emerald)] bg-[var(--sig-emerald)]/5" : ""
          }`}
        >
          {/* Local Toolbar */}
          <div className="px-2.5 py-1.5 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)]/60 space-y-1.5 shrink-0">
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1 min-w-0">
                <span className="text-[11px] font-semibold text-[var(--text-primary)] shrink-0">
                  本地文件
                </span>
                <select
                  value=""
                  onChange={(e) => {
                    if (e.target.value) void navigateLocal(e.target.value);
                  }}
                  className="h-6 px-1.5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[10.5px] text-[var(--text-secondary)] max-w-[140px]"
                  title="快速跳转本地磁盘/常用位置"
                >
                  <option value="">磁盘与常用位置...</option>
                  {localRoots.map((r) => (
                    <option key={r.path} value={r.path}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-0.5 shrink-0">
                {isOhosRuntime() && (
                  <button
                    type="button"
                    disabled={!sessionId}
                    onClick={() => {
                      void bridge.pickLocalFiles(false).then((paths) => {
                        if (paths && paths.length > 0) {
                          void uploadPathsTo(paths, remotePath);
                        }
                      });
                    }}
                    className="h-6 px-1.5 rounded bg-[var(--accent-soft)] border border-[var(--accent)]/35 text-[var(--accent)] disabled:opacity-40 text-[10.5px] font-medium flex items-center gap-1 cursor-pointer shrink-0 mr-1"
                    title="从鸿蒙系统文件选择器挑选文件直接上传到当前远程目录"
                  >
                    <Upload className="w-3 h-3" />
                    <span>导入上传</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={localHist.idx <= 0}
                  onClick={() => {
                    const idx = localHist.idx - 1;
                    if (idx < 0 || !localHist.items[idx]) return;
                    setLocalHist((prev) => ({ ...prev, idx }));
                    void navigateLocal(localHist.items[idx], false, false);
                  }}
                  className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-35 text-[var(--text-secondary)] cursor-pointer"
                  title="后退"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={localHist.idx < 0 || localHist.idx >= localHist.items.length - 1}
                  onClick={() => {
                    const idx = localHist.idx + 1;
                    if (!localHist.items[idx]) return;
                    setLocalHist((prev) => ({ ...prev, idx }));
                    void navigateLocal(localHist.items[idx], false, false);
                  }}
                  className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-35 text-[var(--text-secondary)] cursor-pointer"
                  title="前进"
                >
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const up = parentLocalPath(localDirPath);
                    if (up) void navigateLocal(up);
                  }}
                  className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                  title="上级目录 (Backspace)"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => void loadLocalDir(localDirPath)}
                  className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                  title="刷新本地目录 (F5)"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setLocalPrompt({ mode: "mkdir", value: "" })}
                  className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                  title="新建本地文件夹"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={localSelectedPaths.length !== 1}
                  onClick={() => {
                    const sel = visibleLocal.find((x) => x.path === localSelectedPaths[0]);
                    if (sel) setLocalPrompt({ mode: "rename", targetPath: sel.path, value: sel.name });
                  }}
                  className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-35 text-[var(--text-secondary)] cursor-pointer"
                  title="重命名 (F2)"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={localSelectedPaths.length === 0}
                  onClick={() =>
                    setLocalDeleteTargets(
                      visibleLocal.filter((x) => localSelectedSet.has(x.path))
                    )
                  }
                  className="p-1 rounded hover:bg-[var(--sig-crimson)]/15 disabled:opacity-35 text-[var(--sig-crimson)] cursor-pointer"
                  title="删除选中本地条目 (Delete)"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Breadcrumb + Search */}
            <div className="flex items-center gap-1.5">
              {localEditPath ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    setLocalEditPath(false);
                    if (localPathDraft.trim()) void navigateLocal(localPathDraft.trim());
                  }}
                  className="flex-1 flex items-center gap-1"
                >
                  <input
                    autoFocus
                    value={localPathDraft}
                    onChange={(e) => setLocalPathDraft(e.target.value)}
                    onBlur={() => setLocalEditPath(false)}
                    className="flex-1 h-6 px-2 rounded bg-[var(--bg-void)] border border-[var(--accent)] outline-none text-[11px] font-mono-code text-[var(--text-primary)]"
                  />
                </form>
              ) : (
                <div
                  onDoubleClick={() => {
                    setLocalPathDraft(localDirPath);
                    setLocalEditPath(true);
                  }}
                  className="flex-1 h-6 px-1.5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] flex items-center gap-0.5 overflow-x-auto no-scrollbar text-[11px] font-mono-code cursor-text"
                  title="点击路径分段跳转，双击编辑完整路径"
                >
                  {localSegments.map((seg, idx) => (
                    <React.Fragment key={seg.path}>
                      {idx > 0 && <span className="text-[var(--text-muted)]">/</span>}
                      <button
                        type="button"
                        onClick={() => void navigateLocal(seg.path)}
                        className="px-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-primary)] shrink-0 cursor-pointer"
                      >
                        {seg.label}
                      </button>
                    </React.Fragment>
                  ))}
                </div>
              )}

              <div className="relative w-[130px] shrink-0">
                <Search className="w-3 h-3 text-[var(--text-muted)] absolute left-2 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={localFilter}
                  onChange={(e) => setLocalFilter(e.target.value)}
                  placeholder="过滤本地..."
                  className="w-full h-6 pl-6 pr-5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[11px] text-[var(--text-primary)]"
                />
                {localFilter && (
                  <button
                    type="button"
                    onClick={() => setLocalFilter("")}
                    className="absolute right-1 top-1/2 -translate-y-1/2 text-[var(--text-muted)] cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Inline local prompt or delete confirmation */}
          {localPrompt && (
            <form
              onSubmit={handleLocalPromptSubmit}
              className="px-2.5 py-1.5 bg-[var(--accent-soft)] border-b border-[var(--accent)]/40 flex items-center gap-1.5 text-[11px]"
            >
              <span className="font-medium text-[var(--accent)] shrink-0">
                {localPrompt.mode === "mkdir" ? "新建文件夹:" : "重命名:"}
              </span>
              <input
                autoFocus
                value={localPrompt.value}
                onChange={(e) => setLocalPrompt({ ...localPrompt, value: e.target.value })}
                className="flex-1 h-6 px-2 rounded bg-[var(--bg-surface)] border border-[var(--border-strong)] outline-none font-mono-code text-[var(--text-primary)]"
              />
              <button
                type="submit"
                className="h-6 px-2.5 rounded bg-[var(--accent)] text-[var(--accent-fg)] font-semibold cursor-pointer"
              >
                确定
              </button>
              <button
                type="button"
                onClick={() => setLocalPrompt(null)}
                className="p-0.5 text-[var(--text-secondary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </form>
          )}
          {localDeleteTargets && (
            <div className="px-2.5 py-1.5 bg-[var(--sig-crimson)]/10 border-b border-[var(--sig-crimson)]/35 flex items-center justify-between text-[11px]">
              <span className="text-[var(--sig-crimson)] font-medium">
                确认永久删除 {localDeleteTargets.length} 项本地文件？
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleConfirmLocalDelete()}
                  className="h-6 px-2.5 rounded bg-[var(--sig-crimson)] text-white font-semibold cursor-pointer"
                >
                  确认删除
                </button>
                <button
                  type="button"
                  onClick={() => setLocalDeleteTargets(null)}
                  className="h-6 px-2 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[var(--text-secondary)] cursor-pointer"
                >
                  取消
                </button>
              </div>
            </div>
          )}

          {/* Local Table */}
          <div
            ref={localScrollRef}
            onScroll={(e) => {
              if (visibleLocal.length > SFTP_VIRTUAL_THRESHOLD) {
                setLocalScrollTop(e.currentTarget.scrollTop);
              }
            }}
            className="flex-1 min-h-0 overflow-auto tabular-nums"
          >
            <table className="w-full text-[11.5px] border-collapse">
              <thead className="sticky top-0 z-10 bg-[var(--bg-elevated)] border-b border-[var(--border-hairline)] text-[10.5px] text-[var(--text-secondary)]">
                <tr>
                  <th className="w-7 px-2 py-1 text-center">
                    <input
                      type="checkbox"
                      checked={
                        visibleLocal.length > 0 &&
                        visibleLocal.every((e) => localSelectedSet.has(e.path))
                      }
                      onChange={(e) =>
                        setLocalSelectedPaths(
                          e.target.checked ? visibleLocal.map((x) => x.path) : []
                        )
                      }
                      className="accent-[var(--accent)]"
                    />
                  </th>
                  <th
                    onClick={() => toggleSort(setLocalSort, "name")}
                    className="px-2 py-1 text-left font-medium cursor-pointer hover:text-[var(--text-primary)]"
                  >
                    <span className="inline-flex items-center gap-1">
                      名称 <ArrowUpDown className="w-2.5 h-2.5 opacity-60" />
                    </span>
                  </th>
                  <th
                    onClick={() => toggleSort(setLocalSort, "size")}
                    className="w-20 px-2 py-1 text-right font-medium cursor-pointer hover:text-[var(--text-primary)]"
                  >
                    大小
                  </th>
                  <th
                    onClick={() => toggleSort(setLocalSort, "type")}
                    className="w-16 px-2 py-1 text-left font-medium cursor-pointer hover:text-[var(--text-primary)]"
                  >
                    类型
                  </th>
                  <th
                    onClick={() => toggleSort(setLocalSort, "mtime")}
                    className="w-28 px-2 py-1 text-right font-medium cursor-pointer hover:text-[var(--text-primary)]"
                  >
                    修改时间
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]/60">
                {localWindow.topPad > 0 && (
                  <tr aria-hidden="true" style={{ height: localWindow.topPad }}>
                    <td colSpan={5} style={{ padding: 0, border: 0 }} />
                  </tr>
                )}
                {visibleLocal.slice(localWindow.start, localWindow.end).map((entry, offset) => {
                  const idx = localWindow.start + offset;
                  const selected = localSelectedSet.has(entry.path);
                  const diff = localDiffMap.get(entry.path);
                  const ext = entry.isDir ? "文件夹" : entry.name.split(".").pop() || "文件";
                  return (
                    <tr
                      key={entry.path}
                      style={{ height: SFTP_ROW_HEIGHT }}
                      draggable
                      onDragStart={(e) => {
                        const batch = localSelectedSet.has(entry.path)
                          ? localSelectedPaths
                          : [entry.path];
                        e.dataTransfer.setData(
                          "application/x-arcshell-local-batch",
                          JSON.stringify(batch)
                        );
                        e.dataTransfer.effectAllowed = "copy";
                      }}
                      onClick={(e) => selectLocalItem(idx, e)}
                      onDoubleClick={() => {
                        if (entry.isDir) {
                          void navigateLocal(entry.path);
                        } else if (sessionId) {
                          void uploadPathsTo([entry.path], remotePath);
                        }
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        if (!localSelectedSet.has(entry.path)) {
                          setLocalSelectedPaths([entry.path]);
                        }
                        setLocalCtxMenu({ x: e.clientX, y: e.clientY, entry });
                      }}
                      className={`cursor-pointer transition-colors ${
                        selected
                          ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                          : diff === "unique-local"
                          ? "bg-[var(--accent-soft)]/45 hover:bg-[var(--bg-hover)]"
                          : diff === "newer"
                          ? "bg-[var(--sig-emerald)]/10 hover:bg-[var(--bg-hover)]"
                          : "hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <td
                        className="px-2 py-1 text-center"
                        onClick={(e) => {
                          e.stopPropagation();
                          setLocalSelectedPaths((prev) =>
                            prev.includes(entry.path)
                              ? prev.filter((p) => p !== entry.path)
                              : [...prev, entry.path]
                          );
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={() => {}}
                          className="accent-[var(--accent)]"
                        />
                      </td>
                      <td className="px-2 py-1 max-w-0 truncate">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {entry.isDir ? (
                            <Folder className="w-3.5 h-3.5 text-[var(--sig-amber)] shrink-0" />
                          ) : (
                            <File className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                          )}
                          <span className="truncate font-mono-code">{entry.name}</span>
                          {diffBadge(diff)}
                        </div>
                      </td>
                      <td className="px-2 py-1 text-right font-mono-code text-[var(--text-secondary)]">
                        {entry.isDir ? "-" : formatBytes(entry.size, 1)}
                      </td>
                      <td className="px-2 py-1 text-[var(--text-muted)] truncate">{ext}</td>
                      <td className="px-2 py-1 text-right font-mono-code text-[var(--text-muted)]">
                        {formatDateShort(entry.modifiedTs)}
                      </td>
                    </tr>
                  );
                })}
                {localWindow.bottomPad > 0 && (
                  <tr aria-hidden="true" style={{ height: localWindow.bottomPad }}>
                    <td colSpan={5} style={{ padding: 0, border: 0 }} />
                  </tr>
                )}
                {visibleLocal.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-[var(--text-muted)]">
                      本地目录为空或无匹配条目
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="h-6 shrink-0 px-2.5 border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)]/60 flex items-center justify-between text-[10.5px] font-mono-code text-[var(--text-muted)] tabular-nums">
            <span>共 {visibleLocal.length} 项</span>
            <span>
              已选 {localSelectedPaths.length} 项
              {localSelectedSize > 0 ? ` (${formatBytes(localSelectedSize, 1)})` : ""}
            </span>
          </div>
        </section>

        {/* Splitter Gutter */}
        <div
          onPointerDown={handleSplitPointerDown}
          data-dragging={draggingSplit ? "true" : "false"}
          className="split-gutter-h shrink-0"
        />

        {/* RIGHT PANE: REMOTE SFTP SERVER */}
        <section
          tabIndex={0}
          onKeyDown={handleRemoteKeyDown}
          data-sftp-remote-drop-dir={remotePath}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("application/x-arcshell-local-batch")) {
              e.preventDefault();
              setRemoteDropDir(remotePath);
            }
          }}
          onDragLeave={() => setRemoteDropDir(null)}
          onDrop={(e) => {
            if (e.dataTransfer.types.includes("application/x-arcshell-local-batch")) {
              e.preventDefault();
              setRemoteDropDir(null);
              const raw = e.dataTransfer.getData("application/x-arcshell-local-batch");
              try {
                const paths = JSON.parse(raw) as string[];
                void uploadPathsTo(paths, remotePath);
              } catch {
                // ignore
              }
            }
          }}
          className={`flex-1 min-w-0 h-full flex flex-col bg-[var(--bg-surface)] outline-none ${
            remoteDropDir
              ? "ring-2 ring-inset ring-[var(--accent)] bg-[var(--accent-soft)]/30"
              : ""
          }`}
        >
          {!sessionId || isTelnetOnly ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-2.5">
              <Server className="w-9 h-9 text-[var(--text-muted)]" />
              <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                {isTelnetOnly ? "Telnet 会话不支持 SFTP 文件传输" : "尚未绑定远程 SSH 服务器"}
              </div>
              <p className="text-[11.5px] text-[var(--text-secondary)] max-w-[360px]">
                可在顶部下拉框选择已连接的 SSH 会话，或直接启动交互式演示服务器体验双栏拖拽传输与目录对比。
              </p>
              <button
                type="button"
                onClick={() => void handleConnectFromSftp("__demo__")}
                className="h-8 px-3.5 rounded-[6px] bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold cursor-pointer"
              >
                启动演示服务器
              </button>
            </div>
          ) : (
            <>
              {/* Remote Toolbar */}
              <div className="px-2.5 py-1.5 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)]/60 space-y-1.5 shrink-0">
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1 min-w-0">
                    <span className="text-[11px] font-semibold text-[var(--text-primary)] shrink-0">
                      远程服务器
                    </span>
                    <select
                      value=""
                      onChange={(e) => {
                        if (e.target.value) void fetchRemote(e.target.value);
                      }}
                      className="h-6 px-1.5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[10.5px] font-mono-code text-[var(--text-secondary)] max-w-[140px]"
                      title="快捷跳转常用远程目录"
                    >
                      <option value="">常用目录书签...</option>
                      {activeSession?.homeDir && (
                        <option value={activeSession.homeDir}>~ ({activeSession.homeDir})</option>
                      )}
                      <option value="/">/ (根目录)</option>
                      <option value="/etc">/etc</option>
                      <option value="/var/log">/var/log</option>
                      <option value="/opt">/opt</option>
                      <option value="/tmp">/tmp</option>
                    </select>
                  </div>

                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      disabled={remoteHist.idx <= 0}
                      onClick={() => {
                        const idx = remoteHist.idx - 1;
                        if (idx < 0 || !remoteHist.items[idx]) return;
                        setRemoteHist((prev) => ({ ...prev, idx }));
                        void fetchRemote(remoteHist.items[idx], false, false);
                      }}
                      className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-35 text-[var(--text-secondary)] cursor-pointer"
                      title="后退"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={remoteHist.idx < 0 || remoteHist.idx >= remoteHist.items.length - 1}
                      onClick={() => {
                        const idx = remoteHist.idx + 1;
                        if (!remoteHist.items[idx]) return;
                        setRemoteHist((prev) => ({ ...prev, idx }));
                        void fetchRemote(remoteHist.items[idx], false, false);
                      }}
                      className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-35 text-[var(--text-secondary)] cursor-pointer"
                      title="前进"
                    >
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void fetchRemote(parentPosix(remotePath))}
                      className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                      title="上级目录 (Backspace)"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void fetchRemote(remotePath, false, false)}
                      className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                      title="刷新远程目录 (F5)"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${remoteLoading ? "animate-spin" : ""}`} />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setRemotePrompt({ mode: "mkdir", parentOrOld: remotePath, value: "" })
                      }
                      className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                      title="新建远程文件夹"
                    >
                      <FolderPlus className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setRemotePrompt({ mode: "mkfile", parentOrOld: remotePath, value: "" })
                      }
                      className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                      title="新建远程空文件"
                    >
                      <FilePlus className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={remoteSelectedPaths.length !== 1}
                      onClick={() => {
                        const sel = visibleRemote.find((x) => x.path === remoteSelectedPaths[0]);
                        if (sel && !sel.isDir) void handleOpenRemoteEditor(sel);
                      }}
                      className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-35 text-[var(--accent)] cursor-pointer"
                      title="在线文本编辑"
                    >
                      <FileCode2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={remoteSelectedPaths.length !== 1}
                      onClick={() => {
                        const sel = visibleRemote.find((x) => x.path === remoteSelectedPaths[0]);
                        if (sel)
                          setChmodState({
                            sessionId,
                            kind: sessionKind,
                            path: sel.path,
                            octal: sel.permissionsOctal,
                          });
                      }}
                      className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-35 text-[var(--sig-amber)] cursor-pointer"
                      title="修改权限 (Chmod)"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCdTerminal(remotePath)}
                      className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                      title="在终端中 cd 到当前远端目录"
                    >
                      <Terminal className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={remoteSelectedPaths.length === 0}
                      onClick={() =>
                        setRemoteDeleteTargets(
                          visibleRemote.filter((x) => remoteSelectedSet.has(x.path))
                        )
                      }
                      className="p-1 rounded hover:bg-[var(--sig-crimson)]/15 disabled:opacity-35 text-[var(--sig-crimson)] cursor-pointer"
                      title="删除选中远端条目 (Delete)"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Remote Breadcrumb + Search */}
                <div className="flex items-center gap-1.5">
                  {remoteEditPath ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        setRemoteEditPath(false);
                        if (remotePathDraft.trim()) void fetchRemote(remotePathDraft.trim());
                      }}
                      className="flex-1 flex items-center gap-1"
                    >
                      <input
                        autoFocus
                        value={remotePathDraft}
                        onChange={(e) => setRemotePathDraft(e.target.value)}
                        onBlur={() => setRemoteEditPath(false)}
                        className="flex-1 h-6 px-2 rounded bg-[var(--bg-void)] border border-[var(--accent)] outline-none text-[11px] font-mono-code text-[var(--text-primary)]"
                      />
                    </form>
                  ) : (
                    <div
                      onDoubleClick={() => {
                        setRemotePathDraft(remotePath);
                        setRemoteEditPath(true);
                      }}
                      className="flex-1 h-6 px-1.5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] flex items-center gap-0.5 overflow-x-auto no-scrollbar text-[11px] font-mono-code cursor-text"
                      title="点击路径分段跳转，双击编辑完整路径"
                    >
                      {remoteSegments.map((seg, idx) => (
                        <React.Fragment key={seg.path}>
                          {idx > 1 && <span className="text-[var(--text-muted)]">/</span>}
                          <button
                            type="button"
                            onClick={() => void fetchRemote(seg.path)}
                            className="px-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-primary)] shrink-0 cursor-pointer"
                          >
                            {seg.label}
                          </button>
                        </React.Fragment>
                      ))}
                    </div>
                  )}

                  <div className="relative w-[130px] shrink-0">
                    <Search className="w-3 h-3 text-[var(--text-muted)] absolute left-2 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={remoteFilter}
                      onChange={(e) => setRemoteFilter(e.target.value)}
                      placeholder="过滤远端..."
                      className="w-full h-6 pl-6 pr-5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[11px] text-[var(--text-primary)]"
                    />
                    {remoteFilter && (
                      <button
                        type="button"
                        onClick={() => setRemoteFilter("")}
                        className="absolute right-1 top-1/2 -translate-y-1/2 text-[var(--text-muted)] cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Inline remote prompt or delete confirmation */}
              {remotePrompt && (
                <form
                  onSubmit={handleRemotePromptSubmit}
                  className="px-2.5 py-1.5 bg-[var(--accent-soft)] border-b border-[var(--accent)]/40 flex items-center gap-1.5 text-[11px]"
                >
                  <span className="font-medium text-[var(--accent)] shrink-0">
                    {remotePrompt.mode === "mkdir"
                      ? "新建目录:"
                      : remotePrompt.mode === "mkfile"
                      ? "新建文件:"
                      : "重命名:"}
                  </span>
                  <input
                    autoFocus
                    value={remotePrompt.value}
                    onChange={(e) => setRemotePrompt({ ...remotePrompt, value: e.target.value })}
                    className="flex-1 h-6 px-2 rounded bg-[var(--bg-surface)] border border-[var(--border-strong)] outline-none font-mono-code text-[var(--text-primary)]"
                  />
                  <button
                    type="submit"
                    className="h-6 px-2.5 rounded bg-[var(--accent)] text-[var(--accent-fg)] font-semibold cursor-pointer"
                  >
                    确定
                  </button>
                  <button
                    type="button"
                    onClick={() => setRemotePrompt(null)}
                    className="p-0.5 text-[var(--text-secondary)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </form>
              )}
              {remoteDeleteTargets && (
                <div className="px-2.5 py-1.5 bg-[var(--sig-crimson)]/10 border-b border-[var(--sig-crimson)]/35 flex items-center justify-between text-[11px]">
                  <span className="text-[var(--sig-crimson)] font-medium">
                    确认删除 {remoteDeleteTargets.length} 项远程文件/目录？
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleConfirmRemoteDelete()}
                      className="h-6 px-2.5 rounded bg-[var(--sig-crimson)] text-white font-semibold cursor-pointer"
                    >
                      确认删除
                    </button>
                    <button
                      type="button"
                      onClick={() => setRemoteDeleteTargets(null)}
                      className="h-6 px-2 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[var(--text-secondary)] cursor-pointer"
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}

              {/* Remote Table */}
              <div
                ref={remoteScrollRef}
                onScroll={(e) => {
                  if (visibleRemote.length > SFTP_VIRTUAL_THRESHOLD) {
                    setRemoteScrollTop(e.currentTarget.scrollTop);
                  }
                }}
                className="flex-1 min-h-0 overflow-auto tabular-nums"
              >
                <table className="w-full text-[11.5px] border-collapse">
                  <thead className="sticky top-0 z-10 bg-[var(--bg-elevated)] border-b border-[var(--border-hairline)] text-[10.5px] text-[var(--text-secondary)]">
                    <tr>
                      <th className="w-7 px-2 py-1 text-center">
                        <input
                          type="checkbox"
                          checked={
                            visibleRemote.length > 0 &&
                            visibleRemote.every((e) => remoteSelectedSet.has(e.path))
                          }
                          onChange={(e) =>
                            setRemoteSelectedPaths(
                              e.target.checked ? visibleRemote.map((x) => x.path) : []
                            )
                          }
                          className="accent-[var(--accent)]"
                        />
                      </th>
                      <th
                        onClick={() => toggleSort(setRemoteSort, "name")}
                        className="px-2 py-1 text-left font-medium cursor-pointer hover:text-[var(--text-primary)]"
                      >
                        <span className="inline-flex items-center gap-1">
                          名称 <ArrowUpDown className="w-2.5 h-2.5 opacity-60" />
                        </span>
                      </th>
                      <th
                        onClick={() => toggleSort(setRemoteSort, "size")}
                        className="w-20 px-2 py-1 text-right font-medium cursor-pointer hover:text-[var(--text-primary)]"
                      >
                        大小
                      </th>
                      <th
                        onClick={() => toggleSort(setRemoteSort, "type")}
                        className="w-20 px-2 py-1 text-left font-medium cursor-pointer hover:text-[var(--text-primary)]"
                      >
                        权限
                      </th>
                      <th className="w-20 px-2 py-1 text-left font-medium">所有者</th>
                      <th
                        onClick={() => toggleSort(setRemoteSort, "mtime")}
                        className="w-28 px-2 py-1 text-right font-medium cursor-pointer hover:text-[var(--text-primary)]"
                      >
                        修改时间
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)]/60">
                    {remoteWindow.topPad > 0 && (
                      <tr aria-hidden="true" style={{ height: remoteWindow.topPad }}>
                        <td colSpan={6} style={{ padding: 0, border: 0 }} />
                      </tr>
                    )}
                    {visibleRemote.slice(remoteWindow.start, remoteWindow.end).map((entry, offset) => {
                      const idx = remoteWindow.start + offset;
                      const selected = remoteSelectedSet.has(entry.path);
                      const diff = remoteDiffMap.get(entry.path);
                      return (
                        <tr
                          key={entry.path}
                          style={{ height: SFTP_ROW_HEIGHT }}
                          data-sftp-remote-drop-dir={entry.isDir ? entry.path : parentPosix(entry.path)}
                          draggable
                          onDragStart={(e) => {
                            const items = remoteSelectedSet.has(entry.path)
                              ? visibleRemote.filter((x) => remoteSelectedSet.has(x.path))
                              : [entry];
                            e.dataTransfer.setData(
                              "application/x-arcshell-remote-batch",
                              JSON.stringify(items)
                            );
                            e.dataTransfer.effectAllowed = "copy";
                          }}
                          onDragOver={(e) => {
                            if (
                              entry.isDir &&
                              e.dataTransfer.types.includes("application/x-arcshell-local-batch")
                            ) {
                              e.preventDefault();
                              e.stopPropagation();
                              setRemoteDropDir(entry.path);
                            }
                          }}
                          onDrop={(e) => {
                            if (
                              entry.isDir &&
                              e.dataTransfer.types.includes("application/x-arcshell-local-batch")
                            ) {
                              e.preventDefault();
                              e.stopPropagation();
                              setRemoteDropDir(null);
                              const raw = e.dataTransfer.getData("application/x-arcshell-local-batch");
                              try {
                                const paths = JSON.parse(raw) as string[];
                                void uploadPathsTo(paths, entry.path);
                              } catch {
                                // ignore
                              }
                            }
                          }}
                          onClick={(e) => selectRemoteItem(idx, e)}
                          onDoubleClick={() => {
                            if (entry.isDir) {
                              void fetchRemote(entry.path);
                            } else {
                              void handleOpenRemoteEditor(entry);
                            }
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            if (!remoteSelectedSet.has(entry.path)) {
                              setRemoteSelectedPaths([entry.path]);
                            }
                            setRemoteCtxMenu({ x: e.clientX, y: e.clientY, entry });
                          }}
                          className={`cursor-pointer transition-colors ${
                            selected
                              ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                              : diff === "unique-remote"
                              ? "bg-[var(--sig-violet)]/10 hover:bg-[var(--bg-hover)]"
                              : diff === "newer"
                              ? "bg-[var(--sig-emerald)]/10 hover:bg-[var(--bg-hover)]"
                              : "hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          <td
                            className="px-2 py-1 text-center"
                            onClick={(e) => {
                              e.stopPropagation();
                              setRemoteSelectedPaths((prev) =>
                                prev.includes(entry.path)
                                  ? prev.filter((p) => p !== entry.path)
                                  : [...prev, entry.path]
                              );
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={selected}
                              onChange={() => {}}
                              className="accent-[var(--accent)]"
                            />
                          </td>
                          <td className="px-2 py-1 max-w-0 truncate">
                            <div className="flex items-center gap-1.5 min-w-0">
                              {entry.isDir ? (
                                <Folder className="w-3.5 h-3.5 text-[var(--sig-amber)] shrink-0" />
                              ) : (
                                <File className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                              )}
                              <span className="truncate font-mono-code">
                                {entry.name}
                                {entry.isSymlink ? " ↗" : ""}
                              </span>
                              {diffBadge(diff)}
                            </div>
                          </td>
                          <td className="px-2 py-1 text-right font-mono-code text-[var(--text-secondary)]">
                            {entry.isDir ? "-" : formatBytes(entry.size, 1)}
                          </td>
                          <td className="px-2 py-1 font-mono-code text-[var(--text-secondary)]">
                            {entry.permissionsOctal}
                          </td>
                          <td className="px-2 py-1 font-mono-code text-[var(--text-muted)] truncate">
                            {entry.owner}
                          </td>
                          <td className="px-2 py-1 text-right font-mono-code text-[var(--text-muted)]">
                            {formatDateShort(entry.modifiedTs)}
                          </td>
                        </tr>
                      );
                    })}
                    {remoteWindow.bottomPad > 0 && (
                      <tr aria-hidden="true" style={{ height: remoteWindow.bottomPad }}>
                        <td colSpan={6} style={{ padding: 0, border: 0 }} />
                      </tr>
                    )}
                    {visibleRemote.length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-10 text-center text-[var(--text-muted)]">
                          {remoteLoading ? "正在读取远程目录..." : "远程目录为空或无匹配条目"}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="h-6 shrink-0 px-2.5 border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)]/60 flex items-center justify-between text-[10.5px] font-mono-code text-[var(--text-muted)] tabular-nums">
                <span>共 {visibleRemote.length} 项</span>
                <span>
                  已选 {remoteSelectedPaths.length} 项
                  {remoteSelectedSize > 0 ? ` (${formatBytes(remoteSelectedSize, 1)})` : ""}
                </span>
              </div>
            </>
          )}
        </section>
      </div>

      {/* Zone 3: Bottom Resizable Transfer Queue & Operation Log Dock */}
      {!dockCollapsed && (
        <div
          onPointerDown={handleDockPointerDown}
          data-dragging={draggingDock ? "true" : "false"}
          className="split-gutter-v shrink-0"
        />
      )}

      <section
        style={{ height: dockCollapsed ? "30px" : `${dockHeight}px` }}
        className="shrink-0 bg-[var(--bg-surface)] border-t border-[var(--border-hairline)] flex flex-col overflow-hidden"
      >
        <div className="h-[30px] shrink-0 px-2.5 bg-[var(--bg-elevated)]/75 border-b border-[var(--border-hairline)] flex items-center justify-between text-[11px]">
          <div className="flex items-center gap-1">
            {(
              [
                { id: "all", label: `传输队列 (${transfers.length})`, activeCount: activeTransfers.length },
                { id: "completed", label: `已完成 (${completedTransfers.length})` },
                { id: "failed", label: `失败/取消 (${failedTransfers.length})` },
                { id: "logs", label: `操作日志 (${sftpLogs.length})` },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setQueueTab(t.id);
                  if (dockCollapsed) setDockCollapsed(false);
                }}
                className={`h-6 px-2 rounded-[4px] font-medium cursor-pointer flex items-center gap-1 ${
                  queueTab === t.id
                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span>{t.label}</span>
                {"activeCount" in t && t.activeCount > 0 && (
                  <span className="px-1 rounded-full text-[9.5px] bg-[var(--accent)] text-[var(--accent-fg)]">
                    {t.activeCount}
                  </span>
                )}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            {queueTab === "logs" ? (
              <button
                type="button"
                onClick={clearSftpLogs}
                className="text-[10.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                清空日志
              </button>
            ) : (
              <button
                type="button"
                onClick={clearCompletedTransfers}
                className="text-[10.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                清理已完成
              </button>
            )}
            <button
              type="button"
              onClick={() => setDockCollapsed((v) => !v)}
              className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
              title={dockCollapsed ? "展开队列面板" : "收起队列面板"}
            >
              {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {!dockCollapsed && (
          <div className="flex-1 min-h-0 overflow-auto tabular-nums">
            {queueTab === "logs" ? (
              <table className="w-full text-[11px] font-mono-code border-collapse">
                <tbody className="divide-y divide-[var(--border-hairline)]/60">
                  {sftpLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-[var(--bg-hover)]/50">
                      <td className="w-20 px-2.5 py-1 text-[var(--text-muted)]">
                        {formatTimeHmS(log.timestampMs)}
                      </td>
                      <td className="w-24 px-2 py-1 font-semibold text-[var(--accent)]">
                        {log.op}
                      </td>
                      <td className="px-2 py-1 text-[var(--text-primary)] truncate max-w-0">
                        {log.detail}
                      </td>
                      <td className="w-16 px-2.5 py-1 text-right">
                        <span
                          className={
                            log.ok ? "text-[var(--sig-emerald)]" : "text-[var(--sig-crimson)]"
                          }
                        >
                          {log.ok ? "OK" : "ERR"}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {sftpLogs.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-[var(--text-muted)]">
                        暂无 SFTP/本地文件操作日志
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-[11px] border-collapse">
                <thead className="sticky top-0 bg-[var(--bg-elevated)] border-b border-[var(--border-hairline)] text-[10px] text-[var(--text-secondary)]">
                  <tr>
                    <th className="w-16 px-2.5 py-1 text-left font-medium">方向</th>
                    <th className="w-44 px-2 py-1 text-left font-medium">文件名</th>
                    <th className="px-2 py-1 text-left font-medium">路径映射</th>
                    <th className="w-40 px-2 py-1 text-left font-medium">进度</th>
                    <th className="w-24 px-2 py-1 text-right font-medium">速率</th>
                    <th className="w-28 px-2 py-1 text-right font-medium">大小</th>
                    <th className="w-20 px-2.5 py-1 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]/60">
                  {visibleTransfers.map((tx) => {
                    const pct =
                      tx.totalBytes > 0
                        ? Math.min(100, Math.round((tx.bytesTransferred / tx.totalBytes) * 100))
                        : tx.status === "completed"
                        ? 100
                        : 0;
                    const active =
                      tx.status === "running" || tx.status === "queued" || tx.status === "paused";
                    const retrySid = tx.sessionId || sessionId;
                    const retryKind = sessions[retrySid]?.kind ?? sessionKind;
                    return (
                      <tr
                        key={tx.taskId}
                        title={tx.error || undefined}
                        className="hover:bg-[var(--bg-hover)]/45"
                      >
                        <td className="px-2.5 py-1 font-medium">
                          {tx.direction === "upload" ? (
                            <span className="inline-flex items-center gap-1 text-[var(--accent)]">
                              <ArrowUpFromLine className="w-3 h-3" /> 上传
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[var(--sig-emerald)]">
                              <ArrowDownToLine className="w-3 h-3" /> 下载
                            </span>
                          )}
                        </td>
                        <td className="px-2 py-1 font-mono-code font-medium text-[var(--text-primary)] truncate max-w-0">
                          {tx.fileName}
                        </td>
                        <td className="px-2 py-1 font-mono-code text-[var(--text-muted)] truncate max-w-0">
                          {tx.status === "failed" && tx.error ? (
                            <span className="text-[var(--sig-crimson)]" title={tx.error}>
                              失败: {tx.error}
                            </span>
                          ) : tx.direction === "upload" ? (
                            `${tx.localPath} → ${tx.remotePath}`
                          ) : (
                            `${tx.remotePath} → ${tx.localPath}`
                          )}
                        </td>
                        <td className="px-2 py-1">
                          <div className="flex items-center gap-1.5">
                            <div className="flex-1 h-1.5 rounded-full bg-[var(--bg-hover)] overflow-hidden">
                              <div
                                className={`h-full transition-all ${
                                  tx.status === "failed" || tx.status === "cancelled"
                                    ? "bg-[var(--sig-crimson)]"
                                    : tx.status === "completed"
                                    ? "bg-[var(--sig-emerald)]"
                                    : tx.status === "paused"
                                    ? "bg-[var(--sig-amber)]"
                                    : "bg-[var(--accent)]"
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="w-8 text-right font-mono-code text-[10px]">
                              {pct}%
                            </span>
                          </div>
                        </td>
                        <td className="px-2 py-1 text-right font-mono-code text-[var(--text-secondary)]">
                          {tx.status === "running" ? formatSpeed(tx.speedBps) : "-"}
                        </td>
                        <td className="px-2 py-1 text-right font-mono-code text-[var(--text-muted)]">
                          {formatBytes(tx.totalBytes, 1)}
                        </td>
                        <td className="px-2.5 py-1 text-right">
                          {active ? (
                            <div className="inline-flex items-center gap-2">
                              {isTauriRuntime() && tx.status === "running" && (
                                <button
                                  type="button"
                                  onClick={() => void pauseTransfer(tx.taskId)}
                                  className="text-[var(--sig-amber)] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                                  title="暂停传输"
                                >
                                  <Pause className="w-3 h-3" /> 暂停
                                </button>
                              )}
                              {isTauriRuntime() && tx.status === "paused" && (
                                <button
                                  type="button"
                                  onClick={() => void resumeTransfer(tx.taskId)}
                                  className="text-[var(--accent)] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                                  title="恢复传输"
                                >
                                  <Play className="w-3 h-3" /> 恢复
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void cancelTransfer(tx.taskId)}
                                className="text-[var(--sig-crimson)] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                              >
                                <XCircle className="w-3 h-3" /> 取消
                              </button>
                            </div>
                          ) : tx.status === "failed" && retrySid ? (
                            <button
                              type="button"
                              onClick={() => {
                                if (tx.direction === "upload") {
                                  void bridge
                                    .sftpUpload(retryKind, retrySid, [tx.localPath], parentPosix(tx.remotePath))
                                    .catch((err) => toast.error(`重试上传失败: ${String(err)}`));
                                } else {
                                  const matchEntry = remoteEntries.find((re) => re.path === tx.remotePath);
                                  void bridge
                                    .sftpDownload(
                                      retryKind,
                                      retrySid,
                                      tx.remotePath,
                                      parentLocalPath(tx.localPath) || localDirPath,
                                      Boolean(matchEntry?.isDir)
                                    )
                                    .catch((err) => toast.error(`重试下载失败: ${String(err)}`));
                                }
                              }}
                              title={tx.error ? `重试 (${tx.error})` : "重试传输"}
                              className="text-[var(--accent)] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                            >
                              <RotateCw className="w-3 h-3" /> 重试
                            </button>
                          ) : (
                            <span
                              className={
                                tx.status === "completed"
                                  ? "text-[var(--sig-emerald)]"
                                  : tx.status === "cancelled"
                                  ? "text-[var(--text-muted)]"
                                  : "text-[var(--sig-crimson)]"
                              }
                            >
                              {tx.status === "completed"
                                ? "完成"
                                : tx.status === "cancelled"
                                ? "已取消"
                                : tx.status === "failed"
                                ? "失败"
                                : tx.status}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {visibleTransfers.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-[var(--text-muted)]">
                        拖拽文件到两侧面板或双击条目即可立即开始传输
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        )}
      </section>

      {/* Local Context Menu */}
      {localCtxMenu && (
        <div
          style={{
            left: Math.min(localCtxMenu.x, window.innerWidth - 190),
            top: Math.min(localCtxMenu.y, window.innerHeight - 210),
          }}
          className="fixed z-50 w-[180px] py-1 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-xl text-[11.5px]"
        >
          {localCtxMenu.entry && sessionId && (
            <button
              type="button"
              onClick={() => {
                const batch = localSelectedSet.has(localCtxMenu.entry!.path)
                  ? localSelectedPaths
                  : [localCtxMenu.entry!.path];
                void uploadPathsTo(batch, remotePath);
              }}
              className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--accent)] font-medium cursor-pointer text-left"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>上传到远程当前目录</span>
            </button>
          )}
          {localCtxMenu.entry?.isDir && (
            <button
              type="button"
              onClick={() => void navigateLocal(localCtxMenu.entry!.path)}
              className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
            >
              <Folder className="w-3.5 h-3.5 text-[var(--sig-amber)]" />
              <span>进入目录</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setLocalPrompt({ mode: "mkdir", value: "" })}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            <span>新建本地文件夹</span>
          </button>
          {localCtxMenu.entry && (
            <>
              <button
                type="button"
                onClick={() =>
                  setLocalPrompt({
                    mode: "rename",
                    targetPath: localCtxMenu.entry!.path,
                    value: localCtxMenu.entry!.name,
                  })
                }
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>重命名</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  void bridge.copyText(localCtxMenu.entry!.path);
                  toast.success("已复制本地路径");
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>复制本地路径</span>
              </button>
              {isOhosRuntime() && !localCtxMenu.entry.isDir && (
                <button
                  type="button"
                  onClick={() => {
                    const entry = localCtxMenu.entry!;
                    void bridge
                      .exportLocalFileToSystem(entry.path, entry.name)
                      .then((saved) => {
                        if (saved) toast.success(`已导出到系统文件 → ${saved}`);
                      })
                      .catch((err) => toast.error(`导出失败: ${String(err)}`));
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--sig-emerald)] cursor-pointer text-left"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>导出到系统文件</span>
                </button>
              )}
              <div className="my-1 h-px bg-[var(--border-hairline)]" />
              <button
                type="button"
                onClick={() =>
                  setLocalDeleteTargets(
                    visibleLocal.filter((x) =>
                      localSelectedSet.has(localCtxMenu.entry!.path)
                        ? localSelectedSet.has(x.path)
                        : x.path === localCtxMenu.entry!.path
                    )
                  )
                }
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--sig-crimson)]/15 text-[var(--sig-crimson)] cursor-pointer text-left"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>删除</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Remote Context Menu */}
      {remoteCtxMenu && sessionId && (
        <div
          style={{
            left: Math.min(remoteCtxMenu.x, window.innerWidth - 205),
            top: Math.min(remoteCtxMenu.y, window.innerHeight - 300),
          }}
          className="fixed z-50 w-[195px] py-1 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-xl text-[11.5px]"
        >
          {remoteCtxMenu.entry && (
            <>
              <button
                type="button"
                onClick={() => {
                  const batch = remoteSelectedSet.has(remoteCtxMenu.entry!.path)
                    ? visibleRemote.filter((x) => remoteSelectedSet.has(x.path))
                    : [remoteCtxMenu.entry!];
                  void downloadEntriesTo(batch, localDirPath || settings.defaultDownloadDir || ".");
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--sig-emerald)] font-medium cursor-pointer text-left"
              >
                <Download className="w-3.5 h-3.5" />
                <span>下载到本地目录</span>
              </button>
              {!remoteCtxMenu.entry.isDir && (
                <button
                  type="button"
                  onClick={() => void handleOpenRemoteEditor(remoteCtxMenu.entry!)}
                  className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--accent)] cursor-pointer text-left"
                >
                  <FileCode2 className="w-3.5 h-3.5" />
                  <span>在线文本编辑</span>
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  setChmodState({
                    sessionId,
                    kind: sessionKind,
                    path: remoteCtxMenu.entry!.path,
                    octal: remoteCtxMenu.entry!.permissionsOctal,
                  })
                }
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-[var(--sig-amber)]" />
                <span>权限 (Chmod)</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  void handleCdTerminal(
                    remoteCtxMenu.entry!.isDir
                      ? remoteCtxMenu.entry!.path
                      : parentPosix(remoteCtxMenu.entry!.path)
                  )
                }
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
              >
                <Terminal className="w-3.5 h-3.5" />
                <span>在终端中进入此目录</span>
              </button>
              {!remoteCtxMenu.entry.isDir && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleTailRemoteFile(remoteCtxMenu.entry!.path)}
                    className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--sig-emerald)] cursor-pointer text-left"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>实时追踪日志 (tail -f)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleComputeRemoteChecksum(remoteCtxMenu.entry!)}
                    className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--accent)] cursor-pointer text-left"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>校验和 (SHA-256 / MD5)</span>
                  </button>
                </>
              )}
              {remoteCtxMenu.entry.isDir && (
                <button
                  type="button"
                  onClick={() => {
                    const entry = remoteCtxMenu.entry!;
                    const parent = parentPosix(entry.path);
                    void handleRunRemoteExec(
                      `tar -czf ${quotePosix(`${entry.path}.tar.gz`)} -C ${quotePosix(parent)} ${quotePosix(entry.name)}`,
                      `压缩 ${entry.name}.tar.gz`
                    );
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
                >
                  <Archive className="w-3.5 h-3.5" />
                  <span>远程打包 (.tar.gz)</span>
                </button>
              )}
              {!remoteCtxMenu.entry.isDir && isArchiveName(remoteCtxMenu.entry.name) && (
                <button
                  type="button"
                  onClick={() => {
                    const entry = remoteCtxMenu.entry!;
                    const dir = parentPosix(entry.path);
                    const cmd = entry.name.toLowerCase().endsWith(".zip")
                      ? `unzip -o ${quotePosix(entry.path)} -d ${quotePosix(dir)}`
                      : `tar -xf ${quotePosix(entry.path)} -C ${quotePosix(dir)}`;
                    void handleRunRemoteExec(cmd, `解压 ${entry.name}`);
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
                >
                  <PackageOpen className="w-3.5 h-3.5" />
                  <span>远程解压到当前目录</span>
                </button>
              )}
            </>
          )}
          <button
            type="button"
            onClick={() => setRemotePrompt({ mode: "mkdir", parentOrOld: remotePath, value: "" })}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            <span>新建远程文件夹</span>
          </button>
          <button
            type="button"
            onClick={() => setRemotePrompt({ mode: "mkfile", parentOrOld: remotePath, value: "" })}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <FilePlus className="w-3.5 h-3.5" />
            <span>新建空文件</span>
          </button>
          {remoteCtxMenu.entry && (
            <>
              <button
                type="button"
                onClick={() =>
                  setRemotePrompt({
                    mode: "rename",
                    parentOrOld: remoteCtxMenu.entry!.path,
                    value: remoteCtxMenu.entry!.name,
                  })
                }
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>重命名</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  void bridge.copyText(remoteCtxMenu.entry!.path);
                  toast.success("已复制远程路径");
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>复制远程路径</span>
              </button>
              <div className="my-1 h-px bg-[var(--border-hairline)]" />
              <button
                type="button"
                onClick={() =>
                  setRemoteDeleteTargets(
                    visibleRemote.filter((x) =>
                      remoteSelectedSet.has(remoteCtxMenu.entry!.path)
                        ? remoteSelectedSet.has(x.path)
                        : x.path === remoteCtxMenu.entry!.path
                    )
                  )
                }
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--sig-crimson)]/15 text-[var(--sig-crimson)] cursor-pointer text-left"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>删除</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Remote File Integrity Checksum Modal (SHA-256 / MD5 + Verification) */}
      {checksumModal && (() => {
        const expClean = checksumModal.expected.trim().toLowerCase();
        const shaMatch = Boolean(expClean && checksumModal.sha256 && expClean === checksumModal.sha256.toLowerCase());
        const md5Match = Boolean(expClean && checksumModal.md5 && expClean === checksumModal.md5.toLowerCase());
        const verified = shaMatch || md5Match;
        return (
          <div
            className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={() => setChecksumModal(null)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[540px] rounded-[10px] bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-2xl overflow-hidden"
            >
              <div className="px-4 py-3 border-b border-[var(--border-hairline)] flex items-center justify-between">
                <div className="flex items-center gap-2 min-w-0">
                  <ShieldCheck className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                    文件完整性校验 · {checksumModal.entry.name}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setChecksumModal(null)}
                  className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-4 space-y-3 text-[12px]">
                <div className="text-[11px] font-mono-code text-[var(--text-muted)] break-all">
                  {checksumModal.entry.path} ({formatBytes(checksumModal.entry.size)})
                </div>
                {checksumModal.loading ? (
                  <div className="py-5 text-center text-[var(--text-secondary)] flex items-center justify-center gap-2">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                    <span>正在远端计算 SHA-256 与 MD5 摘要...</span>
                  </div>
                ) : checksumModal.error ? (
                  <div className="p-2.5 rounded-[6px] bg-[var(--sig-crimson)]/10 border border-[var(--sig-crimson)]/35 text-[var(--sig-crimson)]">
                    {checksumModal.error}
                  </div>
                ) : (
                  <>
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                        <span>SHA-256</span>
                        {checksumModal.sha256 && (
                          <button
                            type="button"
                            onClick={() => {
                              void bridge.copyText(checksumModal.sha256);
                              toast.success("已复制 SHA-256");
                            }}
                            className="text-[var(--accent)] hover:underline cursor-pointer flex items-center gap-1"
                          >
                            <Copy className="w-3 h-3" />
                            <span>复制</span>
                          </button>
                        )}
                      </div>
                      <div className="p-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] text-[var(--text-primary)] break-all select-all">
                        {checksumModal.sha256 || "--"}
                      </div>
                    </div>
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                        <span>MD5</span>
                        {checksumModal.md5 && (
                          <button
                            type="button"
                            onClick={() => {
                              void bridge.copyText(checksumModal.md5);
                              toast.success("已复制 MD5");
                            }}
                            className="text-[var(--accent)] hover:underline cursor-pointer flex items-center gap-1"
                          >
                            <Copy className="w-3 h-3" />
                            <span>复制</span>
                          </button>
                        )}
                      </div>
                      <div className="p-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] text-[var(--text-primary)] break-all select-all">
                        {checksumModal.md5 || "--"}
                      </div>
                    </div>
                    <div className="pt-1 space-y-1.5">
                      <label className="block text-[11px] text-[var(--text-secondary)]">
                        粘贴预期 SHA-256 / MD5 立即比对
                      </label>
                      <input
                        type="text"
                        value={checksumModal.expected}
                        onChange={(e) =>
                          setChecksumModal((prev) =>
                            prev ? { ...prev, expected: e.target.value } : null
                          )
                        }
                        placeholder="粘贴发布方或本地文件的 SHA-256 / MD5 哈希..."
                        className="w-full h-8 px-2.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none font-mono-code text-[11.5px] text-[var(--text-primary)]"
                      />
                      {expClean && (
                        <div
                          className={`px-2.5 py-1.5 rounded-[5px] text-[11.5px] font-medium ${
                            verified
                              ? "bg-[var(--sig-emerald)]/15 text-[var(--sig-emerald)] border border-[var(--sig-emerald)]/40"
                              : "bg-[var(--sig-crimson)]/15 text-[var(--sig-crimson)] border border-[var(--sig-crimson)]/40"
                          }`}
                        >
                          {verified
                            ? `✓ 校验一致（${shaMatch ? "SHA-256" : "MD5"} 完全匹配）`
                            : "✗ 校验不匹配！请检查文件传输完整性或重新上传/下载。"}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
