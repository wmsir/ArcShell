import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Edit3,
  Eye,
  EyeOff,
  File,
  FileCode2,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDriveDownload,
  Link2,
  PackageOpen,
  RefreshCw,
  Search,
  ShieldCheck,
  Star,
  Terminal,
  Trash2,
  Upload,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { bridge, isOhosRuntime, isTauriRuntime } from "../lib/bridge";
import { formatBytes, formatDateShort, formatSpeed, joinPosix, parentLocalPath, parentPosix } from "../lib/format";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import type { RemoteSearchMatch, SessionKind, SftpEntry } from "../types";

function quotePosix(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function isArchiveName(name: string): boolean {
  return /\.(tar\.gz|tgz|tar|zip)$/i.test(name);
}

interface TreeNodeProps {
  entry: SftpEntry;
  depth: number;
  entriesByDir: Record<string, SftpEntry[]>;
  expandedDirs: Record<string, boolean>;
  loadingDirs: Record<string, boolean>;
  selectedPath: string | null;
  dropHoverDir: string | null;
  showHidden: boolean;
  nameFilter: string;
  onToggleDir: (path: string) => void;
  onSelect: (entry: SftpEntry) => void;
  onOpenFile: (entry: SftpEntry) => void;
  onContextMenu: (e: React.MouseEvent, entry: SftpEntry) => void;
  onMoveRemote: (oldPath: string, targetDir: string) => void;
  setDropHoverDir: (dir: string | null) => void;
}

function entryMatchesFilter(
  entry: SftpEntry,
  q: string,
  entriesByDir: Record<string, SftpEntry[]>,
  expandedDirs: Record<string, boolean>,
  showHidden: boolean
): boolean {
  if (!q) return true;
  if (entry.name.toLowerCase().includes(q)) return true;
  if (entry.isDir && expandedDirs[entry.path]) {
    const kids = (entriesByDir[entry.path] ?? []).filter(
      (c) => showHidden || !c.name.startsWith(".")
    );
    return kids.some((k) => entryMatchesFilter(k, q, entriesByDir, expandedDirs, showHidden));
  }
  return false;
}

const RemoteTreeRow: React.FC<TreeNodeProps> = ({
  entry,
  depth,
  entriesByDir,
  expandedDirs,
  loadingDirs,
  selectedPath,
  dropHoverDir,
  showHidden,
  nameFilter,
  onToggleDir,
  onSelect,
  onOpenFile,
  onContextMenu,
  onMoveRemote,
  setDropHoverDir,
}) => {
  const isExpanded = Boolean(expandedDirs[entry.path]);
  const isLoading = Boolean(loadingDirs[entry.path]);
  const isSelected = selectedPath === entry.path;
  const isDropTarget = entry.isDir && dropHoverDir === entry.path;

  const children = useMemo(() => {
    const raw = entriesByDir[entry.path] ?? [];
    const visible = showHidden ? raw : raw.filter((c) => !c.name.startsWith("."));
    if (!nameFilter) return visible;
    return visible.filter((c) =>
      entryMatchesFilter(c, nameFilter, entriesByDir, expandedDirs, showHidden)
    );
  }, [entriesByDir, entry.path, showHidden, nameFilter, expandedDirs]);

  return (
    <div>
      <div
        data-sftp-drop-dir={entry.isDir ? entry.path : parentPosix(entry.path)}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(
            "application/x-arcshell-remote",
            JSON.stringify({ path: entry.path, isDir: entry.isDir, name: entry.name })
          );
          e.dataTransfer.effectAllowed = "copyMove";
        }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("application/x-arcshell-remote")) {
            e.preventDefault();
            if (entry.isDir) setDropHoverDir(entry.path);
          }
        }}
        onDragLeave={() => {
          if (dropHoverDir === entry.path) setDropHoverDir(null);
        }}
        onDrop={(e) => {
          const payload = e.dataTransfer.getData("application/x-arcshell-remote");
          if (!payload) return;
          e.preventDefault();
          e.stopPropagation();
          setDropHoverDir(null);
          try {
            const parsed = JSON.parse(payload) as { path: string };
            const destDir = entry.isDir ? entry.path : parentPosix(entry.path);
            if (parsed.path !== destDir && parentPosix(parsed.path) !== destDir) {
              onMoveRemote(parsed.path, destDir);
            }
          } catch {
            // ignore
          }
        }}
        onClick={() => {
          onSelect(entry);
          if (entry.isDir) onToggleDir(entry.path);
        }}
        onDoubleClick={() => {
          if (!entry.isDir) onOpenFile(entry);
        }}
        onContextMenu={(e) => onContextMenu(e, entry)}
        style={{ paddingLeft: `${8 + depth * 14}px` }}
        className={`group h-[26px] pr-2 flex items-center gap-1.5 text-[12px] cursor-pointer rounded-[4px] mx-1 transition-colors ${
          isDropTarget
            ? "bg-[var(--accent-soft)] ring-1 ring-[var(--accent)] text-[var(--text-primary)]"
            : isSelected
            ? "bg-[var(--bg-hover)] text-[var(--text-primary)]"
            : "text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
        }`}
      >
        {entry.isDir ? (
          <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0 text-[var(--text-muted)]">
            {isLoading ? (
              <RefreshCw className="w-2.5 h-2.5 animate-spin text-[var(--accent)]" />
            ) : isExpanded ? (
              <ChevronDown className="w-3 h-3" />
            ) : (
              <ChevronRight className="w-3 h-3" />
            )}
          </span>
        ) : (
          <span className="w-3.5 h-3.5 shrink-0" />
        )}

        {entry.isDir ? (
          isExpanded ? (
            <FolderOpen className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          ) : (
            <Folder className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          )
        ) : /\.(yml|yaml|json|conf|sh|ts|rs|py|js|env|toml|md|log)$/i.test(entry.name) ? (
          <FileCode2 className="w-3.5 h-3.5 text-[var(--sig-violet)] shrink-0" />
        ) : (
          <File className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
        )}

        <span className="truncate flex-1 min-w-0 flex items-center gap-1">
          <span className="truncate">{entry.name}</span>
          {entry.isSymlink && (
            <span
              className="text-[9.5px] font-mono-code text-[var(--sig-amber)] shrink-0"
              title="符号链接 (Symlink)"
            >
              ↗
            </span>
          )}
        </span>

        <span className="text-[10px] font-mono-code tabular-nums text-[var(--text-muted)] opacity-75 shrink-0">
          {entry.isDir ? entry.permissionsOctal : formatBytes(entry.size, 0)}
        </span>
      </div>

      {entry.isDir && isExpanded && (
        <div>
          {children.map((child) => (
            <RemoteTreeRow
              key={child.path}
              entry={child}
              depth={depth + 1}
              entriesByDir={entriesByDir}
              expandedDirs={expandedDirs}
              loadingDirs={loadingDirs}
              selectedPath={selectedPath}
              dropHoverDir={dropHoverDir}
              showHidden={showHidden}
              nameFilter={nameFilter}
              onToggleDir={onToggleDir}
              onSelect={onSelect}
              onOpenFile={onOpenFile}
              onContextMenu={onContextMenu}
              onMoveRemote={onMoveRemote}
              setDropHoverDir={setDropHoverDir}
            />
          ))}
          {children.length === 0 && !isLoading && (
            <div
              style={{ paddingLeft: `${26 + depth * 14}px` }}
              className="h-[22px] text-[11px] text-[var(--text-muted)] italic flex items-center"
            >
              (空目录)
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const SftpPanel: React.FC<{ dualMode?: boolean }> = ({ dualMode = false }) => {
  const {
    tabs,
    activeTabId,
    sessions,
    settings,
    updateSettings,
    localDirPath,
    localEntries,
    loadLocalDir,
    transfers,
    transferDrawerOpen,
    setTransferDrawerOpen,
    cancelTransfer,
    clearCompletedTransfers,
    sendCommandToActive,
    setEditorState,
    setChmodState,
    sftpRefreshTick,
    sftpTargetPathBySession,
    toggleSftpBookmark,
  } = useAppStore(
    useShallow((s) => ({
      tabs: s.tabs,
      activeTabId: s.activeTabId,
      sessions: s.sessions,
      settings: s.settings,
      updateSettings: s.updateSettings,
      localDirPath: s.localDirPath,
      localEntries: s.localEntries,
      loadLocalDir: s.loadLocalDir,
      transfers: s.transfers,
      transferDrawerOpen: s.transferDrawerOpen,
      setTransferDrawerOpen: s.setTransferDrawerOpen,
      cancelTransfer: s.cancelTransfer,
      clearCompletedTransfers: s.clearCompletedTransfers,
      sendCommandToActive: s.sendCommandToActive,
      setEditorState: s.setEditorState,
      setChmodState: s.setChmodState,
      sftpRefreshTick: s.sftpRefreshTick,
      sftpTargetPathBySession: s.sftpTargetPathBySession,
      toggleSftpBookmark: s.toggleSftpBookmark,
    }))
  );

  const activeTab = tabs.find((t) => t.id === activeTabId);
  const activeSession = activeTab ? sessions[activeTab.primarySessionId] : undefined;
  const sessionId = activeSession?.sessionId ?? "";
  const sessionKind: SessionKind = activeSession?.kind ?? "ssh";
  const isTelnetSession =
    activeSession?.protocol === "telnet" || activeSession?.protocol === "serial";
  const canSftp = Boolean(
    activeSession && (sessionKind === "ssh" || sessionKind === "demo") && !isTelnetSession
  );

  const [rootPath, setRootPath] = useState("/");
  const [pathInput, setPathInput] = useState("/");
  const [nameFilter, setNameFilter] = useState("");
  const [entriesByDir, setEntriesByDir] = useState<Record<string, SftpEntry[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({});
  const [selectedEntry, setSelectedEntry] = useState<SftpEntry | null>(null);
  const [dropHoverDir, setDropHoverDir] = useState<string | null>(null);
  const [nativeDropping, setNativeDropping] = useState(false);
  const [downloadDropHover, setDownloadDropHover] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; entry: SftpEntry } | null>(null);
  const [inlinePrompt, setInlinePrompt] = useState<{
    mode: "mkdir" | "mkfile" | "rename";
    parentOrOld: string;
    value: string;
  } | null>(null);
  const [deleteConfirmEntry, setDeleteConfirmEntry] = useState<SftpEntry | null>(null);
  const [remoteSearchOpen, setRemoteSearchOpen] = useState(false);
  const [remoteSearchQuery, setRemoteSearchQuery] = useState("");
  const [remoteSearchContent, setRemoteSearchContent] = useState(false);
  const [remoteSearching, setRemoteSearching] = useState(false);
  const [remoteMatches, setRemoteMatches] = useState<RemoteSearchMatch[]>([]);

  const bookmarkHostKey = activeSession?.hostId || activeSession?.hostLabel || "global";
  const hostBookmarks = settings.sftpBookmarks?.[bookmarkHostKey] ?? [];
  const isBookmarked = hostBookmarks.includes(rootPath);

  const handleRemoteSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!remoteSearchQuery.trim() || !sessionId) return;
    setRemoteSearching(true);
    try {
      const hits = await bridge.sftpSearchRemote(
        sessionKind,
        sessionId,
        rootPath,
        remoteSearchQuery.trim(),
        remoteSearchContent,
        80
      );
      setRemoteMatches(hits);
      if (hits.length === 0) toast.info("未找到匹配文件或文本内容");
    } catch (err) {
      toast.error(`远端搜索失败: ${String(err)}`);
    } finally {
      setRemoteSearching(false);
    }
  };

  const handleOpenSearchMatch = async (match: RemoteSearchMatch) => {
    if (match.isDir) {
      await fetchDir(match.path, true);
      setRemoteSearchOpen(false);
      return;
    }
    try {
      const content = await bridge.sftpReadText(sessionKind, sessionId, match.path);
      setEditorState({ sessionId, kind: sessionKind, path: match.path, content });
    } catch (err) {
      toast.error(`打开文件失败: ${String(err)}`);
    }
  };

  const treeContainerRef = useRef<HTMLDivElement>(null);

  const expandHomeTilde = useCallback(
    (rawPath: string): string => {
      const trimmed = rawPath.trim() || "/";
      const home = activeSession?.homeDir;
      if (!home || home === "~") return trimmed;
      const cleanHome = home.endsWith("/") && home !== "/" ? home.slice(0, -1) : home;
      if (trimmed === "~") return cleanHome;
      if (trimmed.startsWith("~/")) return `${cleanHome}${trimmed.slice(1)}`;
      return trimmed;
    },
    [activeSession?.homeDir]
  );

  const fetchDir = useCallback(
    async (targetPath: string, setAsRoot = false) => {
      if (!canSftp || !sessionId) return;
      const expanded = expandHomeTilde(targetPath);
      setLoadingDirs((prev) => ({ ...prev, [expanded]: true }));
      try {
        const res = await bridge.sftpListDir(sessionKind, sessionId, expanded);
        setEntriesByDir((prev) => ({ ...prev, [res.path]: res.entries }));
        if (setAsRoot) {
          setRootPath(res.path);
          setPathInput(res.path);
          setExpandedDirs((prev) => ({ ...prev, [res.path]: true }));
        }
      } catch (err) {
        toast.error(`SFTP 读取失败: ${String(err)}`);
      } finally {
        setLoadingDirs((prev) => ({ ...prev, [expanded]: false }));
      }
    },
    [canSftp, sessionId, sessionKind, expandHomeTilde]
  );

  // Initialize when session changes
  useEffect(() => {
    if (!canSftp || !sessionId) return;
    const initial = activeSession?.homeDir || "~";
    setEntriesByDir({});
    setExpandedDirs({});
    setSelectedEntry(null);
    void fetchDir(initial, true);
  }, [canSftp, sessionId, activeSession?.homeDir, fetchDir]);

  // Refresh current root on external tick
  useEffect(() => {
    if (sftpRefreshTick > 0 && canSftp && rootPath) {
      void fetchDir(rootPath, false);
    }
  }, [sftpRefreshTick, canSftp, rootPath, fetchDir]);

  // Follow terminal CWD -> SFTP tree when autoFollowCwd is enabled
  const targetCwd = sessionId ? sftpTargetPathBySession[sessionId] : undefined;
  useEffect(() => {
    if (!settings.autoFollowCwd || !canSftp || !sessionId || !targetCwd) return;
    const normalized = expandHomeTilde(targetCwd);
    if (!normalized || normalized === rootPath) return;
    const timer = setTimeout(() => {
      void fetchDir(normalized, true);
    }, 180);
    return () => clearTimeout(timer);
  }, [
    settings.autoFollowCwd,
    canSftp,
    sessionId,
    targetCwd,
    expandHomeTilde,
    rootPath,
    fetchDir,
  ]);

  // Close context menu on global click
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [ctxMenu]);

  // Native OS file drag-and-drop onto SFTP tree
  useEffect(() => {
    if (!canSftp || !sessionId) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;

    const hitTestDir = (x: number, y: number): string | null => {
      const candidates = [
        [x, y],
        [x / (window.devicePixelRatio || 1), y / (window.devicePixelRatio || 1)],
      ];
      for (const [cx, cy] of candidates) {
        const el = document.elementFromPoint(cx, cy);
        if (!el) continue;
        if (treeContainerRef.current && !treeContainerRef.current.contains(el)) continue;
        const row = el.closest("[data-sftp-drop-dir]") as HTMLElement | null;
        if (row?.dataset.sftpDropDir) return row.dataset.sftpDropDir;
        return rootPath;
      }
      return null;
    };

    void bridge
      .subscribeNativeFileDrop(async (ev) => {
        if (ev.type === "enter" || ev.type === "over") {
          const target = hitTestDir(ev.x, ev.y);
          setNativeDropping(Boolean(target));
          setDropHoverDir(target);
        } else if (ev.type === "leave") {
          setNativeDropping(false);
          setDropHoverDir(null);
        } else if (ev.type === "drop") {
          const target = hitTestDir(ev.x, ev.y);
          setNativeDropping(false);
          setDropHoverDir(null);
          if (ev.paths.length > 0 && target) {
            toast.info(`开始上传 ${ev.paths.length} 个项目至 ${target}`);
            try {
              await bridge.sftpUpload(sessionKind, sessionId, ev.paths, target);
              await fetchDir(target, false);
            } catch (err) {
              toast.error(`上传失败: ${String(err)}`);
            }
          }
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      });

    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [canSftp, sessionId, sessionKind, rootPath, fetchDir]);

  const handleToggleDir = (dirPath: string) => {
    const next = !expandedDirs[dirPath];
    setExpandedDirs((prev) => ({ ...prev, [dirPath]: next }));
    if (next && !entriesByDir[dirPath]) {
      void fetchDir(dirPath, false);
    }
  };

  const handleOpenFile = async (entry: SftpEntry) => {
    if (entry.isDir) return;
    try {
      const content = await bridge.sftpReadText(sessionKind, sessionId, entry.path);
      setEditorState({ sessionId, kind: sessionKind, path: entry.path, content });
    } catch (err) {
      toast.error(`无法打开文件: ${String(err)}`);
    }
  };

  const handleUploadPicker = async (directory = false) => {
    const targetDir = selectedEntry?.isDir ? selectedEntry.path : rootPath;
    if (isTauriRuntime() || isOhosRuntime()) {
      const picked = await bridge.pickLocalFiles(directory);
      if (picked && picked.length > 0) {
        try {
          await bridge.sftpUpload(sessionKind, sessionId, picked, targetDir);
          await fetchDir(targetDir, false);
        } catch (err) {
          toast.error(`上传失败: ${String(err)}`);
        }
      }
      return;
    }
    // Browser / Demo fallback via hidden input
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.onchange = async () => {
      const files = Array.from(input.files || []);
      if (files.length === 0) return;
      await bridge.sftpUpload(
        sessionKind,
        sessionId,
        files.map((f) => f.name),
        targetDir
      );
      await fetchDir(targetDir, false);
    };
    input.click();
  };

  const handleDownload = async (entry: SftpEntry) => {
    const destLocal = localDirPath || settings.defaultDownloadDir || ".";
    try {
      await bridge.sftpDownload(sessionKind, sessionId, entry.path, destLocal, entry.isDir);
      toast.success(`已加入下载队列 → ${destLocal}`);
      if (dualMode) await loadLocalDir(destLocal);
    } catch (err) {
      toast.error(`下载失败: ${String(err)}`);
    }
  };

  const handleMoveRemote = async (oldPath: string, targetDir: string) => {
    const name = oldPath.split("/").pop() || "";
    const newPath = joinPosix(targetDir, name);
    try {
      await bridge.sftpRename(sessionKind, sessionId, oldPath, newPath);
      toast.success(`已移动至 ${newPath}`);
      await fetchDir(parentPosix(oldPath), false);
      await fetchDir(targetDir, false);
    } catch (err) {
      toast.error(`移动失败: ${String(err)}`);
    }
  };

  const handleInlineSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inlinePrompt || !inlinePrompt.value.trim()) return;
    const val = inlinePrompt.value.trim();
    try {
      if (inlinePrompt.mode === "mkdir") {
        await bridge.sftpMkdir(sessionKind, sessionId, joinPosix(inlinePrompt.parentOrOld, val));
        await fetchDir(inlinePrompt.parentOrOld, false);
      } else if (inlinePrompt.mode === "mkfile") {
        await bridge.sftpCreateFile(sessionKind, sessionId, joinPosix(inlinePrompt.parentOrOld, val));
        await fetchDir(inlinePrompt.parentOrOld, false);
      } else if (inlinePrompt.mode === "rename") {
        const nextPath = joinPosix(parentPosix(inlinePrompt.parentOrOld), val);
        await bridge.sftpRename(sessionKind, sessionId, inlinePrompt.parentOrOld, nextPath);
        await fetchDir(parentPosix(inlinePrompt.parentOrOld), false);
      }
      setInlinePrompt(null);
    } catch (err) {
      toast.error(`操作失败: ${String(err)}`);
    }
  };

  const handleCdInTerminal = async (dirPath: string) => {
    await sendCommandToActive(`cd ${quotePosix(dirPath)}`, true, false);
    toast.success(`已在终端执行 cd ${dirPath}`);
  };

  const runArchiveExec = async (cmd: string, label: string, refreshDir: string) => {
    if (!sessionId) return;
    if (sessionKind === "demo") {
      await sendCommandToActive(cmd, true, false);
      toast.success(`演示模式已执行：${label}`);
      setTimeout(() => void fetchDir(refreshDir, false), 350);
      return;
    }
    const toastId = toast.loading(`正在远程执行：${label}...`);
    try {
      const res = await bridge.execRemoteCommand(sessionId, cmd);
      if (res.exitCode !== 0) {
        toast.error(`执行失败 (exit ${res.exitCode}): ${res.stderr || res.stdout}`, { id: toastId });
      } else {
        toast.success(`已完成：${label}`, { id: toastId });
        await fetchDir(refreshDir, false);
      }
    } catch (err) {
      toast.error(`执行异常: ${String(err)}`, { id: toastId });
    }
  };

  const handleCompressTarGz = async (entry: SftpEntry) => {
    const parent = parentPosix(entry.path);
    const outArchive = joinPosix(parent, `${entry.name}.tar.gz`);
    const cmd = `tar -czf ${quotePosix(outArchive)} -C ${quotePosix(parent)} ${quotePosix(entry.name)}`;
    await runArchiveExec(cmd, `打包 ${entry.name}.tar.gz`, parent);
  };

  const handleExtractArchive = async (entry: SftpEntry) => {
    const parent = parentPosix(entry.path);
    const lower = entry.name.toLowerCase();
    let cmd: string;
    if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) {
      cmd = `tar -xzf ${quotePosix(entry.path)} -C ${quotePosix(parent)}`;
    } else if (lower.endsWith(".tar")) {
      cmd = `tar -xf ${quotePosix(entry.path)} -C ${quotePosix(parent)}`;
    } else if (lower.endsWith(".zip")) {
      cmd = `unzip -o ${quotePosix(entry.path)} -d ${quotePosix(parent)}`;
    } else {
      toast.error("仅支持解压 .tar.gz / .tgz / .tar / .zip 归档");
      return;
    }
    await runArchiveExec(cmd, `解压 ${entry.name}`, parent);
  };

  const normalizedFilter = nameFilter.trim().toLowerCase();

  const rootEntries = useMemo(() => {
    const raw = entriesByDir[rootPath] ?? [];
    const visible = settings.sftpShowHidden ? raw : raw.filter((c) => !c.name.startsWith("."));
    if (!normalizedFilter) return visible;
    return visible.filter((c) =>
      entryMatchesFilter(c, normalizedFilter, entriesByDir, expandedDirs, settings.sftpShowHidden)
    );
  }, [entriesByDir, rootPath, settings.sftpShowHidden, normalizedFilter, expandedDirs]);

  if (!canSftp) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-5 text-center bg-[var(--bg-surface)] space-y-2.5">
        <Folder className="w-8 h-8 text-[var(--text-muted)]" />
        <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
          {isTelnetSession ? "Telnet 会话不支持 SFTP 文件传输" : "当前标签无远程 SFTP 会话"}
        </div>
        <p className="text-[11.5px] text-[var(--text-secondary)] leading-relaxed">
          {isTelnetSession
            ? "当前活动终端使用的是原生 Telnet 协议。请切换到 SSH 主机或演示服务器以管理远程目录树。"
            : "连接任意 SSH 服务器或启动左侧「演示服务器 (Demo)」后，即可在此管理远程目录树并拖拽上传/下载文件。"}
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-[var(--bg-surface)] select-none relative">
      {/* Header & Toolbar */}
      <div className="px-2.5 py-2 border-b border-[var(--border-hairline)] space-y-1.5 bg-[var(--bg-surface)]">
        {/* Row 1: Title + Session Pill + Dual-Pane SFTP Launcher */}
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <span className="text-[11.5px] font-semibold text-[var(--text-primary)] whitespace-nowrap shrink-0">
              SFTP 目录树
            </span>
            {activeSession?.label && (
              <span
                className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[var(--text-muted)] font-mono-code truncate min-w-0"
                title={activeSession.label}
              >
                {activeSession.label}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => useAppStore.getState().openSftpTab(activeSession?.sessionId)}
            className="h-[22px] px-2 rounded-[5px] bg-[var(--accent-soft)] border border-[var(--accent)]/30 text-[var(--accent)] hover:brightness-110 text-[10.5px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
            title="打开 SFTP 双栏文件传输工作区 (Alt+F)"
          >
            <ArrowLeftRight className="w-3 h-3 shrink-0" />
            <span>SFTP 双栏</span>
          </button>
        </div>

        {/* Row 2: Compact Grouped Action Strip */}
        <div className="flex items-center justify-between gap-1 px-1 py-0.5 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] shadow-[var(--shadow-xs)] overflow-hidden">
          <div className="flex items-center gap-0.5 min-w-0">
            <button
              type="button"
              onClick={() => void fetchDir(parentPosix(rootPath), true)}
              className="w-6 h-6 shrink-0 flex items-center justify-center rounded-[4px] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              title="返回上级目录"
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void fetchDir(rootPath, false)}
              className="w-6 h-6 shrink-0 flex items-center justify-center rounded-[4px] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              title="刷新目录"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() =>
                setInlinePrompt({
                  mode: "mkdir",
                  parentOrOld: selectedEntry?.isDir ? selectedEntry.path : rootPath,
                  value: "",
                })
              }
              className="w-6 h-6 shrink-0 flex items-center justify-center rounded-[4px] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              title="新建远程文件夹"
            >
              <FolderPlus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() =>
                setInlinePrompt({
                  mode: "mkfile",
                  parentOrOld: selectedEntry?.isDir ? selectedEntry.path : rootPath,
                  value: "",
                })
              }
              className="w-6 h-6 shrink-0 flex items-center justify-center rounded-[4px] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              title="新建空文件"
            >
              <FilePlus className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={() => void handleUploadPicker(false)}
              className="h-6 px-2 shrink-0 flex items-center gap-1 rounded-[4px] bg-[var(--accent-soft)] text-[var(--accent)] hover:brightness-110 text-[10.5px] font-medium whitespace-nowrap cursor-pointer"
              title="快速上传本地文件到当前目录"
            >
              <Upload className="w-3 h-3 shrink-0" />
              <span>上传</span>
            </button>
            <button
              type="button"
              onClick={() =>
                void updateSettings({ autoFollowCwd: !settings.autoFollowCwd })
              }
              className="w-6 h-6 shrink-0 flex items-center justify-center rounded-[4px] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
              title={
                settings.autoFollowCwd
                  ? "终端 cd 自动同步 SFTP 目录 (已开启)"
                  : "开启终端目录联动 (Follow CWD)"
              }
            >
              <Link2
                className={`w-3.5 h-3.5 ${
                  settings.autoFollowCwd ? "text-[var(--sig-emerald)]" : "text-[var(--text-muted)]"
                }`}
              />
            </button>
            <button
              type="button"
              onClick={() =>
                void updateSettings({ sftpShowHidden: !settings.sftpShowHidden })
              }
              className="w-6 h-6 shrink-0 flex items-center justify-center rounded-[4px] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
              title={settings.sftpShowHidden ? "隐藏点文件" : "显示隐藏文件"}
            >
              {settings.sftpShowHidden ? (
                <Eye className="w-3.5 h-3.5 text-[var(--accent)]" />
              ) : (
                <EyeOff className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Row 3: Path Bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void fetchDir(expandHomeTilde(pathInput || "/"), true);
          }}
          className="flex items-center gap-1 min-w-0"
        >
          <input
            type="text"
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            className="min-w-0 flex-1 h-[26px] px-2 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[11px] font-mono-code text-[var(--text-primary)]"
          />
          <button
            type="submit"
            className="h-[26px] px-2 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] text-[10.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer whitespace-nowrap shrink-0"
          >
            跳转
          </button>
          <button
            type="button"
            onClick={() => void handleCdInTerminal(rootPath)}
            className="w-[26px] h-[26px] rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[var(--text-secondary)] hover:text-[var(--accent)] cursor-pointer flex items-center justify-center shrink-0"
            title="在终端中 cd 到当前目录"
          >
            <Terminal className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => void toggleSftpBookmark(bookmarkHostKey, rootPath)}
            className={`w-[26px] h-[26px] rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] hover:border-[var(--sig-amber)] cursor-pointer flex items-center justify-center shrink-0 ${
              isBookmarked ? "text-[var(--sig-amber)]" : "text-[var(--text-secondary)]"
            }`}
            title={isBookmarked ? "取消收藏此远程目录" : "收藏当前远程目录书签"}
          >
            <Star className={`w-3 h-3 ${isBookmarked ? "fill-current" : ""}`} />
          </button>
          <button
            type="button"
            onClick={() => {
              void bridge.copyText(rootPath);
              toast.success(`已复制远端路径: ${rootPath}`);
            }}
            className="w-[26px] h-[26px] rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[var(--text-secondary)] hover:text-[var(--accent)] cursor-pointer flex items-center justify-center shrink-0"
            title="复制当前远端路径"
          >
            <Copy className="w-3 h-3" />
          </button>
        </form>

        {/* Directory Bookmarks Strip */}
        {hostBookmarks.length > 0 && (
          <div className="flex items-center gap-1 flex-wrap">
            {hostBookmarks.map((bm) => (
              <button
                key={bm}
                type="button"
                onClick={() => void fetchDir(bm, true)}
                className={`max-w-[140px] truncate px-1.5 py-0.5 rounded text-[10px] font-mono-code border cursor-pointer ${
                  bm === rootPath
                    ? "bg-[var(--sig-amber)]/15 border-[var(--sig-amber)]/50 text-[var(--sig-amber)]"
                    : "bg-[var(--bg-void)] border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
                title={`跳转至收藏目录 ${bm}`}
              >
                ★ {bm}
              </button>
            ))}
          </div>
        )}

        {/* Filename Search Filter + Remote Find/Grep Toggle */}
        <div className="flex items-center gap-1">
          <div className="relative flex-1">
            <Search className="w-3 h-3 text-[var(--text-muted)] absolute left-2 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={nameFilter}
              onChange={(e) => setNameFilter(e.target.value)}
              placeholder="过滤当前目录文件名..."
              className="w-full h-[23px] pl-6 pr-6 rounded-[4px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--accent)] outline-none text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
            {nameFilter && (
              <button
                type="button"
                onClick={() => setNameFilter("")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                title="清除过滤"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setRemoteSearchOpen((v) => !v)}
            className={`h-[23px] px-1.5 rounded-[4px] border text-[10px] font-medium shrink-0 cursor-pointer ${
              remoteSearchOpen
                ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]"
                : "bg-[var(--bg-elevated)] border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
            title="远程递归查找文件名 (find) 或文件内容 (grep)"
          >
            远程查找
          </button>
        </div>

        {/* Remote Recursive Find / Grep Drawer */}
        {remoteSearchOpen && (
          <div className="p-2 rounded-[6px] bg-[var(--bg-void)] border border-[var(--accent)]/40 space-y-1.5">
            <form onSubmit={handleRemoteSearch} className="flex items-center gap-1">
              <input
                type="text"
                value={remoteSearchQuery}
                onChange={(e) => setRemoteSearchQuery(e.target.value)}
                placeholder={remoteSearchContent ? "grep 搜索文件内容..." : "find 递归查找文件名..."}
                className="flex-1 h-6 px-2 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[11px] font-mono-code text-[var(--text-primary)] outline-none"
              />
              <button
                type="submit"
                disabled={remoteSearching}
                className="h-6 px-2 rounded bg-[var(--accent)] text-[var(--accent-fg)] text-[10.5px] font-semibold cursor-pointer disabled:opacity-50"
              >
                {remoteSearching ? "..." : "搜"}
              </button>
            </form>
            <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
              <label className="flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={remoteSearchContent}
                  onChange={(e) => setRemoteSearchContent(e.target.checked)}
                />
                <span>搜索文件内容 (grep -rnI)</span>
              </label>
              <span className="text-[var(--text-muted)]">范围: {rootPath}</span>
            </div>
            {remoteMatches.length > 0 && (
              <div className="max-h-[150px] overflow-y-auto divide-y divide-[var(--border-hairline)]/50 border-t border-[var(--border-hairline)] pt-1">
                {remoteMatches.map((m, idx) => (
                  <button
                    key={`${m.path}-${m.lineNumber ?? 0}-${idx}`}
                    type="button"
                    onClick={() => void handleOpenSearchMatch(m)}
                    className="w-full text-left px-1.5 py-1 hover:bg-[var(--bg-hover)] rounded text-[10.5px] font-mono-code cursor-pointer"
                  >
                    <div className="text-[var(--accent)] truncate">
                      {m.isDir ? "📁 " : "📄 "}
                      {m.path}
                      {m.lineNumber ? `:${m.lineNumber}` : ""}
                    </div>
                    {m.preview && (
                      <div className="text-[10px] text-[var(--text-muted)] truncate">
                        {m.preview}
                      </div>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Inline input prompt for mkdir / mkfile / rename */}
      {inlinePrompt && (
        <form
          onSubmit={handleInlineSubmit}
          className="px-2.5 py-2 border-b border-[var(--accent)]/40 bg-[var(--accent-soft)] flex items-center gap-1.5"
        >
          <input
            autoFocus
            type="text"
            value={inlinePrompt.value}
            onChange={(e) => setInlinePrompt({ ...inlinePrompt, value: e.target.value })}
            placeholder={
              inlinePrompt.mode === "mkdir"
                ? "输入新建文件夹名..."
                : inlinePrompt.mode === "mkfile"
                ? "输入新建文件名..."
                : "输入新名称..."
            }
            className="flex-1 h-6 px-2 rounded bg-[var(--bg-void)] border border-[var(--border-strong)] outline-none text-[11.5px] font-mono-code text-[var(--text-primary)]"
          />
          <button
            type="submit"
            className="h-6 px-2 rounded bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] font-semibold cursor-pointer"
          >
            确定
          </button>
          <button
            type="button"
            onClick={() => setInlinePrompt(null)}
            className="p-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </form>
      )}

      {/* Remote Directory Tree + Optional Dual Local Pane */}
      <div className="flex-1 min-h-0 flex flex-col">
        <div
          ref={treeContainerRef}
          data-sftp-drop-dir={rootPath}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("Files")) {
              e.preventDefault();
              setNativeDropping(true);
            }
          }}
          onDragLeave={() => setNativeDropping(false)}
          onDrop={async (e) => {
            if (isTauriRuntime()) return;
            if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
              e.preventDefault();
              setNativeDropping(false);
              const names = Array.from(e.dataTransfer.files).map((f) => f.name);
              await bridge.sftpUpload(sessionKind, sessionId, names, dropHoverDir || rootPath);
              await fetchDir(dropHoverDir || rootPath, false);
            }
          }}
          className={`flex-1 min-h-0 overflow-y-auto py-1.5 relative ${
            nativeDropping ? "ring-2 ring-inset ring-[var(--accent)] bg-[var(--accent-soft)]/30" : ""
          }`}
        >
          {rootEntries.map((entry) => (
            <RemoteTreeRow
              key={entry.path}
              entry={entry}
              depth={0}
              entriesByDir={entriesByDir}
              expandedDirs={expandedDirs}
              loadingDirs={loadingDirs}
              selectedPath={selectedEntry?.path ?? null}
              dropHoverDir={dropHoverDir}
              showHidden={settings.sftpShowHidden}
              nameFilter={normalizedFilter}
              onToggleDir={handleToggleDir}
              onSelect={setSelectedEntry}
              onOpenFile={(en) => void handleOpenFile(en)}
              onContextMenu={(e, en) => {
                e.preventDefault();
                setSelectedEntry(en);
                setCtxMenu({ x: e.clientX, y: e.clientY, entry: en });
              }}
              onMoveRemote={(oldP, dir) => void handleMoveRemote(oldP, dir)}
              setDropHoverDir={setDropHoverDir}
            />
          ))}

          {rootEntries.length === 0 && !loadingDirs[rootPath] && (
            <div className="py-8 px-4 text-center text-[11.5px] text-[var(--text-muted)]">
              目录为空 · 将本地文件或文件夹拖入此处即可上传
            </div>
          )}
        </div>

        {/* Dual Local Browser (in dual_sftp mode) OR Compact Download Dropzone */}
        {dualMode ? (
          <div className="h-[42%] border-t border-[var(--border-hairline)] flex flex-col bg-[var(--bg-void)]/60">
            <div className="px-2.5 py-1.5 border-b border-[var(--border-hairline)] flex items-center justify-between">
              <span className="text-[11px] font-semibold text-[var(--text-primary)] truncate">
                本地目录 · {localDirPath || "~"}
              </span>
              <button
                type="button"
                onClick={() => void loadLocalDir(parentLocalPath(localDirPath))}
                className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                title="本地上级目录"
              >
                <ArrowUp className="w-3 h-3" />
              </button>
            </div>
            <div
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes("application/x-arcshell-remote")) {
                  e.preventDefault();
                  setDownloadDropHover(true);
                }
              }}
              onDragLeave={() => setDownloadDropHover(false)}
              onDrop={async (e) => {
                const raw = e.dataTransfer.getData("application/x-arcshell-remote");
                setDownloadDropHover(false);
                if (!raw) return;
                e.preventDefault();
                const parsed = JSON.parse(raw) as { path: string; isDir: boolean };
                await bridge.sftpDownload(
                  sessionKind,
                  sessionId,
                  parsed.path,
                  localDirPath || ".",
                  parsed.isDir
                );
                await loadLocalDir(localDirPath);
              }}
              className={`flex-1 overflow-y-auto py-1 ${
                downloadDropHover ? "ring-2 ring-inset ring-[var(--sig-emerald)] bg-[var(--sig-emerald)]/10" : ""
              }`}
            >
              {localEntries.map((item) => (
                <div
                  key={item.path}
                  onDoubleClick={() => {
                    if (item.isDir) void loadLocalDir(item.path);
                    else
                      void bridge
                        .sftpUpload(sessionKind, sessionId, [item.path], rootPath)
                        .then(() => fetchDir(rootPath, false));
                  }}
                  className="h-[24px] px-2.5 flex items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {item.isDir ? (
                    <Folder className="w-3.5 h-3.5 text-[var(--sig-amber)] shrink-0" />
                  ) : (
                    <File className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                  )}
                  <span className="truncate flex-1">{item.name}</span>
                  {!item.isDir && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void bridge
                          .sftpUpload(sessionKind, sessionId, [item.path], rootPath)
                          .then(() => fetchDir(rootPath, false));
                      }}
                      className="text-[10px] px-1 rounded bg-[var(--accent-soft)] text-[var(--accent)] cursor-pointer"
                      title="上传到当前远程目录"
                    >
                      上传
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes("application/x-arcshell-remote")) {
                e.preventDefault();
                setDownloadDropHover(true);
              }
            }}
            onDragLeave={() => setDownloadDropHover(false)}
            onDrop={async (e) => {
              const raw = e.dataTransfer.getData("application/x-arcshell-remote");
              setDownloadDropHover(false);
              if (!raw) return;
              e.preventDefault();
              const parsed = JSON.parse(raw) as { path: string; isDir: boolean };
              const dest = localDirPath || settings.defaultDownloadDir || ".";
              await bridge.sftpDownload(sessionKind, sessionId, parsed.path, dest, parsed.isDir);
              toast.success(`已下载至 ${dest}`);
            }}
            className={`mx-2 my-1.5 px-2.5 py-2 rounded-[6px] border border-dashed text-[11px] flex items-center gap-2 transition-colors ${
              downloadDropHover
                ? "border-[var(--sig-emerald)] bg-[var(--sig-emerald)]/12 text-[var(--sig-emerald)]"
                : "border-[var(--border-strong)] bg-[var(--bg-void)]/60 text-[var(--text-muted)]"
            }`}
          >
            <HardDriveDownload className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              拖放远程文件至此下载 · 拖入本地文件上传
            </span>
          </div>
        )}
      </div>

      {/* Transfer Queue Drawer */}
      <div className="border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)]/70">
        <div
          onClick={() => setTransferDrawerOpen(!transferDrawerOpen)}
          className="h-[28px] px-2.5 flex items-center justify-between text-[11px] cursor-pointer hover:bg-[var(--bg-hover)]"
        >
          <span className="flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
            <ArrowDownToLine className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>传输队列</span>
            <span className="tabular-nums px-1.5 rounded-full bg-[var(--bg-void)] text-[10px] text-[var(--text-secondary)]">
              {transfers.length}
            </span>
          </span>
          <div className="flex items-center gap-2">
            {transfers.length > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  clearCompletedTransfers();
                }}
                className="text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                清理
              </button>
            )}
            <ChevronDown
              className={`w-3.5 h-3.5 text-[var(--text-muted)] transition-transform ${
                transferDrawerOpen ? "rotate-180" : ""
              }`}
            />
          </div>
        </div>

        {transferDrawerOpen && (
          <div className="max-h-[150px] overflow-y-auto px-2 pb-2 space-y-1">
            {transfers.length === 0 ? (
              <div className="text-[11px] text-[var(--text-muted)] text-center py-2">
                暂无传输任务
              </div>
            ) : (
              transfers.map((tx) => {
                const pct =
                  tx.totalBytes > 0
                    ? Math.min(100, Math.round((tx.bytesTransferred / tx.totalBytes) * 100))
                    : tx.status === "completed"
                    ? 100
                    : 0;
                return (
                  <div
                    key={tx.taskId}
                    className="p-1.5 rounded-[5px] bg-[var(--bg-void)] border border-[var(--border-hairline)] space-y-1"
                  >
                    <div className="flex items-center justify-between text-[11px] gap-1">
                      <span className="truncate font-medium text-[var(--text-primary)]">
                        {tx.direction === "upload" ? "↑" : "↓"} {tx.fileName}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        <span className="tabular-nums text-[10px] font-mono-code text-[var(--text-secondary)]">
                          {tx.status === "running"
                            ? `${pct}% · ${formatSpeed(tx.speedBps)}`
                            : tx.status === "queued"
                            ? "排队中"
                            : tx.status === "completed"
                            ? `完成 · ${formatBytes(tx.totalBytes)}`
                            : tx.status === "cancelled"
                            ? "已取消"
                            : tx.status}
                        </span>
                        {(tx.status === "running" || tx.status === "queued") && (
                          <button
                            type="button"
                            onClick={() => void cancelTransfer(tx.taskId)}
                            className="p-0.5 rounded hover:bg-[var(--sig-crimson)]/15 text-[var(--text-muted)] hover:text-[var(--sig-crimson)] cursor-pointer"
                            title="取消传输"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="h-1 rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          tx.status === "failed"
                            ? "bg-[var(--sig-crimson)]"
                            : tx.status === "cancelled"
                            ? "bg-[var(--sig-amber)]"
                            : tx.status === "completed"
                            ? "bg-[var(--sig-emerald)]"
                            : "bg-[var(--accent)]"
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Context Menu */}
      {ctxMenu && (
        <div
          style={{ left: Math.min(ctxMenu.x, window.innerWidth - 190), top: Math.min(ctxMenu.y, window.innerHeight - 240) }}
          className="fixed z-50 w-[180px] py-1 rounded-[7px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] shadow-xl text-[12px]"
        >
          <button
            type="button"
            onClick={() => void handleDownload(ctxMenu.entry)}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <Download className="w-3.5 h-3.5 text-[var(--sig-emerald)]" />
            <span>下载到本地</span>
          </button>
          {!ctxMenu.entry.isDir && (
            <button
              type="button"
              onClick={() => void handleOpenFile(ctxMenu.entry)}
              className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
            >
              <FileCode2 className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>在线编辑文件</span>
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              setInlinePrompt({
                mode: "rename",
                parentOrOld: ctxMenu.entry.path,
                value: ctxMenu.entry.name,
              })
            }
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <Edit3 className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
            <span>重命名</span>
          </button>
          <button
            type="button"
            onClick={() =>
              setChmodState({
                sessionId,
                kind: sessionKind,
                path: ctxMenu.entry.path,
                octal: ctxMenu.entry.permissionsOctal,
              })
            }
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-[var(--sig-amber)]" />
            <span>权限修改 ({ctxMenu.entry.permissionsOctal})</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const dir = ctxMenu.entry.isDir
                ? ctxMenu.entry.path
                : parentPosix(ctxMenu.entry.path);
              void handleCdInTerminal(dir);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <Terminal className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>在终端中 cd 至此</span>
          </button>
          <button
            type="button"
            onClick={() => {
              void bridge.copyText(ctxMenu.entry.path);
              toast.success(`已复制远端路径: ${ctxMenu.entry.path}`);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
            <span>复制远端路径</span>
          </button>
          <button
            type="button"
            onClick={() => void handleCompressTarGz(ctxMenu.entry)}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
          >
            <Archive className="w-3.5 h-3.5 text-[var(--sig-violet)]" />
            <span>打包 .tar.gz</span>
          </button>
          {!ctxMenu.entry.isDir && isArchiveName(ctxMenu.entry.name) && (
            <button
              type="button"
              onClick={() => void handleExtractArchive(ctxMenu.entry)}
              className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer text-left"
            >
              <PackageOpen className="w-3.5 h-3.5 text-[var(--sig-emerald)]" />
              <span>解压归档</span>
            </button>
          )}
          <div className="px-3 py-0.5 text-[10px] text-[var(--text-muted)] font-mono-code">
            修改于 {formatDateShort(ctxMenu.entry.modifiedTs)}
          </div>
          <div className="my-1 h-px bg-[var(--border-hairline)]" />
          <button
            type="button"
            onClick={() => setDeleteConfirmEntry(ctxMenu.entry)}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--sig-crimson)]/15 text-[var(--sig-crimson)] cursor-pointer text-left"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>删除</span>
          </button>
        </div>
      )}

      {deleteConfirmEntry && (
        <div
          onClick={() => setDeleteConfirmEntry(null)}
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[360px] rounded-[10px] bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-2xl p-4 space-y-3"
          >
            <div className="text-[13px] font-semibold text-[var(--sig-crimson)]">
              确认删除远程{deleteConfirmEntry.isDir ? "目录" : "文件"}？
            </div>
            <div className="text-[11.5px] font-mono-code text-[var(--text-primary)] break-all bg-[var(--bg-elevated)] p-2 rounded border border-[var(--border-hairline)]">
              {deleteConfirmEntry.path}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteConfirmEntry(null)}
                className="h-7 px-3 rounded-[5px] border border-[var(--border-strong)] text-[11.5px] text-[var(--text-secondary)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={async () => {
                  const target = deleteConfirmEntry;
                  setDeleteConfirmEntry(null);
                  try {
                    await bridge.sftpDelete(sessionKind, sessionId, target.path, target.isDir);
                    toast.success(`已删除 ${target.name}`);
                    await fetchDir(parentPosix(target.path), false);
                  } catch (err) {
                    toast.error(`删除失败: ${String(err)}`);
                  }
                }}
                className="h-7 px-3 rounded-[5px] bg-[var(--sig-crimson)] text-white text-[11.5px] font-semibold cursor-pointer"
              >
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
