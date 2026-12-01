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
  /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-9;?]*[ -/]*[@-~]|[PX^_][^\x1b]*\x1b\\|[@-Z\\-_])/g;

/**
 * Highlights plain text spans inside ANSI-encoded terminal output while preserving
 * all CSI/OSC/ESC sequences verbatim.
 */
export function applyAnsiHighlights(text: string, rules: HighlightRule[]): string {
  if (!text || text.length > MAX_CHUNK_HIGHLIGHT_LEN) return text;
  const compiled = compileRules(rules);
  if (compiled.length === 0) return text;

  ANSI_ESCAPE_RE.lastIndex = 0;
  let out = "";
  let lastIdx = 0;
  let m: RegExpExecArray | null;

  while ((m = ANSI_ESCAPE_RE.exec(text)) !== null) {
    if (m.index > lastIdx) {
      out += highlightPlainSpan(text.slice(lastIdx, m.index), compiled);
    }
    out += m[0];
    lastIdx = m.index + m[0].length;
  }

  if (lastIdx < text.length) {
    out += highlightPlainSpan(text.slice(lastIdx), compiled);
  }

  return out;
}
