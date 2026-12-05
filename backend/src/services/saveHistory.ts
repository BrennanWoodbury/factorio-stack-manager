import fs from 'node:fs';
import path from 'node:path';
import type { DB } from '../db/index.js';
import { NotFoundError, ValidationError } from '../lib/errors.js';
import { getLogger } from '../lib/logger.js';
import { saveRevision, type SaveReference } from './saveOrigins.js';
import { serverFiles } from './serverFiles.js';

const log = getLogger('save-history');
const slotPattern = /^_autosave\d+\.zip$/;

interface Run {
  id: number;
  startedAt: string;
  source: string;
  sourceSerial: number | null;
  previousSerial: number | null;
  preRestoreSave?: { name: string; available: boolean };
}

interface Checkpoint {
  serial: number;
  runId: number;
  createdAt: string;
  available: boolean;
  holds: number[];
}

export interface SaveHistoryView {
  keep: number;
  runs: Run[];
  checkpoints: Checkpoint[];
}

interface Slot {
  name: string;
  file: string;
  revision: string;
  modified: bigint;
}

function slotInfo(dir: string, name: string): Slot | undefined {
  const file = path.join(dir, name);
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size === 0n) return;
  return {
    name, file,
    revision: [stat.dev, stat.ino, stat.size, stat.mtimeNs].join(':'),
    modified: stat.mtimeNs,
  };
}

function archivePath(id: string, serial: number): string {
  return path.join(serverFiles.localDir(id), 'checkpoints', `${serial}.zip`);
}

function checkKeep(keep: number): void {
  if (!Number.isSafeInteger(keep) || keep < 0) throw new ValidationError('Invalid checkpoint retention');
}

export class SaveHistory {
  constructor(private readonly db: DB) {}

  private currentRun(id: string): { id: number; sourceSerial: number | null } {
    const current = this.db.prepare<{ id: number; sourceSerial: number | null }>(
      'SELECT id, source_serial AS sourceSerial FROM save_runs WHERE server_id = ? ORDER BY id DESC LIMIT 1',
    ).get(id);
    if (current) return current;

    const result = this.db.prepare(`
      INSERT INTO save_runs (server_id, started_at, source)
      SELECT id, strftime('%Y-%m-%dT%H:%M:%fZ', created_at), 'Original run' FROM servers WHERE id = ?
    `).run(id);
    if (!result.changes) throw new NotFoundError('Server');
    return { id: Number(result.lastInsertRowid), sourceSerial: null };
  }

  private lastSlot(id: string, name: string) {
    return this.db.prepare<{ revision: string; serial: number }>(`
      SELECT revision, serial FROM save_checkpoints WHERE server_id = ? AND slot = ?
      ORDER BY serial DESC LIMIT 1
    `).get(id, name);
  }

  serialForSlot(id: string, saveName: string): number | null {
    const name = saveName.endsWith('.zip') ? saveName : saveName + '.zip';
    if (!slotPattern.test(name)) return null;
    const row = this.lastSlot(id, name);
    if (!row) return null;
    const slot = slotInfo(serverFiles.savesDir(id), name);
    return slot?.revision === row.revision ? row.serial : null;
  }

  sync(id: string, keep: number, { deferPruning = false } = {}): void {
    checkKeep(keep);
    this.db.transaction(() => this.currentRun(id))();
    const dir = serverFiles.savesDir(id);
    try {
      if (!fs.existsSync(dir)) return;
      const slots = fs.readdirSync(dir).filter(name => slotPattern.test(name))
        .map(name => slotInfo(dir, name)).filter((slot): slot is Slot => slot !== undefined)
        .sort((a, b) => a.modified < b.modified ? -1 : a.modified > b.modified ? 1 : a.name.localeCompare(b.name));
      for (const slot of slots) this.capture(id, slot, keep);
    } finally {
      // A failed copy must not prevent a reduced retention limit from freeing space.
      if (!deferPruning) this.prune(id, keep);
    }
  }

  private capture(id: string, slot: Slot, keep: number): void {
    this.db.transaction(() => {
      if (this.lastSlot(id, slot.name)?.revision === slot.revision) return;
      const run = this.currentRun(id);
      const { serial } = this.db.prepare<{ serial: number }>(`
        INSERT INTO save_checkpoints(server_id, serial, run_id, created_at, slot, revision, available)
        SELECT ?, COALESCE(MAX(serial), 0) + 1, ?, ?, ?, ?, ? FROM save_checkpoints WHERE server_id = ?
        RETURNING serial
      `).get(id, run.id, new Date(Number(slot.modified / 1_000_000n)).toISOString(), slot.name, slot.revision, keep > 0 ? 1 : 0, id)!;
      if (keep === 0) return;
      const target = archivePath(id, serial);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      // Readers only see the row after this independent copy completes. If the
      // manager dies here, its transaction rolls back and the next capture can
      // reuse the serial, replacing the uncommitted copy.
      fs.rmSync(target, { force: true });
      try {
        fs.copyFileSync(slot.file, target, fs.constants.COPYFILE_FICLONE | fs.constants.COPYFILE_EXCL);
        if (slotInfo(path.dirname(slot.file), slot.name)?.revision === slot.revision) return;
      } catch (err) {
        fs.rmSync(target, { force: true });
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
      // Factorio rotated the slot while we were copying. The next scan picks
      // up the replacement with its own identity and timestamp.
      fs.rmSync(target, { force: true });
      this.db.prepare('DELETE FROM save_checkpoints WHERE server_id = ? AND serial = ?').run(id, serial);
    })();
  }

  view(id: string, keep: number, options?: { deferPruning?: boolean }): SaveHistoryView {
    this.sync(id, keep, options);
    const runs = this.db.prepare<Run & { captureName: string | null; captureRevision: string | null }>(`
      SELECT id, started_at AS startedAt, source, source_serial AS sourceSerial, previous_serial AS previousSerial,
             pre_restore_save_name AS captureName, pre_restore_save_revision AS captureRevision
      FROM save_runs WHERE server_id = ? ORDER BY id DESC
    `).all(id);
    const records = this.db.prepare<Omit<Checkpoint, 'available' | 'holds'> & { available: number }>(`
      SELECT serial, run_id AS runId, created_at AS createdAt, available
      FROM save_checkpoints WHERE server_id = ? ORDER BY serial DESC
    `).all(id);
    const holds = new Map<number, number[]>();
    for (const hold of this.db.prepare<{ serial: number; runId: number }>(
      'SELECT serial, run_id AS runId FROM save_holds WHERE server_id = ? ORDER BY serial, run_id',
    ).all(id)) {
      const owners = holds.get(hold.serial) ?? [];
      owners.push(hold.runId);
      holds.set(hold.serial, owners);
    }
    return {
      keep,
      runs: runs.map(({ captureName, captureRevision, ...run }) => {
        if (captureName !== null) {
          run.preRestoreSave = { name: captureName, available: saveRevision(id, captureName) === captureRevision };
        }
        return run;
      }),
      checkpoints: records.map(row => ({
        ...row, available: !!row.available && fs.existsSync(archivePath(id, row.serial)), holds: holds.get(row.serial) ?? [],
      })),
    };
  }

  latestInCurrentRun(id: string, keep: number) {
    this.sync(id, keep);
    const run = this.currentRun(id);
    const latest = this.db.prepare<{ serial: number; slot: string; createdAt: string; available: number }>(
      'SELECT serial, slot, created_at AS createdAt, available FROM save_checkpoints WHERE server_id = ? AND run_id = ? ORDER BY serial DESC LIMIT 1',
    ).get(id, run.id);
    if (!latest) return;
    const name = latest.slot.replace(/\.zip$/, '');
    const archive = archivePath(id, latest.serial);
    const file = latest.available && fs.existsSync(archive) ? archive
      : this.serialForSlot(id, name) === latest.serial ? serverFiles.savePath(id, name) : undefined;
    return { name, file, at: Date.parse(latest.createdAt) };
  }

  /**
   * The autosaves a restore leaves behind: those of the current run made after `after` (ms),
   * or the whole run when it's null. Kept as a fork until released.
   */
  forkOf(id: string, after: number | null): number[] {
    const run = this.currentRun(id);
    return this.db.prepare<{ serial: number; createdAt: string; available: number }>(
      'SELECT serial, created_at AS createdAt, available FROM save_checkpoints WHERE server_id = ? AND run_id = ? ORDER BY serial',
    ).all(id, run.id)
      .filter((c) => c.available && fs.existsSync(archivePath(id, c.serial)) && (after === null || Date.parse(c.createdAt) > after))
      .map((c) => c.serial);
  }

  pathFor(id: string, serial: number): string {
    const row = this.db.prepare<{ available: number }>(
      'SELECT available FROM save_checkpoints WHERE server_id = ? AND serial = ?',
    ).get(id, serial);
    const file = archivePath(id, serial);
    if (!row?.available || !fs.existsSync(file)) throw new NotFoundError(`Checkpoint #${serial}`);
    return file;
  }

  recordRestore(
    id: string, source: string, sourceSerial: number | null, retained: number[], keep: number,
    preRestoreSave?: SaveReference,
  ): void {
    checkKeep(keep);
    this.db.transaction(() => {
      const current = this.currentRun(id);
      if (sourceSerial !== null) this.requireCheckpoint(id, sourceSerial);
      const holds = new Set(retained);
      for (const serial of holds) this.pathFor(id, serial);
      const previous = this.db.prepare<{ serial: number | null }>(
        'SELECT MAX(serial) AS serial FROM save_checkpoints WHERE server_id = ? AND run_id = ?',
      ).get(id, current.id)!.serial ?? current.sourceSerial;
      const result = this.db.prepare(`
        INSERT INTO save_runs(server_id, started_at, source, source_serial, previous_serial,
                              pre_restore_save_name, pre_restore_save_revision)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, new Date().toISOString(), source, sourceSerial, previous,
        preRestoreSave?.name ?? null, preRestoreSave?.revision ?? null,
      );
      const insert = this.db.prepare('INSERT INTO save_holds(server_id, serial, run_id) VALUES (?, ?, ?)');
      for (const serial of holds) insert.run(id, serial, result.lastInsertRowid);
    })();
    this.prune(id, keep);
  }

  release(id: string, serial: number, runId: number, keep: number): void {
    checkKeep(keep);
    this.db.transaction(() => {
      if (!this.db.prepare('SELECT 1 FROM save_runs WHERE server_id = ? AND id = ?').get(id, runId)) {
        throw new NotFoundError('Run');
      }
      this.requireCheckpoint(id, serial);
      this.db.prepare('DELETE FROM save_holds WHERE server_id = ? AND serial = ? AND run_id = ?').run(id, serial, runId);
    })();
    this.prune(id, keep);
  }

  /** How many restores still keep autosaves (forks), and the space their autosaves take. */
  forkSummary(id: string): { count: number; bytes: number } {
    const held = this.db.prepare<{ serial: number; runId: number }>(
      'SELECT serial, run_id AS runId FROM save_holds WHERE server_id = ?',
    ).all(id);
    let bytes = 0;
    for (const serial of new Set(held.map((h) => h.serial))) {
      try {
        bytes += fs.statSync(archivePath(id, serial)).size;
      } catch {
        // its ZIP is gone
      }
    }
    return { count: new Set(held.map((h) => h.runId)).size, bytes };
  }

  /** Release every autosave one restore keeps: the whole fork. What nothing else keeps is deleted. */
  releaseRun(id: string, runId: number, keep: number): void {
    checkKeep(keep);
    if (!this.db.prepare('SELECT 1 FROM save_runs WHERE server_id = ? AND id = ?').get(id, runId)) throw new NotFoundError('Run');
    this.db.prepare('DELETE FROM save_holds WHERE server_id = ? AND run_id = ?').run(id, runId);
    this.prune(id, keep);
  }

  private requireCheckpoint(id: string, serial: number): void {
    if (!this.db.prepare('SELECT 1 FROM save_checkpoints WHERE server_id = ? AND serial = ?').get(id, serial)) {
      throw new NotFoundError(`Checkpoint #${serial}`);
    }
  }

  private prune(id: string, keep: number): void {
    // A caller may still roll back its restore or release. The next sync will
    // apply the committed retention decision.
    if (this.db.inTransaction) return;
    this.db.transaction(() => {
      // Take the SQLite write lock before deleting any files so a concurrent
      // restore cannot create a new hold between checking and unlinking.
      const stale = this.db.prepare<{ serial: number }>(`
        UPDATE save_checkpoints AS c SET available = 0
        WHERE server_id = ? AND available = 1
          AND serial <= (SELECT MAX(serial) - ? FROM save_checkpoints WHERE server_id = ?)
          AND NOT EXISTS (SELECT 1 FROM save_holds h WHERE h.server_id = c.server_id AND h.serial = c.serial)
        RETURNING serial
      `).all(id, keep, id);
      for (const { serial } of stale) {
        try {
          fs.rmSync(archivePath(id, serial), { force: true });
        } catch (err) {
          log.warn(`Could not prune checkpoint #${serial} for ${id}`, { error: err });
          this.db.prepare('UPDATE save_checkpoints SET available = 1 WHERE server_id = ? AND serial = ?').run(id, serial);
        }
      }
    })();
  }
}
