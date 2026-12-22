import type { ModpacksRepo } from '../db/modpacksRepo.js';
import { actAs } from '../lib/actor.js';
import { ConflictError } from '../lib/errors.js';
import { t } from '../lib/i18n.js';
import { getLogger } from '../lib/logger.js';
import type { TemplateDraftService } from '../services/templateDrafts.js';
import { automaticChanges, failedAttempt, isAutomatic, noChanges, type FailedUpdate, type FlaggedChanges } from '../services/templateFlags.js';

const log = getLogger('auto-updates');

interface Deps {
  /** The newest release of a mod that fits the template's Factorio. */
  latest(name: string, templateId: string): Promise<string>;
  /** Download a draft's mods and wait for them. Throws when one can't be had. */
  download(draftId: string): Promise<void>;
  /** Load the draft's mods in a throwaway Factorio: what went wrong, or null. */
  testLoad(draftId: string): Promise<string | null>;
  /** A fingerprint of everything Factorio loads for the draft. */
  revision(draftId: string): Promise<string>;
}

/**
 * For templates with "Allow automated updates" on: takes what the checks flagged (newer mods, and
 * new bookmarks on Bookmarked Mods; never a removal) through a draft of its own, checks that the
 * mods load, and publishes it. Runs after those checks, one template at a time.
 *
 * Its draft is marked (`auto_draft`) until it is published or thrown away. Someone who opens it
 * takes it over: the mark goes, and this leaves it alone.
 */
export class AutoUpdates {
  private running?: Promise<void>;
  private again = false;
  private stopped = false;

  constructor(
    private readonly packs: ModpacksRepo,
    private readonly drafts: TemplateDraftService,
    private readonly deps: Deps,
  ) {}

  /** FSM stopped part-way last time: those drafts are nobody's, and untested. Run before anything else starts. */
  cleanUp(): void {
    for (const draft of this.packs.automaticDrafts()) {
      log.info(`discarding the unfinished automatic draft of template ${draft.draft_of}`);
      this.drafts.discard(draft.id);
    }
  }

  /** FSM is stopping: what is under way ends without a result. */
  stop(): void {
    this.stopped = true;
  }

  /** Never rejects. Called while it runs, it goes round once more at the end. */
  run(): Promise<void> {
    this.again = true;
    // Its publishes are FSM's own, whoever's click started the check.
    this.running ??= actAs('FSM', async () => {
      while (this.again && !this.stopped) {
        this.again = false;
        for (const { id } of this.packs.list()) {
          if (this.stopped) return;
          await this.update(id).catch((err) => log.warn(`automated update of template ${id}`, { error: err }));
        }
      }
    }).finally(() => (this.running = undefined));
    return this.running;
  }

  private async update(id: string): Promise<void> {
    const found = this.wanted(id);
    if (!found) return;
    const failed = failedAttempt(this.packs.getById(id)!, this.packs.listMods(id));
    let versions: Record<string, string>;
    try {
      versions = Object.fromEntries(await Promise.all(found.added.map(async (n) => [n, await this.deps.latest(n, id)] as const)));
    } catch (err) {
      return this.failed(id, found, {}, this.unfinished(err), true);
    }
    // These same versions didn't work before.
    if (failed && !failed.unfinished && found.added.every((n) => failed.added[n] === versions[n])) return;
    // Looking up versions takes a moment; what is wanted may have changed.
    const changes = this.wanted(id);
    if (!changes || changes.added.some((n) => !versions[n])) return;

    const draft = this.drafts.startAutomatic(id, changes, versions);
    const ours = () => !this.stopped && isAutomatic(this.packs.getById(draft.id));
    let problem: string | null = null;
    let unfinished = false;
    try {
      await this.deps.download(draft.id);
      const tested = await this.deps.revision(draft.id);
      if (!ours()) return;
      problem = await this.deps.testLoad(draft.id);
      if (!ours()) return;
      if (!problem) {
        await this.drafts.publish(draft.id, this.note(changes, versions), tested);
        log.info(`published automated updates of template ${id}`);
        return;
      }
    } catch (err) {
      // Someone took the draft over or threw it away, it is published already, or FSM is stopping.
      if (!ours()) return;
      problem = this.unfinished(err);
      unfinished = true;
      if (!(err instanceof ConflictError)) log.warn(`automated update of template ${id} couldn't finish`, { error: err });
    }
    this.drafts.discard(draft.id);
    this.failed(id, changes, versions, problem!, unfinished);
  }

  /** What to publish for a template, if it is allowed and nobody has a draft of it. */
  private wanted(id: string): FlaggedChanges | null {
    const live = this.packs.getById(id);
    if (!live || this.packs.draftOf(id)) return null;
    const changes = automaticChanges(live, this.packs.listMods(id));
    return noChanges(changes) ? null : changes;
  }

  private unfinished(err: unknown): string {
    return t('templates.update_check_unfinished', { error: (err as Error).message });
  }

  private failed(id: string, changes: FlaggedChanges, versions: Record<string, string>, reason: string, unfinished: boolean): void {
    const updates = Object.fromEntries(changes.updates.map((u) => [u.name, u.to]));
    const added = Object.fromEntries(changes.added.map((n) => [n, versions[n] ?? null]));
    this.packs.setAutoFailed(id, JSON.stringify({ updates, added, reason, unfinished } satisfies FailedUpdate));
  }

  private note(changes: FlaggedChanges, versions: Record<string, string>): string {
    const items = [
      ...changes.updates.map((u) => t('templates.update_item', { name: u.name, from: u.from, to: u.to })),
      ...changes.added.map((n) => t('templates.added_item', { name: n, version: versions[n] })),
    ];
    return t('templates.automated_update', { changes: items.join(t('common.list_separator')) });
  }
}
