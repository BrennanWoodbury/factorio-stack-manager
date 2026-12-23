import { BOOKMARKS } from './builtinTemplates.js';
import { randomUUID } from 'node:crypto';
import type { ModUpdatesFound } from '../jobs/templateUpdates.js';
import type { BookmarkChanges } from '../jobs/bookmarks.js';
import { automaticChanges, bookmarkChangesOf, failedAttempt, flaggedChanges, isAutomatic, leftForSomeone, missingFrom, modUpdatesOf, noChanges } from './templateFlags.js';
import { ModpacksRepo, type BaseGame, type ModpackModRow, type ModpackRow } from '../db/modpacksRepo.js';
import type { MapGenTemplatesRepo } from '../db/mapGenTemplatesRepo.js';
import type { ServerRow } from '../db/models.js';
import { ServersRepo } from '../db/serversRepo.js';
import { ModService } from './modService.js';
import type { PackModsService } from './packMods.js';
import { runTag } from './factorioVersions.js';
import type { SaveHeader } from './saveInspect.js';
import { openSave, requireHeader } from './saveFile.js';
import { serverFiles, type ModEntry } from './serverFiles.js';
import { KNOWN_BUNDLED_MODS } from './imageProfile.js';
import { ConflictError, DuplicateModpackError, NotFoundError, ValidationError } from '../lib/errors.js';
import { parseSettings, settingValuesSchema, storeSettings, type SettingValues } from './modSettings.js';
import { parseConfig, storeConfig, templateConfigSchema, withoutRemoved, type TemplateConfig } from './templateConfig.js';
import { msg, t } from '../lib/i18n.js';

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
  mods: [
    { name: 'space-age', enabled: true, version: null },
    { name: 'quality', enabled: true, version: null },
    { name: 'elevated-rails', enabled: true, version: null },
  ] as ModpackModDto[],
};
/** `waiting` for its turn, being tested, or failed, with whether the next check tries again. */
export type AutoUpdateDto = { state: 'waiting' | 'testing' } | { state: 'failed'; reason: string; retries: boolean };

export interface ModpackDto {
  id: string;
  builtin: boolean;
  /** Its mods are the Factorio.com account's bookmarks. */
  followsBookmarks: boolean;
  /** The exact Factorio version its servers run, when known. */
  runsVersion: string | null;
  /** A Factorio update its mods don't support. */
  held: { version: string; reason: string } | null;
  /** Don't look for newer releases of its mods. */
  ignoreModUpdates: boolean;
  /** FSM tests and publishes newer mods, and new bookmarks, by itself. No effect while it ignores them. */
  automatedUpdates: boolean;
  /** Only while there is something for that to publish. */
  autoUpdate: AutoUpdateDto | null;
  /** The World Gen Preset its new servers start with; null for the built-in Default. */
  defaultPresetId: string | null;
  /** Newer releases of its mods the update job found; only on a live template. */
  modUpdates: ModUpdatesFound | null;
  /** How the account's bookmarks differ from its mods; only on the live Bookmarked Mods template. */
  bookmarkChanges: BookmarkChanges | null;
  /** Mods flagged by either whose change its open draft doesn't have yet. */
  draftLacks: string[];
  /** It has a draft or something flagged (see `isWaiting`), so the counters count it. */
  waiting: boolean;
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
  /** It sets some config of its own. */
  hasConfig: boolean;
  /** Its new servers start with a World Gen Preset other than the built-in Default. */
  customDefaultPreset: boolean;
  modCount: number;
  createdAt: string;
  updatedAt: string;
}
export interface ModpackManifest {
  /** Settings its servers inherit. */
  config?: TemplateConfig;
  /** Its mods' startup settings that aren't at their default. */
  modSettings?: SettingValues;
  name: string;
  description?: string;
  factorioVersion?: string;
  baseGame?: BaseGame;
  factorioTag?: string;
  ignoreModUpdates?: boolean;
  mods: ModpackModDto[];
}

export interface ModpackInput {
  name?: string;
  description?: string;
  factorioVersion?: string;
  baseGame?: BaseGame;
  factorioTag?: string;
  /** Don't flag newer mod releases for it. */
  ignoreModUpdates?: boolean;
  /** Let FSM test and publish newer mods, and new bookmarks, by itself. */
  automatedUpdates?: boolean;
  /** One of its own World Gen Presets or a built-in; null for the built-in Default. */
  defaultPresetId?: string | null;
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
    const mods = this.repo.listMods(row.id);
    const draft = this.repo.draftOf(row.id);
    return {
      id: row.id,
      builtin: !!(row.draft_of ? this.repo.getById(row.draft_of) : row)?.builtin,
      followsBookmarks: (row.draft_of ? this.repo.getById(row.draft_of) : row)?.builtin === BOOKMARKS,
      runsVersion: row.resolved_tag ?? null,
      held: row.held_json ? (JSON.parse(row.held_json) as { version: string; reason: string }) : null,
      ignoreModUpdates: !!row.ignore_mod_updates,
      automatedUpdates: !!row.automated_updates,
      autoUpdate: this.autoUpdate(row, mods, draft),
      defaultPresetId: row.default_preset_id ?? null,
      modUpdates: modUpdatesOf(row),
      bookmarkChanges: bookmarkChangesOf(row, mods),
      draftLacks: this.draftLacks(row, mods, draft),
      waiting: this.isWaiting(row),
      published: row.published === 1,
      draftOf: row.draft_of,
      draftId: draft?.id ?? null,
      name: row.name,
      description: row.description,
      factorioVersion: row.factorio_version,
      baseGame: row.base_game,
      factorioTag: row.factorio_tag,
      templateCount: this.templates?.listByModpack(row.id).length ?? 0,
      hasConfig: Object.keys(parseConfig(row.config_json)).length > 0 || !!row.bans_json || Object.keys(parseSettings(row.mod_settings_json) ?? {}).length > 0,
      customDefaultPreset: this.customDefaultPreset(row.default_preset_id),
      modCount: mods.filter((m) => !KNOWN_BUNDLED_MODS.has(m.name)).length,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /**
   * Whether a template waits for you: it has a draft, or something is flagged on it (newer versions
   * of its mods or changed bookmarks, unless it ignores them, or a Factorio update on hold). The one
   * rule behind every counter, so a template with both counts once. A new template is a draft until
   * it is first published. What FSM does by itself never counts: a Factorio update, or an automated
   * update of its mods, unless that failed.
   */
  private isWaiting(row: ModpackRow): boolean {
    if (row.draft_of) return false; // its live template counts
    if (!row.published || row.held_json) return true;
    const draft = this.repo.draftOf(row.id);
    return (!!draft && !isAutomatic(draft)) || !noChanges(leftForSomeone(row, this.repo.listMods(row.id)));
  }

  /** Where an automated update of a live template stands. */
  private autoUpdate(row: ModpackRow, mods: ModpackModRow[], draft: ModpackRow | undefined): AutoUpdateDto | null {
    if (isAutomatic(draft)) return { state: 'testing' };
    const failed = failedAttempt(row, mods);
    if (failed) return { state: 'failed', reason: failed.reason, retries: failed.unfinished };
    return draft || noChanges(automaticChanges(row, mods)) ? null : { state: 'waiting' };
  }

  /** The flagged mods whose change its open draft doesn't have. */
  private draftLacks(live: ModpackRow, liveMods: ModpackModRow[], draft: ModpackRow | undefined): string[] {
    const flagged = flaggedChanges(live, liveMods);
    if (!draft || noChanges(flagged)) return [];
    const { updates, added, removed } = missingFrom(this.repo.listMods(draft.id), flagged, () => this.packMods?.installed(draft.id) ?? []);
    return [...updates.map((u) => u.name), ...added, ...removed].sort();
  }

  private customDefaultPreset(presetId: string | null | undefined): boolean {
    if (!presetId) return false;
    const preset = this.templates?.getById(presetId);
    return !(preset?.builtin && preset.name === 'Default');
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

  /** How many templates have a draft or something flagged. */
  waitingCount(): number {
    return this.repo.list().filter((r) => this.isWaiting(r)).length;
  }

  get(id: string): {
    pack: ModpackDto;
    mods: ModpackModDto[];
    usedBy: { id: string; name: string; mounted: boolean }[];
    /** New servers still being set up with it. */
    newServerDrafts: number;
  } {
    const row = this.repo.getById(id);
    if (!row) throw new NotFoundError(msg('things.template'));
    return {
      pack: this.toDto(row),
      mods: this.modsDto(id),
      // New-server drafts aren't servers yet.
      usedBy: this.servers.listByModpack(id).filter((s) => s.lifecycle === 'active').map((s) => ({ id: s.id, name: s.name, mounted: s.modpack_mounted === 1 })),
      newServerDrafts: this.servers.listByModpack(id).filter((s) => s.lifecycle === 'draft').length,
    };
  }

  /** Create a pack, auto-deduping the name so imports never fail on a clash. */
  create(input: ModpackInput & { name: string }, dedupe = false, published = true): ModpackRow {
    const name = input.name.trim();
    if (!name) throw new ValidationError(t('templates.errors.needs_name'));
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
    if (input.ignoreModUpdates) this.repo.update(id, { ignore_mod_updates: 1 });
    if (input.automatedUpdates) this.repo.update(id, { automated_updates: 1 });
    return this.repo.getById(id)!;
  }

  update(id: string, fields: ModpackInput): ModpackDto {
    const row = this.repo.getById(id);
    if (!row) throw new NotFoundError(msg('things.template'));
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
    if (fields.factorioTag !== undefined && fields.factorioTag !== row.factorio_tag) {
      patch.factorio_tag = fields.factorioTag;
      // The exact version came with the old tag; the new one is looked up when it runs.
      patch.resolved_tag = null;
    }
    if (fields.ignoreModUpdates !== undefined) patch.ignore_mod_updates = fields.ignoreModUpdates ? 1 : 0;
    if (fields.automatedUpdates !== undefined) patch.automated_updates = fields.automatedUpdates ? 1 : 0;
    if (fields.defaultPresetId !== undefined) {
      const preset = fields.defaultPresetId ? this.templates?.getById(fields.defaultPresetId) : null;
      if (fields.defaultPresetId && !(preset && (preset.builtin || preset.modpack_id === id))) {
        throw new ValidationError(t('templates.errors.pick_preset'));
      }
      patch.default_preset_id = fields.defaultPresetId;
    }
    this.repo.update(id, patch);
    return this.toDto(this.repo.getById(id)!);
  }

  delete(id: string): void {
    const row = this.repo.getById(id);
    if (!row) throw new NotFoundError(msg('things.template'));
    const using = this.servers.listByModpack(id).filter((s) => s.lifecycle === 'active' && s.modpack_mounted === 1);
    if (using.length > 0) {
      throw new ConflictError(
        t('templates.errors.in_use', { count: using.length, servers: using.map((s) => s.name) }),
      );
    }
    if (row.builtin) throw new ConflictError(t('templates.errors.builtin_delete'));
    const draft = this.repo.draftOf(id);
    if (draft) {
      this.templates?.deleteByModpack(draft.id);
      this.repo.delete(draft.id);
      this.packMods?.forget(draft.id);
    }
    // Servers with their own copy keep it, and new-server drafts choose another template.
    // Clear the applied-pack pointer on any servers referencing it (no FK).
    for (const s of this.servers.listByModpack(id)) this.servers.setAppliedModpack(s.id, null);
    this.templates?.deleteByModpack(id);
    this.repo.delete(id);
    this.packMods?.forget(id);
    if (row.folder) serverFiles.removePackFolder(row.folder);
  }

  /** Delete a template no server and no new-server draft uses. Says whether it did. */
  deleteIfUnused(id: string): boolean {
    const row = this.repo.getById(id);
    if (!row || row.builtin || this.servers.listByModpack(id).length > 0) return false;
    this.delete(id);
    return true;
  }

  setMods(id: string, mods: ModpackModDto[]): ModpackModDto[] {
    if (!this.repo.getById(id)) throw new NotFoundError(msg('things.template'));
    this.repo.replaceMods(id, mods.map(({ name, enabled, version }) => ({ name, enabled, version })));
    return this.modsDto(id);
  }

  /** Snapshot a server's current mod list into a new pack. */
  createFromServer(serverId: string, name: string): ModpackRow {
    const server = this.servers.getById(serverId);
    if (!server) throw new NotFoundError(msg('things.server'));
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

  /** Apply a pack to one server: it shares the pack's mods from its next start. */
  async apply(id: string, serverId: string): Promise<ApplyResult> {
    const pack = this.repo.getById(id);
    if (!pack) throw new NotFoundError(msg('things.template'));
    if (pack.draft_of || !pack.published) throw new ConflictError(t('templates.errors.publish_first'));
    const server = this.servers.getById(serverId);
    if (!server) throw new NotFoundError(msg('things.server'));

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
   * draft can't change the pack; `linkNew` mounts it once the server is made.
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

  /** A published template, or a reason there isn't one to use. */
  requirePublished(id: string | null | undefined): ModpackRow {
    const pack = id ? this.repo.getById(id) : undefined;
    if (!pack || pack.draft_of || !pack.published) throw new ValidationError(t('templates.errors.choose_published'));
    return pack;
  }

  /** Give a new-server draft its template's mods, version and base game, to test with. */
  async useForDraft(id: string, draftId: string): Promise<void> {
    const pack = this.requirePublished(id);
    await this.packMods!.ensure(id);
    this.packMods!.copyTo(id, serverFiles.ownModsDir(draftId));
    this.servers.setAppliedModpack(draftId, id);
    this.servers.update(draftId, {
      // Its settings show what they inherit from the template.
      template_config_json: pack.config_json ?? null,
      factorio_tag: runTag(pack),
      game_mode: pack.base_game === 'vanilla' ? 'modded_vanilla' : 'modded_space_age',
    } as never);
    this.refreshConfig(draftId);
  }

  /** A new server uses the template its draft chose. */
  linkNew(serverId: string): void {
    this.link(this.requirePublished(this.servers.getById(serverId)?.applied_modpack_id).id, serverId);
  }

  /** An unpublished template with the mods a save uses, at their newest fitting versions. */
  createFromSave(savePath: string, name: string, factorioTag = 'stable'): ModpackRow {
    let header: SaveHeader;
    const save = openSave(savePath);
    try {
      header = requireHeader(save);
    } catch (err) {
      throw new ValidationError(t('saves.errors.not_a_save', { reason: (err as Error).message }));
    }
    const names = new Set(header.mods.map((m) => m.name));
    const spaceAge = names.has('space-age');
    const pack = this.create({ name, baseGame: spaceAge ? 'space_age' : 'vanilla', factorioTag }, true, false);
    // Space Age brings its own expansions; a plain game may still use one, such as quality.
    const own = [...names].filter((n) => n !== 'base' && !(spaceAge && KNOWN_BUNDLED_MODS.has(n)));
    this.repo.replaceMods(pack.id, own.map((n) => ({ name: n, enabled: true })));
    // The world was made with these; other ones can take things out of it.
    const settings = save.startupSettings ?? {};
    if (Object.keys(settings).length > 0) this.repo.update(pack.id, { mod_settings_json: storeSettings(settings) });
    return this.repo.getById(pack.id)!;
  }

  /** Re-apply a pack to every server currently marked as using it (explicit). */
  async applyToAllUsing(id: string): Promise<ApplyResult[]> {
    if (!this.repo.getById(id)) throw new NotFoundError(msg('things.template'));
    const out: ApplyResult[] = [];
    for (const s of this.servers.listByModpack(id).filter((x) => x.lifecycle === 'active')) {
      out.push(await this.apply(id, s.id));
    }
    return out;
  }

  exportManifest(id: string): ModpackManifest {
    const row = this.repo.getById(id);
    if (!row) throw new NotFoundError(msg('things.template'));
    const modSettings = parseSettings(row.mod_settings_json) ?? {};
    return {
      name: row.name,
      description: row.description,
      factorioVersion: row.factorio_version,
      baseGame: row.base_game,
      factorioTag: row.factorio_tag,
      ...(row.ignore_mod_updates ? { ignoreModUpdates: true } : {}),
      mods: this.modsDto(id),
      config: shareable(parseConfig(row.config_json)),
      ...(Object.keys(modSettings).length > 0 ? { modSettings } : {}),
    };
  }

  /**
   * Seed the built-in "Space Age" modpack. Idempotent by name — if a pack named
   * "Space Age" already exists (or the caller has seeded before), it does nothing,
   * so a user who deletes it won't have it reappear (see the kv guard in startup).
   */
  seedSpaceAge(): void {
    if (this.repo.getByName(SPACE_AGE_PACK.name)) return;
    const pack = this.create({ name: SPACE_AGE_PACK.name, description: t('templates.space_age_pack') });
    this.repo.replaceMods(pack.id, SPACE_AGE_PACK.mods.map(({ uploaded: _, ...m }) => m));
  }

  /** Create a pack from an exported manifest (name auto-deduped on clash). Run it in a transaction with whatever else the import adds. */
  importManifest(manifest: ModpackManifest): ModpackDto {
    if (!manifest?.name || !Array.isArray(manifest.mods)) {
      throw new ValidationError(t('templates.errors.not_export'));
    }
    const seen = new Set<string>();
    for (const m of manifest.mods) {
      if (seen.has(m.name)) throw new ValidationError(t('templates.errors.duplicate_mod', { name: m.name }));
      seen.add(m.name);
    }
    const pack = this.create(
      {
        name: manifest.name,
        description: manifest.description,
        factorioVersion: manifest.factorioVersion,
        baseGame: manifest.baseGame,
        factorioTag: manifest.factorioTag,
        ignoreModUpdates: manifest.ignoreModUpdates === true,
      },
      true,
      false,
    );
    this.repo.replaceMods(
      pack.id,
      manifest.mods.map((m) => ({ name: m.name, enabled: m.enabled, version: m.version ?? null, uploaded: m.uploaded ? '' : null })),
    );
    const config = templateConfigSchema.safeParse(withoutRemoved(manifest.config ?? {}));
    if (config.success) this.repo.update(pack.id, { config_json: storeConfig(shareable(config.data)) });
    const modSettings = settingValuesSchema.safeParse(manifest.modSettings ?? {}).data ?? {};
    if (Object.keys(modSettings).length > 0) this.repo.update(pack.id, { mod_settings_json: storeSettings(modSettings) });
    return this.toDto(this.repo.getById(pack.id)!);
  }
}

/** What an exported template carries: not its players, admins, bans or password. */
function shareable({ whitelist: _w, adminlist: _a, banlist: _b, ...config }: TemplateConfig): TemplateConfig {
  if (!config.settings?.game_password) return config;
  const { game_password: _p, ...settings } = config.settings;
  return Object.keys(settings).length > 0 ? { ...config, settings } : (({ settings: _s, ...rest }) => rest)(config);
}
