/**
 * ArcShell — Lossless DOM & Attribute Translation Bridge
 *
 * Translates UI chrome text nodes and `title` / `placeholder` / `aria-label` / `alt` attributes
 * instantaneously across all 17 canonical locales while strictly skipping xterm.js terminal output,
 * code editors, monospaced command logs, and user content areas.
 */

export interface CompiledArcPattern {
  readonly re: RegExp;
  readonly groups: readonly number[];
  readonly out: string;
}

export interface CompiledArcDict {
  readonly exact: Map<string, string>;
  readonly patterns: readonly CompiledArcPattern[];
}

const HAN_RE = /[\u3400-\u9fff]/;
const ATTRS = ["title", "placeholder", "aria-label", "alt"] as const;

const SKIP_SELECTOR = [
  "[data-i18n-skip]",
  "[contenteditable='true']",
  "[contenteditable='']",
  ".xterm",
  ".xterm-screen",
  ".xterm-rows",
  ".xterm-viewport",
  ".font-mono-code",
  "textarea",
  "pre",
  "code",
  "svg",
  "script",
  "style",
].join(",");

const textOriginals = new WeakMap<Text, { orig: string; shown: string }>();
const attrOriginals = new WeakMap<Element, Map<string, { orig: string; shown: string }>>();

let activeLangCode = "zh-CN";
let activeDict: CompiledArcDict | null = null;
let fallbackDict: CompiledArcDict | null = null;
let observer: MutationObserver | null = null;
let dialogsPatched = false;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function compileArcPhrases(raw: Record<string, string>): CompiledArcDict {
  const exact = new Map<string, string>();
  const patterns: CompiledArcPattern[] = [];

  for (const [src, translated] of Object.entries(raw)) {
    if (!translated) continue;
    if (!/\{\d+\}/.test(src)) {
      exact.set(src, translated);
      continue;
    }
    const groups: number[] = [];
    const regexBody = src
      .split(/(\{\d+\})/)
      .map((part) => {
        const m = part.match(/^\{(\d+)\}$/);
        if (m) {
          groups.push(Number(m[1]));
          return "([\\s\\S]*?)";
        }
        return escapeRegex(part);
      })
      .join("");
    patterns.push({
      re: new RegExp(`^${regexBody}$`),
      groups,
      out: translated,
    });
  }

  patterns.sort((a, b) => b.re.source.length - a.re.source.length);
  return { exact, patterns };
}

function lookupCompiled(
  dict: CompiledArcDict | null,
  fallback: CompiledArcDict | null,
  core: string,
  depth = 0
): string | null {
  if (!dict) return null;
  const hit = dict.exact.get(core);
  if (hit !== undefined) return hit;
  if (depth > 1) return null;
  for (const pat of dict.patterns) {
    const m = core.match(pat.re);
    if (!m) continue;
    return pat.out.replace(/\{(\d+)\}/g, (_match, nStr: string) => {
      const idx = pat.groups.indexOf(Number(nStr));
      const captured = idx >= 0 ? (m[idx + 1] ?? "") : "";
      if (HAN_RE.test(captured)) {
        const sub = lookupWithFallback(dict, fallback, captured.trim(), depth + 1);
        if (sub !== null) return sub;
      }
      return captured;
    });
  }
  return null;
}

function lookupWithFallback(
  primary: CompiledArcDict | null,
  fallback: CompiledArcDict | null,
  core: string,
  depth = 0
): string | null {
  const p = lookupCompiled(primary, fallback, core, depth);
  if (p !== null) return p;
  if (fallback && fallback !== primary) {
    return lookupCompiled(fallback, null, core, depth);
  }
  return null;
}

export function translatePhraseWithCompiled(
  text: string,
  primary: CompiledArcDict | null,
  fallback: CompiledArcDict | null
): string {
  if (!text || !HAN_RE.test(text) || (!primary && !fallback)) return text;
  const lead = text.match(/^\s*/)?.[0] ?? "";
  const trail = text.match(/\s*$/)?.[0] ?? "";
  const core = text.trim();
  if (!core || core.length > 260) return text;
  const normalized = core.replace(/\s+/g, " ");
  const hit =
    lookupWithFallback(primary, fallback, core) ??
    (normalized !== core ? lookupWithFallback(primary, fallback, normalized) : null);
  return hit === null ? text : lead + hit + trail;
}

function isSkippedElement(el: Element | null): boolean {
  return !el || Boolean(el.closest(SKIP_SELECTOR));
}

function processTextNode(node: Text): void {
  if (!node.isConnected) return;
  const rec = textOriginals.get(node);
  const data = node.data;
  if (rec && data === rec.shown) return;
  if (activeLangCode === "zh-CN") {
    if (rec) textOriginals.delete(node);
    return;
  }
  if (!HAN_RE.test(data) || isSkippedElement(node.parentElement)) return;
  const shown = translatePhraseWithCompiled(data, activeDict, fallbackDict);
  if (shown === data) return;
  textOriginals.set(node, { orig: data, shown });
  node.data = shown;
}

function processElementAttrs(el: Element): void {
  if (activeLangCode === "zh-CN") return;
  const isField = el.tagName === "TEXTAREA" || el.tagName === "INPUT";
  const host = isField ? el.parentElement : el;
  if (host && isSkippedElement(host)) return;
  for (const attr of ATTRS) {
    const val = el.getAttribute(attr);
    if (!val) continue;
    let map = attrOriginals.get(el);
    const rec = map?.get(attr);
    if (rec && val === rec.shown) continue;
    if (!HAN_RE.test(val)) continue;
    const shown = translatePhraseWithCompiled(val, activeDict, fallbackDict);
    if (shown === val) continue;
    if (!map) {
      map = new Map();
      attrOriginals.set(el, map);
    }
    map.set(attr, { orig: val, shown });
    el.setAttribute(attr, shown);
  }
}

function walkDom(root: Node): void {
  if (!root.isConnected || typeof document === "undefined") return;
  if (root.nodeType === Node.TEXT_NODE) {
    processTextNode(root as Text);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
  if (root.nodeType === Node.ELEMENT_NODE) {
    const el = root as Element;
    processElementAttrs(el);
    if (el.matches?.(SKIP_SELECTOR) && el.tagName !== "TEXTAREA") return;
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element;
        processElementAttrs(el);
        return el.matches(SKIP_SELECTOR) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let next: Node | null;
  while ((next = walker.nextNode())) {
    processTextNode(next as Text);
  }
}

function restoreOriginals(root: Node): void {
  if (typeof document === "undefined") return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let node: Node | null = root;
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const txt = node as Text;
      const rec = textOriginals.get(txt);
      if (rec && txt.data === rec.shown) txt.data = rec.orig;
      textOriginals.delete(txt);
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      const map = attrOriginals.get(el);
      map?.forEach((rec, attr) => {
        if (el.getAttribute(attr) === rec.shown) el.setAttribute(attr, rec.orig);
      });
      attrOriginals.delete(el);
    }
    node = walker.nextNode();
  }
}

function patchDialogs(): void {
  if (dialogsPatched || typeof window === "undefined") return;
  dialogsPatched = true;
  if (typeof window.confirm === "function") {
    const nativeConfirm = window.confirm.bind(window);
    window.confirm = (msg?: string) =>
      nativeConfirm(
        msg === undefined || activeLangCode === "zh-CN"
          ? msg
          : translatePhraseWithCompiled(String(msg), activeDict, fallbackDict)
      );
  }
  if (typeof window.alert === "function") {
    const nativeAlert = window.alert.bind(window);
    window.alert = (msg?: unknown) =>
      nativeAlert(
        msg === undefined || activeLangCode === "zh-CN"
          ? msg
          : translatePhraseWithCompiled(String(msg), activeDict, fallbackDict)
      );
  }
}

const XTERM_ROOT_SELECTOR = ".xterm, .xterm-screen, .xterm-rows, .xterm-viewport";
const pendingTextNodes = new Set<Text>();
const pendingAttrEls = new Set<Element>();
const pendingAddedRoots = new Set<Node>();
let pendingFlushTimer: number | null = null;

function isInsideXtermRoot(node: Node | null): boolean {
  if (!node) return false;
  const el =
    node.nodeType === Node.ELEMENT_NODE
      ? (node as Element)
      : node.parentElement;
  if (!el) return false;
  if (el.matches?.(XTERM_ROOT_SELECTOR)) return true;
  return Boolean(el.closest?.(".xterm"));
}

function clearPendingMutations(): void {
  if (pendingFlushTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(pendingFlushTimer);
  }
  pendingFlushTimer = null;
  pendingTextNodes.clear();
  pendingAttrEls.clear();
  pendingAddedRoots.clear();
}

function flushPendingMutations(): void {
  pendingFlushTimer = null;
  if (activeLangCode === "zh-CN" || !activeDict) {
    pendingTextNodes.clear();
    pendingAttrEls.clear();
    pendingAddedRoots.clear();
    return;
  }
  const roots = Array.from(pendingAddedRoots);
  const attrs = Array.from(pendingAttrEls);
  const texts = Array.from(pendingTextNodes);
  pendingAddedRoots.clear();
  pendingAttrEls.clear();
  pendingTextNodes.clear();

  for (const n of roots) {
    if (n.isConnected && !isInsideXtermRoot(n)) {
      walkDom(n);
    }
  }
  for (const el of attrs) {
    if (el.isConnected && !isInsideXtermRoot(el)) {
      processElementAttrs(el);
    }
  }
  for (const txt of texts) {
    if (txt.isConnected && !isInsideXtermRoot(txt)) {
      processTextNode(txt);
    }
  }
}

export function initArcDomObserver(): void {
  if (observer || typeof document === "undefined" || typeof MutationObserver === "undefined") return;
  patchDialogs();
  const attach = () => {
    if (observer || !document.body) return;
    observer = new MutationObserver((records) => {
      if (activeLangCode === "zh-CN" || !activeDict) return;
      let enqueued = false;
      for (const rec of records) {
        if (isInsideXtermRoot(rec.target)) continue;
        if (rec.type === "characterData") {
          pendingTextNodes.add(rec.target as Text);
          enqueued = true;
        } else if (rec.type === "attributes" && rec.target.nodeType === Node.ELEMENT_NODE) {
          pendingAttrEls.add(rec.target as Element);
          enqueued = true;
        } else if (rec.type === "childList") {
          rec.addedNodes.forEach((n) => {
            if (!isInsideXtermRoot(n)) {
              pendingAddedRoots.add(n);
              enqueued = true;
            }
          });
        }
      }
      if (enqueued && pendingFlushTimer === null && typeof window !== "undefined") {
        pendingFlushTimer = window.setTimeout(flushPendingMutations, 32);
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...ATTRS],
    });
    if (activeLangCode !== "zh-CN" && activeDict) {
      walkDom(document.body);
    }
  };
  if (document.body) attach();
  else document.addEventListener("DOMContentLoaded", attach, { once: true });
}

export function applyArcDomTranslation(
  code: string,
  primary: CompiledArcDict | null,
  fallback: CompiledArcDict | null
): void {
  clearPendingMutations();
  activeLangCode = code;
  activeDict = primary;
  fallbackDict = fallback;
  if (typeof document === "undefined" || !document.body) return;
  restoreOriginals(document.body);
  if (code !== "zh-CN" && primary) {
    walkDom(document.body);
  }
}
