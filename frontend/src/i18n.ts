import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './i18n/en.json';

/*
 * Every word FSM shows comes from a strings file in src/i18n, one per language, through `t` from
 * here; a sentence with markup or values inside is one <Trans i18nKey="…"> from react-i18next, so
 * it stays whole for a translator. Keys are grouped by where they show (saves.*, servers.*,
 * common.*). Changing the language draws the app again (App.tsx), so plain `t` calls follow it. A count picks the plural: `t('saves.show_older', { count })`
 * with `show_older_one` and `show_older_other` in the file. The backend has its own file for errors
 * and History (backend/src/i18n), in the same language: FSM Settings → Language and dates.
 *
 * Add a language: src/i18n/<code>.json here and in the backend, with the same keys, and the code
 * in both LANGUAGES lists.
 */

export const LANGUAGES = { en: 'English' } as const;

void i18n.use(initReactI18next).init({
  resources: { en: { translation: en } },
  lng: 'en',
  fallbackLng: 'en',
  initAsync: false,
  // React escapes what it shows.
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
  returnEmptyString: true,
});

/** The first of the browser's languages FSM has, or English. */
export function browserLanguage(): string {
  for (const tag of navigator.languages ?? [navigator.language]) {
    const lower = tag.toLowerCase();
    if (lower in LANGUAGES) return lower;
    if (lower.split('-')[0] in LANGUAGES) return lower.split('-')[0];
  }
  return 'en';
}

/** Speak this language from now on (FSM's setting): a code, or 'auto' for the browser's own. English when there's no file for it. */
export function setLanguage(lng: string | undefined): void {
  const next = !lng || lng === 'auto' ? browserLanguage() : lng in LANGUAGES ? lng : 'en';
  if (i18n.language !== next) void i18n.changeLanguage(next);
  document.documentElement.lang = next;
}

/** For code outside components: the text for `key` in FSM's language. */
export function t(key: string, params?: Record<string, unknown>): string {
  return String(i18n.t(key, params as never));
}

export default i18n;
