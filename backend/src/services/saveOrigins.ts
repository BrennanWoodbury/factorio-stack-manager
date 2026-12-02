import fs from 'node:fs';
import { kvGet, kvSet, type DB } from '../db/index.js';
import { serverFiles } from './serverFiles.js';

type Origin = 'uploaded' | 'manual' | 'generated';
type OriginRecord = { origin: Origin; revision: string };

function records(db: DB, id: string): Map<string, OriginRecord> {
  return new Map(Object.entries(JSON.parse(kvGet(db, 'save-origins:' + id) ?? '{}')));
}

function revision(id: string, name: string): string | undefined {
  const stat = fs.lstatSync(serverFiles.savePath(id, name), { bigint: true, throwIfNoEntry: false });
  if (stat?.isFile()) return [stat.dev, stat.ino, stat.size, stat.mtimeNs].join(':');
}

/** A file placed on disk later under the same name must not inherit an old label. */
export function knownSaveOrigins(db: DB, id: string): Map<string, Origin> {
  const current = new Map<string, Origin>();
  for (const [name, entry] of records(db, id)) {
    if (entry.revision === revision(id, name)) current.set(name, entry.origin);
  }
  return current;
}

export function recordSaveOrigin(db: DB, id: string, name: string, origin: Origin | null): void {
  db.transaction(() => {
    const values = records(db, id);
    const version = origin && revision(id, name);
    if (origin && version) values.set(name, { origin, revision: version });
    else values.delete(name);
    kvSet(db, 'save-origins:' + id, JSON.stringify(Object.fromEntries(values)));
  })();
}
