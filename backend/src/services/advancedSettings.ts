import { kvGet, kvJson, kvSet, setKvJson, type DB } from '../db/index.js';
import { ValidationError } from '../lib/errors.js';
import { scheduleFromSeconds, scheduleProblem } from '../lib/schedule.js';
import { t } from '../lib/i18n.js';
import { getLogger } from '../lib/logger.js';
import { DEFAULT_IMAGE_REPO, imageRepoProblem, repoOf } from './imageRepo.js';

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
/** The Factorio image repository servers run, such as `factoriotools/factorio` (services/imageRepo.ts). */
export const IMAGE_REPO = 'factorioImageRepo';
export type AdvancedSettings = Record<AdvancedKey, number> & Record<ScheduleKey, string> & { [IMAGE_REPO]: string };

/** The processor FSM runs on, as Node names it: 'arm64' in the arm64 image. */
let arch: string = process.arch;

/** Each setting's limits and its default on this machine. */
export function advancedLimits(): Record<AdvancedKey, { default: number; min: number; max: number }> {
  // Factorio runs through x86 emulation on arm64, such as a Raspberry Pi, so drawing previews is slow and heavy.
  return { ...ADVANCED, autoPreviews: { ...ADVANCED.autoPreviews, default: arch === 'arm64' ? 0 : 1 } };
}

export function advancedDefaults(): AdvancedSettings {
  return {
    ...Object.fromEntries([...Object.entries(advancedLimits()), ...Object.entries(SCHEDULES)].map(([k, d]) => [k, d.default])),
    [IMAGE_REPO]: DEFAULT_IMAGE_REPO,
  } as AdvancedSettings;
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
  const repo = saved[IMAGE_REPO];
  if (typeof repo === 'string' && !imageRepoProblem(repo)) out[IMAGE_REPO] = repo;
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
    if (k === IMAGE_REPO) {
      const repo = typeof v === 'string' ? v.trim() : '';
      const problem = imageRepoProblem(repo);
      if (problem) throw new ValidationError(problem);
      changes[k] = repo;
      continue;
    }
    const d = ADVANCED[k as AdvancedKey];
    if (!d) throw new ValidationError(t('settings.errors.unknown', { key: k }));
    if (!Number.isInteger(v) || (v as number) < d.min || (v as number) > d.max) {
      throw new ValidationError(t('settings.errors.range', { key: k, min: d.min, max: d.max }));
    }
    changes[k] = v;
  }
  // Images of a repository left behind stay Factorio's, so the clean-up removes them once unused.
  const was = advanced(to)[IMAGE_REPO];
  if (typeof changes[IMAGE_REPO] === 'string' && changes[IMAGE_REPO] !== was) {
    setKvJson(to, PAST_REPOS, [...new Set([...pastImageRepos(to), was])]);
  }
  // Only what was changed is stored, so the rest follow their defaults. Older settings (such as
  // the intervals schedules replaced) are kept, so a rollback still has them.
  kvSet(to, KV, JSON.stringify({ ...readSaved(to), ...changes }));
  return advanced(to);
}

/** The Factorio image repository servers run, from FSM Settings → Advanced. */
export const imageRepo = (from: DB | undefined = db): string => advanced(from)[IMAGE_REPO];

const PAST_REPOS = 'factorio_image_repos_before';

/** Repositories servers ran from before the current one, whose images the clean-up still looks after. */
export const pastImageRepos = (from: DB | undefined = db): string[] =>
  from ? kvJson<string[]>(from, PAST_REPOS, []).filter((r) => typeof r === 'string') : [];

const SEEDED = 'factorio_image_repo_seeded';
const NOTED = 'factorio_image_env_noted';

/**
 * FACTORIO_IMAGE is read once: the first time this version starts, its repository becomes
 * the setting, unless one was already saved. After that only FSM Settings → Advanced counts,
 * and a FACTORIO_IMAGE that says otherwise is mentioned in the log, once for each difference.
 * Returns whether it was mentioned.
 */
export function seedImageRepo(to: DB, envImage: string): boolean {
  const fromEnv = repoOf(envImage);
  if (!kvGet(to, SEEDED)) {
    if (readSaved(to)[IMAGE_REPO] === undefined && !imageRepoProblem(fromEnv)) {
      kvSet(to, KV, JSON.stringify({ ...readSaved(to), [IMAGE_REPO]: fromEnv }));
    }
    kvSet(to, SEEDED, new Date().toISOString());
    return false;
  }
  const repo = imageRepo(to);
  // Once for each pair, so a FACTORIO_IMAGE left as it was doesn't repeat it at every start.
  const pair = `${fromEnv} ${repo}`;
  if (fromEnv === repo || kvGet(to, NOTED) === pair) return false;
  getLogger('settings').info(
    `FACTORIO_IMAGE (${fromEnv}) is only read on the first start; servers use ${repo}, set in FSM Settings → Advanced → Factorio image repository`,
  );
  kvSet(to, NOTED, pair);
  return true;
}
