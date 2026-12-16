import React, { useCallback, useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import {
  Download,
  Film,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { bridge } from "../lib/bridge";
import { formatBytes, formatDateShort } from "../lib/format";
import { TERMINAL_THEMES } from "../lib/themes";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import type { SessionRecordingInfo } from "../types";

interface CastFrame {
  t: number;
  data: string;
}

function parseAsciicastV2(raw: string): { frames: CastFrame[]; duration: number } {
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const frames: CastFrame[] = [];
  for (let i = 1; i < lines.length; i++) {
    try {
      const parsed = JSON.parse(lines[i]) as unknown;
      if (Array.isArray(parsed) && parsed.length >= 3 && parsed[1] === "o") {
        const t = Number(parsed[0]);
        const data = String(parsed[2] ?? "");
        if (Number.isFinite(t)) {
          frames.push({ t, data });
        }
      }
    } catch {
      // skip malformed line
    }
  }
  const duration = frames.length > 0 ? frames[frames.length - 1].t : 0;
  return { frames, duration };
}

function formatSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

export const SessionReplayModal: React.FC = () => {
  const {
    replayModalOpen,
    setReplayModalOpen,
    settings,
  } = useAppStore(
    useShallow((s) => ({
      replayModalOpen: s.replayModalOpen,
      setReplayModalOpen: s.setReplayModalOpen,
      settings: s.settings,
    }))
  );
  const [recordings, setRecordings] = useState<SessionRecordingInfo[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [selected, setSelected] = useState<SessionRecordingInfo | null>(null);
  const [rawCast, setRawCast] = useState("");
  const [frames, setFrames] = useState<CastFrame[]>([]);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<1 | 2 | 4 | 8>(2);
  const [confirmDeleteName, setConfirmDeleteName] = useState<string | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const frameIdxRef = useRef(0);
  const timerRef = useRef<number | null>(null);

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const loadList = useCallback(async () => {
    setLoadingList(true);
    try {
      const items = await bridge.listSessionRecordings();
      setRecordings(items);
    } catch (err) {
      toast.error(`读取录像列表失败: ${String(err)}`);
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    if (!replayModalOpen) return;
    void loadList();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setReplayModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      stopTimer();
    };
  }, [replayModalOpen, loadList, setReplayModalOpen, stopTimer]);

  // Mount xterm.js replay viewport
  useEffect(() => {
    if (!replayModalOpen || !stageRef.current) return;
    const palette =
      TERMINAL_THEMES[settings.terminalTheme]?.theme ?? TERMINAL_THEMES["arc-obsidian"].theme;
    const term = new Terminal({
      fontFamily: settings.fontFamily,
      fontSize: Math.max(11, settings.fontSize - 1),
      lineHeight: settings.lineHeight,
      cursorBlink: false,
      disableStdin: true,
      scrollback: 10000,
      theme: palette,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(stageRef.current);
    try {
      fit.fit();
    } catch {
      // ignore
    }
    termRef.current = term;
    fitRef.current = fit;
    // Re-render playback buffer up to the current frame when font/theme rebuilds xterm
    if (frames.length > 0 && frameIdxRef.current > 0) {
      let batch = "";
      const limit = Math.min(frameIdxRef.current, frames.length);
      for (let i = 0; i < limit; i++) {
        batch += frames[i].data;
      }
      if (batch) term.write(batch);
    }

    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
      } catch {
        // ignore
      }
    });
    ro.observe(stageRef.current);
    return () => {
      stopTimer();
      ro.disconnect();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [replayModalOpen, settings.fontFamily, settings.fontSize, settings.lineHeight, settings.terminalTheme, stopTimer]);

  const seekToTime = useCallback(
    (targetSec: number) => {
      stopTimer();
      setPlaying(false);
      const term = termRef.current;
      if (!term) return;
      term.reset();
      let idx = 0;
      let batch = "";
      while (idx < frames.length && frames[idx].t <= targetSec) {
        batch += frames[idx].data;
        idx++;
      }
      if (batch) term.write(batch);
      frameIdxRef.current = idx;
      setCurrentTime(targetSec);
    },
    [frames, stopTimer]
  );

  const openRecording = async (item: SessionRecordingInfo) => {
    stopTimer();
    setPlaying(false);
    setSelected(item);
    try {
      const content = await bridge.readSessionRecording(item.fileName);
      setRawCast(content);
      const parsed = parseAsciicastV2(content);
      setFrames(parsed.frames);
      setDuration(parsed.duration);
      frameIdxRef.current = 0;
      setCurrentTime(0);
      termRef.current?.reset();
      if (parsed.frames.length > 0) {
        setPlaying(true);
      }
    } catch (err) {
      toast.error(`加载录像失败: ${String(err)}`);
    }
  };

  // Playback loop
  useEffect(() => {
    if (!playing || frames.length === 0) {
      stopTimer();
      return;
    }
    let cancelled = false;
    const step = () => {
      if (cancelled) return;
      const idx = frameIdxRef.current;
      if (idx >= frames.length) {
        setPlaying(false);
        return;
      }
      const cur = frames[idx];
      termRef.current?.write(cur.data);
      setCurrentTime(cur.t);
      frameIdxRef.current = idx + 1;

      if (idx + 1 >= frames.length) {
        setPlaying(false);
        return;
      }
      const rawDeltaSec = Math.max(0, frames[idx + 1].t - cur.t);
      // Cap long idle silences to 2s so audit playback stays snappy
      const cappedSec = Math.min(rawDeltaSec, 2.0);
      const delayMs = Math.max(4, Math.round((cappedSec * 1000) / speed));
      timerRef.current = window.setTimeout(step, delayMs);
    };
    timerRef.current = window.setTimeout(step, 10);
    return () => {
      cancelled = true;
      stopTimer();
    };
  }, [playing, frames, speed, stopTimer]);

  if (!replayModalOpen) return null;

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setReplayModalOpen(false);
      }}
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
    >
      <div className="w-full max-w-[1040px] h-[82vh] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Film className="w-4 h-4 text-[var(--accent)]" />
            <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
              会话审计录像回放 (Asciicast v2 · 自动脱敏持久化)
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadList()}
              className="h-7 px-2.5 rounded-[5px] border border-[var(--border-hairline)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-secondary)] flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${loadingList ? "animate-spin" : ""}`} />
              <span>刷新列表</span>
            </button>
            <button
              type="button"
              onClick={() => setReplayModalOpen(false)}
              className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Content Split */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left Recordings List */}
          <div className="w-[290px] shrink-0 border-r border-[var(--border-hairline)] bg-[var(--bg-void)] overflow-y-auto divide-y divide-[var(--border-hairline)]">
            {recordings.length === 0 ? (
              <div className="p-6 text-center text-[11.5px] text-[var(--text-muted)] space-y-2">
                <div>暂无磁盘会话录像</div>
                <div className="text-[10.5px]">
                  在终端工具栏点击 Rec，或在「设置 → 安全与密钥」开启自动录制所有会话。
                </div>
              </div>
            ) : (
              recordings.map((item) => {
                const active = selected?.fileName === item.fileName;
                return (
                  <div
                    key={item.fileName}
                    onClick={() => void openRecording(item)}
                    className={`p-2.5 cursor-pointer transition-colors ${
                      active
                        ? "bg-[var(--accent-soft)] border-l-2 border-l-[var(--accent)]"
                        : "hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12px] font-medium text-[var(--text-primary)] truncate">
                        {item.title}
                      </span>
                      <button
                        type="button"
                        onClick={async (e) => {
                          e.stopPropagation();
                          if (confirmDeleteName !== item.fileName) {
                            setConfirmDeleteName(item.fileName);
                            return;
                          }
                          setConfirmDeleteName(null);
                          await bridge.deleteSessionRecording(item.fileName);
                          if (selected?.fileName === item.fileName) {
                            stopTimer();
                            setPlaying(false);
                            setSelected(null);
                            setFrames([]);
                            termRef.current?.reset();
                          }
                          toast.success("已删除录像");
                          void loadList();
                        }}
                        className={`px-1 py-0.5 rounded text-[10px] cursor-pointer ${
                          confirmDeleteName === item.fileName
                            ? "bg-[var(--sig-crimson)] text-white font-semibold"
                            : "hover:bg-[var(--sig-crimson)]/15 text-[var(--text-muted)] hover:text-[var(--sig-crimson)]"
                        }`}
                        title={confirmDeleteName === item.fileName ? "再次点击确认删除" : "删除此录像"}
                      >
                        {confirmDeleteName === item.fileName ? "确认删除" : <Trash2 className="w-3 h-3" />}
                      </button>
                    </div>
                    <div className="mt-0.5 text-[10px] font-mono-code text-[var(--text-muted)] flex items-center justify-between">
                      <span>{formatDateShort(item.createdAt)}</span>
                      <span>{formatBytes(item.sizeBytes)}</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Right Replay Stage */}
          <div className="flex-1 min-w-0 flex flex-col">
            <div
              ref={stageRef}
              className="flex-1 min-h-0 p-2"
              style={{
                backgroundColor:
                  TERMINAL_THEMES[settings.terminalTheme]?.theme.background ?? "#0b1120",
              }}
            />

            {/* Player Controls */}
            <div className="px-4 py-2.5 border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center gap-3">
              <button
                type="button"
                disabled={!selected || frames.length === 0}
                onClick={() => {
                  if (frameIdxRef.current >= frames.length) {
                    seekToTime(0);
                    setPlaying(true);
                  } else {
                    setPlaying((p) => !p);
                  }
                }}
                className="h-8 w-8 rounded-[6px] bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center disabled:opacity-40 cursor-pointer"
                title={playing ? "暂停" : "播放"}
              >
                {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              </button>
              <button
                type="button"
                disabled={!selected}
                onClick={() => {
                  seekToTime(0);
                  setPlaying(true);
                }}
                className="h-8 w-8 rounded-[6px] border border-[var(--border-hairline)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] flex items-center justify-center disabled:opacity-40 cursor-pointer"
                title="重头播放"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>

              <span className="text-[11px] font-mono-code tabular-nums text-[var(--text-secondary)] w-[86px] shrink-0">
                {formatSec(currentTime)} / {formatSec(duration)}
              </span>

              <input
                type="range"
                min={0}
                max={Math.max(0.1, duration)}
                step={0.1}
                value={Math.min(currentTime, duration)}
                disabled={!selected || duration <= 0}
                onChange={(e) => seekToTime(Number(e.target.value))}
                className="flex-1 accent-[var(--accent)] cursor-pointer"
              />

              <select
                value={speed}
                onChange={(e) => setSpeed(Number(e.target.value) as 1 | 2 | 4 | 8)}
                className="h-7 px-2 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[11px] font-mono-code text-[var(--text-primary)] outline-none"
              >
                <option value={1}>1x</option>
                <option value={2}>2x</option>
                <option value={4}>4x</option>
                <option value={8}>8x</option>
              </select>

              {selected && rawCast && (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const saved = await bridge.saveTextWithPicker(selected.fileName, rawCast, [
                        { name: "Asciicast v2", extensions: ["cast"] },
                      ]);
                      if (saved) toast.success(`已导出 .cast 录像 → ${saved}`);
                    } catch (err) {
                      toast.error(`导出失败: ${String(err)}`);
                    }
                  }}
                  className="h-7 px-2.5 rounded-[5px] border border-[var(--border-hairline)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  <span>导出 .cast</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
