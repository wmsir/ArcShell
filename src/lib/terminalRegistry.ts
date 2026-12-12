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
}

export const termRegistry = new Map<string, TermRecord>();

const MAX_AUDIT_CHARS = 4 * 1024 * 1024; // 4 MB cap per pane session log
const MAX_ZMODEM_CAPTURE_BYTES = 64 * 1024 * 1024; // 64 MB safety cap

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

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array): number {
  if (needle.length === 0 || haystack.length < needle.length) return -1;
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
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
        rec.term.write(res.output);
      } else {
        rec.altScreen = scanAltScreenState(completeText, rec.altScreen);
        rec.term.write(completeText);
      }
    }
  } else {
    rec.term.write(u8);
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
