import type { ModpackRow, ModpacksRepo } from '../db/modpacksRepo.js';
import type { ServersRepo } from '../db/serversRepo.js';
import { getLogger } from '../lib/logger.js';
import { followsReleases, runTag } from '../services/factorioVersions.js';
import { KNOWN_BUNDLED_MODS, type ImageProfile } from '../services/imageProfile.js';
import { describeProblems, validateModSet, type InstalledMod, type ModListEntry } from '../services/modCompat.js';
import type { TemplateEvents } from '../db/templateEvents.js';
import { advanced } from '../services/advancedSettings.js';
import { Scheduled } from '../lib/schedule.js';
import { t as translate } from '../lib/i18n.js';

const log = getLogger('template-updates');

export interface HeldUpdate {
  version: string;
  reason: string;
  /** The published files it was checked with. */
  folder: string;
  /** The check itself couldn't finish, so try again. */
  unfinished?: boolean;
}

/** Newer releases of a template's mods, as the job last found them. */
export interface ModUpdatesFound {
  checkedAt: string;
  updates: { name: string; from: string; to: string }[];
}

interface Deps {
  image(tag: string): string;
  pull(image: string): Promise<void>;
  peek(image: string): Promise<ImageProfile | null>;
  /** Make `version` name an image that is already here. */
  nameImage(from: string, version: string): Promise<boolean | void>;
  mods(templateId: string): { list: ModListEntry[]; installed: InstalledMod[] };
  testLoad(templateId: string, image: string): Promise<string | null>;
  /** Newer mod releases that fit the template's Factorio version. */
  modUpdates(templateId: string): Promise<{ updates: ModUpdatesFound['updates']; unchecked: string[] }>;
}

/**
 * On the update check interval (Advanced settings), for each published template: moves the ones that follow Stable or
 * Experimental to new Factorio releases, once their mods are known to work with them, and
 * looks for newer releases of their mods. Servers run the exact version recorded here, so
 * a start or a crash can't bring in an untested one. A template pinned to an exact version
 * never moves; one that ignores mod updates is never flagged for them.
 */
export class TemplateUpdateJob {
  private readonly every = new Scheduled('template update check', () => advanced().templateUpdateSchedule, () => this.run(), { fallback: '*/30 * * * *' });
  private running?: Promise<void>;
  /** Runs after each check, such as removing images nothing uses any more. */
  afterRun: () => Promise<unknown> = async () => {};

  constructor(
    private readonly packs: ModpacksRepo,
    private readonly servers: ServersRepo,
    private readonly events: TemplateEvents,
    private readonly deps: Deps,
  ) {}

  start(): void {
    this.every.start();
  }

  /** Wait the current interval again, as after it changes. */
  reschedule(): void {
    this.every.reschedule();
  }

  stop(): void {
    this.every.stop();
  }

  run(): Promise<void> {
    this.running ??= (async () => {
      const pulled = new Set<string>();
      for (const t of this.packs.list()) {
        try {
          await this.check(t, pulled);
        } catch (err) {
          log.warn(`update check for template ${t.id}`, { error: err });
        }
        try {
          await this.checkMods(t);
        } catch (err) {
          log.warn(`mod update check for template ${t.id}`, { error: err });
        }
      }
      await this.afterRun().catch((err) => log.warn('after the update check', { error: err }));
    })().finally(() => (this.running = undefined));
    return this.running;
  }

  /** Flag newer releases of a live template's mods, unless it ignores them. */
  async checkMods(t: ModpackRow): Promise<void> {
    if (!t.published || t.draft_of) return;
    if (t.ignore_mod_updates) {
      if (t.mod_updates_json) this.packs.setModUpdates(t.id, null);
      return;
    }
    const { updates, unchecked } = await this.deps.modUpdates(t.id);
    // The mod site didn't answer for some, so keep what was found before for those.
    const before = t.mod_updates_json ? (JSON.parse(t.mod_updates_json) as ModUpdatesFound).updates : [];
    const kept = before.filter((u) => unchecked.includes(u.name) && !updates.some((n) => n.name === u.name));
    const all = [...updates, ...kept].sort((a, b) => a.name.localeCompare(b.name));
    const now = this.packs.getById(t.id);
    // Changed while it was checking: the next run looks again.
    if (!now || now.updated_at !== t.updated_at || now.ignore_mod_updates) return;
    this.packs.setModUpdates(t.id, all.length > 0 ? JSON.stringify({ checkedAt: new Date().toISOString(), updates: all } satisfies ModUpdatesFound) : null);
  }

  /**
   * A server is about to start. If its template follows Stable or Experimental and has no exact
   * version yet, as on a fresh install, record the one it would run. Otherwise the next check
   * would record it, and the running server would look like it has an update.
   */
  async recordFirstVersion(serverId: string): Promise<void> {
    const server = this.servers.getById(serverId);
    const id = server?.modpack_mounted === 1 ? server.applied_modpack_id : null;
    const unset = () => {
      const t = id ? this.packs.getById(id) : undefined;
      return t?.published && !t.draft_of && followsReleases(t.factorio_tag) && !t.resolved_tag && !t.held_json ? t : null;
    };
    const t = unset();
    if (!t) return;
    const image = this.deps.image(t.factorio_tag);
    // Without the registry, the copy that is already here is the one the server runs.
    await this.deps.pull(image).catch((err: Error) => log.warn(`pull ${image}`, { error: err }));
    const version = (await this.deps.peek(image))?.gameVersion;
    if (!version || !/^\d+\.\d+\.\d+$/.test(version)) return;
    if ((await this.deps.nameImage(image, version)) === false) return;
    // Changed, or recorded by an update check, in the meantime.
    if (unset()?.factorio_tag === t.factorio_tag) this.moveTo(t.id, version);
  }

  /** The template and its servers run this version from now on. */
  private moveTo(templateId: string, version: string): void {
    this.packs.update(templateId, { resolved_tag: version, held_json: null });
    for (const s of this.servers.listByModpack(templateId)) {
      if (s.modpack_mounted === 1) this.servers.update(s.id, { factorio_tag: version } as never);
    }
  }

  async check(t: ModpackRow, pulled = new Set<string>()): Promise<void> {
    if (!t.published || t.draft_of || !followsReleases(t.factorio_tag)) return;
    const image = this.deps.image(t.factorio_tag);
    const linked = this.servers.listByModpack(t.id).filter((s) => s.modpack_mounted === 1);
    // A release is a large download, so only for templates something runs.
    if (linked.length > 0 && !pulled.has(image)) {
      pulled.add(image);
      await this.deps.pull(image).catch((err: Error) => log.warn(`pull ${image}`, { error: err }));
    }
    const profile = await this.deps.peek(image);
    if (!profile || !/^\d+\.\d+\.\d+$/.test(profile.gameVersion)) return;
    const version = profile.gameVersion;
    const from = runTag(t);
    if (from === version) {
      if (t.held_json) this.packs.update(t.id, { held_json: null });
      return;
    }
    const folder = t.folder ?? t.id;
    const held = t.held_json ? (JSON.parse(t.held_json) as HeldUpdate) : null;
    if (held && held.version === version && held.folder === folder && !held.unfinished) return;

    let reason: string | null = null;
    let unfinished = false;
    try {
      const { list, installed } = this.deps.mods(t.id);
      const problems = validateModSet(list, installed, profile);
      // Factorio's own mods always load with the release they ship in, so there is nothing to
      // test without others. Read from the template, as its mods folder may not be there yet.
      const hasMods = this.packs.listMods(t.id).some((m) => m.enabled === 1 && !KNOWN_BUNDLED_MODS.has(m.name));
      if (problems.length > 0) reason = describeProblems(problems);
      else if (hasMods) reason = await this.deps.testLoad(t.id, image);
    } catch (err) {
      unfinished = true;
      reason = translate('templates.update_check_unfinished', { error: (err as Error).message });
    }
    // Published again while this was checking: that version needs its own check.
    const now = this.packs.getById(t.id);
    if (!now || now.factorio_tag !== t.factorio_tag || (now.folder ?? now.id) !== folder) return;
    // The tag can move while it is being tested; what it points at now is untested.
    if ((await this.deps.peek(image))?.imageId !== profile.imageId) return;
    if (reason) {
      this.packs.update(t.id, { held_json: JSON.stringify({ version, reason, folder, unfinished } satisfies HeldUpdate) });
      return;
    }
    await this.deps.nameImage(image, version);
    this.moveTo(t.id, version);
    if (t.resolved_tag) this.events.add(t.id, `Factorio ${from} → ${version}`);
  }
}
