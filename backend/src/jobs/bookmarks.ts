import type { DB } from '../db/index.js';
import { kvJson, setKvJson } from '../db/index.js';
import type { ModpacksRepo } from '../db/modpacksRepo.js';
import { getLogger } from '../lib/logger.js';
import { Scheduled } from '../lib/schedule.js';
import { advanced } from '../services/advancedSettings.js';
import { BOOKMARKS } from '../services/builtinTemplates.js';
import { KNOWN_BUNDLED_MODS } from '../services/imageProfile.js';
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
  /** The note of the draft it made or updated, if it did. */
  draft: string | null;
}

export function lastBookmarksCheck(db: DB): BookmarksCheck | null {
  const check = kvJson<BookmarksCheck | null>(db, KV, null);
  // Saved before reasons were kept: just names.
  if (check) {
    check.skipped = (check.skipped ?? []).map((s) => (typeof s === 'string' ? { name: s, reason: t('bookmarks.not_on_portal') } : s));
    check.unchecked ??= [];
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
  /** The template's draft, made from its live version when there is none. */
  openDraft(id: string): { id: string };
  /** The draft's mods changed: its test no longer counts, and its files are fetched. */
  modsChanged(draftId: string): void;
}

/**
 * On its schedule (Advanced settings), reads the mods bookmarked on the Factorio.com account
 * and, when they differ from the Bookmarked Mods template, puts them in its draft with the
 * mods they need. Nothing goes live until someone tests and publishes the draft.
 */
export class BookmarksJob {
  private readonly every = new Scheduled('bookmarks check', () => advanced().bookmarksSchedule, () => this.run(), {
    fallback: '15 * * * *',
    firstAfterMs: 60_000,
  });
  private running?: Promise<BookmarksCheck | null>;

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
        return { checkedAt: new Date().toISOString(), bookmarks: null, skipped: [], unchecked: [], error: t('bookmarks.check_failed', { error: err.message }), draft: null };
      })
      .then((result) => {
        if (result) setKvJson(this.db, KV, result);
        return result;
      })
      .finally(() => (this.running = undefined));
    return this.running;
  }

  private async check(): Promise<BookmarksCheck | null> {
    const live = this.packs.getBuiltin(BOOKMARKS);
    // Ignore mod updates also stops new bookmarks coming in; the last check stays as it was.
    if (!live || live.ignore_mod_updates) return null;
    const checkedAt = new Date().toISOString();
    const failed = (error: string): BookmarksCheck => ({ checkedAt, bookmarks: null, skipped: [], unchecked: [], error, draft: null });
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

    const result: BookmarksCheck = { checkedAt, bookmarks: bookmarked.length, skipped, unchecked, error: null, draft: null };
    // Compared with the draft when there is one, so an unchanged draft is left alone.
    const current = this.packs.draftOf(live.id) ?? live;
    const theirs = (id: string) => this.packs.listMods(id).filter((m) => !KNOWN_BUNDLED_MODS.has(m.name));
    const have = new Set(theirs(current.id).map((m) => m.name));
    // A mod the portal didn't answer for may still be wanted, with what it needs: this run
    // only adds, and the next one removes what has really gone.
    if (unchecked.length > 0) for (const n of have) wanted.add(n);
    if (have.size === wanted.size && [...wanted].every((n) => have.has(n))) return result;

    const draft = this.deps.openDraft(live.id);
    const before = this.packs.listMods(draft.id);
    const mods = [
      // The official expansions and any mod staying keep how they were set.
      ...before.filter((m) => KNOWN_BUNDLED_MODS.has(m.name) || wanted.has(m.name)).map((m) => ({ ...m, enabled: m.enabled === 1 })),
      ...[...wanted].filter((n) => !before.some((m) => m.name === n)).map((name) => ({ name, enabled: true, version: null })),
    ];
    this.packs.replaceMods(draft.id, mods);
    // The note says what changed from the live version.
    const published = new Set(theirs(live.id).map((m) => m.name));
    const added = [...wanted].filter((n) => !published.has(n)).sort();
    const removed = [...published].filter((n) => !wanted.has(n)).sort();
    const note = ['Bookmarks changed', added.length > 0 && `added ${added.join(', ')}`, removed.length > 0 && `removed ${removed.join(', ')}`]
      .filter(Boolean)
      .join('; ')
      .replace('changed; ', 'changed: ')
      .slice(0, 1000);
    this.packs.update(draft.id, { draft_note: note });
    this.deps.modsChanged(draft.id);
    log.info(`Bookmarked Mods: ${note}`);
    return { ...result, draft: note };
  }
}
