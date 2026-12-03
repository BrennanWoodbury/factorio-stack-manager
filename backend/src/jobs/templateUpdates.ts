import type { ModpackRow, ModpacksRepo } from '../db/modpacksRepo.js';
import type { ServersRepo } from '../db/serversRepo.js';
import { getLogger } from '../lib/logger.js';
import { followsReleases, runTag } from '../services/factorioVersions.js';
import type { ImageProfile } from '../services/imageProfile.js';
import { describeProblems, validateModSet, type InstalledMod, type ModListEntry } from '../services/modCompat.js';
import type { TemplateEvents } from '../db/templateEvents.js';

const log = getLogger('template-updates');
const EVERY_MS = 60 * 60_000;

export interface HeldUpdate {
  version: string;
  reason: string;
  /** The published files it was checked with. */
  folder: string;
  /** The check itself couldn't finish, so try again. */
  unfinished?: boolean;
}

interface Deps {
  image(tag: string): string;
  pull(image: string): Promise<void>;
  peek(image: string): Promise<ImageProfile | null>;
  /** Make `version` name an image that is already here. */
  nameImage(from: string, version: string): Promise<void>;
  mods(templateId: string): { list: ModListEntry[]; installed: InstalledMod[] };
  testLoad(templateId: string, image: string): Promise<string | null>;
}

/**
 * Moves templates that follow Stable or Experimental to new Factorio releases, once their
 * mods are known to work with them. Servers run the exact version recorded here, so a
 * start or a crash can't bring in an untested one.
 */
export class TemplateUpdateJob {
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(
    private readonly packs: ModpacksRepo,
    private readonly servers: ServersRepo,
    private readonly events: TemplateEvents,
    private readonly deps: Deps,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.run(), EVERY_MS);
    this.timer.unref();
    void this.run();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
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
      }
    })().finally(() => (this.running = undefined));
    return this.running;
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
      reason = problems.length > 0 ? describeProblems(problems) : await this.deps.testLoad(t.id, image);
    } catch (err) {
      unfinished = true;
      reason = `The check couldn't finish: ${(err as Error).message}`;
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
    this.packs.update(t.id, { resolved_tag: version, held_json: null });
    for (const s of linked) this.servers.update(s.id, { factorio_tag: version } as never);
    if (t.resolved_tag) this.events.add(t.id, `Factorio ${from} → ${version}`);
  }
}
