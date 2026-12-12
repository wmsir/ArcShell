import { useAppStore } from "../store/useAppStore";
import { normalizeLocale, translate, type LocaleId, type MessageKey } from "./i18nMessages";

export { MESSAGES, normalizeLocale, translate, type LocaleId, type MessageKey } from "./i18nMessages";

export function useI18n() {
  const locale: LocaleId = normalizeLocale(useAppStore((s) => s.settings.locale));
  const t = (key: MessageKey): string => translate(key, locale);
  return { locale, t };
}
