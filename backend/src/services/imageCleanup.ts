import { kvGet, kvSet, type DB } from '../db/index.js';
import { getLogger } from '../lib/logger.js';
import { advanced } from './advancedSettings.js';

const log = getLogger('images');

const KV = 'image_unused_since_json';

/** A Factorio image here, by its names (none when it lost its last one). */
export interface FactorioImage {
  id: string;
  tags: string[];
  size: number;
  version?: string;
}

export interface UnusedImage extends FactorioImage {
  /** When FSM first saw that nothing uses it. */
  unusedSince: number;
}

export interface CleanUpResult {
  removed: number;
  freedBytes: number;
  failed: { image: string; error: string }[];
}

interface Deps {
  /** The Factorio images here, of the configured repository. */
  images(): Promise<FactorioImage[]>;
  /** IDs of the images any container uses, running or not. */
  imagesInContainers(): Promise<Set<string>>;
  /** The image names servers, templates and drafts use. */
  wanted(): Set<string>;
  remove(image: FactorioImage): Promise<void>;
}

/** Docker Hub names show up with and without their registry. */
export const sameName = (name: string) => name.replace(/^docker\.io\//, '').replace(/^library\//, '');

/**
 * Removes Factorio images nothing uses any more. Each new Stable or Experimental
 * release leaves the old one behind, and one that lost its last name shows as orphaned
 * on the host. An image counts as used while a server, template or draft names it, or
 * any container runs from it; one that stays unused for the days set under Advanced
 * settings is removed on the update check, and Clean up removes them all now.
 */
export class ImageCleanup {
  private busy?: Promise<unknown>;

  constructor(private readonly db: DB, private readonly deps: Deps) {}

  /** The images nothing uses now, with when that was first seen. */
  async unused(): Promise<UnusedImage[]> {
    const [images, inContainers] = await Promise.all([this.deps.images(), this.deps.imagesInContainers()]);
    const wanted = new Set([...this.deps.wanted()].map(sameName));
    const unused = images.filter((i) => !inContainers.has(i.id) && !i.tags.some((t) => wanted.has(sameName(t))));
    const seen = this.seen();
    const now = Date.now();
    const next = Object.fromEntries(unused.map((i) => [i.id, seen[i.id] ?? now]));
    kvSet(this.db, KV, JSON.stringify(next));
    return unused.map((i) => ({ ...i, unusedSince: next[i.id] }));
  }

  /** Remove the images that have been unused for long enough. */
  sweep(): Promise<CleanUpResult> {
    return this.once(async () => {
      const before = Date.now() - advanced(this.db).unusedImageDays * 86_400_000;
      return this.remove((await this.unused()).filter((i) => i.unusedSince <= before));
    });
  }

  /** Remove every image nothing uses now. */
  cleanUp(): Promise<CleanUpResult> {
    return this.once(async () => this.remove(await this.unused()));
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

  private seen(): Record<string, number> {
    try {
      return JSON.parse(kvGet(this.db, KV) ?? '{}') as Record<string, number>;
    } catch {
      return {};
    }
  }

  private async remove(images: UnusedImage[]): Promise<CleanUpResult> {
    const out: CleanUpResult = { removed: 0, freedBytes: 0, failed: [] };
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
