import type { HighlightRule } from "../types";

export const DEFAULT_HIGHLIGHT_RULES: HighlightRule[] = [
  {
    id: "hl-error",
    name: "错误 / 致命异常",
    pattern: "\\b(ERROR|FATAL|PANIC|CRITICAL|Exception|Traceback)\\b",
    color: "#F43F5E",
    background: null,
    bold: true,
    enabled: true,
    isRegex: true,
  },
  {
    id: "hl-warn",
    name: "警告 / 超时",
    pattern: "\\b(WARN|WARNING|DEPRECATED|TIMEOUT|RETRY)\\b",
    color: "#F59E0B",
    background: null,
    bold: true,
    enabled: true,
    isRegex: true,
  },
  {
    id: "hl-success",
    name: "成功 / 就绪状态",
    pattern: "\\b(SUCCESS|OK|READY|PASSED|CONNECTED|healthy)\\b",
    color: "#10B981",
    background: null,
    bold: true,
    enabled: true,
    isRegex: true,
  },
  {
    id: "hl-ipv4",
    name: "IPv4 地址",
    pattern: "\\b(?:\\d{1,3}\\.){3}\\d{1,3}(?::\\d{1,5})?\\b",
    color: "#38BDF8",
    background: null,
    bold: false,
    enabled: true,
    isRegex: true,
  },
  {
    id: "hl-http-err",
    name: "HTTP 4xx / 5xx 状态码",
    pattern: "\\s(?:4\\d{2}|5\\d{2})(?=\\s|$)",
    color: "#FB7185",
    background: null,
    bold: true,
    enabled: true,
    isRegex: true,
  },
];

const MAX_PATTERN_LENGTH = 180;
const MAX_CHUNK_HIGHLIGHT_LEN = 32768;
const MAX_MATCHES_PER_SPAN = 64;

interface CompiledRule {
  regex: RegExp;
  prefix: string;
  suffix: string;
}

const compiledCache = new WeakMap<HighlightRule[], CompiledRule[]>();

function hexToRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16),
    ];
  }
  return null;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isLikelyUnsafeRegex(pattern: string): boolean {
  if (pattern.length > MAX_PATTERN_LENGTH) return true;
  // Guard against nested quantifiers like (a+)+, (.*)+, ([a-z]+)*
  if (/\([^)]*[+*][^)]*\)\s*[+*{]/.test(pattern)) return true;
  return false;
}

function compileRules(rules: HighlightRule[]): CompiledRule[] {
  const cached = compiledCache.get(rules);
  if (cached) return cached;

  const out: CompiledRule[] = [];
  for (const r of rules) {
    if (!r.enabled || !r.pattern.trim()) continue;
    if (r.isRegex && isLikelyUnsafeRegex(r.pattern)) continue;

    const fg = hexToRgb(r.color);
    const bg = r.background ? hexToRgb(r.background) : null;
    if (!fg && !bg && !r.bold) continue;

    let regex: RegExp;
    try {
      const source = r.isRegex ? r.pattern : escapeRegExp(r.pattern);
      regex = new RegExp(source, "g");
    } catch {
      continue;
    }

    const sgrParts: string[] = [];
    if (r.bold) sgrParts.push("1");
    if (fg) sgrParts.push(`38;2;${fg[0]};${fg[1]};${fg[2]}`);
    if (bg) sgrParts.push(`48;2;${bg[0]};${bg[1]};${bg[2]}`);

    const resetParts: string[] = [];
    if (r.bold) resetParts.push("22");
    if (fg) resetParts.push("39");
    if (bg) resetParts.push("49");

    out.push({
      regex,
      prefix: `\x1b[${sgrParts.join(";")}m`,
      suffix: `\x1b[${resetParts.join(";")}m`,
    });
  }

  compiledCache.set(rules, out);
  return out;
}

export function validateHighlightPattern(pattern: string, isRegex: boolean): string | null {
  if (!pattern.trim()) return "匹配表达式不能为空";
  if (pattern.length > MAX_PATTERN_LENGTH) {
    return `表达式过长（上限 ${MAX_PATTERN_LENGTH} 字符）`;
  }
  if (!isRegex) return null;
  if (isLikelyUnsafeRegex(pattern)) {
    return "检测到高复杂度嵌套量词正则，为防止卡顿已拦截";
  }
  try {
    new RegExp(pattern, "g");
    return null;
  } catch (err) {
    return `正则表达式语法错误: ${err instanceof Error ? err.message : String(err)}`;
  }
}

interface TextMatch {
  start: number;
  end: number;
  prefix: string;
  suffix: string;
}

function highlightPlainSpan(span: string, compiled: CompiledRule[]): string {
  if (!span || compiled.length === 0) return span;
  // Avoid scanning giant binary/progress bursts
  if (span.length > 8192) return span;

  const matches: TextMatch[] = [];
  for (const rule of compiled) {
    rule.regex.lastIndex = 0;
    let count = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.regex.exec(span)) !== null) {
      if (m[0].length === 0) {
        rule.regex.lastIndex += 1;
        continue;
      }
      matches.push({
        start: m.index,
        end: m.index + m[0].length,
        prefix: rule.prefix,
        suffix: rule.suffix,
      });
      count += 1;
      if (count >= MAX_MATCHES_PER_SPAN) break;
    }
  }

  if (matches.length === 0) return span;

  // Sort earliest start, longest match first, and drop overlaps cleanly
  matches.sort((a, b) => a.start - b.start || b.end - a.end);

  let cursor = 0;
  let result = "";
  for (const m of matches) {
    if (m.start < cursor) continue;
    if (m.start > cursor) {
      result += span.slice(cursor, m.start);
    }
    result += `${m.prefix}${span.slice(m.start, m.end)}${m.suffix}`;
    cursor = m.end;
  }
  if (cursor < span.length) {
    result += span.slice(cursor);
  }
  return result;
}

// Match CSI, OSC, DCS/PM/APC, or 2-byte ESC sequences verbatim
const ANSI_ESCAPE_RE =
  /\x1b(?:\][^\x07]*?(?:\x07|\x1b\\)|\[[0-9;?]*[ -/]*[@-~]|[PX^_][\s\S]*?\x1b\\|[@-Z\\-_])/g;

const DEC_PRIVATE_MODE_RE = /^\x1b\[\?([0-9;]+)([hl])$/;
const MAX_ANSI_TAIL = 256;

function updateAltScreenFromEscape(seq: string, currentAltScreen: boolean): boolean {
  const m = DEC_PRIVATE_MODE_RE.exec(seq);
  if (!m) return currentAltScreen;
  const codes = m[1].split(";");
  if (!codes.some((c) => c === "1049" || c === "1047" || c === "47")) {
    return currentAltScreen;
  }
  return m[2] === "h";
}

/**
 * Splits off an incomplete trailing ANSI ESC/CSI/OSC/DCS sequence (up to 256 chars)
 * so chunk boundaries never split escape codes across terminal writes.
 */
export function extractTrailingIncompleteAnsi(text: string): [string, string] {
  if (!text) return ["", ""];
  const searchFrom = Math.max(0, text.length - MAX_ANSI_TAIL);
  let escIdx = text.lastIndexOf("\x1b");
  if (escIdx < 0 || escIdx < searchFrom) {
    return [text, ""];
  }

  // Handle ST (\x1b\\) split at chunk boundary closing an earlier OSC/DCS/PM/APC sequence
  if (escIdx === text.length - 1 && escIdx > 0) {
    const prevEsc = text.lastIndexOf("\x1b", escIdx - 1);
    if (prevEsc >= searchFrom) {
      const between = text.slice(prevEsc, escIdx);
      const opener = text[prevEsc + 1];
      if (
        (opener === "]" && !between.includes("\x07") && !between.includes("\x1b\\")) ||
        ((opener === "P" || opener === "X" || opener === "^" || opener === "_") &&
          !between.includes("\x1b\\"))
      ) {
        escIdx = prevEsc;
      }
    }
  }

  const tail = text.slice(escIdx);
  if (tail.length === 1) {
    return [text.slice(0, escIdx), tail];
  }
  const next = tail[1];
  if (next === "[") {
    // Incomplete CSI if it doesn't end with CSI final byte [@-~]
    if (!/^\x1b\[[0-9;?]*[ -/]*[@-~]/.test(tail)) {
      return [text.slice(0, escIdx), tail];
    }
  } else if (next === "]") {
    // Incomplete OSC until \x07 or \x1b\\
    if (!/^\x1b\][^\x07]*?(?:\x07|\x1b\\)/.test(tail)) {
      return [text.slice(0, escIdx), tail];
    }
  } else if (next === "P" || next === "X" || next === "^" || next === "_") {
    if (!/^\x1b[PX^_][\s\S]*?\x1b\\/.test(tail)) {
      return [text.slice(0, escIdx), tail];
    }
  }
  return [text, ""];
}

/**
 * Scans complete ANSI output for alternate screen enter/exit transitions without
 * mutating text, used when highlighting is toggled off.
 */
export function scanAltScreenState(text: string, initialAltScreen: boolean): boolean {
  if (!text || !text.includes("\x1b[?")) return initialAltScreen;
  let altScreen = initialAltScreen;
  ANSI_ESCAPE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ANSI_ESCAPE_RE.exec(text)) !== null) {
    altScreen = updateAltScreenFromEscape(m[0], altScreen);
  }
  return altScreen;
}

/**
 * Extracts remote current working directory from OSC-7 escapes or standard POSIX prompts.
 */
export function extractCwdFromOutput(text: string): string | null {
  if (!text) return null;

  // 1. Prefer authoritative OSC 7: ESC ] 7 ; file://host/path (BEL or ST)
  const osc7Re = /\x1b\]7;file:\/\/[^/\x07\x1b]*(\/[^\x07\x1b]*)(?:\x07|\x1b\\)/g;
  let lastOscPath: string | null = null;
  let m: RegExpExecArray | null;
  // Cheap pre-check: this runs on every output chunk while "follow cwd" is on.
  if (text.includes("\x1b]7;")) {
    while ((m = osc7Re.exec(text)) !== null) {
      try {
        lastOscPath = decodeURIComponent(m[1]);
      } catch {
        lastOscPath = m[1];
      }
    }
  }
  if (lastOscPath) {
    return lastOscPath;
  }

  // 2. Fallback: parse trailing prompt line like user@host:/var/log$ or user@host:~/app#
  // Only the last prompt line matters, so strip escapes from the tail of the chunk
  // instead of the whole (up to 16 KB) chunk.
  const tail = text.length > 2048 ? text.slice(-2048) : text;
  if (!tail.includes("$") && !tail.includes("#")) return null;
  const plain = tail.replace(ANSI_ESCAPE_RE, "");
  const tailLines = plain.slice(-512).split(/\r?\n/);
  for (let i = tailLines.length - 1; i >= 0; i--) {
    const line = tailLines[i];
    if (!line.trim()) continue;
    const promptMatch = line.match(
      /[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+:(\/[^\s$#:`"'<>|;]+|~(?:\/[^\s$#:`"'<>|;]+)?)[$#]\s*$/
    );
    if (promptMatch?.[1]) {
      return promptMatch[1];
    }
    break;
  }
  return null;
}

/**
 * Highlights plain text spans inside ANSI-encoded terminal output while preserving
 * all CSI/OSC/ESC sequences verbatim and automatically pausing in TUI alt-screen mode.
 */
export function applyAnsiHighlightsStateful(
  text: string,
  rules: HighlightRule[],
  initialAltScreen: boolean
): { output: string; altScreen: boolean } {
  if (!text) return { output: text, altScreen: initialAltScreen };
  const updatedAltScreen = scanAltScreenState(text, initialAltScreen);
  if (text.length > MAX_CHUNK_HIGHLIGHT_LEN) {
    return { output: text, altScreen: updatedAltScreen };
  }
  const compiled = compileRules(rules);
  if (compiled.length === 0) {
    return { output: text, altScreen: updatedAltScreen };
  }

  let altScreen = initialAltScreen;
  ANSI_ESCAPE_RE.lastIndex = 0;
  let out = "";
  let lastIdx = 0;
  let m: RegExpExecArray | null;

  while ((m = ANSI_ESCAPE_RE.exec(text)) !== null) {
    if (m.index > lastIdx) {
      const span = text.slice(lastIdx, m.index);
      out += altScreen ? span : highlightPlainSpan(span, compiled);
    }
    altScreen = updateAltScreenFromEscape(m[0], altScreen);
    out += m[0];
    lastIdx = m.index + m[0].length;
  }

  if (lastIdx < text.length) {
    const tailSpan = text.slice(lastIdx);
    out += altScreen ? tailSpan : highlightPlainSpan(tailSpan, compiled);
  }

  return { output: out, altScreen };
}

export function applyAnsiHighlights(text: string, rules: HighlightRule[]): string {
  return applyAnsiHighlightsStateful(text, rules, false).output;
}
