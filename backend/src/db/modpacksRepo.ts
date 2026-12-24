import type { DB, SqlValue } from './index.js';

export type BaseGame = 'vanilla' | 'space_age';

export interface ModpackRow {
  id: string;
  name: string;
  description: string;
  factorio_version: string;
  /** What the mods sit on, and the image tag they run with. Drive world generation. */
  base_game: BaseGame;
  factorio_tag: string;
  /** Set on a draft: the live template it will replace. */
  draft_of: string | null;
  /** A draft's name; `name` itself must stay unique. Repo reads already swap it in. */
  draft_name?: string | null;
  published: number;
  /** Folder of the published version's mods; null means the template's own id. */
  folder: string | null;
  /** Which built-in template this is, if it is one. */
  builtin?: string | null;
  /** Exact version behind a Stable/Experimental template. */
  resolved_tag?: string | null;
  /** A Factorio update its mods don't support (HeldUpdate). */
  held_json?: string | null;
  /** Settings its servers inherit (TemplateConfig). */
  config_json?: string | null;
  /** Players its servers ban (Ban[]). Part of its config, but stored apart: an older FSM refuses a config with a key it doesn't know. */
  bans_json?: string | null;
  /** Its mods' startup settings that differ from the defaults (SettingValues); null while its mod-settings.dat decides. */
  mod_settings_json?: string | null;
  /** The last test of this draft's mods (DraftTest). */
  test_json?: string | null;
  /** Don't look for newer releases of its mods. */
  ignore_mod_updates?: number;
  /** Newer mod releases the update job found (ModUpdatesFound). */
  mod_updates_json?: string | null;
  /** How the account's bookmarks differ from its mods, as the bookmarks check found them (BookmarkChanges). */
  bookmark_changes_json?: string | null;
  /** Let FSM test and publish newer mods, and new bookmarks on Bookmarked Mods, by itself (jobs/autoUpdates.ts). */
  automated_updates?: number;
  /** Why FSM didn't publish the updates it last tried by itself (FailedUpdate). */
  auto_failed_json?: string | null;
  /** 1 on a draft FSM made to test and publish updates by itself, until someone takes it over. */
  auto_draft?: number;
  /** A draft's publish note, filled in when it was made for it. */
  draft_note?: string | null;
  /** The World Gen Preset its new servers start with: one of its own or a built-in. Null: the built-in Default. */
  default_preset_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ModpackModRow {
  modpack_id: string;
  name: string;
  enabled: number; // 0 | 1
  version: string | null; // null = latest
  /** Set when its file was uploaded rather than downloaded: the file's hash. */
  uploaded?: string | null;
}

/** Data access for the shared modpack registry (`modpacks` + `modpack_mods`). */
export class ModpacksRepo {
  constructor(private readonly db: DB) {}

  insert(
    row: Pick<ModpackRow, 'id' | 'name' | 'description' | 'factorio_version'> &
      Partial<Pick<ModpackRow, 'base_game' | 'factorio_tag' | 'draft_of' | 'published'>>,
  ): void {
    this.db
      .prepare(
        `INSERT INTO modpacks (id, name, description, factorio_version, base_game, factorio_tag, draft_of, draft_name, published)
         VALUES (@id, @name, @description, @factorio_version, @base_game, @factorio_tag, @draft_of, @draft_name, @published)`,
      )
      .run({
        base_game: 'space_age', factorio_tag: 'stable', draft_of: null, published: 1, ...row,
        ...(row.draft_of ? { name: `draft:${row.id}`, draft_name: row.name } : { draft_name: null }),
      } as unknown as Record<string, SqlValue>);
  }

  getById(id: string): ModpackRow | undefined {
    return named(this.db.prepare<ModpackRow>('SELECT * FROM modpacks WHERE id = ?').get(id));
  }

  getByName(name: string): ModpackRow | undefined {
    return this.db.prepare<ModpackRow>('SELECT * FROM modpacks WHERE name = ? AND draft_of IS NULL').get(name);
  }

  /** Templates whose default World Gen Preset was this one go back to the built-in Default. */
  clearDefaultPreset(presetId: string): void {
    this.db.prepare('UPDATE modpacks SET default_preset_id = NULL WHERE default_preset_id = ?').run(presetId);
  }

  list(): ModpackRow[] {
    return this.db.prepare<ModpackRow>('SELECT * FROM modpacks WHERE draft_of IS NULL ORDER BY name ASC').all();
  }

  update(id: string, fields: Partial<Omit<ModpackRow, 'id' | 'created_at' | 'updated_at'>>): void {
    if (fields.name !== undefined && this.getById(id)?.draft_of) {
      const { name, ...rest } = fields;
      fields = { ...rest, draft_name: name };
    }
    const keys = Object.keys(fields);
    if (keys.length === 0) return;
    const setClause = keys.map((k) => `${k} = @${k}`).join(', ');
    this.db
      .prepare(`UPDATE modpacks SET ${setClause}, updated_at = datetime('now') WHERE id = @id`)
      .run({ ...fields, id } as unknown as Record<string, SqlValue>);
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM modpacks WHERE id = ?').run(id);
  }

  /** Not a change to the template, so `updated_at` stays. */
  setTest(id: string, json: string | null): void {
    this.db.prepare('UPDATE modpacks SET test_json = ? WHERE id = ?').run(json, id);
  }

  /** What the update job found, without counting as a change to the template. */
  setModUpdates(id: string, json: string | null): void {
    this.db.prepare('UPDATE modpacks SET mod_updates_json = ? WHERE id = ?').run(json, id);
  }

  /** What the bookmarks check found, without counting as a change to the template. */
  setBookmarkChanges(id: string, json: string | null): void {
    this.db.prepare('UPDATE modpacks SET bookmark_changes_json = ? WHERE id = ?').run(json, id);
  }

  /** The updates FSM tried by itself and why they weren't published; no change to the template. */
  setAutoFailed(id: string, json: string | null): void {
    this.db.prepare('UPDATE modpacks SET auto_failed_json = ? WHERE id = ?').run(json, id);
  }

  automaticDrafts(): ModpackRow[] {
    return this.db.prepare<ModpackRow>('SELECT * FROM modpacks WHERE draft_of IS NOT NULL AND auto_draft = 1').all();
  }

  getBuiltin(key: string): ModpackRow | undefined {
    return this.db.prepare<ModpackRow>('SELECT * FROM modpacks WHERE builtin = ?').get(key);
  }

  draftOf(id: string): ModpackRow | undefined {
    return named(this.db.prepare<ModpackRow>('SELECT * FROM modpacks WHERE draft_of = ?').get(id));
  }

  folderInUse(folder: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM modpacks WHERE COALESCE(folder, id) = ? LIMIT 1').get(folder);
  }

  // ---- pack contents ----

  listMods(modpackId: string): ModpackModRow[] {
    return this.db
      .prepare<ModpackModRow>('SELECT * FROM modpack_mods WHERE modpack_id = ? ORDER BY name ASC')
      .all(modpackId);
  }

  /** Replace all mods in a pack atomically. */
  replaceMods(
    modpackId: string,
    mods: { name: string; enabled: boolean; version?: string | null; uploaded?: string | null }[],
  ): void {
    this.db.transaction(() => {
      // Saving the list doesn't say where files came from, so keep what is known.
      const before = new Map(this.listMods(modpackId).map((m) => [m.name, m.uploaded ?? null]));
      this.db.prepare('DELETE FROM modpack_mods WHERE modpack_id = ?').run(modpackId);
      const stmt = this.db.prepare(
        'INSERT INTO modpack_mods (modpack_id, name, enabled, version, uploaded) VALUES (?, ?, ?, ?, ?)',
      );
      for (const m of mods) {
        stmt.run(modpackId, m.name, m.enabled ? 1 : 0, m.version ?? null, m.uploaded !== undefined ? m.uploaded : (before.get(m.name) ?? null));
      }
      this.db
        .prepare("UPDATE modpacks SET updated_at = datetime('now') WHERE id = ?")
        .run(modpackId);
    })();
  }
}

function named(row: ModpackRow | undefined): ModpackRow | undefined {
  return row?.draft_of ? { ...row, name: row.draft_name ?? row.name } : row;
}
