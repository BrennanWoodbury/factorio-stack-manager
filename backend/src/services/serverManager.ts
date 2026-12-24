import { withLiveSave } from './liveCapture.js';
import { knownSaveOrigins, recordSaveOrigin, renameSaveOrigin, saveRevision, unchangedSinceLabelled, type SaveReference } from './saveOrigins.js';
import fs from 'node:fs';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { kvGet, kvJson, kvSet, setKvJson, type DB } from '../db/index.js';
import { fileStamp, forgetPoint, notePoint, POINT_KINDS, recordPoint, renamePoint, savePoints, type Point, type PointKind } from './savePoints.js';
import { describeSave, unpackBundle, type Manifest } from './timelineBundle.js';
import { inheritsList, type WorldWarning, type ServerRow, type DraftState } from '../db/models.js';
import { ServersRepo } from '../db/serversRepo.js';
import { PortAllocator } from './portAllocator.js';
import { DockerService, containerStatusLabel, conflictingHostPorts } from './dockerService.js';
import { DnsService } from './dnsService.js';
import { hasSubdomain, noSubdomain, serverDnsEnabled } from './dnsSettings.js';
import { RconService } from './rconService.js';
import { deepMerge, isUnfinishedSave, serverFiles, sanitizeName, replaceSettingFields, type ModEntry } from './serverFiles.js';
import { advanced, imageRepo } from './advancedSettings.js';
import { SaveHistory } from './saveHistory.js';
import { getFactorioAccount } from './factorioAccount.js';
import { newestFitting, savedIn, tooNew, type SaveOption } from './worldVersion.js';
import { portalModsFor, gameModeForSave } from './saveInspect.js';
import { parseSettings, sameValue } from './modSettings.js';
import { openSave, openSaveBuffer, requireHeader, requireSave } from './saveFile.js';
import { keepKnownControls, type PackWorldGen } from './packWorldGen.js';
import {
  ImageProfileService,
  modEnablementFor,
  gameModeIssue,
  KNOWN_BUNDLED_MODS,
  type ImageProfile,
} from './imageProfile.js';
import { describeProblems, validateModSet, type ModProblem, compareVersions } from './modCompat.js';
import type { ModService } from './modService.js';
import {
  CASCADE,
  getGlobalDefaults,
  inheritedSettings,
  inheritedValue,
  refreshInherited,
  resetServerSetting,
  type CascadeDef,
} from './globalDefaults.js';
import { AppError, ConflictError, DockerError, DuplicateSubdomainError, NotFoundError, ValidationError } from '../lib/errors.js';
import { getLogger, logStage } from '../lib/logger.js';
import { addRestartEvent, addServerHistory, type Message, type ServerEventKind } from '../db/history.js';
import { hasKey, joined, msg, say, t } from '../lib/i18n.js';
import { serverConfig } from './templateConfig.js';

type Inherited = ReturnType<typeof inheritedValue>;

/** What a server was started with. */
interface Applied {
  at: string;
  template: string | null;
  folder: string | null;
  tag: string;
  config: string | null;
  parts: { settings: string; whitelist: string; admins: string; mods: string };
  /** The Factorio image repository it started from. Missing in starts before FSM recorded it. */
  repo?: string;
}

/** What a template gives a server's next start. */
export interface NextStart {
  template: string | null;
  name: string;
  folder: string | null;
  tag: string;
  config: string | null;
}

/** What a server would get from another template. */
export interface TemplateChange {
  /** Why it can't be done. */
  blocked: string | null;
  from: string | null;
  to: string;
  /** Mods the world uses that the template doesn't have. */
  missing: string[];
  version: { from: string; to: string } | null;
  settings: { what: string; from: string; to: string }[];
  /** Players who could join or admin only because of the old template. */
  whitelistLost: string[];
  adminsLost: string[];
  /** Players only the old template bans. */
  bansLost: string[];
  /** Nobody is on the whitelist any more, so anyone could join. */
  opens: boolean;
}

/** A setting's name as people know it (servers.setting.<key>), or its key in words. */
function settingName(key: string): Message | string {
  return hasKey(`servers.setting.${key}`) ? msg(`servers.setting.${key}`) : words(key);
}

export interface RestartReason {
  /** Which automatic restart switch it belongs to. */
  kind: 'template' | 'settings' | 'update';
  message: Message;
}

const draftLog = getLogger('draft');
const finalizeLog = getLogger('finalize');
const managerLog = getLogger('manager');
const startupLog = getLogger('startup');
const hostingPatterns = [/Hosting game/i, /changing state from\(CreatingGame\) to\(InGame\)/i];

/** A name FSM can use for a save: letters, numbers, spaces, dot, dash and underscore. */
function usableSaveName(name: string): boolean {
  return /^[A-Za-z0-9 _.-]{1,100}$/.test(name) && !name.includes('..') && name.trim() === name && name !== '.';
}

/** A usable name for a file added by hand: each run of other characters becomes a dash. */
function cleanSaveName(name: string): string {
  const clean = name
    .replace(/\s*[^A-Za-z0-9 _.-]+\s*/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/-{2,}/g, '-')
    .replace(/^[\s.-]+|[\s.-]+$/g, '')
    .slice(0, 100)
    .replace(/[\s.-]+$/, '');
  return clean || 'save';
}

/** A name without the `.tmp` Factorio gives a save it's still writing, which FSM leaves out of its lists. */
function withoutTmp(name: string): string {
  return name.replace(/(\.tmp)+$/i, '');
}

function persistentSaveName(requested: string): string {
  const name = withoutTmp(sanitizeName(requested));
  if (sanitizeName(name) !== name || name === '.') {
    throw new ValidationError(t('saves.errors.bad_name'));
  }
  if (/^_autosave\d+$/.test(name)) {
    throw new ValidationError(t('saves.errors.autosave_slot_name'));
  }
  return name;
}

/** A save's name from an export, as one this server can keep; one it can't becomes "imported". */
function importedSaveName(name: string): string {
  try {
    return persistentSaveName(name);
  } catch {
    return 'imported';
  }
}

/** Extract the payload our decode/encode scenarios log between FTM_BEGIN…FTM_END. */
function extractMarker(logs: string): string | undefined {
  const m = /FTM_BEGIN([\s\S]*?)FTM_END/.exec(logs);
  return m ? m[1].trim() : undefined;
}

/** Pull the human-useful failure lines out of a probe log (mod/dependency/settings
 *  errors), stripping Factorio's leading timestamp. Deduped, last dozen. */
function extractProbeErrors(logs: string): string[] {
  const out: string[] = [];
  for (const raw of logs.split('\n')) {
    if (!/error|failed|missing|dependenc|incompatib|cannot|conflict|invalid/i.test(raw)) continue;
    if (/\b0 errors\b/i.test(raw)) continue;
    out.push(raw.replace(/^\s*\d+\.\d+\s+/, '').trim());
  }
  return [...new Set(out)].slice(-12);
}

export interface CreateServerInput {
  name: string;
  /** Empty for none. */
  subdomain?: string;
  maxPlayers?: number;
  description?: string;
  saveName?: string;
  generateNewSave?: boolean;
  factorioTag?: string;
  autoRestart?: boolean;
  /** Opt this server out of Cloudflare records entirely. Defaults to on. */
  dnsEnabled?: boolean;
  gameMode?: string;
  mods?: ModEntry[];
  /** Initial map-gen-settings for the server's first generated map (optional). */
  mapGen?: Record<string, unknown>;
  mapSettings?: Record<string, unknown> | null;
}

export interface UpdateServerInput {
  name?: string;
  subdomain?: string;
  maxPlayers?: number;
  description?: string;
  generateNewSave?: boolean;
  factorioTag?: string;
  autoRestart?: boolean;
  autoRestartTemplates?: boolean;
  autoRestartUpdates?: boolean;
  dnsEnabled?: boolean;
  gameMode?: string;
  backupKeepManual?: number;
}

class RestoreLoadFailed extends DockerError {}

/** kv key prefix: a new server whose unplayed world hasn't been copied to Manual saves yet. */
const STARTING_WORLD = 'starting-world:';
/** kv key prefixes for restore points: a restore under way, the world file as restored, and what Undo puts back. */
const RESTORE_INTENT = 'restore-intent:';
const RESTORE_STAMP = 'restore-stamp:';
const RESTORE_UNDO = 'restore-undo:';

/**
 * What says a world hasn't been played: its map tick, from the save header. Factorio writes the
 * world on every stop, played or not, so the file's time can't tell. A save whose tick can't be
 * read falls back to a hash of its bytes.
 */
function worldMark(file: string): string | undefined {
  if (!fs.existsSync(file)) return undefined;
  const ticks = openSave(file).ticks;
  if (ticks !== null) return `tick:${ticks}`;
  return 'sha1:' + createHash('sha1').update(fs.readFileSync(file)).digest('hex');
}

/** Factorio's rotating autosave files, `_autosave1` and so on. */
const AUTOSAVE_SLOT = /^_autosave\d+$/i;

/** A restore point to go back to: an archived autosave or a save. */
export type PointRef = { serial: number } | { save: string };

export interface RestoreResult {
  /** The point the world it replaced was kept as, for Undo. */
  kept: string | null;
  run: number;
}

export interface DeleteSummary {
  runs: number;
  autosaves: number;
  /** The restore points (saves) it deletes. */
  points: string[];
  bytes: number;
}

/** What the Saves tab shows about one save file. */
export interface FileFacts {
  sizeBytes: number;
  modifiedAt: string | null;
  version: string | null;
  /** Map ticks when it was saved (60 a second), or null. */
  ticks: number | null;
  /** How many mods besides the game's own it uses, or null when unknown. */
  mods: number | null;
  /** Mods it uses that the server's template doesn't have on. */
  missingMods: string[];
  /** Why it can't be restored here, or null. */
  problem: string | null;
}

export interface RestorePointsView {
  keep: number;
  currentTree: number;
  currentRun: number;
  world: ({ name: string } & FileFacts) | null;
  trees: ReturnType<SaveHistory['trees']>;
  runs: ReturnType<SaveHistory['view']>['runs'];
  autosaves: ({ serial: number; runId: number; createdAt: string; available: boolean; holds: number[]; pinned: boolean } & Partial<FileFacts>)[];
  points: ({ name: string; kind: string; tree: number | null; run: number | null; after: number | null; note: string; at: string } & FileFacts)[];
  undo: { point: string } | null;
  /**
   * What Keep only this branch would delete, and how many earlier branches it merges in; all zero
   * when there's nothing to do. `plan` goes back with the confirm, so a stale one deletes nothing.
   */
  prune: DeleteSummary & { merges: number; plan: string };
  diskBytes: number;
}

interface RestoreIntent {
  tree: number;
  source: string;
  after: number | null;
  hold: number[];
  /** The point's file as copied, to tell whether it reached the world file. */
  stamp: string;
  kept: string | null;
  /** Why it was restored: the new run's note. */
  note?: string;
}

/** A tag that names one exact Factorio version, such as 2.0.76, or null for stable and latest. */
const exactVersion = (tag: string | null | undefined): string | null => (tag && /^\d+\.\d+\.\d+$/.test(tag) ? tag : null);

const SUBDOMAIN_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const GAME_MODES = [
  'vanilla',
  'space_age',
  'space_age_no_quality',
  'modded',
  'modded_vanilla',
  'modded_space_age',
] as const;
const cleanGameMode = (m: string | undefined): string =>
  (GAME_MODES as readonly string[]).includes(m ?? '') ? (m as string) : 'space_age';

/**
 * How many times a start will move to a different port before giving up. Each
 * attempt costs a container create, and a range this full is a real problem the
 * user should hear about rather than have papered over.
 */
const MAX_PORT_ATTEMPTS = 5;

// Valid Docker image tag (also allow empty to mean "use the global default").
const TAG_RE = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,127}$/;

/**
 * Orchestrates a server's whole lifecycle across the allocator, Docker, DNS and
 * the filesystem. Creation is transactional in the DB (row + port claim) and
 * best-effort/rolled-back for the external side effects (DNS record).
 */
export class ServerManager {
  /** Bundled-mod graph per Factorio image, read from the image and cached. */
  readonly imageProfiles: ImageProfileService;

  private readonly saveHistory: SaveHistory;
  private readonly lifecycleBusy = new Set<string>();
  private historyStopping = false;
  private backgroundHistoryCapture?: Promise<void>;

  /** Records the exact Factorio version its template runs, before a server's first start. Set at startup. */
  recordVersion?: (id: string) => Promise<void>;
  /** Shared modpack folders. Set at startup. */
  packMods?: { ensure(packId: string): Promise<void> };
  /** The planets and map controls a template's mods define. Set at startup. */
  worldGen?: (packId: string) => Promise<PackWorldGen>;
  templates?: {
    nextStart(serverId: string): NextStart | null;
    publishNote(templateId: string | null, since: string): string;
    useNewest(serverId: string): void; nextVersion(serverId: string): string | null; nextModSettings?(serverId: string): string | null; releaseFolder(folder?: string | null): void };

  constructor(
    private readonly db: DB,
    private readonly repo: ServersRepo,
    private readonly allocator: PortAllocator,
    private readonly docker: DockerService,
    private readonly dns: DnsService,
    private readonly rcon: RconService,
    private readonly mods: ModService,
    imageProfiles: ImageProfileService,
  ) {
    this.imageProfiles = imageProfiles;
    this.saveHistory = new SaveHistory(db);
  }

  /**
   * Everything about a server's mod set that would stop it booting.
   *
   * Kept separate from `start` so the mods UI can show the same list at the point
   * the user is editing, rather than only when a start fails.
   */
  async modProblems(id: string): Promise<ModProblem[]> {
    const row = this.get(id);
    const profile = await this.imageProfiles.forServer(row);
    return validateModSet(serverFiles.readModList(id), this.mods.installedMods(id), profile);
  }

  /**
   * Force the game mode's bundled-mod enablement into a server's mod-list.json,
   * preserving every other entry. Which mods that means is derived from the
   * image's own dependency graph, not hardcoded — see imageProfile.ts. No-op for
   * Modded, where the applied modpack owns the list.
   *
   * Throws if the mode can't run on this image at all (Space Age without Quality
   * on 2.0.x), so the failure is a clear message rather than a mod-loader error
   * buried in the container log.
   */
  private async applyGameModeMods(row: ServerRow, profile?: ImageProfile): Promise<void> {
    // A mounted modpack owns its list, which other servers may share.
    if (serverFiles.linkedPack(row.id)) return;
    profile ??= await this.imageProfiles.forServer(row);
    const issue = gameModeIssue(row.game_mode, profile);
    if (issue) throw new ValidationError(issue);

    const enablement = modEnablementFor(row.game_mode, profile);
    if (!enablement) return;
    const modList = serverFiles.readModList(row.id);
    for (const [name, enabled] of Object.entries(enablement)) {
      const entry = modList.find((m) => m.name === name);
      if (entry) entry.enabled = enabled;
      else modList.push({ name, enabled });
    }
    serverFiles.writeModList(row.id, modList);
  }

  /** The subdomain to store: a checked, free label, or a placeholder when there is none. */
  private claimSubdomain(id: string, subdomain: string | undefined, current?: string): string {
    const wanted = (subdomain ?? '').trim();
    if (!wanted) return noSubdomain(id);
    if (wanted === current) return wanted;
    this.validateSubdomain(wanted);
    if (this.repo.getBySubdomain(wanted)) throw new DuplicateSubdomainError(wanted);
    return wanted;
  }

  private validateSubdomain(subdomain: string): void {
    if (!SUBDOMAIN_RE.test(subdomain)) {
      throw new ValidationError(t('servers.errors.bad_subdomain'));
    }
  }

  /** Validate an image tag; returns the trimmed tag ('' means default). */
  private cleanTag(tag: string | undefined): string {
    const clean = (tag ?? '').trim();
    if (clean !== '' && !TAG_RE.test(clean)) {
      throw new ValidationError(t('servers.errors.bad_tag'));
    }
    return clean;
  }

  list(): ServerRow[] {
    return this.repo.list();
  }

  get(id: string): ServerRow {
    const row = this.repo.getById(id);
    if (!row) throw new NotFoundError(msg('things.server'));
    return row;
  }

  connectHost(row: ServerRow): string | undefined {
    // A server opted out of DNS has no hostname to advertise, so its card and page
    // show the public IP and game port instead (frontend serverAddress.ts).
    if (!serverDnsEnabled(row)) return undefined;
    return this.dns.connectHost(row.subdomain);
  }

  async create(input: CreateServerInput): Promise<ServerRow> {
    const id = randomUUID().slice(0, 8);
    const subdomain = this.claimSubdomain(id, input.subdomain);
    const rconPassword = randomBytes(18).toString('base64url');
    const saveName = input.saveName?.trim() || 'default';
    // New servers inherit every cascading setting from the current global defaults
    // (overridden flags all 0).
    const g = getGlobalDefaults(this.db);

    const baseRow: ServerRow = {
      id,
      name: input.name.trim(),
      subdomain,
      description: input.description?.trim() ?? '',
      max_players: input.maxPlayers ?? 0,
      game_port: 0,
      rcon_port: 0,
      rcon_password: rconPassword,
      save_name: saveName,
      generate_new_save: input.generateNewSave === false ? 0 : 1,
      // Credentials are global now (see factorioAccount); these columns are unused.
      factorio_username: '',
      factorio_token: '',
      container_id: null,
      status: 'stopped',
      created_at: '',
      updated_at: '',
      settings_json: null,
      applied_modpack_id: null,
      whitelist_json: null,
      factorio_tag: this.cleanTag(input.factorioTag),
      auto_restart: g.autoRestart ? 1 : 0,
      dns_enabled: input.dnsEnabled === false ? 0 : 1,
      adminlist_json: null,
      desired_state: 'stopped',
      backup_keep_manual: g.backupKeepManual,
      auto_restart_overridden: 0,
      backup_keep_manual_overridden: 0,
      map_gen_settings_json:
        input.mapGen && Object.keys(input.mapGen).length > 0 ? JSON.stringify(input.mapGen) : null,
      map_settings_json: input.mapSettings ? JSON.stringify(input.mapSettings) : null,
      game_mode: cleanGameMode(input.gameMode),
      lifecycle: 'active',
      expires_at: null,
      draft_state_json: null,
    };

    // Ports other containers already publish, so a fresh server doesn't get handed
    // one that would fail to bind. Fetched before the transaction, which is sync.
    const inUse = await this.docker.hostPortsInUse();

    // Phase 1: atomic DB write — insert row and claim ports together, so a port
    // is never claimed without a server, nor a server left without ports.
    const persist = this.db.transaction((): ServerRow => {
      this.repo.insert(baseRow);
        refreshInherited(this.db, id);
      const { gamePort, rconPort } = this.allocator.allocatePair(id, inUse);
      this.db
        .prepare('UPDATE servers SET game_port = ?, rcon_port = ? WHERE id = ?')
        .run(gamePort, rconPort, id);
      return this.repo.getById(id)!;
    });
    const row = persist();

    // Phase 2: filesystem (idempotent, safe to leave behind if later steps fail).
    try {
      serverFiles.ensureDirs(id);
      serverFiles.writeServerSettings(row, inheritedSettings(this.db, row), getFactorioAccount(this.db));
      if (input.mods && input.mods.length > 0) {
        serverFiles.writeModList(id, input.mods);
      }
    } catch (err) {
      this.hardDelete(id);
      throw err;
    }

    // Phase 3: DNS side effect. If Cloudflare fails, roll the whole thing back so
    // we don't leave an unreachable server with claimed ports.
    try {
      await this.dns.createServerSrv(row);
    } catch (err) {
      this.hardDelete(id);
      throw err;
    }

    this.event(id, 'created', msg('history.created'));
    if (row.generate_new_save) this.markStartingWorld(id);
    return row;
  }

  // ---- Draft lifecycle (new-server wizard) ----

  /**
   * Create a wizard draft — a persisted but inactive server row (no ports, no DNS)
   * that the new-server wizard fills in and later finalizes. Survives restarts, is
   * hidden from every operational listing, and stays until it is created or discarded. The
   * intended subdomain lives in draft state (the row's `subdomain` column holds an
   * unusable placeholder) so two drafts can target the same name; uniqueness is only
   * enforced at finalize.
   */
  async createDraft(
    input: { source: DraftState['source'] } & Partial<CreateServerInput>,
  ): Promise<ServerRow> {
    const id = randomUUID().slice(0, 8);
    const g = getGlobalDefaults(this.db);
    const gameMode = cleanGameMode(input.gameMode);
    const state: DraftState = {
      source: input.source,
      name: input.name?.trim() || undefined,
      subdomain: input.subdomain?.trim() || undefined,
      maxPlayers: input.maxPlayers,
      description: input.description?.trim() || undefined,
      factorioTag: input.factorioTag,
      gameMode,
      mapGen: input.mapGen,
      mods: input.mods,
    };
    const row: ServerRow = {
      id,
      name: input.name?.trim() ?? '',
      // Placeholder: invalid as a real subdomain (underscores), so it can never
      // collide with an active server's; the intended subdomain lives in draft state.
      subdomain: `__draft_${id}`,
      description: input.description?.trim() ?? '',
      max_players: input.maxPlayers ?? 0,
      game_port: 0,
      rcon_port: 0,
      rcon_password: randomBytes(18).toString('base64url'),
      save_name: input.saveName?.trim() || 'default',
      // The save flow adopts an uploaded save; the others generate a new map.
      generate_new_save: input.source === 'save' ? 0 : 1,
      factorio_username: '',
      factorio_token: '',
      container_id: null,
      status: 'stopped',
      created_at: '',
      updated_at: '',
      settings_json: null,
      applied_modpack_id: null,
      whitelist_json: null,
      factorio_tag: this.cleanTag(input.factorioTag),
      auto_restart: g.autoRestart ? 1 : 0,
      dns_enabled: input.dnsEnabled === false ? 0 : 1,
      adminlist_json: null,
      desired_state: 'stopped',
      backup_keep_manual: g.backupKeepManual,
      auto_restart_overridden: 0,
      backup_keep_manual_overridden: 0,
      map_gen_settings_json:
        input.mapGen && Object.keys(input.mapGen).length > 0 ? JSON.stringify(input.mapGen) : null,
      map_settings_json: null,
      game_mode: gameMode,
      lifecycle: 'draft',
      expires_at: null,
      draft_state_json: JSON.stringify(state),
    };
    this.repo.insert(row);
        refreshInherited(this.db, id);
    // Filesystem is best-effort/idempotent; a draft with no dir is still resumable.
    try {
      serverFiles.ensureDirs(id);
      serverFiles.writeServerSettings(row, inheritedSettings(this.db, row), getFactorioAccount(this.db));
      if (input.mods && input.mods.length > 0) serverFiles.writeModList(id, input.mods);
    } catch (err) {
      draftLog.warn(`file init failed for ${id}`, { error: err });
    }
    return this.repo.getById(id)!;
  }

  /** A single draft (must be lifecycle=draft). */
  getDraft(id: string): ServerRow {
    const row = this.repo.getById(id);
    if (!row || row.lifecycle !== 'draft') throw new NotFoundError(msg('things.draft'));
    return row;
  }

  listDrafts(): ServerRow[] {
    return this.repo.listDrafts();
  }

  /**
   * Merge wizard progress into a draft: persist the resume state and mirror the fields that live on real columns (so finalize/start use
   * them). Returns the updated draft row.
   */
  async updateDraft(id: string, patch: Partial<DraftState>): Promise<ServerRow> {
    const row = this.getDraft(id);
    const prev: DraftState = row.draft_state_json
      ? (JSON.parse(row.draft_state_json) as DraftState)
      : { source: 'generate' };
    const next: DraftState = { ...prev, ...patch };
    // Leaving a save behind: its file goes, and the world is generated again.
    if (patch.source && patch.source !== prev.source && prev.source === 'save') {
      try {
        if (prev.saveStaged && row.save_name) serverFiles.deleteSave(id, row.save_name);
      } catch (err) {
        draftLog.warn(`${id}: could not drop the uploaded save`, { error: err });
      }
      this.repo.update(id, { generate_new_save: 1 } as never);
      for (const k of ['saveStaged', 'saveFileName', 'saveGameVersion', 'saveScenario', 'saveMods'] as const) delete next[k];
    }

    // A passing probe pins the save it generated, so what gets created is exactly
    // what was tested. Editing the world afterwards invalidates that save: drop it
    // so the next test regenerates the map from the settings now on screen instead
    // of silently re-testing (and creating) the old one. An uploaded save is the
    // draft's whole point — never touch it.
    if (next.source !== 'save' && row.generate_new_save === 0 && this.worldChanged(row, patch)) {
      try {
        if (row.save_name) serverFiles.deleteSave(id, row.save_name);
      } catch (err) {
        draftLog.warn(`${id}: could not drop the tested save`, { error: err });
      }
      this.repo.update(id, { generate_new_save: 1 } as never);
    }

    const cols: Record<string, string | number> = {};
    if (patch.name !== undefined) cols.name = patch.name.trim();
    if (patch.description !== undefined) cols.description = patch.description.trim();
    if (patch.maxPlayers !== undefined) {
      cols.max_players = patch.maxPlayers;
      cols.max_players_overridden = patch.maxPlayers > 0 ? 1 : 0;
    }
    // Its template decides these.
    const own = !row.applied_modpack_id;
    if (own && patch.factorioTag !== undefined) cols.factorio_tag = this.cleanTag(patch.factorioTag);
    if (own && patch.gameMode !== undefined) cols.game_mode = cleanGameMode(patch.gameMode);
    if (Object.keys(cols).length > 0) this.repo.update(id, cols as never);
    refreshInherited(this.db, id);
    if (patch.mapGen !== undefined) this.repo.setMapGenSettingsJson(id, JSON.stringify(patch.mapGen));
    if (patch.mapSettings !== undefined)
      this.repo.setMapSettingsJson(id, patch.mapSettings ? JSON.stringify(patch.mapSettings) : null);
    if (patch.mods !== undefined) {
      try {
        serverFiles.ensureDirs(id);
        serverFiles.writeModList(id, patch.mods);
      } catch (err) {
        draftLog.warn(`mod-list write failed for ${id}`, { error: err });
      }
    }
    this.repo.setDraftState(id, JSON.stringify(next));
    return this.repo.getById(id)!;
  }

  /**
   * Does this patch describe a different world than the draft already holds? Only
   * the inputs to map generation count — the wizard autosaves the whole form on
   * every keystroke, so name/description edits must not invalidate a tested map.
   */
  private worldChanged(row: ServerRow, patch: Partial<DraftState>): boolean {
    if (
      patch.mapGen !== undefined &&
      JSON.stringify(patch.mapGen) !== (row.map_gen_settings_json ?? 'null')
    )
      return true;
    if (
      patch.mapSettings !== undefined &&
      (patch.mapSettings ? JSON.stringify(patch.mapSettings) : null) !== row.map_settings_json
    )
      return true;
    // Game mode drives which bundled mods are on, and those generate the map.
    return !row.applied_modpack_id && patch.gameMode !== undefined && cleanGameMode(patch.gameMode) !== row.game_mode;
  }

  /** The draft runs on something else now, so a world made for the test no longer fits. */
  dropTestedWorld(id: string): void {
    const row = this.getDraft(id);
    const { source } = JSON.parse(row.draft_state_json ?? '{"source":"generate"}') as DraftState;
    if (source === 'save' || row.generate_new_save !== 0) return;
    if (row.save_name) serverFiles.deleteSave(id, row.save_name);
    this.repo.update(id, { generate_new_save: 1 } as never);
  }

  /** The mods a world uses that a template doesn't have on. Empty when it can't be read. */
  missingMods(savePath: string, templateId: string): string[] {
    const header = openSave(savePath).header;
    if (!header) return [];
    const on = new Set(serverFiles.readModList(`pack-${templateId}`).filter((m) => m.enabled).map((m) => m.name));
    return header.mods.map((m) => m.name).filter((n) => n !== 'base' && !on.has(n)).sort();
  }

  /** What a new server's uploaded save uses that its template doesn't have. */
  draftMissingMods(id: string): string[] {
    const row = this.getDraft(id);
    if (!row.applied_modpack_id || row.generate_new_save !== 0 || !serverFiles.saveExists(id, row.save_name)) return [];
    return this.missingMods(serverFiles.savePath(id, row.save_name), row.applied_modpack_id);
  }

  /** The world a start loads, if it loads one. */
  /** The save a server loads: its name and file, or null before it has one. */
  currentWorld(id: string): { name: string; file: string } | null {
    return this.worldFile(this.get(id));
  }

  private worldFile(row: ServerRow): { name: string; file: string } | null {
    // Set to make a world, it still loads the one it made before under that name.
    const names = row.generate_new_save !== 0 ? [row.save_name] : [this.activeSaveName(row), row.save_name, serverFiles.latestSaveName(row.id)];
    const name = names.find((n) => n && serverFiles.saveExists(row.id, n));
    return name ? { name, file: serverFiles.savePath(row.id, name) } : null;
  }

  /**
   * The game quietly drops what a world made with mods it can't find. Keep a copy of the
   * world first; without one the server isn't started.
   */
  private async backupBeforeMissingMods(id: string): Promise<WorldWarning | null> {
    const next = this.templates?.nextStart(id);
    const world = next && this.worldFile(this.get(id));
    if (!next?.template || !world) return null;
    await this.packMods?.ensure(next.template);
    const missing = this.missingMods(world.file, next.template);
    if (missing.length === 0) return null;
    try {
      const backup = await this.keepWorld(id, world.file, 'missing-mods');
      return { at: new Date().toISOString(), missing, backup };
    } catch (err) {
      throw new AppError(
        t('servers.errors.missing_mods_no_backup', { mods: missing, error: (err as Error).message }),
        409, 'BACKUP_FAILED',
      );
    }
  }

  /** Copy the world being played, or the file a start would load when the server never played it. */
  private async keepWorld(id: string, file: string, kind: 'before-update' | 'missing-mods'): Promise<string> {
    const keep = (from: string) => this.keepWorldAs(id, from, kind);
    if ((await this.docker.status(id)).running) return this.withCurrentWorld(id, keep);
    return this.withCurrentWorld(id, keep).catch(() => keep(file));
  }

  /** What a server would get from another template. `version` is the Factorio it runs. */
  async templateChange(
    id: string,
    template: { id: string; name: string; config_json?: string | null; version: string },
    from: string | null,
  ): Promise<Omit<TemplateChange, 'bansLost'>> {
    const row = this.get(id);
    const world = this.worldFile(row);
    // An unreadable world says nothing about its version.
    const saved = world ? openSave(world.file).version : null;
    const ran = (await this.docker.status(id).catch(() => null))?.factorioVersion ?? saved;
    const exact = /^\d+\.\d+/;
    const known = (v: string | null): v is string => !!v && exact.test(v);
    // The newest version that has had the world open.
    const newest = [saved, ran].filter(known).sort(compareVersions).pop() ?? null;
    const blocked = world && newest && known(template.version) && compareVersions(template.version, newest) < 0
      ? t('servers.errors.world_newer_than_template', { newest, template: template.name, version: template.version })
      : null;

    const next = { ...row, template_config_json: template.config_json ?? null };
    const settings: TemplateChange['settings'] = [];
    const show = (v: unknown) =>
      v === true ? t('common.on') : v === false ? t('common.off') : typeof v === 'object' && v !== null
        ? Object.entries(v).map(([k, x]) => `${k} ${x ? t('common.on') : t('common.off')}`).join(t('common.list_separator')) : v == null ? t('common.not_set') : String(v);
    const compare = (what: string, a: unknown, b: unknown) => {
      if (JSON.stringify(a) !== JSON.stringify(b)) settings.push({ what, from: show(a), to: show(b) });
    };
    for (const def of CASCADE) {
      if ((row as unknown as Record<string, unknown>)[def.ovr] === 1) continue; // the server's own
      const [a, b] = [row, next].map((r) => inheritedValue(this.db, def, r).value);
      compare(say(msg(`servers.setting.${def.key}`)) || def.key, def.type === 'bool' ? a === 1 : a, def.type === 'bool' ? b === 1 : b);
    }
    const game = [row, next].map((r) => serverFiles.getAdvancedSettings(r, inheritedSettings(this.db, r)));
    for (const key of new Set([...Object.keys(game[0]), ...Object.keys(game[1])])) {
      compare(hasKey(`servers.setting.${key}`) ? t(`servers.setting.${key}`) : key, game[0][key], game[1][key]);
    }
    const names = (list: 'whitelist' | 'adminlist', r: ServerRow) => {
      const own = list === 'whitelist' ? this.getServerWhitelist(id) : this.getServerAdminlist(id);
      return this.sanitizeNames([...(inheritsList(r, list) ? this.offeredNames(r, list) : []), ...own]);
    };
    const lost = (list: 'whitelist' | 'adminlist') => {
      const after = new Set(names(list, next));
      return names(list, row).filter((n) => !after.has(n));
    };
    return {
      blocked, from, to: template.name,
      missing: world ? this.missingMods(world.file, template.id) : [],
      version: known(newest) && known(template.version) && newest !== template.version ? { from: newest, to: template.version } : null,
      settings, whitelistLost: lost('whitelist'), adminsLost: lost('adminlist'),
      opens: names('whitelist', row).length > 0 && names('whitelist', next).length === 0,
    };
  }

  dismissWorldWarning(id: string): void {
    this.get(id);
    this.repo.update(id, { world_warning_json: null } as never);
  }

  /** Store an uploaded save into a Load-from-save draft and make it the boot target. */
  async stageDraftSave(
    id: string,
    buffer: Buffer,
    filename: string,
  ): Promise<{
    saveName: string;
    gameVersion?: string;
    mods?: { name: string; version: string }[];
    gameMode?: string;
  }> {
    const draft = this.getDraft(id);
    requireSave(openSaveBuffer(buffer));
    const name = withoutTmp(sanitizeName(filename.replace(/\.zip$/i, ''))) || 'save';
    serverFiles.ensureDirs(id);
    serverFiles.writeSave(id, name, buffer);
    // It replaces the world this draft had (another upload, or a tested one), which would
    // otherwise turn up in the new server as a save of its own.
    if (draft.generate_new_save === 0 && draft.save_name !== name && serverFiles.saveExists(id, draft.save_name)) {
      serverFiles.deleteSave(id, draft.save_name);
    }
    this.repo.update(id, { save_name: name, generate_new_save: 0 } as never);

    // Read what the save needs straight out of its header, so the wizard can show
    // its mods and Factorio version immediately — no container, no boot.
    const patch: Partial<DraftState> = { saveStaged: true, saveFileName: name };
    // A template made from the last save doesn't fit this one: the import starts over.
    const prev = JSON.parse(draft.draft_state_json ?? '{}') as Partial<DraftState>;
    const imported = prev.importTemplateId;
    if (imported) {
      Object.assign(patch, { importTemplateId: undefined, importDone: undefined, importMissing: undefined, importError: undefined });
      if (prev.templateId === imported) patch.templateId = undefined;
      if (draft.applied_modpack_id === imported) this.repo.setAppliedModpack(id, null);
    }
    try {
      const header = requireHeader(openSave(serverFiles.savePath(id, name)));
      patch.saveGameVersion = header.gameVersion;
      patch.saveScenario = header.scenario;
      patch.saveMods = header.mods;
      // The save decides its own mod set, so the draft adopts a mode that says which
      // base those mods sit on rather than one that would enforce a bundled set over
      // them. Without this a save draft keeps the wizard's default (Space Age) and
      // every uploaded world — vanilla ones included — has the expansion forced on.
      patch.gameMode = gameModeForSave(header);
    } catch (err) {
      // A save we can't parse is still usable — the probe remains the backstop.
      draftLog.warn(`${id}: could not read save header`, { error: err });
    }
    await this.updateDraft(id, patch);
    return {
      saveName: name,
      gameVersion: patch.saveGameVersion,
      mods: patch.saveMods,
      gameMode: patch.gameMode,
    };
  }

  /** Discard a draft (row + dir). No-op-safe on unknown ids. */
  discardDraft(id: string): void {
    const row = this.repo.getById(id);
    if (!row || row.lifecycle !== 'draft') return;
    this.repo.delete(id);
    serverFiles.removeAll(id);
  }

  /**
   * Finalize a draft into a real server:
   * validate + claim its subdomain, allocate ports, flip it active, and create its
   * DNS record. ("Create without testing" calls this directly; the boot probe calls
   * it once the probe passes.)
   */
  async finalize(id: string): Promise<ServerRow> {
    const draft = this.getDraft(id);
    const state: DraftState = draft.draft_state_json
      ? (JSON.parse(draft.draft_state_json) as DraftState)
      : { source: 'generate' };
    // A map string that wasn't decoded would make the world from the settings left before it.
    if (state.source === 'import' && (!state.exchangeString?.trim() || state.decodedString !== state.exchangeString)) {
      throw new ValidationError(t('servers.errors.map_string_not_decoded'));
    }
    const subdomain = this.claimSubdomain(id, state.subdomain);

    const inUse = await this.docker.hostPortsInUse();
    // Claim ports + flip active atomically.
    this.db.transaction(() => {
      const { gamePort, rconPort } = this.allocator.allocatePair(id, inUse);
      this.repo.promoteToActive(id, subdomain, gamePort, rconPort);
    })();
    const row = this.repo.getById(id)!;

    try {
      serverFiles.ensureDirs(id);
      serverFiles.writeServerSettings(row, inheritedSettings(this.db, row), getFactorioAccount(this.db));
    } catch (err) {
      // Non-fatal: settings are rewritten on start too.
      finalizeLog.warn(`settings write failed for ${id}`, { error: err });
    }

    // DNS side effect. On failure, roll back to a draft so nothing half-created leaks.
    try {
      await this.dns.createServerSrv(row);
    } catch (err) {
      this.allocator.releaseServerPorts(id);
      this.repo.demoteToDraft(id);
      throw err;
    }
    this.event(id, 'created', msg('history.created'));
    if (state.source !== 'save' || serverFiles.saveExists(id, row.save_name)) this.markStartingWorld(id);
    return row;
  }

  /** The world a test made and was called good becomes the new server's. */
  keepTestedWorld(id: string, file: string): void {
    const row = this.getDraft(id);
    const name = sanitizeName(row.save_name || 'default');
    serverFiles.ensureDirs(id);
    serverFiles.writeSave(id, name, fs.readFileSync(file));
    // No label: this is the world the server plays. Its unplayed copy is made in markStartingWorld.
    this.repo.update(id, { generate_new_save: 0, save_name: name } as never);
  }

  async update(id: string, input: UpdateServerInput): Promise<ServerRow> {
    this.requireIdle(id);
    const current = this.get(id);
    const fields: Record<string, string | number> = {};
    // Track whether anything that only takes effect at (re)start actually changed,
    // so auto-restart fires only on a real change (not e.g. toggling auto_restart
    // itself, or a no-op save).
    let restartRelevantChanged = false;
    const set = (key: string, value: string | number, restartRelevant: boolean) => {
      fields[key] = value;
      if (restartRelevant) restartRelevantChanged = true;
    };

    if (input.name !== undefined && input.name.trim() !== current.name) set('name', input.name.trim(), true);
    if (input.description !== undefined && input.description.trim() !== current.description)
      set('description', input.description.trim(), true);
    if (input.generateNewSave !== undefined) {
      const gen = input.generateNewSave ? 1 : 0;
      if (gen !== current.generate_new_save) set('generate_new_save', gen, true);
    }
    if (input.factorioTag !== undefined) {
      const tag = this.cleanTag(input.factorioTag);
      if (tag !== (current.factorio_tag ?? '') && current.modpack_mounted === 1)
        throw new ValidationError(t('servers.errors.template_decides_version'));
      if (tag !== (current.factorio_tag ?? '')) set('factorio_tag', tag, true);
    }
    if (input.gameMode !== undefined) {
      const gm = cleanGameMode(input.gameMode);
      if (gm !== current.game_mode && current.modpack_mounted === 1)
        throw new ValidationError(t('servers.errors.template_decides_mode'));
      if (gm !== current.game_mode) set('game_mode', gm, true); // changes mods → restart-relevant
    }
    // DNS participation is a Cloudflare-only concern: the container is unaffected,
    // so this is never restart-relevant. The record itself is reconciled below.
    let dnsChanged = false;
    if (input.dnsEnabled !== undefined) {
      const flag = input.dnsEnabled ? 1 : 0;
      if (flag !== current.dns_enabled) {
        set('dns_enabled', flag, false);
        dnsChanged = true;
      }
    }
    // Cascading settings (auto_restart + backup config): explicitly setting one marks
    // it overridden, so it stops tracking the global default until reset. Never
    // restart-worthy (auto_restart toggling and backup config apply without a restart).
    const cascadeInput: Record<CascadeDef['key'], number | boolean | undefined> = {
      maxPlayers: input.maxPlayers,
      autoRestart: input.autoRestart,
      autoRestartTemplates: input.autoRestartTemplates,
      autoRestartUpdates: input.autoRestartUpdates,
      backupKeepManual: input.backupKeepManual,
    };
    for (const def of CASCADE) {
      const v = cascadeInput[def.key];
      if (v === undefined) continue;
      const num = def.type === 'bool' ? (v ? 1 : 0) : Math.max(def.min ?? 0, Math.floor(Number(v)));
      // Max players is in the game's own settings file, which is read when it starts.
      set(def.col, num, def.key === 'maxPlayers' && num !== current.max_players);
      set(def.ovr, 1, false); // an explicit edit overrides the global
    }

    let subdomainChanged = false;
    const nextSubdomain = input.subdomain === undefined ? current.subdomain : this.claimSubdomain(id, input.subdomain, current.subdomain);
    if (nextSubdomain !== current.subdomain) {
      fields.subdomain = nextSubdomain; // SRV record only — no game restart needed
      subdomainChanged = true;
    }

    this.db.transaction(() => {
      if ('generate_new_save' in fields && kvGet(this.db, 'active-save:' + id) === undefined) {
        kvSet(this.db, 'active-save:' + id, this.activeSaveName(current) ?? '');
      }
      this.repo.update(id, fields as never);
    })();
    const updated = this.get(id);
    const changed = Object.keys(fields).filter(
      (k) => !k.endsWith('_overridden') && fields[k] !== (current as unknown as Record<string, unknown>)[k],
    );
    if (changed.length > 0) {
      this.event(id, 'settings', msg('history.changed', { what: changed.map((k) => hasKey(`servers.field.${k}`) ? msg(`servers.field.${k}`) : words(k)) }));
    }

    // A subdomain change must update the SRV record name, and flipping the DNS
    // toggle must create or remove the record. Both live, neither needs a restart.
    if (subdomainChanged || dnsChanged) {
      await this.dns.updateServerSrv(updated);
    }
    await this.maybeAutoRestart(id, restartRelevantChanged);
    return updated;
  }

  /**
   * Reset one cascading setting back to inheriting the global default (value =
   * current global, overridden flag = 0). Applies without a restart.
   */
  resetSetting(id: string, key: string): ServerRow {
    this.get(id); // 404 if unknown
    resetServerSetting(this.db, id, key);
    this.event(id, 'settings', msg('history.reset_to_default', { what: settingName(key) }));
    if (key === 'maxPlayers') this.onRestartNeeded(id);
    return this.get(id);
  }

  /** Something a running server only reads when it starts may have changed. Set at startup. */
  onRestartNeeded: (id: string) => void = () => {};

  /** Put the bans a server inherits in its ban list before it starts (BansService). Set at startup. */
  placeBans: (id: string) => Promise<void> = async () => {};

  /** Called each time a server's container has started, however it was; the game is still loading. */
  onStarted: (id: string) => void = () => {};

  async maybeAutoRestart(id: string, requiresRestart: boolean): Promise<void> {
    if (requiresRestart) this.onRestartNeeded(id);
  }

  /** This install's servers with a running container; another FSM's on the same host aren't. */
  runningIds(): Promise<string[]> {
    return this.docker.runningServerIds(this.isOurServer);
  }

  /** This install's servers that are up, with their game ports. */
  runningGames(): Promise<{ id: string; port: number }[]> {
    return this.docker.runningGames(this.isOurServer);
  }

  private readonly isOurServer = (id: string): boolean => !!this.repo.getById(id);

  /**
   * What a server would start with, as hashes, so passwords and player names aren't kept
   * twice. `config` is the template settings to work it out with.
   */
  private startParts(row: ServerRow, config: string | null): Applied['parts'] {
    const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
    const at = { ...row, template_config_json: config };
    const limit = CASCADE.find((d) => d.key === 'maxPlayers')!;
    if (row.max_players_overridden !== 1) at.max_players = inheritedValue(this.db, limit, at).value;
    const names = (list: 'whitelist' | 'adminlist') => {
      const own = list === 'whitelist' ? this.getServerWhitelist(row.id) : this.getServerAdminlist(row.id);
      return this.sanitizeNames([...(inheritsList(at, list) ? this.offeredNames(at, list) : []), ...own]).sort();
    };
    return {
      settings: hash(serverFiles.effectiveSettings(at, inheritedSettings(this.db, at))),
      whitelist: hash(names('whitelist')),
      admins: hash(names('adminlist')),
      mods: row.modpack_mounted === 1 ? 'template' : hash(this.ownMods(row)),
    };
  }

  /** The game adds its own entries to the list, so only what someone chose counts. */
  private ownMods(row: ServerRow): unknown {
    const versions = new Map(this.mods.installedMods(row.id).map((m) => [m.name, m.version]));
    const on = serverFiles.readModList(row.id).filter((m) => m.enabled && !KNOWN_BUNDLED_MODS.has(m.name));
    return [row.game_mode, on.map((m) => `${m.name}@${versions.get(m.name) ?? ''}`).sort()];
  }

  /** What this start uses, kept until the start has worked. */
  private readonly starting = new Map<string, Applied>();

  /** What a running server has and what its next start would have, where they differ. */
  restartReasons(id: string): RestartReason[] {
    const row = this.get(id);
    if (!row.applied_json) return [];
    const was = JSON.parse(row.applied_json) as Applied;
    const next = this.templates?.nextStart(id) ?? { template: null, name: '', folder: null, tag: row.factorio_tag ?? '', config: null };
    const reasons: RestartReason[] = [];
    if (was.template !== next.template || was.folder !== next.folder || was.config !== next.config) {
      const note = this.templates?.publishNote(next.template, was.at) ?? '';
      const what = was.template === next.template ? msg('servers.reasons.new_version', { template: next.name || msg('servers.reasons.its_template') }) : msg('servers.reasons.template_changed');
      reasons.push({ kind: 'template', message: was.template === next.template && note ? msg('servers.reasons.with_note', { what, note }) : what });
    } else if (was.tag !== next.tag) {
      reasons.push(next.template ? { kind: 'update', message: msg('servers.reasons.factorio_update', { from: was.tag, to: next.tag }) } : { kind: 'settings', message: msg('servers.reasons.version_changed') });
    } else if (this.imageChanged(was)) {
      // The Factorio image repository in FSM Settings → Advanced changed.
      reasons.push({ kind: 'update', message: msg('servers.reasons.image_changed', { from: was.repo, to: imageRepo(this.db) }) });
    }
    const now = this.startParts(row, was.config);
    if (now.settings !== was.parts.settings) reasons.push({ kind: 'settings', message: msg('servers.reasons.settings') });
    if (now.whitelist !== was.parts.whitelist) reasons.push({ kind: 'settings', message: msg('servers.reasons.whitelist') });
    if (now.admins !== was.parts.admins) reasons.push({ kind: 'settings', message: msg('servers.reasons.admins') });
    if (was.template === next.template && now.mods !== was.parts.mods) reasons.push({ kind: 'settings', message: msg('servers.reasons.mods') });
    return reasons;
  }

  /** Identifies the next start, to tell one change from another. */
  nextStartKey(id: string): string {
    const row = this.get(id);
    const next = this.templates?.nextStart(id) ?? { tag: row.factorio_tag, config: null };
    // The image repository counts only once it changed, so keys made before it was recorded stay the same.
    const repo = row.applied_json && this.imageChanged(JSON.parse(row.applied_json) as Applied) ? [imageRepo(this.db)] : [];
    return createHash('sha256').update(JSON.stringify([next, this.startParts(row, next.config), ...repo])).digest('hex').slice(0, 16);
  }

  /** Whether the server runs from another Factorio image repository than its next start would. */
  private imageChanged(was: Applied): boolean {
    return !!was.repo && was.repo !== imageRepo(this.db);
  }

  /**
   * The effective advanced server-settings (hard-coded ⊕ global defaults ⊕ this
   * server's sparse overrides), plus which keys are overridden and the global
   * default values (so the UI can show inherit/override + "reset to global: X").
   */
  getSettings(id: string): {
    settings: Record<string, unknown>;
    overridden: string[];
    globalDefaults: Record<string, unknown>;
    /** Which of those come from the server's template. */
    fromTemplate: string[];
    inherited: Record<CascadeDef['key'], Inherited>;
  } {
    const row = this.withTemplateSettings(id);
    const globalDefaults = inheritedSettings(this.db, row);
    return {
      settings: serverFiles.getAdvancedSettings(row, globalDefaults),
      overridden: Object.keys(serverFiles.getServerOverrides(row)),
      globalDefaults,
      fromTemplate: Object.keys(serverConfig(row).settings ?? {}),
      inherited: Object.fromEntries(CASCADE.map((def) => [def.key, inheritedValue(this.db, def, row)])) as Record<CascadeDef['key'], Inherited>,
    };
  }

  /**
   * Replace a server's advanced-settings SPARSE overrides — only the keys it
   * overrides (managed keys stripped). Everything else inherits the global default.
   * Applies to the game on next start.
   */
  async updateSettings(id: string, overrides: Record<string, unknown>, fields?: string[]) {
    const row = this.get(id);
    const clean = fields ? replaceSettingFields(serverFiles.getServerOverrides(row), overrides, fields) : { ...overrides };
    for (const k of ['name', 'description', 'max_players']) delete clean[k];
    const before = JSON.parse(this.get(id).settings_json || '{}') as Record<string, unknown>;
    this.repo.setSettingsJson(id, JSON.stringify(clean));
    const changed = [...new Set([...Object.keys(before), ...Object.keys(clean)])]
      .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(clean[k]));
    if (changed.length > 0) this.event(id, 'settings', msg('history.changed_server_settings', { what: changed.map(settingName) }));
    await this.maybeAutoRestart(id, true);
    return this.getSettings(id);
  }

  // ---- Map generation (new-save settings) ----

  private readonly exampleMapSettings = new Map<string, Record<string, unknown>>();

  /**
   * Factorio refuses a map-settings file with anything missing, and what it needs depends
   * on the version. A preset's few changes are laid over the server image's own example.
   */
  async fullMapSettings(row: ServerRow): Promise<Record<string, unknown> | null> {
    const stored = serverFiles.storedMapSettings(row);
    if (!stored || 'path_finder' in stored) return stored;
    const image = this.docker.imageFor(row);
    const key = (await this.docker.imageIdentity(image, { pullIfMissing: true }))?.id ?? image;
    let example = this.exampleMapSettings.get(key);
    if (!example) {
      const raw = await this.docker.runImageShell(image, 'cat /opt/factorio/data/map-settings.example.json');
      try {
        example = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as Record<string, unknown>;
      } catch {
        throw new DockerError(t('worldgen.errors.defaults_unreadable'));
      }
      this.exampleMapSettings.set(key, example);
    }
    return deepMerge(example, stored);
  }

  /** Effective map-gen-settings for a server (defaults filled) + any imported map-settings. */
  getMapGen(id: string): { mapGen: Record<string, unknown>; mapSettings: Record<string, unknown> | null } {
    const row = this.get(id);
    let mapSettings: Record<string, unknown> | null = null;
    if (row.map_settings_json) {
      try {
        mapSettings = JSON.parse(row.map_settings_json) as Record<string, unknown>;
      } catch {
        mapSettings = null;
      }
    }
    return { mapGen: serverFiles.getMapGenSettings(row), mapSettings };
  }

  /**
   * The map-gen-settings a new world is made with: the stored ones on the defaults, keeping
   * only the map controls the template's mods define, since Factorio refuses to make a world
   * with any other ("coal" is not a valid autoplace control name). `packId` is the template
   * whose current mods make the world. Without one, or if its controls can't be read, the
   * defaults' controls are left out (Factorio uses its own defaults for them) and the
   * person's own are kept.
   */
  async newWorldMapGen(row: ServerRow, packId: string | null): Promise<Record<string, unknown>> {
    const schema = packId && this.worldGen
      ? await this.worldGen(packId).catch((err: unknown) => {
          managerLog.warn(`${row.id}: could not read the map controls of template ${packId}`, { error: err });
          return null;
        })
      : null;
    return schema
      ? keepKnownControls(serverFiles.getMapGenSettings(row), schema)
      : serverFiles.getMapGenSettings(row, { defaultControls: false });
  }

  /** The template whose current mods a server's new world is made with, if any. */
  private newWorldPack(id: string): string | null {
    const pack = serverFiles.linkedPack(id);
    // A server still on an older version of its template has other mods than the template now.
    return pack && serverFiles.packFolder(pack) === (serverFiles.serverFolder(id) ?? pack) ? pack : null;
  }

  /**
   * Store new-map generation settings, applied to the NEXT map generated (no running
   * game restarts). `mapSettings` is stored only when provided — normally omitted
   * (the image ships a version-matched map-settings.json; a hand-written one would
   * crash Factorio's strict schema). It's supplied only by an exchange-string import,
   * where it's version-correct because Factorio's own parser produced it.
   */
  async updateMapGen(
    id: string,
    input: { mapGen: Record<string, unknown>; mapSettings?: Record<string, unknown> | null },
  ): Promise<{ mapGen: Record<string, unknown>; mapSettings: Record<string, unknown> | null }> {
    this.get(id); // 404 if unknown
    this.repo.setMapGenSettingsJson(id, JSON.stringify(input.mapGen));
    if (input.mapSettings !== undefined) {
      this.repo.setMapSettingsJson(id, input.mapSettings ? JSON.stringify(input.mapSettings) : null);
    }
    this.event(id, 'settings', msg('history.changed_map_gen'));
    return this.getMapGen(id);
  }

  // ---- Whitelist ----

  /** Sanitise a list of usernames: trim, drop blanks, dedupe (case-insensitive). */
  private sanitizeNames(names: string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of names) {
      const name = String(raw).trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(name);
    }
    return out;
  }

  getServerWhitelist(id: string): string[] {
    const row = this.get(id);
    if (!row.whitelist_json) return [];
    try {
      return JSON.parse(row.whitelist_json) as string[];
    } catch {
      return [];
    }
  }

  /** `inherit`: whether it also gets the names from Global Config and its template. What is left out stays. */
  async setServerWhitelist(id: string, names?: string[], inherit?: boolean): Promise<ListChange> {
    return this.setOwnNames(id, 'whitelist', names, inherit);
  }

  /** One change to a server's lists at a time, so a second one starts from the first's result. */
  private readonly listChanges = new Map<string, Promise<unknown>>();

  private setOwnNames(id: string, list: 'whitelist' | 'adminlist', names?: string[], inherit?: boolean): Promise<ListChange> {
    const change = (this.listChanges.get(id) ?? Promise.resolve()).catch(() => {}).then(() => this.changeOwnNames(id, list, names, inherit));
    this.listChanges.set(id, change);
    return change.finally(() => {
      if (this.listChanges.get(id) === change) this.listChanges.delete(id);
    });
  }

  /**
   * Save a server's own whitelist or admin list. A running server is told first, so it needs no
   * restart for it: the list is then saved together with the note that the server has it, as the
   * restart check looks every second and would see a change in between. When the server can't be
   * told, its next start brings the list in, and it shows a pending restart as for any setting.
   */
  private async changeOwnNames(id: string, list: 'whitelist' | 'adminlist', names?: string[], inherit?: boolean): Promise<ListChange> {
    const row = this.get(id); // 404 if unknown
    const part = list === 'whitelist' ? 'whitelist' : 'admins';
    const clean = this.sanitizeNames(names ?? (list === 'whitelist' ? this.getServerWhitelist(id) : this.getServerAdminlist(id)));
    const inherits = inherit ?? inheritsList(row, list);
    let live: boolean | null = null;
    if (row.status === 'running') {
      const before = list === 'whitelist' ? this.effectiveWhitelist(id) : this.effectiveAdminlist(id);
      try {
        await this.tellNames(row, list, before, this.sanitizeNames([...(inherits ? this.offeredNames(this.withTemplateSettings(id), list) : []), ...clean]));
        live = true;
      } catch (err) {
        live = false;
        managerLog.warn(`could not change the ${list} of running server ${id}; its next start will`, { error: err });
      }
    }

    this.db.transaction(() => {
      const applied = (): Applied | null => {
        const json = this.get(id).applied_json;
        return json ? (JSON.parse(json) as Applied) : null;
      };
      const was = applied();
      const hash = () => this.startParts(this.get(id), was!.config)[part];
      // Still the run that was told, and it had the list as it was: anything already waiting for a restart still waits.
      const upToDate = live && was && was.at === (row.applied_json ? (JSON.parse(row.applied_json) as Applied).at : null) && hash() === was.parts[part];
      const own = list === 'whitelist' ? this.getServerWhitelist(id) : this.getServerAdminlist(id);
      if (list === 'whitelist') this.repo.setWhitelistJson(id, JSON.stringify(clean));
      else this.repo.setAdminlistJson(id, JSON.stringify(clean));
      const switched = inherits !== inheritsList(row, list);
      if (switched) this.repo.setInheritsList(id, list, inherits);
      if (upToDate) {
        was.parts[part] = hash();
        this.repo.update(id, { applied_json: JSON.stringify(was) } as never);
      }
      if (switched) this.event(id, 'players', msg(`history.${list}_${inherits ? 'inherits' : 'not_inherited'}`));
      if (!switched || JSON.stringify(own) !== JSON.stringify(clean)) this.event(id, 'players', listChange(list, own, clean));
    })();
    await this.maybeAutoRestart(id, true);
    return { names: clean, live };
  }

  /** Bring a running server from one list to another. Factorio updates its own file with each command. */
  private async tellNames(row: ServerRow, list: 'whitelist' | 'adminlist', before: string[], after: string[]): Promise<void> {
    const without = (from: string[], those: string[]) => {
      const keys = new Set(those.map((n) => n.toLowerCase()));
      return from.filter((n) => !keys.has(n.toLowerCase()));
    };
    const added = without(after, before);
    const removed = without(before, after);
    if (list === 'adminlist') {
      for (const name of added) await this.rcon.player(row, 'promote', name);
      for (const name of removed) await this.rcon.player(row, 'demote', name);
      return;
    }
    // Open it before the last name goes, and close it only once everyone is on: nobody is locked out in between.
    if (after.length === 0 && before.length > 0) await this.rcon.useWhitelist(row, false);
    for (const name of added) await this.rcon.player(row, 'whitelist add', name);
    for (const name of removed) await this.rcon.player(row, 'whitelist remove', name);
    if (after.length > 0 && before.length === 0) await this.rcon.useWhitelist(row, true);
    // Factorio leaves an empty list behind, which would shut everyone out if Docker restarts the server by itself.
    if (after.length === 0) serverFiles.writeWhitelist(row.id, []);
  }

  getGlobalWhitelist(): string[] {
    return kvJson<string[]>(this.db, 'global_whitelist', []);
  }

  async setGlobalWhitelist(names: string[]): Promise<string[]> {
    const clean = this.sanitizeNames(names);
    kvSet(this.db, 'global_whitelist', JSON.stringify(clean));
    // The global whitelist affects every server — auto-restart any running ones
    // that opted in.
    for (const s of this.repo.list()) {
      await this.maybeAutoRestart(s.id, true);
    }
    return clean;
  }

  /**
   * A server with the template settings to show for it. A stopped one shows its template's newest
   * published version, which its next start takes; one that's running, or that Docker is
   * restarting after a crash, shows what it started with.
   */
  private withTemplateSettings(id: string): ServerRow {
    const row = this.get(id);
    const next = row.status === 'stopped' ? this.templates?.nextStart(id) : null;
    return next ? { ...row, template_config_json: next.config } : row;
  }

  /** The names Global Config and a server's template have for it, whether or not it inherits them. */
  private offeredNames(row: ServerRow, list: 'whitelist' | 'adminlist'): string[] {
    const global = list === 'whitelist' ? this.getGlobalWhitelist() : this.getGlobalAdminlist();
    return this.sanitizeNames([...global, ...(serverConfig(row)[list] ?? [])]);
  }

  /** Whether a server inherits a list, the names it gets that way, and the ones it doesn't take. */
  listInheritance(id: string, list: 'whitelist' | 'adminlist'): { inherit: boolean; inherited: string[]; ignored: string[] } {
    const row = this.withTemplateSettings(id);
    const inherit = inheritsList(row, list);
    const names = this.offeredNames(row, list);
    return { inherit, inherited: inherit ? names : [], ignored: inherit ? [] : names };
  }

  /** Names a server gets from the global list and its template. */
  inheritedNames(id: string, list: 'whitelist' | 'adminlist'): string[] {
    const { global, template } = this.namesBySource(id, list);
    return this.sanitizeNames([...global, ...template]);
  }

  /** The names a server gets from Global Config and from its template, apart. */
  namesBySource(id: string, list: 'whitelist' | 'adminlist'): { global: string[]; template: string[] } {
    const row = this.withTemplateSettings(id);
    if (!inheritsList(row, list)) return { global: [], template: [] };
    return {
      global: list === 'whitelist' ? this.getGlobalWhitelist() : this.getGlobalAdminlist(),
      template: serverConfig(row)[list] ?? [],
    };
  }

  /** Effective whitelist for a server = global ∪ template ∪ per-server (deduped). */
  effectiveWhitelist(id: string): string[] {
    return this.sanitizeNames([...this.inheritedNames(id, 'whitelist'), ...this.getServerWhitelist(id)]);
  }

  /** Who can find and join a server, by the settings and whitelist its start writes. Says only whether there is a password. */
  access(id: string): { public: boolean; hasPassword: boolean; whitelistCount: number } {
    const row = this.withTemplateSettings(id);
    const settings = serverFiles.getAdvancedSettings(row, inheritedSettings(this.db, row));
    return {
      public: (settings.visibility as { public?: unknown } | null | undefined)?.public === true,
      hasPassword: !!settings.game_password,
      whitelistCount: this.effectiveWhitelist(id).length,
    };
  }

  // ---- Admin list (same shape as the whitelist) ----

  getServerAdminlist(id: string): string[] {
    const row = this.get(id);
    if (!row.adminlist_json) return [];
    try {
      return JSON.parse(row.adminlist_json) as string[];
    } catch {
      return [];
    }
  }

  async setServerAdminlist(id: string, names?: string[], inherit?: boolean): Promise<ListChange> {
    return this.setOwnNames(id, 'adminlist', names, inherit);
  }

  getGlobalAdminlist(): string[] {
    return kvJson<string[]>(this.db, 'global_adminlist', []);
  }

  async setGlobalAdminlist(names: string[]): Promise<string[]> {
    const clean = this.sanitizeNames(names);
    kvSet(this.db, 'global_adminlist', JSON.stringify(clean));
    for (const s of this.repo.list()) {
      await this.maybeAutoRestart(s.id, true);
    }
    return clean;
  }

  /** Effective admin list for a server = global ∪ template ∪ per-server (deduped). */
  effectiveAdminlist(id: string): string[] {
    return this.sanitizeNames([...this.inheritedNames(id, 'adminlist'), ...this.getServerAdminlist(id)]);
  }

  /** Archived autosaves kept per timeline (FSM Settings → Advanced), not Factorio's autosave slots. */
  private historyKeep(_id: string): number {
    return advanced(this.db).autosavesKeptPerTree;
  }

  private hasBootIntent(id: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM history_boot_intents WHERE server_id = ?').get(id);
  }

  private requireIdle(id: string): void {
    if (this.lifecycleBusy.has(id) || this.db.prepare('SELECT 1 FROM history_boot_intents WHERE server_id = ?').get(id)) {
      throw new AppError(t('servers.errors.busy'), 409, 'SERVER_BUSY');
    }
  }

  /** Starting, stopping, restoring or otherwise changing. */
  isBusy(id: string): boolean {
    return this.lifecycleBusy.has(id) || this.hasBootIntent(id);
  }

  private async withLifecycle<T>(id: string, action: () => Promise<T>): Promise<T> {
    this.requireIdle(id);
    this.lifecycleBusy.add(id);
    try {
      return await action();
    } finally {
      this.lifecycleBusy.delete(id);
    }
  }

  history(id: string) {
    this.requireIdle(id);
    return this.saveHistory.view(id, this.historyKeep(id));
  }

  checkpointDownload(id: string, serial: number): string {
    this.requireIdle(id);
    this.saveHistory.sync(id, this.historyKeep(id));
    return this.saveHistory.pathFor(id, serial);
  }


  async scanHistory({ captureAutosaves = true } = {}): Promise<void> {
    if (this.historyStopping) return;
    // Only a running server makes autosaves or a new world; a stopped one is brought up to date when it starts.
    for (const s of this.repo.list()) {
      if (s.status !== 'running') continue;
      this.keepStartingWorld(s.id);
      this.fixSaveNamesIfIdle(s.id);
    }
    const workers: Promise<void>[] = [];
    if (captureAutosaves) {
      this.backgroundHistoryCapture ??= this.captureHistory({ background: true }).finally(() => {
        this.backgroundHistoryCapture = undefined;
      });
      workers.push(this.backgroundHistoryCapture);
    }
    await Promise.all(workers);
  }

  /** A new server's world, once it exists, is kept unplayed in its timeline. */
  private markStartingWorld(id: string): void {
    kvSet(this.db, STARTING_WORLD + id, 'pending');
    this.keepStartingWorld(id);
  }

  /**
   * Keep an unplayed copy of a new server's world in its timeline, the first time it exists:
   * straight away for a tested or uploaded world, at the first check after the first start for
   * one Factorio makes, before anyone has had time to play.
   */
  private keepStartingWorld(id: string): void {
    if (kvGet(this.db, STARTING_WORLD + id) !== 'pending') return;
    try {
      const row = this.get(id);
      const world = this.worldFile(row);
      // Not made yet, or Factorio is still writing it. One FSM put there is whole, even if its
      // header can't be read.
      if (!world || (row.generate_new_save !== 0 && !savedIn(world.file))) return;
      let name = 'starting-world';
      for (let n = 2; serverFiles.saveExists(id, name); n++) name = `starting-world-${n}`;
      fs.copyFileSync(world.file, serverFiles.savePath(id, name));
      // The timeline's starting point: where its first branch began, before anyone played.
      recordPoint(this.db, id, name, { kind: 'starting', tree: this.saveHistory.currentTree(id), run: null, after: null, stamp: fileStamp(serverFiles.savePath(id, name)) });
      this.db.prepare('DELETE FROM kv WHERE key = ?').run(STARTING_WORLD + id);
      this.event(id, 'save', msg('history.kept_starting_world', { name }));
    } catch (err) {
      managerLog.warn(`could not keep the starting world of ${id}`, { error: err });
    }
  }

  stopHistoryScans(): void {
    this.historyStopping = true;
  }

  async stopManagedOnShutdown(timeoutSecs: number): Promise<number> {
    return this.docker.stopAllManaged(this.isOurServer, timeoutSecs);
  }




  async captureHistory({ background = false } = {}): Promise<void> {
    for (const { id, status } of this.repo.list()) {
      // The regular scan skips stopped servers: they can't autosave, and stop and start sync them.
      if (background && status !== 'running') continue;
      if (background) {
        await setImmediate();
        if (this.historyStopping) return;
      }
      if (!this.lifecycleBusy.has(id) && !this.hasBootIntent(id)) this.captureServerHistory(id);
    }
  }

  private captureServerHistory(id: string): void {
    try {
      this.saveHistory.sync(id, this.historyKeep(id));
    } catch (err) {
      managerLog.warn(`Could not capture autosaves for ${id}`, { error: err });
    }
  }


  /**
   * The timeline being played, and its branch when it has more than one: for the server's card.
   * A branch shows its name, or where it started.
   */
  playing(id: string): { timeline: string; branch: string | null } | null {
    try {
      const tree = this.saveHistory.currentTree(id);
      const trees = this.saveHistory.trees(id);
      const runs = this.saveHistory.view(id, this.historyKeep(id), { deferPruning: true }).runs;
      const run = runs.find((r) => r.id === this.saveHistory.currentRun(id).id);
      const timeline = trees.find((t) => t.id === tree)?.name ?? '';
      const alone = runs.filter((r) => r.treeId === tree).length <= 1;
      const branch = !run || alone ? null : run.name || (run.sourceSerial === null ? t('saves.branch_start') : t('saves.branch_restored_from', { source: run.source }));
      return { timeline, branch };
    } catch {
      return null;
    }
  }






  private forgetWorkingSave(id: string, name: string): void {
    this.db.prepare('DELETE FROM history_working_saves WHERE server_id = ? AND save_name = ?').run(id, name);
  }


  /**
   * Give saves and backups added by hand a name FSM can use: special characters become a dash.
   * Only the name changes. The world a running server plays waits until it stops, since
   * Factorio writes back to the name it loaded.
   */
  fixSaveNames(id: string): string[] {
    const row = this.get(id);
    const running = row.status === 'running';
    const renamed: string[] = [];
    const fix = (dir: string, kind: 'save' | 'backup') => {
      if (!fs.existsSync(dir)) return;
      for (const file of fs.readdirSync(dir)) {
        if (!/\.zip$/i.test(file) || isUnfinishedSave(file)) continue;
        const name = file.slice(0, -4);
        if (file.endsWith('.zip') && usableSaveName(name)) continue;
        const isCurrent = kind === 'save' && name === this.get(id).save_name;
        if (isCurrent && running) continue;
        let base = cleanSaveName(name);
        if (/^_autosave\d+$/i.test(base)) base = `${base}-copy`;
        let next = base;
        for (let n = 2; fs.existsSync(path.join(dir, `${next}.zip`)); n++) next = `${base.slice(0, 95)}-${n}`;
        fs.renameSync(path.join(dir, file), path.join(dir, `${next}.zip`));
        if (kind === 'save') {
          renameSaveOrigin(this.db, id, name, next);
          if (isCurrent) {
            this.repo.update(id, { save_name: next } as never);
            if (kvGet(this.db, 'active-save:' + id) === name) kvSet(this.db, 'active-save:' + id, next);
          }
        }
        this.event(id, 'save', msg(kind === 'save' ? 'history.renamed_save_usable' : 'history.renamed_backup_usable', { from: file, to: next }));
        renamed.push(next);
      }
    };
    fix(serverFiles.savesDir(id), 'save');
    fix(serverFiles.backupsDir(id), 'backup');
    return renamed;
  }

  /** fixSaveNames, unless something else is being done to the server right now. */
  fixSaveNamesIfIdle(id: string): void {
    if (this.lifecycleBusy.has(id) || this.hasBootIntent(id)) return;
    try {
      this.fixSaveNames(id);
      this.adoptLooseSaves(id);
    } catch (err) {
      managerLog.warn(`could not fix save names for ${id}`, { error: err });
    }
  }

  listSaves(id: string) {
    const row = this.get(id);
    const working = new Set(this.db.prepare<{ save_name: string }>(
      'SELECT save_name FROM history_working_saves WHERE server_id = ?',
    ).all(id).map(row => row.save_name));
    const origins = knownSaveOrigins(this.db, id);
    const current = this.worldFile(row)?.name;
    return {
      selected: row.save_name,
      selectedCheckpointSerial: row.generate_new_save ? null : this.saveHistory.serialForSlot(id, row.save_name),
      saves: serverFiles.listSaves(id).map(save => {
        const origin = origins.get(save.name);
        return {
          ...save,
          working: working.has(save.name) || origin === 'generated',
          origin: origin === 'generated' ? null : origin ?? null,
          // The world the server plays, or loads when it next starts.
          current: save.name === current,
        };
      }),
    };
  }

  /** Stop a running server so Factorio saves its world on the way out. Nothing to do when it isn't running. */
  private async stopGracefully(id: string): Promise<void> {
    const state = await this.docker.status(id).catch(() => null);
    if (state?.running) await this.docker.stop(id);
  }



  deleteSave(id: string, name: string): void {
    this.requireIdle(id);
    // Without it the next start makes a new map, or falls back to an older save.
    if (name === this.worldFile(this.get(id))?.name) {
      throw new ConflictError(t('saves.errors.delete_world', { name }));
    }
    this.saveHistory.sync(id, this.historyKeep(id));
    const existed = serverFiles.saveExists(id, name);
    serverFiles.deleteSave(id, name);
    recordSaveOrigin(this.db, id, name, null);
    this.forgetWorkingSave(id, name);
    if (existed) this.event(id, 'save', msg('history.deleted_save', { name }));
  }



  private activeSaveName(row: ServerRow): string | undefined {
    const remembered = kvGet(this.db, 'active-save:' + row.id);
    if (remembered !== undefined) return remembered || undefined;
    return row.generate_new_save ? undefined : row.save_name;
  }

  async start(id: string): Promise<void> {
    // A new server being set up has no ports yet; it starts once it's created.
    if (this.get(id).lifecycle !== 'active') throw new ConflictError(t('servers.errors.still_setting_up'));
    return this.withLifecycle(id, async () => {
      const was = await this.docker.status(id).then((s) => s.running, () => false);
      let reasons: RestartReason[] = [];
      try {
        reasons = this.restartReasons(id);
      } catch {
        // Nothing to compare with yet.
      }
      try {
        await this.startServer(id);
      } catch (err) {
        this.event(id, 'failed', msg(was ? 'history.restart_failed' : 'history.start_failed', { error: (err as Error).message }));
        throw err;
      }
      const updated = reasons.some((r) => r.kind === 'update' || r.kind === 'template');
      const what = updated ? (was ? 'updated_restarted' : 'updated_started') : was ? 'restarted' : 'started';
      this.event(id, updated ? 'update' : was ? 'restart' : 'start', reasons.length
        ? msg(`history.${what}_because`, { reasons: joined(reasons.map((r) => r.message), 'history.reasons_join') })
        : msg(`history.${what}`));
    });
  }

  /** Write down something that happened to this server, for its History. */
  event(id: string, kind: ServerEventKind, message: Message): void {
    try {
      addServerHistory(this.db, id, kind, message);
    } catch (err) {
      managerLog.warn(`could not record a history event for ${id}`, { error: err });
    }
  }

  /** Run a restore, writing down how it went. */
  private async restoring<T>(id: string, what: Message, run: () => Promise<T>): Promise<T> {
    try {
      const out = await run();
      this.event(id, 'restore', msg('history.restored', { what }));
      return out;
    } catch (err) {
      this.event(id, 'failed', msg('history.restore_failed', { what, error: (err as Error).message }));
      throw err;
    }
  }

  private async waitForRestore(id: string): Promise<void> {
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      const logs = await this.docker.logs(id, 200);
      if (hostingPatterns.some(pattern => pattern.test(logs))) return;
      const state = await this.docker.status(id);
      if (!state.running || state.restartCount) {
        const details = extractProbeErrors(logs).join('\n');
        throw new RestoreLoadFailed(t('saves.errors.exited_before_hosting', { details }));
      }
      await new Promise(resolve => setTimeout(resolve, 1_000));
    }
    throw new AppError(t('saves.errors.still_loading'), 409, 'RESTORE_PENDING');
  }

  /**
   * Keep the world before its template moves it to another Factorio version or to other mod startup
   * settings, which can take things out of it for good. Gives the copy's name.
   */
  private async backupBeforeUpdate(id: string): Promise<string | null> {
    const world = this.worldFile(this.get(id));
    if (!world) return null;
    const next = this.templates?.nextVersion(id);
    const ran = next ? (await this.docker.status(id)).factorioVersion : null;
    const otherVersion = !!next && !!ran && ran !== next;
    if (!otherVersion && !this.modSettingsChange(id, world.file)) return null;
    try {
      return await this.keepWorld(id, world.file, 'before-update');
    } catch (err) {
      throw new AppError(
        otherVersion ? t('servers.errors.update_no_backup', { from: ran, to: next, error: (err as Error).message })
          : t('servers.errors.mod_settings_no_backup', { error: (err as Error).message }),
        409, 'BACKUP_FAILED',
      );
    }
  }

  /** Whether the next start loads the world with other mod startup settings than the last one did. */
  private modSettingsChange(id: string, world: string): boolean {
    const was = this.get(id).template_mod_settings_json ?? null;
    const next = this.templates?.nextModSettings?.(id) ?? null;
    if (was === next || next === null) return false;
    const [before, after] = [parseSettings(was) ?? {}, parseSettings(next) ?? {}];
    const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((n) => !sameValue(before[n], after[n]));
    if (names.length === 0) return false;
    // The save says what the world has now, such as one brought with its settings.
    const has = openSave(world).startupSettings ?? {};
    return names.some((n) => after[n] === undefined || !sameValue(has[n], after[n]));
  }

  private async startServer(id: string): Promise<void> {
    await this.recordVersion?.(id).catch((err) => managerLog.warn(`could not record the Factorio version for ${id}`, { error: err }));
    await this.resumeAfterCrash(id);
    const kept = await this.backupBeforeUpdate(id);
    const older = await this.startFromOlderWorld(id, kept);
    let warning = await this.backupBeforeMissingMods(id);
    if (older) warning = { at: new Date().toISOString(), missing: warning?.missing ?? [], backup: warning?.backup ?? null, olderWorld: older };
    this.templates?.useNewest(id);
    const row = this.get(id);
    await logStage(managerLog, row.id, 'server start', () => this.bootServer(row));
    if (!warning) return;
    this.repo.update(id, { world_warning_json: JSON.stringify(warning) } as never);
    if (warning.missing.length) {
      addRestartEvent(this.db, id, 'warning', msg(warning.backup ? 'history.started_missing_mods_kept' : 'history.started_missing_mods', { mods: warning.missing, kept: warning.backup }), new Date(warning.at));
    }
  }

  /**
   * A server that crashed (or was killed) never wrote its world, so the world file is as of the
   * last graceful stop. If the run being played has a newer autosave, start from that instead
   * and say so. Only after a crash: a clean stop writes the world after its last autosave.
   */
  private async resumeAfterCrash(id: string): Promise<void> {
    const state = await this.docker.status(id).catch(() => null);
    if (!state?.exists || state.running || !(state.oomKilled || (state.exitCode ?? 0) !== 0)) return;
    const world = serverFiles.savePath(id, this.get(id).save_name);
    const stat = fs.statSync(world, { throwIfNoEntry: false });
    if (!stat) return;
    const latest = this.saveHistory.latestInCurrentRun(id, this.historyKeep(id));
    if (!latest?.file || latest.at <= stat.mtimeMs + 1000) return;
    const staging = world + '.resuming';
    fs.copyFileSync(latest.file, staging);
    fs.renameSync(staging, world);
    this.event(id, 'restore', msg('history.resumed_after_crash'));
  }

  /**
   * The world was saved in a newer Factorio than the server is about to run (its template went
   * back a version), so Factorio couldn't open it. Keep it as a save, and put in its place the
   * newest save of the same timeline that can be opened, as a restore does. Without one, the
   * server isn't started. Gives what it did, for the server's warning.
   */
  private async startFromOlderWorld(id: string, kept: string | null): Promise<WorldWarning['olderWorld'] | null> {
    const runs = this.templates?.nextVersion(id) ?? null;
    const world = this.worldFile(this.get(id));
    const saved = world && savedIn(world.file);
    if (!world || !tooNew(saved, runs)) return null;
    // Only this world's own timeline: an upload or another world is never started in its place.
    const view = this.saveHistory.view(id, this.historyKeep(id));
    const treeRuns = new Set(view.runs.filter((r) => r.treeId === view.currentTree).map((r) => r.id));
    const points = savePoints(this.db, id);
    const options: SaveOption[] = [
      ...serverFiles.listSaves(id).filter((s) => s.name !== world.name && points.get(s.name)?.tree === view.currentTree).map((s) => ({
        file: serverFiles.savePath(id, s.name), label: t('saves.label.save_quoted', { name: s.name }), at: Date.parse(points.get(s.name)?.at ?? s.modifiedAt), serial: null,
      })),
      ...view.checkpoints.filter((c) => c.available && treeRuns.has(c.runId)).map((c) => ({
        file: this.saveHistory.pathFor(id, c.serial), label: t('saves.label.autosave', { serial: c.serial }), at: Date.parse(c.createdAt), serial: c.serial,
      })),
    ];
    const pick = newestFitting(options, runs!);
    if (!pick) {
      throw new ConflictError(
        t('servers.errors.no_older_world', { runs, saved }),
      );
    }
    this.saveHistory.sync(id, this.historyKeep(id), { deferPruning: true });
    const copy = kept ?? this.keepWorldAs(id, world.file, 'too-new');
    const leaving = this.saveHistory.currentRun(id);
    const staging = world.file + '.older';
    fs.copyFileSync(pick.file, staging);
    fs.renameSync(staging, world.file);
    this.saveHistory.recordPointRestore(id, {
      tree: view.currentTree, source: `${pick.label[0].toUpperCase()}${pick.label.slice(1)}`, after: pick.serial,
      hold: this.saveHistory.runAutosaves(id, leaving.id), note: t('saves.older_world_note', { runs, saved }),
    }, this.historyKeep(id));
    this.repo.update(id, { generate_new_save: 0 } as never);
    const text = msg('history.started_older_world', { runs, saved, started: pick.label, version: pick.version, kept: copy });
    this.event(id, 'restore', text);
    addRestartEvent(this.db, id, 'warning', text);
    return { saved: saved!, runs: runs!, started: pick.label, kept: copy };
  }

  /**
   * Keep the world (or another file) as an Automatic save in the branch being played, such as
   * before a Factorio version change. Gives its name.
   */
  private keepWorldAs(id: string, file: string, kind: 'before-update' | 'too-new' | 'missing-mods'): string {
    const day = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, (c) => (c === ':' ? '' : '-'));
    const name = this.freeName(id, `${kind}-${day}`);
    fs.copyFileSync(file, serverFiles.savePath(id, name), fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
    recordPoint(this.db, id, name, { kind, ...this.provenance(id), stamp: fileStamp(serverFiles.savePath(id, name)) });
    return name;
  }

  private async bootServer(row: ServerRow): Promise<void> {
    const id = row.id;
    await logStage(managerLog, id, 'start network', () => this.docker.ensureNetwork());
    // The recorded save can go missing (deleted by hand, or a wizard step that pinned
    // generate_new_save=0 before the upload landed). Without this, the container starts
    // looking for a file that isn't there and dies with a raw Factorio-image error instead of
    // a clear one. Fall back to the newest save on disk: autosaves land in the same directory,
    // so this is usually the last autosave.
    if (row.generate_new_save === 0 && !serverFiles.saveExists(id, row.save_name)) {
      const fallback = serverFiles.latestSaveName(id);
      if (!fallback) {
        throw new ValidationError(
          t('saves.errors.no_save_to_start', { name: row.save_name }),
        );
      }
      managerLog.warn(`${id}: save "${row.save_name}" missing; falling back to latest save "${fallback}"`);
      this.repo.update(id, { save_name: fallback } as never);
    }
    // Saves added by hand while it was stopped get names FSM can use, and a timeline, before anything reads them.
    this.fixSaveNames(id);
    this.adoptLooseSaves(id);
    // The world file is never a restore point: a label on it moves to a copy, so the save it
    // came from is never written over by Factorio's shutdown save.
    this.freeWorldFile(id, this.get(id).save_name);
    await logStage(managerLog, id, 'start preparation', async () => {
      const profile = await this.imageProfiles.forServer(row);
      await this.prepareServer(row, profile);
    });
    const containerId = await logStage(managerLog, id, 'start container', () => this.startWithFreePorts(id));
    this.finishStart(id, containerId, true);
    this.onStarted(id);
  }

  private async prepareServer(row: ServerRow, profile: ImageProfile): Promise<void> {
    const id = row.id;
    // Recreate the container each start so it always reflects current config
    // (env vars, ports). Data lives in the bind mount, so this is cheap.
    serverFiles.writeServerSettings(row, inheritedSettings(this.db, row), getFactorioAccount(this.db));
    // Enforce the game mode's bundled-mod enablement in the mod list, preserving any
    // other mods. Modded leaves the mod list to the applied modpack.
    await this.applyGameModeMods(row, profile);
    // Fetch anything enabled but not on disk. A mod list is written before its
    // downloads run, so a failure part-way leaves mods enabled with no zips —
    // recoverable only by re-saving the list by hand. Healing here makes the
    // download happen when it is actually needed.
    const pack = serverFiles.linkedPack(id);
    if (pack) {
      // A server still on an older version already has its files.
      const current = serverFiles.packFolder(pack) === (serverFiles.serverFolder(id) ?? pack);
      if (current) await this.packMods?.ensure(pack);
      serverFiles.writeFallbackList(id);
    }
    const failed = pack ? [] : await this.mods.downloadMissing(row);
    if (failed.length > 0) {
      throw new ValidationError(
        t('servers.errors.mods_download', { count: failed.length }) + '\n' +
          failed.map((f) => `  • ${f.name}: ${f.error}`).join('\n'),
      );
    }
    // Refuse a mod set the game will reject. Without this the container exits(1)
    // ~7ms in and `unless-stopped` restarts it forever, with the only explanation
    // buried in the container log — and on a server with no save yet the failure
    // happens during `--create`, so no map is ever generated.
    const problems = validateModSet(serverFiles.readModList(id), this.mods.installedMods(id), profile);
    if (problems.length > 0) throw new ValidationError(describeProblems(problems));
    // Map-gen settings written to config/ when the image will make a new world
    // (GENERATE_NEW_SAVE=true and no save yet), so its `--create` honours them; also heals
    // any stale incomplete map-settings.json left by an earlier build.
    const makesWorld = row.generate_new_save === 1 && !serverFiles.saveExists(id, row.save_name);
    serverFiles.writeMapGenSettings(row, await this.fullMapSettings(row), makesWorld ? await this.newWorldMapGen(row, this.newWorldPack(id)) : null);
    // The image reads its RCON password from config/rconpw (ignoring the env var),
    // so write our stored password there so the manager can authenticate.
    serverFiles.writeRconPassword(id, row.rcon_password);
    // Effective whitelist / admin list = global ∪ per-server. Written each start.
    serverFiles.writeWhitelist(id, this.effectiveWhitelist(id));
    serverFiles.writeAdminlist(id, this.effectiveAdminlist(id));
    await this.placeBans(id);
    const follows = row.modpack_mounted === 1;
    this.starting.set(id, {
      at: new Date().toISOString(),
      template: follows ? (row.applied_modpack_id ?? null) : null,
      folder: follows ? (row.mods_folder ?? row.applied_modpack_id ?? null) : null,
      tag: row.factorio_tag ?? '',
      config: follows ? (row.template_config_json ?? null) : null,
      parts: this.startParts(row, follows ? (row.template_config_json ?? null) : null),
      repo: imageRepo(this.db),
    });
  }

  private finishStart(id: string, containerId: string, running: boolean): void {
    this.db.transaction(() => {
      kvSet(this.db, 'active-save:' + id, this.get(id).save_name);
      this.db.prepare('DELETE FROM kv WHERE key = ?').run('replaced-active:' + id);
      this.repo.setStatus(id, running ? 'running' : 'stopped', containerId);
      this.repo.setDesiredState(id, 'running');
      const applied = this.starting.get(id);
      if (applied) {
        this.repo.update(id, { applied_json: JSON.stringify(applied) } as never);
        this.db.prepare('DELETE FROM server_restarts WHERE server_id = ?').run(id);
      }
      this.starting.delete(id);
    })();
  }

  /**
   * Create and start the container, moving off any port the host refuses.
   *
   * The allocator's table only records what this manager handed out. A Factorio
   * server someone runs outside the tool — another container, or a native process
   * — holds a real port that we would otherwise assign and only discover at start,
   * as `Bind for 0.0.0.0:34197 failed: port is already allocated`. Nothing short of
   * binding can tell us: the manager sits in its own network namespace, so probing
   * from here answers a different question.
   *
   * So the bind is the check. On a conflict the offending port is blocked, a
   * replacement claimed, and the attempt repeated — carrying the new game port into
   * DNS, since the SRV record advertises it.
   *
   * The scan excludes this server's own container: on a restart it's still running
   * at this point (removed further down, in this same loop), so without the
   * exclusion its own ports would look "taken" and get moved on every restart.
   */
  private async startWithFreePorts(id: string): Promise<string> {
    const blocked = new Set(await this.docker.hostPortsInUse(id));
    for (let attempt = 1; ; attempt++) {
      let row = this.get(id);
      // Ports another container already publishes are known-bad before we try.
      for (const [kind, port] of [
        ['game', row.game_port],
        ['rcon', row.rcon_port],
      ] as const) {
        if (blocked.has(port)) await this.movePort(row, kind, blocked);
      }
      row = this.get(id);
      // An archive-copy failure must surface while the outgoing game can still run.
      this.saveHistory.sync(id, this.historyKeep(id));
      // Removing a running container kills Factorio, and the world file only gets its
      // progress when Factorio stops gracefully. Without this a restart came back on the
      // world as it was at the last Stop.
      await this.stopGracefully(id);
      await this.docker.remove(id);
      this.repo.setStatus(id, 'stopped');
      // The shutdown's last autosave belongs to the run being left.
      this.saveHistory.sync(id, this.historyKeep(id));
      const containerId = await this.docker.createContainer(row, serverFiles.hostDir(id));
      try {
        await this.docker.start(id);
        return containerId;
      } catch (err) {
        const conflicts = conflictingHostPorts(err);
        if (conflicts.length === 0) throw err;
        if (attempt >= MAX_PORT_ATTEMPTS) throw err;
        for (const port of conflicts) blocked.add(port);
        managerLog.warn(
          `${id}: host port(s) ${conflicts.join(', ')} taken by something else; reallocating`,
        );
      }
    }
  }

  /**
   * Move one of a server's ports out of the way and keep everything that quotes it
   * in step. Returns the new port.
   */
  private async movePort(
    row: ServerRow,
    kind: 'game' | 'rcon',
    blocked: ReadonlySet<number>,
  ): Promise<number> {
    const port = this.allocator.reallocate(row.id, kind, blocked);
    this.repo.update(row.id, { [kind === 'game' ? 'game_port' : 'rcon_port']: port } as never);
    if (kind === 'game') {
      // The SRV record advertises the port, so a silent change would leave every
      // player connecting by hostname pointed at a port nothing listens on.
      try {
        await this.dns.updateServerSrv(this.get(row.id));
      } catch (err) {
        managerLog.warn(`${row.id}: SRV update after port change failed`, { error: err });
      }
    }
    return port;
  }

  /**
   * Create a new named save offline (server must be stopped). Runs the Factorio
   * binary once in a throwaway container with `--create`. Throws with the job's
   * log tail if generation fails.
   */
  async createSave(id: string, saveName: string): Promise<{ name: string }> {
    return this.withLifecycle(id, async () => {
      const out = await this.generateSave(id, persistentSaveName(saveName));
      this.event(id, 'save', msg('history.made_save', { name: out.name }));
      return out;
    });
  }


  private async generateSave(id: string, name: string): Promise<{ name: string }> {
    const row = this.get(id);
    const cs = await this.docker.status(id);
    if (cs.running) {
      throw new ValidationError(t('saves.errors.stop_first'));
    }
    if (serverFiles.saveExists(id, name)) {
      throw new ValidationError(t('saves.errors.exists', { name }));
    }
    serverFiles.ensureDirs(id);
    // The one-shot overrides the entrypoint and invokes the binary directly, so the
    // image's own map-gen handling (incl. copying example configs) doesn't run. Write
    // our map-gen file and pass it explicitly. We don't pass --map-settings unless one
    // was imported: omitting it uses Factorio's built-in, version-correct defaults (a
    // hand-written file risks the strict-schema crash).
    serverFiles.writeMapGenSettings(row, await this.fullMapSettings(row), await this.newWorldMapGen(row, this.newWorldPack(id)));
    // With the server's mods: with none named, Factorio makes a world with every expansion it ships.
    const args = ['--create', `/factorio/saves/${name}.zip`, '--map-gen-settings', '/factorio/config/map-gen-settings.json', '--mod-directory', '/factorio/mods'];
    if (row.map_settings_json) {
      args.push('--map-settings', '/factorio/config/map-settings.json');
    }
    const { exitCode, logs } = await this.docker.runOneShot(row, serverFiles.hostDir(id), args, 120_000, {
      what: t('containers.making_save'), why: row.name, loses: t('containers.making_save_loses'),
    });
    if (exitCode !== 0 || !serverFiles.saveExists(id, name)) {
      throw new DockerError(t('saves.errors.generate_failed', { code: exitCode, logs: logs.slice(-500) }));
    }
    this.forgetWorkingSave(id, name);
    recordSaveOrigin(this.db, id, name, 'manual');
    return { name };
  }


  /* ------------------------------------------------------------------ *
   * Restore points
   *
   * The server plays one world file (its save_name). Everything else it can go back to is a
   * restore point: an archived autosave, a save FSM keeps (Save now, uploads, starting worlds,
   * the "Before restore" copies, old backups). A restore copies the point over the world
   * file and starts the server on it; nothing ever plays a point directly, so no point is ever
   * changed by playing it.
   * ------------------------------------------------------------------ */

  /** Where a new point FSM makes comes from: the tree and run being played, and its newest autosave. */
  private provenance(id: string): { tree: number; run: number; after: number | null } {
    const run = this.saveHistory.currentRun(id);
    return { tree: this.saveHistory.currentTree(id), run: run.id, after: this.saveHistory.latestSerial(id, run.id) ?? run.sourceSerial };
  }

  /** What a restore point is: its file, how History names it, and where it sits in the trees. */
  private pointInfo(id: string, ref: PointRef): {
    file: string; label: Message; source: string; tree: number | null; run: number | null; after: number | null; save?: string;
  } {
    if ('serial' in ref) {
      const c = this.saveHistory.checkpoint(id, ref.serial);
      return { file: this.saveHistory.pathFor(id, ref.serial), label: msg('saves.label.autosave', { serial: ref.serial }), source: t('saves.source.autosave', { serial: ref.serial }), tree: c.treeId, run: c.runId, after: ref.serial };
    }
    const name = sanitizeName(ref.save);
    const file = serverFiles.savePath(id, name);
    if (!fs.existsSync(file)) throw new NotFoundError(msg('things.save', { name }));
    if (name === this.get(id).save_name) throw new ValidationError(t('saves.errors.is_world', { name }));
    const point = savePoints(this.db, id).get(name);
    const tree = point?.tree != null && this.saveHistory.trees(id).some((t) => t.id === point.tree) ? point.tree : null;
    return { file, label: msg('saves.label.save', { name }), source: t('saves.source.save', { name }), tree, run: tree === null ? null : point?.run ?? null, after: tree === null ? null : point?.after ?? null, save: name };
  }

  /** Why a point can't be restored on this server now, or null. */
  restoreProblem(id: string, file: string): string | null {
    const runs = exactVersion(this.get(id).factorio_tag) ?? this.templates?.nextVersion(id) ?? null;
    const saved = savedIn(file);
    if (tooNew(saved, runs)) return t('saves.too_new', { saved, runs });
    return null;
  }

  /**
   * The world file is never a restore point: a label on it (a world played directly before
   * restore points, or a save picked as the world by hand) moves to a copy, so restoring over
   * the world never loses that point.
   */
  private freeWorldFile(id: string, world: string): void {
    const point = savePoints(this.db, id).get(world);
    if (!point || !serverFiles.saveExists(id, world)) return;
    let name = `${world}-point`;
    for (let n = 2; serverFiles.saveExists(id, name); n++) name = `${world}-point-${n}`;
    fs.copyFileSync(serverFiles.savePath(id, world), serverFiles.savePath(id, name), fs.constants.COPYFILE_EXCL);
    renamePoint(this.db, id, world, name);
    this.forgetWorkingSave(id, world);
  }

  /** A save name not taken yet, from a base such as "before-restore-2026-12-07-1940". */
  private freeName(id: string, base: string): string {
    let name = base;
    for (let n = 2; serverFiles.saveExists(id, name); n++) name = `${base}-${n}`;
    return name;
  }

  /**
   * Keep the world being left as a point ("Before restore" or "Before new world"). Skipped when
   * nothing has been played since the last restore: the world is then still that restore's
   * point, and the copy kept before it still stands. Gives the point's name.
   */
  private keepLeavingWorld(id: string, kind: 'before-restore' | 'before-new-world'): string | null {
    const world = this.get(id).save_name;
    const file = serverFiles.savePath(id, world);
    if (!fs.existsSync(file)) return null;
    const unchanged = kvGet(this.db, RESTORE_STAMP + id) === worldMark(file);
    const previous = kvGet(this.db, RESTORE_UNDO + id);
    if (unchanged && previous && serverFiles.saveExists(id, previous)) return previous;
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, (c) => (c === 'T' ? '-' : c === ':' ? '' : '-'));
    const name = this.freeName(id, `${kind}-${stamp}`);
    fs.copyFileSync(file, serverFiles.savePath(id, name), fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
    recordPoint(this.db, id, name, { kind, ...this.provenance(id), stamp: fileStamp(serverFiles.savePath(id, name)) });
    return name;
  }

  /**
   * Restore a point: stop the server gracefully, keep the world it leaves, put the point in
   * place of the world file in one step, record the run (and the fork it leaves), and start.
   *
   * Runs follow provenance, never file times: a point from the run being played starts a run
   * after it, keeping that run's later autosaves as a fork; a point from another run of the
   * same tree starts a run under it, keeping the whole run left; a point in another tree
   * switches to that tree. A save with no tree (added by hand) starts a tree of its own.
   */
  async restorePoint(id: string, ref: PointRef, opts: { expected?: { tree: number; run: number }; kind?: 'before-restore' | 'before-new-world'; reason?: string } = {}): Promise<RestoreResult> {
    return this.withLifecycle(id, () => this.restorePointLocked(id, ref, opts));
  }

  /** `reason` says why, in the new run's note and History. */
  private async restorePointLocked(id: string, ref: PointRef, opts: { expected?: { tree: number; run: number }; kind?: 'before-restore' | 'before-new-world'; what?: Message; reason?: string } = {}): Promise<RestoreResult> {
    const info = this.pointInfo(id, ref);
    if (opts.expected) {
      const run = this.saveHistory.currentRun(id);
      if (opts.expected.tree !== this.saveHistory.currentTree(id) || opts.expected.run !== run.id) {
        throw new AppError(t('saves.errors.changed_since'), 409, 'HISTORY_CHANGED');
      }
    }
    const problem = this.restoreProblem(id, info.file);
    if (problem) throw new ConflictError(t('saves.errors.cant_restore', { problem }));
    const reason = opts.reason?.trim() ?? '';
    const what = reason ? msg('history.what_because', { what: opts.what ?? info.label, reason }) : opts.what ?? info.label;
    return this.restoring(id, what, async () => {
      const wasRunning = (await this.docker.status(id).catch(() => null))?.running ?? false;
      await this.stopGracefully(id);
      if (wasRunning) this.repo.setStatus(id, 'stopped');
      // The shutdown's last autosave belongs to the run being left.
      this.saveHistory.sync(id, this.historyKeep(id), { deferPruning: true });
      const world = this.get(id).save_name;
      this.freeWorldFile(id, world);
      const kept = this.keepLeavingWorld(id, opts.kind ?? 'before-restore');

      const leaving = this.saveHistory.currentRun(id);
      const currentTree = this.saveHistory.currentTree(id);
      let tree = info.tree;
      if (tree === null && info.save) {
        tree = this.saveHistory.createTree(id, info.save, 'imported');
        recordPoint(this.db, id, info.save, { ...(savePoints(this.db, id).get(info.save) ?? { kind: 'saved' }), tree, run: null, after: null });
      }
      tree ??= currentTree;
      const hold = tree === currentTree && info.run === leaving.id
        ? this.saveHistory.runAutosaves(id, leaving.id, info.after)
        : this.saveHistory.runAutosaves(id, leaving.id);

      // Copy beside the world, then rename over it: the world file is never half-written.
      // The intent says what to record if FSM stops between the rename and the record.
      const staging = path.join(serverFiles.savesDir(id), `.restoring-${randomUUID().slice(0, 8)}.zip`);
      fs.copyFileSync(info.file, staging);
      const intent: RestoreIntent = { tree, source: info.source, after: info.after, hold, stamp: fileStamp(staging)!, kept, note: reason };
      setKvJson(this.db, RESTORE_INTENT + id, intent);
      try {
        fs.renameSync(staging, serverFiles.savePath(id, world));
      } catch (err) {
        fs.rmSync(staging, { force: true });
        this.db.prepare('DELETE FROM kv WHERE key = ?').run(RESTORE_INTENT + id);
        throw err;
      }
      this.finishRestoreRecord(id, intent);

      await this.startServer(id);
      try {
        await this.waitForRestore(id);
      } catch (err) {
        if (err instanceof RestoreLoadFailed && kept) {
          throw new AppError(t('saves.errors.restore_failed_undo', { error: err.message, kept }), 409, 'RESTORE_FAILED');
        }
        throw err;
      }
      return { kept, run: this.saveHistory.currentRun(id).id };
    });
  }

  /** Record a restore whose file is in place: the run, its fork, and what Undo goes back to. */
  private finishRestoreRecord(id: string, intent: RestoreIntent): void {
    this.db.transaction(() => {
      this.saveHistory.recordPointRestore(id, { tree: intent.tree, source: intent.source, after: intent.after, hold: intent.hold, note: intent.note ?? '' }, this.historyKeep(id));
      this.repo.update(id, { generate_new_save: 0 } as never);
      kvSet(this.db, RESTORE_STAMP + id, worldMark(serverFiles.savePath(id, this.get(id).save_name)) ?? intent.stamp);
      if (intent.kept) kvSet(this.db, RESTORE_UNDO + id, intent.kept);
      else this.db.prepare('DELETE FROM kv WHERE key = ?').run(RESTORE_UNDO + id);
      // The world is now a copy of a point, so it's no longer a starting world still to be kept.
      this.db.prepare('DELETE FROM kv WHERE key = ?').run(STARTING_WORLD + id);
      this.db.prepare('DELETE FROM kv WHERE key = ?').run(RESTORE_INTENT + id);
    })();
  }

  /**
   * After FSM stopped in the middle of a restore: if the point reached the world file, record
   * the restore; if not, forget it. Either way the world file is whole.
   */
  recoverRestores(): void {
    for (const { key } of this.db.prepare<{ key: string }>("SELECT key FROM kv WHERE key LIKE 'restore-intent:%'").all()) {
      const id = key.slice(RESTORE_INTENT.length);
      try {
        const intent = kvJson<RestoreIntent | null>(this.db, key, null);
        const row = this.repo.getById(id);
        if (!intent || !row) {
          this.db.prepare('DELETE FROM kv WHERE key = ?').run(key);
          continue;
        }
        if (fileStamp(serverFiles.savePath(id, row.save_name)) === intent.stamp) {
          this.finishRestoreRecord(id, intent);
          this.event(id, 'restore', msg('history.finished_restore_record', { source: intent.source }));
        } else {
          this.db.prepare('DELETE FROM kv WHERE key = ?').run(key);
        }
        for (const f of fs.readdirSync(serverFiles.savesDir(id)).filter((f) => f.startsWith('.restoring-'))) {
          fs.rmSync(path.join(serverFiles.savesDir(id), f), { force: true });
        }
      } catch (err) {
        managerLog.warn(`could not recover the restore of ${id}`, { error: err });
      }
    }
  }

  /**
   * Undo the last restore: put back the world it replaced. Only while nothing has been played
   * since, so Undo never throws away progress.
   */
  undoInfo(id: string): { point: string } | null {
    const point = kvGet(this.db, RESTORE_UNDO + id);
    const world = serverFiles.savePath(id, this.get(id).save_name);
    if (!point || !serverFiles.saveExists(id, point)) return null;
    // Only right after a restore: once the run it started has an autosave, the game has moved
    // on, and going back is an ordinary restore of the Before restore point.
    if (this.saveHistory.latestSerial(id, this.saveHistory.currentRun(id).id) !== null) return null;
    return kvGet(this.db, RESTORE_STAMP + id) === worldMark(world) ? { point } : null;
  }

  async undoRestore(id: string): Promise<RestoreResult> {
    return this.withLifecycle(id, async () => {
      const undo = this.undoInfo(id);
      if (!undo) throw new ConflictError(t('saves.errors.nothing_to_undo'));
      return this.restorePointLocked(id, { save: undo.point }, { what: msg('saves.label.before_last_restore', { name: undo.point }) });
    });
  }

  /**
   * An upload is a restore point in a tree of its own. With `switchTo`, the server switches to
   * it straight away (a restore); otherwise it waits in Saves.
   */
  async uploadPoint(id: string, requested: string, bytes: Buffer, switchTo: boolean, reason?: string): Promise<{ name: string; tree: number }> {
    return this.withLifecycle(id, async () => {
      requireSave(openSaveBuffer(bytes));
      const name = persistentSaveName(requested);
      if (serverFiles.saveExists(id, name)) throw new ValidationError(t('saves.errors.exists_upload', { name }));
      serverFiles.writeSave(id, name, bytes);
      const tree = this.saveHistory.createTree(id, name, 'uploaded');
      recordPoint(this.db, id, name, { kind: 'uploaded', tree, run: null, after: null, stamp: fileStamp(serverFiles.savePath(id, name)) });
      this.event(id, 'save', msg('history.uploaded', { name }));
      if (switchTo) await this.restorePointLocked(id, { save: name }, { reason });
      return { name, tree };
    });
  }

  /**
   * Make a new world from the server's map settings and play it, in a tree of its own. The
   * world it leaves is kept as "Before new world"; the new map, unplayed, is the new tree's
   * starting point.
   */
  async newWorldTree(id: string, requested: string): Promise<{ name: string; tree: number }> {
    return this.withLifecycle(id, async () => {
      const name = persistentSaveName(requested);
      if (serverFiles.saveExists(id, name)) throw new ValidationError(t('saves.errors.exists', { name }));
      const wasRunning = (await this.docker.status(id).catch(() => null))?.running ?? false;
      await this.stopGracefully(id);
      if (wasRunning) this.repo.setStatus(id, 'stopped');
      await this.generateSave(id, name);
      const tree = this.saveHistory.createTree(id, name, 'new-world');
      recordPoint(this.db, id, name, { kind: 'starting', tree, run: null, after: null, stamp: fileStamp(serverFiles.savePath(id, name)) });
      this.event(id, 'save', msg('history.made_world', { name }));
      await this.restorePointLocked(id, { save: name }, { kind: 'before-new-world', what: msg('saves.label.new_world', { name }) });
      return { name, tree };
    });
  }

  /** Pin an autosave so it never ages out (or unpin it). */
  pinAutosave(id: string, serial: number, pinned: boolean): void {
    this.requireIdle(id);
    this.saveHistory.setPinned(id, serial, pinned, this.historyKeep(id));
    this.event(id, 'save', msg(pinned ? 'history.pinned' : 'history.unpinned', { serial }));
  }

  /**
   * Saves with no timeline become timelines of their own, like uploads: a save added to the
   * folder by hand, and the old backups, which move from backups/ into saves/. So every save
   * belongs to a timeline. Skipped for the world being played.
   */
  adoptLooseSaves(id: string): void {
    const row = this.get(id);
    this.forgetUnfinishedSaves(id);
    const points = savePoints(this.db, id);
    const adopt = (name: string, kind: PointKind, at: string) => {
      const tree = this.saveHistory.createTree(id, name, 'imported');
      recordPoint(this.db, id, name, { kind, tree, run: null, after: null, at, stamp: fileStamp(serverFiles.savePath(id, name)) });
    };
    for (const f of serverFiles.listSaves(id)) {
      if (f.name === row.save_name || AUTOSAVE_SLOT.test(f.name) || points.has(f.name)) continue;
      adopt(f.name, 'added-by-hand', f.modifiedAt);
    }
    for (const b of serverFiles.listBackups(id)) {
      const name = this.freeName(id, sanitizeName(b.name) || 'backup');
      fs.renameSync(serverFiles.backupPath(id, b.name), serverFiles.savePath(id, name));
      adopt(name, b.kind === 'auto' ? 'old-scheduled' : 'backup', b.createdAt);
    }
  }

  /**
   * FSM once took a save Factorio was still writing (`_autosave3.tmp`) for one added by hand and
   * gave it a timeline. Remove those: the file is gone and nothing was ever played from it.
   */
  private forgetUnfinishedSaves(id: string): void {
    const points = savePoints(this.db, id);
    for (const [name, p] of points) {
      if (p.kind !== 'added-by-hand' || !isUnfinishedSave(`${name}.zip`) || serverFiles.saveExists(id, name)) continue;
      forgetPoint(this.db, id, name);
      const tree = p.tree;
      if (tree === null || tree === this.saveHistory.currentTree(id) || this.saveHistory.treeRuns(id, tree).length) continue;
      if ([...points].some(([other, o]) => other !== name && o.tree === tree)) continue;
      if (this.saveHistory.trees(id).some((t) => t.id === tree)) this.saveHistory.deleteTree(id, tree);
    }
  }

  /** What deleting a branch (a run and every run restored from it) would delete. */
  branchSummary(id: string, runId: number): DeleteSummary {
    const runs = this.saveHistory.branch(id, runId);
    return this.deleteSummary(id, runs, (p) => p.run !== null && runs.includes(p.run));
  }

  /** What deleting a tree would delete. */
  treeSummary(id: string, tree: number): DeleteSummary {
    const runs = this.saveHistory.treeRuns(id, tree);
    return this.deleteSummary(id, runs, (p) => p.tree === tree);
  }

  private deleteSummary(id: string, runs: number[], owns: (p: Point) => boolean): DeleteSummary {
    const autosaves = this.saveHistory.branchAutosaves(id, runs);
    const world = this.get(id).save_name;
    const points = [...savePoints(this.db, id)].filter(([name, p]) => owns(p) && name !== world && serverFiles.saveExists(id, name)).map(([name]) => name);
    const bytes = autosaves.reduce((n, a) => n + a.bytes, 0) +
      points.reduce((n, name) => n + (fs.statSync(serverFiles.savePath(id, name), { throwIfNoEntry: false })?.size ?? 0), 0);
    return { runs: runs.length, autosaves: autosaves.length, points, bytes };
  }

  /**
   * Keep only the branch being played: what pruning the current world down to the line from its
   * start to now would delete. Every run off that line goes, and on it, each earlier run's
   * autosaves and points from after the autosave the next run went back to. Null when there's
   * nothing to prune. `plan` names exactly what it would do, so a confirm can check it still holds.
   */
  pruneSummary(id: string): (DeleteSummary & { merges: number; plan: string; autosaveSerials: number[]; offPath: number[] }) | null {
    const tree = this.saveHistory.currentTree(id);
    const path = this.saveHistory.pathToCurrent(id);
    const onPath = new Set(path.map((p) => p.run));
    const offPath = this.saveHistory.treeRuns(id, tree).filter((r) => !onPath.has(r));
    const future = path.filter((p) => p.cut !== null).flatMap((p) => this.saveHistory.runAutosaves(id, p.run, p.cut));
    const offAutosaves = this.saveHistory.branchAutosaves(id, offPath).map((a) => a.serial);
    const autosaveSerials = [...new Set([...future, ...offAutosaves])];
    const cutOf = new Map(path.map((p) => [p.run, p.cut]));
    const world = this.get(id).save_name;
    const points = [...savePoints(this.db, id)].filter(([name, p]) => {
      if (name === world || p.tree !== tree || p.run === null || !serverFiles.saveExists(id, name)) return false;
      if (!onPath.has(p.run)) return true;
      const cut = cutOf.get(p.run);
      return cut !== null && cut !== undefined && (p.after ?? 0) > cut;
    }).map(([name]) => name);
    // A line of several branches is pruned too: it folds into one.
    if (!offPath.length && !autosaveSerials.length && !points.length && path.length < 2) return null;
    const size = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    const bytes = autosaveSerials.reduce((n, serial) => n + size(this.saveHistory.pathFor(id, serial)), 0) +
      points.reduce((n, name) => n + size(serverFiles.savePath(id, name)), 0);
    const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);
    const plan = createHash('sha256').update(JSON.stringify({
      tree, path: path.map((p) => [p.run, p.cut]), offPath: sorted(offPath), autosaves: sorted(autosaveSerials), points: [...points].sort(),
    })).digest('hex').slice(0, 16);
    return { runs: offPath.length, autosaves: autosaveSerials.length, points, bytes, merges: path.length - 1, plan, autosaveSerials, offPath };
  }

  /**
   * Prune the current world to the branch being played (see pruneSummary). `expected` is the
   * `plan` the confirm showed: when the saves have changed since, nothing is deleted (409).
   */
  async keepOnlyThisBranch(id: string, expected?: string): Promise<DeleteSummary & { merges: number; saved: string }> {
    return this.withLifecycle(id, async () => {
      const plan = this.pruneSummary(id);
      if (!plan) throw new ConflictError(t('saves.errors.nothing_to_prune'));
      if (expected !== undefined && expected !== plan.plan) throw new AppError(t('saves.errors.prune_changed'), 409, 'HISTORY_CHANGED');
      // This is where the player wants to be: keep the world as it is now (Factorio saves it if
      // running) as a save in the branch being kept, before anything is deleted.
      const day = new Date().toISOString().slice(0, 10);
      const { name: saved } = await this.captureLibrarySave(id, this.freeName(id, `kept-${day}`));
      return { ...this.pruneToBranch(id), saved };
    });
  }

  /** The pruning itself, under the lifecycle lock (see pruneSummary). */
  private pruneToBranch(id: string): DeleteSummary & { merges: number } {
    const plan = this.pruneSummary(id);
    if (!plan) throw new ConflictError(t('saves.errors.nothing_to_prune'));
    const { autosaveSerials, offPath, plan: _plan, ...summary } = plan;
    if (offPath.length) this.saveHistory.deleteRuns(id, offPath);
    this.saveHistory.deleteAutosaves(id, autosaveSerials.filter((serial) => {
      try {
        return !!this.saveHistory.checkpoint(id, serial);
      } catch {
        return false; // went with its run
      }
    }));
    for (const name of summary.points) this.deletePointFile(id, name);
    // What's left is one line: it becomes one branch, with the saves made along it. The
    // timeline is then that branch, so a name given to the branch becomes the timeline's.
    const folded = this.saveHistory.foldPathIntoCurrent(id);
    const kept = this.saveHistory.view(id, this.historyKeep(id), { deferPruning: true }).runs.find((r) => r.id === this.saveHistory.currentRun(id).id);
    if (kept?.name) {
      this.saveHistory.setTreeName(id, kept.treeId, kept.name);
      this.saveHistory.setRunName(id, kept.id, '');
    }
    if (folded.length) {
      const current = this.saveHistory.currentRun(id).id;
      for (const [name, point] of savePoints(this.db, id)) {
        if (point.run !== null && folded.includes(point.run)) recordPoint(this.db, id, name, { ...point, run: current });
      }
    }
    this.db.prepare('DELETE FROM kv WHERE key = ?').run(RESTORE_UNDO + id);
    this.event(id, 'save', msg(summary.merges ? 'history.kept_only_branch_merged' : 'history.kept_only_branch', {
      branches: msg('counts.other_branches', { count: summary.runs }), autosaves: msg('counts.autosaves', { count: summary.autosaves }),
      saves: msg('counts.saves', { count: summary.points.length }), merged: msg('counts.earlier_branches', { count: summary.merges }),
    }));
    return summary;
  }

  /** Delete a branch: its runs, the autosaves only it keeps, and the restore points made in it. */
  deleteBranch(id: string, runId: number): DeleteSummary {
    this.requireIdle(id);
    const summary = this.branchSummary(id, runId);
    this.saveHistory.deleteRuns(id, this.saveHistory.branch(id, runId));
    for (const name of summary.points) this.deletePointFile(id, name);
    this.event(id, 'save', msg('history.deleted_branch', {
      branches: msg('counts.branches', { count: summary.runs }), autosaves: msg('counts.autosaves', { count: summary.autosaves }), saves: msg('counts.saves', { count: summary.points.length }),
    }));
    return summary;
  }

  /** Delete a tree the server doesn't play, with everything in it. */
  deleteTree(id: string, tree: number): DeleteSummary {
    this.requireIdle(id);
    const name = this.saveHistory.trees(id).find((t) => t.id === tree)?.name;
    const summary = this.treeSummary(id, tree);
    this.saveHistory.deleteTree(id, tree);
    for (const point of summary.points) this.deletePointFile(id, point);
    this.event(id, 'save', msg('history.deleted_timeline', {
      name: name ?? String(tree), autosaves: msg('counts.autosaves', { count: summary.autosaves }), saves: msg('counts.saves', { count: summary.points.length }),
    }));
    return summary;
  }

  /**
   * A timeline as an export (see timelineBundle.ts): what to write in its manifest, and its files.
   * For the timeline being played, the world goes in as "Left off here" when the server is
   * stopped; while it runs Factorio may be writing it, so its newest autosave stands in for it.
   */
  async timelineExport(id: string, tree: number): Promise<{ filename: string; manifest: Manifest; files: { entry: string; file: string }[] }> {
    this.requireIdle(id);
    this.saveHistory.sync(id, this.historyKeep(id));
    const rows = this.saveHistory.treeRows(id, tree);
    const runIds = new Set(rows.runs.map((r) => r.id));
    const serials = new Set(rows.autosaves.map((a) => a.serial));
    const known = (run: number | null) => (run !== null && runIds.has(run) ? run : null);
    const knownSerial = (serial: number | null) => (serial !== null && serials.has(serial) ? serial : null);
    const files: { entry: string; file: string }[] = [];
    const autosaves = rows.autosaves.map((a) => {
      const entry = a.file ? `autosaves/${a.serial}.zip` : null;
      if (a.file && entry) files.push({ entry, file: a.file });
      return { key: a.serial, branch: a.runId, createdAt: a.createdAt, pinned: a.pinned, file: entry, ...(a.file ? describeSave(a.file) : { factorio: null, mods: null }) };
    });
    const saves: Manifest['saves'] = [];
    const addSave = (name: string, p: Pick<Point, 'kind' | 'run' | 'after' | 'note' | 'at'>) => {
      const file = serverFiles.savePath(id, name);
      const entry = `saves/${name}.zip`;
      files.push({ entry, file });
      saves.push({ name, kind: p.kind, branch: known(p.run), after: knownSerial(p.after), note: p.note, at: p.at, file: entry, ...describeSave(file) });
    };
    const current = tree === this.saveHistory.currentTree(id);
    const world = current ? this.worldFile(this.get(id)) : null;
    const points = savePoints(this.db, id);
    for (const [name, p] of points) {
      if (p.tree === tree && name !== world?.name && serverFiles.saveExists(id, name)) addSave(name, p);
    }
    if (world && !(await this.docker.status(id).catch(() => null))?.running) {
      const run = this.saveHistory.currentRun(id);
      addSave(world.name, {
        kind: 'before-restore', run: run.id, after: this.saveHistory.latestSerial(id, run.id) ?? run.sourceSerial,
        note: points.get(world.name)?.note ?? '', at: new Date().toISOString(),
      });
    }
    if (!files.length) throw new ConflictError(t('saves.errors.nothing_to_export'));
    const manifest: Manifest = {
      format: 'fsm-timeline', version: 1, exportedAt: new Date().toISOString(),
      timeline: { name: rows.tree.name, note: rows.tree.note },
      branches: rows.runs.map((r) => ({ key: r.id, name: r.name, note: r.note, startedAt: r.startedAt, source: r.source, from: knownSerial(r.sourceSerial) })),
      autosaves,
      // A hold can be on another timeline's autosave (the one a restore left); only this one's travel.
      holds: rows.holds.filter((h) => serials.has(h.serial)).map((h) => ({ autosave: h.serial, branch: h.runId })),
      saves,
    };
    return { filename: `${sanitizeName(rows.tree.name)}.fsm-timeline.zip`, manifest, files };
  }

  /**
   * Add a timeline from an export, beside the others; the server keeps playing what it plays.
   * Every file is checked first, and nothing stays when anything fails. Its autosaves age out
   * under this server's retention like any others; pinned ones stay.
   */
  async importTimeline(id: string, bundle: string): Promise<{ tree: number; name: string }> {
    return this.withLifecycle(id, async () => {
      const staging = path.join(serverFiles.localDir(id), `.import-${randomUUID()}`);
      try {
        const { manifest: m, files } = unpackBundle(bundle, staging);
        const keep = this.historyKeep(id);
        this.saveHistory.sync(id, keep, { deferPruning: true });
        const { tree, runs, serials } = this.saveHistory.importTree(id, {
          name: m.timeline.name, note: m.timeline.note,
          runs: m.branches.map((b) => ({ key: b.key, name: b.name, note: b.note, startedAt: b.startedAt, source: b.source, from: b.from })),
          autosaves: m.autosaves.map((a) => ({ key: a.key, run: a.branch, createdAt: a.createdAt, pinned: a.pinned, file: a.file ? files.get(a.file)! : null })),
          holds: m.holds.map((h) => ({ autosave: h.autosave, run: h.branch })),
        });
        const placed: string[] = [];
        try {
          fs.mkdirSync(serverFiles.savesDir(id), { recursive: true });
          for (const s of m.saves) {
            const name = this.freeName(id, importedSaveName(s.name));
            fs.renameSync(files.get(s.file)!, serverFiles.savePath(id, name));
            placed.push(name);
            recordPoint(this.db, id, name, {
              kind: (POINT_KINDS as readonly string[]).includes(s.kind) ? (s.kind as PointKind) : 'saved',
              tree, run: s.branch === null ? null : runs.get(s.branch)!, after: s.after === null ? null : serials.get(s.after)!,
              note: s.note, at: s.at, stamp: fileStamp(serverFiles.savePath(id, name)),
            });
          }
        } catch (err) {
          for (const name of placed) {
            this.deletePointFile(id, name);
            forgetPoint(this.db, id, name);
          }
          this.saveHistory.deleteTree(id, tree);
          throw err;
        }
        this.saveHistory.sync(id, keep);
        const kept = m.autosaves.filter((a) => a.file).length;
        this.event(id, 'save', msg('history.imported_timeline', {
          name: m.timeline.name, branches: msg('counts.branches', { count: m.branches.length }),
          autosaves: msg('counts.autosaves', { count: kept }), saves: msg('counts.saves', { count: m.saves.length }),
        }));
        return { tree, name: m.timeline.name };
      } finally {
        fs.rmSync(staging, { recursive: true, force: true });
      }
    });
  }

  private deletePointFile(id: string, name: string): void {
    serverFiles.deleteSave(id, name);
    recordSaveOrigin(this.db, id, name, null);
    this.forgetWorkingSave(id, name);
  }

  setPointNote(id: string, name: string, note: string): void {
    if (!savePoints(this.db, id).has(name)) {
      if (!serverFiles.saveExists(id, name)) throw new NotFoundError(msg('things.save', { name }));
      recordPoint(this.db, id, name, { kind: 'saved', tree: null, note, stamp: fileStamp(serverFiles.savePath(id, name)) });
      return;
    }
    notePoint(this.db, id, name, note);
  }

  setRun(id: string, runId: number, fields: { name?: string; note?: string }): void {
    if (fields.name !== undefined) this.saveHistory.setRunName(id, runId, fields.name.trim());
    if (fields.note !== undefined) this.saveHistory.setRunNote(id, runId, fields.note.trim());
  }

  /** Rename a save: its file and its label. Not the world being played, which Factorio writes to. */
  renameSave(id: string, from: string, requested: string): { name: string } {
    this.requireIdle(id);
    const to = persistentSaveName(requested);
    if (to === from) return { name: to };
    if (from === this.get(id).save_name) throw new ValidationError(t('saves.errors.world_keeps_name'));
    if (!serverFiles.saveExists(id, from)) throw new NotFoundError(msg('things.save', { name: from }));
    if (serverFiles.saveExists(id, to) || to === this.get(id).save_name) throw new ValidationError(t('saves.errors.exists', { name: to }));
    fs.renameSync(serverFiles.savePath(id, from), serverFiles.savePath(id, to));
    renameSaveOrigin(this.db, id, from, to);
    if (kvGet(this.db, RESTORE_UNDO + id) === from) kvSet(this.db, RESTORE_UNDO + id, to);
    this.event(id, 'save', msg('history.renamed_save', { from, to }));
    return { name: to };
  }

  setTree(id: string, tree: number, fields: { name?: string; note?: string }): void {
    if (fields.name !== undefined) this.saveHistory.setTreeName(id, tree, fields.name);
    if (fields.note !== undefined) this.saveHistory.setTreeNote(id, tree, fields.note);
  }

  /**
   * Everything the Saves tab shows: the current world, the trees with their runs and archived
   * autosaves, the restore points, what Undo would put back, and disk use. Every
   * file says which Factorio saved it, its in-game time, and why it can't be restored, if so.
   */
  restorePointsView(id: string): RestorePointsView {
    this.requireIdle(id);
    const row = this.get(id);
    const view = this.saveHistory.view(id, this.historyKeep(id));
    const points = savePoints(this.db, id);
    const template = row.modpack_mounted === 1 ? row.applied_modpack_id : null;
    const describe = (file: string): FileFacts => {
      const save = openSave(file);
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      return {
        sizeBytes: stat?.size ?? 0,
        modifiedAt: stat ? stat.mtime.toISOString() : null,
        version: save.version,
        ticks: save.ticks,
        mods: save.header ? portalModsFor(save.header).length : null,
        missingMods: template && save.header ? this.missingMods(file, template) : [],
        problem: this.restoreProblem(id, file),
      };
    };
    const worldFile = serverFiles.savePath(id, row.save_name);
    return {
      keep: view.keep,
      currentTree: view.currentTree,
      currentRun: this.saveHistory.currentRun(id).id,
      world: fs.existsSync(worldFile) ? { name: row.save_name, ...describe(worldFile) } : null,
      trees: view.trees,
      runs: view.runs,
      autosaves: view.checkpoints.map((c) => ({
        serial: c.serial, runId: c.runId, createdAt: c.createdAt, available: c.available, holds: c.holds, pinned: c.pinned,
        ...(c.available ? describe(this.saveHistory.pathFor(id, c.serial)) : null),
      })),
      // Factorio's own autosave slots show as the archived autosaves they become, in the tree.
      points: serverFiles.listSaves(id).filter((f) => f.name !== row.save_name && !AUTOSAVE_SLOT.test(f.name)).map((f) => {
        const p = points.get(f.name);
        return {
          name: f.name, kind: p?.kind ?? 'added-by-hand', tree: p?.tree ?? null, run: p?.run ?? null, after: p?.after ?? null,
          note: p?.note ?? '', at: p?.at ?? f.modifiedAt, ...describe(serverFiles.savePath(id, f.name)),
        };
      }),
      undo: this.undoInfo(id),
      prune: (({ autosaveSerials: _a, offPath: _o, ...rest }) => rest)(this.pruneSummary(id) ?? { autosaveSerials: [], offPath: [], runs: 0, autosaves: 0, points: [], bytes: 0, merges: 0, plan: '' }),
      diskBytes: serverFiles.diskUsage(id),
    };
  }

  /**
   * Decode a Factorio map exchange string into JSON using Factorio's own parser
   * (`helpers.parse_map_exchange_string`) in a throwaway scenario one-shot — mounts
   * the server's mods so their controls resolve. Returns the map-gen + map settings.
   */
  async importExchangeString(
    id: string,
    exchangeString: string,
  ): Promise<{ mapGen: Record<string, unknown>; mapSettings: Record<string, unknown> }> {
    const row = this.get(id);
    const s = exchangeString.trim();
    if (!/^>>>[A-Za-z0-9+/=\r\n]+<<<$/.test(s)) {
      throw new ValidationError(t('worldgen.errors.not_exchange_string'));
    }
    serverFiles.ensureDirs(id);
    serverFiles.writeDecoderScenario(id, s.replace(/[\r\n]/g, ''));
    const { logs } = await this.docker.runOneShot(
      row,
      serverFiles.hostDir(id),
      // The server's mods: with none named, Factorio turns on every expansion it ships,
      // and the decoded settings then carry their planets' map controls too.
      ['--start-server-load-scenario', 'ftm-decode', '--server-settings', '/factorio/.import/server-settings.json', '--mod-directory', '/factorio/mods'],
      60_000,
      { what: t('containers.read_map_string'), why: row.name },
    );
    const json = extractMarker(logs);
    if (!json) {
      if (/FTM_ERR:/.test(logs)) {
        throw new ValidationError(t('worldgen.errors.exchange_mods'));
      }
      throw new DockerError(t('worldgen.errors.decode_failed', { logs: logs.slice(-400) }));
    }
    const data = JSON.parse(json) as { map_gen_settings?: Record<string, unknown>; map_settings?: Record<string, unknown> };
    if (!data.map_gen_settings) throw new DockerError(t('worldgen.errors.decode_empty'));
    return { mapGen: data.map_gen_settings, mapSettings: data.map_settings ?? {} };
  }

  /**
   * A save's map exchange string, so a new server can start a world with the same settings.
   * Loads a copy of the save for a moment with the draft's mods and a helper mod; the save
   * itself isn't kept.
   */
  async exchangeStringFromSave(id: string, save: Buffer): Promise<string> {
    const row = this.getDraft(id);
    const read = openSaveBuffer(save);
    requireSave(read);
    const version = read.version;
    if (!version) throw new ValidationError(t('saves.errors.header_unreadable'));
    serverFiles.ensureDirs(id);
    const series = version.split('.').slice(0, 2).join('.');
    const reader = serverFiles.writeSaveReader(id, save, series);
    try {
      const { logs } = await this.docker.runOneShot(
        row,
        serverFiles.hostDir(id),
        ['--start-server', reader.save, '--server-settings', reader.settings, '--mod-directory', reader.mods],
        180_000,
        { what: t('containers.read_save_map_string'), why: row.name || t('servers.new_server') },
      );
      const s = extractMarker(logs);
      if (s?.startsWith('>>>')) return s;
      if (/newer|version/i.test(logs) && !/FTM_ERR/.test(logs)) {
        throw new ValidationError(t('worldgen.errors.save_too_new', { version }));
      }
      throw new ValidationError(t('worldgen.errors.from_save_failed'));
    } finally {
      try {
        serverFiles.removeSaveReader(id);
      } catch (err) {
        draftLog.warn(`${id}: could not delete the save copy`, { error: err });
      }
    }
  }

  /**
   * The default map-gen settings for this server's loaded mods — the complete control
   * set (including modded resources) at defaults. Runs a throwaway scenario with the
   * server's mod directory so downloaded mods load. Used to build dynamic sliders for
   * Modded servers.
   */
  async mapGenBaseline(
    id: string,
  ): Promise<{ mapGen: Record<string, unknown>; mapSettings: Record<string, unknown> }> {
    const row = this.get(id);
    serverFiles.ensureDirs(id);
    serverFiles.writeBaselineScenario(id);
    const { logs } = await this.docker.runOneShot(
      row,
      serverFiles.hostDir(id),
      [
        '--start-server-load-scenario',
        'ftm-baseline',
        '--server-settings',
        '/factorio/.import/server-settings.json',
        '--mod-directory',
        '/factorio/mods',
      ],
      90_000,
      { what: t('containers.read_map_settings'), why: row.name },
    );
    const json = extractMarker(logs);
    if (!json) throw new DockerError(t('worldgen.errors.baseline_failed', { logs: logs.slice(-400) }));
    const data = JSON.parse(json) as { map_gen_settings?: Record<string, unknown>; map_settings?: Record<string, unknown> };
    if (!data.map_gen_settings) throw new DockerError(t('worldgen.errors.baseline_empty'));
    return { mapGen: data.map_gen_settings, mapSettings: data.map_settings ?? {} };
  }

  /**
   * Encode map-gen settings into a shareable exchange string via Factorio's own
   * `game.get_map_exchange_string()` (a throwaway scenario one-shot). On-demand only.
   */
  async exportExchangeString(id: string, mapGen?: Record<string, unknown>): Promise<string> {
    const row = this.get(id);
    const settings = mapGen ?? serverFiles.getMapGenSettings(row);
    serverFiles.ensureDirs(id);
    serverFiles.writeEncoderScenario(id);
    const mgsPath = serverFiles.writeEncodeSettings(id, settings);
    const { logs } = await this.docker.runOneShot(
      row,
      serverFiles.hostDir(id),
      [
        '--start-server-load-scenario',
        'ftm-encode',
        '--server-settings',
        '/factorio/.import/server-settings.json',
        '--map-gen-settings',
        mgsPath,
        '--mod-directory',
        '/factorio/mods',
      ],
      60_000,
      { what: t('containers.make_map_string'), why: row.name },
    );
    const str = extractMarker(logs);
    if (!str || !str.startsWith('>>>')) throw new DockerError(t('worldgen.errors.encode_failed', { logs: logs.slice(-400) }));
    return str.trim();
  }

  /** The world as last saved, without asking a running server for anything. Null before it has one. */
  savedWorld(id: string): { file: string } | null {
    const row = this.get(id);
    return this.newestSave(row) ?? this.worldFile(row);
  }

  /** Read the world as it is now: a running server saves a copy first, which is deleted after. */
  withWorldAsItIs<T>(id: string, read: (file: string) => T): Promise<T> {
    return this.withCurrentWorld(id, read);
  }

  // ---- Save now ----

  private async withCurrentWorld<T>(id: string, consume: (file: string, source: string) => T, liveOnly = false): Promise<T> {
    const row = this.get(id);
    const active = this.activeSaveName(row);
    const working = active && this.db.prepare('SELECT 1 FROM history_working_saves WHERE server_id=? AND save_name=?').get(id, active);
    const label = active && !working ? active : hasSubdomain(row.subdomain) ? row.subdomain : sanitizeName(row.name) || row.id;
    if ((await this.docker.status(id)).running) {
      return withLiveSave(row, this.rcon, file => consume(file, label));
    }

    if (liveOnly) {
      throw new AppError(t('saves.errors.stopped_meanwhile'), 409, 'SERVER_STOPPED');
    }

    const saved = this.newestSave(row);
    if (saved) return consume(saved.file, saved.checkpoint ?? label);
    throw new ValidationError(t('saves.errors.no_copy_of_world'));
  }

  /** The newest save of the world being played. `checkpoint` names an autosave; without it, it's the world file. */
  private newestSave(row: ServerRow): { file: string; checkpoint?: string } | null {
    const { id } = row;
    const active = this.activeSaveName(row);
    // Only the actual boot file can contain the save Factorio made on shutdown.
    // Compare it with checkpoints from the same run.
    const latest = this.saveHistory.latestInCurrentRun(id, this.historyKeep(id));
    const replaced = active && kvGet(this.db, 'replaced-active:' + id) === active &&
      knownSaveOrigins(this.db, id).get(active) === 'uploaded' && unchangedSinceLabelled(this.db, id, active);
    if (active && !replaced) {
      const file = serverFiles.savePath(id, active);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (stat?.isFile() && stat.size > 0 && (!latest || Math.floor(stat.mtimeMs) > latest.at)) {
        return { file };
      }
    }
    return latest?.file ? { file: latest.file, checkpoint: latest.name } : null;
  }

  async captureSave(id: string, requested: string): Promise<{ name: string }> {
    const { name } = await this.withLifecycle(id, () => this.captureLibrarySave(id, requested));
    this.event(id, 'save', msg('history.saved_world', { name }));
    return { name };
  }

  /** Publish a manual save while the caller holds the lifecycle lock. */
  private async captureLibrarySave(id: string, requested: string, liveOnly = false): Promise<SaveReference> {
    if (requested.length > 100) throw new ValidationError(t('saves.errors.name_too_long'));
    const name = persistentSaveName(requested);
    const row = this.get(id);
    const destination = serverFiles.savePath(id, name);
    const duplicate = () => new ValidationError(t('saves.errors.exists', { name }));
    if (fs.existsSync(destination)) throw duplicate();
    if ([row.save_name, this.activeSaveName(row)].some(reserved => reserved && serverFiles.savePath(id, reserved) === destination)) {
      throw new ValidationError(t('saves.errors.reserved_name'));
    }
    return this.withCurrentWorld(id, source => {
      try {
        fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw duplicate();
        throw err;
      }
      try {
        const revision = saveRevision(id, name);
        if (!revision) throw new Error(t('saves.errors.capture_vanished'));
        this.db.transaction(() => {
          this.forgetWorkingSave(id, name);
          recordSaveOrigin(this.db, id, name, 'manual', this.provenance(id));
        })();
        return { name, revision };
      } catch (err) {
        fs.rmSync(destination, { force: true });
        throw err;
      }
    }, liveOnly);
  }

  async stop(id: string): Promise<void> {
    return this.withLifecycle(id, async () => {
      this.get(id);
      await this.rcon.disconnect(id);
      await this.docker.stop(id);
      this.repo.setStatus(id, 'stopped');
      this.repo.setDesiredState(id, 'stopped');
      this.saveHistory.sync(id, this.historyKeep(id));
      this.event(id, 'stop', msg('history.stopped'));
    });
  }

  /** Ordinary servers can resume while interrupted restores are being reconciled. */
  async reconcileStartupServers(resume: boolean): Promise<void> {
    this.recoverRestores();
    // Restores an older build left half-done: their containers are reconciled like any other.
    this.db.prepare('DELETE FROM history_boot_intents').run();
    await Promise.all([
      this.reconcileServerStatuses(this.repo.list(), resume),
      this.scanHistory({ captureAutosaves: false }),
    ]);
  }

  private async reconcileServerStatuses(servers: ServerRow[], resume: boolean): Promise<void> {
    for (const row of servers) {
      if (this.historyStopping) return;
      if (this.lifecycleBusy.has(row.id)) continue;
      try {
        const state = await this.docker.status(row.id);
        if (this.historyStopping) return;
        const current = this.repo.getById(row.id);
        // Dashboard reads can refresh the cached status during inspection.
        // Container identity and desired state track lifecycle changes.
        if (!current || this.lifecycleBusy.has(row.id) || current.container_id !== row.container_id ||
            current.desired_state !== row.desired_state) continue;
        const status = containerStatusLabel(state);
        if (current.status !== status) this.repo.setStatus(row.id, status);
        if (resume && current.desired_state === 'running' && !state.running &&
            !this.hasBootIntent(row.id)) {
          await this.start(row.id);
          startupLog.info(`resumed ${row.name} (${row.id})`);
        }
      } catch (err) {
        startupLog.warn(`startup reconcile skipped for ${row.id}`, { error: err });
      }
    }
  }

  async restart(id: string): Promise<void> {
    // Full recreate to pick up any config changes.
    await this.start(id);
  }

  async delete(id: string): Promise<void> {
    return this.withLifecycle(id, () => this.deleteServer(id));
  }

  private async deleteServer(id: string): Promise<void> {
    const row = this.get(id);
    await this.rcon.disconnect(id);
    // A container that's already gone is fine. One Docker couldn't remove may still be running
    // on the server's ports, so the server stays until it can be.
    try {
      await this.docker.remove(id);
    } catch (err) {
      throw new ConflictError(t('servers.errors.remove_container', { error: (err as Error).message }));
    }
    // Remove DNS records (best-effort).
    try {
      await this.dns.deleteServerSrv(id);
    } catch (err) {
      managerLog.warn('SRV delete during delete failed', { error: err });
    }
    this.hardDelete(id);
    this.templates?.releaseFolder(row.mods_folder);
  }

  /** DB + filesystem teardown. Ports/dns rows cascade from the servers delete. */
  private hardDelete(id: string): void {
    this.db.transaction(() => {
      this.allocator.releaseServerPorts(id);
      this.repo.delete(id);
    })();
    serverFiles.removeAll(id);
  }

  /** Live status: container state + player count (RCON) when running. */
  async status(id: string): Promise<{
    id: string;
    status: string;
    running: boolean;
    factorioVersion?: string;
    startedAt?: string;
    restartCount?: number;
    players?: { count: number; names: string[] };
    playersError?: string;
  }> {
    const row = this.get(id);
    const cs = await this.docker.status(id);
    // 'crashed' is what points at the container log, where the reason always is.
    const status = containerStatusLabel(cs);
    if (this.repo.getById(id)!.status !== status) this.repo.setStatus(id, status);

    const result = {
      id,
      status,
      running: cs.running,
      factorioVersion: cs.factorioVersion,
      startedAt: cs.startedAt,
      restartCount: cs.restartCount,
    } as Awaited<ReturnType<ServerManager['status']>>;

    if (cs.running) {
      try {
        result.players = await this.rcon.players(row);
      } catch (err) {
        result.playersError = (err as Error).message;
      }
    }
    return result;
  }
}

/** A server's own whitelist or admin list after a change. `live`: a running server has it already; null when it isn't running. */
export interface ListChange {
  names: string[];
  live: boolean | null;
}

/** What changed in a whitelist or admin list, for History: who, when it was one player. */
function listChange(list: 'whitelist' | 'adminlist', before: string[], after: string[]): Message {
  const has = (names: string[], name: string) => names.some((n) => n.toLowerCase() === name.toLowerCase());
  const added = after.filter((n) => !has(before, n));
  const removed = before.filter((n) => !has(after, n));
  const [on, off, many] = list === 'whitelist'
    ? ['history.whitelist_added', 'history.whitelist_removed', 'history.changed_whitelist']
    : ['history.admin_added', 'history.admin_removed', 'history.changed_admins'];
  if (added.length === 1 && removed.length === 0) return msg(on, { name: added[0] });
  if (removed.length === 1 && added.length === 0) return msg(off, { name: removed[0] });
  return msg(many, { count: after.length });
}

/** "max_upload_slots" or "maxPlayers" in words. */
function words(key: string): string {
  return key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
}
