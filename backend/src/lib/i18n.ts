import { AsyncLocalStorage } from 'node:async_hooks';
import i18next from 'i18next';
import en from '../i18n/en.json' with { type: 'json' };

/*
 * Every sentence FSM's backend says to a person (errors, History lines) comes from a strings file
 * in src/i18n, one per language, through t(). The language is FSM's setting (FSM Settings →
 * Language and dates): one language for everyone, or Browser default, which answers each request
 * in its browser's language (Accept-Language) and speaks English where there's no request, such
 * as in-game chat. Add a language: a new src/i18n/<code>.json with the same keys, and its code in
 * LANGUAGES. Logs stay in English and don't go through here.
 */

/** The languages FSM has strings for, by code, with each one's own name for itself. */
export const LANGUAGES = { en: 'English' } as const;
export type Language = keyof typeof LANGUAGES;

const resources = { en: { translation: en } };

const i18n = i18next.createInstance();
void i18n.init({
  resources,
  lng: 'en',
  fallbackLng: 'en',
  initAsync: false,
  // Plain text, never HTML: nothing to escape.
  interpolation: { escapeValue: false },
  returnNull: false,
  // An empty string is a value ("no reason"), not a missing key.
  returnEmptyString: true,
});

/** FSM's setting: a language, or 'auto' for each browser's own. */
let setting: Language | 'auto' = 'auto';
/** The language the request being answered asked for, when it asked for one FSM has. */
const asked = new AsyncLocalStorage<Language>();

/** The language FSM speaks in from now on: a code from LANGUAGES, or 'auto'. */
export function setLanguage(lng: string): void {
  setting = lng === 'auto' || lng in LANGUAGES ? (lng as Language | 'auto') : 'en';
}

/** The best of FSM's languages for an Accept-Language header, or undefined. */
export function bestLanguage(header: string | undefined): Language | undefined {
  const wanted = (header ?? '').split(',')
    .map((part) => { const [tag, q] = part.trim().split(';q='); return { tag: tag.toLowerCase(), q: q ? Number(q) : 1 }; })
    .filter((w) => w.tag && w.q > 0).sort((a, b) => b.q - a.q);
  for (const { tag } of wanted) {
    const code = (tag in LANGUAGES ? tag : tag.split('-')[0]) as Language;
    if (code in LANGUAGES) return code;
  }
  return undefined;
}

/** Answer a request in the language its browser asks for (used when the setting is 'auto'). */
export function speakFor<T>(acceptLanguage: string | undefined, fn: () => T): T {
  const lng = bestLanguage(acceptLanguage);
  return lng ? asked.run(lng, fn) : fn();
}

/** The language to speak now. */
export function language(): Language {
  return setting === 'auto' ? asked.getStore() ?? 'en' : setting;
}

/**
 * A sentence not yet put into words: its key and values. Kept this way where it's stored (History)
 * or built from parts, so it's worded in FSM's language when it's shown.
 */
export interface Message {
  key: string;
  params?: Params;
}

/**
 * Values a message takes: a name or a count (`count` picks the plural form), another message
 * (worded too, such as "autosave #3" inside "Restored autosave #3"), or a list of them (joined).
 */
export type Param = string | number | null | undefined | Message | Param[];
export type Params = Record<string, Param>;

/** A message, for building one now and wording it later. */
export function msg(key: string, params?: Params): Message {
  return params ? { key, params } : { key };
}

function word(value: Param, lng: string): string | number | null | undefined {
  if (Array.isArray(value)) return value.map((v) => word(v, lng)).join(i18n.t('common.list_separator', { lng }) as string);
  if (value && typeof value === 'object') return t(value.key, value.params, lng);
  return value;
}

/** The sentence for `key`, in FSM's language, with `params` filled in. */
export function t(key: string, params: Params = {}, lng: string = language()): string {
  const values = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, word(v, lng)]));
  const text = i18n.t(key, { ...values, lng }) as string;
  // A value left empty (an optional reason at the end) leaves no stray space. Text without values,
  // such as a separator, is as written.
  return Object.keys(params).length ? text.trim() : text;
}

/**
 * Items joined by a message of their own, `{{first}}<separator>{{next}}`, so each language says
 * how a list reads ("Settings changed. Mods changed"). Empty when there are none.
 */
export function joined(items: Param[], key: string): Param {
  if (!items.length) return '';
  return items.slice(1).reduce<Param>((first, next) => msg(key, { first, next }), items[0]);
}

/** A message in words. */
export function say(m: Message, lng: string = language()): string {
  return t(m.key, m.params, lng);
}

/** Whether a key exists, for messages stored by key (History). */
export function hasKey(key: string): boolean {
  return i18n.exists(key, { lng: language() });
}
