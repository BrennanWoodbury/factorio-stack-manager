import type {
  DeleteSummary,
  PointRef,
  RestorePointsView,
  ServerEvent,
  TemplateChange,
  Restarts,
  Inherited,
  CascadeKey,
  TemplateConfig,
  TemplateConfigResult,
  SaveMods,
  ApiKey,
  ApplyResult,
  BackupInfo,
  CatalogEntry,
  CheckpointRestore,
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
  ScheduleKey,
  UnusedImage,
  ManagerDebugChange,
  ManagerLogRetention,
  ManagerLogStatus,
  MapGen,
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
  SaveInfo,
  SaveList,
  Server,
  ServerStatus,
  ServerHistory,
  SystemStatus,
} from './types';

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
    const err = (json as { error?: { code: string; message: string } })?.error;
    throw new ApiError(err?.message ?? `HTTP ${res.status}`, err?.code ?? 'ERROR', res.status);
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

async function sendFile<T>(path: string, file: File): Promise<T> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(`/api${path}`, { method: 'POST', credentials: 'include', body: form });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (json as { error?: { code: string; message: string } })?.error;
    throw new ApiError(err?.message ?? `HTTP ${res.status}`, err?.code ?? 'ERROR', res.status);
  }
  return json as T;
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
  factorioImageInfo: (tag: string) =>
    req<FactorioImageInfo>('GET', `/system/factorio-image?tag=${encodeURIComponent(tag)}`),

  // servers
  listServers: () => req<{ servers: Server[] }>('GET', '/servers'),
  getServer: (id: string) => req<{ server: Server }>('GET', `/servers/${id}`),
  createServer: (input: Record<string, unknown>) =>
    req<{ server: Server }>('POST', '/servers', input),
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
  exchangeFromSave: async (id: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await fetch(`/api/servers/draft/${id}/exchange-from-save`, { method: 'POST', credentials: 'include', body: form });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      const err = (json as { error?: { code: string; message: string } })?.error;
      throw new ApiError(err?.message ?? `HTTP ${res.status}`, err?.code ?? 'ERROR', res.status);
    }
    return json as { exchangeString: string };
  },
  uploadDraftSave: async (id: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await fetch(`/api/servers/draft/${id}/save`, {
      method: 'POST',
      credentials: 'include',
      body: form,
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      const err = (json as { error?: { code: string; message: string } })?.error;
      throw new ApiError(err?.message ?? `HTTP ${res.status}`, err?.code ?? 'ERROR', res.status);
    }
    return json as {
      saveName: string;
      gameVersion?: string;
      mods?: { name: string; version: string }[];
      /** Mode read from the save: "Vanilla + modded" or "Space Age + modded". */
      gameMode?: string;
    };
  },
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
  logs: (id: string, tail = 200) => req<{ logs: string }>('GET', `/servers/${id}/logs?tail=${tail}`),

  getHistory: (id: string) => req<ServerHistory>('GET', `/servers/${id}/history`),
  downloadCheckpointUrl: (id: string, serial: number) => `/api/servers/${id}/history/${serial}/download`,
  restoreCheckpoint: (id: string, serial: number, selection: CheckpointRestore) =>
    req<ServerHistory>('POST', `/servers/${id}/history/${serial}/restore`, selection),
  /** Release a whole fork: every autosave the restore `runId` keeps. */
  releaseFork: (id: string, runId: number, reviewed: { expectedHolds: number[]; expectedLatest: number | null; expectedKeep: number }) =>
    req<ServerHistory>('DELETE', `/servers/${id}/history/runs/${runId}/holds`, reviewed),
  releaseHold: (id: string, serial: number, runId: number, reviewed: {
    expectedHolds: number[]; expectedLatest: number | null; expectedKeep: number;
  }) => req<ServerHistory>('DELETE', `/servers/${id}/history/${serial}/holds/${runId}`, reviewed),

  // restore points
  restorePoints: (id: string) => req<RestorePointsView>('GET', `/servers/${id}/restore-points`),
  /** `expected` is the tree and run the Saves tab showed as current. */
  restorePoint: (id: string, point: PointRef, expected?: { tree: number; run: number }) =>
    req<{ kept: string | null; run: number; view: RestorePointsView }>('POST', `/servers/${id}/restore`, { point, expected }),
  undoRestore: (id: string) => req<{ kept: string | null; run: number; view: RestorePointsView }>('POST', `/servers/${id}/restore/undo`),
  /** An upload is a restore point in a tree of its own; `switchTo` plays it at once. */
  uploadPoint: async (id: string, file: File, name: string, switchTo: boolean) => {
    const form = new FormData();
    form.append('file', file);
    form.append('name', name);
    form.append('switch', String(switchTo));
    const res = await fetch(`/api/servers/${id}/restore-points/upload`, { method: 'POST', credentials: 'include', body: form });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      const err = (json as { error?: { code: string; message: string } })?.error;
      throw new ApiError(err?.message ?? `HTTP ${res.status}`, err?.code ?? 'ERROR', res.status);
    }
    return json as { name: string; tree: number; view: RestorePointsView };
  },
  newWorldTree: (id: string, name: string) =>
    req<{ name: string; tree: number; view: RestorePointsView }>('POST', `/servers/${id}/restore-points/new-world`, { name }),
  keepAutosave: (id: string, serial: number, name: string) =>
    req<{ name: string; view: RestorePointsView }>('POST', `/servers/${id}/history/${serial}/keep`, { name }),
  setPointNote: (id: string, name: string, note: string) =>
    req<RestorePointsView>('PATCH', `/servers/${id}/restore-points/${encodeURIComponent(name)}`, { note }),
  setRunNote: (id: string, runId: number, note: string) => req<RestorePointsView>('PATCH', `/servers/${id}/runs/${runId}`, { note }),
  setTree: (id: string, treeId: number, fields: { name?: string; note?: string }) =>
    req<RestorePointsView>('PATCH', `/servers/${id}/trees/${treeId}`, fields),
  branchSummary: (id: string, runId: number) => req<DeleteSummary>('GET', `/servers/${id}/runs/${runId}/delete-summary`),
  deleteBranch: (id: string, runId: number) => req<{ summary: DeleteSummary; view: RestorePointsView }>('DELETE', `/servers/${id}/runs/${runId}`),
  treeSummary: (id: string, treeId: number) => req<DeleteSummary>('GET', `/servers/${id}/trees/${treeId}/delete-summary`),
  deleteTree: (id: string, treeId: number) => req<{ summary: DeleteSummary; view: RestorePointsView }>('DELETE', `/servers/${id}/trees/${treeId}`),

  // saves
  listSaves: (id: string) =>
    req<SaveList>('GET', `/servers/${id}/saves`),
  /** A fresh world from the server's map settings and seed; `start` starts the server on it. */
  newWorld: (id: string, name: string, start: boolean, keepFork: boolean) =>
    req<{ name: string }>('POST', `/servers/${id}/saves/new-world`, { name, start, keepFork }),
  captureSave: (id: string, name: string) =>
    req<{ name: string }>('POST', `/servers/${id}/saves/capture`, { name }),
  /** `keepFork`: keep the autosaves this restore leaves until they're released (the default). */
  restoreSave: (id: string, name: string, preRestoreSaveName?: string, keepFork = true) =>
    req<{ server: Server }>('POST', `/servers/${id}/saves/${encodeURIComponent(name)}/restore`, { preRestoreSaveName, keepFork }),
  deleteSave: (id: string, name: string) =>
    req<void>('DELETE', `/servers/${id}/saves/${encodeURIComponent(name)}`),
  uploadSave: async (id: string, file: File, name?: string) => {
    const form = new FormData();
    form.append('file', file);
    if (name) form.append('name', name);
    const res = await fetch(`/api/servers/${id}/saves`, {
      method: 'POST',
      credentials: 'include',
      body: form,
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      const err = (json as { error?: { code: string; message: string } })?.error;
      throw new ApiError(err?.message ?? `HTTP ${res.status}`, err?.code ?? 'ERROR', res.status);
    }
    return json as { saves: SaveInfo[] };
  },
  downloadSaveUrl: (id: string, name: string) =>
    `/api/servers/${id}/saves/${encodeURIComponent(name)}/download`,

  // map generation (new-save settings)
  getMapGen: (id: string) => req<MapGen>('GET', `/servers/${id}/mapgen`),
  importExchangeString: (id: string, exchangeString: string) =>
    req<{ mapGen: Record<string, unknown>; mapSettings: Record<string, unknown> }>(
      'POST',
      `/servers/${id}/mapgen/import`,
      { exchangeString },
    ),
  previewMap: (
    id: string,
    body: { mapGen?: Record<string, unknown>; planet?: string; seed?: number; size?: number },
  ) => postForImage(`/api/servers/${id}/mapgen/preview`, body),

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
  createMapGenTemplateFromServer: (serverId: string, name: string) =>
    req<MapGenTemplateDetail>('POST', '/mapgen-templates/from-server', { serverId, name }),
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

  // backups
  listBackups: (id: string) => req<{ backups: BackupInfo[] }>('GET', `/servers/${id}/backups`),
  restoreBackup: (id: string, name: string, preRestoreSaveName?: string, keepFork = true) =>
    req<{ restoredTo: string }>('POST', `/servers/${id}/backups/${encodeURIComponent(name)}/restore`, { preRestoreSaveName, keepFork }),
  deleteBackup: (id: string, name: string) =>
    req<void>('DELETE', `/servers/${id}/backups/${encodeURIComponent(name)}`),
  downloadBackupUrl: (id: string, name: string) =>
    `/api/servers/${id}/backups/${encodeURIComponent(name)}/download`,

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
    input: Partial<Pick<Modpack, 'description' | 'baseGame' | 'factorioTag' | 'ignoreModUpdates'>> & { name: string; mods?: ModpackMod[] },
  ) =>
    req<ModpackDetail>('POST', '/modpacks', input),
  createModpackFromServer: (serverId: string, name: string) =>
    req<ModpackDetail>('POST', '/modpacks/from-server', { serverId, name }),
  importModpack: (manifest: unknown) => req<ModpackDetail>('POST', '/modpacks/import', { manifest }),
  updateModpack: (id: string, fields: Partial<Pick<Modpack, 'name' | 'description' | 'baseGame' | 'factorioTag' | 'ignoreModUpdates' | 'defaultPresetId'>>) =>
    req<{ pack: Modpack }>('PATCH', `/modpacks/${id}`, fields),
  openDraft: (id: string) => req<ModpackDetail>('POST', `/modpacks/${id}/draft`),
  /** A new draft with the mod updates found for a live template, its note filled in. */
  openModUpdateDraft: (id: string) => req<ModpackDetail>('POST', `/modpacks/${id}/mod-updates/draft`),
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
  uploadTemplateMod: (id: string, file: File, replace?: string) =>
    sendFile<{ name: string; version: string }>(`/modpacks/${id}/mods/upload${replace ? `?replace=${encodeURIComponent(replace)}` : ''}`, file),
  uploadedModUrl: (id: string, name: string) => `/api/modpacks/${id}/mods/${encodeURIComponent(name)}/file`,
  modsFromSave: (file: File, tag: string) => sendFile<SaveMods>(`/modpacks/save-mods?tag=${encodeURIComponent(tag)}`, file),

  // whitelist
  getWhitelist: (id: string) =>
    req<{ whitelist: string[]; inherited?: string[] }>('GET', `/servers/${id}/whitelist`),
  setWhitelist: (id: string, whitelist: string[]) =>
    req<{ whitelist: string[] }>('PUT', `/servers/${id}/whitelist`, { whitelist }),
  getGlobalWhitelist: () => req<{ whitelist: string[] }>('GET', '/global/whitelist'),
  setGlobalWhitelist: (whitelist: string[]) =>
    req<{ whitelist: string[] }>('PUT', '/global/whitelist', { whitelist }),

  // admin list (same shape as whitelist)
  getAdminlist: (id: string) => req<{ adminlist: string[]; inherited?: string[] }>('GET', `/servers/${id}/adminlist`),
  setAdminlist: (id: string, adminlist: string[]) =>
    req<{ adminlist: string[] }>('PUT', `/servers/${id}/adminlist`, { adminlist }),
  getGlobalAdminlist: () => req<{ adminlist: string[] }>('GET', '/global/adminlist'),
  setGlobalAdminlist: (adminlist: string[]) =>
    req<{ adminlist: string[] }>('PUT', '/global/adminlist', { adminlist }),

  // global server defaults (cascading, per-server overridable)
  getAdvanced: () => req<{ settings: AdvancedSettings; limits: AdvancedLimits; scheduleDefaults: Record<ScheduleKey, string> }>('GET', '/global/advanced'),
  setAdvanced: (settings: Partial<AdvancedSettings>) =>
    req<{ settings: AdvancedSettings; limits: AdvancedLimits; scheduleDefaults: Record<ScheduleKey, string> }>('PUT', '/global/advanced', settings),
  getUnusedImages: () => req<{ unused: UnusedImage[] }>('GET', '/global/images'),
  cleanUpImages: () =>
    req<{ removed: number; freedBytes: number; failed: { image: string; error: string }[] }>('POST', '/global/images/clean-up'),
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
