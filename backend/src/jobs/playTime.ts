import fs from 'node:fs';
import { advanced } from '../services/advancedSettings.js';
import type { DB } from '../db/index.js';
import { kvGet, kvSet } from '../db/index.js';
import type { ServerRow } from '../db/models.js';
import { getLogger } from '../lib/logger.js';

const log = getLogger('playtime');

/** A server's in-game time as last read, when, and the save it was playing. */
export interface PlayTime {
  seconds: number;
  at: string;
  save?: string;
}

/** A save is written within one 10-minute read of the time it shows; later than this, it's another world. */
const SAVED_WITHIN_MS = 15 * 60_000;

/**
 * Whether a reading still describes the server's world. A restored, uploaded or newly made
 * save has another name or a newer file, so it doesn't, until the next read.
 */
export function playTimeFits(time: PlayTime, world: { name: string; file: string } | null): boolean {
  if (!time.save) return true;
  if (!world || world.name !== time.save) return false;
  let changed: number;
  try {
    changed = fs.statSync(world.file).mtimeMs;
  } catch {
    return false;
  }
  return changed <= Date.parse(time.at) + SAVED_WITHIN_MS;
}

const UNIT: Record<string, number> = { day: 86_400, hour: 3_600, minute: 60, second: 1 };

/** Seconds from Factorio's `/time` reply, such as "1 day, 3 hours, 5 minutes and 7 seconds". Null if it isn't one. */
export function parseFactorioTime(text: string): number | null {
  const parts = [...text.matchAll(/(\d+)\s*(day|hour|minute|second)s?/gi)];
  if (parts.length === 0) return null;
  return parts.reduce((sum, [, n, unit]) => sum + Number(n) * UNIT[unit.toLowerCase()], 0);
}

const key = (id: string) => `playtime:${id}`;

export function getPlayTime(db: DB, serverId: string): PlayTime | null {
  const raw = kvGet(db, key(serverId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as PlayTime;
  } catch {
    return null;
  }
}

/**
 * Asks each running server how long its map has been played (Factorio's `/time`, which
 * doesn't disable achievements) on an interval (Advanced settings, 10 minutes by default), and keeps the answer, so a stopped
 * server still shows its last one.
 */
export class PlayTimeJob {
  private timer?: NodeJS.Timeout;
  private first?: NodeJS.Timeout;

  constructor(
    private readonly db: DB,
    private readonly deps: {
      servers: () => ServerRow[];
      running: (id: string) => Promise<boolean>;
      time: (server: ServerRow) => Promise<string>;
      world: (id: string) => { name: string; file: string } | null;
    },
  ) {}

  start(): void {
    if (this.timer) return;
    // Once soon after startup, so cards don't wait ten minutes.
    this.first = setTimeout(() => void this.run(), 60_000);
    this.schedule();
    log.info('scheduler started');
  }

  /** Wait the current interval again, as after it changes. */
  reschedule(): void {
    if (this.timer) this.schedule();
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.run();
      this.schedule();
    }, advanced(this.db).playTimeMinutes * 60_000);
  }

  stop(): void {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearTimeout(this.timer);
    this.first = this.timer = undefined;
  }

  async run(): Promise<void> {
    for (const server of this.deps.servers()) {
      try {
        if (!(await this.deps.running(server.id))) continue;
        const seconds = parseFactorioTime(await this.deps.time(server));
        if (seconds === null) continue;
        const save = this.deps.world(server.id)?.name;
        kvSet(this.db, key(server.id), JSON.stringify({ seconds, at: new Date().toISOString(), save } satisfies PlayTime));
      } catch (err) {
        log.debug(`could not read the play time of ${server.id}`, { error: err });
      }
    }
  }
}
