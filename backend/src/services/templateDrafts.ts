import { randomUUID } from 'node:crypto';
import type { DB } from '../db/index.js';
import type { MapGenTemplateRow, MapGenTemplatesRepo } from '../db/mapGenTemplatesRepo.js';
import type { ModpackRow, ModpacksRepo } from '../db/modpacksRepo.js';
import type { ServersRepo } from '../db/serversRepo.js';
import { TemplateEvents } from '../db/templateEvents.js';
import { ConflictError, DuplicateModpackError, NotFoundError, ValidationError } from '../lib/errors.js';
import { KNOWN_BUNDLED_MODS } from './imageProfile.js';
import type { PackModsService } from './packMods.js';
import { compareVersions } from './modCompat.js';
import { followsReleases, runTag } from './factorioVersions.js';
import { refreshInherited } from './globalDefaults.js';
import { parseConfig, storeConfig, type TemplateConfig } from './templateConfig.js';
import { serverFiles } from './serverFiles.js';

export const MAX_NOTE = 4000;

interface TemplateChange {
  what: string;
  from: string | null;
  to: string | null;
}

/**
 * Drafts of Server Templates. A draft is a hidden template of its own, with its own mods,
 * presets and folder, so everything that works on a template works on its draft.
 * Publishing moves its contents onto the live one; servers keep the folder they were
 * started with until their next start.
 */
export class TemplateDraftService {
  readonly events: TemplateEvents;

  constructor(
    private readonly db: DB,
    private readonly packs: ModpacksRepo,
    private readonly presets: MapGenTemplatesRepo,
    private readonly servers: ServersRepo,
    private readonly packMods: PackModsService,
  ) {
    this.events = new TemplateEvents(db);
  }

  private row(id: string): ModpackRow {
    const row = this.packs.getById(id);
    if (!row) throw new NotFoundError('Server Template');
    return row;
  }

  /** Whether the draft, as it is now, passed its mod test. Set at startup. */
  testPassed: (id: string) => boolean = () => false;
  /** A draft is going away, so anything using it must stop. */
  onClosing: (draftId: string) => void = () => {};
  /** Called after a template was published. */
  onPublished: (id: string) => void = () => {};

  /** A built-in template's mods, name and version never change. */
  requireUnlocked(id: string): void {
    const row = this.row(id);
    if ((row.draft_of ? this.row(row.draft_of) : row).builtin) {
      throw new ConflictError('This is a built-in template. Clone it to change its name, mods or version.');
    }
  }

  /** The exact version a template runs or would run. */
  private versionOf(row: ModpackRow): string {
    return followsReleases(row.factorio_tag) ? (row.resolved_tag ?? this.packMods.describe(row.id).factorioVersion) : row.factorio_tag;
  }

  /** Worlds saved in a newer Factorio may not open in an older one. */
  downgrade(draftId: string): string | null {
    const draft = this.row(draftId);
    if (!draft.draft_of) return null;
    const [from, to] = [this.versionOf(this.row(draft.draft_of)), this.versionOf(draft)];
    const exact = /^\d+\.\d+/;
    return exact.test(from) && exact.test(to) && compareVersions(to, from) < 0
      ? `This goes back from Factorio ${from} to ${to}. Factorio can't open worlds saved in a newer version, so a server whose world was saved in ${from} starts from its newest save from ${to} or older, and keeps the newer world as a backup.`
      : null;
  }

  /** Anything published is changed through its draft only. */
  requireEditable(id: string): void {
    const row = this.row(id);
    if (!row.draft_of && row.published) throw new ConflictError('This template is live. Make the change in its draft.');
  }

  /** The template's draft, made from its live version when there is none yet. */
  open(id: string): ModpackRow {
    const live = this.row(id);
    if (live.draft_of || !live.published) return live;
    return this.packs.draftOf(id) ?? this.copy(live, { draft_of: live.id, published: 0, name: live.name });
  }

  /** A new draft made to take the mod updates found for a live template, with its note filled in. */
  openForModUpdates(id: string): ModpackRow {
    const live = this.row(id);
    if (live.draft_of || !live.published) throw new ConflictError('Only a published template has mod updates.');
    if (this.packs.draftOf(id)) throw new ConflictError('This template already has a draft.');
    const draft = this.open(id);
    this.packs.update(draft.id, { draft_note: 'Updating mods' });
    return this.row(draft.id);
  }

  /** An independent, unpublished copy. No server uses it. */
  clone(id: string, name: string): ModpackRow {
    const from = this.row(id);
    const wanted = name.trim();
    if (this.packs.getByName(wanted)) throw new DuplicateModpackError(wanted);
    return this.copy(from, { draft_of: null, published: 0, name: wanted });
  }

  private copy(from: ModpackRow, as: { draft_of: string | null; published: 0 | 1; name: string }): ModpackRow {
    const id = randomUUID().slice(0, 8);
    this.db.transaction(() => {
      this.packs.insert({
        id, name: as.name, description: from.description, factorio_version: from.factorio_version,
        base_game: from.base_game, factorio_tag: from.factorio_tag, draft_of: as.draft_of, published: as.published,
      });
      this.packs.replaceMods(id, this.packs.listMods(from.id).map((m) => ({ ...m, enabled: m.enabled === 1 })));
      // Its default stays a built-in, or becomes the copy of its own preset.
      let defaultPreset = from.default_preset_id ?? null;
      for (const p of this.presets.listByModpack(from.id)) {
        const copy = randomUUID().slice(0, 8);
        this.presets.insert({ ...presetFields(p), id: copy, modpack_id: id, origin_id: as.draft_of ? p.id : null });
        if (p.id === defaultPreset) defaultPreset = copy;
      }
      this.packs.update(id, { config_json: from.config_json ?? null, ignore_mod_updates: from.ignore_mod_updates ?? 0, default_preset_id: defaultPreset });
    })();
    this.packMods.copyFiles(from.id, id);
    return this.row(id);
  }

  config(id: string): TemplateConfig {
    return parseConfig(this.row(id).config_json);
  }

  /** Settings aren't mods, so a passed mod test still counts. */
  setConfig(id: string, config: TemplateConfig): TemplateConfig {
    this.requireEditable(id);
    this.packs.update(id, { config_json: storeConfig(config) });
    return this.config(id);
  }

  /** What publishing would change. */
  changes(draftId: string): TemplateChange[] {
    const draft = this.row(draftId);
    const live = draft.draft_of ? this.row(draft.draft_of) : null;
    const out: TemplateChange[] = [];
    const diff = (what: string, from: string | null, to: string | null) => from !== to && out.push({ what, from, to });
    if (live) {
      diff('Name', live.name, draft.name);
      diff('Description', live.description, draft.description);
      diff('Base game', live.base_game, draft.base_game);
      diff('Factorio version', live.factorio_tag, draft.factorio_tag);
      const ignoring = (row: ModpackRow) => (row.ignore_mod_updates ? 'on' : 'off');
      diff('Ignore mod updates', ignoring(live), ignoring(draft));
      const preset = (row: ModpackRow) => (row.default_preset_id && this.presets.getById(row.default_preset_id)?.name) || 'Default';
      diff('Default World Gen Preset', preset(live), preset(draft));
    }
    const config = (row: ModpackRow | null) => {
      const { settings, ...rest } = parseConfig(row?.config_json);
      return new Map(Object.entries({ ...rest, ...settings }).map(([k, v]) => [k, JSON.stringify(v)]));
    };
    const [was, now] = [config(live), config(draft)];
    for (const k of new Set([...was.keys(), ...now.keys()])) diff(`Config ${k}`, was.get(k) ?? null, now.get(k) ?? null);
    const mods = (row: ModpackRow | null) => {
      const have = new Map(row ? this.packMods.installed(row.id).map((m) => [m.name, m.version]) : []);
      return new Map(
        (row ? this.packs.listMods(row.id) : []).map((m) => {
          const version =
            KNOWN_BUNDLED_MODS.has(m.name) ? 'included'
            : m.uploaded ? `${have.get(m.name)} (uploaded ${m.uploaded.slice(0, 8)})`
            : (m.version ?? have.get(m.name) ?? 'newest');
          return [m.name, m.enabled === 1 ? version : `${version} (off)`];
        }),
      );
    };
    const [before, after] = [mods(live), mods(draft)];
    for (const n of new Set([...before.keys(), ...after.keys()])) diff(`Mod ${n}`, before.get(n) ?? null, after.get(n) ?? null);
    const old = new Map((live ? this.presets.listByModpack(live.id) : []).map((p) => [p.id, p]));
    for (const p of this.presets.listByModpack(draft.id)) {
      const was = p.origin_id ? old.get(p.origin_id) : undefined;
      if (p.origin_id) old.delete(p.origin_id);
      if (!was) diff(`Preset ${p.name}`, null, 'added');
      else if (JSON.stringify(presetFields(was)) !== JSON.stringify(presetFields(p))) {
        diff(`Preset ${p.name}`, was.name === p.name ? 'before' : was.name, 'changed');
      }
    }
    for (const p of old.values()) diff(`Preset ${p.name}`, 'present', null);
    return out;
  }

  /** Whether there is anything to publish, and a note when it is only mod or game updates. */
  /**
   * A test starts Factorio with the mods, so it is needed only when what Factorio loads changed:
   * the mods, their files or settings, the base game or the Factorio version. A new template always
   * needs one. Presets and config alone don't.
   */
  needsTest(draftId: string): boolean {
    const draft = this.row(draftId);
    if (!draft.draft_of) return true;
    return this.packMods.revision(draft.id) !== this.packMods.revision(draft.draft_of);
  }

  summary(draftId: string): { changed: boolean; suggestedNote: string; warning: string | null; needsTest: boolean } {
    const changes = this.changes(draftId);
    const update = (c: TemplateChange) =>
      c.what === 'Factorio version' || (c.what.startsWith('Mod ') && [c.from, c.to].every((v) => v && /^\d[\d.]*$/.test(v)));
    const listed =
      this.row(draftId).draft_of && changes.every(update)
        ? changes.map((c) => `${c.what.replace(/^Mod /, '').replace('Factorio version', 'Factorio')} ${c.from} → ${c.to}`).join(', ')
        : '';
    // A draft made for mod updates starts its note with why.
    const lead = this.row(draftId).draft_note ?? '';
    const suggestedNote = lead && listed ? `${lead}: ${listed}` : lead || listed;
    return { changed: changes.length > 0, suggestedNote: suggestedNote.slice(0, MAX_NOTE), warning: this.downgrade(draftId), needsTest: this.needsTest(draftId) };
  }

  async publish(id: string, note: string): Promise<{ id: string; servers: string[] }> {
    const draft = this.row(id);
    if (!draft.draft_of && draft.published) throw new ConflictError('There is no draft to publish.');
    if (!note.trim()) throw new ValidationError('Write a note about what changed.');
    const status = await this.packMods.status(draft.id);
    if (!status.ready) throw new ConflictError('Every mod has to be downloaded before this can be published.');
    const liveId = draft.draft_of ?? draft.id;
    const live = this.row(liveId);
    const clash = this.packs.getByName(draft.name);
    if (clash && clash.id !== liveId) throw new DuplicateModpackError(draft.name);
    const versions = new Map(this.packMods.installed(draft.id).map((m) => [m.name, m.version]));
    await this.packMods.learnVersion(draft.id);
    const needsTest = this.needsTest(draft.id);
    if (needsTest && !this.testPassed(draft.id)) {
      throw new ConflictError('Test the mods first. The mods, mod settings or Factorio version changed, so publishing needs a passed test of this draft as it is now.');
    }
    // Checking takes a moment; make sure it was for what is being published.
    const again = this.row(draft.id);
    if (again.updated_at !== draft.updated_at || !(await this.packMods.status(draft.id)).ready) {
      throw new ConflictError('The draft changed while it was being checked. Publish it again.');
    }
    const tested = this.packMods.describe(draft.id).factorioVersion;
    // Untested, what Factorio loads is the live version's, so its version and any hold stay too.
    const resolved = !needsTest ? (live.resolved_tag ?? null)
      : followsReleases(draft.factorio_tag) && /^\d+\.\d+\.\d+$/.test(tested) ? tested : null;
    if (needsTest && resolved) await this.packMods.nameImage(draft.factorio_tag, resolved);
    this.onClosing(draft.id);
    const oldFolder = live.folder ?? live.id;
    const newFolder = draft.folder ?? draft.id;
    this.db.transaction(() => {
      this.packs.replaceMods(
        liveId,
        // A published version always means the same files.
        this.packs.listMods(draft.id).map((m) => ({ ...m, enabled: m.enabled === 1, version: versions.get(m.name) ?? m.version })),
      );
      // Its default: a built-in, or one of the draft's presets, which gets its published id below.
      let defaultPreset = draft.default_preset_id ?? null;
      if (draft.draft_of) {
        const kept = new Set<string>();
        for (const p of this.presets.listByModpack(draft.id)) {
          const origin = p.origin_id ? this.presets.getById(p.origin_id) : undefined;
          if (origin) kept.add(origin.id);
        }
        for (const p of this.presets.listByModpack(liveId)) if (!kept.has(p.id)) this.presets.delete(p.id);
        // Two presets may have swapped names; a name is unique within its template.
        for (const k of kept) this.presets.update(k, { name: `\u0000${k}` });
        for (const p of this.presets.listByModpack(draft.id)) {
          let to = p.origin_id && kept.has(p.origin_id) ? p.origin_id : null;
          if (to) this.presets.update(to, presetFields(p));
          else this.presets.insert({ ...presetFields(p), id: (to = randomUUID().slice(0, 8)), modpack_id: liveId });
          if (p.id === defaultPreset) defaultPreset = to;
        }
        this.presets.deleteByModpack(draft.id);
        this.packs.delete(draft.id);
      }
      this.packs.update(liveId, {
        name: draft.name, description: draft.description, base_game: draft.base_game,
        factorio_tag: draft.factorio_tag, ignore_mod_updates: draft.ignore_mod_updates ?? 0, default_preset_id: defaultPreset, folder: newFolder, published: 1, resolved_tag: resolved, config_json: draft.config_json ?? null, held_json: needsTest ? null : (live.held_json ?? null), test_json: null,
        // The update job looks at the published mods again straight after.
        mod_updates_json: null,
      });
      this.events.add(liveId, note);
    })();
    if (draft.draft_of) this.packMods.adopt(draft.id, liveId);
    this.releaseFolder(oldFolder);
    this.onPublished(liveId);
    return { id: liveId, servers: this.servers.listByModpack(liveId).filter((s) => s.modpack_mounted === 1).map((s) => s.id) };
  }

  /**
   * Put a built-in template back as it came: its draft, its own presets and its config go.
   * Servers using it get the change like a publish.
   */
  reset(id: string): void {
    const live = this.row(id);
    if (!live.builtin || live.draft_of) throw new ConflictError('Only a built-in template can be reset.');
    if (this.packs.draftOf(id)) this.discard(id);
    this.db.transaction(() => {
      this.presets.deleteByModpack(id);
      this.packs.update(id, { config_json: null });
      this.events.add(id, 'Reset to the built-in version: its presets and config were removed.');
    })();
    this.onPublished(id);
  }

  /** Throw a draft away: its downloads stop and the live version is as it was. */
  discard(id: string): void {
    const draft = this.packs.draftOf(id) ?? this.row(id);
    if (!draft.draft_of) throw new ConflictError('There is no draft to discard.');
    this.onClosing(draft.id);
    this.presets.deleteByModpack(draft.id);
    this.packs.delete(draft.id);
    this.packMods.forget(draft.id);
  }

  /** Delete a replaced version's files once no template and no server uses them. */
  releaseFolder(folder: string | null | undefined): void {
    if (!folder || this.packs.folderInUse(folder) || this.servers.modsFolderInUse(folder)) return;
    serverFiles.removePackFolder(folder);
  }

  /** The exact Factorio version a server's next start uses, when its template says. */
  nextVersion(serverId: string): string | null {
    const server = this.servers.getById(serverId);
    if (server?.modpack_mounted !== 1 || !server.applied_modpack_id) return null;
    const live = this.packs.getById(server.applied_modpack_id);
    const tag = live && runTag(live);
    return tag && /^\d+\.\d+\.\d+$/.test(tag) ? tag : null;
  }

  /** What a server's next start takes from its template. */
  nextStart(serverId: string) {
    const server = this.servers.getById(serverId);
    const live = server?.modpack_mounted === 1 && server.applied_modpack_id ? this.packs.getById(server.applied_modpack_id) : undefined;
    if (!live) return null;
    return { template: live.id, name: live.name, folder: live.folder ?? live.id, tag: runTag(live), config: live.config_json ?? null };
  }

  /** The newest publish note since a server started. */
  publishNote(templateId: string | null, since: string): string {
    const newest = templateId ? this.events.list(templateId)[0] : undefined;
    return newest && newest.at > since ? newest.note : '';
  }

  /** A server is about to start: give it the newest published version of its template. */
  useNewest(serverId: string): void {
    const server = this.servers.getById(serverId);
    if (!server || server.modpack_mounted !== 1 || !server.applied_modpack_id) return;
    const live = this.packs.getById(server.applied_modpack_id);
    if (!live) return;
    const folder = live.folder ?? live.id;
    const previous = server.mods_folder;
    this.servers.update(serverId, {
      mods_folder: folder,
      template_config_json: live.config_json ?? null,
      factorio_tag: runTag(live),
      game_mode: live.base_game === 'vanilla' ? 'modded_vanilla' : 'modded_space_age',
    } as never);
    refreshInherited(this.db, serverId);
    if (previous !== folder) this.releaseFolder(previous);
  }
}

function presetFields(p: MapGenTemplateRow) {
  return { name: p.name, description: p.description, settings_json: p.settings_json, seed_context: p.seed_context, map_settings_json: p.map_settings_json ?? null, builtin: p.builtin ?? 0 };
}
