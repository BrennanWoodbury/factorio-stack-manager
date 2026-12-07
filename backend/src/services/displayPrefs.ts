import { z } from 'zod';
import { kvJson, setKvJson, type DB } from '../db/index.js';

/*
 * How FSM shows dates and times, for everyone who uses it (FSM Settings → Dates and times). The
 * browser applies them; FSM only keeps them.
 */

export const displayPrefsSchema = z.object({
  /** 'auto' follows the browser's language. */
  clock: z.enum(['auto', '12', '24']),
  /** auto: the browser's; iso: 2026-12-07; dmy: 07/12/2026; mdy: 12/07/2026; long: Dec 7, 2026. */
  date: z.enum(['auto', 'iso', 'dmy', 'mdy', 'long']),
  /** Times in the last day as "10 min ago". */
  relative: z.boolean(),
});

export type DisplayPrefs = z.infer<typeof displayPrefsSchema>;

export const DISPLAY_DEFAULTS: DisplayPrefs = { clock: 'auto', date: 'auto', relative: true };

const KEY = 'display-prefs';

export function displayPrefs(db: DB): DisplayPrefs {
  return { ...DISPLAY_DEFAULTS, ...kvJson<Partial<DisplayPrefs>>(db, KEY, {}, displayPrefsSchema.partial()) };
}

export function setDisplayPrefs(db: DB, prefs: DisplayPrefs): DisplayPrefs {
  setKvJson(db, KEY, prefs);
  return displayPrefs(db);
}
