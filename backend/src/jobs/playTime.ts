import fs from 'node:fs';
import { advanced } from '../services/advancedSettings.js';
import type { DB } from '../db/index.js';
import { kvJson, kvSet } from '../db/index.js';
import type { ServerRow } from '../db/models.js';
import { Every } from '../lib/every.js';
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

/** How often to ask a server that has just started, until it answers. */
const ASK_EVERY_MS = 3_000;
/** A server that hasn't answered by then is left to the schedule. */
const ASK_FOR_MS = 10 * 60_000;

/**
 * Whether a reading still describes the server's world. A restored, uploaded or newly made
 * save has another name or a newer file, so it doesn't, until the next read.
 */
export function playTimeFits(time: Pick<PlayTime, 'at' | 'save'>, world: { name: string; file: string } | null): boolean {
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
 * server still shows its last one. A server that has just started is also read once, as soon
 * as it answers.
 */
export class PlayTimeJob {
  // Once soon after startup, so cards don't wait ten minutes.
  private readonly every = new Scheduled('play time', () => advanced(this.db).playTimeSchedule, () => this.run(), { fallback: '*/10 * * * *', firstAfterMs: 60_000 });
  /** Servers that have just started and haven't been read yet. */
  private readonly starting = new Map<string, Every>();

  constructor(
    private readonly db: DB,
    private readonly deps: {
      servers: () => ServerRow[];
      running: (id: string) => Promise<boolean>;
      /** In-game seconds played (RconService.gameTime). */
      time: (server: ServerRow) => Promise<number | null>;
      world: (id: string) => { name: string; file: string } | null;
      /** Read who has joined at the same time (PlayersService). Never fails. */
      players?: (server: ServerRow) => Promise<void>;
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
    for (const id of [...this.starting.keys()]) this.forget(id);
  }

  /** Read a server that has just started once it answers, unless it stops first. */
  readSoon(id: string): void {
    if (!this.every.started) return;
    this.forget(id);
    const until = Date.now() + ASK_FOR_MS;
    let asking = false;
    const ask = new Every('play time after a start', () => ASK_EVERY_MS, async () => {
      if (asking) return;
      asking = true;
      // Started again, or FSM is stopping: this read is no longer wanted.
      const wanted = () => this.starting.get(id) === ask;
      let done = false;
      try {
        if (!(await this.deps.running(id))) done = true;
        else {
          const server = this.deps.servers().find((s) => s.id === id);
          done = !server || (await this.read(server, wanted));
        }
      } catch {
        // Still loading: ask again.
      }
      asking = false;
      if (wanted() && (done || Date.now() >= until)) this.forget(id);
    }, { runNow: false });
    this.starting.set(id, ask);
    ask.start();
  }

  private forget(id: string): void {
    this.starting.get(id)?.stop();
    this.starting.delete(id);
  }

  /** Ask a running server and keep the answer. False when the answer isn't a time. */
  private async read(server: ServerRow, wanted = () => true): Promise<boolean> {
    const seconds = await this.deps.time(server);
    if (seconds === null || !wanted()) return false;
    const save = this.deps.world(server.id)?.name;
    kvSet(this.db, key(server.id), JSON.stringify({ seconds, at: new Date().toISOString(), save } satisfies PlayTime));
    await this.deps.players?.(server);
    return true;
  }

  async run(): Promise<void> {
    for (const server of this.deps.servers()) {
      try {
        if (!(await this.deps.running(server.id))) continue;
        await this.read(server);
      } catch (err) {
        log.debug(`could not read the play time of ${server.id}`, { error: err });
      }
    }
  }
}
