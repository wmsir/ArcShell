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

export interface TermRecord {
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  hostEl: HTMLDivElement;
  opened: boolean;
  openedSessionId: string;
  reconnectNonce: number;
  recording: boolean;
  auditChunks: string[];
  auditBytes: number;
  decoder: TextDecoder;
  highlightDecoder: TextDecoder;
  altScreen: boolean;
  pendingAnsiTail: string;
  auditPendingTail: string;
}

export const termRegistry = new Map<string, TermRecord>();

const MAX_AUDIT_CHARS = 4 * 1024 * 1024; // 4 MB cap per pane session log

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

export function writeToPaneTerminal(
  paneId: string,
  bytes: number[] | Uint8Array,
  highlight?: { enabled: boolean; rules: HighlightRule[] },
  onCwdDetected?: (cwd: string) => void
): void {
  const rec = termRegistry.get(paneId);
  if (!rec) return;
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.length === 0) return;

  const needText = Boolean(
    (highlight?.enabled && highlight.rules.length > 0) ||
      onCwdDetected ||
      rec.pendingAnsiTail.length > 0
  );

  if (needText) {
    const decodedChunk = rec.highlightDecoder.decode(u8, { stream: true });
    const combined = rec.pendingAnsiTail + decodedChunk;
    const [completeText, nextTail] = extractTrailingIncompleteAnsi(combined);
    rec.pendingAnsiTail = nextTail;

    if (completeText) {
      if (onCwdDetected) {
        const cwd = extractCwdFromOutput(completeText);
        if (cwd) onCwdDetected(cwd);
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
  rec.highlightDecoder = new TextDecoder("utf-8", { fatal: false });
}

export function setPaneRecording(paneId: string, enabled: boolean): void {
  const rec = termRegistry.get(paneId);
  if (!rec) return;
  if (enabled && !rec.recording) {
    rec.decoder = new TextDecoder("utf-8", { fatal: false });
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
