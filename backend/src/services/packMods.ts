import { createHash } from 'node:crypto';
import { advanced } from './advancedSettings.js';
import fs from 'node:fs';
import path from 'node:path';
import type { ServerRow } from '../db/models.js';
import type { ModpackRow, ModpacksRepo } from '../db/modpacksRepo.js';
import { ConflictError, NotFoundError, ValidationError } from '../lib/errors.js';
import { getLogger } from '../lib/logger.js';
import { dependencyClosure, fallbackProfile, KNOWN_BUNDLED_MODS, modEnablementFor, type ImageProfile, type ImageProfileService } from './imageProfile.js';
import { compareVersions, gameSeries, sameModVersion, type InstalledMod } from './modCompat.js';
import type { DownloadLog } from '../db/downloadLog.js';
import { DownloadCancelledError, type DownloadProgress } from './modDownload.js';
import type { ImageDownload } from './imagePulls.js';
import { runTag } from './factorioVersions.js';
import type { ModService } from './modService.js';
import { bundledModsFor, portalModsFor, type SaveHeader } from './saveInspect.js';
import { openSave, requireHeader } from './saveFile.js';
import { parseSettings, writeStartupSettings } from './modSettings.js';
import { serverFiles, type ModEntry } from './serverFiles.js';
import { msg, t } from '../lib/i18n.js';

const log = getLogger('packMods');

export type PackModState = 'downloaded' | 'downloading' | 'waiting' | 'missing' | 'failed' | 'canceled' | 'included' | 'disabled';

export interface PackModStatus {
  name: string;
  state: PackModState;
  version: string | null;
  /** Size of the downloaded file. */
  size?: number;
  /** Its zip is in the template's mods folder, so it can be downloaded. */
  file: boolean;
  /** Mods this one can't run without, when its file is here to say. */
  needs?: string[];
  error?: string;
  progress?: DownloadProgress;
}

export interface PackDownloadStatus {
  /** Every enabled mod is on disk and nothing is in progress. */
  ready: boolean;
  working: boolean;
  done: number;
  total: number;
  /** A problem with the whole pack rather than one mod. */
  error: string | null;
  /** The download of the Factorio version it runs; null once that is here. */
  factorio: ({ tag: string } & ReturnType<PackModsService['imageDownload']>) | null;
  mods: PackModStatus[];
  /** Changes whenever what Factorio would load changes. */
  revision: string;
}

interface Job {
  promise: Promise<void>;
  again: boolean;
  update: boolean;
  /** Mods being fetched now. */
  active: Map<string, { stop: AbortController; progress?: DownloadProgress }>;
}

/** `uploaded`: the hash of a file that was uploaded, so it never comes from the mod portal. */
type PackEntry = ModEntry & { uploaded?: string };


/**
 * The mods of each modpack, stored once in `ModPacks/<id>/mods` and mounted into every
 * server that uses the pack. Reads and writes go through serverFiles/ModService under
 * the storage id `pack-<id>`, which serverFiles maps to that folder.
 */
export class PackModsService {
  private readonly jobs = new Map<string, Job>();
  private readonly errors = new Map<string, Map<string, string>>();
  private readonly canceled = new Map<string, Set<string>>();
  private readonly gameVersions = new Map<string, string>();
  private readonly packErrors = new Map<string, string>();
  /** Called when a pack's files or setup may have changed. */
  onChange: (packId: string) => void = () => {};

  constructor(
    private readonly packs: ModpacksRepo,
    private readonly mods: ModService,
    private readonly profiles: ImageProfileService,
    private readonly history?: DownloadLog,
  ) {}

  storageId(packId: string): string {
    return `pack-${packId}`;
  }

  /** A stand-in server row: image, game mode and mods folder all come from the pack. */
  target(pack: ModpackRow, id = this.storageId(pack.id)): ServerRow {
    return { id, name: pack.name, factorio_tag: runTag(pack), game_mode: pack.base_game } as ServerRow;
  }

  private pack(packId: string): ModpackRow {
    const row = this.packs.getById(packId);
    if (!row) throw new NotFoundError(msg('things.template'));
    return row;
  }

  entries(packId: string): PackEntry[] {
    return this.packs
      .listMods(packId)
      .map((m) => ({ name: m.name, enabled: m.enabled === 1, version: m.version ?? undefined, uploaded: m.uploaded ?? undefined }));
  }

  installed(packId: string): InstalledMod[] {
    return this.mods.installedMods(this.storageId(packId));
  }

  /** The Factorio series a tag runs ("2.1"), or null when its image isn't here yet. */
  async seriesOf(factorioTag: string): Promise<string | null> {
    const profile = await this.profiles
      .peekServer({ factorio_tag: factorioTag } as ServerRow)
      .catch(() => null);
    return profile ? gameSeries(profile.gameVersion) || null : null;
  }

  profile(pack: ModpackRow): Promise<ImageProfile> {
    const row = this.target(pack);
    return this.profiles.peekServer(row).then(async (p) => {
      const profile = p ?? (await this.profiles.forServer(row));
      this.gameVersions.set(runTag(pack), profile.gameVersion);
      return profile;
    });
  }

  async status(packId: string): Promise<PackDownloadStatus> {
    const pack = this.pack(packId);
    const job = this.jobs.get(packId);
    const errors = this.errors.get(packId);
    const entries = this.entries(packId);
    await this.learnVersion(packId);
    const series = await this.seriesOf(runTag(pack));
    const installed = new Map(this.installed(packId).map((m) => [m.name, m]));
    const needs = (name: string) =>
      installed.get(name)?.dependencies.filter((d) => d.kind === 'required' && d.name !== 'base').map((d) => d.name);
    const sizes = this.mods.modSizes(this.storageId(packId));
    const mods = entries.map((e): PackModStatus => {
      const size = sizes.get(e.name);
      const have = installed.get(e.name);
      const usable = have && !needsDownload(e, have, series);
      const version = have?.version ?? null;
      if (KNOWN_BUNDLED_MODS.has(e.name)) return { name: e.name, state: e.enabled ? 'included' : 'disabled', version: null, file: false };
      const file = !!have;
      const active = job?.active.get(e.name);
      if (active) return { name: e.name, state: 'downloading', version, file, progress: active.progress };
      if (usable) return { name: e.name, state: 'downloaded', version, file, size, needs: needs(e.name) };
      if (!e.enabled) return { name: e.name, state: 'disabled', version, file, size, needs: needs(e.name) };
      if (e.uploaded !== undefined) return { name: e.name, state: 'failed', version, file, error: t('mods.upload_again') };
      const error = errors?.get(e.name);
      if (error) return { name: e.name, state: 'failed', version, file, error };
      if (this.canceled.get(packId)?.has(e.name)) return { name: e.name, state: 'canceled', version, file };
      return { name: e.name, state: job ? 'waiting' : 'missing', version, file };
    });
    const needed = mods.filter((m) => m.state !== 'included' && m.state !== 'disabled');
    const done = needed.filter((m) => m.state === 'downloaded').length;
    const error = this.packErrors.get(packId) ?? null;
    return {
      ready: !job && !error && done === needed.length,
      working: !!job,
      done,
      total: needed.length,
      error,
      factorio: series ? null : { tag: runTag(pack), ...this.imageDownload(runTag(pack)) },
      mods,
      revision: this.revision(packId),
    };
  }

  /**
   * A fingerprint of everything that decides what Factorio loads for this pack. Without
   * `settings`, of its mods alone: which settings they have doesn't depend on the values.
   */
  revision(packId: string, { settings = true } = {}): string {
    const pack = this.pack(packId);
    const id = this.storageId(packId);
    return createHash('sha1')
      .update(
        JSON.stringify([
          runTag(pack),
          pack.base_game,
          this.entries(packId),
          this.mods.installedMods(id).map((m) => `${m.name}@${m.version}`).sort(),
          ...(settings ? [this.modSettingsHash(pack)] : []),
          this.gameVersions.get(runTag(pack)),
        ]),
      )
      .digest('hex')
      .slice(0, 16);
  }

  /** The parts of a pack that shape its worlds, for noticing when they change. */
  describe(packId: string) {
    const pack = this.pack(packId);
    const id = this.storageId(packId);
    const have = new Map(this.mods.installedMods(id).map((m) => [m.name, m.version]));
    const mods: Record<string, string> = {};
    for (const e of this.entries(packId)) {
      if (e.enabled && e.uploaded) mods[e.name] = `${have.get(e.name)} (${e.uploaded.slice(0, 8)})`;
      else if (e.enabled) mods[e.name] = have.get(e.name) ?? e.version ?? (KNOWN_BUNDLED_MODS.has(e.name) ? 'included' : 'not downloaded');
    }
    return {
      factorioVersion: this.gameVersions.get(runTag(pack)) ?? pack.factorio_tag,
      baseGame: pack.base_game as string,
      mods,
      modSettings: this.modSettingsHash(pack),
    };
  }

  /** Of what was set in FSM, if it was: Factorio adds the defaults to the file by itself. */
  private modSettingsHash(pack: ModpackRow): string | null {
    if (pack.mod_settings_json != null) return createHash('sha1').update(pack.mod_settings_json).digest('hex');
    const id = this.storageId(pack.id);
    const file = path.join(serverFiles.modsDir(id), 'mod-settings.dat');
    return fs.existsSync(file) ? createHash('sha1').update(fs.readFileSync(file)).digest('hex') : null;
  }

  /** Exact game version behind a moving tag such as "stable". */
  async learnVersion(packId: string): Promise<void> {
    const pack = this.pack(packId);
    const profile = await this.profiles.peekServer(this.target(pack)).catch(() => null);
    if (profile) this.gameVersions.set(runTag(pack), profile.gameVersion);
  }

  /** Bring the pack's folder in line with its list. Safe to call while one is running. */
  sync(packId: string, opts: { update?: boolean; retry?: boolean; mod?: string } = {}): Promise<void> {
    // Canceled mods stay canceled until someone asks for them.
    if (opts.mod) this.canceled.get(packId)?.delete(opts.mod);
    else if (opts.retry) this.canceled.delete(packId);
    const running = this.jobs.get(packId);
    if (running) {
      running.again = true;
      running.update ||= !!opts.update;
      // Don't finish fetching what the pack no longer lists.
      const wanted = new Set(this.entries(packId).filter((e) => e.enabled).map((e) => e.name));
      for (const [name, a] of running.active) if (!wanted.has(name)) a.stop.abort();
      return running.promise;
    }
    const job: Job = { again: false, update: !!opts.update, active: new Map(), promise: Promise.resolve() };
    this.jobs.set(packId, job);
    job.promise = (async () => {
      try {
        do {
          const { update } = job;
          job.again = false;
          job.update = false;
          this.errors.set(packId, new Map());
          this.packErrors.delete(packId);
          try {
            await this.run(packId, job, update);
          } catch (err) {
            if (!this.packs.getById(packId)) return; // deleted meanwhile
            log.warn(`modpack ${packId}: ${(err as Error).message}`);
            this.packErrors.set(packId, (err as Error).message);
          }
        } while (job.again);
      } finally {
        this.jobs.delete(packId);
        this.onChange(packId);
      }
    })();
    return job.promise;
  }

  /** Wait until every mod is in place, downloading what isn't. Throws if it can't be. */
  async ensure(packId: string): Promise<void> {
    const running = this.jobs.get(packId);
    if (running) await running.promise;
    if (!(await this.status(packId)).ready || !fs.existsSync(serverFiles.modListPath(this.storageId(packId)))) {
      await this.sync(packId);
    }
    const now = await this.status(packId);
    if (now.error) throw new ValidationError(now.error);
    const failed = now.mods.filter((m) => m.state === 'failed' || m.state === 'missing' || m.state === 'canceled');
    if (failed.length > 0) {
      throw new ValidationError(
        t('templates.errors.mods_download', { count: failed.length }) + '\n' +
          failed.map((f) => `  • ${f.name}: ${f.error ?? t('mods.not_downloaded')}`).join('\n'),
      );
    }
    // A server's startup script may have edited the shared list; restore the pack's.
    this.writeList(packId, await this.profile(this.pack(packId)));
  }

  /** Stop one mod's download. It stays in the pack, not downloaded. */
  cancel(packId: string, name: string): void {
    this.pack(packId);
    const set = this.canceled.get(packId) ?? new Set();
    set.add(name);
    this.canceled.set(packId, set);
    this.jobs.get(packId)?.active.get(name)?.stop.abort();
  }

  /** Add a mod from an uploaded file, or with `replace`, give that uploaded mod a new file. */
  upload(packId: string, data: Buffer, replace?: string): { name: string; version: string } {
    this.pack(packId);
    const info = this.mods.readUpload(data);
    const rows = this.packs.listMods(packId);
    const row = rows.find((m) => m.name === info.name);
    if (KNOWN_BUNDLED_MODS.has(info.name)) throw new ConflictError(t('mods.errors.bundled', { name: info.name }));
    if (replace !== undefined) {
      if (info.name !== replace) throw new ValidationError(t('mods.errors.wrong_file', { name: info.name, replace }));
      if (row?.uploaded == null) throw new ConflictError(t('mods.errors.not_uploaded', { name: replace }));
    } else if (row) {
      throw new ConflictError(t('mods.errors.already_in', { name: info.name }));
    }
    this.mods.uploadModZip(this.storageId(packId), data);
    const uploaded = createHash('sha1').update(data).digest('hex');
    this.packs.replaceMods(packId, [
      ...rows.filter((m) => m !== row).map((m) => ({ ...m, enabled: m.enabled === 1 })),
      { name: info.name, enabled: row ? row.enabled === 1 : true, version: null, uploaded },
    ]);
    return info;
  }

  /** The file behind an uploaded mod, so players can be given it. */
  uploadedFile(packId: string, name: string): string {
    this.pack(packId);
    const row = this.packs.listMods(packId).find((m) => m.name === name && m.uploaded != null);
    const have = row && this.installed(packId).find((m) => m.name === name);
    const file = have && path.join(serverFiles.modsDir(this.storageId(packId)), `${name}_${have.version}.zip`);
    if (!file || !fs.existsSync(file)) throw new NotFoundError(msg('things.uploaded_mod'));
    return file;
  }

  /** The mods a save uses, and whether the mod portal has them for this Factorio version. */
  async modsFromSave(factorioTag: string, savePath: string) {
    let header: SaveHeader;
    try {
      header = requireHeader(openSave(savePath));
    } catch (err) {
      throw new ValidationError(t('saves.errors.not_a_save', { reason: (err as Error).message }));
    }
    const profile = await this.profiles.peekServer({ factorio_tag: factorioTag } as ServerRow).catch(() => null);
    const series = profile ? gameSeries(profile.gameVersion) || null : null;
    const bundled = new Set([...KNOWN_BUNDLED_MODS, ...(profile?.mods.keys() ?? [])]);
    const found: { name: string; title: string }[] = [];
    const missing: string[] = [];
    const incompatible: string[] = [];
    const unchecked: string[] = [];
    const left = portalModsFor(header, bundled);
    const worker = async () => {
      for (let m = left.shift(); m; m = left.shift()) {
        try {
          const d = await this.mods.details(m.name, { series });
          if (d.newest) found.push({ name: m.name, title: d.title });
          else incompatible.push(m.name);
        } catch (err) {
          (err instanceof NotFoundError ? missing : unchecked).push(m.name);
        }
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    return {
      gameVersion: header.gameVersion, series,
      found: found.sort((a, b) => a.name.localeCompare(b.name)),
      missing: missing.sort(), incompatible: incompatible.sort(), unchecked: unchecked.sort(),
      builtin: bundledModsFor(header, bundled),
    };
  }

  downloadHistory(packId: string) {
    this.pack(packId);
    return this.history?.list(packId) ?? [];
  }

  /** Give the image behind a moving tag its exact version's name. Set at startup. */
  nameImage: (tag: string, version: string) => Promise<unknown> = async () => {};

  /** How far the download of a tag's image is, and why the last one failed. Set at startup. */
  imageDownload: (tag: string) => { download: ImageDownload | null; error: string | null } = () => ({ download: null, error: null });

  /** Newer releases of this pack's mods that fit its Factorio version. */
  async modUpdates(packId: string): Promise<{
    updates: { name: string; from: string; to: string }[];
    /** The mod site didn't answer for these. */
    unchecked: string[];
    /** No file and no set version, so there is nothing to compare. */
    notDownloaded: string[];
  }> {
    const pack = this.pack(packId);
    // A background check never downloads a Factorio image: without one here, the
    // template's recorded version says which series its mods must fit.
    const profile = await this.profiles.peekServer(this.target(pack)).catch(() => null);
    const series = gameSeries(profile?.gameVersion ?? runTag(pack)) || undefined;
    const have = new Map(this.installed(packId).map((m) => [m.name, m.version]));
    const updates: { name: string; from: string; to: string }[] = [];
    const unchecked: string[] = [];
    const notDownloaded: string[] = [];
    const left = this.entries(packId).filter((e) => !KNOWN_BUNDLED_MODS.has(e.name) && e.uploaded === undefined);
    const worker = async () => {
      for (let e = left.shift(); e; e = left.shift()) {
        const from = e.version ?? have.get(e.name);
        if (!from) {
          notDownloaded.push(e.name);
          continue;
        }
        try {
          const to = (await this.mods.latestRelease(e.name, series)).version;
          if (compareVersions(to, from) > 0) updates.push({ name: e.name, from, to });
        } catch {
          unchecked.push(e.name);
        }
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    return { updates: updates.sort((a, b) => a.name.localeCompare(b.name)), unchecked: unchecked.sort(), notDownloaded: notDownloaded.sort() };
  }

  /** Start a copy with another pack's files, so nothing is downloaded again. */
  copyFiles(fromId: string, toId: string): void {
    const from = serverFiles.modsDir(this.storageId(fromId));
    const to = serverFiles.modsDir(this.storageId(toId));
    fs.mkdirSync(to, { recursive: true });
    if (!fs.existsSync(from)) return;
    for (const f of fs.readdirSync(from)) {
      if (/\.(zip|dat|json)$/.test(f)) fs.copyFileSync(path.join(from, f), path.join(to, f));
    }
  }

  /** A draft became the live version: its download history and problems are the live one's now. */
  adopt(draftId: string, liveId: string): void {
    for (const map of [this.errors, this.packErrors, this.canceled] as Map<string, unknown>[]) {
      map.delete(liveId);
      map.delete(draftId);
    }
    this.history?.move(draftId, liveId);
    this.onChange(draftId);
    this.onChange(liveId);
  }

  forget(packId: string): void {
    for (const a of this.jobs.get(packId)?.active.values() ?? []) a.stop.abort();
    this.canceled.delete(packId);
    this.history?.forget(packId);
    // Only its own folder: a published version's may still be running on a server.
    serverFiles.removePackFolder(packId);
    this.errors.delete(packId);
    this.packErrors.delete(packId);
  }

  private async run(packId: string, job: Job, update: boolean): Promise<void> {
    const pack = this.pack(packId);
    const row = this.target(pack);
    const profile = await this.profile(pack);
    const series = gameSeries(profile.gameVersion) || null;
    const entries = this.entries(packId);
    fs.mkdirSync(serverFiles.modsDir(row.id), { recursive: true });
    const installed = new Map(this.mods.installedMods(row.id).map((m) => [m.name, m]));
    const waiting = entries.filter((e) => e.enabled && !KNOWN_BUNDLED_MODS.has(e.name) && e.uploaded === undefined);
    const worker = async () => {
      // A changed list starts over with the new one.
      for (let e = waiting.shift(); e && !job.again; e = waiting.shift()) {
        if (this.canceled.get(packId)?.has(e.name)) continue;
        await this.fetch(packId, row, e, installed.get(e.name), series, job, update);
      }
    };
    await Promise.all(Array.from({ length: advanced().modDownloadsAtOnce }, worker));
    if (job.again) return;
    if (!this.packs.getById(packId)) {
      this.forget(packId);
      return;
    }
    // New files first, then the list, then clean up: a server that restarts part-way
    // always finds the files its list names.
    this.writeList(packId, profile);
    const wanted = new Set(entries.map((e) => e.name));
    for (const m of this.mods.installedMods(row.id)) {
      if (!wanted.has(m.name)) {
        fs.rmSync(path.join(serverFiles.modsDir(row.id), `${m.name}_${m.version}.zip`), { force: true });
      }
    }
  }

  private async fetch(
    packId: string, row: ServerRow, e: ModEntry, have: InstalledMod | undefined, series: string | null, job: Job, update: boolean,
  ): Promise<void> {
    const active: { stop: AbortController; progress?: DownloadProgress } = { stop: new AbortController() };
    const startedAt = new Date().toISOString();
    let version: string | null = null;
    let attempts = 1;
    let bytes = 0;
    let tried = false;
    const record = (result: 'done' | 'failed' | 'canceled', error: string | null) =>
      this.packs.getById(packId) &&
      this.history?.add(packId, { mod: e.name, version, startedAt, finishedAt: new Date().toISOString(), bytes, attempts, result, error });
    try {
      let needed = !have || needsDownload(e, have, series);
      if (!needed && !(update && !e.version)) return;
      job.active.set(e.name, active);
      if (!needed) needed = (await this.mods.latestRelease(e.name, series ?? undefined)).version !== have!.version;
      if (!needed) return;
      tried = true;
      version = await this.mods.downloadMod(row, e.name, e.version, {
        signal: active.stop.signal,
        onProgress: (p) => {
          active.progress = p;
          ({ attempt: attempts, received: bytes } = p);
        },
        onResult: (r) => ({ attempts, bytes } = r),
      });
      record('done', null);
    } catch (err) {
      if (err instanceof DownloadCancelledError) return void record('canceled', null);
      this.errors.get(packId)?.set(e.name, (err as Error).message);
      if (tried) record('failed', (err as Error).message);
    } finally {
      job.active.delete(e.name);
    }
  }

  /** Put the startup settings saved for this template in its file, if any were. */
  writeSettings(packId: string): void {
    const pack = this.pack(packId);
    const values = parseSettings(pack.mod_settings_json);
    if (!values) return;
    const dir = serverFiles.modsDir(this.storageId(packId));
    fs.mkdirSync(dir, { recursive: true });
    writeStartupSettings(dir, values, gameSeries(this.gameVersions.get(runTag(pack)) ?? runTag(pack)) || '2.0');
  }

  /** The base game decides the official expansions, unless the pack lists one itself. */
  private writeList(packId: string, profile: ImageProfile): void {
    const entries = this.entries(packId);
    for (const [name, enabled] of Object.entries(modEnablementFor(this.pack(packId).base_game, profile) ?? {})) {
      if (!entries.some((m) => m.name === name)) entries.push({ name, enabled });
    }
    // A built-in mod that is on can't run without the ones it needs.
    const on = entries.filter((e) => e.enabled && profile.mods.has(e.name)).map((e) => e.name);
    const needed = dependencyClosure(on, profile);
    for (const e of entries) if (needed.has(e.name)) e.enabled = true;
    serverFiles.writeModList(this.storageId(packId), entries.map(({ uploaded: _, ...e }) => e));
    this.writeSettings(packId);
  }

  /** The mods that come with a Factorio version, and which of them each base game turns on. */
  async builtinMods(factorioTag: string): Promise<{
    gameVersion: string;
    mods: { name: string; requires: string[]; vanilla: boolean; space_age: boolean }[];
  }> {
    const profile =
      (await this.profiles.peekServer({ factorio_tag: factorioTag } as ServerRow).catch(() => null)) ??
      // Not downloaded yet: what is known about it is enough to choose.
      fallbackProfile('', /^\d+\.\d+/.test(factorioTag) ? factorioTag : '2.1');
    const [vanilla, spaceAge] = ['vanilla', 'space_age'].map((m) => modEnablementFor(m, profile) ?? {});
    return {
      gameVersion: profile.gameVersion,
      mods: [...profile.mods.values()].map((m) => ({
        name: m.name,
        requires: m.requires.filter((r) => r !== 'base'),
        vanilla: m.name === 'base' || !!vanilla[m.name],
        space_age: m.name === 'base' || !!spaceAge[m.name],
      })),
    };
  }

  /** Seed a new pack with mod zips a server already has. */
  copyFrom(packId: string, dir: string): void {
    const to = serverFiles.modsDir(this.storageId(packId));
    fs.mkdirSync(to, { recursive: true });
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith('.zip') || f === 'mod-settings.dat') fs.copyFileSync(path.join(dir, f), path.join(to, f));
    }
  }

  /** Copy the pack's files into a folder of their own (wizard drafts, detached servers). */
  copyTo(packId: string, dir: string): void {
    const from = serverFiles.modsDir(this.storageId(packId));
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.zip')) fs.rmSync(path.join(dir, f));
    if (!fs.existsSync(from)) return;
    for (const f of fs.readdirSync(from)) {
      if (/\.(zip|dat|json)$/.test(f)) fs.copyFileSync(path.join(from, f), path.join(dir, f));
    }
  }
}

function needsDownload(entry: PackEntry, have: InstalledMod, series: string | null): boolean {
  if (entry.uploaded !== undefined) return false;
  if (entry.version) return !sameModVersion(have.version, entry.version);
  return !!(series && have.factorioVersion && have.factorioVersion !== series);
}
