import { randomUUID } from 'node:crypto';
import { MapGenTemplatesRepo, type MapGenTemplateRow } from '../db/mapGenTemplatesRepo.js';
import { ModpacksRepo } from '../db/modpacksRepo.js';
import { ServersRepo } from '../db/serversRepo.js';
import { GAME_PRESETS, presetMapSettings } from './gamePresets.js';
import { deepMerge, serverFiles } from './serverFiles.js';
import { ConflictError, DuplicateMapGenTemplateError, NotFoundError, ValidationError } from '../lib/errors.js';
import { isPlainObject } from '../lib/objects.js';
import { msg, t } from '../lib/i18n.js';

type Settings = Record<string, unknown>;

export interface MapGenTemplateDto {
  id: string;
  name: string;
  description: string;
  /** The modpack this template belongs to. */
  modpackId: string | null;
  modpackName: string | null;
  /** Pre-made: it can be cloned, but not edited or deleted. */
  builtin: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface MapGenTemplateDetail extends MapGenTemplateDto {
  settings: Settings;
  /** Changed enemy, pollution and research settings. */
  mapSettings: Settings | null;
  /** Every server made from this template uses the seed in its settings. */
  seedLocked: boolean;
  /** Locked seeds: what changed since, so the world may come out different. */
  seedChanges: string[];
}
export interface MapGenTemplateManifest {
  name: string;
  seedLocked?: boolean;
  description?: string;
  settings: Settings;
  mapSettings?: Settings | null;
}

/**
 * A template only keeps a seed when someone locked it on purpose: otherwise every
 * server built from it would be the identical map. Stripped whenever settings are
 * stored without a lock, so it can't leak in from a server snapshot or a manual edit.
 */
function withoutSeed(settings: Settings): Settings {
  if (!('seed' in settings)) return settings;
  const rest = { ...settings };
  delete rest.seed;
  return rest;
}

/** A whole number Factorio accepts as a seed. */
function isSeed(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 4294967295;
}

function withSeedPolicy(settings: Settings, lock: boolean): Settings {
  if (!lock) return withoutSeed(settings);
  if (!isSeed(settings.seed)) throw new ValidationError(t('presets.errors.bad_seed'));
  return settings;
}

const mapSettingsJson = (v: unknown): string | null => {
  const kept = presetMapSettings(v);
  return kept && JSON.stringify(kept);
};

/** What a locked seed's world depends on, besides the seed. */
export interface SeedContext {
  factorioVersion: string;
  baseGame: string;
  mods: Record<string, string>;
  modSettings: string | null;
  settings: string;
}

/** Which parts of the setup differ from when the seed was locked. */
function seedChanges(then: SeedContext, now: SeedContext): string[] {
  const out: string[] = [];
  if (then.factorioVersion !== now.factorioVersion) out.push(`Factorio version (${then.factorioVersion} → ${now.factorioVersion})`);
  if (then.baseGame !== now.baseGame) out.push('base game');
  const names = new Set([...Object.keys(then.mods), ...Object.keys(now.mods)]);
  const mods = [...names].filter((n) => then.mods[n] !== now.mods[n]);
  if (mods.length > 0) out.push(`mods (${mods.slice(0, 4).join(', ')}${mods.length > 4 ? ` and ${mods.length - 4} more` : ''})`);
  if (then.modSettings !== now.modSettings) out.push('mod settings');
  if (then.settings !== now.settings) out.push('world settings');
  return out;
}

/** The same settings give the same text, whatever order the keys were saved in. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join()}]`;
  if (isPlainObject(v)) {
    return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join()}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/**
 * The shared map-generation template registry: named, reusable map-gen-settings
 * presets (ore/water/terrain sliders, etc.) you build once and pick when creating a
 * server. A template holds only a settings object — no server reference. Selecting
 * one at create time copies its settings onto the new server; editing a template
 * afterwards does NOT retroactively change servers created from it. Templates are
 * exportable/importable as JSON manifests for sharing.
 */

export class MapGenTemplateService {
  constructor(
    private readonly repo: MapGenTemplatesRepo,
    private readonly servers: ServersRepo,
    private readonly packs: ModpacksRepo,
    private readonly describePack?: (packId: string) => Omit<SeedContext, 'settings'>,
  ) {}

  /** The built-in default map-gen settings (image defaults), for a blank editor. */
  defaults(): Settings {
    return serverFiles.defaultMapGenSettings();
  }

  private toDto(row: MapGenTemplateRow): MapGenTemplateDto {
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      modpackId: row.modpack_id,
      modpackName: (row.modpack_id && this.packs.getById(row.modpack_id)?.name) || null,
      builtin: row.builtin === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private parseSettings(row: MapGenTemplateRow): Settings {
    try {
      const s = JSON.parse(row.settings_json);
      return isPlainObject(s) ? s : {};
    } catch {
      return {};
    }
  }

  private parseMapSettings(row: MapGenTemplateRow): Settings | null {
    try {
      return presetMapSettings(JSON.parse(row.map_settings_json ?? 'null'));
    } catch {
      return null;
    }
  }

  private toDetail(row: MapGenTemplateRow): MapGenTemplateDetail {
    const settings = this.parseSettings(row);
    const seedLocked = isSeed(settings.seed);
    let changes: string[] = [];
    if (seedLocked && row.seed_context) {
      const now = this.seedContext(row.modpack_id, settings);
      try {
        if (now) changes = seedChanges(JSON.parse(row.seed_context) as SeedContext, now);
      } catch {
        /* unreadable: nothing to compare with */
      }
    }
    return { ...this.toDto(row), settings, mapSettings: this.parseMapSettings(row), seedLocked, seedChanges: changes };
  }

  private seedContext(packId: string | null, settings: Settings): SeedContext | null {
    if (!packId || !this.describePack || !this.packs.getById(packId)) return null;
    return { ...this.describePack(packId), settings: stable(withoutSeed(settings)) };
  }

  /**
   * Templates with their settings.
   *
   * The settings are included so a client holding a settings object can tell which
   * template it came from: the editor is handed raw settings (from a draft being
   * resumed, or the global default template applied at creation) with no record of
   * their origin, and would otherwise have to claim it knows nothing.
   */
  list(): MapGenTemplateDetail[] {
    return this.repo.list().map((r) => this.toDetail(r));
  }

  get(id: string): MapGenTemplateDetail {
    const row = this.repo.getById(id);
    if (!row) throw new NotFoundError(msg('things.preset'));
    return this.toDetail(row);
  }

  /** What a new server takes from a preset. */
  worldOf(id: string): { mapGen: Settings; mapSettings: Settings | null } {
    const { settings, mapSettings } = this.get(id);
    return { mapGen: settings, mapSettings };
  }

  /** Create a template. `dedupe` auto-suffixes the name so imports never clash. */
  create(
    /** No `modpackId` only for the built-in presets every template can use. */
    input: { name: string; description?: string; settings: Settings; mapSettings?: Settings | null; modpackId?: string | null; lockSeed?: boolean; builtin?: boolean },
    dedupe = false,
  ): MapGenTemplateDetail {
    const name = input.name.trim();
    if (!name) throw new ValidationError(t('presets.errors.needs_name'));
    if (!isPlainObject(input.settings)) throw new ValidationError(t('presets.errors.settings_object'));
    if (input.modpackId && !this.packs.getById(input.modpackId)) throw new NotFoundError(msg('things.template'));
    const packId = input.modpackId ?? null;
    if (packId === null && !input.builtin) throw new ValidationError(t('presets.errors.own_template'));
    let finalName = name;
    if (this.repo.getByName(finalName, packId)) {
      if (!dedupe) throw new DuplicateMapGenTemplateError(finalName);
      let n = 2;
      while (this.repo.getByName(`${name} (${n})`, packId)) n++;
      finalName = `${name} (${n})`;
    }
    const id = randomUUID().slice(0, 8);
    const settings = withSeedPolicy(input.settings, !!input.lockSeed);
    this.repo.insert({
      id,
      name: finalName,
      description: input.description?.trim() ?? '',
      settings_json: JSON.stringify(settings),
      map_settings_json: mapSettingsJson(input.mapSettings),
      builtin: input.builtin ? 1 : 0,
      modpack_id: packId,
      seed_context: input.lockSeed ? JSON.stringify(this.seedContext(packId, settings)) : null,
    });
    return this.get(id);
  }

  /** The plain-game pack for templates saved without a modpack; made when needed. */
  private homePack(gameMode = 'space_age'): string {
    const base = gameMode === 'vanilla' || gameMode === 'modded_vanilla' ? 'vanilla' : 'space_age';
    const builtin = this.packs.getBuiltin(base === 'vanilla' ? 'base-stable' : 'space-age-stable');
    if (builtin) return builtin.id;
    const name = base === 'vanilla' ? 'Vanilla' : 'Space Age';
    const existing = this.packs.getByName(name);
    if (existing) return existing.id;
    const id = randomUUID().slice(0, 8);
    this.packs.insert({
      id, name, description: t('templates.plain_pack', { name }),
      factorio_version: '', base_game: base, factorio_tag: 'stable',
    });
    return id;
  }

  /** Make sure the plain-game packs exist and every template belongs to a pack. */
  adoptOrphans(): void {
    if (this.repo.hasOrphans()) this.repo.adoptOrphans(this.homePack());
  }

  seedVanillaPack(): void {
    this.homePack('vanilla');
  }

  listFor(modpackId: string): MapGenTemplateDetail[] {
    return this.repo.listByModpack(modpackId).map((r) => this.toDetail(r));
  }

  update(
    id: string,
    fields: {
      name?: string;
      description?: string;
      settings?: Settings;
      mapSettings?: Settings | null;
      /** Omitted: keep the template's seed as it is. */
      lockSeed?: boolean;
      /** Treat today's setup as the one the locked seed belongs to. */
      acceptChanges?: boolean;
    },
  ): MapGenTemplateDetail {
    const row = this.repo.getById(id);
    if (!row) throw new NotFoundError(msg('things.preset'));
    if (row.builtin) throw new ConflictError(t('presets.errors.builtin_edit'));
    const patch: Partial<Pick<MapGenTemplateRow, 'name' | 'description' | 'settings_json' | 'seed_context' | 'map_settings_json'>> = {};
    if (fields.name !== undefined) {
      const name = fields.name.trim();
      if (!name) throw new ValidationError(t('presets.errors.needs_name'));
      const existing = this.repo.getByName(name, row.modpack_id);
      if (existing && existing.id !== id) throw new DuplicateMapGenTemplateError(name);
      patch.name = name;
    }
    if (fields.description !== undefined) patch.description = fields.description.trim();
    if (fields.mapSettings !== undefined) patch.map_settings_json = mapSettingsJson(fields.mapSettings);
    if (fields.settings !== undefined) {
      if (!isPlainObject(fields.settings)) throw new ValidationError(t('presets.errors.settings_object'));
      const before = this.parseSettings(row);
      const lock = fields.lockSeed ?? isSeed(before.seed);
      const wanted =
        fields.lockSeed === undefined && lock ? { ...fields.settings, seed: before.seed } : fields.settings;
      const settings = withSeedPolicy(wanted, lock);
      patch.settings_json = JSON.stringify(settings);
      if (!lock) patch.seed_context = null;
      else if (settings.seed !== before.seed || !row.seed_context || fields.acceptChanges) {
        patch.seed_context = JSON.stringify(this.seedContext(row.modpack_id, settings));
      }
    }
    this.repo.update(id, patch);
    return this.get(id);
  }

  /** An editable copy of a preset, in the given template. A locked seed comes along. */
  clone(id: string, name: string, packId: string | null): MapGenTemplateDetail {
    const from = this.repo.getById(id);
    if (!from) throw new NotFoundError(msg('things.preset'));
    if (packId === null) throw new ValidationError(t('presets.errors.own_template'));
    if (!this.packs.getById(packId)) throw new NotFoundError(msg('things.template'));
    const wanted = name.trim();
    if (!wanted) throw new ValidationError(t('presets.errors.needs_name'));
    if (this.repo.getByName(wanted, packId)) throw new DuplicateMapGenTemplateError(wanted);
    const copy = randomUUID().slice(0, 8);
    this.repo.insert({
      id: copy, name: wanted, description: from.description, settings_json: from.settings_json,
      map_settings_json: from.map_settings_json ?? null, seed_context: packId === from.modpack_id ? from.seed_context : null, modpack_id: packId,
    });
    return this.get(copy);
  }

  delete(id: string): void {
    const row = this.repo.getById(id);
    if (!row) throw new NotFoundError(msg('things.preset'));
    if (row.builtin) throw new ConflictError(t('presets.errors.builtin_delete'));
    this.repo.delete(id);
    // A template whose default it was goes back to the built-in Default.
    this.packs.clearDefaultPreset(id);
  }

  /** Snapshot a server's current (effective) map-gen settings into a new template. */
  createFromServer(serverId: string, name: string, draftOf: (packId: string) => string = (id) => id): MapGenTemplateDetail {
    const server = this.servers.getById(serverId);
    if (!server) throw new NotFoundError(msg('things.server'));
    const packId = server.applied_modpack_id;
    return this.create({
      name,
      settings: serverFiles.getMapGenSettings(server),
      mapSettings: serverFiles.storedMapSettings(server),
      modpackId: packId && this.packs.getById(packId) ? draftOf(packId) : undefined,
    });
  }

  exportManifest(id: string): MapGenTemplateManifest {
    const t = this.get(id);
    return { name: t.name, description: t.description, settings: t.settings, mapSettings: t.mapSettings, seedLocked: t.seedLocked };
  }

  /** Create a template from an exported manifest (name auto-deduped on clash). */
  importManifest(manifest: MapGenTemplateManifest, modpackId?: string | null): MapGenTemplateDetail {
    if (!manifest?.name || !isPlainObject(manifest.settings)) {
      throw new ValidationError(t('presets.errors.not_export'));
    }
    return this.create(
      {
        name: manifest.name,
        description: manifest.description,
        settings: manifest.settings,
        mapSettings: manifest.mapSettings,
        modpackId,
        lockSeed: manifest.seedLocked === true && isSeed(manifest.settings.seed),
      },
      true,
    );
  }

  /** The factory presets, in the global list. */
  private premade() {
    const base = serverFiles.defaultMapGenSettings();
    return [...GAME_PRESETS.map(({ key, ...p }) => ({ ...p, description: t(`presets.builtin.${key}`), settings: deepMerge(base, p.settings) })), this.peaceful()];
  }

  /**
   * An unchanged factory preset, from an exported template: same name, settings and map
   * settings, and no locked seed. Anything changed, a locked seed included, is the
   * template's own. Older files have no map settings field, so it's only compared when there.
   */
  isPremade(manifest: MapGenTemplateManifest): boolean {
    const p = this.premade().find((x) => x.name === manifest.name);
    if (!p || (manifest.seedLocked === true && isSeed(manifest.settings.seed))) return false;
    if (manifest.mapSettings !== undefined && stable(presetMapSettings(manifest.mapSettings)) !== stable(presetMapSettings('mapSettings' in p ? p.mapSettings : null))) return false;
    return stable(withoutSeed(manifest.settings)) === stable(withoutSeed(p.settings));
  }

  /**
   * Make sure the global list has the factory presets, and drop the copies templates had
   * before there was one. `moved` is told which copy became which global preset.
   */
  ensureGlobals(moved: (from: string, to: string) => void = () => {}): void {
    for (const p of this.premade()) {
      const have = this.repo.getByName(p.name, null);
      if (!have) this.create({ ...p, modpackId: null, builtin: true });
      // Its description follows FSM's language; the name stays, as it's how the preset is found.
      else if (have.builtin && have.description !== p.description) this.repo.update(have.id, { description: p.description });
    }
    for (const copy of this.repo.builtinCopies()) {
      const global = this.repo.getByName(copy.name, null);
      if (global) moved(copy.id, global.id);
      this.repo.delete(copy.id);
    }
  }

  private peaceful() {
    return {
      name: 'Peaceful',
      description: t('presets.builtin.peaceful'),
      settings: deepMerge(serverFiles.defaultMapGenSettings(), {
        peaceful_mode: true,
        autoplace_controls: { 'enemy-base': { frequency: 0.5, size: 0.5 } },
      }),
    };
  }
}
