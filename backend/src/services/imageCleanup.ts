import type { DB } from '../db/index.js';
import { getLogger } from '../lib/logger.js';
import { defaultTemplateId } from './globalDefaults.js';
import { runTag } from './factorioVersions.js';

const log = getLogger('images');

/** A Factorio image here, by its names (none when it lost its last one). */
export interface FactorioImage {
  id: string;
  tags: string[];
  size: number;
  version?: string;
}

export interface CleanUpResult {
  removed: number;
  freedBytes: number;
  failed: { image: string; error: string }[];
  /** Empty Docker volumes left behind by short-lived containers, removed. */
  volumesRemoved: number;
}

/** A Docker volume no container uses, running or stopped. */
export interface UnusedVolume {
  name: string;
  /** Docker made it for a container, rather than someone naming it. */
  anonymous: boolean;
  /** In bytes; null when Docker doesn't know. */
  size: number | null;
  /** A container took it since it was listed. */
  inUse: boolean;
}

/**
 * The volumes safe to remove on a Docker host other programs share: anonymous, used by no
 * container and empty. Docker can't say which program made an anonymous volume, so an empty one
 * is the only kind that can go without risking someone's data. Named volumes always stay.
 */
export const leftoverVolumes = (volumes: UnusedVolume[]) =>
  volumes.filter((v) => v.anonymous && !v.inUse && v.size === 0);

interface Deps {
  /** The Factorio images here, of the configured repository. */
  images(): Promise<FactorioImage[]>;
  /** IDs of the images any container uses, running or not. */
  imagesInContainers(): Promise<Set<string>>;
  /** The image names servers and template drafts use (see tagsInUse). */
  wanted(): Set<string>;
  remove(image: FactorioImage): Promise<void>;
  /** The Docker volumes no container uses (see leftoverVolumes for which go). */
  unusedVolumes(): Promise<UnusedVolume[]>;
  removeVolume(name: string): Promise<void>;
  /** How many anonymous volumes no container uses, without asking their sizes. */
  anonymousUnusedVolumeCount(): Promise<number>;
  /** Whether another FSM install has containers on this Docker host. */
  otherInstallHere(): Promise<boolean>;
  /** IDs of the images this install's own containers use. */
  imagesInOwnContainers(): Promise<Set<string>>;
  /** IDs of images this install has used, kept between runs, and a way to keep them. */
  remembered(): string[];
  remember(ids: string[]): void;
}

/**
 * The Factorio tags something here needs: every server's, the versions of template drafts
 * being edited and tested, the default template's (downloaded at startup, ready for the next
 * new server), and those of templates new servers are waiting for. Any other published
 * template's version isn't one on its own: its servers name it, and with none, its image is
 * fetched again when a server is made from it or it's tested. So an unused template (a
 * built-in Experimental one) doesn't keep a large image on the host.
 */
export function tagsInUse(db: DB): (string | null)[] {
  const next = db
    .prepare<{ factorio_tag: string; resolved_tag: string | null }>(
      `SELECT factorio_tag, resolved_tag FROM modpacks WHERE id = ? OR id IN
        (SELECT CASE WHEN json_valid(draft_state_json) THEN json_extract(draft_state_json, '$.chosenTemplateId') END FROM servers)`,
    )
    .all(defaultTemplateId(db));
  return [
    ...next.map((template) => ({ tag: runTag(template) })),
    ...db.prepare<{ tag: string | null }>('SELECT factorio_tag AS tag FROM servers').all(),
    ...db
      .prepare<{ tag: string | null }>(
        'SELECT factorio_tag AS tag FROM modpacks WHERE draft_of IS NOT NULL UNION SELECT resolved_tag FROM modpacks WHERE draft_of IS NOT NULL',
      )
      .all(),
  ].map((r) => r.tag);
}

/** Docker Hub names show up with and without their registry. */
export const sameName = (name: string) => name.replace(/^docker\.io\//, '').replace(/^library\//, '');

/**
 * Removes Factorio images nothing uses any more. Each new Stable or Experimental
 * release leaves the old one behind, and one that lost its last name shows as orphaned
 * on the host. An image counts as used while a server or template draft names it
 * (`tagsInUse`), or any container runs from it. The rest are removed on each update check, and Clean up
 * removes them right away.
 *
 * Another FSM on the same Docker host may want an image this one doesn't name. So this
 * install remembers the images it has used (named, or run by its containers), and while
 * another install has containers here it removes only those.
 *
 * Each clean-up also removes the empty volumes Docker made for short-lived containers
 * (`leftoverVolumes`). FSM now removes them with their containers; older versions left them behind.
 */
export class ImageCleanup {
  private busy?: Promise<unknown>;

  constructor(private readonly deps: Deps) {}

  /** The images nothing uses now. */
  async unused(): Promise<FactorioImage[]> {
    const [images, inContainers, own, shared] = await Promise.all([
      this.deps.images(), this.deps.imagesInContainers(), this.deps.imagesInOwnContainers(), this.deps.otherInstallHere(),
    ]);
    const wanted = new Set([...this.deps.wanted()].map(sameName));
    const named = (i: FactorioImage) => i.tags.some((t) => wanted.has(sameName(t)));
    // What this install has used: kept from before, plus what it names or runs now. Images gone from the host are forgotten.
    const here = new Set(images.map((i) => i.id));
    const mine = new Set([...this.deps.remembered(), ...images.filter(named).map((i) => i.id), ...own].filter((id) => here.has(id)));
    this.deps.remember([...mine]);
    return images.filter((i) => !inContainers.has(i.id) && !named(i) && (!shared || mine.has(i.id)));
  }

  /** Volumes a clean-up may remove (anonymous and unused; empty is checked when it runs). 0 when Docker can't say. */
  async volumesLeft(): Promise<number> {
    try {
      return await this.deps.anonymousUnusedVolumeCount();
    } catch (err) {
      log.warn("couldn't list Docker volumes", { error: err });
      return 0;
    }
  }

  /** Remove every image nothing uses now, and the empty volumes left behind. */
  cleanUp(): Promise<CleanUpResult> {
    return this.once(async () => ({ ...(await this.remove(await this.unused())), volumesRemoved: await this.removeVolumes() }));
  }

  /** A volume that can't be listed or removed is logged and skipped: it never fails the clean-up. */
  private async removeVolumes(): Promise<number> {
    let volumes: UnusedVolume[];
    try {
      volumes = leftoverVolumes(await this.deps.unusedVolumes());
    } catch (err) {
      log.warn("couldn't list Docker volumes", { error: err });
      return 0;
    }
    let removed = 0;
    for (const volume of volumes) {
      try {
        await this.deps.removeVolume(volume.name);
        removed += 1;
      } catch (err) {
        log.warn(`couldn't remove empty volume ${volume.name}`, { error: err });
      }
    }
    if (removed > 0) log.info(`removed ${removed} empty Docker volume${removed === 1 ? '' : 's'} left by short-lived containers`);
    return removed;
  }

  private async once(run: () => Promise<CleanUpResult>): Promise<CleanUpResult> {
    while (this.busy) await this.busy.catch(() => {});
    const p = run();
    this.busy = p;
    try {
      return await p;
    } finally {
      this.busy = undefined;
    }
  }

  private async remove(images: FactorioImage[]): Promise<Omit<CleanUpResult, 'volumesRemoved'>> {
    const out: Omit<CleanUpResult, 'volumesRemoved'> = { removed: 0, freedBytes: 0, failed: [] };
    for (const image of images) {
      const label = image.tags[0] ?? (image.version ? `Factorio ${image.version} (no name)` : image.id.slice(7, 19));
      try {
        await this.deps.remove(image);
        out.removed += 1;
        out.freedBytes += image.size;
        log.info(`removed unused image ${label}`);
      } catch (err) {
        out.failed.push({ image: label, error: (err as Error).message });
        log.warn(`couldn't remove unused image ${label}`, { error: err });
      }
    }
    // Removed ones drop out of the list the next time it's read.
    return out;
  }
}
