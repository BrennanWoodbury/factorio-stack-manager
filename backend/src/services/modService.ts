import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { ServerRow } from '../db/models.js';
import type { DB } from '../db/index.js';
import { AppError, NotFoundError, ValidationError } from '../lib/errors.js';
import { getFactorioAccount } from './factorioAccount.js';
import { downloadFile, type DownloadOptions } from './modDownload.js';
import { serverFiles, type ModEntry } from './serverFiles.js';
import {
  KNOWN_BUNDLED_MODS,
  parseDependencies,
  type ImageProfileService,
  type ModDependency,
} from './imageProfile.js';
import { gameSeries, installedFromInfo, type InstalledMod } from './modCompat.js';

const MOD_PORTAL_BASE = 'https://mods.factorio.com';

/**
 * A mod zip's manifest, or undefined when it isn't one. Mod zips contain
 * `<name>_<version>/info.json`, so the shallowest info.json is the mod's own —
 * a mod that bundles another mod's zip must not be misread as that mod.
 */
function readModZipInfo(data: Buffer): InstalledMod | undefined {
  const zip = new AdmZip(data);
  const infoEntry = zip
    .getEntries()
    .filter((e) => e.entryName.endsWith('/info.json') || e.entryName === 'info.json')
    .sort((a, b) => a.entryName.split('/').length - b.entryName.split('/').length)[0];
  if (!infoEntry) throw new Error('no info.json inside zip');
  return installedFromInfo(JSON.parse(infoEntry.getData().toString('utf8')));
}

/** Whether a file is some version of exactly this mod ("foo" must not match "foo_bar_1.0.0.zip"). */
function isZipOf(name: string, file: string): boolean {
  return file.startsWith(`${name}_`) && /^\d+(\.\d+)*\.zip$/.test(file.slice(name.length + 1));
}

interface ModRelease {
  version: string;
  download_url: string;
  file_name: string;
  sha1?: string;
  /** `factorio_version` is the game series the release was built for, e.g. "2.0". */
  info_json?: { factorio_version?: string };
}
interface ModInfoResponse {
  name: string;
  releases?: ModRelease[];
}

/** Trimmed mod catalog entry we cache and search over. */
export interface CatalogEntry {
  name: string;
  title: string;
  owner: string;
  summary: string;
  downloadsCount: number;
  category: string;
  latestVersion?: string;
  factorioVersion?: string;
}

/** Shape of a result in the portal's `/api/mods?page_size=max` listing. */
interface PortalListEntry {
  name: string;
  title: string;
  owner: string;
  summary: string;
  downloads_count: number;
  category?: string;
  latest_release?: { version?: string; info_json?: { factorio_version?: string } };
}

/** Shape of the portal's `/api/mods/<name>/full` response (the parts we read). */
interface PortalRelease {
  version: string;
  released_at?: string;
  info_json?: { dependencies?: unknown; factorio_version?: string };
}
interface PortalFullEntry {
  name: string;
  title?: string;
  owner?: string;
  summary?: string;
  description?: string;
  downloads_count?: number;
  thumbnail?: string;
  homepage?: string;
  source_url?: string;
  releases?: PortalRelease[];
}

/** Keep only what is used: entries also carry changelogs, pictures and more. */
function trimEntry(e: PortalFullEntry): PortalFullEntry {
  return {
    name: e.name, title: e.title, owner: e.owner, summary: e.summary, description: e.description,
    downloads_count: e.downloads_count, thumbnail: e.thumbnail, homepage: e.homepage, source_url: e.source_url,
    releases: e.releases?.map((r) => ({
      version: r.version,
      released_at: r.released_at,
      info_json: { dependencies: r.info_json?.dependencies, factorio_version: r.info_json?.factorio_version },
    })),
  };
}

/** Authors type these by hand: only real web addresses become links. */
function webLink(url: string | undefined): string | null {
  return url && /^https?:\/\//i.test(url) ? url : null;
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
  /** The newest release for that Factorio series, if there is one. */
  newest: { version: string; releasedAt: string | null } | null;
  dependenciesFor: string | null;
  dependencies: { name: string; kind: ModDependency['kind']; constraint: string | null }[];
}

/** A dependency the user is being asked to add, with catalog metadata for display. */
export interface ResolvedDependency {
  name: string;
  title: string;
  summary: string;
  downloadsCount: number;
  /** Version constraint as the mod author wrote it, e.g. ">= 0.14.0". Display only. */
  constraint?: string;
  /** The mod that pulled this in — the requested mod, or a dependency of it. */
  via: string;
  /** Optional deps only: `+` means the game enables it by default. */
  defaultEnabled?: boolean;
  /** Optional deps only: `(?)` hidden optional. */
  hidden?: boolean;
  /** Incompatible deps only: whether the conflicting mod is already in the list. */
  installed?: boolean;
}

/** What adding a mod would pull in, for the approve/cancel dialog. */
export interface DependencyResolution {
  name: string;
  title: string;
  /** Hard dependencies that are not installed yet — added on approve. */
  required: ResolvedDependency[];
  /** Optional dependencies of the requested mod — added only if ticked. */
  optional: ResolvedDependency[];
  /** `!` conflicts found anywhere in the required closure. Advisory only. */
  incompatible: ResolvedDependency[];
  /** Hard dependencies already covered: installed, or shipped with the game. */
  satisfied: string[];
  /** Hard dependencies with no mod portal entry — cannot be added automatically. */
  missing: string[];
  /** True when the closure hit MAX_DEPENDENCY_NODES and may be incomplete. */
  truncated: boolean;
}

const CATALOG_TTL_MS = 6 * 60 * 60 * 1000; // 6h
const MOD_DETAIL_TTL_MS = 60 * 60 * 1000; // 1h
const MAX_DETAIL_REQUESTS = 6;
const MAX_DETAILS = 500;

/**
 * Safety valve on the transitive walk: one `/full` request per node, so a
 * pathological graph would otherwise hammer the portal. Overhaul mods sit around
 * 20 nodes; 100 leaves plenty of headroom.
 */
const MAX_DEPENDENCY_NODES = 100;

/**
 * Mods that ship with the game data and must NOT be downloaded from the mod
 * portal: `base` (always) and the official expansion mods, which come bundled
 * with the DLC. They can be enabled in mod-list.json but the manager never tries
 * to fetch them (that would fail — they aren't standard portal downloads). The
 * server uses the copies present in its own game data.
 *
 * Deliberately the cross-version superset rather than a per-image list: whether a
 * name is portal-fetchable can't depend on which image a given server runs.
 */
const BUNDLED_MODS = KNOWN_BUNDLED_MODS;

/**
 * Mod management via the Factorio Mod Portal API.
 *
 * Why the API rather than the image's UPDATE_MODS_ON_START:
 *  - We can validate a mod name and surface "no such mod / download failed" to the
 *    UI *before* the container starts, instead of discovering it from a crash loop
 *    in container logs.
 *  - We control ordering and can remove stale versions deterministically.
 * Tradeoff: more code here, and we must handle Mod Portal auth ourselves (the
 * per-server portal username/token). Dependency resolution is intentionally out
 * of scope for the MVP — enabling a mod downloads that mod's latest release only.
 */
export class ModService {
  /**
   * The DB supplies the single global Factorio.com account used for downloads.
   *
   * `imageProfiles` is what makes downloads game-version aware. It is optional so
   * unit tests can construct a portal-only service; when absent, or when the
   * server's image isn't pulled yet, release selection falls back to "newest" and
   * the pre-start check in modCompat is what catches an unloadable mod.
   */
  constructor(
    private readonly db: DB,
    private readonly imageProfiles?: ImageProfileService,
  ) {}

  /**
   * The Factorio series a server runs ("2.0"), or undefined when it can't be known
   * without pulling a ~600 MB image — never worth blocking a mod download on.
   */
  private async seriesFor(server: ServerRow): Promise<string | undefined> {
    if (!this.imageProfiles) return undefined;
    try {
      const profile = await this.imageProfiles.peekServer(server);
      return profile ? gameSeries(profile.gameVersion) || undefined : undefined;
    } catch {
      return undefined;
    }
  }

  // Cached full mod catalog. The portal has no keyword-search endpoint, so we
  // fetch the whole listing (~13MB, one request) and filter/rank in-memory,
  // refreshing at most every CATALOG_TTL_MS. An in-flight promise dedupes
  // concurrent refreshes.
  private catalog: CatalogEntry[] = [];
  private catalogFetchedAt = 0;
  private catalogInFlight?: Promise<CatalogEntry[]>;

  // Per-mod `/full` entries. `entry: undefined` caches a 404 so a missing mod isn't
  // asked for again. A whole list of mods asks at once, so few go out at a time.
  private readonly fullCache = new Map<string, { at: number; entry: PortalFullEntry | undefined }>();
  private readonly fullLoading = new Map<string, Promise<PortalFullEntry | undefined>>();
  private readonly fullQueue: (() => void)[] = [];
  private fullActive = 0;

  /** Manifests already read, so polling a big pack doesn't reopen every zip. */
  private readonly zipCache = new Map<string, { mtimeMs: number; size: number; info?: InstalledMod }>();

  /** Mods with at least one release for a Factorio series, per series. */
  private readonly compatible = new Map<string, { at: number; names: Promise<Set<string>> }>();

  private compatibleNames(series: string): Promise<Set<string>> {
    const hit = this.compatible.get(series);
    if (hit && Date.now() - hit.at < CATALOG_TTL_MS) return hit.names;
    const names = (async () => {
      const res = await fetch(`${MOD_PORTAL_BASE}/api/mods?page_size=max&version=${encodeURIComponent(series)}`, {
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new AppError(`The mod portal answered HTTP ${res.status}.`, 502, 'MOD_PORTAL');
      const body = (await res.json()) as { results?: { name: string }[] };
      return new Set((body.results ?? []).map((m) => m.name));
    })();
    this.compatible.set(series, { at: Date.now(), names });
    names.catch(() => this.compatible.delete(series)); // retry next time
    return names;
  }

  /**
   * Search for a Factorio series. Mods with no release for it are left out unless
   * `all`; when that can't be worked out (`checked` false), nothing is left out.
   */
  async searchFor(
    query: string,
    opts: { limit: number; series: string | null; all: boolean },
  ): Promise<{ results: (CatalogEntry & { compatible: boolean })[]; hidden: number; checked: boolean }> {
    const names = opts.series ? await this.compatibleNames(opts.series).catch(() => null) : null;
    const found = (await this.search(query, Number.MAX_SAFE_INTEGER)).map((e) => ({
      ...e,
      compatible: !names || names.has(e.name),
    }));
    const shown = opts.all ? found : found.filter((e) => e.compatible);
    return { results: shown.slice(0, opts.limit), hidden: found.length - shown.length, checked: !!names };
  }

  private async ensureCatalog(force = false): Promise<CatalogEntry[]> {
    const fresh = Date.now() - this.catalogFetchedAt < CATALOG_TTL_MS;
    if (!force && fresh && this.catalog.length > 0) return this.catalog;
    if (this.catalogInFlight) return this.catalogInFlight;

    this.catalogInFlight = (async () => {
      let res: Response;
      try {
        res = await fetch(`${MOD_PORTAL_BASE}/api/mods?page_size=max`, {
          signal: AbortSignal.timeout(30_000),
        });
      } catch (err) {
        throw new AppError(`Can't reach the mod portal: ${(err as Error).message}`, 502, 'MOD_PORTAL');
      }
      if (!res.ok) throw new AppError(`The mod portal answered HTTP ${res.status}.`, 502, 'MOD_PORTAL');
      const body = (await res.json()) as { results?: PortalListEntry[] };
      this.catalog = (body.results ?? [])
        // Drop the portal's reserved/placeholder stubs and the mods that ship with
        // the game (never portal-fetchable). NOT filtered by category: `internal`
        // is a real portal category for library/asset mods and holds flib, stdlib,
        // and the Space Exploration graphics parts other mods hard-depend on.
        .filter(
          (r) =>
            r.title &&
            r.title !== '[placeholder]' &&
            r.title !== '[reserved]' &&
            !BUNDLED_MODS.has(r.name),
        )
        .map((r) => ({
          name: r.name,
          title: r.title,
          owner: r.owner,
          summary: r.summary ?? '',
          downloadsCount: r.downloads_count ?? 0,
          category: r.category ?? '',
          latestVersion: r.latest_release?.version,
          factorioVersion: r.latest_release?.info_json?.factorio_version,
        }));
      this.catalogFetchedAt = Date.now();
      return this.catalog;
    })();

    try {
      return await this.catalogInFlight;
    } finally {
      this.catalogInFlight = undefined;
    }
  }

  /**
   * Search the mod catalog by keyword. Matches against name/title/owner, ranks
   * exact-name and prefix matches first, then by download count. Returns at most
   * `limit` trimmed entries.
   */
  async search(query: string, limit = 25): Promise<CatalogEntry[]> {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    const catalog = await this.ensureCatalog();
    const scored: { entry: CatalogEntry; rank: number }[] = [];
    for (const entry of catalog) {
      const name = entry.name.toLowerCase();
      const title = entry.title.toLowerCase();
      const owner = entry.owner.toLowerCase();
      let rank: number;
      if (name === q || title === q) rank = 0;
      else if (name.startsWith(q) || title.startsWith(q)) rank = 1;
      else if (name.includes(q) || title.includes(q)) rank = 2;
      else if (owner.includes(q) || entry.summary.toLowerCase().includes(q)) rank = 3;
      else continue;
      scored.push({ entry, rank });
    }
    scored.sort((a, b) => a.rank - b.rank || b.entry.downloadsCount - a.entry.downloadsCount);
    return scored.slice(0, limit).map((s) => s.entry);
  }

  /* ---------------------------------------------------------------- *
   * Dependency resolution
   * ---------------------------------------------------------------- */

  /** A mod's whole portal entry, or undefined when the portal has no such mod. */
  private async portalEntry(name: string): Promise<PortalFullEntry | undefined> {
    const hit = this.fullCache.get(name);
    if (hit && Date.now() - hit.at < MOD_DETAIL_TTL_MS) return hit.entry;
    const loading = this.fullLoading.get(name);
    if (loading) return loading;
    const load = this.fetchEntry(name).finally(() => this.fullLoading.delete(name));
    this.fullLoading.set(name, load);
    return load;
  }

  private async fetchEntry(name: string): Promise<PortalFullEntry | undefined> {
    while (this.fullActive >= MAX_DETAIL_REQUESTS) await new Promise<void>((go) => this.fullQueue.push(go));
    this.fullActive++;
    try {
      let res: Response;
      try {
        res = await fetch(`${MOD_PORTAL_BASE}/api/mods/${encodeURIComponent(name)}/full`, {
          signal: AbortSignal.timeout(15_000),
        });
      } catch (err) {
        throw new AppError(`Can't reach the mod portal: ${(err as Error).message}`, 502, 'MOD_PORTAL');
      }
      if (!res.ok && res.status !== 404) throw new AppError(`The mod portal answered HTTP ${res.status}.`, 502, 'MOD_PORTAL');
      const entry = res.ok ? trimEntry((await res.json()) as PortalFullEntry) : undefined;
      this.fullCache.delete(name); // so it counts as the newest
      this.fullCache.set(name, { at: Date.now(), entry });
      if (this.fullCache.size > MAX_DETAILS) this.fullCache.delete(this.fullCache.keys().next().value!);
      return entry;
    } finally {
      this.fullActive--;
      this.fullQueue.shift()?.();
    }
  }

  /** Dependencies declared by a mod's newest release, or undefined when the portal has no such mod. */
  private async dependenciesOf(name: string): Promise<ModDependency[] | undefined> {
    const entry = await this.portalEntry(name);
    // Releases come oldest-first, same as the download path assumes.
    return entry && parseDependencies(entry.releases?.at(-1)?.info_json?.dependencies);
  }

  /** What to show about a mod. Dependencies are `version`'s, or the newest usable release's. */
  async details(name: string, opts: { series?: string | null; version?: string } = {}): Promise<ModDetails> {
    const entry = await this.portalEntry(name);
    if (!entry) throw new NotFoundError('Mod on the mod portal');
    const fits = (r: PortalRelease) =>
      !opts.series || !r.info_json?.factorio_version || r.info_json.factorio_version === opts.series;
    const releases = entry.releases ?? [];
    const newest = releases.filter(fits).at(-1);
    const about = releases.find((r) => r.version === opts.version) ?? newest ?? releases.at(-1);
    return {
      name,
      title: entry.title ?? name,
      owner: entry.owner ?? '',
      summary: entry.summary ?? '',
      description: entry.description ?? '',
      downloadsCount: entry.downloads_count ?? 0,
      thumbnail:
        entry.thumbnail && /^\/assets\/[\w.-]+$/.test(entry.thumbnail) && !entry.thumbnail.includes('.thumb.default')
          ? `https://assets-mod.factorio.com${entry.thumbnail}`
          : null,
      homepage: webLink(entry.homepage),
      source: webLink(entry.source_url),
      portal: `${MOD_PORTAL_BASE}/mod/${encodeURIComponent(name)}`,
      series: opts.series ?? null,
      newest: newest ? { version: newest.version, releasedAt: newest.released_at ?? null } : null,
      dependenciesFor: about?.version ?? null,
      dependencies: parseDependencies(about?.info_json?.dependencies).map((d) => ({
        name: d.name, kind: d.kind, constraint: d.constraint ?? null,
      })),
    };
  }

  /**
   * Work out everything adding `name` would pull in, for the approve/cancel
   * dialog. Walks hard dependencies transitively; optional dependencies are
   * reported for the requested mod only, since an optional's optionals are not
   * something the user asked about.
   *
   * Mods already in `installed` are treated as satisfied and are not walked into:
   * whatever they needed was resolved when they were added, and re-walking them
   * would fill the dialog with things the user never touched.
   *
   * Nothing here enforces version constraints — the download path always takes a
   * mod's latest release, so constraints are surfaced as text for the user to judge.
   */
  async resolveDependencies(
    name: string,
    installed: readonly string[] = [],
  ): Promise<DependencyResolution> {
    const rootDeps = await this.dependenciesOf(name);
    if (!rootDeps) throw new ValidationError(`The mod portal has no mod named "${name}".`);

    const catalog = await this.ensureCatalog();
    const meta = new Map(catalog.map((e) => [e.name, e]));
    const have = new Set(installed);
    const covered = (dep: string) => have.has(dep) || BUNDLED_MODS.has(dep);

    const describe = (dep: ModDependency, via: string): ResolvedDependency => {
      const entry = meta.get(dep.name);
      return {
        name: dep.name,
        title: entry?.title ?? dep.name,
        summary: entry?.summary ?? '',
        downloadsCount: entry?.downloadsCount ?? 0,
        constraint: dep.constraint,
        via,
      };
    };

    const required = new Map<string, ResolvedDependency>();
    const incompatible = new Map<string, ResolvedDependency>();
    const satisfied = new Set<string>();
    const missing = new Set<string>();
    const visited = new Set<string>([name]);
    let truncated = false;

    // Breadth-first so `via` names the shallowest mod that pulled a dep in, and
    // so each level's portal lookups go out in parallel.
    let frontier: { deps: ModDependency[]; via: string }[] = [{ deps: rootDeps, via: name }];
    while (frontier.length > 0) {
      const next: string[] = [];
      for (const { deps, via } of frontier) {
        for (const dep of deps) {
          if (dep.kind === 'incompatible') {
            if (!incompatible.has(dep.name)) {
              incompatible.set(dep.name, { ...describe(dep, via), installed: have.has(dep.name) });
            }
            continue;
          }
          if (dep.kind === 'optional') continue; // collected from the root separately
          if (covered(dep.name)) {
            satisfied.add(dep.name);
            continue;
          }
          if (visited.has(dep.name)) continue;
          visited.add(dep.name);
          if (!meta.has(dep.name)) {
            // Not in the catalog: renamed, unlisted, or a typo in the manifest.
            missing.add(dep.name);
            continue;
          }
          required.set(dep.name, describe(dep, via));
          if (visited.size > MAX_DEPENDENCY_NODES) {
            truncated = true;
            continue;
          }
          next.push(dep.name);
        }
      }
      const fetched = await Promise.all(
        next.map(async (dep) => ({ deps: (await this.dependenciesOf(dep)) ?? [], via: dep })),
      );
      frontier = fetched.filter((f) => f.deps.length > 0);
    }

    const optional = rootDeps
      .filter((d) => d.kind === 'optional' && !covered(d.name) && meta.has(d.name))
      .map((d) => ({
        ...describe(d, name),
        defaultEnabled: d.defaultEnabled,
        hidden: d.hidden,
      }));

    const byDownloads = (a: ResolvedDependency, b: ResolvedDependency) =>
      b.downloadsCount - a.downloadsCount;

    return {
      name,
      title: meta.get(name)?.title ?? name,
      required: [...required.values()].sort(byDownloads),
      optional: optional.sort(byDownloads),
      incompatible: [...incompatible.values()].sort(byDownloads),
      satisfied: [...satisfied].sort(),
      missing: [...missing].sort(),
      truncated,
    };
  }

  /** Fetch a mod's full release list from the portal. */
  private async releases(name: string): Promise<ModRelease[]> {
    let res: Response;
    try {
      res = await fetch(`${MOD_PORTAL_BASE}/api/mods/${encodeURIComponent(name)}`, {
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new AppError(`Can't reach the mod portal: ${(err as Error).message}`, 502, 'MOD_PORTAL');
    }
    if (res.status === 404) throw new ValidationError(`The mod portal has no mod named "${name}".`);
    if (!res.ok) throw new AppError(`The mod portal answered HTTP ${res.status}.`, 502, 'MOD_PORTAL');
    const info = (await res.json()) as ModInfoResponse;
    const releases = info.releases ?? [];
    if (releases.length === 0) throw new ValidationError(`The mod "${name}" has no releases.`);
    return releases;
  }

  /**
   * A mod's newest release, restricted to ones built for `gameSeries` ("2.0") when
   * given.
   *
   * "Newest" alone is wrong far more often than it looks: of the 22k mods on the
   * portal, only ~3k have a 2.1 latest release, and 17 of the 100 most-downloaded
   * mods have a latest release that isn't 2.1. Installing one of those produces a
   * container that exits(1) on startup and restarts forever, so refusing here with
   * a message naming the version is strictly better than letting it through.
   */
  async latestRelease(name: string, gameSeries?: string): Promise<ModRelease> {
    const releases = await this.releases(name);
    if (!gameSeries) return releases[releases.length - 1];
    const compatible = releases.filter(
      // A release with no declared version is taken as usable rather than skipped.
      (r) => !r.info_json?.factorio_version || r.info_json.factorio_version === gameSeries,
    );
    if (compatible.length === 0) {
      const latest = releases[releases.length - 1];
      throw new ValidationError(
        `Mod "${name}" has no release for Factorio ${gameSeries} ` +
          `(newest is ${latest.version} for ${latest.info_json?.factorio_version ?? 'an unknown version'}).`,
      );
    }
    return compatible[compatible.length - 1];
  }

  /**
   * A specific pinned version, or the newest compatible one when unpinned. A pin
   * that names a release built for another Factorio series is refused rather than
   * honoured — the pin cannot be satisfied on this server whatever we download.
   */
  async getRelease(name: string, version?: string, gameSeries?: string): Promise<ModRelease> {
    if (!version) return this.latestRelease(name, gameSeries);
    const releases = await this.releases(name);
    const match = releases.find((r) => r.version === version);
    if (!match) throw new ValidationError(`The mod "${name}" has no release ${version}.`);
    const declared = match.info_json?.factorio_version;
    if (gameSeries && declared && declared !== gameSeries) {
      throw new ValidationError(
        `Mod "${name}" is pinned to ${version}, which is built for Factorio ${declared}, ` +
          `not ${gameSeries}.`,
      );
    }
    return match;
  }

  /**
   * Download a mod release into the server's mods dir. `version` pins a specific
   * release; omit for latest. Returns the downloaded version.
   */
  async downloadMod(
    server: ServerRow,
    name: string,
    version?: string,
    opts: Pick<DownloadOptions, 'signal' | 'onProgress'> & { onResult?: (r: { version: string; attempts: number; bytes: number }) => void } = {},
  ): Promise<string> {
    const account = getFactorioAccount(this.db);
    if (!account.username || !account.token) {
      throw new ValidationError(
        'Downloading mods needs a Factorio.com account. Set it in FSM Settings → Factorio.com account.',
      );
    }
    const release = await this.getRelease(name, version, await this.seriesFor(server));
    const url =
      `${MOD_PORTAL_BASE}${release.download_url}` +
      `?username=${encodeURIComponent(account.username)}` +
      `&token=${encodeURIComponent(account.token)}`;
    if (path.basename(release.file_name) !== release.file_name) throw new ValidationError('The mod portal sent an unsafe file name.');

    const modsDir = serverFiles.modsDir(server.id);
    fs.mkdirSync(modsDir, { recursive: true });
    const result = await downloadFile(url, path.join(modsDir, release.file_name), { ...opts, sha1: release.sha1 });
    opts.onResult?.({ version: release.version, ...result });
    // Remove any previously-downloaded versions of this mod to avoid conflicts.
    for (const f of fs.readdirSync(modsDir)) {
      if (isZipOf(name, f) && f !== release.file_name) fs.rmSync(path.join(modsDir, f));
    }
    return release.version;
  }

  /**
   * Apply a desired mod list: write mod-list.json and download the zip for every
   * enabled non-base mod. Returns per-mod results so the caller/UI can report
   * partial failures without aborting the whole operation.
   */
  async applyModList(
    server: ServerRow,
    entries: ModEntry[],
  ): Promise<{ downloaded: { name: string; version: string }[]; errors: { name: string; error: string }[] }> {
    serverFiles.writeModList(server.id, entries);
    const downloaded: { name: string; version: string }[] = [];
    const errors: { name: string; error: string }[] = [];
    for (const entry of entries) {
      if (!entry.enabled || BUNDLED_MODS.has(entry.name)) continue;
      try {
        const version = await this.downloadMod(server, entry.name, entry.version);
        downloaded.push({ name: entry.name, version });
      } catch (err) {
        errors.push({ name: entry.name, error: (err as Error).message });
      }
    }
    return { downloaded, errors };
  }

  /**
   * Manifests of every mod zip in a server's mods dir. Unreadable zips are skipped
   * rather than thrown on: a corrupt file shows up as its mod being "not
   * downloaded", which is both true and actionable, instead of failing the whole
   * pre-start check.
   */
  installedMods(serverId: string): InstalledMod[] {
    const dir = serverFiles.modsDir(serverId);
    if (!fs.existsSync(dir)) return [];
    const out: InstalledMod[] = [];
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.zip')) continue;
      try {
        const full = path.join(dir, file);
        const { mtimeMs, size } = fs.statSync(full);
        const hit = this.zipCache.get(full);
        const info =
          hit && hit.mtimeMs === mtimeMs && hit.size === size
            ? hit.info
            : readModZipInfo(fs.readFileSync(full));
        this.zipCache.set(full, { mtimeMs, size, info });
        if (info) out.push(info);
      } catch {
        /* not a readable mod zip — treated as absent */
      }
    }
    return out;
  }

  /** File size of each installed mod. */
  modSizes(serverId: string): Map<string, number> {
    const dir = serverFiles.modsDir(serverId) + path.sep;
    this.installedMods(serverId); // reads what changed
    const out = new Map<string, number>();
    for (const [file, { info, size }] of this.zipCache) {
      if (info && file.startsWith(dir) && fs.existsSync(file)) out.set(info.name, size);
    }
    return out;
  }

  /**
   * Enabled mods with no zip on disk, in list order. Bundled mods never count —
   * they ship in the image and are not portal downloads.
   */
  missingMods(serverId: string, entries: ModEntry[] = this.getModList(serverId)): string[] {
    const installed = new Set(this.installedMods(serverId).map((m) => m.name));
    return entries
      .filter((e) => e.enabled && !BUNDLED_MODS.has(e.name) && !installed.has(e.name))
      .map((e) => e.name);
  }

  /**
   * Download whatever a server has enabled but doesn't have on disk.
   *
   * This is what makes a mod list self-healing: applying a pack writes the list
   * before the downloads run, so any failure used to leave the list enabled with
   * no zips and no way back except a manual re-save. Returns the failures rather
   * than throwing, so the caller can report every one instead of the first.
   */
  async downloadMissing(server: ServerRow): Promise<{ name: string; error: string }[]> {
    const failures: { name: string; error: string }[] = [];
    const entries = this.getModList(server.id);
    const byName = new Map(entries.map((e) => [e.name, e]));
    for (const name of this.missingMods(server.id, entries)) {
      try {
        await this.downloadMod(server, name, byName.get(name)?.version);
      } catch (err) {
        failures.push({ name, error: (err as Error).message });
      }
    }
    return failures;
  }

  getModList(serverId: string): ModEntry[] {
    return serverFiles.readModList(serverId);
  }

  /** What mod a file is. Its name becomes a file name, so it must be a plain one. */
  readUpload(data: Buffer): { name: string; version: string } {
    try {
      const info = readModZipInfo(data);
      if (!info) throw new Error('info.json missing name/version');
      if (!/^[A-Za-z0-9_][A-Za-z0-9_\-. ]{0,99}$/.test(info.name)) throw new Error('its name has unusual characters');
      if (!/^\d+(\.\d+){1,3}$/.test(info.version)) throw new Error('its version is not a number like 1.0.0');
      return { name: info.name, version: info.version };
    } catch (err) {
      throw new ValidationError(`That file isn't a Factorio mod: ${(err as Error).message}`);
    }
  }

  /**
   * Install a mod from an uploaded .zip. Reads the real name+version from the
   * zip's info.json (rather than trusting the filename), stores it as
   * `<name>_<version>.zip`, removes older versions of the same mod, and adds it
   * to mod-list.json enabled.
   */
  uploadModZip(serverId: string, data: Buffer): { name: string; version: string } {
    const { name, version } = this.readUpload(data);

    const modsDir = serverFiles.modsDir(serverId);
    fs.mkdirSync(modsDir, { recursive: true });
    for (const f of fs.readdirSync(modsDir)) {
      if (isZipOf(name, f)) fs.rmSync(path.join(modsDir, f));
    }
    fs.writeFileSync(path.join(modsDir, `${name}_${version}.zip`), data);

    const list = serverFiles.readModList(serverId);
    if (!list.some((m) => m.name === name)) list.push({ name, enabled: true });
    serverFiles.writeModList(serverId, list);
    return { name, version };
  }

  /** Reset a server's mods to just `base` and delete all downloaded zips. */
  deleteAllMods(serverId: string): void {
    const modsDir = serverFiles.modsDir(serverId);
    if (fs.existsSync(modsDir)) {
      for (const f of fs.readdirSync(modsDir)) {
        if (f.endsWith('.zip')) fs.rmSync(path.join(modsDir, f));
      }
    }
    serverFiles.writeModList(serverId, [{ name: 'base', enabled: true }]);
  }

  /** Re-download the latest release of every enabled non-base mod. */
  async updateAll(
    server: ServerRow,
  ): Promise<{ updated: { name: string; version: string }[]; errors: { name: string; error: string }[] }> {
    const updated: { name: string; version: string }[] = [];
    const errors: { name: string; error: string }[] = [];
    for (const entry of serverFiles.readModList(server.id)) {
      if (!entry.enabled || BUNDLED_MODS.has(entry.name)) continue;
      try {
        // Force latest: ignore any pin.
        const version = await this.downloadMod(server, entry.name);
        updated.push({ name: entry.name, version });
      } catch (err) {
        errors.push({ name: entry.name, error: (err as Error).message });
      }
    }
    return { updated, errors };
  }

  /** Export a shareable manifest of a server's mod list (names + enabled flags). */
  exportManifest(serverId: string): { mods: ModEntry[] } {
    return { mods: serverFiles.readModList(serverId) };
  }
}
