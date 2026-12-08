import fs from 'node:fs';
import { kvJson, kvSet, type DB } from '../db/index.js';
import { serverFiles } from './serverFiles.js';
import { fileStamp, forgetPoint, recordPoint, renamePoint, savePoints, type Point, type PointKind } from './savePoints.js';

type Origin = 'uploaded' | 'manual' | 'generated';
type OriginRecord = { origin: Origin; revision: string };
export type SaveReference = { name: string; revision: string };

function records(db: DB, id: string): Map<string, OriginRecord> {
  return new Map(Object.entries(kvJson<Record<string, OriginRecord>>(db, 'save-origins:' + id, {})));
}

function fileRevision(id: string, name: string) {
  const stat = fs.lstatSync(serverFiles.savePath(id, name), { bigint: true, throwIfNoEntry: false });
  if (!stat?.isFile()) return;
  // Keep the persisted origin format readable by older builds. History also
  // needs birth time because the filesystem can recycle an unlinked inode.
  return {
    originRevision: [stat.dev, stat.ino, stat.size, stat.mtimeNs].join(':'),
    birthTime: stat.birthtimeNs || stat.ctimeNs,
  };
}

export function saveRevision(id: string, name: string): string | undefined {
  const current = fileRevision(id, name);
  return current && `${current.originRevision}:${current.birthTime}`;
}

const KIND: Record<Origin, PointKind> = { uploaded: 'uploaded', manual: 'saved', generated: 'starting' };

/** How the save list sorts a point: uploaded, generated (a world as made) or manual. */
function originOf(kind: PointKind): Origin {
  return kind === 'uploaded' ? 'uploaded' : kind === 'starting' ? 'generated' : 'manual';
}

/**
 * The saves FSM labelled, by name. Labels live in the restore points list (`savePoints`), keyed
 * by file name only: moving the data folder, or a backup of it, keeps them.
 */
export function knownSaveOrigins(db: DB, id: string): Map<string, Origin> {
  return new Map([...savePoints(db, id)].map(([name, point]) => [name, originOf(point.kind)]));
}

/** Label a save (or clear its label with null). The old origins key is kept up to date for older builds. */
export function recordSaveOrigin(db: DB, id: string, name: string, origin: Origin | null, point: Partial<Point> = {}): void {
  db.transaction(() => {
    if (origin) recordPoint(db, id, name, { stamp: fileStamp(serverFiles.savePath(id, name)), ...point, kind: point.kind ?? KIND[origin] });
    else forgetPoint(db, id, name);
    const values = records(db, id);
    const version = origin && fileRevision(id, name)?.originRevision;
    if (origin && version) values.set(name, { origin, revision: version });
    else values.delete(name);
    kvSet(db, 'save-origins:' + id, JSON.stringify(Object.fromEntries(values)));
  })();
}

/** The save is still the file it was when labelled: nothing has written over it since. */
export function unchangedSinceLabelled(db: DB, id: string, name: string): boolean {
  const stamp = savePoints(db, id).get(name)?.stamp;
  return !!stamp && stamp === fileStamp(serverFiles.savePath(id, name));
}

/** A save was renamed in place (same file, new name): its label goes with it. */
export function renameSaveOrigin(db: DB, id: string, from: string, to: string): void {
  db.transaction(() => {
    renamePoint(db, id, from, to);
    const values = records(db, id);
    const entry = values.get(from);
    if (!entry) return;
    values.delete(from);
    values.set(to, entry);
    kvSet(db, 'save-origins:' + id, JSON.stringify(Object.fromEntries(values)));
  })();
}
