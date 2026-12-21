import fs from 'node:fs';
import path from 'node:path';
import { serversDir } from '../config.js';
import type { ModpacksRepo } from '../db/modpacksRepo.js';
import { DockerError, NotFoundError, ValidationError } from '../lib/errors.js';
import type { DockerService } from './dockerService.js';
import { runTag } from './factorioVersions.js';
import { describeProblems, validateModSet } from './modCompat.js';
import type { ModService } from './modService.js';
import type { PackModsService } from './packMods.js';
import type { PreviewPool } from './previewPool.js';
import { serverFiles } from './serverFiles.js';
import { msg, t } from '../lib/i18n.js';

export interface PackControl {
  key: string;
  richness: boolean;
  category: string;
}
export interface PackPlanet {
  key: string;
  controls: PackControl[];
}
export interface PackWorldGen {
  planets: PackPlanet[];
}

interface RawWorldGen {
  controls: (PackControl & { order: string })[];
  planets: { key: string; order: string; controls: string[] }[];
}

const byOrder = (a: { key: string; order: string }, b: { key: string; order: string }) =>
  a.order < b.order ? -1 : a.order > b.order ? 1 : a.key < b.key ? -1 : 1;

/** Group Factorio's report by planet, in the game's own order. */
export function groupWorldGen(raw: RawWorldGen): PackWorldGen {
  const list = <T>(v: T[]): T[] => (Array.isArray(v) ? v : []); // Lua writes {} for an empty list
  const controls = list(raw.controls).sort(byOrder);
  const pick = (want: (key: string) => boolean): PackControl[] =>
    controls.filter((c) => want(c.key)).map(({ key, richness, category }) => ({ key, richness, category }));
  const planets = list(raw.planets)
    .sort(byOrder)
    .map((p) => {
      const keys = new Set(list(p.controls));
      return { key: p.key, controls: pick((k) => keys.has(k)) };
    });
  return { planets };
}

/** Drop controls the pack doesn't define, e.g. after a mod was removed from it. */
export function keepKnownControls(settings: Record<string, unknown>, schema: PackWorldGen): Record<string, unknown> {
  const controls = settings.autoplace_controls;
  if (typeof controls !== 'object' || controls === null) return settings;
  const known = new Set(schema.planets.flatMap((p) => p.controls.map((c) => c.key)));
  return {
    ...settings,
    autoplace_controls: Object.fromEntries(Object.entries(controls).filter(([k]) => known.has(k))),
  };
}

/**
 * World generation for a modpack: which planets and sliders its mods define, and map
 * previews with those mods loaded. Runs in the pack's warm container (PreviewPool)
 * on the pack's own mods folder.
 */
export class PackWorldGenService {
  private readonly schemas = new Map<string, { revision: string; schema: Promise<PackWorldGen> }>();
  /** Recent pictures, so a planet whose settings didn't change isn't drawn again. */
  private readonly pictures = new Map<string, Buffer>();

  constructor(
    private readonly docker: DockerService,
    private readonly mods: ModService,
    private readonly packs: ModpacksRepo,
    private readonly packMods: PackModsService,
    private readonly pool: PreviewPool,
  ) {}

  /** `once` for a background job, such as making a server's world: see PreviewPool. */
  async schema(packId: string, { once = false } = {}): Promise<PackWorldGen> {
    const { pack, revision } = await this.ready(packId);
    return this.schemaAt(pack, revision, once);
  }

  async preview(
    packId: string,
    opts: { settings: Record<string, unknown>; planet?: string; seed?: number; size?: number; signal?: AbortSignal },
  ): Promise<{ png: Buffer; revision: string }> {
    const { pack, revision } = await this.ready(packId);
    const schema = await this.schemaAt(pack, revision);
    const settings = keepKnownControls(opts.settings, schema);
    const key = JSON.stringify([packId, revision, opts.planet, opts.seed, opts.size, onlyPlanet(settings, schema, opts.planet)]);
    const seen = this.pictures.get(key);
    if (seen) return { png: seen, revision };
    const png = await this.pool.run(pack, revision, {
      what: `Drawing a map preview${opts.planet ? ` (${opts.planet})` : ''}`,
      signal: opts.signal,
      prepare: (dir, inside) => {
        fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(settings));
        const args = [
          '--generate-map-preview', `${inside}/out.png`,
          '--map-preview-size', String(opts.size ?? 1024),
          '--map-gen-settings', `${inside}/settings.json`,
        ];
        if (opts.planet) args.push('--map-preview-planet', opts.planet);
        if (opts.seed !== undefined) args.push('--map-gen-seed', String(opts.seed));
        return args;
      },
      collect: ({ exitCode, logs }, dir) => {
        const out = path.join(dir, 'out.png');
        if (exitCode !== 0 || !fs.existsSync(out)) {
          throw new DockerError(t('templates.errors.preview_failed', { code: exitCode, logs: logs.slice(-500) }));
        }
        return fs.readFileSync(out);
      },
    });
    this.pictures.set(key, png);
    for (const old of this.pictures.keys()) {
      if (this.pictures.size <= 40) break;
      this.pictures.delete(old);
    }
    return { png, revision };
  }

  /**
   * Make a throwaway world with the pack's mods, which also runs their start-up code.
   * Returns what went wrong, or null. `image` tries a different Factorio version.
   * Nobody is waiting to see it, so its container closes when the test ends.
   */
  async testLoad(packId: string, image?: string): Promise<string | null> {
    const ready = await this.ready(packId).catch((err: unknown) => {
      // Mods that can't go together is an answer, not a failed test.
      if (err instanceof ValidationError) return err.message;
      throw err;
    });
    if (typeof ready === 'string') return ready;
    const pack = image ? { ...ready.pack, image } : ready.pack;
    return this.pool.run(pack, ready.revision, {
      what: t('containers.testing_mods'),
      once: true,
      prepare: (_dir, inside) => ['--create', `${inside}/test.zip`],
      collect: ({ exitCode, logs }, dir) => {
        if (exitCode === 0 && fs.existsSync(path.join(dir, 'test.zip'))) return null;
        const at = logs.search(/^.*\bError[: ]/m);
        const text = (at >= 0 ? logs.slice(at) : logs.slice(-400)).split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 5).join('\n');
        return exitCode === 124 ? t('templates.errors.mods_load_slow') : text || t('templates.errors.factorio_exit', { code: exitCode });
      },
    });
  }

  /** Remove a deleted pack's container and scratch folder. */
  forget(packId: string): void {
    void this.pool.stop(packId).then(() =>
      fs.rmSync(path.join(serversDir, `preview-${packId}`), { recursive: true, force: true }),
    );
  }

  /** Scratch folders hold nothing worth keeping between runs. */
  cleanScratch(): void {
    if (!fs.existsSync(serversDir)) return;
    for (const dir of fs.readdirSync(serversDir)) {
      if (/^preview-[0-9a-f]{8}(-|$)/.test(dir)) fs.rmSync(path.join(serversDir, dir), { recursive: true, force: true });
    }
  }

  /** The pack's mods are downloaded and form a set Factorio will load. */
  private async ready(packId: string) {
    const row = this.packs.getById(packId);
    if (!row) throw new NotFoundError(msg('things.template'));
    await this.packMods.ensure(packId);
    const id = this.packMods.storageId(packId);
    const problems = validateModSet(
      serverFiles.readModList(id),
      this.mods.installedMods(id),
      await this.packMods.profile(row),
    );
    if (problems.length > 0) throw new ValidationError(describeProblems(problems));
    return {
      pack: { id: packId, name: row.name, image: this.docker.imageFor({ factorio_tag: runTag(row) }) },
      revision: this.packMods.revision(packId),
    };
  }

  private schemaAt(pack: { id: string; name: string; image: string }, revision: string, once = false): Promise<PackWorldGen> {
    const cached = this.schemas.get(pack.id);
    if (cached?.revision === revision) return cached.schema;
    const schema = this.pool.run(pack, revision, {
      what: t('containers.reading_planets'),
      once,
      prepare: (dir, inside) => {
        serverFiles.writeWorldGenScenario(dir);
        return ['--start-server-load-scenario', 'ftm-worldgen', '--server-settings', `${inside}/server-settings.json`];
      },
      collect: ({ logs }) => {
        const json = /FTM_BEGIN([\s\S]*?)FTM_END/.exec(logs)?.[1];
        if (!json) throw new DockerError(t('templates.errors.world_settings_unreadable', { logs: logs.slice(-400) }));
        return groupWorldGen(JSON.parse(json) as RawWorldGen);
      },
    });
    const entry = { revision, schema };
    this.schemas.set(pack.id, entry);
    schema.catch(() => {
      if (this.schemas.get(pack.id) === entry) this.schemas.delete(pack.id);
    });
    return schema;
  }
}

/** The settings that can change one planet's picture: other planets' sliders can't. */
function onlyPlanet(settings: Record<string, unknown>, schema: PackWorldGen, planet?: string): unknown {
  const controls = settings.autoplace_controls;
  const mine = schema.planets.find((p) => p.key === planet);
  if (!mine || typeof controls !== 'object' || controls === null) return settings;
  const keys = new Set(mine.controls.map((c) => c.key));
  return {
    ...settings,
    seed: undefined, // passed separately
    autoplace_controls: Object.fromEntries(Object.entries(controls).filter(([k]) => keys.has(k))),
  };
}
