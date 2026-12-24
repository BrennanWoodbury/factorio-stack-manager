export interface ApiKey {
  id: string;
  name: string;
  access: 'read' | 'write';
  createdAt: string;
}

export interface Server {
  id: string;
  name: string;
  subdomain: string;
  description: string;
  maxPlayers: number;
  gamePort: number;
  rconPort: number;
  saveName: string;
  generateNewSave: boolean;
  gameMode: string;
  hasFactorioCredentials: boolean;
  containerId: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
  appliedModpackId: string | null;
  /** The Server Template's name, or null when it has none. */
  templateName?: string | null;
  /** Where its files are on the host: saves, mods and settings. */
  folder?: string;
  /** In-game time as last read (every 10 minutes while running), and when. */
  playTime?: { seconds: number; at: string } | null;
  /** Runs on the modpack's shared mods folder. */
  modpackMounted?: boolean;
  factorioTag: string;
  autoRestart: boolean;
  autoRestartTemplates: boolean;
  autoRestartUpdates: boolean;
  /** Its world is made, so map generation settings no longer do anything. */
  hasWorld?: boolean;
  /** The timeline being played, and its branch when it has more than one. */
  playing?: { timeline: string; branch: string | null } | null;
  /** Bytes its own files take on disk: saves, autosaves and backups (not its template's mods). */
  diskBytes?: number;
  /** In Factorio's public server list, by its effective settings. This and the next two are missing when FSM couldn't read them. */
  public?: boolean;
  /** Players need a password to join. */
  hasPassword?: boolean;
  /** Players on its effective whitelist (global, template and its own); 0 lets anyone join. */
  whitelistCount?: number;
  /** Its last start left out mods its world uses, or started from an older save. */
  worldWarning?: {
    at: string;
    missing: string[];
    backup: string | null;
    /** Its world was saved in a newer Factorio than it runs, so it started from an older save. */
    olderWorld?: { saved: string; runs: string; started: string; kept: string };
  } | null;
  /** Whether this server gets Cloudflare DNS records at all. */
  dnsEnabled: boolean;
  backupKeepManual: number;
  overrides: {
    maxPlayers: boolean;
    autoRestart: boolean;
    autoRestartTemplates: boolean;
    autoRestartUpdates: boolean;
    backupKeepManual: boolean;
  };
  factorioImage?: string;
  connectHost?: string;
}

/** Raw map-gen-settings.json object (mirrors Factorio's schema). */
export type MapGenSettings = Record<string, unknown>;

/** New-server wizard flow. */
export type DraftSource = 'generate' | 'import' | 'save';

/** In-progress wizard state, persisted on the draft (resumable across restarts). */
export type NewServerFlow = 'quick' | 'import' | 'custom';

export interface DraftState {
  /** The Server Template the new server will use. */
  templateId?: string;
  /** A template picked that isn't set up for it yet, such as while its Factorio version downloads. */
  chosenTemplateId?: string | null;
  source: DraftSource;
  /** How the new-server flow was started. */
  flow?: NewServerFlow;
  step?: string;
  /** Import: the template made from the save; once its downloads end, the mods that couldn't be found. */
  importTemplateId?: string;
  importDone?: boolean;
  importMissing?: string[];
  importError?: string;
  name?: string;
  subdomain?: string;
  maxPlayers?: number;
  description?: string;
  factorioTag?: string;
  gameMode?: string;
  mapGen?: MapGenSettings;
  mapSettings?: MapGenSettings | null;
  mods?: ModEntry[];
  exchangeString?: string;
  /** The map string the world settings were decoded from; another string means they are stale. */
  decodedString?: string;
  /** The world was changed by hand; another template's default preset doesn't replace it. */
  mapGenEdited?: boolean;
  saveStaged?: boolean;
  saveFileName?: string;
  saveGameVersion?: string;
  saveScenario?: string;
  saveMods?: { name: string; version: string }[];
}

/** Draft summary for the "Continue new server" list. */
export interface DraftDto {
  id: string;
  source: DraftSource;
  step: string | null;
  name: string;
  subdomain: string;
  gameMode: string;
  /** The Server Template it will use, once chosen. */
  templateId?: string | null;
  /** A template made from its save, deleted with it. */
  importTemplateId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DraftResult {
  draft: DraftDto;
  state: DraftState;
}

/** Global server defaults (cascading, per-server overridable). */
/** FSM's timings and limits, from FSM Settings → Advanced. */
export interface AdvancedSettings {
  /** When the background jobs run, as cron schedules. */
  updateCheckSchedule: string;
  templateUpdateSchedule: string;
  playTimeSchedule: string;
  bookmarksSchedule: string;
  restartCountdownMinutes: number;
  restartDelayMinutes: number;
  testRunMinutes: number;
  previewIdleMinutes: number;
  previewsAtOnce: number;
  /** 1: world previews redraw by themselves as settings change; 0: only on Refresh. */
  autoPreviews: number;
  modDownloadsAtOnce: number;
  modDownloadAttempts: number;
  /** Archived autosaves kept for each timeline of a server's saves; at least 5. */
  autosavesKeptPerTree: number;
  /** 1: send the anonymous usage statistics. TELEMETRY_ENABLED=false or no collector keeps them off (TelemetryLock). */
  telemetry: number;
  /** The Docker image repository servers run, such as factoriotools/factorio; a server's version is the tag. */
  factorioImageRepo: string;
}
/** Why usage statistics can't be turned on: TELEMETRY_ENABLED=false, or no collector is set. */
export type TelemetryLock = 'env' | 'collector' | null;
export type ScheduleKey = 'updateCheckSchedule' | 'templateUpdateSchedule' | 'playTimeSchedule' | 'bookmarksSchedule';
export type AdvancedLimits = Record<Exclude<keyof AdvancedSettings, ScheduleKey | 'factorioImageRepo'>, { default: number; min: number; max: number }>;

export interface GlobalDefaults {
  maxPlayers: number;
  autoRestart: boolean;
  autoRestartTemplates: boolean;
  autoRestartUpdates: boolean;
  backupKeepManual: number;
  modpackId: string | null;
  modpackName: string | null;
}

/** Keys of the cascading scalar settings (match the backend). */
export type CascadeKey =
  | 'maxPlayers'
  | 'autoRestartTemplates'
  | 'autoRestartUpdates'
  | 'autoRestart'
  | 'backupKeepManual';

/** The single global Factorio.com account (token never returned). */
export interface FactorioAccount {
  username: string;
  hasToken: boolean;
  configured: boolean;
}

export interface MapGenTemplate {
  id: string;
  name: string;
  description: string;
  /** The Server Template it belongs to; null for the global list. */
  modpackId: string | null;
  modpackName?: string | null;
  /** Pre-made: it can be cloned, but not edited or deleted. */
  builtin?: boolean;
  createdAt: string;
  updatedAt: string;
  /** Included in listings so a settings object can be traced back to its template. */
  settings: MapGenSettings;
  /** Changed enemy, pollution and research settings. */
  mapSettings?: MapGenSettings | null;
  /** Every server made from this uses the seed in its settings. */
  seedLocked?: boolean;
  /** Locked seed: what changed since, so the world may differ. */
  seedChanges?: string[];
}
export type MapGenTemplateDetail = MapGenTemplate;


export interface ServerStatus {
  id: string;
  /** 'running' | 'stopped' | 'crashed' — 'crashed' means it keeps exiting and restarting. */
  status: string;
  running: boolean;
  /** Version from the image that backs the running container, when Docker exposes it. */
  factorioVersion?: string;
  startedAt?: string;
  /** Times Docker has restarted the container; non-zero means it has died. */
  restartCount?: number;
  players?: { count: number; names: string[] };
  playersError?: string;
}

/**
 * What a Factorio image supports, read from the image's own bundled mods.
 * `known: false` means it hasn't been pulled yet — the UI must not draw
 * conclusions from that; start/Test & Create do the authoritative check.
 */
export interface FactorioImageInfo {
  known: boolean;
  image: string;
  gameVersion?: string;
  bundledMods?: string[];
  /** Game mode → why it can't run on this image. Absent key = supported. */
  modeIssues?: Record<string, string>;
  /** While it isn't here: how far its download is, and why the last one failed. */
  download?: ImageDownload | null;
  error?: string | null;
}

/** How far a Factorio image's download is. */
export interface ImageDownload {
  state: 'downloading' | 'unpacking';
  /** 0 to 100, of the download. */
  percent: number;
  received: number;
  /** Unknown until Docker has said the size of every part. */
  total: number | null;
}







export interface ModEntry {
  name: string;
  enabled: boolean;
  version?: string;
}

/** Something about a server's mod set that would stop the game loading it. */
export interface ModProblem {
  kind:
    | 'not-installed'
    | 'game-version'
    | 'missing-dependency'
    | 'disabled-dependency'
    | 'dependency-version'
    | 'conflict';
  mod: string;
  detail: string;
}

export interface CatalogEntry {
  /** Set when the search was for a Factorio version. */
  compatible?: boolean;
  name: string;
  title: string;
  owner: string;
  summary: string;
  downloadsCount: number;
  category: string;
  latestVersion?: string;
  factorioVersion?: string;
}

/** One dependency the user is being asked about before a mod is added. */
export interface ResolvedDependency {
  name: string;
  title: string;
  summary: string;
  downloadsCount: number;
  /** Version constraint as the mod author wrote it, e.g. ">= 0.14.0". Display only. */
  constraint?: string;
  /** The mod that pulled this in — the one being added, or a dependency of it. */
  via: string;
  /** Optional deps: `+`, which the game enables by default. */
  defaultEnabled?: boolean;
  /** Optional deps: `(?)`, hidden from the game's own mod GUI. */
  hidden?: boolean;
  /** Incompatible deps: whether the conflicting mod is already in the list. */
  installed?: boolean;
}

/** What adding one mod would pull in — the payload behind the approve/cancel dialog. */
export interface DependencyResolution {
  name: string;
  title: string;
  required: ResolvedDependency[];
  optional: ResolvedDependency[];
  incompatible: ResolvedDependency[];
  satisfied: string[];
  missing: string[];
  truncated: boolean;
}

export interface Modpack {
  id: string;
  name: string;
  description: string;
  factorioVersion: string;
  baseGame: 'vanilla' | 'space_age';
  factorioTag: string;
  published?: boolean;
  builtin?: boolean;
  /** Its mods are the Factorio.com account's mod portal bookmarks. */
  followsBookmarks?: boolean;
  /** Exact Factorio version its servers run. */
  runsVersion?: string | null;
  held?: { version: string; reason: string } | null;
  /** Don't look for newer releases of its mods. */
  ignoreModUpdates?: boolean;
  /** FSM tests and publishes newer mods, and new bookmarks, by itself. No effect while it ignores them. */
  automatedUpdates?: boolean;
  /** Where that stands, while there is something for it to publish. */
  autoUpdate?: { state: 'waiting' | 'testing' } | { state: 'failed'; reason: string; retries: boolean } | null;
  /** The World Gen Preset its new servers start with; null for the built-in Default. */
  defaultPresetId?: string | null;
  /** Newer releases of its mods the update job found; only on a live template. */
  modUpdates?: { checkedAt: string; updates: { name: string; from: string; to: string }[] } | null;
  /** How the account's bookmarks differ from its mods; only on the live Bookmarked Mods template. */
  bookmarkChanges?: { checkedAt: string; added: string[]; removed: string[] } | null;
  /** Mods flagged by either whose change its open draft doesn't have yet. */
  draftLacks?: string[];
  /** It has a draft or something flagged, by the backend's rule. The counters count these. */
  waiting?: boolean;
  /** Set on a draft: the live template it belongs to. */
  draftOf?: string | null;
  draftId?: string | null;
  templateCount: number;
  /** It sets some config of its own. */
  hasConfig?: boolean;
  /** Its new servers start with a World Gen Preset other than the built-in Default. */
  customDefaultPreset?: boolean;
  modCount: number;
  createdAt: string;
  updatedAt: string;
}

/** Planets and map sliders a pack's mods define, as reported by Factorio. */
export interface PackWorldGen {
  planets: { key: string; controls: { key: string; richness: boolean; category: string }[] }[];
}

export interface PackModStatus {
  name: string;
  state: 'downloaded' | 'downloading' | 'waiting' | 'missing' | 'failed' | 'canceled' | 'included' | 'disabled';
  version: string | null;
  /** Size of the downloaded file. */
  size?: number;
  /** Its zip is in the template's mods folder, so it can be downloaded. */
  file: boolean;
  /** Mods this one can't run without, when its file is here to say. */
  needs?: string[];
  error?: string;
  progress?: { received: number; total: number | null; bytesPerSecond: number; stalled: boolean; attempt: number };
}

export interface ModDetails {
  name: string;
  title: string;
  owner: string;
  summary: string;
  description: string;
  downloadsCount: number;
  thumbnail: string | null;
  homepage: string | null;
  source: string | null;
  portal: string;
  series: string | null;
  newest: { version: string; releasedAt: string | null } | null;
  dependenciesFor: string | null;
  dependencies: { name: string; kind: string; constraint: string | null }[];
}

export interface BuiltinMod {
  name: string;
  requires: string[];
  /** On by default with each base game. */
  vanilla: boolean;
  space_age: boolean;
}

export interface DownloadRecord {
  mod: string;
  version: string | null;
  startedAt: string;
  finishedAt: string;
  bytes: number;
  attempts: number;
  result: 'done' | 'failed' | 'canceled';
  error: string | null;
}

export interface PackDownloads {
  ready: boolean;
  working: boolean;
  done: number;
  total: number;
  error: string | null;
  /** The download of the Factorio version it runs; null once that is here. */
  factorio?: { tag: string; download: ImageDownload | null; error: string | null } | null;
  mods: PackModStatus[];
  /** Changes whenever what Factorio would load changes. */
  revision: string;
}

export interface TempContainer {
  id: string;
  what: string;
  why: string;
  loses?: string;
  startedAt: string;
  idle: boolean;
  stopsAt: string | null;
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

export interface PendingRestart {
  reasons: string[];
  state: 'pending' | 'counting' | 'canceled' | 'failed' | 'restarting';
  /** When a countdown ends. */
  at: string | null;
  error: string | null;
}

export interface RestartEvent {
  id: number;
  serverId: string;
  server: string;
  at: string;
  kind: 'countdown' | 'delayed' | 'canceled' | 'restarted' | 'failed' | 'warning';
  message: string;
}

/** Something that happened to a server, for its History tab. */
export interface ServerEvent {
  id: string;
  at: string;
  kind:
    | 'created' | 'start' | 'stop' | 'restart' | 'update' | 'failed'
    | 'settings' | 'mods' | 'template' | 'restore' | 'save' | 'backup' | 'players'
    | 'countdown' | 'delayed' | 'canceled' | 'warning';
  message: string;
  /** Admin, an API key, or FSM. */
  by: string;
}

/** Where a name on a server's whitelist, admin list or ban list comes from. Only the server's own can be removed on the server. */
export type NameSource = { from: 'server' | 'global' } | { from: 'template'; template: string };

/** Someone who has joined a server's world, or is on one of its lists. */
export interface PlayerEntry {
  name: string;
  joined: boolean;
  online: boolean;
  /** When FSM last saw them online; null when it never has. */
  lastOnline: string | null;
  admin: NameSource | null;
  whitelisted: NameSource | null;
  /** `waiting`: inherited, but the server hasn't been told yet. */
  banned: { reason: string | null; source: NameSource; waiting: boolean } | null;
}

export interface ServerPlayers {
  running: boolean;
  /** When the world's players were read; null when FSM doesn't know them. */
  at: string | null;
  /** Why they couldn't be read now; the list is then the last one read. */
  error: string | null;
  players: PlayerEntry[];
  whitelistCount: number;
  hasPassword: boolean;
}

/** Something that showed up under the bell, for FSM Settings → Notification History. */
export interface Notification {
  id: number;
  at: string;
  kind: 'error' | 'success' | 'info';
  message: string;
  /** Admin, an API key, or FSM. */
  by: string;
}

export interface Restarts {
  pending: Record<string, PendingRestart>;
  events: RestartEvent[];
}

/** Someone banned, and why; null for a ban made in the game without a reason. */
export interface Ban {
  name: string;
  reason: string | null;
}

/** Settings a template's servers inherit. Anything left out comes from the global defaults. */
export interface TemplateConfig {
  settings?: Record<string, unknown>;
  maxPlayers?: number;
  whitelist?: string[];
  adminlist?: string[];
  banlist?: Ban[];
  /** When its servers restart by themselves. */
  autoRestart?: boolean;
  autoRestartTemplates?: boolean;
  autoRestartUpdates?: boolean;
}

/** What a page of config sets: the same for a template, a server and the global defaults. */
export interface ServerConfig extends TemplateConfig {
  /** A server's player lists that don't add the names from Global Config and its template. */
  inherit?: Partial<Record<PlayerListKey, false>>;
}

export type PlayerListKey = 'whitelist' | 'adminlist' | 'banlist';

export interface TemplateConfigResult {
  config: TemplateConfig;
  globals: Required<TemplateConfig>;
}

export interface Inherited {
  value: number;
  from: 'template' | 'global';
}

export interface SaveMods {
  gameVersion: string;
  series: string | null;
  found: { name: string; title: string }[];
  /** Not in the mod portal. */
  missing: string[];
  /** In the mod portal, but not for this Factorio version. */
  incompatible: string[];
  unchecked: string[];
  builtin: string[];
}

export interface ModpackMod {
  name: string;
  enabled: boolean;
  version: string | null;
  /** Its file was uploaded, not downloaded from the mod portal. */
  uploaded?: boolean;
}

export interface DraftSummary {
  changed: boolean;
  /** Filled in when the draft only updates mods or the game. */
  suggestedNote: string;
  warning: string | null;
  /** What Factorio loads changed, so publishing needs a passed test. */
  needsTest?: boolean;
}

export interface DraftTest {
  state: 'running' | 'passed' | 'failed' | 'stopped';
  step: string;
  /** It ran long enough to be called good. */
  ready?: boolean;
  /** Seconds left until then. */
  wait?: number;
  startedAt: string;
  finishedAt: string | null;
  factorioVersion: string | null;
  problems: { mod: string | null; text: string; serious: boolean; missing?: string }[];
  log: string;
  /** False when the draft changed after this test. */
  current: boolean;
}

export interface TemplateEvent {
  id: number;
  at: string;
  /** Published, or put back to the built-in version. Older servers send no kind. */
  kind?: 'published' | 'reset';
  note: string;
  /** Who published it; empty for older versions. */
  by: string;
}

export interface ModpackDetail {
  pack: Modpack;
  mods: ModpackMod[];
  usedBy: { id: string; name: string; mounted?: boolean }[];
  /** New servers still being set up with it. */
  newServerDrafts?: number;
  templates: MapGenTemplate[];
}

export interface ApplyResult {
  serverId: string;
  downloaded: { name: string; version: string }[];
  errors: { name: string; error: string }[];
}

export interface DnsSettings {
  revision: number;
  baseDomain: string;
  hostRecordName: string;
  cloudflareZoneId: string;
  cloudflareZoneName: string;
  hasToken: boolean;
  ddnsIntervalSeconds: number;
  /** When the public IP is checked, as a cron schedule. */
  ddnsSchedule: string;
  ipCheckUrl: string;
  /** The user's on/off switch — settings are kept either way. */
  enabled: boolean;
  /** Everything DNS needs is filled in. */
  configured: boolean;
  /** Switched on *and* configured: records are really being managed. */
  active: boolean;
}

export interface DnsReconcileRecordResult {
  type: 'A' | 'SRV';
  name: string;
  serverId?: string;
  ok: boolean;
  action?: 'created' | 'updated';
  error?: string;
}

export interface DnsReconcileResult {
  ok: boolean;
  lastRun: string;
  publicIp?: string;
  records: DnsReconcileRecordResult[];
}

/**
 * `used` is what this manager allocated; `external` is ports in the range held by
 * other containers on the host. Both are unavailable, so `free` excludes them.
 */
export interface PortCapacity {
  range: [number, number];
  total: number;
  used: number;
  external: number;
  free: number;
}

export interface SystemStatus {
  /** Build identity of the running manager ("dev" for a local build). */
  version?: string;
  /** The image tag FSM's container was started with. Null when there is none or it can't be read. */
  imageTag?: string | null;
  update?: {
    enabled: boolean;
    latestVersion?: string;
    url?: string;
    updateAvailable: boolean;
    lastChecked?: string;
    lastError?: string;
  };
  docker: { ok: boolean; error?: string };
  dns: { enabled: boolean; baseDomain: string | null; hostRecord: string | null };
  ddns: {
    /** DNS is set up and on, so the host record follows the public IP. */
    enabled: boolean;
    /** The public IP is being checked, which happens with or without DNS. */
    running: boolean;
    /** The public IP, with or without DNS. Missing until a check has worked. */
    lastIp?: string;
    lastCheck?: string;
    lastError?: string;
    intervalSeconds: number;
  };
  ports: {
    game: PortCapacity;
    rcon: PortCapacity;
  };
  /** LAN discovery: FSM announces servers on the LAN only on the host's network. */
  lan?: {
    hostNetwork: boolean;
    /** The computer's own addresses, one per LAN; empty when FSM can't see them. */
    addresses?: string[];
  };
  /** How many templates have a draft or something flagged. */
  templatesWaiting?: number;
}

export type DebugDurationUnit = 'minutes' | 'hours' | 'days';

export type ManagerDebugChange =
  | { mode: 'off' | 'on' }
  | { mode: 'timed'; duration: number; unit: DebugDurationUnit };

export interface ManagerLogRetention {
  days: number;
  maxMB: number;
  archives: number;
}

export interface ManagerLogStatus {
  debug: { mode: 'off' | 'on' | 'timed'; expiresAt: number | null };
  retention: ManagerLogRetention;
  archives: { name: string; start: number; end: number; bytes: number }[];
  error: string | null;
}

/** A Factorio image nothing uses, from FSM Settings → Advanced. */
export interface UnusedImage {
  id: string;
  tags: string[];
  size: number;
  version?: string;
}

/** How the last look at the Factorio.com account's bookmarks went. */
export interface BookmarksCheck {
  checkedAt: string;
  bookmarks: number | null;
  /** Bookmarked mods left out, and why. */
  skipped: { name: string; reason: string }[];
  /** Bookmarked mods the mod portal didn't answer for; nothing was removed because of them. */
  unchecked: string[];
  error: string | null;
  /** How the bookmarks differ from the template, if they do. */
  changes: { added: string[]; removed: string[] } | null;
}

/** What the Saves tab shows about one save file. */
export interface FileFacts {
  sizeBytes: number;
  modifiedAt: string | null;
  /** The Factorio version that saved it, or null. */
  version: string | null;
  /** Map ticks it was saved at (60 a second of play), or null. */
  ticks: number | null;
  /** Mods besides the game's own, or null when unknown. */
  mods: number | null;
  /** Mods it uses that the server's template doesn't have on. */
  missingMods: string[];
  /** Why it can't be restored here, or null. */
  problem: string | null;
}

export interface SaveTree {
  id: number;
  name: string;
  origin: 'created' | 'uploaded' | 'new-world' | 'imported';
  note: string;
  createdAt: string;
}

export interface SaveRun {
  id: number;
  treeId: number;
  /** A name given on the Saves tab, or '' to show where it started. */
  name: string;
  note: string;
  startedAt: string;
  source: string;
  /** The autosave it was restored from, or null. */
  sourceSerial: number | null;
  previousSerial: number | null;
}

export interface TreeAutosave extends Partial<FileFacts> {
  serial: number;
  runId: number;
  createdAt: string;
  available: boolean;
  holds: number[];
  /** Pinned: it never ages out. */
  pinned: boolean;
}

export type PointKind =
  | 'saved' | 'uploaded' | 'starting' | 'before-restore' | 'before-new-world' | 'before-update'
  | 'too-new' | 'missing-mods' | 'backup' | 'old-scheduled' | 'autosave-kept' | 'added-by-hand';

export interface RestorePoint extends FileFacts {
  name: string;
  kind: PointKind;
  tree: number | null;
  run: number | null;
  /** The autosave serial it follows. */
  after: number | null;
  note: string;
  at: string;
}

export interface RestorePointsView {
  keep: number;
  currentTree: number;
  currentRun: number;
  world: ({ name: string } & FileFacts) | null;
  trees: SaveTree[];
  runs: SaveRun[];
  autosaves: TreeAutosave[];
  points: RestorePoint[];
  undo: { point: string } | null;
  /** What Keep only this branch would delete, and how many earlier branches it merges in; all zero when there's nothing to do. */
  /** `plan` goes back with Keep only this branch, so a stale dialog deletes nothing. */
  prune: DeleteSummary & { merges: number; plan: string };
  diskBytes: number;
}

/** A restore point to go back to. */
export type PointRef = { serial: number } | { save: string };

export interface DeleteSummary {
  runs: number;
  autosaves: number;
  points: string[];
  bytes: number;
}

/** One planet's map on a server's World page. */
export interface PlanetMap {
  name: string;
  spawn: { x: number; y: number };
  /** The revealed land's edges, in game tiles. */
  bounds: { left: number; top: number; right: number; bottom: number };
  /** Each picture's column, row and file. Column 0, row 0 starts at the world's 0, 0. */
  tiles: [number, number, string][];
}
export interface WorldMapView {
  map: { at: string; planets: PlanetMap[] } | null;
  drawing: boolean;
  /** Why the last try didn't work; the map from before stays. */
  error: string | null;
  noWorld: boolean;
}

export interface SettingColor { r: number; g: number; b: number; a: number }
export type SettingValue = boolean | number | string | SettingColor;
export type SettingValues = Record<string, SettingValue>;

/** A mod's startup setting, as Factorio reports it with the mods loaded. */
export interface ModSetting {
  name: string;
  mod: string;
  type: 'bool' | 'int' | 'double' | 'string' | 'color';
  default: SettingValue;
  min?: number;
  max?: number;
  allowed?: (string | number)[];
  /** Text that may be left empty. */
  blank?: boolean;
  label: string;
  description: string;
}

export interface TemplateModSettings {
  settings: ModSetting[];
  /** The ones that aren't at their default. */
  values: SettingValues;
  /** Values of settings none of the template's mods has now. */
  unused: SettingValues;
}
