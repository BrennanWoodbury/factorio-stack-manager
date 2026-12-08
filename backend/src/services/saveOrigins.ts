import fs from 'node:fs';
import { kvGet, kvJson, kvSet, type DB } from '../db/index.js';
import { serverFiles } from './serverFiles.js';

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

/** A file placed on disk later under the same name must not inherit an old label. */
export function knownSaveOrigins(db: DB, id: string): Map<string, Origin> {
  const current = new Map<string, Origin>();
  for (const [name, entry] of records(db, id)) {
    if (entry.revision === fileRevision(id, name)?.originRevision) current.set(name, entry.origin);
  }
  return current;
}

export function recordSaveOrigin(db: DB, id: string, name: string, origin: Origin | null): void {
  db.transaction(() => {
    const values = records(db, id);
    const version = origin && fileRevision(id, name)?.originRevision;
    if (origin && version) values.set(name, { origin, revision: version });
    else values.delete(name);
    kvSet(db, 'save-origins:' + id, JSON.stringify(Object.fromEntries(values)));
  })();
}

/** A save was renamed in place (same file, new name): its label goes with it. */
export function renameSaveOrigin(db: DB, id: string, from: string, to: string): void {
  db.transaction(() => {
    const values = records(db, id);
    const entry = values.get(from);
    if (!entry) return;
    values.delete(from);
    values.set(to, entry);
    kvSet(db, 'save-origins:' + id, JSON.stringify(Object.fromEntries(values)));
  })();
}
