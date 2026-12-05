import fs from 'node:fs';
import { advanced } from '../services/advancedSettings.js';
import type { DB } from '../db/index.js';
import { kvGet, kvJson, kvSet } from '../db/index.js';
import type { ServerRow } from '../db/models.js';
import { getLogger } from '../lib/logger.js';
import { Scheduled } from '../lib/schedule.js';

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


const key = (id: string) => `playtime:${id}`;

export function getPlayTime(db: DB, serverId: string): PlayTime | null {
  return kvJson<PlayTime | null>(db, key(serverId), null);
}

/**
 * Asks each running server how long its map has been played (Factorio's `/time`, which
 * doesn't disable achievements) on an interval (Advanced settings, 10 minutes by default), and keeps the answer, so a stopped
 * server still shows its last one.
 */
export class PlayTimeJob {
  // Once soon after startup, so cards don't wait ten minutes.
  private readonly every = new Scheduled('play time', () => advanced(this.db).playTimeSchedule, () => this.run(), { fallback: '*/10 * * * *', firstAfterMs: 60_000 });

  constructor(
    private readonly db: DB,
    private readonly deps: {
      servers: () => ServerRow[];
      running: (id: string) => Promise<boolean>;
      /** In-game seconds played (RconService.gameTime). */
      time: (server: ServerRow) => Promise<number | null>;
      world: (id: string) => { name: string; file: string } | null;
    },
  ) {}

  start(): void {
    if (this.every.started) return;
    this.every.start();
    log.info('scheduler started');
  }

  /** Wait the current interval again, as after it changes. */
  reschedule(): void {
    this.every.reschedule();
  }

  stop(): void {
    this.every.stop();
  }

  async run(): Promise<void> {
    for (const server of this.deps.servers()) {
      try {
        if (!(await this.deps.running(server.id))) continue;
        const seconds = await this.deps.time(server);
        if (seconds === null) continue;
        const save = this.deps.world(server.id)?.name;
        kvSet(this.db, key(server.id), JSON.stringify({ seconds, at: new Date().toISOString(), save } satisfies PlayTime));
      } catch (err) {
        log.debug(`could not read the play time of ${server.id}`, { error: err });
      }
    }
  }
}
