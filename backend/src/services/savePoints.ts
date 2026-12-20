import fs from 'node:fs';
import { kvJson, setKvJson, type DB } from '../db/index.js';

/*
 * Restore points: the saves FSM keeps on purpose, labelled by file name in the kv table
 * (`save-points:<serverId>`). A label says what kind of point it is and where it came from:
 * its tree, the run it was made in, and the autosave it followed. That provenance is what fork
 * cutoffs use, never file times. A file with no label was added by hand.
 */

export const POINT_KINDS = [
  'saved', // Save now, or a save made before restore points had kinds
  'uploaded',
  'starting', // a world as a server or timeline began with it, before anyone played it there
  'before-restore',
  'before-new-world',
  'before-update',
  'too-new',
  'missing-mods',
  'backup',
  'old-scheduled',
  'autosave-kept',
  'added-by-hand',
] as const;

export type PointKind = (typeof POINT_KINDS)[number];

export interface Point {
  kind: PointKind;
  /** The tree it belongs to, or null when that isn't known (made before trees). */
  tree: number | null;
  /** The run it was made in. */
  run: number | null;
  /** The autosave serial in `run` it follows. */
  after: number | null;
  note: string;
  /** When FSM made it (ISO), or null. */
  at: string | null;
  /** The file's size and time when labelled, to tell whether it has been written since. */
  stamp?: string;
}

const key = (id: string) => 'save-points:' + id;

export function savePoints(db: DB, id: string): Map<string, Point> {
  return new Map(Object.entries(kvJson<Record<string, Point>>(db, key(id), {})));
}

function write(db: DB, id: string, points: Map<string, Point>): void {
  setKvJson(db, key(id), Object.fromEntries(points));
}

/** Label a save as a restore point, replacing any label it had. */
export function recordPoint(db: DB, id: string, name: string, point: Pick<Point, 'kind'> & Partial<Point>): void {
  db.transaction(() => {
    const points = savePoints(db, id);
    points.set(name, { tree: null, run: null, after: null, note: '', at: new Date().toISOString(), ...point });
    write(db, id, points);
  })();
}

/**
 * A file's size and modification time to the second: no inode and nothing finer, so a moved or
 * restored data folder still matches.
 */
export function fileStamp(file: string): string | undefined {
  const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
  return stat?.isFile() ? `${stat.size}:${stat.mtimeNs / 1_000_000_000n}` : undefined;
}

export function forgetPoint(db: DB, id: string, name: string): void {
  db.transaction(() => {
    const points = savePoints(db, id);
    if (points.delete(name)) write(db, id, points);
  })();
}

/** A save was renamed in place: its label goes with it. */
export function renamePoint(db: DB, id: string, from: string, to: string): void {
  db.transaction(() => {
    const points = savePoints(db, id);
    const point = points.get(from);
    if (!point) return;
    points.delete(from);
    points.set(to, point);
    write(db, id, points);
  })();
}

export function notePoint(db: DB, id: string, name: string, note: string): void {
  db.transaction(() => {
    const points = savePoints(db, id);
    const point = points.get(name);
    if (!point) return;
    points.set(name, { ...point, note });
    write(db, id, points);
  })();
}
