import { Cron } from 'croner';
import { t } from './i18n';

/*
 * Cron schedules, as the backend runs them (backend/src/lib/schedule.ts): five fields
 * (minute hour day month weekday), or six with seconds first, in the server's time.
 */

/** Why a schedule can't be used, or null when it's fine. */
export function scheduleProblem(expr: string): string | null {
  if (!expr.trim()) return t('schedule.enter_a_schedule');
  try {
    const cron = new Cron(expr.trim(), { paused: true });
    const next = cron.nextRun();
    cron.stop();
    return next ? null : t('schedule.it_never_runs');
  } catch (err) {
    return (err as Error).message.replace(/^CronPattern: /, '');
  }
}

/** The next few times a schedule runs. */
export function nextRuns(expr: string, count = 1): Date[] {
  try {
    const cron = new Cron(expr.trim(), { paused: true });
    const runs = cron.nextRuns(count);
    cron.stop();
    return runs;
  } catch {
    return [];
  }
}
