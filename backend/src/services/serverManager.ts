import { isCompleteZip, withLiveSave } from './liveCapture.js';
import { knownSaveOrigins, recordSaveOrigin, saveRevision, type SaveReference } from './saveOrigins.js';
import fs from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import type { AppConfig } from '../config.js';
import { kvGet, kvSet, type DB } from '../db/index.js';
import type { WorldWarning, ServerRow, DraftState } from '../db/models.js';
import { ServersRepo } from '../db/serversRepo.js';
import { PortAllocator } from './portAllocator.js';
import { DockerService, containerStatusLabel, conflictingHostPorts, type ContainerStatus } from './dockerService.js';
import { DnsService } from './dnsService.js';
import { hasSubdomain, noSubdomain, serverDnsEnabled } from './dnsSettings.js';
import { RconService } from './rconService.js';
import { deepMerge, DEFAULT_AUTOSAVE_SLOTS, serverFiles, sanitizeName, type ModEntry } from './serverFiles.js';
import { SaveHistory } from './saveHistory.js';
import { getFactorioAccount } from './factorioAccount.js';
import {
  readSaveHeader,
  readSaveHeaderFromZip,
  portalModsFor,
  bundledModsFor,
  gameModeForSave,
  type SaveHeader,
} from './saveInspect.js';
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
import { AppError, DockerError, DuplicateSubdomainError, NotFoundError, ValidationError } from '../lib/errors.js';
import { getLogger, logStage } from '../lib/logger.js';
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
  /** Nobody is on the whitelist any more, so anyone could join. */
  opens: boolean;
}

const SETTING_NAMES: Record<string, string> = {
  maxPlayers: 'Max players', autoBackup: 'Scheduled backups', backupIntervalMinutes: 'Minutes between backups', backupKeep: 'Backups to keep',
  visibility: 'Visibility', require_user_verification: 'Require factorio.com verification', allow_commands: 'Lua commands',
  autosave_interval: 'Minutes between autosaves', autosave_slots: 'Autosaves to keep', afk_autokick_interval: 'AFK autokick minutes',
  auto_pause: 'Pause when empty', only_admins_can_pause_the_game: 'Only admins can pause', non_blocking_saving: 'Non-blocking saving',
};

export interface RestartReason {
  /** Which automatic restart switch it belongs to. */
  kind: 'template' | 'settings' | 'update';
  text: string;
}

const draftLog = getLogger('draft');
const finalizeLog = getLogger('finalize');
const managerLog = getLogger('manager');
const backupLog = getLogger('backup');
const startupLog = getLogger('startup');
const hostingPatterns = [/Hosting game/i, /changing state from\(CreatingGame\) to\(InGame\)/i];

function persistentSaveName(requested: string): string {
  const name = sanitizeName(requested);
  if (sanitizeName(name) !== name || name === '.') {
    throw new ValidationError('Choose a save name with at most one .zip extension and no trailing spaces.');
  }
  if (/^_autosave\d+$/.test(name)) {
    throw new ValidationError('Rename the file to keep it outside Factorio’s rotating autosave slots.');
  }
  return name;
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
  autoBackup?: boolean;
  backupIntervalMinutes?: number;
  backupKeep?: number;
  backupKeepManual?: number;
}

class RestoreLoadFailed extends DockerError {}
class ImageWorldUnverified extends DockerError {
  constructor(expected: string, readonly loaded?: string) {
    super(loaded ? `Factorio loaded "${loaded}" instead of the verified world "${expected}"`
      : `Could not verify that Factorio loaded "${expected}" from its boot logs`);
  }
}

interface RestoreSelection {
  retain: number[];
  expectedRunId: number;
  expectedLatest: number | null;
  expectedKeep?: number;
  expectedEndpointHolds?: { serial: number; holds: number[] }[];
}

function sameHolds(actual: number[], expected: number[]): boolean {
  return actual.length === expected.length && actual.every(owner => expected.includes(owner));
}

interface RestoreTarget {
  saveName: string;
  source: string;
  sourceSerial: number | null;
  selection?: RestoreSelection;
  preRestoreSave?: SaveReference;
  continueRun?: boolean;
  imageId?: string;
  imageUpdateId?: string;
  finalRevision?: string;
  recoverySave?: SaveReference;
  resumeAfterShutdown?: boolean;
}

interface StoppingImageUpdate extends RestoreTarget {
  outgoingImage: string;
  startedAt?: string;
  beforeRevision?: string;
  selectedSave: string;
  generateNewSave: number;
}

interface PendingImageUpdate {
  phase: 'stopping' | 'prepared' | 'booting';
  container_id: string;
  target_json: string;
}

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
const MAX_HISTORY_RECOVERIES = 4;
const SHUTDOWN_RECOVERY_WAIT_MS = 5_000;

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
  private readonly pendingHistoryRecoveries = new Set<string>();
  private historyWorkers = 0;
  private historyStopping = false;
  private readonly recoveryStarts = new Set<Promise<void>>();
  private backgroundHistoryCapture?: Promise<void>;

  /** Shared modpack folders. Set at startup. */
  packMods?: { ensure(packId: string): Promise<void> };
  templates?: {
    nextStart(serverId: string): NextStart | null;
    publishNote(templateId: string | null, since: string): string;
    useNewest(serverId: string): void; nextVersion(serverId: string): string | null; releaseFolder(folder?: string | null): void };

  constructor(
    private readonly db: DB,
    private readonly repo: ServersRepo,
    private readonly allocator: PortAllocator,
    private readonly docker: DockerService,
    private readonly dns: DnsService,
    private readonly rcon: RconService,
    private readonly config: AppConfig,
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
      throw new ValidationError(
        'Subdomain must be a valid DNS label: lowercase letters, digits and hyphens',
      );
    }
  }

  /** Validate an image tag; returns the trimmed tag ('' means default). */
  private cleanTag(tag: string | undefined): string {
    const t = (tag ?? '').trim();
    if (t !== '' && !TAG_RE.test(t)) {
      throw new ValidationError('Factorio tag must be a valid Docker image tag (e.g. stable, 2.0.55)');
    }
    return t;
  }

  list(): ServerRow[] {
    return this.repo.list();
  }

  get(id: string): ServerRow {
    const row = this.repo.getById(id);
    if (!row) throw new NotFoundError('Server');
    return row;
  }

  connectHost(row: ServerRow): string | undefined {
    // A server opted out of DNS has no hostname to advertise — the UI falls back
    // to IP:port, which is the only way to reach it.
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
      auto_backup: g.autoBackup ? 1 : 0,
      backup_interval_minutes: g.backupIntervalMinutes,
      backup_keep: g.backupKeep,
      backup_keep_manual: g.backupKeepManual,
      auto_restart_overridden: 0,
      auto_backup_overridden: 0,
      backup_interval_minutes_overridden: 0,
      backup_keep_overridden: 0,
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
      auto_backup: g.autoBackup ? 1 : 0,
      backup_interval_minutes: g.backupIntervalMinutes,
      backup_keep: g.backupKeep,
      backup_keep_manual: g.backupKeepManual,
      auto_restart_overridden: 0,
      auto_backup_overridden: 0,
      backup_interval_minutes_overridden: 0,
      backup_keep_overridden: 0,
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
    if (!row || row.lifecycle !== 'draft') throw new NotFoundError('Draft');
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
    let header: SaveHeader;
    try {
      header = readSaveHeader(savePath);
    } catch {
      return [];
    }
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
    const keep = (file: string, source: string) => serverFiles.backupSave(id, source, 'manual', file);
    try {
      const running = (await this.docker.status(id)).running;
      const backup = running
        ? await this.withCurrentWorld(id, keep)
        // Never started, or stopped: the file is the world.
        : await this.withCurrentWorld(id, keep).catch(() => keep(world.file, world.name));
      return { at: new Date().toISOString(), missing, backup };
    } catch (err) {
      throw new AppError(
        `Its world uses mods its template doesn't have (${missing.join(', ')}), and it couldn't be backed up first, so the server wasn't started: ${(err as Error).message}`,
        409, 'BACKUP_FAILED',
      );
    }
  }

  /** What a server would get from another template. `version` is the Factorio it runs. */
  async templateChange(
    id: string,
    template: { id: string; name: string; config_json?: string | null; version: string },
    from: string | null,
  ): Promise<TemplateChange> {
    const row = this.get(id);
    const world = this.worldFile(row);
    let saved: string | null = null;
    try {
      saved = world && readSaveHeader(world.file).gameVersion;
    } catch {
      /* an unreadable world says nothing about its version */
    }
    const ran = (await this.docker.status(id).catch(() => null))?.factorioVersion ?? saved;
    const exact = /^\d+\.\d+/;
    const known = (v: string | null): v is string => !!v && exact.test(v);
    // The newest version that has had the world open.
    const newest = [saved, ran].filter(known).sort(compareVersions).pop() ?? null;
    const blocked = world && newest && known(template.version) && compareVersions(template.version, newest) < 0
      ? `The world was last used in Factorio ${newest}. ${template.name} runs ${template.version}, and Factorio can't open worlds from a newer version.`
      : null;

    const next = { ...row, template_config_json: template.config_json ?? null };
    const settings: TemplateChange['settings'] = [];
    const show = (v: unknown) =>
      v === true ? 'on' : v === false ? 'off' : typeof v === 'object' && v !== null
        ? Object.entries(v).map(([k, x]) => `${k} ${x ? 'on' : 'off'}`).join(', ') : String(v ?? 'not set');
    const compare = (what: string, a: unknown, b: unknown) => {
      if (JSON.stringify(a) !== JSON.stringify(b)) settings.push({ what, from: show(a), to: show(b) });
    };
    for (const def of CASCADE) {
      if ((row as unknown as Record<string, unknown>)[def.ovr] === 1) continue; // the server's own
      const [a, b] = [row, next].map((r) => inheritedValue(this.db, def, r).value);
      compare(SETTING_NAMES[def.key] ?? def.key, def.type === 'bool' ? a === 1 : a, def.type === 'bool' ? b === 1 : b);
    }
    const game = [row, next].map((r) => serverFiles.getAdvancedSettings(r, inheritedSettings(this.db, r)));
    for (const key of new Set([...Object.keys(game[0]), ...Object.keys(game[1])])) {
      compare(SETTING_NAMES[key] ?? key, game[0][key], game[1][key]);
    }
    const names = (list: 'whitelist' | 'adminlist', r: ServerRow) => {
      const [global, own] = list === 'whitelist'
        ? [this.getGlobalWhitelist(), this.getServerWhitelist(id)] : [this.getGlobalAdminlist(), this.getServerAdminlist(id)];
      return this.sanitizeNames([...global, ...(serverConfig(r)[list] ?? []), ...own]);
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
    this.getDraft(id);
    const name = sanitizeName(filename.replace(/\.zip$/i, '')) || 'save';
    serverFiles.ensureDirs(id);
    serverFiles.writeSave(id, name, buffer);
    recordSaveOrigin(this.db, id, name, 'uploaded');
    this.repo.update(id, { save_name: name, generate_new_save: 0 } as never);

    // Read what the save needs straight out of its header, so the wizard can show
    // its mods and Factorio version immediately — no container, no boot.
    const patch: Partial<DraftState> = { saveStaged: true, saveFileName: name };
    try {
      const header = readSaveHeader(serverFiles.savePath(id, name));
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
    return row;
  }

  /** The world a test made and was called good becomes the new server's. */
  keepTestedWorld(id: string, file: string): void {
    const row = this.getDraft(id);
    const name = sanitizeName(row.save_name || 'default');
    serverFiles.ensureDirs(id);
    serverFiles.writeSave(id, name, fs.readFileSync(file));
    // Its display classification must never enroll it in restore-copy cleanup.
    recordSaveOrigin(this.db, id, name, 'generated');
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
        throw new ValidationError('This server’s Server Template decides its Factorio version. Change it there.');
      if (tag !== (current.factorio_tag ?? '')) set('factorio_tag', tag, true);
    }
    if (input.gameMode !== undefined) {
      const gm = cleanGameMode(input.gameMode);
      if (gm !== current.game_mode && current.modpack_mounted === 1)
        throw new ValidationError('This server’s Server Template decides its game mode. Change it there.');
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
      autoBackup: input.autoBackup,
      backupIntervalMinutes: input.backupIntervalMinutes,
      backupKeep: input.backupKeep,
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
    if (key === 'maxPlayers') this.onRestartNeeded(id);
    return this.get(id);
  }

  /** Something a running server only reads when it starts may have changed. Set at startup. */
  onRestartNeeded: (id: string) => void = () => {};

  async maybeAutoRestart(id: string, requiresRestart: boolean): Promise<void> {
    if (requiresRestart) this.onRestartNeeded(id);
  }

  runningIds(): Promise<string[]> {
    return this.docker.runningServerIds();
  }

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
      const global = list === 'whitelist' ? this.getGlobalWhitelist() : this.getGlobalAdminlist();
      const own = list === 'whitelist' ? this.getServerWhitelist(row.id) : this.getServerAdminlist(row.id);
      return this.sanitizeNames([...global, ...(serverConfig(at)[list] ?? []), ...own]).sort();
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
      const text = was.template === next.template ? `New version of ${next.name ?? 'its template'}` : 'Server Template changed';
      reasons.push({ kind: 'template', text: was.template === next.template && note ? `${text}: ${note}` : text });
    } else if (was.tag !== next.tag) {
      reasons.push(next.template ? { kind: 'update', text: `Factorio ${was.tag} → ${next.tag}` } : { kind: 'settings', text: 'Factorio version changed' });
    }
    const now = this.startParts(row, was.config);
    if (now.settings !== was.parts.settings) reasons.push({ kind: 'settings', text: 'Settings changed' });
    if (now.whitelist !== was.parts.whitelist) reasons.push({ kind: 'settings', text: 'Whitelist changed' });
    if (now.admins !== was.parts.admins) reasons.push({ kind: 'settings', text: 'Admins changed' });
    if (was.template === next.template && now.mods !== was.parts.mods) reasons.push({ kind: 'settings', text: 'Mods changed' });
    return reasons;
  }

  /** Identifies the next start, to tell one change from another. */
  nextStartKey(id: string): string {
    const row = this.get(id);
    const next = this.templates?.nextStart(id) ?? { tag: row.factorio_tag, config: null };
    return createHash('sha256').update(JSON.stringify([next, this.startParts(row, next.config)])).digest('hex').slice(0, 16);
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
    const row = this.get(id);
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
  async updateSettings(id: string, overrides: Record<string, unknown>) {
    this.get(id); // 404 if unknown
    const clean = { ...overrides };
    for (const k of ['name', 'description', 'max_players']) delete clean[k];
    this.repo.setSettingsJson(id, JSON.stringify(clean));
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
        throw new DockerError("could not read this Factorio version's default map settings");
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

  async setServerWhitelist(id: string, names: string[]): Promise<string[]> {
    this.get(id); // 404 if unknown
    const clean = this.sanitizeNames(names);
    this.repo.setWhitelistJson(id, JSON.stringify(clean));
    await this.maybeAutoRestart(id, true);
    return clean;
  }

  getGlobalWhitelist(): string[] {
    const raw = kvGet(this.db, 'global_whitelist');
    if (!raw) return [];
    try {
      return JSON.parse(raw) as string[];
    } catch {
      return [];
    }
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

  /** Names a server gets from the global list and its template. */
  inheritedNames(id: string, list: 'whitelist' | 'adminlist'): string[] {
    const global = list === 'whitelist' ? this.getGlobalWhitelist() : this.getGlobalAdminlist();
    return this.sanitizeNames([...global, ...(serverConfig(this.get(id))[list] ?? [])]);
  }

  /** Effective whitelist for a server = global ∪ template ∪ per-server (deduped). */
  effectiveWhitelist(id: string): string[] {
    return this.sanitizeNames([...this.inheritedNames(id, 'whitelist'), ...this.getServerWhitelist(id)]);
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

  async setServerAdminlist(id: string, names: string[]): Promise<string[]> {
    this.get(id);
    const clean = this.sanitizeNames(names);
    this.repo.setAdminlistJson(id, JSON.stringify(clean));
    await this.maybeAutoRestart(id, true);
    return clean;
  }

  getGlobalAdminlist(): string[] {
    const raw = kvGet(this.db, 'global_adminlist');
    if (!raw) return [];
    try {
      return JSON.parse(raw) as string[];
    } catch {
      return [];
    }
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

  private historyKeep(id: string): number {
    const slots = this.getSettings(id).settings.autosave_slots;
    return typeof slots === 'number' && Number.isSafeInteger(slots) && slots >= 0 ? slots : DEFAULT_AUTOSAVE_SLOTS;
  }

  private pendingImage(id: string): PendingImageUpdate | undefined {
    return this.db.prepare<PendingImageUpdate>(
      'SELECT phase, container_id, target_json FROM pending_image_updates WHERE server_id = ?',
    ).get(id);
  }

  private requireImagePhase(id: string, target: RestoreTarget, phase: PendingImageUpdate['phase'], containerId?: string): void {
    const pending = this.pendingImage(id);
    if (pending?.phase !== phase || (containerId && pending.container_id !== containerId) ||
        (JSON.parse(pending.target_json) as RestoreTarget).imageUpdateId !== target.imageUpdateId) {
      throw new AppError('The image update was superseded.', 409, 'IMAGE_CHANGED');
    }
  }

  private hasBootIntent(id: string): boolean {
    return !!(this.db.prepare('SELECT 1 FROM history_boot_intents WHERE server_id = ?').get(id) || this.pendingImage(id));
  }

  private clearImageUpdate(id: string): void {
    this.db.prepare('DELETE FROM pending_image_updates WHERE server_id = ?').run(id);
  }

  private requireIdle(id: string, allowPendingImage = false): void {
    if (this.lifecycleBusy.has(id) || this.db.prepare('SELECT 1 FROM history_boot_intents WHERE server_id = ?').get(id)) {
      throw new AppError('A server operation is in progress. Try again once it finishes.', 409, 'SERVER_BUSY');
    }
    if (!allowPendingImage && this.pendingImage(id)) {
      throw new AppError('An image update is in progress. To cancel recovery, stop the server or restore a save.', 409, 'SERVER_BUSY');
    }
  }

  private async withLifecycle<T>(id: string, action: () => Promise<T>, allowPendingImage = false): Promise<T> {
    this.requireIdle(id, allowPendingImage);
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

  private interruptedServers(): Set<string> {
    const intents = this.db.prepare<{ server_id: string }>(`SELECT server_id FROM history_boot_intents
      UNION SELECT server_id FROM pending_image_updates`).all();
    return new Set(intents.map(row => row.server_id));
  }

  async scanHistory({ captureAutosaves = true } = {}): Promise<void> {
    if (this.historyStopping) return;
    for (const id of this.interruptedServers()) {
      if (!this.lifecycleBusy.has(id)) this.pendingHistoryRecoveries.add(id);
    }

    const workers: Promise<void>[] = [];
    while (this.pendingHistoryRecoveries.size && this.historyWorkers < MAX_HISTORY_RECOVERIES) {
      workers.push(this.drainHistoryRecoveries(captureAutosaves));
    }
    if (captureAutosaves) {
      this.backgroundHistoryCapture ??= this.captureHistory({ background: true }).finally(() => {
        this.backgroundHistoryCapture = undefined;
      });
      workers.push(this.backgroundHistoryCapture);
    }
    await Promise.all(workers);
  }

  stopHistoryScans(): void {
    this.historyStopping = true;
    this.pendingHistoryRecoveries.clear();
    if (this.config.stopServersOnShutdown) {
      this.db.prepare(`UPDATE pending_image_updates SET target_json = json_set(target_json, '$.resumeAfterShutdown', 1)
        WHERE phase = 'booting'`).run();
    }
  }

  private checkImageUpdateShutdown(): void {
    if (this.historyStopping && this.config.stopServersOnShutdown) {
      throw new AppError('The manager is shutting down. The verified image boot can resume on startup.', 409, 'SHUTTING_DOWN');
    }
  }

  private async startTracked(id: string, containerId?: string): Promise<void> {
    const starting = this.docker.start(id, containerId);
    this.recoveryStarts.add(starting);
    try {
      await starting;
    } finally {
      this.recoveryStarts.delete(starting);
    }
  }

  async stopManagedOnShutdown(timeoutSecs: number): Promise<number> {
    const starting = [...this.recoveryStarts];
    const deadline = performance.now() + SHUTDOWN_RECOVERY_WAIT_MS;
    const stopped = await this.docker.stopAllManaged(timeoutSecs).catch(err => {
      if (!starting.length) throw err;
      managerLog.warn('Initial stop sweep failed; will retry after checking recovery starts', { error: err });
      return 0;
    });
    if (!starting.length) return stopped;

    // Archive the saves written by the first sweep while they are still on disk.
    // A missing Docker start response must leave time for the final sweep and capture.
    await this.captureHistory();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>(resolve => {
      timer = setTimeout(() => {
        managerLog.warn('Recovery start still pending at shutdown; continuing with the final stop sweep');
        resolve();
      }, Math.max(0, deadline - performance.now()));
    });
    try {
      await Promise.race([Promise.allSettled(starting), timeout]);
    } finally {
      clearTimeout(timer);
    }
    return stopped + await this.docker.stopAllManaged(timeoutSecs);
  }

  private async drainHistoryRecoveries(captureAutosaves: boolean): Promise<void> {
    this.historyWorkers++;
    try {
      for (const id of this.pendingHistoryRecoveries) {
        this.pendingHistoryRecoveries.delete(id);
        if (this.lifecycleBusy.has(id)) continue;
        this.lifecycleBusy.add(id);
        try {
          await this.recoverHistoryBoot(id);
          if (captureAutosaves && !this.historyStopping &&
              !this.hasBootIntent(id)) {
            this.captureServerHistory(id);
          }
        } catch (err) {
          managerLog.warn(`Could not reconcile interrupted restore on ${id}`, { error: err });
        } finally {
          this.lifecycleBusy.delete(id);
        }
      }
    } finally {
      this.historyWorkers--;
    }
  }

  private async recoverHistoryBoot(id: string): Promise<void> {
    const intent = this.db.prepare<{ container_id: string; target_json: string }>(
      'SELECT container_id, target_json FROM history_boot_intents WHERE server_id = ?',
    );
    const boot = intent.get(id);
    const image = this.pendingImage(id);
    if (image) {
      // An explicit v17 restore may be pending itself.
      if (boot) this.clearImageUpdate(id);
      else return this.recoverImageUpdate(id, image);
    }
    if (!boot) return;
    // Docker may reply after shutdown begins or after this attempt was replaced.
    const stillCurrent = () => {
      if (this.historyStopping) return false;
      const current = intent.get(id);
      return current?.container_id === boot.container_id && current.target_json === boot.target_json;
    };

    const state = await this.docker.status(id);
    if (!stillCurrent()) return;
    if (state.containerId !== boot.container_id) {
      this.clearBootIntent(id);
      this.cleanWorkingSaves(id);
      return;
    }
    if (state.state === 'created') {
      let error: unknown = state.startError;
      if (!error) {
        try {
          await this.startTracked(id);
          return;
        } catch (err) {
          if (!conflictingHostPorts(err).length) throw err;
          if (!stillCurrent()) return;
          error = err;
        }
      }
      managerLog.warn(`Restore container for ${id} failed to start`, { error });
    } else {
      const logs = await this.docker.logs(id);
      if (!stillCurrent()) return;
      let hosted = hostingPatterns.some(pattern => pattern.test(logs));
      if (!hosted && state.running && !state.restartCount) {
        // A long-running game may have rotated its original startup logs.
        hosted = await this.rcon.players(this.get(id)).then(() => true, () => false);
        if (!hosted || !stillCurrent()) return;
      }
      if (hosted) {
        this.finishStart(id, boot.container_id, JSON.parse(boot.target_json) as RestoreTarget, state.running);
        this.cleanWorkingSaves(id);
        return;
      }
    }
    if (await this.discardFailedRestore(id, stillCurrent) && !this.historyStopping) this.cleanWorkingSaves(id);
  }

  private async discardFailedRestore(id: string, stillCurrent = () => true): Promise<boolean> {
    await this.docker.remove(id);
    if (!stillCurrent()) return false;
    this.clearBootIntent(id);
    this.repo.setStatus(id, 'stopped');
    return true;
  }

  private clearBootIntent(id: string): void {
    this.db.prepare('DELETE FROM history_boot_intents WHERE server_id = ?').run(id);
  }

  async captureHistory({ background = false } = {}): Promise<void> {
    for (const { id } of this.repo.list()) {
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

  releaseHistoryHold(id: string, serial: number, runId: number, review: {
    expectedHolds: number[]; expectedLatest: number | null; expectedKeep: number;
  }) {
    const view = this.history(id);
    const checkpoint = view.checkpoints.find(c => c.serial === serial);
    if (!checkpoint) throw new NotFoundError(`Checkpoint #${serial}`);
    if (view.keep !== review.expectedKeep || (view.checkpoints[0]?.serial ?? null) !== review.expectedLatest ||
        !sameHolds(checkpoint.holds, review.expectedHolds)) {
      throw new AppError('Save history changed. Review the current holds before releasing one.', 409, 'HISTORY_CHANGED');
    }
    this.saveHistory.release(id, serial, runId, view.keep);
    return this.history(id);
  }

  private validateRestore(
    id: string, serial: number, selection: RestoreSelection, phase: 'review' | 'after-stop' | 'retry' = 'review',
  ): number | null {
    // Each final save stays in the outgoing history even if review fails. Keep
    // reviewed ZIPs available until a successful restore records its holds.
    const view = this.saveHistory.view(id, this.historyKeep(id), { deferPruning: phase !== 'review' });
    const holdsChanged = selection.expectedEndpointHolds?.some(expected => {
      const checkpoint = view.checkpoints.find(c => c.serial === expected.serial);
      return !checkpoint || !sameHolds(checkpoint.holds, expected.holds);
    });
    const latest = view.checkpoints[0]?.serial ?? null;
    if (view.runs[0]?.id !== selection.expectedRunId || holdsChanged ||
        (selection.expectedKeep !== undefined && view.keep !== selection.expectedKeep) ||
        (phase !== 'after-stop' && latest !== selection.expectedLatest)) {
      throw new AppError('Save history changed. Review the current checkpoints before restoring.', 409, 'HISTORY_CHANGED');
    }
    this.saveHistory.pathFor(id, serial);
    for (const retained of selection.retain) this.saveHistory.pathFor(id, retained);
    return latest;
  }

  private async stopForCheckpointRestore(id: string, serial: number, selection: RestoreSelection): Promise<RestoreSelection> {
    const previous = await this.docker.status(id);
    this.validateRestore(id, serial, selection);
    if (!previous.running) return selection;

    await this.docker.stop(id);
    try {
      // A final autosave advances the snapshot used for any port retries.
      const latest = this.validateRestore(id, serial, selection, 'after-stop');
      return { ...selection, expectedLatest: latest };
    } catch (err) {
      this.repo.setStatus(id, 'stopped');
      await this.docker.start(id);
      this.repo.setStatus(id, 'running', previous.containerId);
      throw err;
    }
  }

  private copyWorkingSave(id: string, source: string, prefix: string): string {
    serverFiles.ensureDirs(id);
    const name = `${prefix}-${randomUUID().slice(0, 8)}`;
    const destination = serverFiles.savePath(id, name);
    const fd = fs.openSync(destination, 'wx');
    fs.closeSync(fd);
    try {
      this.db.prepare('INSERT INTO history_working_saves (server_id, save_name) VALUES (?, ?)').run(id, name);
      fs.copyFileSync(source, destination);
    } catch (err) {
      fs.rmSync(destination, { force: true });
      this.forgetWorkingSave(id, name);
      throw err;
    }
    return name;
  }

  private forgetWorkingSave(id: string, name: string): void {
    this.db.prepare('DELETE FROM history_working_saves WHERE server_id = ? AND save_name = ?').run(id, name);
  }

  private cleanWorkingSaves(id: string): void {
    if (this.pendingImage(id)) return;
    const selected = this.get(id).save_name;
    const stale = this.db.prepare<{ save_name: string }>(
      'SELECT save_name FROM history_working_saves WHERE server_id = ? AND save_name <> ?',
    ).all(id, selected);
    for (const { save_name } of stale) {
      try {
        serverFiles.deleteSave(id, save_name);
        this.forgetWorkingSave(id, save_name);
      } catch (err) {
        managerLog.warn(`Could not remove superseded working save ${id}/${save_name}`, { error: err });
      }
    }
  }

  listSaves(id: string) {
    const row = this.get(id);
    const working = new Set(this.db.prepare<{ save_name: string }>(
      'SELECT save_name FROM history_working_saves WHERE server_id = ?',
    ).all(id).map(row => row.save_name));
    const origins = knownSaveOrigins(this.db, id);
    return {
      selected: row.save_name,
      selectedCheckpointSerial: row.generate_new_save ? null : this.saveHistory.serialForSlot(id, row.save_name),
      saves: serverFiles.listSaves(id).map(save => {
        const origin = origins.get(save.name);
        return {
          ...save,
          working: working.has(save.name) || origin === 'generated',
          origin: origin === 'generated' ? null : origin ?? null,
        };
      }),
    };
  }

  uploadSave(id: string, requested: string, bytes: Buffer): void {
    this.requireIdle(id);
    const name = persistentSaveName(requested);
    const row = this.get(id);
    const replacesActive = name === this.activeSaveName(row) && (serverFiles.saveExists(id, name) || !!row.container_id);
    this.saveHistory.sync(id, this.historyKeep(id));
    // An upload makes this name user-owned even if it replaces a working copy.
    this.forgetWorkingSave(id, name);
    serverFiles.writeSave(id, name, bytes);
    recordSaveOrigin(this.db, id, name, 'uploaded');
    if (replacesActive) kvSet(this.db, 'replaced-active:' + id, name);
  }

  deleteSave(id: string, name: string): void {
    this.requireIdle(id);
    this.saveHistory.sync(id, this.historyKeep(id));
    serverFiles.deleteSave(id, name);
    recordSaveOrigin(this.db, id, name, null);
    this.forgetWorkingSave(id, name);
  }

  private async startArchivedWorld(
    id: string, file: string, prefix: string, target: Omit<RestoreTarget, 'saveName'>, preRestoreSaveName?: string,
  ): Promise<string> {
    const saveName = this.copyWorkingSave(id, file, prefix);
    try {
      await this.startServer(id, { ...target, saveName }, preRestoreSaveName);
    } catch (err) {
      // A lost start response leaves a boot intent for recovery. Keep its input.
      if (this.get(id).save_name !== saveName &&
          !this.hasBootIntent(id)) {
        serverFiles.deleteSave(id, saveName);
        this.forgetWorkingSave(id, saveName);
      }
      throw err;
    }
    return saveName;
  }

  async restoreCheckpoint(id: string, serial: number, selection: RestoreSelection, preRestoreSaveName?: string) {
    return this.withLifecycle(id, async () => {
      this.validateRestore(id, serial, selection);
      await this.startArchivedWorld(id, this.saveHistory.pathFor(id, serial), `checkpoint-${serial}`, {
        source: `Autosave #${serial}`, sourceSerial: serial, selection,
      }, preRestoreSaveName);
      return this.saveHistory.view(id, this.historyKeep(id));
    }, true);
  }

  private activeSaveName(row: ServerRow): string | undefined {
    const remembered = kvGet(this.db, 'active-save:' + row.id);
    if (remembered !== undefined) return remembered || undefined;
    return row.generate_new_save ? undefined : row.save_name;
  }

  async start(id: string): Promise<void> {
    return this.withLifecycle(id, () => this.startServer(id));
  }

  private async waitForRestore(id: string, target?: RestoreTarget, containerId?: string): Promise<void> {
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      const boot = target?.imageId ? await this.docker.status(id) : undefined;
      const logs = await this.docker.logs(id, boot ? 2000 : 200, boot);
      const hosted = hostingPatterns.some(pattern => pattern.test(logs));
      if (hosted && !target?.imageId) return;
      const state = await this.docker.status(id);
      if (target?.imageId) {
        this.checkImageUpdateShutdown();
        this.requireImagePhase(id, target, 'booting', containerId);
      }
      if (target?.imageId && (boot?.containerId !== containerId || boot?.startedAt !== state.startedAt || state.containerId !== containerId || state.imageId !== target.imageId)) {
        throw new DockerError('The replacement container changed before hosting could be verified');
      }
      if (hosted && target?.imageId && state.running && !state.restartCount) {
        this.verifyHostedWorld(logs, target.saveName);
        return;
      }
      if (!state.running || state.restartCount) {
        const details = extractProbeErrors(logs).join('\n');
        throw new RestoreLoadFailed(`Restored server exited before hosting. ${details}`.trim());
      }
      await new Promise(resolve => setTimeout(resolve, 1_000));
    }
    throw new AppError('Factorio is still loading the restored world. History will update once it starts hosting.', 409, 'RESTORE_PENDING');
  }

  private verifyHostedWorld(logs: string, saveName: string): void {
    const loaded = [...logs.matchAll(/^\s*\d+\.\d+ Loading map \/factorio\/saves\/([^\r\n]+?)\.zip(?=[:\s]|$)/gm)].at(-1)?.[1];
    if (loaded !== saveName) throw new ImageWorldUnverified(saveName, loaded);
  }

  private async handleUnverifiedWorld(id: string, containerId: string, failure: ImageWorldUnverified): Promise<void> {
    try {
      // A rotated startup log is insufficient evidence to interrupt a live game.
      if (failure.loaded) {
        await this.docker.stopForImageUpdate(containerId);
        const state = await this.docker.status(id);
        if (state.containerId === containerId && state.running) {
          throw new DockerError('The replacement is still running after the graceful stop');
        }
        this.repo.setStatus(id, containerStatusLabel(state), state.containerId ?? null);
      }
    } finally {
      // The selected final ZIP and the independent recovery capture remain available.
      this.clearImageUpdate(id);
    }
  }

  /** Keep a copy of the world before a template moves this server to another Factorio version. */
  private async backupBeforeGameUpdate(id: string): Promise<void> {
    const next = this.templates?.nextVersion(id);
    if (!next) return;
    const ran = (await this.docker.status(id)).factorioVersion;
    if (!ran || ran === next || !serverFiles.latestSaveName(id)) return;
    try {
      await this.withCurrentWorld(id, (file, source) => ({ name: serverFiles.backupSave(id, source, 'manual', file), source }));
    } catch (err) {
      throw new AppError(
        `The world couldn't be backed up before moving from Factorio ${ran} to ${next}, so the server wasn't started: ${(err as Error).message}`,
        409, 'BACKUP_FAILED',
      );
    }
  }

  private async startServer(id: string, restore?: RestoreTarget, preRestoreSaveName?: string): Promise<void> {
    // An image update or restore keeps the version the server already runs.
    let warning: WorldWarning | null = null;
    if (!restore) {
      await this.backupBeforeGameUpdate(id);
      warning = await this.backupBeforeMissingMods(id);
      this.templates?.useNewest(id);
    } else if (this.get(id).modpack_mounted === 1) {
      // The save being restored is kept as it is, so there is nothing to copy.
      const missing = this.missingMods(serverFiles.savePath(id, restore.saveName), this.get(id).applied_modpack_id!);
      if (missing.length > 0) warning = { at: new Date().toISOString(), missing, backup: null };
    }
    const row = this.get(id);
    await logStage(managerLog, row.id, 'server start', () => this.bootServer(row, restore, preRestoreSaveName));
    if (!warning) return;
    this.repo.update(id, { world_warning_json: JSON.stringify(warning) } as never);
    this.db.prepare("INSERT INTO restart_events (server_id, at, kind, message) VALUES (?, ?, 'warning', ?)")
      .run(id, warning.at, `Started without mods its world uses: ${warning.missing.join(', ')}.${warning.backup ? ` Backup: ${warning.backup}.` : ''}`);
  }

  private async bootServer(row: ServerRow, restore?: RestoreTarget, preRestoreSaveName?: string): Promise<void> {
    const id = row.id;
    if (restore && !serverFiles.saveExists(id, restore.saveName)) {
      throw new ValidationError(`Selected restore save "${restore.saveName}" is missing`);
    }
    if (restore && preRestoreSaveName !== undefined) {
      try {
        restore.preRestoreSave = await this.captureLibrarySave(id, preRestoreSaveName, true);
      } catch (err) {
        if (err instanceof ValidationError) throw new AppError(err.message, 400, 'PRE_RESTORE_SAVE_NAME');
        throw err;
      }
    }
    await logStage(managerLog, id, 'start network', () => this.docker.ensureNetwork());
    // The recorded save can go missing (deleted by hand, a botched restore, a
    // wizard step that pinned generate_new_save=0 before the upload landed) —
    // without this, the container starts looking for a file that isn't there and
    // dies with a raw Factorio-image error instead of a clear one. Fall back to
    // the newest save on disk: autosaves land in the same directory, so this is
    // usually the last autosave.
    if (!restore && row.generate_new_save === 0 && !serverFiles.saveExists(id, row.save_name)) {
      const fallback = serverFiles.latestSaveName(id);
      if (!fallback) {
        throw new ValidationError(
          `Save "${row.save_name}" not found for server "${row.name}", and no other saves exist to fall back to`,
        );
      }
      managerLog.warn(`${id}: save "${row.save_name}" missing; falling back to latest save "${fallback}"`);
      this.repo.update(id, { save_name: fallback } as never);
    }
    await logStage(managerLog, id, 'start preparation', async () => {
      const profile = await this.imageProfiles.forServer(row);
      await this.prepareServer(row, profile);
    });
    // A graceful shutdown writes progress back to the loaded ZIP. Keep a
    // user-owned source intact by letting the game write to an independent copy.
    const target = restore?.saveName ?? this.get(id).save_name;
    const origin = knownSaveOrigins(this.db, id).get(target);
    let staged: string | undefined;
    if ((restore || !row.generate_new_save) && (origin === 'manual' || origin === 'uploaded')) {
      staged = this.copyWorkingSave(id, serverFiles.savePath(id, target), 'world');
      restore = restore ? { ...restore, saveName: staged }
        : { saveName: staged, source: 'Save ' + target, sourceSerial: null, continueRun: true };
    }
    try {
      const containerId = await logStage(managerLog, id, 'start container', () => this.startWithFreePorts(id, restore));
      try {
        if (restore) await this.waitForRestore(id);
        this.finishStart(id, containerId, restore, true);
      } catch (err) {
        if (err instanceof RestoreLoadFailed) await this.discardFailedRestore(id);
        throw err;
      }
    } catch (err) {
      if (staged && this.get(id).save_name !== staged &&
          !this.hasBootIntent(id)) {
        serverFiles.deleteSave(id, staged);
        this.forgetWorkingSave(id, staged);
      }
      throw err;
    }
    this.cleanWorkingSaves(id);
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
        `Could not download ${failed.length} mod(s) this server needs:\n` +
          failed.map((f) => `  • ${f.name}: ${f.error}`).join('\n'),
      );
    }
    // Refuse a mod set the game will reject. Without this the container exits(1)
    // ~7ms in and `unless-stopped` restarts it forever, with the only explanation
    // buried in the container log — and on a server with no save yet the failure
    // happens during `--create`, so no map is ever generated.
    const problems = validateModSet(serverFiles.readModList(id), this.mods.installedMods(id), profile);
    if (problems.length > 0) throw new ValidationError(describeProblems(problems));
    // Custom map-gen settings (if any) written to config/ so the image's `--create`
    // (GENERATE_NEW_SAVE=true, or first start with no saves) honours them; also heals
    // any stale incomplete map-settings.json left by an earlier build.
    serverFiles.writeMapGenSettings(row, await this.fullMapSettings(row));
    // The image reads its RCON password from config/rconpw (ignoring the env var),
    // so write our stored password there so the manager can authenticate.
    serverFiles.writeRconPassword(id, row.rcon_password);
    // Effective whitelist / admin list = global ∪ per-server. Written each start.
    serverFiles.writeWhitelist(id, this.effectiveWhitelist(id));
    serverFiles.writeAdminlist(id, this.effectiveAdminlist(id));
    const follows = row.modpack_mounted === 1;
    this.starting.set(id, {
      at: new Date().toISOString(),
      template: follows ? (row.applied_modpack_id ?? null) : null,
      folder: follows ? (row.mods_folder ?? row.applied_modpack_id ?? null) : null,
      tag: row.factorio_tag ?? '',
      config: follows ? (row.template_config_json ?? null) : null,
      parts: this.startParts(row, follows ? (row.template_config_json ?? null) : null),
    });
  }

  private finishStart(id: string, containerId: string, restore: RestoreTarget | undefined, running: boolean): void {
    const previous = restore?.recoverySave && kvGet(this.db, 'image-update-recovery:' + id);
    this.db.transaction(() => {
      if (restore?.imageId) this.requireImagePhase(id, restore, 'booting', containerId);
      if (restore) {
        if (restore.recoverySave) kvSet(this.db, 'image-update-recovery:' + id, JSON.stringify(restore.recoverySave));
        this.repo.update(id, { save_name: restore.saveName, generate_new_save: 0 });
        if (!restore.continueRun) {
          this.saveHistory.recordRestore(
            id, restore.source, restore.sourceSerial, restore.selection?.retain ?? [], this.historyKeep(id), restore.preRestoreSave,
          );
        }
        if (restore.imageId) this.clearImageUpdate(id);
        else this.clearBootIntent(id);
      }
      kvSet(this.db, 'active-save:' + id, this.get(id).save_name);
      this.db.prepare('DELETE FROM kv WHERE key IN (?, ?)').run('replaced-active:' + id, 'pending-stopped-image:' + id);
      this.repo.setStatus(id, running ? 'running' : 'stopped', containerId);
      this.repo.setDesiredState(id, 'running');
      const applied = this.starting.get(id);
      if (applied) {
        this.repo.update(id, { applied_json: JSON.stringify(applied) } as never);
        this.db.prepare('DELETE FROM server_restarts WHERE server_id = ?').run(id);
      }
      this.starting.delete(id);
    })();
    if (previous) {
      const prior = JSON.parse(previous) as SaveReference;
      if (prior.revision === saveRevision(id, prior.name)) {
        serverFiles.deleteSave(id, prior.name);
        recordSaveOrigin(this.db, id, prior.name, null);
      }
    }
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
  private async startWithFreePorts(id: string, restore?: RestoreTarget, outgoingContainerId?: string): Promise<string> {
    const blocked = new Set(await this.docker.hostPortsInUse(id));
    let retrySelection: RestoreSelection | undefined;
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

      if (restore?.selection) {
        const serial = restore.sourceSerial!;
        if (retrySelection) {
          this.validateRestore(id, serial, retrySelection, 'retry');
        } else {
          retrySelection = await this.stopForCheckpointRestore(id, serial, restore.selection);
        }
      }
      // An archive-copy failure must surface while the outgoing game can still run.
      if (!restore?.selection) this.saveHistory.sync(id, this.historyKeep(id));
      if (restore?.imageId) {
        this.checkImageUpdateShutdown();
        this.requireImagePhase(id, restore, 'prepared');
        if (outgoingContainerId && attempt === 1) await this.docker.removeStopped(outgoingContainerId);
      } else {
        if (restore) this.clearImageUpdate(id);
        await this.docker.remove(id);
      }
      this.repo.setStatus(id, 'stopped');
      // Attribute any last slot rotation to the outgoing run before a named restore.
      if (restore) {
        if (!restore.selection) {
          this.saveHistory.sync(id, this.historyKeep(id));
          restore.sourceSerial = this.saveHistory.serialForSlot(id, restore.saveName);
        }
        row = { ...row, save_name: restore.saveName, generate_new_save: 0 };
      }
      const containerId = await this.docker.createContainer(row, serverFiles.hostDir(id), restore?.imageId, restore?.imageUpdateId);
      if (restore?.imageId) {
        this.requireImagePhase(id, restore, 'prepared');
        this.recordImageBoot(id, containerId, restore);
      } else if (restore) {
        this.db.prepare('INSERT INTO history_boot_intents (server_id, container_id, target_json) VALUES (?, ?, ?)')
          .run(id, containerId, JSON.stringify(restore));
      }
      try {
        if (restore?.imageId) {
          this.checkImageUpdateShutdown();
          await this.startTracked(id, containerId);
          this.checkImageUpdateShutdown();
        } else {
          await this.docker.start(id);
        }
        return containerId;
      } catch (err) {
        const conflicts = conflictingHostPorts(err);
        // A lost response may mean Docker started the game. Recovery inspects
        // that container before deciding whether to commit or discard the restore.
        if (conflicts.length === 0) throw err;
        if (restore?.imageId) {
          // Persist the retry before removing this rejected container.
          this.db.prepare("UPDATE pending_image_updates SET phase = 'prepared' WHERE server_id = ?").run(id);
          await this.docker.removeStopped(containerId);
        } else if (restore) await this.discardFailedRestore(id);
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
    return this.withLifecycle(id, () => this.generateSave(id, persistentSaveName(saveName)));
  }

  private async generateSave(id: string, name: string): Promise<{ name: string }> {
    const row = this.get(id);
    const cs = await this.docker.status(id);
    if (cs.running) {
      throw new ValidationError('Stop the server before creating a save');
    }
    if (serverFiles.saveExists(id, name)) {
      throw new ValidationError(`A save named "${name}" already exists`);
    }
    serverFiles.ensureDirs(id);
    // The one-shot overrides the entrypoint and invokes the binary directly, so the
    // image's own map-gen handling (incl. copying example configs) doesn't run. Write
    // our custom map-gen file (if the server has one) and pass it explicitly. We don't
    // pass --map-settings: omitting it uses Factorio's built-in, version-correct
    // defaults (a hand-written file risks the strict-schema crash).
    serverFiles.writeMapGenSettings(row, await this.fullMapSettings(row));
    const args = ['--create', `/factorio/saves/${name}.zip`];
    if (row.map_gen_settings_json) {
      args.push('--map-gen-settings', '/factorio/config/map-gen-settings.json');
    }
    if (row.map_settings_json) {
      args.push('--map-settings', '/factorio/config/map-settings.json');
    }
    const { exitCode, logs } = await this.docker.runOneShot(row, serverFiles.hostDir(id), args, 120_000, {
      what: 'Creating a new save', why: row.name, loses: 'The unfinished save will be lost.',
    });
    if (exitCode !== 0 || !serverFiles.saveExists(id, name)) {
      throw new DockerError(`save generation failed (exit ${exitCode}): ${logs.slice(-500)}`);
    }
    this.forgetWorkingSave(id, name);
    recordSaveOrigin(this.db, id, name, 'manual');
    return { name };
  }

  /**
   * Restore the server onto a given save: select it (don't generate a new one) and
   * (re)start so it loads immediately. Starts the server if it was stopped, restarts
   * it if running. Optionally capture live progress before replacing the game.
   */
  async restoreFromSave(id: string, saveName: string, preRestoreSaveName?: string): Promise<ServerRow> {
    return this.withLifecycle(id, async () => {
      this.get(id);
      const name = sanitizeName(saveName);
      await this.startServer(id, { saveName: name, source: `Save ${name}`, sourceSerial: null }, preRestoreSaveName);
      return this.get(id);
    }, true);
  }

  /**
   * Render a map preview PNG for the given settings (or the server's saved ones) via
   * a throwaway one-shot. Runs the binary with `--generate-map-preview`, mounting the
   * server's data dir (so its mods resolve), and returns the PNG bytes. Preview-only:
   * writes to a scratch dir, never touches the real save/config.
   */
  async previewMap(
    id: string,
    opts: { mapGen?: Record<string, unknown>; planet?: string; seed?: number; size?: number } = {},
  ): Promise<Buffer> {
    const row = this.get(id);
    serverFiles.ensureDirs(id);
    const settings = opts.mapGen ?? serverFiles.getMapGenSettings(row);
    const settingsPath = serverFiles.writePreviewSettings(id, settings);
    const size = Math.min(2048, Math.max(256, Math.floor(opts.size ?? 1024)));
    const args = [
      '--generate-map-preview',
      serverFiles.previewOutContainerPath(),
      '--map-preview-size',
      String(size),
      '--map-gen-settings',
      settingsPath,
    ];
    // Non-Nauvis planets (Vulcanus, Fulgora, …) only exist with Space Age loaded, so
    // enable it per game mode and mount the mod dir. Nauvis previews keep the original
    // bundled-defaults path untouched (no regression).
    const planet = opts.planet;
    if (planet && planet !== 'nauvis') {
      await this.applyGameModeMods(row);
      args.push('--mod-directory', '/factorio/mods');
    }
    if (planet) args.push('--map-preview-planet', planet);
    if (opts.seed !== undefined && Number.isFinite(opts.seed)) args.push('--map-gen-seed', String(Math.floor(opts.seed)));
    const { exitCode, logs } = await this.docker.runOneShot(row, serverFiles.hostDir(id), args, 90_000, { what: 'Drawing a map preview', why: row.name });
    if (exitCode !== 0) {
      throw new DockerError(`map preview failed (exit ${exitCode}): ${logs.slice(-500)}`);
    }
    return serverFiles.readPreview(id);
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
      throw new ValidationError('Not a valid Factorio map exchange string (expected >>>…<<<)');
    }
    serverFiles.ensureDirs(id);
    serverFiles.writeDecoderScenario(id, s.replace(/[\r\n]/g, ''));
    const { logs } = await this.docker.runOneShot(
      row,
      serverFiles.hostDir(id),
      ['--start-server-load-scenario', 'ftm-decode', '--server-settings', '/factorio/.import/server-settings.json'],
      60_000,
      { what: 'Reading a map string', why: row.name },
    );
    const json = extractMarker(logs);
    if (!json) {
      if (/FTM_ERR:/.test(logs)) {
        throw new ValidationError(
          "Couldn't decode that exchange string — it may reference mods this server doesn't have, or be from a different Factorio version.",
        );
      }
      throw new DockerError(`exchange decode failed: ${logs.slice(-400)}`);
    }
    const data = JSON.parse(json) as { map_gen_settings?: Record<string, unknown>; map_settings?: Record<string, unknown> };
    if (!data.map_gen_settings) throw new DockerError('decode produced no map_gen_settings');
    return { mapGen: data.map_gen_settings, mapSettings: data.map_settings ?? {} };
  }

  /**
   * A save's map exchange string, so a new server can start a world with the same settings.
   * Loads a copy of the save for a moment with the draft's mods and a helper mod; the save
   * itself isn't kept.
   */
  async exchangeStringFromSave(id: string, save: Buffer): Promise<string> {
    const row = this.getDraft(id);
    let version = '';
    try {
      version = readSaveHeaderFromZip(save).gameVersion;
    } catch (err) {
      throw new ValidationError(`Not a Factorio save: ${(err as Error).message}`);
    }
    serverFiles.ensureDirs(id);
    const series = version.split('.').slice(0, 2).join('.');
    const reader = serverFiles.writeSaveReader(id, save, series);
    try {
      const { logs } = await this.docker.runOneShot(
        row,
        serverFiles.hostDir(id),
        ['--start-server', reader.save, '--server-settings', reader.settings, '--mod-directory', reader.mods],
        180_000,
        { what: 'Reading a save\'s map string', why: row.name || 'New server' },
      );
      const s = extractMarker(logs);
      if (s?.startsWith('>>>')) return s;
      if (/newer|version/i.test(logs) && !/FTM_ERR/.test(logs)) {
        throw new ValidationError(`This save is from Factorio ${version}, which is newer than the template runs, so it can't be read.`);
      }
      throw new ValidationError("Couldn't pull the map exchange string from this save.");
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
      { what: 'Reading map settings', why: row.name },
    );
    const json = extractMarker(logs);
    if (!json) throw new DockerError(`map-gen baseline failed: ${logs.slice(-400)}`);
    const data = JSON.parse(json) as { map_gen_settings?: Record<string, unknown>; map_settings?: Record<string, unknown> };
    if (!data.map_gen_settings) throw new DockerError('baseline produced no map_gen_settings');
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
      ],
      60_000,
      { what: 'Making a map string', why: row.name },
    );
    const str = extractMarker(logs);
    if (!str || !str.startsWith('>>>')) throw new DockerError(`exchange encode failed: ${logs.slice(-400)}`);
    return str.trim();
  }

  // ---- Backups ----

  private async withCurrentWorld<T>(id: string, consume: (file: string, source: string) => T, liveOnly = false): Promise<T> {
    const row = this.get(id);
    const active = this.activeSaveName(row);
    const working = active && this.db.prepare('SELECT 1 FROM history_working_saves WHERE server_id=? AND save_name=?').get(id, active);
    const label = active && !working ? active : hasSubdomain(row.subdomain) ? row.subdomain : sanitizeName(row.name) || row.id;
    if ((await this.docker.status(id)).running) {
      return withLiveSave(row, this.rcon, file => consume(file, label));
    }

    if (liveOnly) {
      throw new AppError('The server is no longer running. Review the restore before continuing.', 409, 'SERVER_STOPPED');
    }

    // Only the actual boot file can contain the save Factorio made on shutdown.
    // Compare it with checkpoints from the same run.
    const latest = this.saveHistory.latestInCurrentRun(id, this.historyKeep(id));
    const replaced = active && kvGet(this.db, 'replaced-active:' + id) === active &&
      knownSaveOrigins(this.db, id).get(active) === 'uploaded';
    if (active && !replaced) {
      const file = serverFiles.savePath(id, active);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (stat?.isFile() && stat.size > 0 && (!latest || Math.floor(stat.mtimeMs) > latest.at)) {
        return consume(file, label);
      }
    }
    if (latest?.file) return consume(latest.file, latest.name);
    throw new ValidationError('Cannot identify a saved copy of the current world. Start the server to capture it.');
  }

  async captureSave(id: string, requested: string): Promise<{ name: string }> {
    const { name } = await this.withLifecycle(id, () => this.captureLibrarySave(id, requested));
    return { name };
  }

  /** Publish a manual save while the caller holds the lifecycle lock. */
  private async captureLibrarySave(id: string, requested: string, liveOnly = false): Promise<SaveReference> {
    if (requested.length > 100) throw new ValidationError('Save names can be at most 100 characters long.');
    const name = persistentSaveName(requested);
    const row = this.get(id);
    const destination = serverFiles.savePath(id, name);
    const duplicate = () => new ValidationError(`A save named "${name}" already exists`);
    if (fs.existsSync(destination)) throw duplicate();
    if ([row.save_name, this.activeSaveName(row)].some(reserved => reserved && serverFiles.savePath(id, reserved) === destination)) {
      throw new ValidationError('Choose a different name. This file is reserved as a server boot target.');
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
        if (!revision) throw new Error('The captured save disappeared before it could be published.');
        this.db.transaction(() => {
          this.forgetWorkingSave(id, name);
          recordSaveOrigin(this.db, id, name, 'manual');
        })();
        return { name, revision };
      } catch (err) {
        fs.rmSync(destination, { force: true });
        throw err;
      }
    }, liveOnly);
  }

  async backupNow(
    id: string,
    saveName?: string,
    kind: 'manual' | 'auto' = 'manual',
  ): Promise<{ name: string; source: string }> {
    return this.withLifecycle(id, async () => {
      const row = this.get(id);
      const save = (file: string, source: string) => ({
        name: serverFiles.backupSave(id, source, kind, file), source,
      });
      const stage = kind === 'auto' ? 'scheduled backup capture' : 'manual backup capture';
      const result = await logStage(backupLog, row.id, stage, async () =>
        saveName !== undefined ? save(serverFiles.savePath(id, saveName), sanitizeName(saveName))
          : this.withCurrentWorld(id, save),
      );
      if (kind === 'auto') {
        serverFiles.pruneScheduledBackups(id, row.backup_keep, result.name);
        kvSet(this.db, `backup_last_${id}`, String(Date.now()));
      }
      return result;
    });
  }

  listBackups(id: string) {
    this.get(id);
    return serverFiles.listBackups(id);
  }

  deleteBackup(id: string, name: string): void {
    this.get(id);
    serverFiles.deleteBackup(id, name);
  }

  async restoreBackup(id: string, name: string, preRestoreSaveName?: string): Promise<string> {
    return this.withLifecycle(id, async () => {
      this.get(id);
      this.saveHistory.sync(id, this.historyKeep(id));
      const backup = serverFiles.backupPath(id, name);
      if (!fs.existsSync(backup)) throw new NotFoundError(`Backup "${name}"`);
      return this.startArchivedWorld(id, backup, 'backup-restore', { source: `Backup ${name}`, sourceSerial: null }, preRestoreSaveName);
    }, true);
  }

  /** Run scheduled backups for any auto-backup server whose interval has elapsed. */
  async runDueBackups(): Promise<void> {
    const now = Date.now();
    for (const row of this.repo.list()) {
      if (row.auto_backup !== 1) continue;
      const last = Number(kvGet(this.db, `backup_last_${row.id}`) ?? 0);
      if (now - last < row.backup_interval_minutes * 60_000) continue;
      try {
        const { name } = await this.backupNow(row.id, undefined, 'auto');
        backupLog.info(`auto-backed up ${row.name} (${row.id}): ${name}`);
      } catch (err) {
        backupLog.warn(`auto-backup of ${row.id} failed`, { error: err });
      }
    }
  }

  async stop(id: string): Promise<void> {
    return this.withLifecycle(id, async () => {
      this.get(id);
      const interrupted = this.pendingImage(id);
      if (interrupted) {
        // Persist cancellation before Docker can stop the game or lose its reply.
        this.db.transaction(() => {
          this.clearImageUpdate(id);
          this.repo.setDesiredState(id, 'stopped');
        })();
      }
      await this.rcon.disconnect(id);
      const state = interrupted && await this.docker.status(id);
      if (!state || state.exists) await this.docker.stop(id);
      this.repo.setStatus(id, 'stopped', state ? state.containerId ?? null : undefined);
      if (!interrupted) this.repo.setDesiredState(id, 'stopped');
      this.saveHistory.sync(id, this.historyKeep(id));
    }, true);
  }

  /** Ordinary servers can resume while interrupted restores are being reconciled. */
  async reconcileStartupServers(resume: boolean): Promise<void> {
    const pending = this.interruptedServers();
    const servers = this.repo.list();
    const recovery = this.scanHistory({ captureAutosaves: false });
    await Promise.all([
      this.reconcileServerStatuses(servers.filter(row => !pending.has(row.id)), resume),
      recovery.then(() => {
        if (pending.size && !this.historyStopping) {
          return this.reconcileServerStatuses(this.repo.list().filter(row => pending.has(row.id)), resume);
        }
      }),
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

  private activeImageServer(id: string): ServerRow {
    const row = this.get(id);
    if (row.lifecycle !== 'active') throw new NotFoundError('Server');
    return row;
  }

  async checkImageUpdate(id: string, signal?: AbortSignal) {
    const image = this.docker.imageFor(this.activeImageServer(id));
    await this.docker.pullImage(image, signal);
    const target = await this.docker.imageIdentity(image, { pullIfMissing: false });
    if (!target) throw new DockerError(`Cannot inspect the pulled image ${image}`);
    const current = await this.docker.status(id);
    const currentId = current.imageId ?? null;
    if (current.exists && !currentId) throw new DockerError('Cannot identify the current container image');
    const currentVersion = current.factorioVersion ?? (currentId
      ? (await this.docker.imageIdentity(currentId, { pullIfMissing: false }))?.factorioVersion
      : undefined);
    if (this.docker.imageFor(this.get(id)) !== image) {
      throw new AppError('The configured image changed. Check again.', 409, 'IMAGE_CHANGED');
    }
    return {
      image, currentId, targetId: target.id, currentVersion, targetVersion: target.factorioVersion,
      available: currentId !== null ? currentId !== target.id : !!kvGet(this.db, 'pending-stopped-image:' + id),
      running: current.running,
    };
  }

  private async prepareFinalImage(id: string, containerId: string, stopped: ContainerStatus, intent: StoppingImageUpdate): Promise<RestoreTarget> {
    if (stopped.containerId !== containerId || stopped.imageId !== intent.outgoingImage || stopped.running ||
        stopped.state !== 'exited' || stopped.startedAt !== intent.startedAt) {
      throw new DockerError('Could not verify a clean shutdown of the original container');
    }
    const logs = await this.docker.logs(id, 2000, stopped);
    const signal = /^\s*\d+\.\d+ Quitting: signal\.\s*$/gm;
    const lastSignal = [...logs.matchAll(signal)].at(-1)?.index;
    const shutdown = lastSignal === undefined ? '' : logs.slice(lastSignal);
    const save = [...shutdown.matchAll(/^\s*\d+\.\d+ Info MainLoop\.cpp:\d+: Saving map as \/factorio\/saves\/(.+)\.zip\s*$/gm)].at(-1);
    const afterSave = save ? shutdown.slice(save.index + save[0].length) : '';
    // The entrypoint can terminate the process during multiplayer teardown, after the save
    // has finished but before Goodbye. Require both game milestones in order for that case.
    const progress = /^\s*\d+\.\d+ Info MainLoop\.cpp:\d+: Saving progress: 100(?:\.0+)?%\s*$/m.exec(afterSave);
    const disconnected = /^\s*\d+\.\d+ Info ServerMultiplayerManager\.cpp:\d+: Disconnecting multiplayer connection\.\s*$/m.exec(afterSave);
    const finishedSaving = progress && disconnected && progress.index < disconnected.index &&
      !/^\s*\d+\.\d+ Error /m.test(afterSave.slice(0, disconnected.index));
    const goodbye = /^\s*\d+\.\d+ Goodbye\s*$/m.test(afterSave);
    const cleanExit = !stopped.oomKilled && (stopped.exitCode === 0 || (stopped.exitCode === 143 && (goodbye || finishedSaving)));
    await this.rcon.disconnect(id);
    this.requireImagePhase(id, intent, 'stopping', containerId);
    const active = intent.saveName;
    const after = saveRevision(id, active);
    if (!cleanExit || save?.[1] !== sanitizeName(active) || !after || intent.beforeRevision === after ||
        !isCompleteZip(serverFiles.savePath(id, active))) {
      throw new DockerError(`Could not verify the shutdown save "${active}"`);
    }
    const saveName = this.copyWorkingSave(id, serverFiles.savePath(id, active), 'world');
    const target: RestoreTarget = {
      saveName, source: 'Image update', sourceSerial: null, continueRun: true, imageId: intent.imageId,
      recoverySave: intent.recoverySave, imageUpdateId: intent.imageUpdateId, finalRevision: saveRevision(id, saveName),
    };
    this.db.transaction(() => {
      this.repo.setStatus(id, 'stopped', containerId);
      this.repo.update(id, { save_name: saveName, generate_new_save: 0 });
      this.db.prepare("UPDATE pending_image_updates SET phase = 'prepared', target_json = ? WHERE server_id = ?")
        .run(JSON.stringify(target), id);
    })();
    return target;
  }

  private recordImageBoot(id: string, containerId: string, target: RestoreTarget): void {
    if (this.historyStopping && this.config.stopServersOnShutdown) target.resumeAfterShutdown = true;
    this.db.prepare(`UPDATE pending_image_updates SET phase = 'booting', container_id = ?, target_json = ?
      WHERE server_id = ?`).run(containerId, JSON.stringify(target), id);
  }

  private async recoverImageUpdate(id: string, pending: PendingImageUpdate): Promise<void> {
    let target = JSON.parse(pending.target_json) as RestoreTarget;
    const row = this.get(id);
    const outgoing = target as StoppingImageUpdate;
    const selected = pending.phase === 'stopping' ? outgoing.selectedSave : target.saveName;
    const generate = pending.phase === 'stopping' ? outgoing.generateNewSave : 0;
    // A v17 operator may restore another world, change the next boot selection, or
    // upload new bytes under the same filename. Factorio's writes invalidate a
    // file's recorded upload revision, so a current upload is distinguishable.
    const uploaded = knownSaveOrigins(this.db, id).get(target.saveName) === 'uploaded' &&
      (pending.phase !== 'stopping' || saveRevision(id, target.saveName) !== outgoing.beforeRevision);
    if (row.desired_state !== 'stopped' || row.save_name !== selected || row.generate_new_save !== generate || uploaded) {
      this.clearImageUpdate(id);
      return;
    }
    const state = await this.docker.status(id);
    if (this.historyStopping) return;
    this.requireImagePhase(id, target, pending.phase, pending.container_id);
    if (pending.phase === 'booting') {
      await this.recoverImageBoot(id, pending, target, state);
      return;
    }
    if (pending.phase === 'stopping') {
      if (state.containerId !== pending.container_id) {
        this.clearImageUpdate(id);
        return;
      }
      // A stop request can still be in flight. Reissuing it could disconnect players
      // who joined after a scheduled update checked the server was empty.
      if (state.running) return;
      target = await this.prepareFinalImage(id, pending.container_id, state, target as StoppingImageUpdate);
    }
    if (this.historyStopping) return;
    if (state.exists && state.containerId !== pending.container_id) {
      // Docker may have accepted create just before the process lost its response.
      // A container created by an operator on v17 has no matching operation label.
      if (target.imageUpdateId && state.imageUpdateId === target.imageUpdateId &&
          state.imageId === target.imageId && state.saveName === target.saveName && state.containerId) {
        this.recordImageBoot(id, state.containerId, target);
        await this.recoverHistoryBoot(id);
      } else {
        this.clearImageUpdate(id);
      }
      return;
    }
    if (state.running || !target.finalRevision || target.finalRevision !== saveRevision(id, target.saveName)) {
      throw new DockerError('The verified shutdown world or container changed. Stop the server or restore a save to cancel recovery.');
    }
    await this.startWithFreePorts(id, target, state.containerId);
    if (!this.historyStopping) await this.recoverHistoryBoot(id);
  }

  private async recoverImageBoot(id: string, pending: PendingImageUpdate, target: RestoreTarget, state: ContainerStatus): Promise<void> {
    if (state.containerId !== pending.container_id || state.imageId !== target.imageId) {
      this.clearImageUpdate(id);
      return;
    }
    const resumed = target.resumeAfterShutdown && state.state === 'exited' &&
      (state.exitCode === 0 || state.exitCode === 143);
    if (state.state === 'created' || resumed) {
      if (state.startError || (state.saveName && state.saveName !== target.saveName) ||
          !serverFiles.saveExists(id, target.saveName) ||
          (state.state === 'created' && target.finalRevision && saveRevision(id, target.saveName) !== target.finalRevision)) {
        throw new DockerError('Cannot verify the replacement boot file. Stop the server or restore a save to cancel recovery.');
      }
      if (resumed) {
        const logs = await this.docker.logs(id, 2000, state);
        if (this.historyStopping) return;
        this.requireImagePhase(id, target, 'booting', state.containerId);
        try {
          this.verifyHostedWorld(logs, target.saveName);
        } catch (err) {
          this.clearImageUpdate(id);
          throw err;
        }
      }
      await this.startTracked(id, state.containerId);
      if (resumed && !this.historyStopping) {
        this.requireImagePhase(id, target, 'booting', state.containerId);
        delete target.resumeAfterShutdown;
        this.recordImageBoot(id, state.containerId, target);
      }
      return;
    }
    if (!state.running || state.restartCount) {
      this.clearImageUpdate(id);
      managerLog.warn(`Image update for ${id} did not reach hosting. Recovery save: ${target.recoverySave?.name}`);
      return;
    }
    const logs = await this.docker.logs(id, 2000, state);
    if (this.historyStopping) return;
    this.requireImagePhase(id, target, 'booting', state.containerId);
    if (!hostingPatterns.some(pattern => pattern.test(logs))) {
      const started = Date.parse(state.startedAt ?? '');
      if (Number.isFinite(started) && Date.now() - started < 180_000) return;
      this.clearImageUpdate(id);
      managerLog.warn(`Cannot verify the hosted world for ${id}. Recovery save: ${target.recoverySave?.name}`);
      return;
    }
    try {
      this.verifyHostedWorld(logs, target.saveName);
    } catch (err) {
      if (err instanceof ImageWorldUnverified) await this.handleUnverifiedWorld(id, state.containerId, err);
      throw err;
    }
    this.finishStart(id, state.containerId, target, true);
    this.cleanWorkingSaves(id);
  }

  async applyImageUpdate(id: string, targetId: string, beforeStop?: (running: boolean) => Promise<void>): Promise<void> {
    return this.withLifecycle(id, async () => {
      const row = this.activeImageServer(id);
      const image = this.docker.imageFor(row);
      const requireTarget = async () => {
        const target = await this.docker.imageIdentity(image, { pullIfMissing: false });
        if (!target || target.id !== targetId || this.docker.imageFor(this.get(id)) !== image) {
          throw new AppError('The selected image changed. Check again before applying.', 409, 'IMAGE_CHANGED');
        }
      };
      await requireTarget();
      const current = await this.docker.status(id);
      const pendingStopped = kvGet(this.db, 'pending-stopped-image:' + id);
      if (current.exists ? !current.containerId || !current.imageId : !pendingStopped) {
        throw new ValidationError('Start this server once before applying an image update.');
      }
      if (current.imageId === targetId) return;
      await this.docker.ensureNetwork();
      const profile = await this.imageProfiles.peekImage(targetId);
      if (!profile) throw new DockerError('The checked image is no longer available locally. Check again.');
      await this.prepareServer(row, profile);
      if (!current.running) {
        await requireTarget();
        await beforeStop?.(false);
        // A crashed manager or a failed create can retry this stopped replacement.
        this.db.transaction(() => {
          kvSet(this.db, 'pending-stopped-image:' + id, targetId);
          this.repo.setDesiredState(id, 'stopped');
        })();
        if (current.containerId) await this.docker.removeStopped(current.containerId);
        this.repo.setStatus(id, 'stopped', null);
        const replacement = await this.docker.createContainer(row, serverFiles.hostDir(id), targetId);
        this.db.transaction(() => {
          this.repo.setStatus(id, 'stopped', replacement);
          this.db.prepare('DELETE FROM kv WHERE key = ?').run('pending-stopped-image:' + id);
        })();
        return;
      }

      if (!current.containerId) throw new DockerError('Cannot identify the running container');
      const active = current.saveName || this.activeSaveName(row);
      if (!active) throw new ValidationError('Cannot identify the active world for this image update.');
      const capture = await this.captureLibrarySave(id, 'image-update-recovery-' + randomUUID(), true);
      let before: string | undefined;
      try {
        await requireTarget();
        const live = await this.docker.status(id);
        if (!live.running || live.containerId !== current.containerId || live.startedAt !== current.startedAt) {
          throw new AppError('The running container changed during the image update. Check again.', 409, 'CONTAINER_CHANGED');
        }
        this.saveHistory.sync(id, this.historyKeep(id));
        before = saveRevision(id, active);
        await beforeStop?.(true);
        this.checkImageUpdateShutdown();
      } catch (err) {
        serverFiles.deleteSave(id, capture.name);
        recordSaveOrigin(this.db, id, capture.name, null);
        throw err;
      }

      const intent: StoppingImageUpdate = {
        saveName: active, source: 'Image update', sourceSerial: null, continueRun: true, imageId: targetId,
        imageUpdateId: randomUUID(), recoverySave: capture, beforeRevision: before,
        outgoingImage: current.imageId!, startedAt: current.startedAt,
        selectedSave: row.save_name, generateNewSave: row.generate_new_save,
      };
      this.db.transaction(() => {
        this.repo.setDesiredState(id, 'stopped');
        this.db.prepare(`INSERT INTO pending_image_updates (server_id, phase, container_id, target_json)
          VALUES (?, 'stopping', ?, ?)`).run(id, current.containerId!, JSON.stringify(intent));
        if (kvGet(this.db, 'active-save:' + id) === undefined) kvSet(this.db, 'active-save:' + id, active);
      })();
      try {
        await this.docker.stopForImageUpdate(current.containerId);
        const stopped = await this.docker.status(id);
        const target = await this.prepareFinalImage(id, current.containerId, stopped, intent);
        const replacement = await this.startWithFreePorts(id, target, current.containerId);
        try {
          await this.waitForRestore(id, target, replacement);
          this.checkImageUpdateShutdown();
        } catch (err) {
          if (err instanceof RestoreLoadFailed) this.clearImageUpdate(id);
          if (err instanceof ImageWorldUnverified) await this.handleUnverifiedWorld(id, replacement, err);
          throw err;
        }
        this.finishStart(id, replacement, target, true);
        this.cleanWorkingSaves(id);
      } catch (err) {
        // An interrupted Docker response can leave a graceful shutdown still in flight.
        // Keep automatic resume off until the stored final world can be trusted.
        const state = await this.docker.status(id).catch(() => undefined);
        if (state) this.repo.setStatus(id, containerStatusLabel(state));
        const message = `${(err as Error).message}. Recovery save "${capture.name}" is available in Saves.`;
        if (err instanceof AppError) throw new AppError(message, err.status, err.code);
        throw new DockerError(message);
      }
    });
  }

  async restart(id: string): Promise<void> {
    // Full recreate to pick up any config changes.
    await this.start(id);
  }

  async delete(id: string): Promise<void> {
    return this.withLifecycle(id, () => this.deleteServer(id), true);
  }

  private async deleteServer(id: string): Promise<void> {
    const row = this.get(id);
    await this.rcon.disconnect(id);
    // Remove the container (best-effort; ignore if already gone).
    try {
      await this.docker.remove(id);
    } catch (err) {
      managerLog.warn('container remove during delete failed', { error: err });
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
      this.db.prepare('DELETE FROM kv WHERE key IN (?, ?)').run(
        'pending-stopped-image:' + id, 'image-update-recovery:' + id,
      );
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
