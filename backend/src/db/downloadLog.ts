import type { DB } from './index.js';

export interface DownloadLogEntry {
  mod: string;
  version: string | null;
  startedAt: string;
  finishedAt: string;
  bytes: number;
  /** 1 when it worked the first time. */
  attempts: number;
  result: 'done' | 'failed' | 'canceled';
  error: string | null;
}

const KEEP = 300;

/** What each modpack downloaded, and what went wrong. */
export class DownloadLog {
  constructor(private readonly db: DB) {}

  add(packId: string, e: DownloadLogEntry): void {
    this.db
      .prepare(
        `INSERT INTO mod_downloads (modpack_id, mod, version, started_at, finished_at, bytes, attempts, result, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(packId, e.mod, e.version, e.startedAt, e.finishedAt, e.bytes, e.attempts, e.result, e.error);
    this.db
      .prepare(
        `DELETE FROM mod_downloads WHERE modpack_id = ? AND id NOT IN
           (SELECT id FROM mod_downloads WHERE modpack_id = ? ORDER BY id DESC LIMIT ${KEEP})`,
      )
      .run(packId, packId);
  }

  list(packId: string, limit = 100): DownloadLogEntry[] {
    return this.db
      .prepare<DownloadLogEntry>(
        `SELECT mod, version, started_at AS startedAt, finished_at AS finishedAt, bytes, attempts, result, error
         FROM mod_downloads WHERE modpack_id = ? ORDER BY id DESC LIMIT ?`,
      )
      .all(packId, limit);
  }

  move(from: string, to: string): void {
    this.db.prepare('UPDATE mod_downloads SET modpack_id = ? WHERE modpack_id = ?').run(to, from);
  }

  forget(packId: string): void {
    this.db.prepare('DELETE FROM mod_downloads WHERE modpack_id = ?').run(packId);
  }
}
