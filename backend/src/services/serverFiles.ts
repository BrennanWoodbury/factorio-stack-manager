import fs from 'node:fs';
import path from 'node:path';
import { serversDir, modpacksDir, getHostServersDir, getHostModpacksDir } from '../config.js';
import type { ServerRow } from '../db/models.js';
import type { FactorioAccount } from './factorioAccount.js';
import { ValidationError } from '../lib/errors.js';
import { getLogger } from '../lib/logger.js';
import { isPlainObject } from '../lib/objects.js';
import { t } from '../lib/i18n.js';

const log = getLogger('serverFiles');

export const DEFAULT_AUTOSAVE_SLOTS = 25;

export interface ModEntry {
  name: string;
  enabled: boolean;
  version?: string;
}

/** Someone banned from a server, as in its `server-banlist.json`. */
export interface Ban {
  name: string;
  /** Null when Factorio keeps none. */
  reason: string | null;
}

/** An entry of the ban list: a name, or a name and a reason. Anything else isn't a player. */
function banOf(entry: unknown): Ban | null {
  if (typeof entry === 'string') return { name: entry, reason: null };
  if (!isPlainObject(entry) || typeof entry.username !== 'string') return null;
  return { name: entry.username, reason: typeof entry.reason === 'string' && entry.reason ? entry.reason : null };
}

/** Whether a backup was made on demand ('manual') or by the scheduled backups FSM used to make ('auto'). */
export type BackupKind = 'manual' | 'auto';

export interface BackupInfo {
  name: string;
  source: string;
  kind: BackupKind;
  sizeBytes: number;
  createdAt: string;
}

/**
 * Manages the on-disk data directory for each server. The manager reads/writes
 * via its own local mount (`serversDir/<id>`); the *same* directory is bind-
 * mounted into the Factorio container at `/factorio` using the host path
 * (`getHostServersDir()/<id>`), which is what DockerService receives — resolved at
 * startup from the manager's own mount table when possible.
 *
 * Layout (mirrors what the factoriotools image expects under /factorio):
 *   <id>/saves/         *.zip save files
 *   <id>/mods/          mod-list.json + downloaded mod zips
 *   <id>/config/        server-settings.json
 */
export class ServerFilesService {
  localDir(serverId: string): string {
    return path.join(serversDir, serverId);
  }

  private usage = new Map<string, { at: number; bytes: number }>();

  /**
   * The space a server's own files take: saves, archived and kept autosaves, backups and
   * config. Its template's mods live with the template, so they aren't counted. Links aren't
   * followed. Worked out at most every 30 seconds, as the dashboard asks often.
   */
  diskUsage(serverId: string): number {
    const hit = this.usage.get(serverId);
    if (hit && Date.now() - hit.at < 30_000) return hit.bytes;
    const walk = (dir: string): number => {
      let total = 0;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return 0;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) total += walk(full);
        else if (e.isFile()) {
          try {
            total += fs.statSync(full).size;
          } catch {
            // gone meanwhile
          }
        }
      }
      return total;
    };
    const bytes = walk(this.localDir(serverId));
    this.usage.set(serverId, { at: Date.now(), bytes });
    return bytes;
  }

  /** Path as the Docker daemon sees it, for the bind mount. */
  hostDir(serverId: string): string {
    return path.join(getHostServersDir(), serverId);
  }

  savesDir(serverId: string): string {
    return path.join(this.localDir(serverId), 'saves');
  }

  /** The modpack a server mounts instead of having its own mods. Set at startup. */
  linkedPack: (serverId: string) => string | null = () => null;

  /** The modpack whose shared folder holds this server's (or storage id's) mods. */
  packFor(serverId: string): string | null {
    return /^(?:pack|preview)-([0-9a-f]{8})$/.exec(serverId)?.[1] ?? this.linkedPack(serverId);
  }

  /** Folder of a pack's current version. Set at startup. */
  packFolder: (packId: string) => string = (packId) => packId;
  /** Folder a linked server was last started with. Set at startup. */
  serverFolder: (serverId: string) => string | null = () => null;

  packDir(packId: string): string {
    return path.join(modpacksDir, this.packFolder(packId));
  }

  removePackFolder(folder: string): void {
    if (/^[0-9a-f]{8}$/.test(folder)) fs.rmSync(path.join(modpacksDir, folder), { recursive: true, force: true });
  }

  /** A pack's mods folder as the Docker daemon sees it. */
  hostPackModsDir(packId: string): string {
    return path.join(getHostModpacksDir(), this.packFolder(packId), 'mods');
  }

  /** The mods folder a linked server mounts: the version it was started with. */
  hostServerModsDir(serverId: string, packId: string): string {
    return path.join(getHostModpacksDir(), this.serverFolder(serverId) ?? this.packFolder(packId), 'mods');
  }

  /**
   * Keep a linked server's own (unused) mods folder naming the pack's mods, so a build
   * from before shared folders downloads them instead of loading the world without.
   */
  writeFallbackList(serverId: string): void {
    const dir = this.ownModsDir(serverId);
    fs.mkdirSync(dir, { recursive: true });
    const list = this.readModList(serverId).map(({ name, enabled }) => ({ name, enabled }));
    // Factorio switches on any zip its list doesn't mention.
    for (const f of fs.readdirSync(dir)) {
      const name = /^(.+)_\d+(?:\.\d+)*\.zip$/.exec(f)?.[1];
      if (name && !list.some((m) => m.name === name)) list.push({ name, enabled: false });
    }
    fs.writeFileSync(path.join(dir, 'mod-list.json'), JSON.stringify({ mods: list }, null, 2));
  }

  /** The server's own mods folder, whether or not a modpack is mounted over it. */
  ownModsDir(serverId: string): string {
    return path.join(this.localDir(serverId), 'mods');
  }

  modsDir(serverId: string): string {
    const pack = this.packFor(serverId);
    if (pack) {
      const own = /^(?:pack|preview)-/.test(serverId) ? null : this.serverFolder(serverId);
      return path.join(own ? path.join(modpacksDir, own) : this.packDir(pack), 'mods');
    }
    return path.join(this.localDir(serverId), 'mods');
  }

  configDir(serverId: string): string {
    return path.join(this.localDir(serverId), 'config');
  }

  ensureDirs(serverId: string): void {
    for (const d of [this.savesDir(serverId), this.modsDir(serverId), this.configDir(serverId)]) {
      fs.mkdirSync(d, { recursive: true });
    }
  }

  removeAll(serverId: string): void {
    fs.rmSync(this.localDir(serverId), { recursive: true, force: true });
  }

  /**
   * The three fields the manager keeps on the server row (edited via the basic
   * settings form). They are ALWAYS overlaid onto the advanced settings at write
   * time, so there is exactly one source of truth per field and no drift.
   */
  static readonly MANAGED_KEYS = ['name', 'description', 'max_players'] as const;

  /** Advanced server-settings defaults (everything except the managed keys). */
  defaultAdvancedSettings(): Record<string, unknown> {
    return {
      tags: ['factorio-stack-manager'],
      visibility: { public: false, lan: true },
      require_user_verification: true,
      max_upload_in_kilobytes_per_second: 0,
      max_upload_slots: 5,
      minimum_latency_in_ticks: 0,
      game_password: '',
      // Factorio 2.x spelling is "admins-only" (1.x used "admin-only"); the wrong
      // value makes the server refuse to start ("Invalid value ... AllowedCommands").
      allow_commands: 'admins-only',
      autosave_interval: 10,
      autosave_slots: DEFAULT_AUTOSAVE_SLOTS,
      afk_autokick_interval: 0,
      auto_pause: true,
      only_admins_can_pause_the_game: true,
      autosave_only_on_server: true,
      // On: the game keeps running during an autosave instead of pausing for a moment.
      // Factorio calls this experimental, with a risk of losing saves.
      non_blocking_saving: true,
    };
  }

  /** A server's SPARSE advanced-settings overrides (only the keys it overrode). */
  getServerOverrides(server: ServerRow): Record<string, unknown> {
    let stored: Record<string, unknown> = {};
    if (server.settings_json) {
      try {
        stored = JSON.parse(server.settings_json) as Record<string, unknown>;
      } catch {
        stored = {};
      }
    }
    const clean = { ...stored };
    for (const k of ServerFilesService.MANAGED_KEYS) delete clean[k];
    return clean;
  }

  /**
   * Effective advanced settings for a server: `base` (the global defaults, itself
   * hard-coded ⊕ the admin's global overrides) with this server's sparse overrides
   * merged on. Falls back to the hard-coded defaults when no base is given.
   */
  getAdvancedSettings(server: ServerRow, base?: Record<string, unknown>): Record<string, unknown> {
    const merged = deepMerge(base ?? this.defaultAdvancedSettings(), this.getServerOverrides(server));
    for (const k of ServerFilesService.MANAGED_KEYS) delete merged[k];
    return merged;
  }

  /**
   * The effective server-settings.json body: advanced ⊕ managed row fields ⊕
   * account credentials. `username`/`token` must live in this file — it's the
   * only place the `factorio` binary reads them from (the image's USERNAME/TOKEN
   * env vars only feed its mod-updater script, which the manager doesn't use).
   * Without them, a `visibility.public` server fails to advertise itself with
   * "Missing token", even though the account is configured in the manager.
   */
  effectiveSettings(
    server: ServerRow,
    base?: Record<string, unknown>,
    account?: FactorioAccount,
  ): Record<string, unknown> {
    return {
      ...this.getAdvancedSettings(server, base),
      ...(account?.username && account?.token
        ? { username: account.username, token: account.token }
        : {}),
      name: server.name,
      description: server.description,
      max_players: server.max_players,
    };
  }

  /** Write server-settings.json from the server row. Called before each start. */
  writeServerSettings(server: ServerRow, base?: Record<string, unknown>, account?: FactorioAccount): void {
    this.ensureDirs(server.id);
    fs.writeFileSync(
      path.join(this.configDir(server.id), 'server-settings.json'),
      JSON.stringify(this.effectiveSettings(server, base, account), null, 2),
    );
  }

  /**
   * Whether the server was last started with LAN visibility on. Read from the file written
   * before each start, so a change made since then doesn't count until it restarts.
   */
  startedLanVisible(serverId: string): boolean {
    try {
      const raw = fs.readFileSync(path.join(this.configDir(serverId), 'server-settings.json'), 'utf8');
      return (JSON.parse(raw) as { visibility?: { lan?: unknown } }).visibility?.lan === true;
    } catch {
      return false; // Factorio couldn't have started with it either
    }
  }

  // ---- Map generation settings (new-save generation) ----

  /**
   * Default map-gen-settings.json — mirrors the factoriotools image's
   * map-gen-settings.example.json (Factorio 2.x schema, where water/trees/enemy-base
   * live under autoplace_controls). Used when the server has none stored, and as the
   * base that stored values are merged onto so newly-added keys still appear.
   */
  defaultMapGenSettings(): Record<string, unknown> {
    return {
      width: 0,
      height: 0,
      starting_area: 1,
      peaceful_mode: false,
      autoplace_controls: {
        coal: { frequency: 1, size: 1, richness: 1 },
        stone: { frequency: 1, size: 1, richness: 1 },
        'copper-ore': { frequency: 1, size: 1, richness: 1 },
        'iron-ore': { frequency: 1, size: 1, richness: 1 },
        'uranium-ore': { frequency: 1, size: 1, richness: 1 },
        'crude-oil': { frequency: 1, size: 1, richness: 1 },
        water: { frequency: 1, size: 1 },
        trees: { frequency: 1, size: 1 },
        'enemy-base': { frequency: 1, size: 1 },
      },
      cliff_settings: {
        name: 'cliff',
        cliff_elevation_0: 10,
        cliff_elevation_interval: 40,
        richness: 1,
      },
      property_expression_names: {
        'control:moisture:frequency': '1',
        'control:moisture:bias': '0',
        'control:aux:frequency': '1',
        'control:aux:bias': '0',
      },
      starting_points: [{ x: 0, y: 0 }],
      seed: null,
    };
  }

  /**
   * Stored map-gen-settings for a server, deep-merged onto the defaults. Without
   * `defaultControls` the defaults bring no map controls: theirs only repeat Factorio's own
   * defaults, and name vanilla resources a mod may remove.
   */
  getMapGenSettings(server: ServerRow, { defaultControls = true } = {}): Record<string, unknown> {
    const base = this.defaultMapGenSettings();
    if (!defaultControls) base.autoplace_controls = {};
    return deepMerge(base, parseJsonObject(server.map_gen_settings_json));
  }

  mapGenSettingsPath(serverId: string): string {
    return path.join(this.configDir(serverId), 'map-gen-settings.json');
  }

  mapSettingsPath(serverId: string): string {
    return path.join(this.configDir(serverId), 'map-settings.json');
  }

  /**
   * map-settings.json (pollution/evolution/expansion/etc.) is NOT managed by this
   * tool: Factorio validates it strictly against the exact binary version, requiring
   * keys that aren't even in an older image's example, so a hand-written file
   * crash-loops new-save generation. We leave it to the image, which drops a
   * version-matched example. This removes any incomplete leftover — one missing the
   * `path_finder` section that a complete file always has (e.g. one an earlier build
   * of this tool wrote) — so the image recreates a valid one on the next start.
   */
  healMapSettings(serverId: string): void {
    const p = this.mapSettingsPath(serverId);
    if (!fs.existsSync(p)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !('path_finder' in parsed)) {
        fs.rmSync(p);
        log.warn(`removed incomplete map-settings.json for ${serverId}; image will recreate it`);
      }
    } catch {
      fs.rmSync(p); // corrupt — let the image recopy its example
    }
  }

  /** A server's enemy/pollution/research settings: a whole file, or only what a preset changed. */
  storedMapSettings(server: ServerRow): Record<string, unknown> | null {
    const stored = parseJsonObject(server.map_settings_json);
    return Object.keys(stored).length > 0 ? stored : null;
  }

  /**
   * Write config/map-gen-settings.json for a start that makes a new world (`mapGen`, from
   * `ServerManager.newWorldMapGen`). Always written then: without it the image copies its
   * example, whose vanilla map controls stop Factorio when the mods don't define them. A
   * start that loads a world leaves it alone, since nothing reads it. Also writes the
   * imported map-settings.json, or heals a stale incomplete one. Called before each start
   * and before createSave.
   */
  writeMapGenSettings(server: ServerRow, mapSettings = this.storedMapSettings(server), mapGen: Record<string, unknown> | null = null): void {
    // map-settings.json: write the imported (version-correct) one if the server has
    // it; otherwise heal any stale incomplete file and let the image supply its own.
    if (mapSettings) {
      this.ensureDirs(server.id);
      fs.writeFileSync(this.mapSettingsPath(server.id), JSON.stringify(mapSettings));
    } else {
      this.healMapSettings(server.id);
    }
    if (!mapGen) return;
    this.ensureDirs(server.id);
    fs.writeFileSync(this.mapGenSettingsPath(server.id), JSON.stringify(mapGen, null, 2));
  }

  // ---- Exchange string decode/encode (headless scenario one-shots) ----

  private importScratchDir(serverId: string): string {
    return path.join(this.localDir(serverId), '.import');
  }

  /** Minimal server-settings.json required by --start-server-load-scenario. */

  private writeScenarioServerSettings(serverId: string): string {
    this.writeServerSettingsIn(this.importScratchDir(serverId));
    return '/factorio/.import/server-settings.json';
  }

  private writeServerSettingsIn(dir: string): void {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'server-settings.json'),
      JSON.stringify({
        name: 'ftm',
        description: '',
        visibility: { public: false, lan: false },
        require_user_verification: false,
        game_password: '',
        allow_commands: 'admins-only',
      }),
    );
  }

  /**
   * Write a throwaway scenario whose control.lua decodes `exchangeString` with
   * Factorio's own `helpers.parse_map_exchange_string`, logs the JSON between
   * markers, then aborts (fast exit). `exchangeString` must be pre-validated to the
   * `>>>base64<<<` charset so it's safe to embed in a Lua long-bracket string.
   */
  writeDecoderScenario(serverId: string, exchangeString: string): string {
    const dir = path.join(this.localDir(serverId), 'scenarios', 'ftm-decode');
    fs.mkdirSync(dir, { recursive: true });
    const lua =
      'script.on_init(function()\n' +
      '  local ok, data = pcall(function() return helpers.parse_map_exchange_string([==[' +
      exchangeString +
      ']==]) end)\n' +
      '  if ok then log("FTM_BEGIN"..helpers.table_to_json(data).."FTM_END") else log("FTM_ERR:"..tostring(data)) end\n' +
      '  error("FTM_STOP")\n' +
      'end)\n';
    fs.writeFileSync(path.join(dir, 'control.lua'), lua);
    return this.writeScenarioServerSettings(serverId);
  }

  /**
   * Set up a run that loads a copy of a save, with the server's mods plus a tiny mod that
   * logs the save's map exchange string and stops. Returns the paths the container sees.
   */
  writeSaveReader(serverId: string, save: Buffer, gameSeries: string): { save: string; mods: string; settings: string } {
    const dir = path.join(this.importScratchDir(serverId), 'save-reader');
    fs.rmSync(dir, { recursive: true, force: true });
    const mods = path.join(dir, 'mods');
    const helper = path.join(mods, 'ftm-exchange');
    fs.mkdirSync(helper, { recursive: true });
    fs.writeFileSync(path.join(dir, 'read.zip'), save);
    // The server's mods, linked to where the container already sees them.
    const own = this.modsDir(serverId);
    if (fs.existsSync(own)) {
      for (const f of fs.readdirSync(own)) {
        if (f.endsWith('.zip') || f === 'mod-settings.dat') fs.symlinkSync(`/factorio/mods/${f}`, path.join(mods, f));
      }
    }
    const list = this.readModList(serverId).filter((m) => m.name !== 'ftm-exchange');
    fs.writeFileSync(path.join(mods, 'mod-list.json'), JSON.stringify({ mods: [...list, { name: 'ftm-exchange', enabled: true }] }));
    fs.writeFileSync(path.join(helper, 'info.json'), JSON.stringify({
      name: 'ftm-exchange', version: '1.0.0', title: 'FSM map string reader', author: 'FSM',
      factorio_version: gameSeries, dependencies: ['base'],
    }));
    // A mod added to a save runs its on_init as the save loads.
    fs.writeFileSync(path.join(helper, 'control.lua'),
      'script.on_init(function()\n' +
      '  local ok, s = pcall(function() return game.get_map_exchange_string() end)\n' +
      '  if ok then log("FTM_BEGIN"..s.."FTM_END") else log("FTM_ERR:"..tostring(s)) end\n' +
      '  error("FTM_STOP")\n' +
      'end)\n');
    const settings = this.writeScenarioServerSettings(serverId);
    return { save: '/factorio/.import/save-reader/read.zip', mods: '/factorio/.import/save-reader/mods', settings };
  }

  /** Delete what writeSaveReader set up. */
  removeSaveReader(serverId: string): void {
    fs.rmSync(path.join(this.importScratchDir(serverId), 'save-reader'), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  /**
   * Write a throwaway scenario that emits the current map's exchange string via
   * `game.get_map_exchange_string()`. Run it with `--map-gen-settings` pointing at
   * the settings to encode (written by `writeEncodeSettings`).
   */
  writeEncoderScenario(serverId: string): string {
    const dir = path.join(this.localDir(serverId), 'scenarios', 'ftm-encode');
    fs.mkdirSync(dir, { recursive: true });
    const lua =
      'script.on_init(function()\n' +
      '  local ok, s = pcall(function() return game.get_map_exchange_string() end)\n' +
      '  if ok then log("FTM_BEGIN"..s.."FTM_END") else log("FTM_ERR:"..tostring(s)) end\n' +
      '  error("FTM_STOP")\n' +
      'end)\n';
    fs.writeFileSync(path.join(dir, 'control.lua'), lua);
    return this.writeScenarioServerSettings(serverId);
  }

  /**
   * Write a scenario that dumps the DEFAULT map-gen JSON for the server's loaded mods:
   * `parse(get_map_exchange_string())` on a fresh world → the full control set (incl.
   * mod resources) at defaults. Run with `--mod-directory /factorio/mods` so the
   * server's downloaded mods load.
   */
  writeBaselineScenario(serverId: string): string {
    const dir = path.join(this.localDir(serverId), 'scenarios', 'ftm-baseline');
    fs.mkdirSync(dir, { recursive: true });
    const lua =
      'script.on_init(function()\n' +
      '  local ok, s = pcall(function() return game.get_map_exchange_string() end)\n' +
      '  if ok then log("FTM_BEGIN"..helpers.table_to_json(helpers.parse_map_exchange_string(s)).."FTM_END")\n' +
      '  else log("FTM_ERR:"..tostring(s)) end\n' +
      '  error("FTM_STOP")\n' +
      'end)\n';
    fs.writeFileSync(path.join(dir, 'control.lua'), lua);
    return this.writeScenarioServerSettings(serverId);
  }

  /** A scenario that reports every planet and map control the loaded mods define. */
  writeWorldGenScenario(jobDir: string): void {
    const dir = path.join(jobDir, 'scenarios', 'ftm-worldgen');
    fs.mkdirSync(dir, { recursive: true });
    const lua = `script.on_init(function()
  local ok, data = pcall(function()
    local out = { controls = {}, planets = {} }
    for name, c in pairs(prototypes.autoplace_control) do
      out.controls[#out.controls + 1] = { key = name, richness = c.richness, category = c.category, order = c.order }
    end
    for name, p in pairs(prototypes.space_location) do
      local map = p.type == "planet" and p.map_gen_settings
      if map then
        local keys = {}
        for key in pairs(map.autoplace_controls or {}) do keys[#keys + 1] = key end
        out.planets[#out.planets + 1] = { key = name, order = p.order, controls = keys }
      end
    end
    return helpers.table_to_json(out)
  end)
  if ok then log("FTM_BEGIN"..data.."FTM_END") else log("FTM_ERR:"..tostring(data)) end
  error("FTM_STOP")
end)
`;
    fs.writeFileSync(path.join(dir, 'control.lua'), lua);
    this.writeServerSettingsIn(jobDir);
  }

  /** A scenario that reports every setting the loaded mods have, in Factorio's order, and stops. */
  writeModSettingsScenario(jobDir: string): void {
    const dir = path.join(jobDir, 'scenarios', 'ftm-modsettings');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'control.lua'), `script.on_init(function()
  local out = {}
  for name, s in pairs(prototypes.mod_setting) do
    if s.setting_type == "startup" then
      out[#out + 1] = {
        name = name, mod = s.mod, type = s.type, order = s.order, hidden = s.hidden, default = s.default_value,
        min = s.minimum_value, max = s.maximum_value, allowed = s.allowed_values, blank = s.allow_blank,
      }
    end
  end
  log("FTM_BEGIN" .. helpers.table_to_json(out) .. "FTM_END")
  error("FTM_STOP")
end)
`);
    this.writeServerSettingsIn(jobDir);
  }

  /** Write the map-gen settings to encode; returns the in-container path. */
  writeEncodeSettings(serverId: string, mapGen: Record<string, unknown>): string {
    const dir = this.importScratchDir(serverId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'encode-mgs.json'), JSON.stringify(mapGen));
    return '/factorio/.import/encode-mgs.json';
  }

  // ---- RCON password ----

  rconPasswordPath(serverId: string): string {
    return path.join(this.configDir(serverId), 'rconpw');
  }

  /**
   * Write the RCON password to config/rconpw. The factoriotools image reads its
   * RCON password from this file (auto-generating one only if absent) and ignores
   * the RCON_PASSWORD env var, so we must write it ourselves for the manager's
   * stored password to match what the server actually uses.
   */
  writeRconPassword(serverId: string, password: string): void {
    this.ensureDirs(serverId);
    fs.writeFileSync(this.rconPasswordPath(serverId), password);
  }

  // ---- Whitelist ----

  whitelistPath(serverId: string): string {
    return path.join(this.configDir(serverId), 'server-whitelist.json');
  }

  /**
   * Write the effective player whitelist to config/server-whitelist.json. The
   * factoriotools image enforces the whitelist whenever this file is present, so
   * we must NOT write it when the list is empty (that would block everyone) —
   * instead we remove any stale file, leaving the server open.
   */
  writeWhitelist(serverId: string, names: string[]): void {
    const path_ = this.whitelistPath(serverId);
    if (names.length === 0) {
      if (fs.existsSync(path_)) fs.rmSync(path_);
      return;
    }
    this.ensureDirs(serverId);
    fs.writeFileSync(path_, JSON.stringify(names, null, 2));
  }

  // ---- Old backups: FSM moves each into saves/ as a timeline of its own ----

  backupsDir(serverId: string): string {
    return path.join(this.localDir(serverId), 'backups');
  }

  backupPath(serverId: string, backupName: string): string {
    return path.join(this.backupsDir(serverId), `${sanitizeName(backupName)}.zip`);
  }

  /** Newest save by mtime, or undefined if there are none. */
  latestSaveName(serverId: string): string | undefined {
    return this.listSaves(serverId)[0]?.name; // listSaves is sorted newest-first
  }

  listBackups(serverId: string): BackupInfo[] {
    const dir = this.backupsDir(serverId);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.zip'))
      .map((f) => {
        const name = f.replace(/\.zip$/, '');
        const { source, kind } = parseBackupName(name);
        const stat = fs.statSync(path.join(dir, f));
        return { name, source, kind, sizeBytes: stat.size, createdAt: stat.mtime.toISOString() };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  // ---- Admin list ----

  adminlistPath(serverId: string): string {
    return path.join(this.configDir(serverId), 'server-adminlist.json');
  }

  /** Write the effective admin list to config/server-adminlist.json (empty removes it). */
  writeAdminlist(serverId: string, names: string[]): void {
    const p = this.adminlistPath(serverId);
    if (names.length === 0) {
      if (fs.existsSync(p)) fs.rmSync(p);
      return;
    }
    this.ensureDirs(serverId);
    fs.writeFileSync(p, JSON.stringify(names, null, 2));
  }

  // ---- Ban list: Factorio's own file. It saves each ban there at once, and FSM never replaces it. ----

  banlistPath(serverId: string): string {
    return path.join(this.configDir(serverId), 'server-banlist.json');
  }

  /** An entry is a name, or a name with a reason. Null when the file is damaged. */
  private banEntries(serverId: string): unknown[] | null {
    const p = this.banlistPath(serverId);
    if (!fs.existsSync(p)) return [];
    try {
      const list: unknown = JSON.parse(fs.readFileSync(p, 'utf8'));
      return Array.isArray(list) ? list : null;
    } catch {
      return null;
    }
  }

  /** Whether the list can be read; a missing one is an empty list. */
  bansReadable(serverId: string): boolean {
    return this.banEntries(serverId) !== null;
  }

  readBans(serverId: string): Ban[] {
    return (this.banEntries(serverId) ?? []).flatMap((entry) => banOf(entry) ?? []);
  }

  /** Ban or unban someone on a stopped server (BansService decides which): the next start reads the file. Other entries stay as they are. */
  setBan(serverId: string, name: string, ban: Ban | null): void {
    const entries = this.banEntries(serverId);
    if (!entries) throw new ValidationError(t('players.errors.bans_damaged'));
    const others = entries.filter((entry) => banOf(entry)?.name.toLowerCase() !== name.toLowerCase());
    this.ensureDirs(serverId);
    const p = this.banlistPath(serverId);
    fs.writeFileSync(`${p}.part`, JSON.stringify([...others, ...(ban ? [{ username: ban.name, reason: ban.reason ?? '' }] : [])], null, 2));
    fs.renameSync(`${p}.part`, p);
  }

  // ---- Saves ----

  listSaves(serverId: string): { name: string; sizeBytes: number; modifiedAt: string }[] {
    const dir = this.savesDir(serverId);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      // Dot files are FSM's own, such as a restore being copied into place.
      .filter((f) => f.endsWith('.zip') && !f.startsWith('.') && !isUnfinishedSave(f))
      .flatMap((f) => {
        // Gone since the folder was read: Factorio replaces its autosaves while it runs.
        const stat = fs.statSync(path.join(dir, f), { throwIfNoEntry: false });
        if (!stat) return [];
        return [{
          name: f.replace(/\.zip$/, ''),
          sizeBytes: stat.size,
          modifiedAt: stat.mtime.toISOString(),
        }];
      })
      .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  }

  savePath(serverId: string, saveName: string): string {
    const safe = sanitizeName(saveName);
    return path.join(this.savesDir(serverId), `${safe}.zip`);
  }

  saveExists(serverId: string, saveName: string): boolean {
    return fs.existsSync(this.savePath(serverId, saveName));
  }

  /** Persist an uploaded save buffer under the given name. */
  writeSave(serverId: string, saveName: string, data: Buffer): void {
    this.usage.delete(serverId);
    this.ensureDirs(serverId);
    fs.writeFileSync(this.savePath(serverId, saveName), data);
  }


  deleteSave(serverId: string, saveName: string): void {
    this.usage.delete(serverId);
    const p = this.savePath(serverId, saveName);
    if (fs.existsSync(p)) fs.rmSync(p);
  }

  // ---- Mods ----

  modListPath(serverId: string): string {
    return path.join(this.modsDir(serverId), 'mod-list.json');
  }

  readModList(serverId: string): ModEntry[] {
    const p = this.modListPath(serverId);
    if (!fs.existsSync(p)) return [{ name: 'base', enabled: true }];
    try {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as { mods?: ModEntry[] };
      return parsed.mods ?? [{ name: 'base', enabled: true }];
    } catch {
      throw new ValidationError(t('servers.errors.mod_list_damaged'));
    }
  }

  writeModList(serverId: string, mods: ModEntry[]): void {
    fs.mkdirSync(this.modsDir(serverId), { recursive: true });
    // Always keep base present so the game runs.
    if (!mods.some((m) => m.name === 'base')) {
      mods = [{ name: 'base', enabled: true }, ...mods];
    }
    // Replaced in one step: a shared list may be read by a starting server right now.
    const file = this.modListPath(serverId);
    fs.writeFileSync(
      `${file}.new`,
      JSON.stringify({ mods: mods.map((m) => ({ name: m.name, enabled: m.enabled })) }, null, 2),
    );
    fs.renameSync(`${file}.new`, file);
  }
}

/** A named field omitted from the replacement returns to its inherited value. */
export function replaceSettingFields(
  current: Record<string, unknown>,
  replacement: Record<string, unknown>,
  fields: string[],
): Record<string, unknown> {
  const selected = new Set(fields);
  return Object.fromEntries([
    ...Object.entries(current).filter(([key]) => !selected.has(key)),
    ...Object.entries(replacement).filter(([key]) => selected.has(key)),
  ]);
}

/** Parse a JSON string into a plain object, or {} on null/invalid input. */
export function parseJsonObject(json: string | null | undefined): Record<string, unknown> {
  if (!json) return {};
  try {
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Recursively merge `override` onto `base`. Plain objects are merged key-by-key;
 * arrays and scalars from `override` replace `base` wholesale. Neither input is
 * mutated. Lets stored settings override defaults while any keys the user never
 * touched (e.g. added in a later game version) fall back to the default.
 */
export function deepMerge(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(override)) {
    const cur = out[k];
    out[k] = isPlainObject(cur) && isPlainObject(v) ? deepMerge(cur, v) : v;
  }
  return out;
}

/** Tagged archives and older untagged backups end in the file-safe ISO timestamp. */
export function parseBackupName(name: string): { source: string; kind: BackupKind } {
  const suffix = /__(?:(auto|manual)-)?\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(?:-[1-9]\d*)?$/.exec(name);
  if (!suffix) return { source: name, kind: 'manual' };
  return { source: name.slice(0, suffix.index), kind: suffix[1] === 'auto' ? 'auto' : 'manual' };
}

/** Prevent path traversal / illegal filename chars in user-supplied save names. */
/**
 * A save Factorio is still writing: it writes `<name>.tmp.zip`, then renames it to `<name>.zip`.
 * One left behind was cut off by a kill or crash. Never a save FSM lists, labels, renames or starts.
 */
export function isUnfinishedSave(file: string): boolean {
  return /\.tmp\.zip$/i.test(file);
}

export function sanitizeName(name: string): string {
  const trimmed = name.trim().replace(/\.zip$/i, '');
  if (!/^[A-Za-z0-9 _.-]+$/.test(trimmed) || trimmed.includes('..')) {
    throw new ValidationError(
      t('errors.bad_file_name'),
    );
  }
  return trimmed;
}

export const serverFiles = new ServerFilesService();
