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

/** Whether a draft is FSM's own, for an automated update, and not someone's (yet). */
export function isAutomatic(draft: ModpackRow | undefined): boolean {
  return draft?.auto_draft === 1;
}

/** The updates FSM last tried by itself, and why it didn't publish them. */
export interface FailedUpdate {
  /** Each updated mod and the version it was going to. */
  updates: Record<string, string>;
  /** Each added mod and the version tried; null when that wasn't known yet. */
  added: Record<string, string | null>;
  reason: string;
  /** It couldn't be tested, so the next check tries again. */
  unfinished: boolean;
}

/**
 * The part of what is flagged that FSM may publish by itself: newer versions of mods that are on,
 * and new bookmarks with what they need. Never a removal. Empty unless the template allows it.
 */
export function automaticChanges(row: ModpackRow, mods: ModpackModRow[]): FlaggedChanges {
  if (!row.automated_updates || row.draft_of || !row.published) return { updates: [], added: [], removed: [] };
  const on = new Set(mods.filter((m) => m.enabled === 1).map((m) => m.name));
  return {
    updates: (modUpdatesOf(row)?.updates ?? []).filter((u) => on.has(u.name)),
    added: bookmarkChangesOf(row, mods)?.added ?? [],
    removed: [],
  };
}

/** Why FSM didn't publish what is flagged now, if it tried exactly that. */
export function failedAttempt(row: ModpackRow, mods: ModpackModRow[]): FailedUpdate | null {
  if (!row.auto_failed_json) return null;
  const failed = JSON.parse(row.auto_failed_json) as FailedUpdate;
  const { updates, added } = automaticChanges(row, mods);
  const same = updates.length === Object.keys(failed.updates).length && updates.every((u) => failed.updates[u.name] === u.to)
    && added.length === Object.keys(failed.added).length && added.every((n) => n in failed.added);
  return same && updates.length + added.length > 0 ? failed : null;
}

/** What is flagged and left for someone: all of it, unless FSM is going to publish some of it by itself. */
export function leftForSomeone(row: ModpackRow, mods: ModpackModRow[]): FlaggedChanges {
  const flagged = flaggedChanges(row, mods);
  if (failedAttempt(row, mods)) return flagged;
  const own = automaticChanges(row, mods);
  return {
    updates: flagged.updates.filter((u) => !own.updates.some((o) => o.name === u.name)),
    added: flagged.added.filter((n) => !own.added.includes(n)),
    removed: flagged.removed,
  };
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
