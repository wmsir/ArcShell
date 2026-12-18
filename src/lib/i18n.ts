import { useAppStore } from "../store/useAppStore";
import {
  applyArcDomTranslation,
  compileArcPhrases,
  initArcDomObserver,
  type CompiledArcDict,
} from "../i18n/domBridge";
import {
  getLocaleMeta,
  getPhrasesForLocale,
  isRtlLocale,
  normalizeLocale,
  setActiveLocale,
  setHostInitialLocale,
  translate,
  type LocaleId,
  type MessageKey,
} from "./i18nMessages";

export {
  FALLBACK_LOCALE,
  MESSAGES,
  SUPPORTED_LOCALES,
  detectSystemLocale,
  formatLocaleBytes,
  formatLocaleCurrency,
  formatLocaleDate,
  formatLocaleDateTime,
  formatLocaleNumber,
  getActiveLocale,
  getLocaleMeta,
  isRtlLocale,
  matchLocaleTag,
  normalizeLocale,
  setActiveLocale,
  setHostInitialLocale,
  translate,
  type LocaleId,
  type LocaleMeta,
  type MessageKey,
} from "./i18nMessages";

const compiledCache = new Map<LocaleId, CompiledArcDict>();

function getCompiled(loc: LocaleId): CompiledArcDict {
  let cached = compiledCache.get(loc);
  if (!cached) {
    cached = compileArcPhrases(getPhrasesForLocale(loc));
    compiledCache.set(loc, cached);
  }
  return cached;
}

export function applyArcShellLocale(rawLocale?: string | null): LocaleId {
  initArcDomObserver();
  const loc = normalizeLocale(rawLocale);
  setActiveLocale(loc);
  if (typeof document !== "undefined" && document.documentElement) {
    const meta = getLocaleMeta(loc);
    document.documentElement.lang = meta.bcp47;
    document.documentElement.dir = isRtlLocale(loc) ? "rtl" : "ltr";
    document.documentElement.dataset.locale = loc;
  }
  if (loc === "zh-CN") {
    applyArcDomTranslation("zh-CN", null, null);
  } else {
    const primary = getCompiled(loc);
    const enFallback = loc === "en" ? primary : getCompiled("en");
    applyArcDomTranslation(loc, primary, enFallback);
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
  const locale: LocaleId = normalizeLocale(useAppStore((s) => s.settings.locale));
  const t = (key: MessageKey, params?: Record<string, string | number>): string =>
    translate(key, locale, params);
  return { locale, t };
}
