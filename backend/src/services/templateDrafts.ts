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
import { flaggedChanges, isAutomatic, missingFrom, noChanges, withChanges, type FlaggedChanges } from './templateFlags.js';
import { followsReleases, runTag } from './factorioVersions.js';
import { refreshInherited } from './globalDefaults.js';
import { banText, parseBans, storeBans } from './bans.js';
import { parseConfig, storeConfig, type TemplateConfig } from './templateConfig.js';
import { parseSettings, valueText } from './modSettings.js';
import { templateSettings } from './templateModSettings.js';
import { serverFiles } from './serverFiles.js';
import { msg, t } from '../lib/i18n.js';

export const MAX_NOTE = 4000;

interface TemplateChange {
  /** What changed, in words. */
  what: string;
  from: string | null;
  to: string | null;
  /** For code that needs to know: the Factorio version, or a mod by name. */
  kind?: 'version' | 'mod';
  name?: string;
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
    if (!row) throw new NotFoundError(msg('things.template'));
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
      throw new ConflictError(t('templates.errors.builtin_change'));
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
      ? t('templates.downgrade_note', { from, to })
      : null;
  }

  /** Anything published is changed through its draft only. */
  requireEditable(id: string): void {
    const row = this.row(id);
    if (!row.draft_of && row.published) throw new ConflictError(t('templates.errors.live_use_draft'));
  }

  /** The template's draft, made from its live version when there is none yet. */
  open(id: string): ModpackRow {
    const live = this.row(id);
    if (live.draft_of || !live.published) return live;
    this.takeOver(id);
    return this.packs.draftOf(id) ?? this.copy(live, { draft_of: live.id, published: 0, name: live.name });
  }

  /** Someone opened or changed a template or its draft: a draft FSM was updating by itself is theirs now. */
  takeOver(id: string): void {
    const draft = this.packs.draftOf(id) ?? this.packs.getById(id);
    if (draft?.auto_draft) this.packs.update(draft.id, { auto_draft: 0 });
  }

  /** A draft FSM makes to publish these changes by itself, with the exact versions to add. */
  startAutomatic(id: string, changes: FlaggedChanges, versions: Record<string, string>): ModpackRow {
    const live = this.row(id);
    if (this.packs.draftOf(id)) throw new ConflictError(t('templates.errors.has_draft'));
    const draft = this.copy(live, { draft_of: live.id, published: 0, name: live.name, auto_draft: 1 });
    this.packs.replaceMods(draft.id, withChanges(this.packs.listMods(draft.id), changes).map((m) => ({ ...m, version: versions[m.name] ?? m.version })));
    // In case someone takes it over.
    this.packs.update(draft.id, { draft_note: this.flaggedNote(changes) });
    return this.row(draft.id);
  }

  /**
   * Put what is flagged on a live template (newer mods, changed bookmarks) in a draft: a new one,
   * with its note filled in, or the open one when `addToOpen` says so. An open draft only gets
   * what it doesn't have yet.
   */
  takeFlagged(id: string, addToOpen = false): ModpackRow {
    const live = this.row(id);
    if (live.draft_of || !live.published) throw new ConflictError(t('templates.errors.updates_published_only'));
    const flagged = flaggedChanges(live, this.packs.listMods(id));
    if (noChanges(flagged)) throw new ValidationError(t('templates.errors.no_updates'));
    const open = this.packs.draftOf(id);
    // One FSM is updating by itself is taken over, as it has most of this already.
    const automatic = isAutomatic(open);
    if (open && !addToOpen && !automatic) throw new ConflictError(t('templates.errors.has_draft'));
    const draft = this.open(id);
    const mods = this.packs.listMods(draft.id);
    const changes = open ? missingFrom(mods, flagged, () => this.packMods.installed(draft.id)) : flagged;
    if (!noChanges(changes)) this.packs.replaceMods(draft.id, withChanges(mods, changes));
    // Someone's own draft keeps an empty note; it isn't only about these.
    if (!open || open.draft_note) this.packs.update(draft.id, { draft_note: this.flaggedNote(flagged) });
    return this.row(draft.id);
  }

  /** A publish note for the flagged changes. The versions of plain updates are added in `summary`. */
  private flaggedNote({ updates, added, removed }: FlaggedChanges): string {
    if (added.length + removed.length === 0) return t('templates.updating_mods');
    const names = (list: string[]) => list.join(t('common.list_separator'));
    const parts = [
      added.length > 0 && t('templates.note_added', { names: names(added) }),
      removed.length > 0 && t('templates.note_removed', { names: names(removed) }),
      updates.length > 0 && t('templates.note_updated', { names: names(updates.map((u) => u.name)) }),
    ].filter((p) => p !== false);
    return t('templates.bookmarks_changed', { changes: parts.join('; ') }).slice(0, MAX_NOTE);
  }

  /** An independent, unpublished copy. No server uses it. */
  clone(id: string, name: string): ModpackRow {
    const from = this.row(id);
    const wanted = name.trim();
    if (this.packs.getByName(wanted)) throw new DuplicateModpackError(wanted);
    return this.copy(from, { draft_of: null, published: 0, name: wanted });
  }

  private copy(from: ModpackRow, as: { draft_of: string | null; published: 0 | 1; name: string; auto_draft?: 1 }): ModpackRow {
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
      this.packs.update(id, {
        config_json: from.config_json ?? null, bans_json: from.bans_json ?? null, mod_settings_json: from.mod_settings_json ?? null, ignore_mod_updates: from.ignore_mod_updates ?? 0, default_preset_id: defaultPreset,
        // A draft runs the exact Factorio its live version runs, so an unchanged one needs no test.
        // With a newer release on hold, the draft is where its mods get fixed, so it runs that one.
        // An automatic one never changes the Factorio version; the update check does that.
        resolved_tag: as.draft_of && (!from.held_json || as.auto_draft) ? (from.resolved_tag ?? null) : null,
        automated_updates: from.automated_updates ?? 0, auto_draft: as.auto_draft ?? 0,
      });
    })();
    this.packMods.copyFiles(from.id, id);
    return this.row(id);
  }

  config(id: string): TemplateConfig {
    const row = this.row(id);
    const bans = parseBans(row.bans_json).flatMap((b) => (b.reason ? { name: b.name, reason: b.reason } : []));
    return { ...parseConfig(row.config_json), ...(bans.length > 0 ? { banlist: bans } : {}) };
  }

  /** Settings aren't mods, so a passed mod test still counts. */
  setConfig(id: string, config: TemplateConfig): TemplateConfig {
    this.requireEditable(id);
    this.packs.update(id, { config_json: storeConfig(config), bans_json: storeBans(config.banlist ?? []) });
    return this.config(id);
  }

  /** What publishing would change. */
  changes(draftId: string): TemplateChange[] {
    const draft = this.row(draftId);
    const live = draft.draft_of ? this.row(draft.draft_of) : null;
    const out: TemplateChange[] = [];
    const diff = (what: string, from: string | null, to: string | null, about?: { kind: 'version' } | { kind: 'mod'; name: string }) =>
      from !== to && out.push({ what, from, to, ...about });
    if (live) {
      diff(t('templates.changes.name'), live.name, draft.name);
      diff(t('templates.changes.description'), live.description, draft.description);
      diff(t('templates.changes.base_game'), live.base_game, draft.base_game);
      diff(t('templates.changes.version'), live.factorio_tag, draft.factorio_tag, { kind: 'version' });
      const ignoring = (row: ModpackRow) => (row.ignore_mod_updates ? t('common.on') : t('common.off'));
      diff(t('templates.changes.ignore_updates'), ignoring(live), ignoring(draft));
      const automated = (row: ModpackRow) => (row.automated_updates ? t('common.on') : t('common.off'));
      diff(t('templates.changes.automated_updates'), automated(live), automated(draft));
      // Compared the way publish maps them: a draft's own preset stands for the live one it copies.
      // No default means the built-in Default. Built-ins go by name, which is unique among them.
      const chosen = (row: ModpackRow) => {
        const p = row.default_preset_id ? this.presets.getById(row.default_preset_id) : undefined;
        if (!p || p.builtin === 1) return { key: `builtin:${p?.name ?? 'Default'}`, name: p?.name ?? t('presets.default'), builtin: true };
        return { key: (p.modpack_id === draft.id && p.origin_id) || p.id, name: p.name, builtin: false };
      };
      const [oldDefault, newDefault] = [chosen(live), chosen(draft)];
      if (oldDefault.key !== newDefault.key) {
        // A template's own preset may share a built-in's name; say which is which.
        const label = (c: typeof oldDefault) =>
          oldDefault.name !== newDefault.name ? c.name
          : t(c.builtin ? 'templates.changes.builtin_preset' : 'templates.changes.own_preset', { name: c.name });
        out.push({ what: t('templates.changes.default_preset'), from: label(oldDefault), to: label(newDefault) });
      }
    }
    const config = (row: ModpackRow | null) => {
      const { settings, ...rest } = parseConfig(row?.config_json);
      const out = new Map(Object.entries({ ...rest, ...settings }).map(([k, v]) => [k, JSON.stringify(v)]));
      const bans = parseBans(row?.bans_json);
      if (bans.length > 0) out.set('banlist', bans.map(banText).join(t('common.list_separator')));
      return out;
    };
    const [was, now] = [config(live), config(draft)];
    for (const k of new Set([...was.keys(), ...now.keys()])) diff(t('templates.changes.config', { key: k }), was.get(k) ?? null, now.get(k) ?? null);
    const mods = (row: ModpackRow | null) => {
      const have = new Map(row ? this.packMods.installed(row.id).map((m) => [m.name, m.version]) : []);
      return new Map(
        (row ? this.packs.listMods(row.id) : []).map((m) => {
          const version =
            KNOWN_BUNDLED_MODS.has(m.name) ? t('templates.changes.included')
            : m.uploaded ? t('templates.changes.uploaded', { version: have.get(m.name), hash: m.uploaded.slice(0, 8) })
            : (m.version ?? have.get(m.name) ?? t('templates.changes.newest'));
          return [m.name, m.enabled === 1 ? version : t('templates.changes.off', { version })];
        }),
      );
    };
    const [before, after] = [mods(live), mods(draft)];
    for (const n of new Set([...before.keys(), ...after.keys()])) diff(t('templates.changes.mod', { name: n }), before.get(n) ?? null, after.get(n) ?? null, { kind: 'mod', name: n });
    out.push(...this.settingChanges(live, draft));
    const old = new Map((live ? this.presets.listByModpack(live.id) : []).map((p) => [p.id, p]));
    for (const p of this.presets.listByModpack(draft.id)) {
      const was = p.origin_id ? old.get(p.origin_id) : undefined;
      if (p.origin_id) old.delete(p.origin_id);
      if (!was) diff(t('templates.changes.preset', { name: p.name }), null, t('templates.changes.added'));
      else if (JSON.stringify(presetFields(was)) !== JSON.stringify(presetFields(p))) {
        diff(t('templates.changes.preset', { name: p.name }), was.name === p.name ? t('templates.changes.before') : was.name, t('templates.changes.changed'));
      }
    }
    for (const p of old.values()) diff(t('templates.changes.preset', { name: p.name }), t('templates.changes.present'), null);
    return out;
  }

  private settingChanges(live: ModpackRow | null, draft: ModpackRow): TemplateChange[] {
    const now = parseSettings(draft.mod_settings_json);
    if (!now || (live && live.mod_settings_json === draft.mod_settings_json)) return [];
    const was = live ? templateSettings(live) : {};
    // The live file may list every default too, so what it has and the draft doesn't isn't always a change.
    const names = new Set([...(live?.mod_settings_json != null ? Object.keys(was) : []), ...Object.keys(now)]);
    const text = (v: ReturnType<typeof valueText>) => v ?? t('templates.changes.default');
    const out = [...names].sort()
      .map((name) => ({ what: t('templates.changes.mod_setting', { name }), from: text(valueText(was[name])), to: text(valueText(now[name])) }))
      .filter((c) => c.from !== c.to);
    if (out.length > 0 || !live) return out;
    return [{ what: t('templates.changes.mod_settings'), from: t('templates.changes.before'), to: t('templates.changes.changed') }];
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
      c.kind === 'version' || (c.kind === 'mod' && [c.from, c.to].every((v) => v && /^\d[\d.]*$/.test(v)));
    const listed =
      this.row(draftId).draft_of && changes.every(update)
        ? changes.map((c) => t('templates.update_item', { name: c.kind === 'mod' ? c.name : 'Factorio', from: c.from, to: c.to })).join(t('common.list_separator'))
        : '';
    // A draft made from what was flagged starts its note with why.
    const lead = this.row(draftId).draft_note ?? '';
    const suggestedNote = lead && listed ? t('templates.note_with_updates', { lead, listed }) : lead || listed;
    return { changed: changes.length > 0, suggestedNote: suggestedNote.slice(0, MAX_NOTE), warning: this.downgrade(draftId), needsTest: this.needsTest(draftId) };
  }

  /**
   * Make a draft the live version. `loaded` is for automated updates: the revision that Factorio
   * loaded, which stands in for the mod test. It counts for exactly those files, and only while
   * the draft is still FSM's own.
   */
  async publish(id: string, note: string, loaded?: string): Promise<{ id: string; servers: string[] }> {
    const draft = this.row(id);
    if (!draft.draft_of && draft.published) throw new ConflictError(t('templates.errors.no_draft_publish'));
    if (!note.trim()) throw new ValidationError(t('templates.errors.needs_note'));
    const status = await this.packMods.status(draft.id);
    if (!status.ready) throw new ConflictError(t('templates.errors.mods_not_ready'));
    const liveId = draft.draft_of ?? draft.id;
    const live = this.row(liveId);
    const clash = this.packs.getByName(draft.name);
    if (clash && clash.id !== liveId) throw new DuplicateModpackError(draft.name);
    const versions = new Map(this.packMods.installed(draft.id).map((m) => [m.name, m.version]));
    await this.packMods.learnVersion(draft.id);
    const needsTest = this.needsTest(draft.id);
    if (needsTest && loaded === undefined && !this.testPassed(draft.id)) {
      throw new ConflictError(t('templates.errors.test_first'));
    }
    // Checking takes a moment; make sure it was for what is being published.
    const again = this.row(draft.id);
    if (again.updated_at !== draft.updated_at || !(await this.packMods.status(draft.id)).ready) {
      throw new ConflictError(t('templates.errors.changed_while_checking'));
    }
    const tested = this.packMods.describe(draft.id).factorioVersion;
    // Untested, what Factorio loads is the live version's, so its version and any hold stay too.
    const resolved = !needsTest ? (live.resolved_tag ?? null)
      : followsReleases(draft.factorio_tag) && /^\d+\.\d+\.\d+$/.test(tested) ? tested : null;
    if (needsTest && resolved) await this.packMods.nameImage(draft.factorio_tag, resolved);
    if (loaded !== undefined && (!isAutomatic(this.row(draft.id)) || this.packMods.revision(draft.id) !== loaded)) {
      throw new ConflictError(t('templates.errors.changed_while_checking'));
    }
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
        factorio_tag: draft.factorio_tag, ignore_mod_updates: draft.ignore_mod_updates ?? 0, default_preset_id: defaultPreset, folder: newFolder, published: 1, resolved_tag: resolved, config_json: draft.config_json ?? null, bans_json: draft.bans_json ?? null, mod_settings_json: draft.mod_settings_json ?? null, held_json: needsTest ? null : (live.held_json ?? null), test_json: null,
        // The update job looks at the published mods again straight after.
        mod_updates_json: null,
        automated_updates: draft.automated_updates ?? 0, auto_failed_json: null, auto_draft: 0,
        ...(draft.ignore_mod_updates ? { bookmark_changes_json: null } : {}),
      });
      this.events.add(liveId, note);
    })();
    if (draft.draft_of) this.packMods.adopt(draft.id, liveId);
    this.releaseFolder(oldFolder);
    this.onPublished(liveId);
    return { id: liveId, servers: this.servers.listByModpack(liveId).filter((s) => s.modpack_mounted === 1).map((s) => s.id) };
  }

  /**
   * Put a built-in template back as it came: its draft, its own presets, its config and its
   * default World Gen Preset go.
   * Servers using it get the change like a publish.
   */
  reset(id: string): void {
    const live = this.row(id);
    if (!live.builtin || live.draft_of) throw new ConflictError(t('templates.errors.reset_builtin_only'));
    if (this.packs.draftOf(id)) this.discard(id);
    this.db.transaction(() => {
      this.presets.deleteByModpack(id);
      // Empty rather than null, which would leave the settings in its file.
      this.packs.update(id, { config_json: null, bans_json: null, default_preset_id: null, ...(live.mod_settings_json != null ? { mod_settings_json: '{}' } : {}) });
      this.events.add(id, t('templates.reset_note'), 'reset');
    })();
    this.packMods.writeSettings(id);
    this.onPublished(id);
  }

  /** Throw a draft away: its downloads stop and the live version is as it was. */
  discard(id: string): void {
    const draft = this.packs.draftOf(id) ?? this.row(id);
    if (!draft.draft_of) throw new ConflictError(t('templates.errors.no_draft_discard'));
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

  /** The mod startup settings a server's next start uses, when its template has any saved. */
  nextModSettings(serverId: string): string | null {
    const server = this.servers.getById(serverId);
    if (server?.modpack_mounted !== 1 || !server.applied_modpack_id) return null;
    return this.packs.getById(server.applied_modpack_id)?.mod_settings_json ?? null;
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
      template_mod_settings_json: live.mod_settings_json ?? null,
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
