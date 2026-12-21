import { z } from 'zod';
import { kvJson, setKvJson, type DB } from '../db/index.js';
import { LANGUAGES, setLanguage, type Language } from '../lib/i18n.js';

/*
 * How FSM shows dates and times, and the language it speaks, for everyone who uses it (FSM
 * Settings → Language and dates). The browser applies the date and time ones; the language is used by
 * both sides, so errors and History match the page.
 */

export const displayPrefsSchema = z.object({
  /** 'auto' follows the browser's language. */
  clock: z.enum(['auto', '12', '24']),
  /** auto: the browser's; iso: 2026-12-07; dmy: 07/12/2026; mdy: 12/07/2026; long: Dec 7, 2026. */
  date: z.enum(['auto', 'iso', 'dmy', 'mdy', 'long']),
  /** Times in the last day as "10 min ago". */
  relative: z.boolean(),
  /** The language of every message, from the strings files in src/i18n; 'auto' follows each browser. */
  language: z.enum(['auto', ...Object.keys(LANGUAGES)] as ['auto', ...Language[]]).default('auto'),
});

export type DisplayPrefs = z.output<typeof displayPrefsSchema>;

export const DISPLAY_DEFAULTS: DisplayPrefs = { clock: 'auto', date: 'auto', relative: true, language: 'auto' };

const KEY = 'display-prefs';

export function displayPrefs(db: DB): DisplayPrefs {
  const prefs: DisplayPrefs = { ...DISPLAY_DEFAULTS, ...kvJson<Partial<DisplayPrefs>>(db, KEY, {}, displayPrefsSchema.partial()) };
  setLanguage(prefs.language);
  return prefs;
}

/** Save them; a client that predates the language setting keeps Browser default. */
export function setDisplayPrefs(db: DB, prefs: z.input<typeof displayPrefsSchema>): DisplayPrefs {
  setKvJson(db, KEY, { ...prefs, language: prefs.language ?? 'auto' });
  return displayPrefs(db);
}
