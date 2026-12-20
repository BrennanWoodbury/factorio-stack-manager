import { getLogger } from './logger.js';

const log = getLogger('jobs');

/**
 * Runs something again and again: every background job uses this for its timer. The
 * wait is read each time (`delayMs`), so a changed setting applies from the next run, and
 * `reschedule()` starts the current wait over (after a setting changes). Errors from a run
 * are logged, never thrown. Timers don't keep the process alive.
 */
export class Every {
  private timer?: NodeJS.Timeout;
  private first?: NodeJS.Timeout;

  constructor(
    private readonly name: string,
    /** How long to wait before the next run. */
    private readonly delayMs: () => number,
    private readonly run: () => unknown,
    private readonly options: {
      /** Run once as soon as it starts (default true). */
      runNow?: boolean;
      /** Instead, run once this long after it starts, then on the usual wait. */
      firstAfterMs?: number;
    } = {},
  ) {}

  get started(): boolean {
    return this.timer !== undefined;
  }

  start(): void {
    if (this.timer) return;
    const { runNow = true, firstAfterMs } = this.options;
    if (firstAfterMs !== undefined) {
      this.first = setTimeout(() => this.tick(), firstAfterMs);
      this.first.unref?.();
    } else if (runNow) this.tick();
    this.schedule();
  }

  /** Wait the current interval again, as after it changes. */
  reschedule(): void {
    if (this.timer) this.schedule();
  }

  stop(): void {
    clearTimeout(this.first);
    clearTimeout(this.timer);
    this.first = this.timer = undefined;
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.tick();
      this.schedule();
    }, Math.max(0, this.delayMs()));
    this.timer.unref?.();
  }

  private tick(): void {
    try {
      void Promise.resolve(this.run()).catch((err) => log.warn(`${this.name} failed`, { error: err }));
    } catch (err) {
      log.warn(`${this.name} failed`, { error: err });
    }
  }
}
