import type { ModpackModRow, ModpackRow } from '../db/modpacksRepo.js';
import type { ModUpdatesFound } from '../jobs/templateUpdates.js';
import type { BookmarkChanges } from '../jobs/bookmarks.js';
import { compareVersions } from './modCompat.js';

/** Changes to a template's mods that a check found and that wait for someone to put them in a draft. */
export interface FlaggedChanges {
  updates: ModUpdatesFound['updates'];
  added: string[];
  removed: string[];
}

export function noChanges(c: FlaggedChanges): boolean {
  return c.updates.length + c.added.length + c.removed.length === 0;
}

/** The newer mod versions found for a template, unless it ignores them. */
export function modUpdatesOf(row: ModpackRow): ModUpdatesFound | null {
  return row.mod_updates_json && !row.ignore_mod_updates ? (JSON.parse(row.mod_updates_json) as ModUpdatesFound) : null;
}

/** How the bookmarks differ from the template's mods as they are now, so publishing the changes clears it. */
export function bookmarkChangesOf(row: ModpackRow, mods: Pick<ModpackModRow, 'name'>[]): BookmarkChanges | null {
  if (!row.bookmark_changes_json || row.ignore_mod_updates) return null;
  const found = JSON.parse(row.bookmark_changes_json) as BookmarkChanges;
  const have = new Set(mods.map((m) => m.name));
  const added = found.added.filter((n) => !have.has(n));
  const removed = found.removed.filter((n) => have.has(n));
  return added.length + removed.length > 0 ? { ...found, added, removed } : null;
}

/** Everything flagged on a live template, as one set of changes. */
export function flaggedChanges(row: ModpackRow, mods: ModpackModRow[]): FlaggedChanges {
  const { added = [], removed = [] } = bookmarkChangesOf(row, mods) ?? {};
  const updates = (modUpdatesOf(row)?.updates ?? []).filter((u) => !removed.includes(u.name));
  return { updates, added, removed };
}

/**
 * The flagged changes an open draft doesn't have. A mod taken out of the draft, or uploaded to it,
 * needs no update. `installed` says which version a mod without a set one has.
 */
export function missingFrom(draft: ModpackModRow[], changes: FlaggedChanges, installed: () => { name: string; version: string }[]): FlaggedChanges {
  const mods = new Map(draft.map((m) => [m.name, m]));
  let files: Map<string, string> | undefined;
  const version = (m: ModpackModRow) => m.version ?? (files ??= new Map(installed().map((i) => [i.name, i.version]))).get(m.name);
  return {
    updates: changes.updates.filter((u) => {
      const m = mods.get(u.name);
      if (!m || m.uploaded) return false;
      const has = version(m);
      return !!has && compareVersions(has, u.to) < 0;
    }),
    added: changes.added.filter((n) => !mods.has(n)),
    removed: changes.removed.filter((n) => mods.has(n)),
  };
}

/** A mod list with the changes made. The mods that stay keep how they were set. */
export function withChanges(mods: ModpackModRow[], changes: FlaggedChanges): { name: string; enabled: boolean; version: string | null; uploaded?: string | null }[] {
  const to = new Map(changes.updates.map((u) => [u.name, u.to]));
  return [
    ...mods.filter((m) => !changes.removed.includes(m.name)).map((m) => ({ name: m.name, enabled: m.enabled === 1, version: to.get(m.name) ?? m.version, uploaded: m.uploaded })),
    ...changes.added.map((name) => ({ name, enabled: true, version: null })),
  ];
}
