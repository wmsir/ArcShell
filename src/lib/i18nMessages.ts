import enPkg from "../i18n/locales/en.json";
import zhCnPkg from "../i18n/locales/zh-CN.json";
import zhTwPkg from "../i18n/locales/zh-TW.json";
import dePkg from "../i18n/locales/de.json";
import jaPkg from "../i18n/locales/ja.json";
import hiPkg from "../i18n/locales/hi.json";
import frPkg from "../i18n/locales/fr.json";
import ruPkg from "../i18n/locales/ru.json";
import itPkg from "../i18n/locales/it.json";
import ptPkg from "../i18n/locales/pt.json";
import koPkg from "../i18n/locales/ko.json";
import esPkg from "../i18n/locales/es.json";
import trPkg from "../i18n/locales/tr.json";
import idPkg from "../i18n/locales/id.json";
import nlPkg from "../i18n/locales/nl.json";
import arPkg from "../i18n/locales/ar.json";
import viPkg from "../i18n/locales/vi.json";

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

const PACKS: Record<LocaleId, LocalePack> = {
  en: enPkg,
  "zh-CN": zhCnPkg,
  "zh-TW": zhTwPkg,
  de: dePkg,
  ja: jaPkg,
  hi: hiPkg,
  fr: frPkg,
  ru: ruPkg,
  it: itPkg,
  pt: ptPkg,
  ko: koPkg,
  es: esPkg,
  tr: trPkg,
  id: idPkg,
  nl: nlPkg,
  ar: arPkg,
  vi: viPkg,
};

export const MESSAGES: Record<LocaleId, Record<string, string>> = {
  en: enPkg.messages,
  "zh-CN": zhCnPkg.messages,
  "zh-TW": zhTwPkg.messages,
  de: dePkg.messages,
  ja: jaPkg.messages,
  hi: hiPkg.messages,
  fr: frPkg.messages,
  ru: ruPkg.messages,
  it: itPkg.messages,
  pt: ptPkg.messages,
  ko: koPkg.messages,
  es: esPkg.messages,
  tr: trPkg.messages,
  id: idPkg.messages,
  nl: nlPkg.messages,
  ar: arPkg.messages,
  vi: viPkg.messages,
};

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
  const template = MESSAGES[loc]?.[key] ?? MESSAGES.en[key] ?? key;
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
