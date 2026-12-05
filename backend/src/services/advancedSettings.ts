import { kvGet, kvSet, type DB } from '../db/index.js';
import { ValidationError } from '../lib/errors.js';

const KV = 'advanced_settings_json';

/** FSM's timings and limits that were once fixed in the code. Whole numbers, each with its limits; 0 or 1 for a switch. */
export const ADVANCED = {
  updateCheckMinutes: { default: 30, min: 5, max: 1440 },
  playTimeMinutes: { default: 10, min: 1, max: 120 },
  restartCountdownMinutes: { default: 5, min: 1, max: 60 },
  restartDelayMinutes: { default: 15, min: 1, max: 240 },
  testRunMinutes: { default: 10, min: 1, max: 120 },
  previewIdleMinutes: { default: 10, min: 1, max: 240 },
  previewsAtOnce: { default: 3, min: 1, max: 10 },
  /** 1: world previews redraw by themselves as settings change. 0: only when asked. */
  autoPreviews: { default: 1, min: 0, max: 1 },
  modDownloadsAtOnce: { default: 3, min: 1, max: 10 },
  modDownloadAttempts: { default: 3, min: 1, max: 10 },
} as const;

export type AdvancedKey = keyof typeof ADVANCED;
export type AdvancedSettings = Record<AdvancedKey, number>;

export const ADVANCED_DEFAULTS = Object.fromEntries(
  Object.entries(ADVANCED).map(([k, d]) => [k, d.default]),
) as AdvancedSettings;

let db: DB | undefined;

/** The database advanced settings are read from. Until set, as in most tests, the defaults apply. */
export function useAdvancedSettingsDb(to: DB | undefined): void {
  db = to;
}

/** The current advanced settings, with the default for anything not set or out of range. */
export function advanced(from: DB | undefined = db): AdvancedSettings {
  const out = { ...ADVANCED_DEFAULTS };
  const raw = from ? kvGet(from, KV) : undefined;
  if (!raw) return out;
  try {
    const saved = JSON.parse(raw) as Record<string, unknown>;
    for (const [k, d] of Object.entries(ADVANCED) as [AdvancedKey, (typeof ADVANCED)[AdvancedKey]][]) {
      const v = saved[k];
      if (Number.isInteger(v) && (v as number) >= d.min && (v as number) <= d.max) out[k] = v as number;
    }
  } catch {
    /* a damaged value falls back to the defaults */
  }
  return out;
}

/** Save advanced settings. Leaving one out keeps its current value. */
export function setAdvanced(to: DB, patch: Partial<Record<string, unknown>>): AdvancedSettings {
  const next = advanced(to);
  for (const [k, v] of Object.entries(patch)) {
    const d = ADVANCED[k as AdvancedKey];
    if (!d) throw new ValidationError(`Unknown setting "${k}"`);
    if (!Number.isInteger(v) || (v as number) < d.min || (v as number) > d.max) {
      throw new ValidationError(`${k} must be a whole number from ${d.min} to ${d.max}.`);
    }
    next[k as AdvancedKey] = v as number;
  }
  kvSet(to, KV, JSON.stringify(next));
  return next;
}
