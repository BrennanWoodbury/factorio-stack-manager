import { randomUUID } from 'node:crypto';
import { ModpacksRepo, type BaseGame, type ModpackRow } from '../db/modpacksRepo.js';
import type { MapGenTemplatesRepo } from '../db/mapGenTemplatesRepo.js';
import type { ServerRow } from '../db/models.js';
import { ServersRepo } from '../db/serversRepo.js';
import { ModService } from './modService.js';
import type { PackModsService } from './packMods.js';
import { runTag } from './factorioVersions.js';
import { serverFiles, type ModEntry, deepMerge } from './serverFiles.js';
import { KNOWN_BUNDLED_MODS } from './imageProfile.js';
import { ConflictError, DuplicateModpackError, NotFoundError, ValidationError } from '../lib/errors.js';
import { CASCADE } from './globalDefaults.js';
import { parseConfig, serverConfig, storeConfig, templateConfigSchema, type TemplateConfig } from './templateConfig.js';

export interface ModpackModDto {
  name: string;
  enabled: boolean;
  version: string | null;
  /** Its file was uploaded; the mod portal is never used for it. */
  uploaded?: boolean;
}

/** The official Factorio Space Age expansion mods (ship with the DLC). */
export const SPACE_AGE_PACK = {
  name: 'Space Age',
  description:
    'Factorio Space Age expansion. Enables the official space-age, quality and elevated-rails mods. Requires the Space Age DLC in the server’s game data — these mods ship with the game and are not downloaded from the mod portal.',
  mods: [
    { name: 'space-age', enabled: true, version: null },
    { name: 'quality', enabled: true, version: null },
    { name: 'elevated-rails', enabled: true, version: null },
  ] as ModpackModDto[],
};
export interface ModpackDto {
  id: string;
  builtin: boolean;
  /** The exact Factorio version its servers run, when known. */
  runsVersion: string | null;
  /** A Factorio update its mods don't support. */
  held: { version: string; reason: string } | null;
  published: boolean;
  /** Set on a draft: the live template it belongs to. */
  draftOf: string | null;
  /** This template's draft, when it has one. */
  draftId: string | null;
  name: string;
  description: string;
  factorioVersion: string;
  baseGame: BaseGame;
  factorioTag: string;
  templateCount: number;
  modCount: number;
  createdAt: string;
  updatedAt: string;
}
export interface ModpackManifest {
  /** Settings its servers inherit. */
  config?: TemplateConfig;
  name: string;
  description?: string;
  factorioVersion?: string;
  baseGame?: BaseGame;
  factorioTag?: string;
  mods: ModpackModDto[];
}

export interface ModpackInput {
  name?: string;
  description?: string;
  factorioVersion?: string;
  baseGame?: BaseGame;
  factorioTag?: string;
}

/** Apply/download result for one server. */
export interface ApplyResult {
  serverId: string;
  downloaded: { name: string; version: string }[];
  errors: { name: string; error: string }[];
}

/**
 * The shared modpack registry: named, reusable mod manifests you build once and
 * apply to any server. Packs hold only names + enabled flags + optional pinned
 * versions — no binaries, no credentials. Applying a pack replaces a server's
 * mod list and downloads the mods using that server's own portal credentials.
 * Editing a pack does NOT auto-propagate; re-apply is explicit.
 */
export class ModpackService {
  constructor(
    private readonly repo: ModpacksRepo,
    private readonly servers: ServersRepo,
    private readonly mods: ModService,
    private readonly templates?: MapGenTemplatesRepo,
    private readonly packMods?: PackModsService,
  ) {}

  private toDto(row: ModpackRow): ModpackDto {
    return {
      id: row.id,
      builtin: !!(row.draft_of ? this.repo.getById(row.draft_of) : row)?.builtin,
      runsVersion: row.resolved_tag ?? null,
      held: row.held_json ? (JSON.parse(row.held_json) as { version: string; reason: string }) : null,
      published: row.published === 1,
      draftOf: row.draft_of,
      draftId: this.repo.draftOf(row.id)?.id ?? null,
      name: row.name,
      description: row.description,
      factorioVersion: row.factorio_version,
      baseGame: row.base_game,
      factorioTag: row.factorio_tag,
      templateCount: this.templates?.listByModpack(row.id).length ?? 0,
      modCount: this.repo.listMods(row.id).filter((m) => !KNOWN_BUNDLED_MODS.has(m.name)).length,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private modsDto(id: string): ModpackModDto[] {
    return this.repo.listMods(id).map((m) => ({
      name: m.name,
      enabled: m.enabled === 1,
      version: m.version,
      ...(m.uploaded != null ? { uploaded: true } : {}),
    }));
  }

  list(): ModpackDto[] {
    return this.repo.list().map((r) => this.toDto(r));
  }

  get(id: string): { pack: ModpackDto; mods: ModpackModDto[]; usedBy: { id: string; name: string; mounted: boolean }[] } {
    const row = this.repo.getById(id);
    if (!row) throw new NotFoundError('Server Template');
    return {
      pack: this.toDto(row),
      mods: this.modsDto(id),
      usedBy: this.servers.listByModpack(id).map((s) => ({ id: s.id, name: s.name, mounted: s.modpack_mounted === 1 })),
    };
  }

  /** Create a pack, auto-deduping the name so imports never fail on a clash. */
  create(input: ModpackInput & { name: string }, dedupe = false, published = true): ModpackRow {
    const name = input.name.trim();
    if (!name) throw new ValidationError('A Server Template needs a name');
    let finalName = name;
    if (this.repo.getByName(finalName)) {
      if (!dedupe) throw new DuplicateModpackError(finalName);
      let n = 2;
      while (this.repo.getByName(`${name} (${n})`)) n++;
      finalName = `${name} (${n})`;
    }
    const id = randomUUID().slice(0, 8);
    this.repo.insert({
      id,
      name: finalName,
      description: input.description?.trim() ?? '',
      factorio_version: input.factorioVersion ?? '',
      base_game: input.baseGame ?? 'space_age',
      factorio_tag: input.factorioTag ?? 'stable',
      published: published ? 1 : 0,
    });
    return this.repo.getById(id)!;
  }

  update(id: string, fields: ModpackInput): ModpackDto {
    const row = this.repo.getById(id);
    if (!row) throw new NotFoundError('Server Template');
    const patch: Partial<Omit<ModpackRow, 'id' | 'created_at' | 'updated_at'>> = {};
    if (fields.name !== undefined) {
      const name = fields.name.trim();
      const existing = this.repo.getByName(name);
      if (existing && existing.id !== id && existing.id !== row.draft_of) throw new DuplicateModpackError(name);
      patch.name = name;
    }
    if (fields.description !== undefined) patch.description = fields.description.trim();
    if (fields.factorioVersion !== undefined) patch.factorio_version = fields.factorioVersion;
    if (fields.baseGame !== undefined) patch.base_game = fields.baseGame;
    if (fields.factorioTag !== undefined) patch.factorio_tag = fields.factorioTag;
    this.repo.update(id, patch);
    return this.toDto(this.repo.getById(id)!);
  }

  delete(id: string): void {
    const row = this.repo.getById(id);
    if (!row) throw new NotFoundError('Server Template');
    const using = this.servers.listByModpack(id).filter((s) => s.modpack_mounted === 1);
    if (using.length > 0) {
      throw new ConflictError(
        `This modpack is in use by ${using.map((s) => s.name).join(', ')}. Switch them to their own mods first.`,
      );
    }
    if (row.builtin) throw new ConflictError('Built-in templates can’t be deleted.');
    const draft = this.repo.draftOf(id);
    if (draft) {
      this.templates?.deleteByModpack(draft.id);
      this.repo.delete(draft.id);
      this.packMods?.forget(draft.id);
    }
    // Clear the applied-pack pointer on any servers referencing it (no FK).
    for (const s of this.servers.listByModpack(id)) this.servers.setAppliedModpack(s.id, null);
    this.templates?.deleteByModpack(id);
    this.repo.delete(id);
    this.packMods?.forget(id);
    if (row.folder) serverFiles.removePackFolder(row.folder);
  }

  setMods(id: string, mods: ModpackModDto[]): ModpackModDto[] {
    if (!this.repo.getById(id)) throw new NotFoundError('Server Template');
    this.repo.replaceMods(id, mods.map(({ name, enabled, version }) => ({ name, enabled, version })));
    return this.modsDto(id);
  }

  /** Snapshot a server's current mod list into a new pack. */
  createFromServer(serverId: string, name: string): ModpackRow {
    const server = this.servers.getById(serverId);
    if (!server) throw new NotFoundError('Server');
    const spaceAge = !['vanilla', 'modded_vanilla'].includes(server.game_mode);
    const pack = this.create(
      { name, baseGame: spaceAge ? 'space_age' : 'vanilla', factorioTag: server.factorio_tag || 'stable' },
      false,
      false,
    );
    const entries: ModpackModDto[] = this.mods
      .getModList(serverId)
      .filter((m) => m.name !== 'base')
      .map((m) => ({ name: m.name, enabled: m.enabled, version: null }));
    this.repo.replaceMods(pack.id, entries.map(({ uploaded: _, ...m }) => m));
    // Hand-uploaded mods aren't on the portal, so start from the files the server has.
    this.packMods?.copyFrom(pack.id, serverFiles.modsDir(serverId));
    return pack;
  }

  /** Apply a pack to one server: replace its mod list and download the mods. */
  /**
   * What applying this pack would need to download first, without applying it.
   *
   * Lets the UI ask before it acts: applying writes the mod list and only then
   * downloads, so an unattended failure leaves a server whose list names mods it
   * does not have. Asking first means that state is never created by surprise.
   */
  plan(id: string, serverId: string): { mods: string[]; missing: string[] } {
    const pack = this.repo.getById(id);
    if (!pack) throw new NotFoundError('Server Template');
    const server = this.servers.getById(serverId);
    if (!server) throw new NotFoundError('Server');
    const entries: ModEntry[] = this.repo
      .listMods(id)
      .map((m) => ({ name: m.name, enabled: m.enabled === 1, version: m.version ?? undefined }));
    return {
      mods: entries.map((e) => e.name),
      missing: this.mods.missingMods(serverId, entries),
    };
  }

  async apply(id: string, serverId: string): Promise<ApplyResult> {
    const pack = this.repo.getById(id);
    if (!pack) throw new NotFoundError('Server Template');
    if (pack.draft_of || !pack.published) throw new ConflictError('Publish this template before a server uses it.');
    const server = this.servers.getById(serverId);
    if (!server) throw new NotFoundError('Server');

    const entries: ModEntry[] = this.repo.listMods(id).map((m) => ({
      name: m.name,
      enabled: m.enabled === 1,
      version: m.version ?? undefined,
    }));
    if (this.packMods) return this.applyShared(id, server, entries);
    const result = await this.mods.applyModList(server, entries);
    this.servers.setAppliedModpack(serverId, id);
    return { serverId, downloaded: result.downloaded, errors: result.errors };
  }

  /**
   * A real server mounts the pack's folder. A wizard draft gets a copy, so editing the
   * draft can't change the pack; `linkIfUnchanged` mounts it once the server is made.
   */
  private async applyShared(id: string, server: ServerRow, entries: ModEntry[]): Promise<ApplyResult> {
    const packMods = this.packMods!;
    await packMods.sync(id);
    const status = await packMods.status(id);
    const errors = status.mods
      .filter((m) => m.state === 'failed' || m.state === 'missing' || m.state === 'canceled')
      .map((m) => ({ name: m.name, error: m.error ?? 'not downloaded' }));
    if (status.error) errors.push({ name: 'modpack', error: status.error });
    const downloaded = status.mods
      .filter((m) => m.state === 'downloaded')
      .map((m) => ({ name: m.name, version: m.version ?? '' }));
    if (server.lifecycle === 'active') this.link(id, server.id);
    else {
      packMods.copyTo(id, serverFiles.ownModsDir(server.id));
      if (errors.length > 0) serverFiles.writeModList(server.id, entries);
      this.servers.setAppliedModpack(server.id, id);
    }
    return { serverId: server.id, downloaded, errors };
  }


  /** Bring the settings a server inherits up to date. Set at startup. */
  refreshConfig: (serverId: string) => void = () => {};

  private link(id: string, serverId: string): void {
    const pack = this.repo.getById(id)!;
    const before = this.servers.getById(serverId);
    this.servers.setModpackLink(serverId, id);
    this.servers.update(serverId, {
      factorio_tag: runTag(pack),
      mods_folder: pack.folder ?? id,
      template_config_json: pack.config_json ?? null,
      game_mode: pack.base_game === 'vanilla' ? 'modded_vanilla' : 'modded_space_age',
    } as never);
    this.refreshConfig(serverId);
    serverFiles.writeFallbackList(serverId);
  }

  /** Mount the pack on a newly created server whose mods are still exactly the pack's. */
  linkIfUnchanged(serverId: string): void {
    const server = this.servers.getById(serverId);
    const id = server?.applied_modpack_id;
    if (!this.packMods || !server || !id || server.modpack_mounted === 1 || !this.repo.getById(id)) return;
    const shape = (storage: string) => {
      const versions = new Map(this.mods.installedMods(storage).map((m) => [m.name, m.version]));
      return serverFiles
        .readModList(storage)
        .filter((m) => m.enabled && m.name !== 'base')
        .map((m) => (KNOWN_BUNDLED_MODS.has(m.name) ? m.name : `${m.name}@${versions.get(m.name) ?? ''}`))
        .sort()
        .join();
    };
    if (shape(serverId) === shape(this.packMods.storageId(id))) this.link(id, serverId);
  }

  /** Give a server its own copy of the mods it is running and stop following the pack. */
  detach(serverId: string): void {
    const server = this.servers.getById(serverId);
    if (!server) throw new NotFoundError('Server');
    if (!this.packMods || server.modpack_mounted !== 1) throw new ValidationError('This server does not use a Server Template');
    this.packMods.copyTo(server.applied_modpack_id!, serverFiles.ownModsDir(serverId));
    this.keepConfig(server);
    this.servers.setModpackLink(serverId, null);
  }

  /** What came from the template becomes the server's own, so leaving it changes nothing. */
  private keepConfig(server: ServerRow): void {
    const config = serverConfig(server);
    const list = (json: string | null, more: string[] | undefined) =>
      JSON.stringify([...new Set([...(JSON.parse(json || '[]') as string[]), ...(more ?? [])])]);
    const fields: Record<string, unknown> = { template_config_json: null };
    if (config.settings) fields.settings_json = JSON.stringify(deepMerge(config.settings, serverFiles.getServerOverrides(server)));
    if (config.whitelist) fields.whitelist_json = list(server.whitelist_json, config.whitelist);
    if (config.adminlist) fields.adminlist_json = list(server.adminlist_json, config.adminlist);
    for (const def of CASCADE) if (def.key in config) fields[def.ovr] = 1;
    this.servers.update(server.id, fields as never);
  }

  /** Re-apply a pack to every server currently marked as using it (explicit). */
  async applyToAllUsing(id: string): Promise<ApplyResult[]> {
    if (!this.repo.getById(id)) throw new NotFoundError('Server Template');
    const out: ApplyResult[] = [];
    for (const s of this.servers.listByModpack(id)) {
      out.push(await this.apply(id, s.id));
    }
    return out;
  }

  exportManifest(id: string): ModpackManifest {
    const row = this.repo.getById(id);
    if (!row) throw new NotFoundError('Server Template');
    return {
      name: row.name,
      description: row.description,
      factorioVersion: row.factorio_version,
      baseGame: row.base_game,
      factorioTag: row.factorio_tag,
      mods: this.modsDto(id),
      config: shareable(parseConfig(row.config_json)),
    };
  }

  /**
   * Seed the built-in "Space Age" modpack. Idempotent by name — if a pack named
   * "Space Age" already exists (or the caller has seeded before), it does nothing,
   * so a user who deletes it won't have it reappear (see the kv guard in startup).
   */
  seedSpaceAge(): void {
    if (this.repo.getByName(SPACE_AGE_PACK.name)) return;
    const pack = this.create({ name: SPACE_AGE_PACK.name, description: SPACE_AGE_PACK.description });
    this.repo.replaceMods(pack.id, SPACE_AGE_PACK.mods.map(({ uploaded: _, ...m }) => m));
  }

  /** Create a pack from an exported manifest (name auto-deduped on clash). */
  importManifest(manifest: ModpackManifest): ModpackDto {
    if (!manifest?.name || !Array.isArray(manifest.mods)) {
      throw new ValidationError('Not a valid Server Template file');
    }
    const pack = this.create(
      {
        name: manifest.name,
        description: manifest.description,
        factorioVersion: manifest.factorioVersion,
        baseGame: manifest.baseGame,
        factorioTag: manifest.factorioTag,
      },
      true,
      false,
    );
    this.repo.replaceMods(
      pack.id,
      manifest.mods.map((m) => ({ name: m.name, enabled: m.enabled, version: m.version ?? null, uploaded: m.uploaded ? '' : null })),
    );
    const config = templateConfigSchema.safeParse(manifest.config ?? {});
    if (config.success) this.repo.update(pack.id, { config_json: storeConfig(shareable(config.data)) });
    return this.toDto(this.repo.getById(pack.id)!);
  }
}

/** Player names stay here; everything else can go in a file. */
function shareable({ whitelist: _w, adminlist: _a, ...config }: TemplateConfig): TemplateConfig {
  return config;
}
