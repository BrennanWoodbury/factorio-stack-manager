import type { DB } from '../db/index.js';
import { AppError, NotFoundError, ValidationError } from '../lib/errors.js';
import { getLogger } from '../lib/logger.js';

const log = getLogger('server-updates');
const MINUTE = 60_000;
const WAIT = 5 * MINUTE;

export interface ServerUpdateConfig {
  enabled: boolean;
  time: string;
  timeZone: string;
  players: 'wait' | 'warn' | 'skip';
}

export interface ServerUpdateSchedule extends ServerUpdateConfig {
  nextCheck: string | null;
  lastResult: string | null;
}

const defaults: ServerUpdateConfig = { enabled: false, time: '04:00', timeZone: 'UTC', players: 'wait' };

interface UpdateManager {
  checkImageUpdate(id: string, signal: AbortSignal): Promise<{ image: string; available: boolean; currentId: string | null; targetId: string; running: boolean }>;
  applyImageUpdate(id: string, targetId: string, beforeStop?: (running: boolean) => Promise<void>): Promise<unknown>;
}

interface Presence {
  image(id: string): string;
  status(id: string): Promise<{ running: boolean; exists: boolean; imageId?: string }>;
  players(id: string): Promise<number>;
  announce(id: string, message: string): Promise<void>;
}

interface Row {
  server_id: string;
  enabled: number;
  time: string;
  time_zone: string;
  players: ServerUpdateConfig['players'];
  next_check: number | null;
  phase: 'daily' | 'wait' | 'warn-one' | 'warn-apply';
  target_id: string | null;
  image_ref: string | null;
  wait_notified: number;
  last_result: string | null;
}

function validate(config: ServerUpdateConfig): void {
  if (!config || typeof config.enabled !== 'boolean' || typeof config.time !== 'string' ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(config.time) ||
      !['wait', 'warn', 'skip'].includes(config.players)) {
    throw new ValidationError('Supply an enabled flag, a 24-hour time (HH:mm), and a player policy.');
  }
  try {
    if (!config.timeZone || typeof config.timeZone !== 'string' || /^[+-]/.test(config.timeZone)) throw new Error();
    new Intl.DateTimeFormat('en', { timeZone: config.timeZone });
  } catch {
    throw new ValidationError('Choose a valid IANA time zone.');
  }
}

/** Scan real minutes so gaps vanish and a repeated local minute fires once per date.
 * This only runs when scheduling a new day, never on ordinary timer ticks. */
function nextWindow(time: string, timeZone: string, now: number): number {
  const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });
  const calendar = new Intl.DateTimeFormat('en-GB', { dateStyle: 'short', timeZone });
  let previousDate: string | undefined;
  // Include the previous local day to recognize the second half of a DST fold,
  // even if the manager starts or settings change between the two occurrences.
  for (let at = Math.floor(now / MINUTE) * MINUTE - 25 * 60 * MINUTE; ; at += MINUTE) {
    if (clock.format(at) !== time) continue;
    const date = calendar.format(at);
    if (at > now && date !== previousDate) return at;
    previousDate = date;
  }
}

/** Signals that player policy has already scheduled the next action from a stop guard. */
class DeferredUpdate extends Error {}

export class ServerUpdateJob {
  private timer?: NodeJS.Timeout;
  private readonly active = new Map<string, { controller: AbortController; done: Promise<void> }>();

  constructor(private readonly db: DB, private readonly manager: UpdateManager, private readonly presence: Presence) {}

  get(id: string): ServerUpdateSchedule {
    if (!this.db.prepare("SELECT 1 FROM servers WHERE id = ? AND lifecycle = 'active'").get(id)) {
      throw new NotFoundError('Server');
    }
    const row = this.db.prepare<Row>('SELECT * FROM server_update_schedules WHERE server_id = ?').get(id);
    if (!row) return { ...defaults, nextCheck: null, lastResult: null };
    return {
      enabled: !!row.enabled, time: row.time, timeZone: row.time_zone, players: row.players,
      nextCheck: row.next_check === null ? null : new Date(row.next_check).toISOString(),
      lastResult: row.last_result,
    };
  }

  configure(id: string, config: ServerUpdateConfig): ServerUpdateSchedule {
    const current = this.get(id);
    validate(config);
    if (current.enabled === config.enabled && current.time === config.time &&
        current.timeZone === config.timeZone && current.players === config.players) return current;
    this.active.get(id)?.controller.abort();
    this.db.prepare(`
      INSERT INTO server_update_schedules (server_id, enabled, time, time_zone, players, next_check)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(server_id) DO UPDATE SET enabled = excluded.enabled, time = excluded.time,
        time_zone = excluded.time_zone, players = excluded.players, next_check = excluded.next_check,
        phase = 'daily', target_id = NULL, image_ref = NULL, wait_notified = 0, last_result = NULL
    `).run(id, Number(config.enabled), config.time, config.timeZone, config.players,
      config.enabled ? nextWindow(config.time, config.timeZone, Date.now()) : null);
    return this.get(id);
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 10_000);
    this.tick();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    for (const { controller } of this.active.values()) controller.abort();
    await Promise.all(Array.from(this.active.values(), (work) => work.done));
  }

  private due(now: number): Row[] {
    return this.db.prepare<Row>('SELECT * FROM server_update_schedules WHERE enabled = 1 AND next_check <= ?').all(now);
  }

  private tick(): void {
    const now = Date.now();
    for (const row of this.due(now)) {
      if (this.active.has(row.server_id)) continue;
      // Only an update discovered during its window may survive that window.
      if (row.phase === 'daily' && now - row.next_check! >= MINUTE) {
        this.finish(row, 'Scheduled check missed while the manager was offline.');
        continue;
      }
      const controller = new AbortController();
      const done = this.run(row, controller.signal)
        .catch((err: unknown) => {
          if (controller.signal.aborted || err instanceof DeferredUpdate) return;
          const message = err instanceof Error ? err.message : String(err);
          log.warn(`Update check for ${row.server_id}: ${message}`);
          this.finish(row, `Update failed: ${message}`);
        })
        .finally(() => this.active.delete(row.server_id));
      this.active.set(row.server_id, { controller, done });
    }
  }

  private save(row: Row, phase: Row['phase'], at: number, result: string, target: string | null, notified = false): void {
    this.db.prepare(`UPDATE server_update_schedules SET phase = ?, next_check = ?, last_result = ?,
      target_id = ?, image_ref = ?, wait_notified = ? WHERE server_id = ?
    `).run(phase, at, result, target, target === null ? null : row.image_ref, Number(notified), row.server_id);
  }

  private finish(row: Row, result: string): void {
    this.save(row, 'daily', nextWindow(row.time, row.time_zone, Date.now()), result, null);
  }

  private async run(row: Row, signal: AbortSignal): Promise<void> {
    const id = row.server_id;
    let target = row.target_id;
    let running: boolean;
    // A tag can change independently of the maintenance settings, including
    // while the manager is offline or waiting on Docker or RCON.
    const requireSelectedImage = () => {
      signal.throwIfAborted();
      if (this.presence.image(id) !== row.image_ref) {
        this.finish(row, 'The configured image changed. Waiting for the next scheduled check.');
        throw new DeferredUpdate();
      }
    };
    if (row.phase === 'daily') {
      const update = await this.manager.checkImageUpdate(id, signal);
      row.image_ref = update.image;
      requireSelectedImage();
      if (!update.available) {
        this.finish(row, update.currentId === null ? 'Image ready for the first start.' : 'Already up to date.');
        return;
      }
      target = update.targetId;
      running = update.running;
    } else {
      requireSelectedImage();
      try {
        const status = await this.presence.status(id);
        signal.throwIfAborted();
        if (!status.exists || status.imageId === target) {
          this.finish(row, status.exists ? 'Already up to date.' : 'The pending container was removed.');
          return;
        }
        running = status.running;
      } catch (err) {
        signal.throwIfAborted();
        if (row.phase !== 'wait') throw err;
        this.save(row, 'wait', Date.now() + WAIT, 'Server status unavailable. Checking again in 5 minutes.',
          target, !!row.wait_notified);
        return;
      }
      requireSelectedImage();
    }
    if (!target) throw new Error('Missing update image ID');

    const onTime = () => Date.now() - row.next_check! < MINUTE;
    if (running && row.phase === 'warn-one' && onTime()) {
      await this.presence.announce(id, 'Server update: restarting in 1 minute.');
      signal.throwIfAborted();
      this.save(row, 'warn-apply', Date.now() + MINUTE, 'Restart announced for 1 minute from now.', target);
      return;
    }
    // A stale final warning after extended downtime no longer gives a meaningful
    // restart time. Send a fresh countdown if players are still connected.
    const requireSafeStop = async (isRunning: boolean) => {
      requireSelectedImage();
      if (!isRunning || (row.phase === 'warn-apply' && onTime())) return;
      const count = await this.playerCount(id);
      requireSelectedImage();
      if (count === 0) return;
      await this.defer(row, target, count, signal);
      throw new DeferredUpdate();
    };

    await requireSafeStop(running);
    signal.throwIfAborted();
    try {
      await this.manager.applyImageUpdate(id, target, requireSafeStop);
    } catch (err) {
      signal.throwIfAborted();
      if (row.players !== 'wait' || !(err instanceof AppError) || err.code !== 'SERVER_BUSY') throw err;
      this.save(row, 'wait', Date.now() + WAIT, 'Server busy. Checking again in 5 minutes.', target, !!row.wait_notified);
      return;
    }
    signal.throwIfAborted();
    this.finish(row, 'Update applied.');
  }

  private async playerCount(id: string): Promise<number | null> {
    try {
      const count = await this.presence.players(id);
      return Number.isSafeInteger(count) && count >= 0 ? count : null;
    } catch {
      return null;
    }
  }

  private async defer(row: Row, target: string, count: number | null, signal: AbortSignal): Promise<void> {
    const id = row.server_id;
    const reason = count === null ? 'Player count unavailable.' : 'Players are connected.';
    if (row.players === 'skip') {
      this.finish(row, `${reason} Skipped this update window.`);
      return;
    }
    if (row.players === 'warn') {
      await this.presence.announce(id, 'Server update: restarting in 5 minutes.');
      signal.throwIfAborted();
      this.save(row, 'warn-one', Date.now() + 4 * MINUTE, 'Restart announced for 5 minutes from now.', target);
      return;
    }
    const shouldNotify = !row.wait_notified && count !== null;
    const next = Date.now() + WAIT;
    const result = `${reason} Checking again in 5 minutes.`;
    // Record the pending image and claim its one notice before RCON. If the
    // manager exits after Factorio accepts the message, its successor won't
    // announce the same update again. A known delivery failure can be retried.
    this.save(row, 'wait', next, result, target, !!row.wait_notified || shouldNotify);
    if (shouldNotify) {
      try {
        await this.presence.announce(id, 'Server update pending. The server will restart when all players have left.');
      } catch (err) {
        signal.throwIfAborted();
        log.warn(`Could not announce pending update for ${id}: ${err}`);
        this.save(row, 'wait', next, result, target, false);
      }
    }
  }
}
