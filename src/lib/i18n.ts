import { useSyncExternalStore } from "react";
import { useAppStore } from "../store/useAppStore";
import {
  applyArcDomTranslation,
  compileArcPhrases,
  initArcDomObserver,
  type CompiledArcDict,
} from "../i18n/domBridge";
import {
  getActiveLocale,
  getLocaleMeta,
  getLocalePackVersion,
  getPhrasesForLocale,
  isLocaleLoaded,
  isRtlLocale,
  loadLocalePack,
  normalizeLocale,
  setActiveLocale,
  setHostInitialLocale,
  subscribeLocaleLoaded,
  translate,
  type LocaleId,
  type MessageKey,
} from "./i18nMessages";

export {
  FALLBACK_LOCALE,
  MESSAGES,
  SUPPORTED_LOCALES,
  detectSystemLocale,
  ensureLocaleLoaded,
  formatLocaleBytes,
  formatLocaleCurrency,
  formatLocaleDate,
  formatLocaleDateTime,
  formatLocaleNumber,
  getActiveLocale,
  getLocaleMeta,
  getLocalePackVersion,
  isLocaleLoaded,
  isRtlLocale,
  loadLocalePack,
  matchLocaleTag,
  normalizeLocale,
  setActiveLocale,
  setHostInitialLocale,
  subscribeLocaleLoaded,
  translate,
  type LocaleId,
  type LocaleMeta,
  type MessageKey,
} from "./i18nMessages";

const LOCALE_CACHE_KEY = "arcshell.locale";
const compiledCache = new Map<LocaleId, CompiledArcDict>();

function getCompiled(loc: LocaleId): CompiledArcDict {
  let cached = compiledCache.get(loc);
  if (!cached) {
    cached = compileArcPhrases(getPhrasesForLocale(loc));
    compiledCache.set(loc, cached);
  }
  return cached;
}

function applyLoadedDomLocale(loc: LocaleId): void {
  if (loc === "zh-CN") {
    applyArcDomTranslation("zh-CN", null, null);
    return;
  }
  const primary = getCompiled(loc);
  const enFallback = loc === "en" ? primary : getCompiled("en");
  applyArcDomTranslation(loc, primary, enFallback);
}

export function readCachedLocalePreference(): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(LOCALE_CACHE_KEY) : null;
  } catch {
    return null;
  }
}

export function applyArcShellLocale(rawLocale?: string | null): LocaleId {
  initArcDomObserver();
  const loc = normalizeLocale(rawLocale);
  setActiveLocale(loc);
  try {
    if (typeof localStorage !== "undefined") {
      const trimmed = (rawLocale || "").trim();
      if (trimmed) {
        localStorage.setItem(LOCALE_CACHE_KEY, trimmed);
      } else {
        localStorage.removeItem(LOCALE_CACHE_KEY);
      }
    }
  } catch {
    // ignore storage quota errors
  }
  if (typeof document !== "undefined" && document.documentElement) {
    const meta = getLocaleMeta(loc);
    document.documentElement.lang = meta.bcp47;
    document.documentElement.dir = isRtlLocale(loc) ? "rtl" : "ltr";
    document.documentElement.dataset.locale = loc;
  }
  if (loc === "zh-CN" || isLocaleLoaded(loc)) {
    applyLoadedDomLocale(loc);
  } else {
    const enFallback = getCompiled("en");
    applyArcDomTranslation(loc, enFallback, enFallback);
    void loadLocalePack(loc)
      .then(() => {
        compiledCache.delete(loc);
        if (getActiveLocale() === loc) {
          applyLoadedDomLocale(loc);
        }
      })
      .catch(() => {});
  }
  return loc;
}

export function initArcShellHostLocale(hostRaw?: string | null, savedPref?: string | null): LocaleId {
  if (hostRaw) {
    setHostInitialLocale(hostRaw);
  }
  return applyArcShellLocale(savedPref);
}

export function useI18n() {
  useSyncExternalStore(subscribeLocaleLoaded, getLocalePackVersion, getLocalePackVersion);
  const locale: LocaleId = normalizeLocale(useAppStore((s) => s.settings.locale));
  const t = (key: MessageKey, params?: Record<string, string | number>): string =>
    translate(key, locale, params);
  return { locale, t };
}
