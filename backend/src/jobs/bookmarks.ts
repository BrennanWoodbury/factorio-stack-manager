import type { DB } from '../db/index.js';
import { kvJson, setKvJson } from '../db/index.js';
import type { ModpacksRepo } from '../db/modpacksRepo.js';
import { getLogger } from '../lib/logger.js';
import { Scheduled } from '../lib/schedule.js';
import { advanced } from '../services/advancedSettings.js';
import { BOOKMARKS } from '../services/builtinTemplates.js';
import { KNOWN_BUNDLED_MODS } from '../services/imageProfile.js';
import { bookmarkChangesOf } from '../services/templateFlags.js';
import { NotFoundError, ValidationError } from '../lib/errors.js';
import { t } from '../lib/i18n.js';

const log = getLogger('bookmarks');

const KV = 'bookmarks_check_json';

/** How the last look at the account's bookmarks went. */
export interface BookmarksCheck {
  checkedAt: string;
  /** Bookmarked mods found; null when the check failed. */
  bookmarks: number | null;
  /** Bookmarked mods left out, and why: not on the mod portal, or no release for the template's Factorio. */
  skipped: { name: string; reason: string }[];
  /** Bookmarked mods the mod portal didn't answer for this time; nothing was removed because of them. */
  unchecked: string[];
  /** Why the check didn't finish. */
  error: string | null;
  /** How the bookmarks differ from the template, if they do. */
  changes: Pick<BookmarkChanges, 'added' | 'removed'> | null;
}

/** Mods to add to the Bookmarked Mods template, with what they need, and mods to take out, to match the bookmarks. */
export interface BookmarkChanges {
  checkedAt: string;
  added: string[];
  removed: string[];
}

export function lastBookmarksCheck(db: DB): BookmarksCheck | null {
  const check = kvJson<BookmarksCheck | null>(db, KV, null);
  // Saved before reasons were kept: just names.
  if (check) {
    check.skipped = (check.skipped ?? []).map((s) => (typeof s === 'string' ? { name: s, reason: t('bookmarks.not_on_portal') } : s));
    check.unchecked ??= [];
    check.changes ??= null;
  }
  return check;
}

/** Why a bookmarked mod can't be used, in a few words. */
function reasonOf(err: Error): string {
  const release = /no release for Factorio ([\d.]+)/.exec(err.message);
  if (release) return t('bookmarks.no_release', { version: release[1] });
  return t('bookmarks.not_on_portal');
}

interface Deps {
  /** The account's bookmarks, or why they couldn't be read. */
  bookmarks(): Promise<{ ok: true; bookmarks: string[] } | { ok: false; error: string }>;
  /**
   * Mods a mod can't run without, not counting `have`. Throws a ValidationError or
   * NotFoundError when it can't be used (not on the portal, no release for the template's
   * Factorio); anything else is the portal not answering.
   */
  needs(name: string, have: string[], factorioTag: string): Promise<string[]>;
}

/**
 * On its schedule (Advanced settings), reads the mods bookmarked on the Factorio.com account
 * and, when they differ from the Bookmarked Mods template, flags it with what to add, with the
 * mods they need, and what to take out. It never makes or changes a draft: someone starts one
 * from the flag.
 */
export class BookmarksJob {
  private readonly every = new Scheduled('bookmarks check', () => advanced().bookmarksSchedule, () => this.run(), {
    fallback: '15 * * * *',
    firstAfterMs: 60_000,
  });
  private running?: Promise<BookmarksCheck | null>;
  /** Runs after each check, such as publishing new bookmarks where that is allowed. */
  afterRun: () => void = () => {};

  constructor(
    private readonly db: DB,
    private readonly packs: ModpacksRepo,
    private readonly deps: Deps,
  ) {}

  start(): void {
    this.every.start();
  }

  reschedule(): void {
    this.every.reschedule();
  }

  stop(): void {
    this.every.stop();
  }

  /** Check now. A check already under way is waited for instead. Never rejects: a failure is recorded. */
  run(): Promise<BookmarksCheck | null> {
    this.running ??= this.check()
      .catch((err: Error): BookmarksCheck => {
        log.warn('bookmarks check failed', { error: err });
        return { checkedAt: new Date().toISOString(), bookmarks: null, skipped: [], unchecked: [], error: t('bookmarks.check_failed', { error: err.message }), changes: null };
      })
      .then((result) => {
        if (result) setKvJson(this.db, KV, result);
        this.afterRun();
        return result;
      })
      .finally(() => (this.running = undefined));
    return this.running;
  }

  private async check(): Promise<BookmarksCheck | null> {
    const live = this.packs.getBuiltin(BOOKMARKS);
    // Ignore mod updates also stops new bookmarks coming in; the last check stays as it was.
    if (!live) return null;
    if (live.ignore_mod_updates) {
      if (live.bookmark_changes_json) this.packs.setBookmarkChanges(live.id, null);
      return null;
    }
    const checkedAt = new Date().toISOString();
    const failed = (error: string): BookmarksCheck => ({ checkedAt, bookmarks: null, skipped: [], unchecked: [], error, changes: null });
    const found = await this.deps.bookmarks();
    if (!found.ok) return failed(found.error);
    const bookmarked = [...new Set(found.bookmarks)].filter((n) => !KNOWN_BUNDLED_MODS.has(n)).sort();

    // Every bookmark, and what each needs.
    const wanted = new Set<string>();
    const skipped: BookmarksCheck['skipped'] = [];
    const unchecked: string[] = [];
    for (const name of bookmarked) {
      try {
        const needs = await this.deps.needs(name, bookmarked, live.factorio_tag);
        wanted.add(name);
        for (const n of needs) if (!KNOWN_BUNDLED_MODS.has(n)) wanted.add(n);
      } catch (err) {
        log.warn(`bookmarked mod ${name}: ${(err as Error).message}`);
        if (err instanceof ValidationError || err instanceof NotFoundError) skipped.push({ name, reason: reasonOf(err) });
        else unchecked.push(name);
      }
    }
    // The portal didn't answer for any of them: keep the template as it is.
    if (bookmarked.length > 0 && unchecked.length === bookmarked.length) {
      return { ...failed(t('bookmarks.no_answer')), unchecked };
    }

    const result: BookmarksCheck = { checkedAt, bookmarks: bookmarked.length, skipped, unchecked, error: null, changes: null };
    const mods = this.packs.listMods(live.id).map((m) => m.name).filter((n) => !KNOWN_BUNDLED_MODS.has(n));
    let added = [...wanted].filter((n) => !mods.includes(n));
    let removed = mods.filter((n) => !wanted.has(n));
    // A mod the portal didn't answer for may still be wanted, with what it needs: this run finds
    // nothing new to remove and keeps what was flagged, and the next one settles it.
    if (unchecked.length > 0) {
      const before = bookmarkChangesOf(live, this.packs.listMods(live.id));
      added = [...new Set([...added, ...(before?.added ?? [])])];
      removed = (before?.removed ?? []).filter((n) => !wanted.has(n) && !unchecked.includes(n));
    }
    const changes = added.length + removed.length > 0 ? { added: added.sort(), removed: removed.sort() } : null;
    // Told to ignore updates while this was checking.
    if (this.packs.getById(live.id)?.ignore_mod_updates) return null;
    this.packs.setBookmarkChanges(live.id, changes && JSON.stringify({ checkedAt, ...changes } satisfies BookmarkChanges));
    if (changes) log.info(`Bookmarked Mods differs from the bookmarks: ${added.length} to add, ${removed.length} to remove`);
    return { ...result, changes };
  }
}
