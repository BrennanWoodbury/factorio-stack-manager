import type { DB, SqlValue } from './index.js';
import { inheritsList, type PlayerListKey, type ServerRow } from './models.js';

type NamedParams = Record<string, SqlValue>;

/** Data access for the `servers` table. Pure persistence, no orchestration. */
export class ServersRepo {
  constructor(private readonly db: DB) {}

  insert(row: ServerRow): void {
    this.db
      .prepare(
        `INSERT INTO servers
          (id, name, subdomain, description, max_players, game_port, rcon_port,
           rcon_password, save_name, generate_new_save, factorio_username,
           factorio_token, factorio_tag, container_id, status, game_mode,
           map_gen_settings_json, map_settings_json, dns_enabled,
           lifecycle, expires_at, draft_state_json,
           auto_restart, backup_keep_manual,
           auto_restart_overridden, backup_keep_manual_overridden, max_players_overridden)
         VALUES
          (@id, @name, @subdomain, @description, @max_players, @game_port, @rcon_port,
           @rcon_password, @save_name, @generate_new_save, @factorio_username,
           @factorio_token, @factorio_tag, @container_id, @status, @game_mode,
           @map_gen_settings_json, @map_settings_json, @dns_enabled,
           @lifecycle, @expires_at, @draft_state_json,
           @auto_restart, @backup_keep_manual,
           @auto_restart_overridden, @backup_keep_manual_overridden, @max_players_overridden)`,
      )
      // node:sqlite supports named params via an object argument
      // No limit given means it follows the defaults.
      .run({ ...row, max_players_overridden: row.max_players > 0 ? 1 : 0 } as unknown as NamedParams);
  }

  getById(id: string): ServerRow | undefined {
    return this.db.prepare<ServerRow>('SELECT * FROM servers WHERE id = ?').get(id);
  }

  /** Subdomain lookup for uniqueness — active servers only (drafts hold placeholders). */
  getBySubdomain(subdomain: string): ServerRow | undefined {
    return this.db
      .prepare<ServerRow>("SELECT * FROM servers WHERE subdomain = ? AND lifecycle = 'active'")
      .get(subdomain);
  }

  /** Real (active) servers only — the single choke-point that keeps drafts out of
   *  every operational path (listing, ports, DNS, resume-on-boot, backups). */
  list(): ServerRow[] {
    return this.db
      .prepare<ServerRow>("SELECT * FROM servers WHERE lifecycle = 'active' ORDER BY created_at ASC")
      .all();
  }

  /** In-progress wizard drafts, newest activity first (for "Continue new server"). */
  listDrafts(): ServerRow[] {
    return this.db
      .prepare<ServerRow>("SELECT * FROM servers WHERE lifecycle = 'draft' ORDER BY updated_at DESC")
      .all();
  }

  /** Persist wizard state (called as the user progresses). Drafts never expire. */
  setDraftState(id: string, json: string): void {
    this.db
      .prepare(
        "UPDATE servers SET draft_state_json = ?, expires_at = NULL, updated_at = datetime('now') " +
          "WHERE id = ? AND lifecycle = 'draft'",
      )
      .run(json, id);
  }

  /** Promote a draft to a real server: claim its subdomain + ports, clear draft state. */
  promoteToActive(id: string, subdomain: string, gamePort: number, rconPort: number): void {
    this.db
      .prepare(
        "UPDATE servers SET lifecycle = 'active', subdomain = ?, game_port = ?, rcon_port = ?, " +
          "expires_at = NULL, draft_state_json = NULL, updated_at = datetime('now') " +
          "WHERE id = ? AND lifecycle = 'draft'",
      )
      .run(subdomain, gamePort, rconPort, id);
  }

  /** Revert a promotion (finalize rolled back, e.g. DNS failed): back to draft, no ports. */
  demoteToDraft(id: string): void {
    this.db
      .prepare(
        "UPDATE servers SET lifecycle = 'draft', game_port = 0, rcon_port = 0, expires_at = NULL, " +
          "updated_at = datetime('now') WHERE id = ?",
      )
      .run(id);
  }

  setStatus(id: string, status: string, containerId?: string | null): void {
    if (containerId === undefined) {
      this.db
        .prepare("UPDATE servers SET status = ?, updated_at = datetime('now') WHERE id = ?")
        .run(status, id);
    } else {
      this.db
        .prepare(
          "UPDATE servers SET status = ?, container_id = ?, updated_at = datetime('now') WHERE id = ?",
        )
        .run(status, containerId, id);
    }
  }

  update(
    id: string,
    fields: Partial<
      Pick<
        ServerRow,
        | 'name'
        | 'description'
        | 'max_players'
        | 'subdomain'
        | 'save_name'
        | 'generate_new_save'
        | 'factorio_username'
        | 'factorio_token'
      >
    >,
  ): void {
    const keys = Object.keys(fields);
    if (keys.length === 0) return;
    const setClause = keys.map((k) => `${k} = @${k}`).join(', ');
    this.db
      .prepare(
        `UPDATE servers SET ${setClause}, updated_at = datetime('now') WHERE id = @id`,
      )
      .run({ ...fields, id } as unknown as NamedParams);
  }

  setSettingsJson(id: string, json: string): void {
    this.db
      .prepare("UPDATE servers SET settings_json = ?, updated_at = datetime('now') WHERE id = ?")
      .run(json, id);
  }

  setDesiredState(id: string, state: 'running' | 'stopped'): void {
    this.db.prepare('UPDATE servers SET desired_state = ? WHERE id = ?').run(state, id);
  }

  setWhitelistJson(id: string, json: string): void {
    this.db
      .prepare("UPDATE servers SET whitelist_json = ?, updated_at = datetime('now') WHERE id = ?")
      .run(json, id);
  }

  setAdminlistJson(id: string, json: string): void {
    this.db
      .prepare("UPDATE servers SET adminlist_json = ?, updated_at = datetime('now') WHERE id = ?")
      .run(json, id);
  }

  setInheritsList(id: string, list: PlayerListKey, inherit: boolean): void {
    const row = this.getById(id);
    if (!row) return;
    const off = (['whitelist', 'adminlist', 'banlist'] as const).filter((l) => (l === list ? !inherit : !inheritsList(row, l)));
    this.db
      .prepare("UPDATE servers SET not_inherited_json = ?, updated_at = datetime('now') WHERE id = ?")
      .run(off.length > 0 ? JSON.stringify(off) : null, id);
  }

  /** Not a change to the server, so `updated_at` stays. */
  setInheritedBans(id: string, json: string | null): void {
    this.db.prepare('UPDATE servers SET inherited_bans_json = ? WHERE id = ?').run(json, id);
  }

  setMapGenSettingsJson(id: string, json: string): void {
    this.db
      .prepare("UPDATE servers SET map_gen_settings_json = ?, updated_at = datetime('now') WHERE id = ?")
      .run(json, id);
  }

  setMapSettingsJson(id: string, json: string | null): void {
    this.db
      .prepare("UPDATE servers SET map_settings_json = ?, updated_at = datetime('now') WHERE id = ?")
      .run(json, id);
  }

  setAppliedModpack(id: string, modpackId: string | null): void {
    this.db
      .prepare("UPDATE servers SET applied_modpack_id = ?, updated_at = datetime('now') WHERE id = ?")
      .run(modpackId, id);
  }

  /** Point a server at a pack's shared mods folder, or back at its own. */
  setModpackLink(id: string, packId: string | null): void {
    this.db
      .prepare("UPDATE servers SET applied_modpack_id = ?, modpack_mounted = ?, updated_at = datetime('now') WHERE id = ?")
      .run(packId, packId ? 1 : 0, id);
  }

  modsFolder(id: string): string | null {
    return (
      this.db
        .prepare<{ f: string | null }>('SELECT mods_folder AS f FROM servers WHERE id = ? AND modpack_mounted = 1')
        .get(id)?.f ?? null
    );
  }

  modsFolderInUse(folder: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM servers WHERE mods_folder = ? AND modpack_mounted = 1 LIMIT 1').get(folder);
  }

  linkedPack(id: string): string | null {
    return (
      this.db
        .prepare<{ pack: string }>('SELECT applied_modpack_id AS pack FROM servers WHERE id = ? AND modpack_mounted = 1')
        .get(id)?.pack ?? null
    );
  }

  /** Servers currently marked as using a given modpack (for re-apply UI). */
  listByModpack(modpackId: string): ServerRow[] {
    return this.db
      .prepare<ServerRow>('SELECT * FROM servers WHERE applied_modpack_id = ?')
      .all(modpackId);
  }

  delete(id: string): void {
    // port_allocations and dns_records cascade via FK ON DELETE CASCADE.
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM kv WHERE key IN (?, ?, ?)').run('save-origins:' + id, 'active-save:' + id, 'replaced-active:' + id);
      this.db.prepare('DELETE FROM servers WHERE id = ?').run(id);
    })();
  }
}
