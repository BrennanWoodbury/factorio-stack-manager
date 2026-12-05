import type { DB } from '../db/index.js';
import { AppError, ConflictError } from '../lib/errors.js';
import { currentActor } from '../lib/actor.js';
import { getLogger } from '../lib/logger.js';
import type { ServerRow } from '../db/models.js';
import type { RestartReason } from '../services/serverManager.js';
import { advanced } from '../services/advancedSettings.js';

const log = getLogger('restarts');
const SECOND = 1000;
/** Seconds left when players are told: when it starts, then at one minute and ten seconds. */
const marks = (countdown: number) => [countdown, ...[60, 10].filter((m) => m < countdown)];
/** "5 minutes", "1 minute" or "10 seconds". */
export function inWords(seconds: number): string {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? '' : 's'}`;
  const minutes = Math.round(seconds / 60);
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}
const KEEP_EVENTS = 200;
/** Marks a countdown someone started by hand: it runs whatever changed, and to the end. */
const BY_HAND = 'by-hand:';
const byHand = (r?: Row) => r?.state === 'counting' && r.change.startsWith(BY_HAND);

interface Row {
  server_id: string;
  state: 'counting' | 'canceled' | 'failed';
  change: string;
  at: number | null;
  /** The last mark players were told about, in seconds; 0 when none yet. */
  announced: number;
  delayed: number;
  error: string | null;
}

export interface RestartEvent {
  id: number;
  serverId: string;
  server: string;
  at: string;
  kind: 'countdown' | 'delayed' | 'canceled' | 'restarted' | 'failed' | 'warning';
  message: string;
}

export interface PendingRestart {
  reasons: string[];
  state: 'pending' | 'counting' | 'canceled' | 'failed' | 'restarting';
  at: string | null;
  error: string | null;
}

interface Manager {
  get(id: string): ServerRow;
  runningIds(): Promise<string[]>;
  restartReasons(id: string): RestartReason[];
  nextStartKey(id: string): string;
  restart(id: string): Promise<void>;
}

interface Presence {
  players(id: string): Promise<number>;
  announce(id: string, message: string): Promise<void>;
}

const SWITCH = { template: 'auto_restart_templates', settings: 'auto_restart', update: 'auto_restart_updates' } as const;

/**
 * Knows which running servers would start differently from how they are running, and
 * restarts the ones set to do that by themselves: at once when empty, or after a countdown
 * in chat. Countdowns are stored, so they go on after the manager restarts.
 */
export class RestartJob {
  private timer?: NodeJS.Timeout;
  private running = new Set<string>();
  private readonly busy = new Set<string>();
  private checking?: Promise<void>;
  private again = false;
  private ticks = 0;

  constructor(
    private readonly db: DB,
    private readonly manager: Manager,
    private readonly presence: Presence,
    private readonly now: () => number = Date.now,
  ) {}

  /** The countdown's length, in seconds. */
  private get countdown(): number {
    return advanced(this.db).restartCountdownMinutes * 60;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      // Countdowns need every second; looking for changes doesn't.
      if (this.ticks++ % 10 === 0) void this.check();
      else void this.countDown();
    }, SECOND);
    this.timer.unref();
    void this.check();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private row(id: string): Row | undefined {
    return this.db.prepare<Row>('SELECT * FROM server_restarts WHERE server_id = ?').get(id);
  }

  private save(id: string, r: Omit<Row, 'server_id'>): void {
    this.db
      .prepare(
        `INSERT INTO server_restarts (server_id, state, change, at, announced, delayed, error) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(server_id) DO UPDATE SET state = excluded.state, change = excluded.change, at = excluded.at,
           announced = excluded.announced, delayed = excluded.delayed, error = excluded.error`,
      )
      .run(id, r.state, r.change, r.at, r.announced, r.delayed, r.error);
  }

  private clear(id: string): void {
    this.db.prepare('DELETE FROM server_restarts WHERE server_id = ?').run(id);
  }

  private event(id: string, kind: RestartEvent['kind'], message: string): void {
    this.db.prepare('INSERT INTO restart_events (server_id, at, kind, message, actor) VALUES (?, ?, ?, ?, ?)')
      .run(id, new Date(this.now()).toISOString(), kind, message, currentActor());
    this.db.prepare('DELETE FROM restart_events WHERE id <= (SELECT MAX(id) FROM restart_events) - ?').run(KEEP_EVENTS);
  }

  /** What happened since an event the page has seen, or on one server. */
  events(opts: { after?: number; serverId?: string } = {}): RestartEvent[] {
    return this.db
      .prepare<RestartEvent>(
        `SELECT e.id, e.server_id AS serverId, s.name AS server, e.at, e.kind, e.message
         FROM restart_events e JOIN servers s ON s.id = e.server_id
         WHERE e.id > ? AND (? IS NULL OR e.server_id = ?) ORDER BY e.id DESC LIMIT 20`,
      )
      .all(opts.after ?? 0, opts.serverId ?? null, opts.serverId ?? null);
  }

  pending(): Record<string, PendingRestart> {
    const out: Record<string, PendingRestart> = {};
    const rows = new Map(this.db.prepare<Row>('SELECT * FROM server_restarts').all().map((r) => [r.server_id, r]));
    for (const id of new Set([...this.running, ...rows.keys()])) {
      let reasons: string[] = [];
      try {
        reasons = this.manager.restartReasons(id).map((r) => r.text);
      } catch {
        continue; // deleted meanwhile
      }
      const r = rows.get(id);
      // A server that failed to come back isn't running, but still needs to say why.
      if (r?.state !== 'failed' && !byHand(r) && (reasons.length === 0 || !this.running.has(id))) continue;
      if (byHand(r) && !this.running.has(id)) continue;
      out[id] = {
        reasons: reasons.length > 0 || !byHand(r) ? reasons : ['Started from the server page'],
        state: this.busy.has(id) ? 'restarting' : (r?.state ?? 'pending'),
        at: r?.state === 'counting' && r.at ? new Date(r.at).toISOString() : null,
        error: r?.error ?? null,
      };
    }
    return out;
  }

  /** Look for changes. Calls that come while one is running are served by one more. */
  check(): Promise<void> {
    if (this.checking) {
      this.again = true;
      return this.checking;
    }
    this.checking = (async () => {
      do {
        this.again = false;
        try {
          this.running = new Set(await this.manager.runningIds());
          for (const id of this.running) {
            try {
              await this.consider(id);
            } catch (err) {
              log.warn(`restart check for ${id}`, { error: err });
            }
          }
          for (const r of this.db.prepare<Row>("SELECT * FROM server_restarts WHERE state != 'failed'").all()) {
            if (!this.running.has(r.server_id) && !this.busy.has(r.server_id)) this.clear(r.server_id);
          }
        } catch (err) {
          log.warn('restart check', { error: err });
        }
      } while (this.again);
    })().finally(() => (this.checking = undefined));
    return this.checking;
  }

  private async consider(id: string): Promise<void> {
    if (this.busy.has(id)) return;
    const server = this.manager.get(id);
    if (server.lifecycle !== 'active') return;
    const reasons = this.manager.restartReasons(id);
    const r = this.row(id);
    if (byHand(r)) return this.countDown();
    if (reasons.length === 0) {
      if (r) this.clear(id);
      return;
    }
    const change = this.manager.nextStartKey(id);
    if (!reasons.some((x) => server[SWITCH[x.kind]] === 1)) {
      // Turned off during the countdown.
      if (r?.state === 'counting') this.clear(id);
      return;
    }
    if (r?.state === 'counting') {
      if (r.change !== change) this.save(id, { ...r, change });
      return this.countDown();
    }
    // Canceled or failed: leave it until something else changes.
    if (r && r.change === change) return;
    const count = await this.players(id);
    if (count === 0) return this.restart(id, change);
    this.save(id, { state: 'counting', change, at: this.now() + this.countdown * SECOND, announced: 0, delayed: 0, error: null });
    this.event(id, 'countdown', `Restarts in ${inWords(this.countdown)}. ${this.why(id)}`);
    await this.countDown();
  }

  /** Null when the game doesn't answer, which is treated as someone being online. */
  private async players(id: string): Promise<number | null> {
    try {
      return await this.presence.players(id);
    } catch {
      return null;
    }
  }

  private why(id: string): string {
    const why = this.manager.restartReasons(id).map((r) => r.text.replace(/\s+/g, ' ').trim()).join('. ');
    return why || (byHand(this.row(id)) ? 'Started from the server page.' : '');
  }

  private async tell(id: string, message: string): Promise<void> {
    try {
      // Chat shows one line, and reads [square brackets] as formatting.
      await this.presence.announce(id, message.replace(/[\r\n\t]+/g, ' ').replace(/[[\]]/g, '').slice(0, 240));
    } catch (err) {
      log.warn(`could not tell players on ${id}`, { error: err });
    }
  }

  private counting = false;
  async countDown(): Promise<void> {
    if (this.counting) return;
    this.counting = true;
    try {
      for (const r of this.db.prepare<Row>("SELECT * FROM server_restarts WHERE state = 'counting'").all()) {
        if (!this.busy.has(r.server_id) && this.running.has(r.server_id)) await this.step(r).catch((err) => log.warn(`countdown of ${r.server_id}`, { error: err }));
      }
    } finally {
      this.counting = false;
    }
  }

  private async step(r: Row): Promise<void> {
    const id = r.server_id;
    let left = Math.ceil((r.at! - this.now()) / SECOND);
    // The manager was off when players should have been told.
    const MARKS = marks(this.countdown);
    if (left <= 0 && r.announced !== MARKS[MARKS.length - 1]) {
      r = { ...r, at: this.now() + 60 * SECOND, announced: 0 };
      this.save(id, r);
      left = 60;
    }
    // Everyone left. A delay was asked for, or it was started by hand, so that one is kept.
    if (!r.delayed && !r.change.startsWith(BY_HAND) && left > 0 && left % 10 === 0 && (await this.players(id)) === 0) return this.restart(id, r.change, r);
    if (left <= 0) return this.restart(id, r.change, r);
    const mark = MARKS.filter((m) => left <= m).pop();
    if (mark === undefined || (r.announced !== 0 && r.announced <= mark)) return;
    this.save(id, { ...r, announced: mark });
    await this.tell(id, `Server restarts in ${inWords(mark)}. ${this.why(id)}`);
  }

  private async restart(id: string, change: string, counting?: Row): Promise<void> {
    if (this.busy.has(id)) return;
    // Someone may have canceled or delayed it while players were being counted.
    const latest = this.row(id);
    if (counting && (latest?.state !== 'counting' || latest.at !== counting.at)) return;
    const why = this.why(id);
    this.busy.add(id);
    try {
      await this.manager.restart(id);
      this.clear(id);
      this.event(id, 'restarted', why ? `Restarted. ${why}` : 'Restarted.');
    } catch (err) {
      // Something else is being done to it; this can wait.
      if (err instanceof AppError && err.code === 'SERVER_BUSY') {
        if (counting) this.save(id, { ...counting, at: this.now() + 30 * SECOND, announced: 10 });
        else throw err;
        return;
      }
      const message = (err as Error).message;
      this.save(id, { state: 'failed', change, at: null, announced: 0, delayed: 0, error: message });
      this.event(id, 'failed', `Restart failed: ${message}`);
      log.warn(`restart of ${id} failed`, { error: err });
    } finally {
      this.busy.delete(id);
    }
  }

  /** Restart without waiting. */
  async restartNow(id: string): Promise<void> {
    this.manager.get(id);
    if (this.busy.has(id)) return;
    if (this.running.has(id) && (await this.players(id)) !== 0) await this.tell(id, `Server restarts now. ${this.why(id)}`);
    await this.restart(id, this.manager.nextStartKey(id));
    const r = this.row(id);
    if (r?.state === 'failed') throw new AppError(r.error ?? 'The restart failed.', 409, 'RESTART_FAILED');
  }

  /** Restart every server that is waiting, one after another. Returns how many. */
  restartAll(): number {
    const ids = Object.entries(this.pending()).filter(([, p]) => p.state !== 'restarting').map(([id]) => id);
    void (async () => {
      for (const id of ids) await this.restartNow(id).catch((err) => log.warn(`restart of ${id}`, { error: err }));
    })();
    return ids.length;
  }

  private requireCounting(id: string): Row {
    const r = this.row(id);
    if (r?.state !== 'counting' || this.busy.has(id)) throw new ConflictError('This server has no restart counting down.');
    return r;
  }

  /** The same countdown as an automatic restart, started by hand. */
  async startCountdown(id: string): Promise<void> {
    this.manager.get(id);
    this.running = new Set(await this.manager.runningIds());
    if (!this.running.has(id)) throw new ConflictError('The server is not running.');
    if (this.busy.has(id) || this.row(id)?.state === 'counting') throw new ConflictError('A restart is already on its way.');
    this.save(id, { state: 'counting', change: BY_HAND + this.manager.nextStartKey(id), at: this.now() + this.countdown * SECOND, announced: 0, delayed: 0, error: null });
    this.event(id, 'countdown', `Restarts in ${inWords(this.countdown)}. ${this.why(id)}`);
    await this.countDown();
  }

  async delay(id: string): Promise<void> {
    const r = this.requireCounting(id);
    const delay = advanced(this.db).restartDelayMinutes * 60;
    this.save(id, { ...r, at: r.at! + delay * SECOND, announced: 0, delayed: 1 });
    this.event(id, 'delayed', `Restart delayed by ${inWords(delay)}.`);
    await this.tell(id, `The restart was delayed by ${inWords(delay)}.`);
  }

  async cancel(id: string): Promise<void> {
    const r = this.requireCounting(id);
    this.save(id, { ...r, state: 'canceled', at: null, announced: 0, delayed: 0 });
    this.event(id, 'canceled', 'Automatic restart canceled.');
    await this.tell(id, 'The restart was canceled.');
  }
}
