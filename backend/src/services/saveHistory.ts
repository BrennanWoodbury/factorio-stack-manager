import fs from 'node:fs';
import path from 'node:path';
import type { DB } from '../db/index.js';
import { NotFoundError, ValidationError } from '../lib/errors.js';
import { getLogger } from '../lib/logger.js';
import { saveRevision, type SaveReference } from './saveOrigins.js';
import { serverFiles } from './serverFiles.js';
import { msg, t } from '../lib/i18n.js';

const log = getLogger('save-history');
const slotPattern = /^_autosave\d+\.zip$/;

interface Run {
  id: number;
  treeId: number;
  /** A name given on the Saves tab, or '' for none. */
  name: string;
  note: string;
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
  /** The runs that keep it: each that left it behind as a fork, or starts from it. */
  holds: number[];
  /** Pinned: it never ages out. */
  pinned: boolean;
}

export interface Tree {
  id: number;
  name: string;
  origin: TreeOrigin;
  note: string;
  createdAt: string;
}

/** How a tree started: the server's own world, an upload, a new world, or an import. */
export type TreeOrigin = 'created' | 'uploaded' | 'new-world' | 'imported';

/** A tree's rows, as an export writes them. */
export interface TreeRows {
  tree: Tree;
  runs: { id: number; name: string; note: string; startedAt: string; source: string; sourceSerial: number | null }[];
  /** Every autosave record; `file` is null for one that has aged out. */
  autosaves: { serial: number; runId: number; createdAt: string; pinned: boolean; file: string | null }[];
  holds: { serial: number; runId: number }[];
}

export interface SaveHistoryView {
  keep: number;
  /** The tree the server plays now. */
  currentTree: number;
  trees: Tree[];
  runs: Run[];
  checkpoints: Checkpoint[];
}

interface Slot {
  name: string;
  file: string;
  /** Kept for older builds: device, inode, size and time. */
  revision: string;
  /**
   * What says a slot holds a new autosave: its size and time to the second. Not its inode, and
   * not finer than seconds, which copying or restoring the data folder can drop.
   */
  key: string;
  modified: bigint;
}

function slotInfo(dir: string, name: string): Slot | undefined {
  const file = path.join(dir, name);
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size === 0n) return;
  return {
    name, file,
    revision: [stat.dev, stat.ino, stat.size, stat.mtimeNs].join(':'),
    key: [stat.size, stat.mtimeNs / 1_000_000_000n].join(':'),
    modified: stat.mtimeNs,
  };
}

/** SQLite's datetime('now') text, or an ISO time, as ISO. */
function isoTime(at: string): string {
  const time = new Date(at.includes('T') ? at : at.replace(' ', 'T') + 'Z');
  return Number.isNaN(time.getTime()) ? new Date().toISOString() : time.toISOString();
}

function fileSize(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function archivePath(id: string, serial: number): string {
  return path.join(serverFiles.localDir(id), 'checkpoints', `${serial}.zip`);
}

function checkKeep(keep: number): void {
  if (!Number.isSafeInteger(keep) || keep < 0) throw new ValidationError(t('saves.errors.bad_keep'));
}

export class SaveHistory {
  constructor(private readonly db: DB) {}

  /**
   * The tree the server plays now. A server made before trees, or since, gets its
   * first tree, named after the server, the first time it's asked for. Runs an older build added without a
   * tree are adopted into it.
   */
  currentTree(id: string): number {
    const row = this.db.prepare<{ tree: number | null; createdAt: string; name: string }>(
      'SELECT current_tree_id AS tree, created_at AS createdAt, name FROM servers WHERE id = ?',
    ).get(id);
    if (!row) throw new NotFoundError(msg('things.server'));
    let tree = row.tree;
    if (tree === null || !this.db.prepare('SELECT 1 FROM save_trees WHERE server_id = ? AND id = ?').get(id, tree)) {
      tree = this.addTree(id, row.name || 'Original world', 'created', isoTime(row.createdAt));
      this.db.prepare('UPDATE servers SET current_tree_id = ? WHERE id = ?').run(tree, id);
    }
    this.db.prepare('UPDATE save_runs SET tree_id = ? WHERE server_id = ? AND tree_id IS NULL').run(tree, id);
    return tree;
  }

  private addTree(id: string, name: string, origin: TreeOrigin, at = new Date().toISOString()): number {
    return Number(this.db.prepare(
      'INSERT INTO save_trees (server_id, name, origin, created_at) VALUES (?, ?, ?, ?)',
    ).run(id, name, origin, at).lastInsertRowid);
  }

  /**
   * Start a new tree and play it: an upload or a new world. Its first run starts now, from
   * nothing in this server's history; the tree it leaves keeps all of its runs.
   */
  startTree(id: string, name: string, origin: TreeOrigin, source: string): { tree: number; run: number } {
    return this.db.transaction(() => {
      this.currentTree(id);
      const tree = this.addTree(id, name, origin);
      this.db.prepare('UPDATE servers SET current_tree_id = ? WHERE id = ?').run(tree, id);
      const run = Number(this.db.prepare(
        'INSERT INTO save_runs (server_id, tree_id, started_at, source) VALUES (?, ?, ?, ?)',
      ).run(id, tree, new Date().toISOString(), source).lastInsertRowid);
      return { tree, run };
    })();
  }

  /** A new tree the server doesn't play yet, such as an upload kept for later. */
  createTree(id: string, name: string, origin: TreeOrigin): number {
    this.currentTree(id);
    return this.addTree(id, name, origin);
  }

  /** One archived autosave, with the tree its run belongs to. */
  checkpoint(id: string, serial: number): { serial: number; runId: number; treeId: number; available: boolean } {
    this.currentTree(id);
    const row = this.db.prepare<{ serial: number; runId: number; treeId: number; available: number }>(`
      SELECT c.serial, c.run_id AS runId, r.tree_id AS treeId, c.available
      FROM save_checkpoints c JOIN save_runs r ON r.server_id = c.server_id AND r.id = c.run_id
      WHERE c.server_id = ? AND c.serial = ?
    `).get(id, serial);
    if (!row) throw new NotFoundError(msg('things.autosave', { serial }));
    return { ...row, available: !!row.available && fs.existsSync(archivePath(id, serial)) };
  }

  /** Pin an autosave so it never ages out, or unpin it so it ages out like the rest. */
  setPinned(id: string, serial: number, pinned: boolean, keep: number): void {
    this.pathFor(id, serial);
    this.db.prepare('UPDATE save_checkpoints SET pinned = ? WHERE server_id = ? AND serial = ?').run(pinned ? 1 : 0, id, serial);
    if (!pinned) this.prune(id, keep);
  }

  /** The newest autosave of a run, or null. */
  latestSerial(id: string, runId: number): number | null {
    return this.db.prepare<{ serial: number | null }>(
      'SELECT MAX(serial) AS serial FROM save_checkpoints WHERE server_id = ? AND run_id = ?',
    ).get(id, runId)?.serial ?? null;
  }

  /** The tree a run belongs to. */
  treeOf(id: string, runId: number): number {
    this.currentTree(id);
    const row = this.db.prepare<{ tree: number }>('SELECT tree_id AS tree FROM save_runs WHERE server_id = ? AND id = ?').get(id, runId);
    if (!row) throw new NotFoundError(msg('things.branch'));
    return row.tree;
  }

  /**
   * Record a restore of a restore point or autosave: play `tree` (switching to it if it's
   * another), in a new run that follows autosave `after` when that's known, and keep `hold`
   * (the leaving run's autosaves the restore leaves behind) as that run's fork.
   */
  recordPointRestore(id: string, opts: { tree: number; source: string; after: number | null; hold: number[]; note?: string }, keep: number): number {
    checkKeep(keep);
    const run = this.db.transaction(() => {
      const leaving = this.currentRun(id);
      const previous = this.latestSerial(id, leaving.id) ?? leaving.sourceSerial;
      if (opts.tree !== this.currentTree(id)) this.switchTree(id, opts.tree);
      const result = this.db.prepare(`
        INSERT INTO save_runs(server_id, tree_id, started_at, source, source_serial, previous_serial, note)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(id, opts.tree, new Date().toISOString(), opts.source, opts.after, previous, opts.note ?? '');
      const insert = this.db.prepare('INSERT OR IGNORE INTO save_holds(server_id, serial, run_id) VALUES (?, ?, ?)');
      for (const serial of new Set(opts.hold)) insert.run(id, serial, result.lastInsertRowid);
      return Number(result.lastInsertRowid);
    })();
    this.prune(id, keep);
    return run;
  }

  /** A run's available autosaves, oldest first, optionally only those after a serial. */
  runAutosaves(id: string, runId: number, after: number | null = null): number[] {
    return this.db.prepare<{ serial: number }>(
      'SELECT serial FROM save_checkpoints WHERE server_id = ? AND run_id = ? AND available = 1 AND serial > ? ORDER BY serial',
    ).all(id, runId, after ?? 0).map((r) => r.serial).filter((serial) => fs.existsSync(archivePath(id, serial)));
  }

  /**
   * A run and every run restored from its autosaves, at any depth: a branch. Refused when the
   * branch holds the run being played.
   */
  branch(id: string, runId: number): number[] {
    this.treeOf(id, runId);
    const runs = [runId];
    for (let i = 0; i < runs.length; i++) {
      for (const child of this.db.prepare<{ id: number }>(`
        SELECT r.id FROM save_runs r JOIN save_checkpoints c ON c.server_id = r.server_id AND c.serial = r.source_serial
        WHERE r.server_id = ? AND c.run_id = ? AND r.id <> ?
      `).all(id, runs[i], runs[i])) if (!runs.includes(child.id)) runs.push(child.id);
    }
    return runs;
  }

  /**
   * What deleting a branch frees: every autosave its runs made. Holds on them are only the forks
   * kept when the branch was left, so they go with it.
   */
  branchAutosaves(id: string, runs: number[]): { serial: number; bytes: number }[] {
    return runs.flatMap((runId) => this.runAutosaves(id, runId)).map((serial) => ({ serial, bytes: fileSize(archivePath(id, serial)) }));
  }

  /** Delete runs (a branch or a whole tree): their autosaves, the holds on them, and the rows. */
  deleteRuns(id: string, runs: number[]): void {
    if (runs.includes(this.currentRun(id).id)) throw new ValidationError(t('saves.errors.branch_is_current'));
    const freed = this.branchAutosaves(id, runs).map((a) => a.serial);
    const all = runs.flatMap((runId) => this.db.prepare<{ serial: number }>(
      'SELECT serial FROM save_checkpoints WHERE server_id = ? AND run_id = ?',
    ).all(id, runId).map((r) => r.serial));
    const slots = this.slotsHolding(id, all);
    this.db.transaction(() => {
      const placeholders = runs.map(() => '?').join(',');
      // Rows cascade: the runs' autosaves, and every hold on them or by them.
      this.db.prepare(`DELETE FROM save_runs WHERE server_id = ? AND id IN (${placeholders})`).run(id, ...runs);
    })();
    for (const serial of freed) fs.rmSync(archivePath(id, serial), { force: true });
    for (const file of slots) fs.rmSync(file, { force: true });
  }

  /**
   * The line from the current tree's first run to the run being played: each run on it, with
   * the autosave the next one was restored from (null for the run being played).
   */
  pathToCurrent(id: string): { run: number; cut: number | null }[] {
    const path: { run: number; cut: number | null }[] = [];
    let run: number | null = this.currentRun(id).id;
    let cut: number | null = null;
    const seen = new Set<number>();
    while (run !== null && !seen.has(run)) {
      seen.add(run);
      path.unshift({ run, cut });
      const source: number | null = this.db.prepare<{ serial: number | null }>('SELECT source_serial AS serial FROM save_runs WHERE server_id = ? AND id = ?').get(id, run)?.serial ?? null;
      const parent: number | null = source === null ? null
        : this.db.prepare<{ run: number }>('SELECT run_id AS run FROM save_checkpoints WHERE server_id = ? AND serial = ?').get(id, source)?.run ?? null;
      cut = source;
      run = parent;
    }
    return path;
  }

  /**
   * Factorio's slot files still holding autosaves about to be deleted. Without their record a
   * slot would be archived again at the next check, bringing the autosave back, so the slot
   * file goes too; Factorio writes a new one at its next autosave.
   */
  private slotsHolding(id: string, serials: number[]): string[] {
    const dir = serverFiles.savesDir(id);
    const out: string[] = [];
    for (const serial of serials) {
      const row = this.db.prepare<{ slot: string; key: string }>(
        'SELECT slot, COALESCE(slot_key, revision) AS key FROM save_checkpoints WHERE server_id = ? AND serial = ?',
      ).get(id, serial);
      if (row && slotInfo(dir, row.slot)?.key === row.key) out.push(path.join(dir, row.slot));
    }
    return out;
  }

  /**
   * Fold the line to the run being played into that run: the earlier runs' autosaves become its
   * own, the earlier runs go, and it becomes the timeline's first, starting from nothing. Gives
   * the runs folded in, so their restore points can follow.
   */
  foldPathIntoCurrent(id: string): number[] {
    const path = this.pathToCurrent(id);
    const current = path[path.length - 1].run;
    const earlier = path.slice(0, -1).map((p) => p.run);
    if (!earlier.length) return [];
    this.db.transaction(() => {
      for (const run of earlier) {
        this.db.prepare('UPDATE save_checkpoints SET run_id = ? WHERE server_id = ? AND run_id = ?').run(current, id, run);
        this.db.prepare('UPDATE OR IGNORE save_holds SET run_id = ? WHERE server_id = ? AND run_id = ?').run(current, id, run);
      }
      const first = this.db.prepare<{ startedAt: string }>('SELECT started_at AS startedAt FROM save_runs WHERE server_id = ? AND id = ?').get(id, earlier[0])!;
      this.db.prepare(`DELETE FROM save_runs WHERE server_id = ? AND id IN (${earlier.map(() => '?').join(',')})`).run(id, ...earlier);
      this.db.prepare("UPDATE save_runs SET source = 'Start', source_serial = NULL, previous_serial = NULL, started_at = ? WHERE server_id = ? AND id = ?")
        .run(first.startedAt, id, current);
    })();
    return earlier;
  }

  /** Delete single archived autosaves: their rows, the holds on them, and their files. */
  deleteAutosaves(id: string, serials: number[]): void {
    if (!serials.length) return;
    const slots = this.slotsHolding(id, serials);
    this.db.transaction(() => {
      const del = this.db.prepare('DELETE FROM save_checkpoints WHERE server_id = ? AND serial = ?');
      for (const serial of serials) del.run(id, serial);
    })();
    for (const serial of serials) fs.rmSync(archivePath(id, serial), { force: true });
    for (const file of slots) fs.rmSync(file, { force: true });
  }

  /** The runs of a tree. */
  treeRuns(id: string, tree: number): number[] {
    return this.db.prepare<{ id: number }>('SELECT id FROM save_runs WHERE server_id = ? AND tree_id = ? ORDER BY id').all(id, tree).map((r) => r.id);
  }

  /** Delete a tree the server doesn't play: its runs and autosaves. Its saves are the caller's. */
  deleteTree(id: string, tree: number): void {
    if (tree === this.currentTree(id)) throw new ValidationError(t('saves.errors.timeline_is_current'));
    if (!this.db.prepare('SELECT 1 FROM save_trees WHERE server_id = ? AND id = ?').get(id, tree)) throw new NotFoundError(msg('things.timeline'));
    const runs = this.treeRuns(id, tree);
    if (runs.length) this.deleteRuns(id, runs);
    this.db.prepare('DELETE FROM save_trees WHERE server_id = ? AND id = ?').run(id, tree);
  }

  /**
   * A tree's rows, for an export: its runs, every autosave record (with the file when it's still
   * kept), and the holds between them. Call `sync` first.
   */
  treeRows(id: string, tree: number): TreeRows {
    const row = this.trees(id).find((t) => t.id === tree);
    if (!row) throw new NotFoundError(msg('things.timeline'));
    const runs = this.db.prepare<TreeRows['runs'][number]>(`
      SELECT id, name, note, started_at AS startedAt, source, source_serial AS sourceSerial
      FROM save_runs WHERE server_id = ? AND tree_id = ? ORDER BY id
    `).all(id, tree);
    const autosaves = this.db.prepare<Omit<TreeRows['autosaves'][number], 'file' | 'pinned'> & { available: number; pinned: number }>(`
      SELECT c.serial, c.run_id AS runId, c.created_at AS createdAt, c.available, c.pinned
      FROM save_checkpoints c JOIN save_runs r ON r.server_id = c.server_id AND r.id = c.run_id
      WHERE c.server_id = ? AND r.tree_id = ? ORDER BY c.serial
    `).all(id, tree).map(({ available, pinned, ...a }) => {
      const file = archivePath(id, a.serial);
      return { ...a, pinned: !!pinned, file: available && fs.existsSync(file) ? file : null };
    });
    const holds = this.db.prepare<{ serial: number; runId: number }>(`
      SELECT h.serial, h.run_id AS runId FROM save_holds h JOIN save_runs r ON r.server_id = h.server_id AND r.id = h.run_id
      WHERE h.server_id = ? AND r.tree_id = ?
    `).all(id, tree);
    return { tree: row, runs, autosaves, holds };
  }

  /**
   * Add a tree from an export: its runs, autosave records and holds, with fresh ids and serials
   * on this server. Each autosave's file (already checked) is moved into the archive. All or
   * nothing: when anything fails, no row stays and the moved files are removed. Gives the new
   * tree and how the export's runs map to the new ones.
   */
  importTree(id: string, opts: {
    name: string; note: string;
    runs: { key: number; name: string; note: string; startedAt: string; source: string; from: number | null }[];
    autosaves: { key: number; run: number; createdAt: string; pinned: boolean; file: string | null }[];
    holds: { autosave: number; run: number }[];
  }): { tree: number; runs: Map<number, number>; serials: Map<number, number> } {
    this.currentTree(id);
    const moved: string[] = [];
    try {
      return this.db.transaction(() => {
        const tree = this.addTree(id, opts.name, 'imported');
        this.db.prepare('UPDATE save_trees SET note = ? WHERE server_id = ? AND id = ?').run(opts.note, id, tree);
        const base = this.db.prepare<{ serial: number | null }>('SELECT MAX(serial) AS serial FROM save_checkpoints WHERE server_id = ?').get(id)?.serial ?? 0;
        const serials = new Map([...opts.autosaves].sort((a, b) => a.key - b.key).map((a, i) => [a.key, base + i + 1]));
        // Runs first, without their source: it names an autosave of a run that may come later.
        const runs = new Map<number, number>();
        const insertRun = this.db.prepare('INSERT INTO save_runs (server_id, tree_id, name, note, started_at, source) VALUES (?, ?, ?, ?, ?, ?)');
        for (const run of opts.runs) runs.set(run.key, Number(insertRun.run(id, tree, run.name, run.note, run.startedAt, run.source).lastInsertRowid));
        const insertAutosave = this.db.prepare(`
          INSERT INTO save_checkpoints (server_id, serial, run_id, created_at, slot, revision, available, pinned)
          VALUES (?, ?, ?, ?, 'imported.zip', 'imported', ?, ?)
        `);
        for (const a of opts.autosaves) {
          const serial = serials.get(a.key)!;
          insertAutosave.run(id, serial, runs.get(a.run)!, a.createdAt, a.file ? 1 : 0, a.pinned ? 1 : 0);
          if (!a.file) continue;
          const target = archivePath(id, serial);
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.renameSync(a.file, target);
          moved.push(target);
        }
        const setSource = this.db.prepare('UPDATE save_runs SET source_serial = ? WHERE server_id = ? AND id = ?');
        for (const run of opts.runs) if (run.from !== null) setSource.run(serials.get(run.from)!, id, runs.get(run.key)!);
        const hold = this.db.prepare('INSERT OR IGNORE INTO save_holds (server_id, serial, run_id) VALUES (?, ?, ?)');
        for (const h of opts.holds) hold.run(id, serials.get(h.autosave)!, runs.get(h.run)!);
        return { tree, runs, serials };
      })();
    } catch (err) {
      for (const file of moved) fs.rmSync(file, { force: true });
      throw err;
    }
  }

  /** Play another tree that already exists, as when restoring a point in it. */
  switchTree(id: string, tree: number): void {
    if (!this.db.prepare('SELECT 1 FROM save_trees WHERE server_id = ? AND id = ?').get(id, tree)) throw new NotFoundError(msg('things.timeline'));
    this.db.prepare('UPDATE servers SET current_tree_id = ? WHERE id = ?').run(tree, id);
  }

  trees(id: string): Tree[] {
    this.currentTree(id);
    return this.db.prepare<Tree>(
      'SELECT id, name, origin, note, created_at AS createdAt FROM save_trees WHERE server_id = ? ORDER BY id DESC',
    ).all(id);
  }

  setTreeNote(id: string, tree: number, note: string): void {
    if (!this.db.prepare('UPDATE save_trees SET note = ? WHERE server_id = ? AND id = ?').run(note, id, tree).changes) throw new NotFoundError(msg('things.timeline'));
  }

  setTreeName(id: string, tree: number, name: string): void {
    if (!this.db.prepare('UPDATE save_trees SET name = ? WHERE server_id = ? AND id = ?').run(name, id, tree).changes) throw new NotFoundError(msg('things.timeline'));
  }

  setRunName(id: string, run: number, name: string): void {
    if (!this.db.prepare('UPDATE save_runs SET name = ? WHERE server_id = ? AND id = ?').run(name, id, run).changes) throw new NotFoundError(msg('things.branch'));
  }

  setRunNote(id: string, run: number, note: string): void {
    if (!this.db.prepare('UPDATE save_runs SET note = ? WHERE server_id = ? AND id = ?').run(note, id, run).changes) throw new NotFoundError(msg('things.branch'));
  }

  /** The run being played: the newest run of the current tree, made the first time it's needed. */
  currentRun(id: string): { id: number; sourceSerial: number | null } {
    const tree = this.currentTree(id);
    const current = this.db.prepare<{ id: number; sourceSerial: number | null }>(
      'SELECT id, source_serial AS sourceSerial FROM save_runs WHERE server_id = ? AND tree_id = ? ORDER BY id DESC LIMIT 1',
    ).get(id, tree);
    if (current) return current;

    const result = this.db.prepare(`
      INSERT INTO save_runs (server_id, tree_id, started_at, source)
      SELECT id, ?, strftime('%Y-%m-%dT%H:%M:%fZ', created_at), 'Start' FROM servers WHERE id = ?
    `).run(tree, id);
    if (!result.changes) throw new NotFoundError(msg('things.server'));
    return { id: Number(result.lastInsertRowid), sourceSerial: null };
  }

  private lastSlot(id: string, name: string) {
    return this.db.prepare<{ key: string; serial: number }>(`
      SELECT COALESCE(slot_key, revision) AS key, serial FROM save_checkpoints WHERE server_id = ? AND slot = ?
      ORDER BY serial DESC LIMIT 1
    `).get(id, name);
  }

  serialForSlot(id: string, saveName: string): number | null {
    const name = saveName.endsWith('.zip') ? saveName : saveName + '.zip';
    if (!slotPattern.test(name)) return null;
    const row = this.lastSlot(id, name);
    if (!row) return null;
    const slot = slotInfo(serverFiles.savesDir(id), name);
    return slot?.key === row.key ? row.serial : null;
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
      if (this.lastSlot(id, slot.name)?.key === slot.key) return;
      const run = this.currentRun(id);
      const { serial } = this.db.prepare<{ serial: number }>(`
        INSERT INTO save_checkpoints(server_id, serial, run_id, created_at, slot, revision, slot_key, available)
        SELECT ?, COALESCE(MAX(serial), 0) + 1, ?, ?, ?, ?, ?, ? FROM save_checkpoints WHERE server_id = ?
        RETURNING serial
      `).get(id, run.id, new Date(Number(slot.modified / 1_000_000n)).toISOString(), slot.name, slot.revision, slot.key, keep > 0 ? 1 : 0, id)!;
      if (keep === 0) return;
      const target = archivePath(id, serial);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      // Readers only see the row after this independent copy completes. If the
      // manager dies here, its transaction rolls back and the next capture can
      // reuse the serial, replacing the uncommitted copy.
      fs.rmSync(target, { force: true });
      try {
        fs.copyFileSync(slot.file, target, fs.constants.COPYFILE_FICLONE | fs.constants.COPYFILE_EXCL);
        if (slotInfo(path.dirname(slot.file), slot.name)?.key === slot.key) return;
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
      SELECT id, tree_id AS treeId, name, note, started_at AS startedAt, source, source_serial AS sourceSerial, previous_serial AS previousSerial,
             pre_restore_save_name AS captureName, pre_restore_save_revision AS captureRevision
      FROM save_runs WHERE server_id = ? ORDER BY id DESC
    `).all(id);
    const records = this.db.prepare<Omit<Checkpoint, 'available' | 'holds' | 'pinned'> & { available: number; pinned: number }>(`
      SELECT serial, run_id AS runId, created_at AS createdAt, available, pinned
      FROM save_checkpoints WHERE server_id = ? ORDER BY serial DESC
    `).all(id);
    // Held: kept for a fork, or the autosave a branch starts from (see prune).
    const holds = new Map<number, number[]>();
    for (const hold of this.db.prepare<{ serial: number; runId: number }>(`
      SELECT serial, run_id AS runId FROM save_holds WHERE server_id = ?
      UNION SELECT source_serial, id FROM save_runs WHERE server_id = ? AND source_serial IS NOT NULL
      ORDER BY serial, runId
    `).all(id, id)) {
      const owners = holds.get(hold.serial) ?? [];
      owners.push(hold.runId);
      holds.set(hold.serial, owners);
    }
    return {
      keep,
      currentTree: this.currentTree(id),
      trees: this.trees(id),
      runs: runs.map(({ captureName, captureRevision, ...run }) => {
        if (captureName !== null) {
          run.preRestoreSave = { name: captureName, available: saveRevision(id, captureName) === captureRevision };
        }
        return run;
      }),
      checkpoints: records.map(row => ({
        ...row, available: !!row.available && fs.existsSync(archivePath(id, row.serial)), holds: holds.get(row.serial) ?? [], pinned: !!row.pinned,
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


  pathFor(id: string, serial: number): string {
    const row = this.db.prepare<{ available: number }>(
      'SELECT available FROM save_checkpoints WHERE server_id = ? AND serial = ?',
    ).get(id, serial);
    const file = archivePath(id, serial);
    if (!row?.available || !fs.existsSync(file)) throw new NotFoundError(msg('things.autosave', { serial }));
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
        INSERT INTO save_runs(server_id, tree_id, started_at, source, source_serial, previous_serial,
                              pre_restore_save_name, pre_restore_save_revision)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, this.currentTree(id), new Date().toISOString(), source, sourceSerial, previous,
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
        throw new NotFoundError(msg('things.branch'));
      }
      this.requireCheckpoint(id, serial);
      this.db.prepare('DELETE FROM save_holds WHERE server_id = ? AND serial = ? AND run_id = ?').run(id, serial, runId);
    })();
    this.prune(id, keep);
  }



  private requireCheckpoint(id: string, serial: number): void {
    if (!this.db.prepare('SELECT 1 FROM save_checkpoints WHERE server_id = ? AND serial = ?').get(id, serial)) {
      throw new NotFoundError(msg('things.autosave', { serial }));
    }
  }

  private prune(id: string, keep: number): void {
    // A caller may still roll back its restore or release. The next sync will
    // apply the committed retention decision.
    if (this.db.inTransaction) return;
    this.db.transaction(() => {
      // Take the SQLite write lock before deleting any files so a concurrent
      // restore cannot create a new hold between checking and unlinking.
      // Each tree keeps its own newest `keep`; autosaves a fork keeps, and the one each branch
      // starts from, don't count and stay. A branch's source goes only when the branch does.
      const stale = this.db.prepare<{ serial: number }>(`
        WITH free AS (
          SELECT c.serial, r.tree_id AS tree,
                 ROW_NUMBER() OVER (PARTITION BY r.tree_id ORDER BY c.serial DESC) AS newest
          FROM save_checkpoints c JOIN save_runs r ON r.server_id = c.server_id AND r.id = c.run_id
          WHERE c.server_id = ? AND c.available = 1 AND c.pinned = 0
            AND NOT EXISTS (SELECT 1 FROM save_holds h WHERE h.server_id = c.server_id AND h.serial = c.serial)
            AND NOT EXISTS (SELECT 1 FROM save_runs s WHERE s.server_id = c.server_id AND s.source_serial = c.serial)
        )
        UPDATE save_checkpoints SET available = 0
        WHERE server_id = ? AND serial IN (SELECT serial FROM free WHERE newest > ?)
        RETURNING serial
      `).all(id, id, keep);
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
