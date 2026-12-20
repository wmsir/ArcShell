import enPkg from "../i18n/locales/en.json";
import zhCnPkg from "../i18n/locales/zh-CN.json";

export type LocaleId =
  | "en"
  | "zh-CN"
  | "zh-TW"
  | "de"
  | "ja"
  | "hi"
  | "fr"
  | "ru"
  | "it"
  | "pt"
  | "ko"
  | "es"
  | "tr"
  | "id"
  | "nl"
  | "ar"
  | "vi";

export interface LocaleMeta {
  readonly code: LocaleId;
  readonly nativeName: string;
  readonly bcp47: string;
  readonly rtl?: boolean;
}

export const SUPPORTED_LOCALES: readonly LocaleMeta[] = [
  { code: "en", nativeName: "English", bcp47: "en" },
  { code: "zh-CN", nativeName: "简体中文", bcp47: "zh-CN" },
  { code: "zh-TW", nativeName: "繁體中文", bcp47: "zh-TW" },
  { code: "de", nativeName: "Deutsch", bcp47: "de" },
  { code: "ja", nativeName: "日本語", bcp47: "ja" },
  { code: "hi", nativeName: "हिन्दी", bcp47: "hi" },
  { code: "fr", nativeName: "Français", bcp47: "fr" },
  { code: "ru", nativeName: "Русский", bcp47: "ru" },
  { code: "it", nativeName: "Italiano", bcp47: "it" },
  { code: "pt", nativeName: "Português", bcp47: "pt" },
  { code: "ko", nativeName: "한국어", bcp47: "ko" },
  { code: "es", nativeName: "Español", bcp47: "es" },
  { code: "tr", nativeName: "Türkçe", bcp47: "tr" },
  { code: "id", nativeName: "Bahasa Indonesia", bcp47: "id" },
  { code: "nl", nativeName: "Nederlands", bcp47: "nl" },
  { code: "ar", nativeName: "العربية", bcp47: "ar", rtl: true },
  { code: "vi", nativeName: "Tiếng Việt", bcp47: "vi" },
] as const;

export const FALLBACK_LOCALE: LocaleId = "en";

interface LocalePack {
  messages: Record<string, string>;
  phrases: Record<string, string>;
}

const LOCALE_LOADERS: Partial<Record<LocaleId, () => Promise<{ default: LocalePack }>>> = {
  "zh-TW": () => import("../i18n/locales/zh-TW.json"),
  de: () => import("../i18n/locales/de.json"),
  ja: () => import("../i18n/locales/ja.json"),
  hi: () => import("../i18n/locales/hi.json"),
  fr: () => import("../i18n/locales/fr.json"),
  ru: () => import("../i18n/locales/ru.json"),
  it: () => import("../i18n/locales/it.json"),
  pt: () => import("../i18n/locales/pt.json"),
  ko: () => import("../i18n/locales/ko.json"),
  es: () => import("../i18n/locales/es.json"),
  tr: () => import("../i18n/locales/tr.json"),
  id: () => import("../i18n/locales/id.json"),
  nl: () => import("../i18n/locales/nl.json"),
  ar: () => import("../i18n/locales/ar.json"),
  vi: () => import("../i18n/locales/vi.json"),
};

type LoadedPacksMap = Partial<Record<LocaleId, LocalePack>> & {
  en: LocalePack;
  "zh-CN": LocalePack;
};

const globalI18nHolder = globalThis as { __ARCSHELL_I18N_PACKS__?: LoadedPacksMap };
const PACKS: LoadedPacksMap =
  globalI18nHolder.__ARCSHELL_I18N_PACKS__ ??
  (globalI18nHolder.__ARCSHELL_I18N_PACKS__ = {
    en: enPkg,
    "zh-CN": zhCnPkg,
  });

export const MESSAGES: Partial<Record<LocaleId, Record<string, string>>> & {
  en: Record<string, string>;
  "zh-CN": Record<string, string>;
} = {
  en: enPkg.messages,
  "zh-CN": zhCnPkg.messages,
};

const inflightPackLoads = new Map<LocaleId, Promise<LocalePack>>();
const packListeners = new Set<() => void>();
let localePackVersion = 0;

export function isLocaleLoaded(locale: LocaleId): boolean {
  return Boolean(PACKS[locale]);
}

export function getLocalePackVersion(): number {
  return localePackVersion;
}

export function subscribeLocaleLoaded(listener: () => void): () => void {
  packListeners.add(listener);
  return () => {
    packListeners.delete(listener);
  };
}

export async function loadLocalePack(raw?: string | null): Promise<LocaleId> {
  const loc = normalizeLocale(raw);
  if (PACKS[loc]) return loc;
  const loader = LOCALE_LOADERS[loc];
  if (!loader) return loc;
  let pending = inflightPackLoads.get(loc);
  if (!pending) {
    pending = loader()
      .then((mod) => {
        const pack = mod.default;
        PACKS[loc] = pack;
        MESSAGES[loc] = pack.messages;
        localePackVersion += 1;
        packListeners.forEach((fn) => fn());
        return pack;
      })
      .finally(() => {
        inflightPackLoads.delete(loc);
      });
    inflightPackLoads.set(loc, pending);
  }
  await pending;
  return loc;
}

export const ensureLocaleLoaded = loadLocalePack;

export type MessageKey = keyof typeof enPkg.messages;

const VALID_CODES = new Set<string>(SUPPORTED_LOCALES.map((l) => l.code));
let hostInitialLocale: LocaleId | null = null;
let currentActiveLocale: LocaleId | null = null;

export function setActiveLocale(locale: LocaleId): void {
  currentActiveLocale = locale;
}

export function getActiveLocale(): LocaleId {
  return currentActiveLocale ?? detectSystemLocale();
}

export function isRtlLocale(locale: LocaleId): boolean {
  return locale === "ar";
}

export function getLocaleMeta(locale: LocaleId): LocaleMeta {
  return SUPPORTED_LOCALES.find((l) => l.code === locale) ?? SUPPORTED_LOCALES[0];
}

export function matchLocaleTag(raw?: string | null): LocaleId | null {
  if (!raw) return null;
  const clean = raw.trim().replace(/_/g, "-");
  if (!clean) return null;
  if (VALID_CODES.has(clean)) return clean as LocaleId;
  const lower = clean.toLowerCase();
  if (
    lower === "zh-tw" ||
    lower.startsWith("zh-tw-") ||
    lower.startsWith("zh-hk") ||
    lower.startsWith("zh-mo") ||
    lower.includes("hant")
  ) {
    return "zh-TW";
  }
  if (
    lower === "zh" ||
    lower === "zh-cn" ||
    lower.startsWith("zh-cn-") ||
    lower.startsWith("zh-sg") ||
    lower.includes("hans")
  ) {
    return "zh-CN";
  }
  const primary = lower.split("-")[0];
  switch (primary) {
    case "zh":
      return "zh-CN";
    case "en":
      return "en";
    case "de":
      return "de";
    case "ja":
      return "ja";
    case "hi":
      return "hi";
    case "fr":
      return "fr";
    case "ru":
      return "ru";
    case "it":
      return "it";
    case "pt":
      return "pt";
    case "ko":
      return "ko";
    case "es":
      return "es";
    case "tr":
      return "tr";
    case "id":
    case "in":
      return "id";
    case "nl":
      return "nl";
    case "ar":
      return "ar";
    case "vi":
      return "vi";
    default:
      return null;
  }
}

export function setHostInitialLocale(raw?: string | null): void {
  hostInitialLocale = matchLocaleTag(raw);
}

export function detectSystemLocale(): LocaleId {
  if (hostInitialLocale) return hostInitialLocale;
  if (typeof navigator !== "undefined") {
    const list: string[] = [];
    if (Array.isArray(navigator.languages)) list.push(...navigator.languages);
    if (navigator.language) list.push(navigator.language);
    for (const item of list) {
      const matched = matchLocaleTag(item);
      if (matched) return matched;
    }
  }
  return FALLBACK_LOCALE;
}

export function normalizeLocale(raw?: string | null): LocaleId {
  const clean = (raw || "").trim();
  if (!clean || clean.toLowerCase() === "auto" || clean.toLowerCase() === "system") {
    return detectSystemLocale();
  }
  return matchLocaleTag(clean) ?? FALLBACK_LOCALE;
}

export function translate(
  key: MessageKey,
  locale?: string | null,
  params?: Record<string, string | number>
): string {
  const loc = normalizeLocale(locale);
  const template = PACKS[loc]?.messages[key] ?? MESSAGES[loc]?.[key] ?? PACKS.en.messages[key] ?? key;
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_.]+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match
  );
}

export function getPhrasesForLocale(locale: LocaleId): Record<string, string> {
  return PACKS[locale]?.phrases ?? PACKS.en.phrases;
}

export function formatLocaleDate(
  input: Date | number | string,
  locale?: string | null,
  options?: Intl.DateTimeFormatOptions
): string {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return "—";
  const bcp47 = getLocaleMeta(normalizeLocale(locale)).bcp47;
  try {
    return new Intl.DateTimeFormat(
      bcp47,
      options ?? { year: "numeric", month: "short", day: "numeric" }
    ).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

export function formatLocaleDateTime(input: Date | number | string, locale?: string | null): string {
  return formatLocaleDate(input, locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatLocaleNumber(
  value: number,
  locale?: string | null,
  options?: Intl.NumberFormatOptions
): string {
  if (!Number.isFinite(value)) return "0";
  const bcp47 = getLocaleMeta(normalizeLocale(locale)).bcp47;
  try {
    return new Intl.NumberFormat(bcp47, options).format(value);
  } catch {
    return String(value);
  }
}

export function formatLocaleCurrency(
  amount: number,
  currency = "CNY",
  locale?: string | null
): string {
  if (!Number.isFinite(amount)) return "—";
  const bcp47 = getLocaleMeta(normalizeLocale(locale)).bcp47;
  try {
    return new Intl.NumberFormat(bcp47, {
      style: "currency",
      currency,
      maximumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount}`;
  }
}

export function formatLocaleBytes(bytes: number, locale?: string | null): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${formatLocaleNumber(Math.round(bytes), locale)} B`;
  if (bytes < 1024 * 1024) {
    return `${formatLocaleNumber(bytes / 1024, locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${formatLocaleNumber(bytes / (1024 * 1024), locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MB`;
  }
  return `${formatLocaleNumber(bytes / (1024 * 1024 * 1024), locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} GB`;
}
