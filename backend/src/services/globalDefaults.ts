import { kvGet, kvJson, kvSet, type DB } from '../db/index.js';
import { ValidationError } from '../lib/errors.js';
import type { ServerRow } from '../db/models.js';
import { DEFAULT_BUILTIN } from './builtinTemplates.js';
import { parseConfig, serverConfig } from './templateConfig.js';
import { serverFiles, deepMerge, replaceSettingFields } from './serverFiles.js';
import { t } from '../lib/i18n.js';

const MANAGED_KEYS = ['name', 'description', 'max_players'];
const KV_ADVANCED = 'default_advanced_settings_json';

function getStoredAdvancedSettings(db: DB): Record<string, unknown> {
  return kvJson<Record<string, unknown>>(db, KV_ADVANCED, {});
}

/** Global advanced server-settings defaults = hard-coded defaults ⊕ admin overrides. */
export function getGlobalAdvancedSettings(db: DB): Record<string, unknown> {
  return deepMerge(serverFiles.defaultAdvancedSettings(), getStoredAdvancedSettings(db));
}

/** Replace the admin's overrides, or just the named fields when saving part of the form. */
export function setGlobalAdvancedSettings(db: DB, settings: Record<string, unknown>, fields?: string[]): void {
  const clean = fields ? replaceSettingFields(getStoredAdvancedSettings(db), settings, fields) : { ...settings };
  for (const k of MANAGED_KEYS) delete clean[k];
  kvSet(db, KV_ADVANCED, JSON.stringify(clean));
}

/**
 * Global server defaults with per-server override. Each scalar "cascading" setting
 * has a global default (kv) plus, on every server, a value column and an
 * `<col>_overridden` flag. A server whose flag is 0 tracks the global — changing
 * the global pushes the new value into its row; a server whose flag is 1 is frozen
 * until reset. New servers are seeded from the global with the flag 0 (inheriting).
 *
 * modpackId is a *creation* default (snapshot-at-create), not
 * cascading — they pre-fill a new server and are then owned by it.
 */
export interface GlobalDefaults {
  maxPlayers: number;
  autoRestart: boolean;
  autoRestartTemplates: boolean;
  autoRestartUpdates: boolean;
  backupKeepManual: number;
  modpackId: string | null;
}

/** One cascading scalar setting: how it maps between API, kv and server columns. */
export interface CascadeDef {
  key: 'maxPlayers' | 'autoRestart' | 'autoRestartTemplates' | 'autoRestartUpdates' | 'backupKeepManual';
  kv: string;
  col: string; // server value column
  ovr: string; // server "<col>_overridden" flag column
  type: 'bool' | 'int';
  fallback: number; // hard-coded default (bool as 0/1) when the global is unset
  min?: number;
}

export const CASCADE: CascadeDef[] = [
  { key: 'maxPlayers', kv: 'default_max_players', col: 'max_players', ovr: 'max_players_overridden', type: 'int', fallback: 0, min: 0 },
  { key: 'autoRestart', kv: 'default_auto_restart', col: 'auto_restart', ovr: 'auto_restart_overridden', type: 'bool', fallback: 1 },
  { key: 'autoRestartTemplates', kv: 'default_auto_restart_templates', col: 'auto_restart_templates', ovr: 'auto_restart_templates_overridden', type: 'bool', fallback: 1 },
  { key: 'autoRestartUpdates', kv: 'default_auto_restart_updates', col: 'auto_restart_updates', ovr: 'auto_restart_updates_overridden', type: 'bool', fallback: 1 },
  { key: 'backupKeepManual', kv: 'default_backup_keep_manual', col: 'backup_keep_manual', ovr: 'backup_keep_manual_overridden', type: 'int', fallback: 10, min: 1 },
];

const KV_MODPACK = 'default_modpack_id';

/** The stored numeric column value a cascading global resolves to (clamped/normalised). */
export function globalColumnValue(db: DB, def: CascadeDef): number {
  const raw = Number(kvGet(db, def.kv));
  const v = Number.isFinite(raw) && kvGet(db, def.kv) !== null ? raw : def.fallback;
  return def.type === 'bool' ? (v ? 1 : 0) : Math.max(def.min ?? 0, Math.floor(v));
}

export function getGlobalDefaults(db: DB): GlobalDefaults {
  const val = (key: CascadeDef['key']) => globalColumnValue(db, CASCADE.find((d) => d.key === key)!);
  return {
    maxPlayers: val('maxPlayers'),
    autoRestart: val('autoRestart') === 1,
    autoRestartTemplates: val('autoRestartTemplates') === 1,
    autoRestartUpdates: val('autoRestartUpdates') === 1,
    backupKeepManual: val('backupKeepManual'),
    modpackId: defaultTemplateId(db),
  };
}

/**
 * The template a new server starts with: the chosen default while it's still published, otherwise
 * Space Age (Stable). Null only before `ensureBuiltins` has made the built-in templates.
 */
export function defaultTemplateId(db: DB): string | null {
  const live = (column: 'id' | 'builtin', value: string) =>
    db.prepare<{ id: string }>(`SELECT id FROM modpacks WHERE ${column} = ? AND published = 1 AND draft_of IS NULL`).get(value)?.id;
  return live('id', kvGet(db, KV_MODPACK) ?? '') ?? live('builtin', DEFAULT_BUILTIN) ?? null;
}

/** Store the default template on an install where none was ever chosen. Runs after `ensureBuiltins`. */
export function seedDefaultTemplate(db: DB): void {
  const id = defaultTemplateId(db);
  if (id && kvGet(db, KV_MODPACK) === undefined) kvSet(db, KV_MODPACK, id);
}

/**
 * Set global defaults. For each changed cascading setting, persist it and push the
 * new value into every server that is inheriting it (`<ovr> = 0`). modpack/template
 * defaults are stored only (creation-time, never pushed).
 */
export function setGlobalDefaults(db: DB, patch: Partial<GlobalDefaults>): void {
  for (const def of CASCADE) {
    const v = patch[def.key];
    if (v === undefined) continue;
    const num = def.type === 'bool' ? (v ? 1 : 0) : Math.max(def.min ?? 0, Math.floor(Number(v)));
    kvSet(db, def.kv, String(num));
  }
  refreshInherited(db);
  if (patch.modpackId !== undefined) kvSet(db, KV_MODPACK, patch.modpackId ?? '');
}

/** Column values (+ overridden flags = 0) to seed a new server from the current globals. */
export function seedCascadeColumns(db: DB): Record<string, number> {
  const out: Record<string, number> = {};
  for (const def of CASCADE) {
    out[def.col] = globalColumnValue(db, def);
    out[def.ovr] = 0;
  }
  return out;
}

/**
 * FSM's own settings, as opposed to the game's. A server takes its template's game settings
 * when it starts, but these follow the template as soon as it's published.
 */
const LIVE_FROM_TEMPLATE = new Set<CascadeDef['key']>(['autoRestart', 'autoRestartTemplates', 'autoRestartUpdates']);

/** What a server gets for a setting it doesn't set itself: its template's value, or the global one. */
export function inheritedValue(
  db: DB, def: CascadeDef,
  server: { template_config_json?: string | null; applied_modpack_id?: string | null; modpack_mounted?: number },
): { value: number; from: 'template' | 'global' } {
  const live = LIVE_FROM_TEMPLATE.has(def.key) && server.modpack_mounted === 1 && server.applied_modpack_id
    ? db.prepare<{ config_json: string | null }>('SELECT config_json FROM modpacks WHERE id = ?').get(server.applied_modpack_id)
    : undefined;
  const config = live ? parseConfig(live.config_json) : serverConfig(server);
  const own = (config as Partial<Record<CascadeDef['key'], number | boolean>>)[def.key];
  return own === undefined ? { value: globalColumnValue(db, def), from: 'global' } : { value: Number(own), from: 'template' };
}

/** Bring the settings servers inherit up to date; all servers, or one. */
export function refreshInherited(db: DB, serverId?: string): void {
  const servers = serverId
    ? db.prepare<ServerRow>('SELECT * FROM servers WHERE id = ?').all(serverId)
    : db.prepare<ServerRow>('SELECT * FROM servers').all();
  for (const s of servers) {
    for (const def of CASCADE) {
      // Column names come from the CASCADE constant, never user input.
      db.prepare(`UPDATE servers SET ${def.col} = ? WHERE id = ? AND ${def.ovr} = 0`).run(inheritedValue(db, def, s).value, s.id);
    }
  }
}

/** The game settings a server's own are laid over: global defaults, then its template's. */
export function inheritedSettings(db: DB, server: { template_config_json?: string | null }): Record<string, unknown> {
  return deepMerge(getGlobalAdvancedSettings(db), serverConfig(server).settings ?? {});
}

/** Reset one server setting back to what it inherits. */
export function resetServerSetting(db: DB, serverId: string, key: string): void {
  const def = CASCADE.find((d) => d.key === key);
  if (!def) throw new ValidationError(t('settings.errors.unknown', { key }));
  const server = db.prepare<ServerRow>('SELECT * FROM servers WHERE id = ?').get(serverId)!;
  db.prepare(`UPDATE servers SET ${def.col} = ?, ${def.ovr} = 0 WHERE id = ?`).run(
    inheritedValue(db, def, server).value,
    serverId,
  );
}

/** UI-facing view (adds resolved modpack/template names when provided). */
export function globalDefaultsDto(
  db: DB,
  names?: { modpackName?: string | null },
) {
  const g = getGlobalDefaults(db);
  return {
    ...g,
    modpackName: names?.modpackName ?? null,
  };
}
