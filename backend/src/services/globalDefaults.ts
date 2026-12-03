import { kvGet, kvSet, type DB } from '../db/index.js';
import { ValidationError } from '../lib/errors.js';
import type { ServerRow } from '../db/models.js';
import { serverConfig } from './templateConfig.js';
import { serverFiles, deepMerge } from './serverFiles.js';

const MANAGED_KEYS = ['name', 'description', 'max_players'];
const KV_ADVANCED = 'default_advanced_settings_json';

/** Global advanced server-settings defaults = hard-coded defaults ⊕ admin overrides. */
export function getGlobalAdvancedSettings(db: DB): Record<string, unknown> {
  const hardcoded = serverFiles.defaultAdvancedSettings();
  const raw = kvGet(db, KV_ADVANCED);
  if (!raw) return hardcoded;
  try {
    return deepMerge(hardcoded, JSON.parse(raw) as Record<string, unknown>);
  } catch {
    return hardcoded;
  }
}

/** Replace the admin's global advanced-settings overrides (managed keys stripped). */
export function setGlobalAdvancedSettings(db: DB, settings: Record<string, unknown>): void {
  const clean = { ...settings };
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
 * modpackId / mapTemplateId are *creation* defaults (snapshot-at-create), not
 * cascading — they pre-fill a new server and are then owned by it.
 */
export interface GlobalDefaults {
  maxPlayers: number;
  autoRestart: boolean;
  autoRestartTemplates: boolean;
  autoRestartUpdates: boolean;
  autoBackup: boolean;
  backupIntervalMinutes: number;
  backupKeep: number;
  backupKeepManual: number;
  modpackId: string | null;
  mapTemplateId: string | null;
}

/** One cascading scalar setting: how it maps between API, kv and server columns. */
export interface CascadeDef {
  key: 'maxPlayers' | 'autoRestart' | 'autoRestartTemplates' | 'autoRestartUpdates' | 'autoBackup' | 'backupIntervalMinutes' | 'backupKeep' | 'backupKeepManual';
  kv: string;
  col: string; // server value column
  ovr: string; // server "<col>_overridden" flag column
  type: 'bool' | 'int';
  fallback: number; // hard-coded default (bool as 0/1) when the global is unset
  min?: number;
}

export const CASCADE: CascadeDef[] = [
  { key: 'maxPlayers', kv: 'default_max_players', col: 'max_players', ovr: 'max_players_overridden', type: 'int', fallback: 0, min: 0 },
  { key: 'autoRestart', kv: 'default_auto_restart', col: 'auto_restart', ovr: 'auto_restart_overridden', type: 'bool', fallback: 0 },
  { key: 'autoRestartTemplates', kv: 'default_auto_restart_templates', col: 'auto_restart_templates', ovr: 'auto_restart_templates_overridden', type: 'bool', fallback: 0 },
  { key: 'autoRestartUpdates', kv: 'default_auto_restart_updates', col: 'auto_restart_updates', ovr: 'auto_restart_updates_overridden', type: 'bool', fallback: 0 },
  { key: 'autoBackup', kv: 'default_auto_backup', col: 'auto_backup', ovr: 'auto_backup_overridden', type: 'bool', fallback: 0 },
  { key: 'backupIntervalMinutes', kv: 'default_backup_interval_minutes', col: 'backup_interval_minutes', ovr: 'backup_interval_minutes_overridden', type: 'int', fallback: 15, min: 5 },
  { key: 'backupKeep', kv: 'default_backup_keep', col: 'backup_keep', ovr: 'backup_keep_overridden', type: 'int', fallback: 10, min: 1 },
  { key: 'backupKeepManual', kv: 'default_backup_keep_manual', col: 'backup_keep_manual', ovr: 'backup_keep_manual_overridden', type: 'int', fallback: 10, min: 1 },
];

const KV_MODPACK = 'default_modpack_id';
const KV_MAP_TEMPLATE = 'default_map_template_id';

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
    autoBackup: val('autoBackup') === 1,
    backupIntervalMinutes: val('backupIntervalMinutes'),
    backupKeep: val('backupKeep'),
    backupKeepManual: val('backupKeepManual'),
    modpackId: kvGet(db, KV_MODPACK) || null,
    mapTemplateId: kvGet(db, KV_MAP_TEMPLATE) || null,
  };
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
  if (patch.mapTemplateId !== undefined) kvSet(db, KV_MAP_TEMPLATE, patch.mapTemplateId ?? '');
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

/** What a server gets for a setting it doesn't set itself: its template's value, or the global one. */
export function inheritedValue(
  db: DB, def: CascadeDef, server: { template_config_json?: string | null },
): { value: number; from: 'template' | 'global' } {
  const own = (serverConfig(server) as Partial<Record<CascadeDef['key'], number | boolean>>)[def.key];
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
  if (!def) throw new ValidationError(`Unknown setting "${key}"`);
  const server = db.prepare<ServerRow>('SELECT * FROM servers WHERE id = ?').get(serverId)!;
  db.prepare(`UPDATE servers SET ${def.col} = ?, ${def.ovr} = 0 WHERE id = ?`).run(
    inheritedValue(db, def, server).value,
    serverId,
  );
}

/** UI-facing view (adds resolved modpack/template names when provided). */
export function globalDefaultsDto(
  db: DB,
  names?: { modpackName?: string | null; mapTemplateName?: string | null },
) {
  const g = getGlobalDefaults(db);
  return {
    ...g,
    modpackName: names?.modpackName ?? null,
    mapTemplateName: names?.mapTemplateName ?? null,
  };
}
