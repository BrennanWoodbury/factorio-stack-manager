import { kvGet, kvSet, type DB } from '../db/index.js';
import { ValidationError } from '../lib/errors.js';
import { scheduleFromSeconds, scheduleProblem } from '../lib/schedule.js';
import { t } from '../lib/i18n.js';

const KV = 'advanced_settings_json';

/** FSM's timings and limits that were once fixed in the code. Whole numbers, each with its limits; 0 or 1 for a switch. */
export const ADVANCED = {
  restartCountdownMinutes: { default: 5, min: 1, max: 60 },
  restartDelayMinutes: { default: 15, min: 1, max: 240 },
  testRunMinutes: { default: 10, min: 1, max: 120 },
  previewIdleMinutes: { default: 10, min: 1, max: 240 },
  previewsAtOnce: { default: 3, min: 1, max: 10 },
  /** 1: world previews redraw by themselves as settings change. 0: only when asked, the default on arm64 (advancedLimits). */
  autoPreviews: { default: 1, min: 0, max: 1 },
  modDownloadsAtOnce: { default: 3, min: 1, max: 10 },
  modDownloadAttempts: { default: 3, min: 1, max: 10 },
  /**
   * Archived autosaves kept for each timeline of a server's saves, newest first, besides pinned
   * ones and those a branch starts from. At least 5, so a timeline always has a few to go back to.
   */
  autosavesKeptPerTree: { default: 48, min: 5, max: 1000 },
  /** 1: send the anonymous usage ping (jobs/telemetry.ts). TELEMETRY_ENABLED=false turns it off whatever this says. */
  telemetry: { default: 1, min: 0, max: 1 },
} as const;

/**
 * When the background jobs run, as cron schedules (lib/schedule.ts). `was` is the
 * interval setting a schedule replaced: until a schedule is saved, it's made from that.
 */
export const SCHEDULES = {
  updateCheckSchedule: { default: '*/30 * * * *', was: 'updateCheckMinutes' },
  templateUpdateSchedule: { default: '*/30 * * * *', was: 'updateCheckMinutes' },
  playTimeSchedule: { default: '*/10 * * * *', was: 'playTimeMinutes' },
  bookmarksSchedule: { default: '15 * * * *', was: null },
} as const;

export type AdvancedKey = keyof typeof ADVANCED;
export type ScheduleKey = keyof typeof SCHEDULES;
export type AdvancedSettings = Record<AdvancedKey, number> & Record<ScheduleKey, string>;

/** The processor FSM runs on, as Node names it: 'arm64' in the arm64 image. */
let arch: string = process.arch;

/** Each setting's limits and its default on this machine. */
export function advancedLimits(): Record<AdvancedKey, { default: number; min: number; max: number }> {
  // Factorio runs through x86 emulation on arm64, such as a Raspberry Pi, so drawing previews is slow and heavy.
  return { ...ADVANCED, autoPreviews: { ...ADVANCED.autoPreviews, default: arch === 'arm64' ? 0 : 1 } };
}

export function advancedDefaults(): AdvancedSettings {
  return Object.fromEntries([...Object.entries(advancedLimits()), ...Object.entries(SCHEDULES)].map(([k, d]) => [k, d.default])) as AdvancedSettings;
}

/** The defaults of the schedules, for the settings page. */
export const SCHEDULE_DEFAULTS = Object.fromEntries(Object.entries(SCHEDULES).map(([k, d]) => [k, d.default])) as Record<ScheduleKey, string>;

function readSaved(from: DB | undefined): Record<string, unknown> {
  const raw = from ? kvGet(from, KV) : undefined;
  if (!raw) return {};
  try {
    const saved = JSON.parse(raw) as unknown;
    return saved && typeof saved === 'object' ? (saved as Record<string, unknown>) : {};
  } catch {
    return {}; // a damaged value falls back to the defaults
  }
}

let db: DB | undefined;

/** The database advanced settings are read from. Until set, as in most tests, the defaults apply. Tests can pass another processor. */
export function useAdvancedSettingsDb(to: DB | undefined, on: string = process.arch): void {
  db = to;
  arch = on;
}

/** The current advanced settings, with the default for anything not set or out of range. */
export function advanced(from: DB | undefined = db): AdvancedSettings {
  const out = advancedDefaults();
  const saved = readSaved(from);
  for (const [k, d] of Object.entries(ADVANCED) as [AdvancedKey, (typeof ADVANCED)[AdvancedKey]][]) {
    const v = saved[k];
    if (Number.isInteger(v) && (v as number) >= d.min && (v as number) <= d.max) out[k] = v as number;
  }
  for (const [k, d] of Object.entries(SCHEDULES) as [ScheduleKey, (typeof SCHEDULES)[ScheduleKey]][]) {
    const v = saved[k];
    const was = d.was ? saved[d.was] : undefined;
    if (typeof v === 'string' && !scheduleProblem(v)) out[k] = v.trim();
    else if (Number.isInteger(was) && (was as number) > 0) out[k] = scheduleFromSeconds((was as number) * 60);
  }
  return out;
}

/** Save advanced settings. Leaving one out keeps its current value. */
export function setAdvanced(to: DB, patch: Partial<Record<string, unknown>>): AdvancedSettings {
  const changes: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (k in SCHEDULES) {
      const problem = typeof v === 'string' ? scheduleProblem(v) : t('schedules.must_be_cron');
      if (problem) throw new ValidationError(t('settings.errors.problem', { key: k, problem }));
      changes[k] = (v as string).trim();
      continue;
    }
    const d = ADVANCED[k as AdvancedKey];
    if (!d) throw new ValidationError(t('settings.errors.unknown', { key: k }));
    if (!Number.isInteger(v) || (v as number) < d.min || (v as number) > d.max) {
      throw new ValidationError(t('settings.errors.range', { key: k, min: d.min, max: d.max }));
    }
    changes[k] = v;
  }
  // Only what was changed is stored, so the rest follow their defaults. Older settings (such as
  // the intervals schedules replaced) are kept, so a rollback still has them.
  kvSet(to, KV, JSON.stringify({ ...readSaved(to), ...changes }));
  return advanced(to);
}
