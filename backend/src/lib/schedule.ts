import { Cron } from 'croner';
import { getLogger } from './logger.js';
import { t } from './i18n.js';

const log = getLogger('jobs');

/*
 * Cron schedules for FSM's background jobs. A schedule is a cron expression: five fields
 * (minute hour day month weekday), or six with seconds first. Times are the server's
 * local time. Every job that runs on a schedule uses Scheduled; a job that ticks every
 * second (the restart countdowns) uses Every instead.
 */

/** Why a schedule can't be used, or null when it's fine. */
export function scheduleProblem(expr: string): string | null {
  try {
    const cron = new Cron(expr.trim(), { paused: true });
    const next = cron.nextRun();
    cron.stop();
    return next ? null : t('schedules.never_runs');
  } catch (err) {
    return (err as Error).message.replace(/^CronPattern: /, '');
  }
}

/** The next time a schedule runs, or null if it's invalid or never runs. */
export function nextRun(expr: string, after?: Date): Date | null {
  try {
    const cron = new Cron(expr.trim(), { paused: true });
    const next = cron.nextRun(after);
    cron.stop();
    return next;
  } catch {
    return null;
  }
}

/** The cron schedule closest to "every N seconds", for settings saved as an interval before schedules. */
export function scheduleFromSeconds(seconds: number): string {
  if (seconds < 60) return `*/${Math.max(1, Math.round(seconds))} * * * * *`;
  const m = Math.round(seconds / 60);
  if (m < 60) return m === 1 ? '* * * * *' : `*/${m} * * * *`;
  const h = Math.round(m / 60);
  if (h < 24) return h === 1 ? '0 * * * *' : `0 */${h} * * *`;
  return '0 0 * * *';
}

/**
 * Runs a job on a cron schedule. The schedule is read when it starts and on
 * `reschedule()` (call that after the setting changes); an invalid one falls back to
 * `fallback`. Runs never overlap, errors are logged and never thrown, and the timer
 * doesn't keep the process alive.
 */
export class Scheduled {
  private cron?: Cron;
  private first?: NodeJS.Timeout;
  private busy = false;

  constructor(
    private readonly name: string,
    private readonly schedule: () => string,
    private readonly run: () => unknown,
    private readonly options: {
      /** Used when the schedule from settings can't be used. */
      fallback: string;
      /** Also run once as soon as it starts (default true). */
      runNow?: boolean;
      /** Instead, run once this long after it starts. */
      firstAfterMs?: number;
    },
  ) {}

  get started(): boolean {
    return this.cron !== undefined;
  }

  /** The next scheduled run, if started. */
  get next(): Date | null {
    return this.cron?.nextRun() ?? null;
  }

  start(): void {
    if (this.cron) return;
    const { runNow = true, firstAfterMs } = this.options;
    if (firstAfterMs !== undefined) {
      this.first = setTimeout(() => void this.tick(), firstAfterMs);
      this.first.unref?.();
    } else if (runNow) void this.tick();
    this.plan();
  }

  /** Read the schedule again, as after it changes. */
  reschedule(): void {
    if (!this.cron) return;
    this.cron.stop();
    this.plan();
  }

  stop(): void {
    clearTimeout(this.first);
    this.first = undefined;
    this.cron?.stop();
    this.cron = undefined;
  }

  private plan(): void {
    let expr = this.schedule().trim();
    const problem = scheduleProblem(expr);
    if (problem) {
      log.warn(`${this.name}: schedule "${expr}" can't be used (${problem}); using "${this.options.fallback}"`);
      expr = this.options.fallback;
    }
    this.cron = new Cron(expr, { unref: true }, () => void this.tick());
  }

  private async tick(): Promise<void> {
    if (this.busy) return; // the last run is still going
    this.busy = true;
    try {
      await this.run();
    } catch (err) {
      log.warn(`${this.name} failed`, { error: err });
    } finally {
      this.busy = false;
    }
  }
}
