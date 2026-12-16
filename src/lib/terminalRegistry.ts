import type { FitAddon } from "@xterm/addon-fit";
import type { SearchAddon } from "@xterm/addon-search";
import type { Terminal } from "@xterm/xterm";
import type { HighlightRule } from "../types";
import {
  applyAnsiHighlightsStateful,
  extractCwdFromOutput,
  extractTrailingIncompleteAnsi,
  scanAltScreenState,
} from "./highlightEngine";

export type TerminalEncodingId = "utf-8" | "gbk" | "gb18030" | "big5";

export type ZmodemTriggerKind = "sz_receive" | "rz_send" | "trzsz_receive" | "trzsz_send";

export interface TermRecord {
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  hostEl: HTMLDivElement;
  opened: boolean;
  openedSessionId: string;
  reconnectNonce: number;
  encoding: TerminalEncodingId;
  recording: boolean;
  auditChunks: string[];
  auditBytes: number;
  decoder: TextDecoder;
  highlightDecoder: TextDecoder;
  altScreen: boolean;
  pendingAnsiTail: string;
  auditPendingTail: string;
  zmodemReceiving: boolean;
  zmodemChunks: Uint8Array[];
  zmodemBytes: number;
  zmodemLastTriggerAt: number;
  /** Bytes handed to xterm.write that xterm has not parsed yet (output flow control). */
  flowPendingBytes: number;
  /** True after the backend was asked to stop delivering output for this pane. */
  flowPaused: boolean;
  flowPauseSentAt: number;
}

export const termRegistry = new Map<string, TermRecord>();

const MAX_AUDIT_CHARS = 4 * 1024 * 1024; // 4 MB cap per pane session log
const MAX_ZMODEM_CAPTURE_BYTES = 64 * 1024 * 1024; // 64 MB safety cap

// Output flow control. xterm.js parses more slowly than a fast link delivers (`cat` of a
// large log) and drops data once its backlog passes ~50 MB. Pausing the pane at a 2 MB
// backlog keeps memory bounded and Ctrl+C responsive, because the remote program blocks
// on its own output instead of filling the UI queue. The backend frees a paused reader
// after 1.5 s on its own, so the pause is renewed every second while the backlog stays high.
const FLOW_HIGH_WATERMARK = 2 * 1024 * 1024;
const FLOW_LOW_WATERMARK = 512 * 1024;
const FLOW_RENEW_MS = 1000;

export type PaneFlowController = (paneId: string, paused: boolean) => void;
let paneFlowController: PaneFlowController | null = null;

/** Installs the function that forwards pause/resume requests to the backend. */
export function setPaneFlowController(fn: PaneFlowController | null): void {
  paneFlowController = fn;
}

function writeWithFlowControl(
  rec: TermRecord,
  paneId: string,
  data: string | Uint8Array,
  cost: number
): void {
  rec.flowPendingBytes += cost;
  if (rec.flowPendingBytes > FLOW_HIGH_WATERMARK) {
    const now = Date.now();
    if (!rec.flowPaused || now - rec.flowPauseSentAt >= FLOW_RENEW_MS) {
      rec.flowPaused = true;
      rec.flowPauseSentAt = now;
      paneFlowController?.(paneId, true);
    }
  }
  rec.term.write(data, () => {
    rec.flowPendingBytes = Math.max(0, rec.flowPendingBytes - cost);
    // A disposed or re-created pane must not resume the reader that replaced it.
    if (termRegistry.get(paneId) !== rec) return;
    if (rec.flowPaused) {
      if (rec.flowPendingBytes <= FLOW_LOW_WATERMARK) {
        rec.flowPaused = false;
        paneFlowController?.(paneId, false);
      } else {
        const now = Date.now();
        if (now - rec.flowPauseSentAt >= FLOW_RENEW_MS) {
          rec.flowPauseSentAt = now;
          paneFlowController?.(paneId, true);
        }
      }
    }
  });
}

/** Scrollback lines for a pane: the user setting, clamped so memory stays bounded. */
export function resolveScrollbackLines(value: number | undefined | null): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 10000;
  return Math.min(100000, Math.max(1000, Math.round(n)));
}

export function normalizeTerminalEncoding(enc?: string | null): TerminalEncodingId {
  const norm = (enc || "").trim().toLowerCase();
  if (norm === "gbk" || norm === "cp936" || norm === "gb2312") return "gbk";
  if (norm === "gb18030") return "gb18030";
  if (norm === "big5" || norm === "cp950") return "big5";
  return "utf-8";
}

function makeDecoder(encoding: TerminalEncodingId): TextDecoder {
  try {
    return new TextDecoder(encoding, { fatal: false });
  } catch {
    return new TextDecoder("utf-8", { fatal: false });
  }
}

// Strip CSI / OSC / C0 control sequences (except \t, \n, \r) for clean readable .log export
function stripAnsi(input: string): string {
  return input
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-Z\\-_]/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "");
}

export function decodeBase64ToBytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export function encodeBytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    bin += String.fromCharCode(...slice);
  }
  return btoa(bin);
}

export function indexOfBytes(haystack: Uint8Array, needle: Uint8Array): number {
  if (needle.length === 0 || haystack.length < needle.length) return -1;
  const last = haystack.length - needle.length;
  const first = needle[0];
  // Jump between candidate positions with the native indexOf instead of testing every
  // offset; this runs on every terminal chunk for the ZMODEM / trzsz signatures.
  let i = haystack.indexOf(first);
  while (i !== -1 && i <= last) {
    let j = 1;
    while (j < needle.length && haystack[i + j] === needle[j]) j++;
    if (j === needle.length) return i;
    i = haystack.indexOf(first, i + 1);
  }
  return -1;
}

const SIG_SZ = new Uint8Array([0x2a, 0x18, 0x42, 0x30, 0x30]); // *\x18B00 (ZRQINIT)
const SIG_RZ = new Uint8Array([0x2a, 0x18, 0x42, 0x30, 0x31]); // *\x18B01 (ZRINIT)
const SIG_ZFIN = new Uint8Array([0x2a, 0x18, 0x42, 0x30, 0x38]); // *\x18B08 (ZFIN)
const SIG_TRZSZ_S = new TextEncoder().encode("::TRZSZ:TRANSFER:S:");
const SIG_TRZSZ_R = new TextEncoder().encode("::TRZSZ:TRANSFER:R:");

export interface TerminalStreamHooks {
  onCwdDetected?: (cwd: string) => void;
  onZmodemTrigger?: (paneId: string, kind: ZmodemTriggerKind) => void;
  onZmodemReceiveComplete?: (paneId: string, payload: Uint8Array) => void;
}

export function setPaneEncoding(paneId: string, encoding: string): TerminalEncodingId {
  const norm = normalizeTerminalEncoding(encoding);
  const rec = termRegistry.get(paneId);
  if (rec && rec.encoding !== norm) {
    rec.encoding = norm;
    rec.decoder = makeDecoder(norm);
    rec.highlightDecoder = makeDecoder(norm);
    rec.pendingAnsiTail = "";
    rec.auditPendingTail = "";
  }
  return norm;
}

export function getPaneEncoding(paneId: string): TerminalEncodingId {
  return termRegistry.get(paneId)?.encoding ?? "utf-8";
}

export function cancelPaneZmodemCapture(paneId: string): void {
  const rec = termRegistry.get(paneId);
  if (!rec) return;
  rec.zmodemReceiving = false;
  rec.zmodemChunks = [];
  rec.zmodemBytes = 0;
}

export function writeToPaneTerminal(
  paneId: string,
  bytes: number[] | Uint8Array,
  highlight?: { enabled: boolean; rules: HighlightRule[] },
  onCwdDetected?: (cwd: string) => void,
  hooks?: TerminalStreamHooks
): void {
  const rec = termRegistry.get(paneId);
  if (!rec) return;
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.length === 0) return;

  // Handle active ZMODEM `sz` download stream capture
  if (rec.zmodemReceiving) {
    rec.zmodemChunks.push(u8);
    rec.zmodemBytes += u8.length;
    if (indexOfBytes(u8, SIG_ZFIN) >= 0 || rec.zmodemBytes >= MAX_ZMODEM_CAPTURE_BYTES) {
      const merged = new Uint8Array(rec.zmodemBytes);
      let offset = 0;
      for (const c of rec.zmodemChunks) {
        merged.set(c, offset);
        offset += c.length;
      }
      rec.zmodemReceiving = false;
      rec.zmodemChunks = [];
      rec.zmodemBytes = 0;
      hooks?.onZmodemReceiveComplete?.(paneId, merged);
    }
    return;
  }

  // Detect ZMODEM (sz/rz) or trzsz stream triggers (debounced 1.5s)
  if (hooks?.onZmodemTrigger && Date.now() - rec.zmodemLastTriggerAt > 1500) {
    if (indexOfBytes(u8, SIG_SZ) >= 0) {
      rec.zmodemLastTriggerAt = Date.now();
      rec.zmodemReceiving = true;
      rec.zmodemChunks = [u8];
      rec.zmodemBytes = u8.length;
      hooks.onZmodemTrigger(paneId, "sz_receive");
      return;
    }
    if (indexOfBytes(u8, SIG_RZ) >= 0) {
      rec.zmodemLastTriggerAt = Date.now();
      hooks.onZmodemTrigger(paneId, "rz_send");
    } else if (indexOfBytes(u8, SIG_TRZSZ_S) >= 0) {
      rec.zmodemLastTriggerAt = Date.now();
      hooks.onZmodemTrigger(paneId, "trzsz_receive");
    } else if (indexOfBytes(u8, SIG_TRZSZ_R) >= 0) {
      rec.zmodemLastTriggerAt = Date.now();
      hooks.onZmodemTrigger(paneId, "trzsz_send");
    }
  }

  const cwdCb = hooks?.onCwdDetected ?? onCwdDetected;
  const needText = Boolean(
    rec.encoding !== "utf-8" ||
      (highlight?.enabled && highlight.rules.length > 0) ||
      cwdCb ||
      rec.pendingAnsiTail.length > 0
  );

  if (needText) {
    const decodedChunk = rec.highlightDecoder.decode(u8, { stream: true });
    const combined = rec.pendingAnsiTail + decodedChunk;
    const [completeText, nextTail] = extractTrailingIncompleteAnsi(combined);
    rec.pendingAnsiTail = nextTail;

    if (completeText) {
      if (cwdCb) {
        const cwd = extractCwdFromOutput(completeText);
        if (cwd) cwdCb(cwd);
      }

      if (highlight?.enabled && highlight.rules.length > 0) {
        const res = applyAnsiHighlightsStateful(completeText, highlight.rules, rec.altScreen);
        rec.altScreen = res.altScreen;
        writeWithFlowControl(rec, paneId, res.output, u8.length);
      } else {
        rec.altScreen = scanAltScreenState(completeText, rec.altScreen);
        writeWithFlowControl(rec, paneId, completeText, u8.length);
      }
    }
  } else {
    writeWithFlowControl(rec, paneId, u8, u8.length);
  }

  if (rec.recording) {
    const decodedRaw = rec.auditPendingTail + rec.decoder.decode(u8, { stream: true });
    const [completeAudit, nextAuditTail] = extractTrailingIncompleteAnsi(decodedRaw);
    rec.auditPendingTail = nextAuditTail;
    const decoded = stripAnsi(completeAudit);
    if (decoded) {
      rec.auditChunks.push(decoded);
      rec.auditBytes += decoded.length;
      while (rec.auditBytes > MAX_AUDIT_CHARS && rec.auditChunks.length > 1) {
        const dropped = rec.auditChunks.shift();
        if (dropped) rec.auditBytes -= dropped.length;
      }
    }
  }
}

export function resetPaneParserState(paneId: string): void {
  const rec = termRegistry.get(paneId);
  if (!rec) return;
  rec.altScreen = false;
  rec.pendingAnsiTail = "";
  rec.auditPendingTail = "";
  rec.zmodemReceiving = false;
  rec.zmodemChunks = [];
  rec.zmodemBytes = 0;
  rec.highlightDecoder = makeDecoder(rec.encoding);
  rec.flowPendingBytes = 0;
  rec.flowPauseSentAt = 0;
  if (rec.flowPaused) {
    rec.flowPaused = false;
    paneFlowController?.(paneId, false);
  }
}

export function setPaneRecording(paneId: string, enabled: boolean): void {
  const rec = termRegistry.get(paneId);
  if (!rec) return;
  if (enabled && !rec.recording) {
    rec.decoder = makeDecoder(rec.encoding);
    rec.auditPendingTail = "";
    const stamp = new Date().toISOString();
    const header = `\n=== ArcShell Session Audit Started: ${stamp} ===\n`;
    rec.auditChunks.push(header);
    rec.auditBytes += header.length;
  } else if (!enabled && rec.recording) {
    const tail = rec.auditPendingTail + rec.decoder.decode();
    rec.auditPendingTail = "";
    if (tail) {
      const cleanTail = stripAnsi(tail);
      if (cleanTail) {
        rec.auditChunks.push(cleanTail);
        rec.auditBytes += cleanTail.length;
      }
    }
    const stamp = new Date().toISOString();
    const footer = `\n=== ArcShell Session Audit Paused: ${stamp} ===\n`;
    rec.auditChunks.push(footer);
    rec.auditBytes += footer.length;
  }
  rec.recording = enabled;
}

export function isPaneRecording(paneId: string): boolean {
  return termRegistry.get(paneId)?.recording ?? false;
}

export function getPaneAuditLog(paneId: string): string {
  const rec = termRegistry.get(paneId);
  if (!rec) return "";
  return rec.auditChunks.join("");
}

export function hasPaneAuditLog(paneId: string): boolean {
  const rec = termRegistry.get(paneId);
  return Boolean(rec && rec.auditChunks.length > 0);
}

export function clearPaneAuditLog(paneId: string): void {
  const rec = termRegistry.get(paneId);
  if (!rec) return;
  rec.auditChunks = [];
  rec.auditBytes = 0;
}

export function disposePaneTerminal(paneId: string): void {
  const rec = termRegistry.get(paneId);
  if (rec) {
    if (rec.flowPaused) {
      rec.flowPaused = false;
      paneFlowController?.(paneId, false);
    }
    try {
      rec.term.dispose();
    } catch {
      // ignore disposal errors on already-torn-down DOM
    }
    rec.hostEl.remove();
    termRegistry.delete(paneId);
  }
}

export function getPaneRecentText(paneId: string, maxLines = 60): string {
  const rec = termRegistry.get(paneId);
  if (!rec) return "";
  const buf = rec.term.buffer.active;
  const total = buf.length;
  const start = Math.max(0, total - Math.max(10, maxLines));
  const lines: string[] = [];
  for (let i = start; i < total; i++) {
    lines.push(buf.getLine(i)?.translateToString(true) ?? "");
  }
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
    lines.pop();
  }
  return lines.join("\n").slice(-6000);
}
