import type {
  Ban,
  DeleteSummary,
  PointRef,
  RestorePointsView,
  ServerEvent,
  ServerPlayers,
  Notification,
  TemplateChange,
  Restarts,
  Inherited,
  CascadeKey,
  TemplateConfig,
  TemplateConfigResult,
  SaveMods,
  ApiKey,
  ApplyResult,
  CatalogEntry,
  DependencyResolution,
  DnsReconcileResult,
  DnsSettings,
  DraftDto,
  DraftResult,
  DraftState,
  FactorioAccount,
  FactorioImageInfo,
  GlobalDefaults,
  AdvancedSettings,
  AdvancedLimits,
  TelemetryLock,
  ScheduleKey,
  UnusedImage,
  ManagerDebugChange,
  ManagerLogRetention,
  ManagerLogStatus,
  MapGenTemplate,
  MapGenTemplateDetail,
  ModEntry,
  ModProblem,
  Modpack,
  ModpackDetail,
  ModpackMod,
  DownloadRecord,
  DraftSummary,
  TemplateEvent,
  ModDetails,
  BookmarksCheck,
  BuiltinMod,
  DraftTest,
  PackDownloads,
  PackWorldGen,
  TempContainer,
  Server,
  ServerStatus,
  SystemStatus,
  WorldMapView,
  SettingValues,
  TemplateModSettings,
} from './types';
import type { DisplayPrefs } from './format';

export interface AdvancedSettingsResult {
  settings: Record<string, unknown>;
  overridden: string[];
  globalDefaults: Record<string, unknown>;
  /** Which of the inherited ones come from the server's template. */
  fromTemplate?: string[];
  inherited?: Record<CascadeKey, Inherited>;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    /** More to act on, such as the names of missing mods. */
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'include',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (json as { error?: { code: string; message: string; details?: Record<string, unknown> } })?.error;
    throw new ApiError(err?.message ?? `HTTP ${res.status}`, err?.code ?? 'ERROR', res.status, err?.details);
  }
  return json as T;
}

async function postForImage(url: string, body: unknown, signal?: AbortSignal): Promise<Blob> {
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
    throw new ApiError(err?.error?.message ?? `HTTP ${res.status}`, err?.error?.code ?? 'ERROR', res.status);
  }
  return res.blob();
}

/** Upload a file as a multipart `file` field, with any other fields beside it. */
async function sendFile<T>(path: string, file: File, fields: Record<string, string> = {}): Promise<T> {
  const form = new FormData();
  form.append('file', file);
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  const res = await fetch(`/api${path}`, { method: 'POST', credentials: 'include', body: form });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (json as { error?: { code: string; message: string } })?.error;
    throw new ApiError(err?.message ?? `HTTP ${res.status}`, err?.code ?? 'ERROR', res.status);
  }
  return json as T;
}

/** `inherited`: what a server's list gets from Global Config and its template. `ignored`: the same when it doesn't inherit. */
interface ListInheritance<T> {
  inherit: boolean;
  inherited: T[];
  ignored: T[];
}

export const api = {
  // auth
  me: () => req<{ authenticated: boolean; version?: string }>('GET', '/auth/me'),
  login: (password: string) => req<{ ok: boolean; version?: string }>('POST', '/auth/login', { password }),
  logout: () => req<{ ok: boolean }>('POST', '/auth/logout'),

  // system
  listApiKeys: () => req<{ keys: ApiKey[] }>('GET', '/system/api-keys'),
  createApiKey: (name: string, access: ApiKey['access']) =>
    req<{ key: ApiKey; token: string }>('POST', '/system/api-keys', { name, access }),
  revokeApiKey: (id: string) => req<void>('DELETE', `/system/api-keys/${encodeURIComponent(id)}`),
  managerLogs: () => req<ManagerLogStatus>('GET', '/system/manager-logs'),
  setManagerDebug: (change: ManagerDebugChange) =>
    req<ManagerLogStatus>('PUT', '/system/manager-logs/debug', change),
  setManagerLogRetention: (retention: ManagerLogRetention) =>
    req<ManagerLogStatus>('PUT', '/system/manager-logs/retention', retention),
  systemStatus: () => req<SystemStatus>('GET', '/system/status'),
  notifications: () => req<{ notifications: Notification[] }>('GET', '/system/notifications'),
  addNotification: (kind: Notification['kind'], message: string) => req<void>('POST', '/system/notifications', { kind, message }),
  factorioImageInfo: (tag: string) =>
    req<FactorioImageInfo>('GET', `/system/factorio-image?tag=${encodeURIComponent(tag)}`),
  /** Start downloading a Factorio version that isn't here; `factorioImageInfo` follows it. */
  downloadFactorioImage: (tag: string) => req<{ image: string }>('POST', '/system/factorio-image/download', { tag }),

  // servers
  listServers: () => req<{ servers: Server[] }>('GET', '/servers'),
  getServer: (id: string) => req<{ server: Server }>('GET', `/servers/${id}`),
  /** The world's maps. While it's asked for, FSM draws them again after each save. */
  world: (id: string) => req<WorldMapView>('GET', `/servers/${id}/world`),
  refreshWorld: (id: string) => req<WorldMapView>('POST', `/servers/${id}/world/refresh`),
  worldPictureUrl: (id: string, file: string) => `/api/servers/${id}/world/tiles/${file}`,
  updateServer: (id: string, input: Record<string, unknown>) =>
    req<{ server: Server }>('PATCH', `/servers/${id}`, input),
  deleteServer: (id: string) => req<void>('DELETE', `/servers/${id}`),

  // new-server wizard drafts
  createDraft: (input: { source: DraftState['source'] } & Partial<DraftState>) =>
    req<DraftResult>('POST', '/servers/draft', input),
  listDrafts: () => req<{ drafts: DraftDto[] }>('GET', '/servers/draft'),
  getDraft: (id: string) => req<DraftResult>('GET', `/servers/draft/${id}`),
  updateDraft: (id: string, patch: Partial<DraftState>) =>
    req<DraftResult>('PATCH', `/servers/draft/${id}`, patch),
  discardDraft: (id: string) => req<void>('DELETE', `/servers/draft/${id}`),
  finalizeDraft: (id: string, start = false) =>
    req<{ server: Server; started: boolean }>('POST', `/servers/draft/${id}/finalize`, { start }),
  /** A save's map exchange string, pulled for a new server's world settings. The save isn't kept. */
  exchangeFromSave: (id: string, file: File) => sendFile<{ exchangeString: string }>(`/servers/draft/${id}/exchange-from-save`, file),
  uploadDraftSave: (id: string, file: File) =>
    sendFile<{
      saveName: string;
      gameVersion?: string;
      mods?: { name: string; version: string }[];
      /** Mode read from the save: "Vanilla + modded" or "Space Age + modded". */
      gameMode?: string;
    }>(`/servers/draft/${id}/save`, file),
  getSettings: (id: string) =>
    req<AdvancedSettingsResult>('GET', `/servers/${id}/settings`),
  updateSettings: (id: string, settings: Record<string, unknown>, fields?: string[]) =>
    req<AdvancedSettingsResult>(fields ? 'PATCH' : 'PUT', `/servers/${id}/settings`, { settings, fields }),
  getGlobalAdvancedSettings: () =>
    req<{ settings: Record<string, unknown> }>('GET', '/global/advanced-settings'),
  setGlobalAdvancedSettings: (settings: Record<string, unknown>, fields?: string[]) =>
    req<{ settings: Record<string, unknown> }>(fields ? 'PATCH' : 'PUT', '/global/advanced-settings', { settings, fields }),

  start: (id: string) => req<{ ok: boolean }>('POST', `/servers/${id}/start`),
  stop: (id: string) => req<{ ok: boolean }>('POST', `/servers/${id}/stop`),
  restart: (id: string) => req<{ ok: boolean }>('POST', `/servers/${id}/restart`),
  status: (id: string) => req<ServerStatus>('GET', `/servers/${id}/status`),

  downloadCheckpointUrl: (id: string, serial: number) => `/api/servers/${id}/history/${serial}/download`,
  // how dates and times are shown, for everyone
  displayPrefs: () => req<{ prefs: DisplayPrefs; languages: Record<string, string> }>('GET', '/global/display'),
  saveDisplayPrefs: (prefs: DisplayPrefs) => req<{ prefs: DisplayPrefs; languages: Record<string, string> }>('PUT', '/global/display', prefs),

  // restore points
  restorePoints: (id: string) => req<RestorePointsView>('GET', `/servers/${id}/restore-points`),
  /** `reason` becomes the new run's note; `expected` is the tree and run the Saves tab showed as current. */
  restorePoint: (id: string, point: PointRef, reason: string, expected?: { tree: number; run: number }) =>
    req<{ kept: string | null; run: number; view: RestorePointsView }>('POST', `/servers/${id}/restore`, { point, reason, expected }),
  undoRestore: (id: string) => req<{ kept: string | null; run: number; view: RestorePointsView }>('POST', `/servers/${id}/restore/undo`),
  /** An upload is a restore point in a tree of its own; `switchTo` plays it at once. */
  uploadPoint: (id: string, file: File, name: string, switchTo: boolean, reason = '') =>
    sendFile<{ name: string; tree: number; view: RestorePointsView }>(`/servers/${id}/restore-points/upload`, file, { name, switch: String(switchTo), reason }),
  newWorldTree: (id: string, name: string) =>
    req<{ name: string; tree: number; view: RestorePointsView }>('POST', `/servers/${id}/restore-points/new-world`, { name }),
  /** Pin an autosave so it never ages out, or unpin it. */
  pinAutosave: (id: string, serial: number, pinned: boolean) => req<RestorePointsView>('PUT', `/servers/${id}/history/${serial}/pinned`, { pinned }),
  /** Rename a save (its file too) or change its note. */
  updatePoint: (id: string, name: string, fields: { name?: string; note?: string }) =>
    req<RestorePointsView>('PATCH', `/servers/${id}/restore-points/${encodeURIComponent(name)}`, fields),
  /** A branch's name ('' puts back its default) or note. */
  setRun: (id: string, runId: number, fields: { name?: string; note?: string }) => req<RestorePointsView>('PATCH', `/servers/${id}/runs/${runId}`, fields),
  setTree: (id: string, treeId: number, fields: { name?: string; note?: string }) =>
    req<RestorePointsView>('PATCH', `/servers/${id}/trees/${treeId}`, fields),
  /** Prune the current world to the branch being played. */
  /** `plan` is the `prune.plan` the dialog showed: a 409 means the saves changed since, and nothing was deleted. */
  keepOnlyThisBranch: (id: string, plan: string) => req<{ summary: DeleteSummary; view: RestorePointsView }>('POST', `/servers/${id}/keep-only-this-branch`, { plan }),
  branchSummary: (id: string, runId: number) => req<DeleteSummary>('GET', `/servers/${id}/runs/${runId}/delete-summary`),
  deleteBranch: (id: string, runId: number) => req<{ summary: DeleteSummary; view: RestorePointsView }>('DELETE', `/servers/${id}/runs/${runId}`),
  /** A timeline as one zip: its saves, its kept autosaves and what they are. */
  exportTimelineUrl: (id: string, treeId: number) => `/api/servers/${id}/trees/${treeId}/export`,
  /** Add a timeline from an export, beside the others. */
  importTimeline: (id: string, file: File) =>
    sendFile<{ tree: number; name: string; view: RestorePointsView }>(`/servers/${id}/trees/import`, file),
  treeSummary: (id: string, treeId: number) => req<DeleteSummary>('GET', `/servers/${id}/trees/${treeId}/delete-summary`),
  deleteTree: (id: string, treeId: number) => req<{ summary: DeleteSummary; view: RestorePointsView }>('DELETE', `/servers/${id}/trees/${treeId}`),

  // saves
  captureSave: (id: string, name: string) =>
    req<{ name: string }>('POST', `/servers/${id}/saves/capture`, { name }),
  deleteSave: (id: string, name: string) =>
    req<void>('DELETE', `/servers/${id}/saves/${encodeURIComponent(name)}`),
  downloadSaveUrl: (id: string, name: string) =>
    `/api/servers/${id}/saves/${encodeURIComponent(name)}/download`,

  // map generation (new-save settings)
  importExchangeString: (id: string, exchangeString: string) =>
    req<{ mapGen: Record<string, unknown>; mapSettings: Record<string, unknown> }>(
      'POST',
      `/servers/${id}/mapgen/import`,
      { exchangeString },
    ),

  // map-generation templates (shared presets)
  mapGenDefaults: () => req<{ settings: Record<string, unknown> }>('GET', '/mapgen-templates/defaults'),
  listMapGenTemplates: () => req<{ templates: MapGenTemplate[] }>('GET', '/mapgen-templates'),
  getMapGenTemplate: (id: string) => req<MapGenTemplateDetail>('GET', `/mapgen-templates/${id}`),
  createMapGenTemplate: (input: {
    name: string;
    description?: string;
    settings: Record<string, unknown>;
    mapSettings?: Record<string, unknown> | null;
    modpackId?: string;
    gameMode?: string;
    lockSeed?: boolean;
  }) =>
    req<MapGenTemplateDetail>('POST', '/mapgen-templates', input),
  updateMapGenTemplate: (
    id: string,
    fields: {
      name?: string;
      description?: string;
      settings?: Record<string, unknown>;
      mapSettings?: Record<string, unknown> | null;
      lockSeed?: boolean;
      acceptChanges?: boolean;
    },
  ) => req<MapGenTemplateDetail>('PATCH', `/mapgen-templates/${id}`, fields),
  /** `modpackId` null: into the global list. Left out: next to the original. */
  cloneMapGenTemplate: (id: string, name: string, modpackId?: string | null) =>
    req<MapGenTemplateDetail>('POST', `/mapgen-templates/${id}/clone`, { name, modpackId }),
  deleteMapGenTemplate: (id: string) => req<void>('DELETE', `/mapgen-templates/${id}`),
  importMapGenTemplate: (manifest: unknown, modpackId?: string) =>
    req<MapGenTemplateDetail>('POST', '/mapgen-templates/import', { manifest, modpackId }),
  exportMapGenTemplateUrl: (id: string) => `/api/mapgen-templates/${id}/export`,

  // mods
  getMods: (id: string) => req<{ mods: ModEntry[] }>('GET', `/servers/${id}/mods`),

  getModProblems: (id: string) =>
    req<{ problems: ModProblem[] }>('GET', `/servers/${id}/mods/problems`),

  searchModsFor: (q: string, tag: string, all: boolean) =>
    req<{ results: CatalogEntry[]; series: string | null; hidden: number; checked: boolean }>(
      'GET',
      `/mods/search?q=${encodeURIComponent(q)}&limit=50&tag=${encodeURIComponent(tag)}${all ? '&all=1' : ''}`,
    ),
  searchMods: (q: string, limit = 25) =>
    req<{ results: CatalogEntry[] }>('GET', `/mods/search?q=${encodeURIComponent(q)}&limit=${limit}`),

  modDetails: (name: string, tag: string, version?: string | null) =>
    req<ModDetails>(
      'GET',
      `/mods/${encodeURIComponent(name)}/details?tag=${encodeURIComponent(tag)}${version ? `&version=${encodeURIComponent(version)}` : ''}`,
    ),
  resolveModDependencies: (name: string, installed: string[]) =>
    req<DependencyResolution>('POST', '/mods/dependencies', { name, installed }),

  // modpacks
  listModpacks: () => req<{ modpacks: Modpack[] }>('GET', '/modpacks'),
  getModpack: (id: string) => req<ModpackDetail>('GET', `/modpacks/${id}`),
  createModpack: (
    input: Partial<Pick<Modpack, 'description' | 'baseGame' | 'factorioTag' | 'ignoreModUpdates' | 'automatedUpdates'>> & { name: string; mods?: ModpackMod[] },
  ) =>
    req<ModpackDetail>('POST', '/modpacks', input),
  importModpack: (manifest: unknown) => req<ModpackDetail>('POST', '/modpacks/import', { manifest }),
  updateModpack: (id: string, fields: Partial<Pick<Modpack, 'name' | 'description' | 'baseGame' | 'factorioTag' | 'ignoreModUpdates' | 'automatedUpdates' | 'defaultPresetId'>>) =>
    req<{ pack: Modpack }>('PATCH', `/modpacks/${id}`, fields),
  openDraft: (id: string) => req<ModpackDetail>('POST', `/modpacks/${id}/draft`),
  /** A new draft with the mod updates found for a live template, its note filled in. */
  /** Put what is flagged on a template in a new draft, or what the open one lacks in that. */
  openModUpdateDraft: (id: string, addToOpenDraft = false) => req<ModpackDetail>('POST', `/modpacks/${id}/mod-updates/draft`, { addToOpenDraft }),
  /** The Bookmarked Mods template: its last look at the account's bookmarks, and a look now. */
  bookmarksCheck: (id: string) => req<{ check: BookmarksCheck | null }>('GET', `/modpacks/${id}/bookmarks`),
  checkBookmarks: (id: string) => req<{ check: BookmarksCheck | null }>('POST', `/modpacks/${id}/bookmarks/check`),
  draftChanges: (id: string) => req<DraftSummary>('GET', `/modpacks/${id}/draft/changes`),
  discardTemplateDraft: (id: string) => req<void>('DELETE', `/modpacks/${id}/draft`),
  /** Put a built-in template back as it came. */
  resetTemplate: (id: string) => req<ModpackDetail>('POST', `/modpacks/${id}/reset`),
  publishTemplate: (id: string, note: string) =>
    req<{ id: string; servers: string[] }>('POST', `/modpacks/${id}/publish`, { note }),
  cloneTemplate: (id: string, name: string) => req<ModpackDetail>('POST', `/modpacks/${id}/clone`, { name }),
  draftTest: (id: string) => req<{ test: DraftTest | null }>('GET', `/modpacks/${id}/test`),
  startDraftTest: (id: string) => req<{ test: DraftTest }>('POST', `/modpacks/${id}/test`),
  approveDraftTest: (id: string) => req<void>('POST', `/modpacks/${id}/test/approve`),
  stopDraftTest: (id: string) => req<void>('DELETE', `/modpacks/${id}/test`),
  builtinMods: (tag: string) =>
    req<{ gameVersion: string; mods: BuiltinMod[] }>('GET', `/system/builtin-mods?tag=${encodeURIComponent(tag)}`),
  factorioVersions: () => req<{ versions: string[] }>('GET', '/system/factorio-versions'),
  /** When a cron schedule runs next by the server's clock (ISO), or why it can't be used. */
  nextRun: (cron: string) => req<{ next: string | null; problem: string | null }>('GET', `/system/next-run?cron=${encodeURIComponent(cron)}`),
  modUpdates: (id: string) =>
    req<{ updates: { name: string; from: string; to: string }[]; unchecked: string[]; notDownloaded: string[] }>('GET', `/modpacks/${id}/mod-updates`),
  templateHistory: (id: string) => req<{ events: TemplateEvent[] }>('GET', `/modpacks/${id}/history`),
  deleteModpack: (id: string) => req<void>('DELETE', `/modpacks/${id}`),
  setModpackMods: (id: string, mods: ModpackMod[]) =>
    req<{ mods: ModpackMod[] }>('PUT', `/modpacks/${id}/mods`, { mods }),
  templateChange: (serverId: string, templateId: string) =>
    req<TemplateChange>('GET', `/servers/${serverId}/template-change?templateId=${encodeURIComponent(templateId)}`),

  applyModpack: (id: string, serverId: string) =>
    req<ApplyResult>('POST', `/modpacks/${id}/apply`, { serverId }),
  applyModpackToAll: (id: string) =>
    req<{ results: ApplyResult[] }>('POST', `/modpacks/${id}/apply-all`),
  packWorldGen: (id: string) => req<PackWorldGen>('GET', `/modpacks/${id}/worldgen`),
  previewPack: (
    id: string,
    body: { settings: Record<string, unknown>; planet?: string; seed?: number; size?: number },
    signal?: AbortSignal,
  ) => postForImage(`/api/modpacks/${id}/preview`, body, signal),
  packDownloads: (id: string) => req<PackDownloads>('GET', `/modpacks/${id}/downloads`),
  startPackDownloads: (id: string, update = false, mod?: string) =>
    req<PackDownloads>('POST', `/modpacks/${id}/downloads`, { update, mod }),
  cancelPackDownload: (id: string, mod: string) =>
    req<void>('POST', `/modpacks/${id}/downloads/${encodeURIComponent(mod)}/cancel`),
  packDownloadHistory: (id: string) => req<{ history: DownloadRecord[] }>('GET', `/modpacks/${id}/downloads/history`),
  openPreviewSession: (id: string, viewer: string) => req<void>('POST', `/modpacks/${id}/preview-session`, { viewer }),
  /** Survives the page being closed. */
  closePreviewSession: (id: string, viewer: string) =>
    void fetch(`/api/modpacks/${id}/preview-session/close`, {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ viewer }),
    }).catch(() => {}),
  tempContainers: () => req<{ containers: TempContainer[] }>('GET', '/system/temp-containers'),
  stopTempContainer: (id: string) => req<void>('POST', `/system/temp-containers/${id}/stop`),
  stopIdleTempContainers: () => req<{ stopped: number }>('POST', '/system/temp-containers/stop-idle'),
  exportModpackUrl: (id: string) => `/api/modpacks/${id}/export`,

  dismissWorldWarning: (id: string) => req<void>('DELETE', `/servers/${id}/world-warning`),
  newServerTest: (id: string) => req<{ test: DraftTest | null }>('GET', `/servers/draft/${id}/test`),
  startNewServerTest: (id: string) => req<{ test: DraftTest }>('POST', `/servers/draft/${id}/test`),
  approveNewServerTest: (id: string) => req<void>('POST', `/servers/draft/${id}/test/approve`),
  stopNewServerTest: (id: string) => req<void>('DELETE', `/servers/draft/${id}/test`),
  setDraftTemplate: (id: string, templateId: string) =>
    req<{ missing: string[]; state: DraftState }>('PUT', `/servers/draft/${id}/template`, { templateId }),
  /** Make and publish a template from the draft's save; its mods download in the background. */
  importDraft: (id: string, name: string) =>
    req<{ templateId: string }>('POST', `/servers/draft/${id}/import`, { name }),
  serverEvents: (id: string) => req<{ events: ServerEvent[] }>('GET', `/servers/${id}/events`),
  restarts: (opts: { after?: number; server?: string } = {}) =>
    req<Restarts>('GET', `/restarts?after=${opts.after ?? 0}${opts.server ? `&server=${opts.server}` : ''}`),
  restartNow: (id: string) => req<void>('POST', `/restarts/${id}/now`),
  startRestartCountdown: (id: string) => req<void>('POST', `/restarts/${id}/countdown`),
  delayRestart: (id: string) => req<void>('POST', `/restarts/${id}/delay`),
  cancelRestart: (id: string) => req<void>('POST', `/restarts/${id}/cancel`),
  restartAllPending: () => req<{ count: number }>('POST', '/restarts/all'),
  templateConfig: (id: string) => req<TemplateConfigResult>('GET', `/modpacks/${id}/config`),
  setTemplateConfig: (id: string, config: TemplateConfig) =>
    req<{ config: TemplateConfig }>('PUT', `/modpacks/${id}/config`, { config }),
  modSettings: (id: string) => req<TemplateModSettings>('GET', `/modpacks/${id}/mod-settings`),
  /** Every value that isn't at its default. */
  setModSettings: (id: string, values: SettingValues) => req<TemplateModSettings>('PUT', `/modpacks/${id}/mod-settings`, { values }),
  uploadTemplateMod: (id: string, file: File, replace?: string) =>
    sendFile<{ name: string; version: string }>(`/modpacks/${id}/mods/upload${replace ? `?replace=${encodeURIComponent(replace)}` : ''}`, file),
  uploadedModUrl: (id: string, name: string) => `/api/modpacks/${id}/mods/${encodeURIComponent(name)}/file`,
  modsFromSave: (file: File, tag: string) => sendFile<SaveMods>(`/modpacks/save-mods?tag=${encodeURIComponent(tag)}`, file),

  // players
  players: (id: string) => req<ServerPlayers>('GET', `/servers/${id}/players`),
  kickPlayer: (id: string, name: string, reason: string) => req<void>('POST', `/servers/${id}/players/kick`, { name, reason }),
  banPlayer: (id: string, name: string, reason: string) => req<void>('POST', `/servers/${id}/players/ban`, { name, reason }),
  unbanPlayer: (id: string, name: string) => req<void>('POST', `/servers/${id}/players/unban`, { name }),

  // whitelist. `live`: a running server has the change already; null when it isn't running.
  getWhitelist: (id: string) =>
    req<{ whitelist: string[] } & ListInheritance<string>>('GET', `/servers/${id}/whitelist`),
  setWhitelist: (id: string, change: { whitelist?: string[]; inherit?: boolean }) =>
    req<{ whitelist: string[]; live: boolean | null }>('PUT', `/servers/${id}/whitelist`, change),
  getGlobalWhitelist: () => req<{ whitelist: string[] }>('GET', '/global/whitelist'),
  setGlobalWhitelist: (whitelist: string[]) =>
    req<{ whitelist: string[] }>('PUT', '/global/whitelist', { whitelist }),

  // admin list (same shape as whitelist)
  getAdminlist: (id: string) => req<{ adminlist: string[] } & ListInheritance<string>>('GET', `/servers/${id}/adminlist`),
  setAdminlist: (id: string, change: { adminlist?: string[]; inherit?: boolean }) =>
    req<{ adminlist: string[]; live: boolean | null }>('PUT', `/servers/${id}/adminlist`, change),
  getGlobalAdminlist: () => req<{ adminlist: string[] }>('GET', '/global/adminlist'),
  setGlobalAdminlist: (adminlist: string[]) =>
    req<{ adminlist: string[] }>('PUT', '/global/adminlist', { adminlist }),

  // ban list. `was`: the list the change was made to, so a ban made in the game meanwhile stays.
  getBanlist: (id: string) => req<{ banlist: Ban[] } & ListInheritance<Ban>>('GET', `/servers/${id}/banlist`),
  setBanlist: (id: string, change: { banlist?: Ban[]; was?: Ban[]; inherit?: boolean }) => req<{ banlist: Ban[] }>('PUT', `/servers/${id}/banlist`, change),
  getGlobalBanlist: () => req<{ banlist: Ban[] }>('GET', '/global/banlist'),
  /** `waiting`: the names of servers that couldn't be told yet. */
  setGlobalBanlist: (banlist: Ban[]) => req<{ banlist: Ban[]; waiting: string[] }>('PUT', '/global/banlist', { banlist }),

  // global server defaults (cascading, per-server overridable)
  getAdvanced: () => req<{ settings: AdvancedSettings; limits: AdvancedLimits; scheduleDefaults: Record<ScheduleKey, string>; telemetryLock?: TelemetryLock }>('GET', '/global/advanced'),
  setAdvanced: (settings: Partial<AdvancedSettings>) =>
    req<{ settings: AdvancedSettings; limits: AdvancedLimits; scheduleDefaults: Record<ScheduleKey, string>; telemetryLock?: TelemetryLock }>('PUT', '/global/advanced', settings),
  getUnusedImages: () => req<{ unused: UnusedImage[]; leftoverVolumes: number }>('GET', '/global/images'),
  cleanUpImages: () =>
    req<{ removed: number; freedBytes: number; failed: { image: string; error: string }[]; volumesRemoved: number }>('POST', '/global/images/clean-up'),
  getGlobalDefaults: () => req<{ defaults: GlobalDefaults }>('GET', '/global/defaults'),
  setGlobalDefaults: (patch: Partial<Omit<GlobalDefaults, 'modpackName' | 'mapTemplateName'>>) =>
    req<{ defaults: GlobalDefaults }>('PUT', '/global/defaults', patch),
  resetServerSetting: (id: string, setting: string) =>
    req<{ server: Server }>('POST', `/servers/${id}/settings/reset`, { setting }),

  // global Factorio.com account (one account for every server)
  getFactorioAccount: () => req<{ factorio: FactorioAccount }>('GET', '/global/factorio'),
  setFactorioAccount: (patch: { username?: string; token?: string }) =>
    req<{ factorio: FactorioAccount }>('PUT', '/global/factorio', patch),

  testFactorioAccount: (candidate: { username: string; token?: string }) =>
    req<{ ok: true } | { ok: false; error: string }>('POST', '/global/factorio/test', candidate),

  // dns / cloudflare
  getDns: () =>
    req<{ dns: DnsSettings; reconciliation?: DnsReconcileResult }>('GET', '/global/dns'),
  setDns: (patch: Record<string, unknown>) =>
    req<{ dns: DnsSettings; reconciliation?: DnsReconcileResult }>('PUT', '/global/dns', patch),
  testDns: (candidate: Record<string, unknown>) =>
    req<{ ok: boolean; zoneName?: string; publicIp?: string; error?: string }>(
      'POST',
      '/global/dns/test',
      candidate,
    ),
  reconcileDns: () =>
    req<{ reconciliation: DnsReconcileResult }>('POST', '/global/dns/reconcile'),

  // rcon
  rcon: (id: string, command: string) =>
    req<{ response: string }>('POST', `/servers/${id}/rcon`, { command }),
};
