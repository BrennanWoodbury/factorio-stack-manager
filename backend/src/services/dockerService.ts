import Docker from 'dockerode';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import type { AppConfig } from '../config.js';
import type { ServerRow } from '../db/models.js';
import { DockerError, NotFoundError } from '../lib/errors.js';
import { getLogger } from '../lib/logger.js';
import { getHostServersDir } from '../config.js';
import { StoppedByUserError, TempContainers, type TempHandle, type TempPurpose } from './tempContainers.js';
import { sameName, type FactorioImage, type UnusedVolume } from './imageCleanup.js';
import { ImagePulls, type ImageDownload, type PullEvent } from './imagePulls.js';
import { msg, t } from '../lib/i18n.js';

const log = getLogger('docker');

/**
 * Internal (container-side) RCON port. RCON is never forwarded externally, so its
 * container port is fixed and every container can share it (they're in separate
 * network namespaces); the manager reaches each one by its unique network alias.
 *
 * The GAME port, by contrast, is bound inside the container to the server's own
 * allocated port (via the image's PORT env → `--port`) and published 1:1 to the
 * host, so external == host == container == the SRV-advertised port with no
 * translation anywhere. That end-to-end match is required for Factorio's public
 * server listing / NAT punch-through to advertise the reachable port.
 */
export const RCON_PORT_INTERNAL = 27015;

export const MANAGED_LABEL = 'factorio-stack-manager.managed';
export const SERVER_ID_LABEL = 'factorio-stack-manager.server-id';
/**
 * Labels every container created before the "Factorio Stack Manager" rebrand
 * carries. Docker labels are immutable once a container exists, so an already-
 * running Factorio server can never be relabelled without recreating it — which
 * would kill a live game. Every place that discovers "is this ours" must
 * therefore recognize either label; only newly-created containers get the new one.
 */
export const LEGACY_MANAGED_LABEL = 'factorio-manager.managed';
export const LEGACY_SERVER_ID_LABEL = 'factorio-manager.server-id';

/** Throwaway containers, marked with the install that made them (several can share a host). */
const TEMP_LABEL = 'factorio-stack-manager.temp';
/**
 * The install that made a container: its servers folder on the host, which no two installs share.
 * Several FSMs can run on one Docker host (a release beside a scratch build); each stops, lists
 * and cleans up only what is its own.
 */
export const INSTANCE_LABEL = 'factorio-stack-manager.instance';

/** The label Docker (23 and later) puts on a volume it made for a container, rather than one someone named. */
export const ANONYMOUS_VOLUME_LABEL = 'com.docker.volume.anonymous';

type Listed = { Labels?: Record<string, string> };
const serverIdOf = (c: Listed) => c.Labels?.[SERVER_ID_LABEL] ?? c.Labels?.[LEGACY_SERVER_ID_LABEL];
const isManaged = (c: Listed) => c.Labels?.[MANAGED_LABEL] === 'true' || c.Labels?.[LEGACY_MANAGED_LABEL] === 'true' || !!c.Labels?.[TEMP_LABEL];

/**
 * Whether a container belongs to this install: labelled with it, or, made before that label,
 * a throwaway labelled with its folder or a container of one of its servers.
 */
export function ownedHere(c: Listed, isOurServer: (id: string) => boolean): boolean {
  const here = getHostServersDir();
  const install = c.Labels?.[INSTANCE_LABEL];
  if (install !== undefined) return install === here;
  const temp = c.Labels?.[TEMP_LABEL];
  if (temp !== undefined) return temp === here;
  const id = serverIdOf(c);
  return !!id && isOurServer(id);
}

export interface ContainerStatus {
  containerId?: string;
  imageId?: string;
  saveName?: string;
  exists: boolean;
  running: boolean;
  /** Factorio version declared by the exact image backing a running container. */
  factorioVersion?: string;
  startedAt?: string;
  state?: string;
  /** Docker records a rejected start here even when the container is still created. */
  startError?: string;
  /** Exit code of the last run — meaningful only once it has exited at least once. */
  exitCode?: number;
  oomKilled?: boolean;
  /** How many times the restart policy has restarted it. Non-zero means it died. */
  restartCount?: number;
}

/**
 * The value for the image's `DLC_SPACE_AGE` entrypoint variable (docker-dlc.sh).
 *
 * The image ships `ENV DLC_SPACE_AGE=true`, and its entrypoint rewrites
 * mod-list.json on *every* container start — after we've written our own. So
 * leaving it unset silently force-enables space-age/quality/elevated-rails on
 * servers that must not have them (a modded_vanilla pack like nullius then dies
 * with "Incompatible with space-age" on each restart).
 *
 * The variable accepts a space-separated mod list as well as true/false, which
 * is what makes "Space Age - without Quality" expressible: name the mods to keep
 * and the entrypoint disables the rest of the bundle. The list mirrors the
 * dependency closure `modEnablementFor` computes for each mode, so the
 * entrypoint reinforces our mod-list.json instead of fighting it.
 */
function dlcSpaceAgeFor(gameMode: string | null | undefined): string {
  switch (gameMode) {
    case 'space_age':
    case 'modded_space_age':
      return 'true';
    // space-age pulls in elevated-rails in every image profile, so the closure of
    // ['space-age'] is exactly these two once quality is excluded.
    case 'space_age_no_quality':
      return 'space-age elevated-rails';
    default:
      return 'false';
  }
}

/**
 * The stored status for a container state.
 *
 * `crashed` exists because Docker reports `restarting` only while it waits out the
 * backoff between crashes: a server dying on startup would otherwise read as plain
 * `stopped`, the one status that suggests nothing is wrong. Shared with the startup
 * reconcile so a crash loop isn't relabelled `stopped` when the manager restarts.
 */
export function containerStatusLabel(cs: ContainerStatus): string {
  if (cs.state === 'restarting') return 'crashed';
  return cs.running ? 'running' : 'stopped';
}

/**
 * Host ports Docker named in a bind failure, e.g.
 *   Bind for 0.0.0.0:34197 failed: port is already allocated
 *
 * Empty when the error isn't a port conflict, which is how callers tell the two
 * apart — there is no status code that distinguishes it.
 */
export function conflictingHostPorts(err: unknown): number[] {
  const message = err instanceof Error ? err.message : String(err ?? '');
  if (!/port is already allocated|address already in use/i.test(message)) return [];
  const ports = [...message.matchAll(/Bind for [^\s]*?:(\d+)/g)].map((m) => Number(m[1]));
  return ports.filter((p) => Number.isInteger(p) && p > 0);
}

/**
 * Wraps dockerode to create/start/stop/remove the per-server Factorio containers.
 *
 * Port mapping (the crux of the networking model):
 *   - game: <allocatedGamePort>:<allocatedGamePort>/udp — Factorio inside the
 *     container binds the same allocated port (PORT env → `--port`), and it's
 *     published 1:1 on 0.0.0.0. So external == host == container == advertised SRV
 *     port with no translation, which keeps Factorio's public listing / NAT
 *     punch-through pointing at the actually-reachable port.
 *   - rcon: 127.0.0.1:<allocatedRconPort>:27015/tcp — published only on host
 *     loopback, never externally, never in DNS.
 * Additionally every Factorio container joins a shared user-defined network so the
 * (containerised) manager can reach RCON at <containerName>:27015 without relying
 * on host loopback at all.
 */
/** A container's `HostConfig.NetworkMode` means the host's own network. */
export function isHostNetwork(networkMode: string | undefined | null): boolean {
  return networkMode === 'host';
}

/** How a container is networked, in the three words the usage ping uses. */
export type NetworkKind = 'host' | 'bridge' | 'unknown';

/** `host` for the host's network, `bridge` for a bridge or a named network, `unknown` for anything else. */
export function networkKindOf(networkMode: string | undefined | null): NetworkKind {
  if (!networkMode || networkMode === 'none' || networkMode.startsWith('container:')) return 'unknown';
  return isHostNetwork(networkMode) ? 'host' : 'bridge';
}

/**
 * Container IDs that /proc/self/mountinfo or /proc/self/cgroup might name, most likely
 * first. Docker bind-mounts /etc/hostname, /etc/hosts and /etc/resolv.conf from
 * `.../containers/<id>/`, which names us whatever the network mode; other 64-hex strings
 * (overlay layers) come after, for setups that only show one in the cgroup path.
 */
export function containerIdCandidates(text: string): string[] {
  const named = [...text.matchAll(/\/containers\/([0-9a-f]{64})\b/g)].map((m) => m[1]);
  const any = text.match(/[0-9a-f]{64}/g) ?? [];
  return [...new Set([...named, ...any])];
}

/**
 * The tag in the image name a container was created with: `latest` when it names none, as
 * Docker reads it, and null for a bare image ID or a digest, which have no tag.
 */
export function imageTagOf(image: string | undefined | null): string | null {
  const [name, digest] = (image ?? '').trim().split('@');
  if (!name || /^(sha256:)?[0-9a-f]{12,64}$/.test(name)) return null;
  // After the last slash, so a registry's port isn't taken for a tag.
  const tag = /:([^:/]+)$/.exec(name)?.[1];
  return tag ?? (digest ? null : 'latest');
}

export class DockerService {
  private readonly docker: Docker;
  /** Image IDs are immutable, so their Factorio-version labels are safe to retain. */
  private readonly factorioVersions = new Map<string, Promise<string | undefined>>();

  /** Short-lived containers, for the dashboard's list. */
  readonly temp = new TempContainers();
  /** Host folder to mount as a server's mods, when it uses a modpack. Set at startup. */
  modsMount: (serverId: string) => string | null = () => null;
  /** Official expansion mods a modpack server runs, or null to go by its game mode. */
  packExpansions: (serverId: string) => string[] | null = () => null;

  private binds(serverId: string, hostDataDir: string): string[] {
    const mods = this.modsMount(serverId);
    return [`${hostDataDir}:/factorio`, ...(mods ? [`${mods}:/factorio/mods`] : [])];
  }

  private tempLabel(): Record<string, string> {
    return { [TEMP_LABEL]: getHostServersDir(), ...this.instanceLabel() };
  }

  private instanceLabel(): Record<string, string> {
    return { [INSTANCE_LABEL]: getHostServersDir() };
  }

  /** Remove throwaway containers left over from an earlier run of this install. */
  async removeLeftoverTemp(): Promise<number> {
    const list = await this.docker.listContainers({
      all: true,
      filters: { label: [`${TEMP_LABEL}=${getHostServersDir()}`] },
    });
    await Promise.all(list.map((c) => this.docker.getContainer(c.Id).remove({ force: true, v: true }).catch(() => {})));
    return list.length;
  }

  constructor(private readonly config: AppConfig) {
    this.docker = new Docker({ socketPath: config.dockerSocket });
  }

  /** Deterministic container name; also used as the RCON network hostname. */
  containerName(serverId: string): string {
    return `ftm-${serverId}`;
  }

  /**
   * Resolve the Docker image for a server. A per-server `factorio_tag` overrides
   * just the tag of the configured base repo (e.g. FACTORIO_IMAGE
   * `factoriotools/factorio:stable` + tag `latest` => `factoriotools/factorio:latest`);
   * empty tag uses the global image as-is.
   */
  imageFor(server: { factorio_tag?: string | null }): string {
    const tag = (server.factorio_tag ?? '').trim();
    if (!tag) return this.config.factorioImage;
    const base = this.config.factorioImage;
    // Split off the existing tag, being careful not to treat a registry port
    // (host:5000/...) as a tag: the tag colon must come after the last slash.
    const lastColon = base.lastIndexOf(':');
    const lastSlash = base.lastIndexOf('/');
    const repo = lastColon > lastSlash ? base.slice(0, lastColon) : base;
    return `${repo}:${tag}`;
  }

  /**
   * Ensure an image is available, pulling on EVERY call so moving tags (stable,
   * latest) pick up updates on each container (re)create. If the pull fails but we
   * already have a local copy (e.g. registry unreachable / offline), we proceed
   * with the local image rather than blocking the start.
   */
  async ensureImage(image: string): Promise<void> {
    try {
      log.info(`pulling ${image} (checking for updates) …`);
      await this.pullImage(image);
      log.info(`${image} up to date`);
    } catch (pullErr) {
      try {
        await this.docker.getImage(image).inspect();
        log.warn(`pull ${image} failed; using local copy`, { error: pullErr });
      } catch {
        throw pullErr instanceof DockerError
          ? pullErr
          : new DockerError(t('docker.image_unavailable', { image, error: (pullErr as Error).message }));
      }
    }
  }

  /**
   * Name an image that is already here by its exact version, so a template pinned to
   * that version runs it without a pull. A moving tag such as stable can point at a
   * newer release by now, so the version stored in the image must match: otherwise it
   * isn't named, and the exact version is pulled from the registry when it's needed.
   * Returns whether the image was named.
   */
  async nameImage(from: string, version: string): Promise<boolean> {
    const repo = from.replace(/:[^/:]*$/, '');
    const image = this.docker.getImage(from);
    const holds = (await image.inspect()).Config?.Labels?.['factorio.version'];
    if (holds !== version) {
      log.warn(`not naming ${from} as ${repo}:${version}: it holds Factorio ${holds ?? 'of an unknown version'}`);
      return false;
    }
    await image.tag({ repo, tag: version });
    return true;
  }

  /** The configured image's repository, without a tag. */
  private imageRepo(): string {
    const base = this.config.factorioImage;
    const lastColon = base.lastIndexOf(':');
    return sameName(lastColon > base.lastIndexOf('/') ? base.slice(0, lastColon) : base);
  }

  /** The Factorio images here: those of the configured repository, named or not. */
  async factorioImages(): Promise<FactorioImage[]> {
    const repo = this.imageRepo();
    const ours = (ref: string) => sameName(ref).startsWith(`${repo}:`) || sameName(ref).startsWith(`${repo}@`);
    const list = await this.docker.listImages({ filters: { label: ['factorio.version'] } });
    return list
      .map((i) => ({
        id: i.Id,
        tags: (i.RepoTags ?? []).filter((t) => t !== '<none>:<none>'),
        digests: i.RepoDigests ?? [],
        size: i.Size,
        version: i.Labels?.['factorio.version'],
      }))
      // Named only in this repository, or unnamed and pulled from it.
      .filter((i) => (i.tags.length > 0 ? i.tags.every(ours) : i.digests.some(ours)))
      .map(({ digests: _, ...i }) => i);
  }

  /** IDs of the images any container uses, running or stopped. */
  async imagesInContainers(): Promise<Set<string>> {
    return new Set((await this.docker.listContainers({ all: true })).map((c) => c.ImageID));
  }

  /** Remove an image by each of its names, or by its ID when it has none. Never forced. */
  async removeImage(image: FactorioImage): Promise<void> {
    if (image.tags.length === 0) {
      await this.docker.getImage(image.id).remove();
      return;
    }
    for (const tag of image.tags) await this.docker.getImage(tag).remove();
  }

  /**
   * The volumes no container uses, running or stopped (Docker's `dangling` filter), with what
   * the disk-usage API (`/system/df`) says of each: whether Docker labelled it anonymous
   * (`com.docker.volume.anonymous`, set since Docker 23; older ones have no such label) and
   * its size in bytes (`UsageData.Size`, null when Docker doesn't know it, which it reports as -1).
   */
  async unusedVolumes(): Promise<UnusedVolume[]> {
    const [{ Volumes: dangling }, df] = await Promise.all([
      this.docker.listVolumes({ filters: { dangling: ['true'] } }),
      this.docker.df() as Promise<{ Volumes?: { Name: string; Labels?: Record<string, string> | null; UsageData?: { Size?: number; RefCount?: number } | null }[] | null }>,
    ]);
    const usage = new Map((df.Volumes ?? []).map((v) => [v.Name, v]));
    return (dangling ?? []).map((v) => {
      const u = usage.get(v.Name);
      const size = u?.UsageData?.Size;
      const labels = { ...(v.Labels ?? {}), ...(u?.Labels ?? {}) };
      return {
        name: v.Name,
        anonymous: ANONYMOUS_VOLUME_LABEL in labels,
        size: typeof size === 'number' && size >= 0 ? size : null,
        // Counted again from the disk-usage answer, in case a container took it since the list.
        inUse: (u?.UsageData?.RefCount ?? 0) > 0,
      };
    });
  }

  /**
   * How many anonymous volumes no container uses, from the volume list alone (no disk-usage
   * call, so it's cheap enough for a page load). Some may hold data and so are kept by a clean-up.
   */
  async anonymousUnusedVolumeCount(): Promise<number> {
    const { Volumes } = await this.docker.listVolumes({ filters: { dangling: ['true'], label: [ANONYMOUS_VOLUME_LABEL] } });
    return (Volumes ?? []).length;
  }

  /** Remove a volume. Never forced, so Docker refuses one a container uses. */
  async removeVolume(name: string): Promise<void> {
    await this.docker.getVolume(name).remove();
  }

  private readonly pulls = new ImagePulls((image, signal, onEvent) => this.runPull(image, signal, onEvent));

  /** Download an image, or its newer release. Joins a download of it that is under way. */
  pullImage(image: string, signal?: AbortSignal): Promise<void> {
    return this.pulls.pull(image, signal);
  }

  /** Download an image only if it isn't here, without looking for a newer one. Returns whether it was downloaded. */
  async downloadImage(image: string): Promise<boolean> {
    if (await this.imageIdentity(image, { pullIfMissing: false })) return false;
    await this.pullImage(image);
    return true;
  }

  /** How far an image's download is (null when there is none), and why the last one failed. */
  imageDownload(image: string): { download: ImageDownload | null; error: string | null } {
    return { download: this.pulls.progress(image), error: this.pulls.error(image) };
  }

  private async runPull(image: string, signal: AbortSignal, onEvent: (event: PullEvent) => void): Promise<void> {
    const failed = (error?: string) => new DockerError(t('docker.pull_failed', { image, error: error || t('docker.nothing_back') }));
    await new Promise<void>((resolve, reject) => {
      this.docker.pull(image, { abortSignal: signal }, (err, stream) => {
        if (err || !stream) return reject(failed(err?.message));
        // Docker reports a failure part way through as an event, and ends as if all went well.
        let problem: string | undefined;
        this.docker.modem.followProgress(
          stream,
          (doneErr: Error | null) => (doneErr || problem ? reject(failed(doneErr?.message ?? problem)) : resolve()),
          (event: PullEvent) => {
            problem ??= event.error;
            onEvent(event);
          },
        );
      });
    });
    // It can also just stop, as when Docker restarts.
    await this.docker.getImage(image).inspect().catch(() => Promise.reject(failed()));
  }

  /**
   * Gracefully stop every running container of this install (see ownedHere): another FSM's
   * servers on the same host are left alone. Stops happen in parallel so total time ≈ one
   * container's stop timeout. Used on manager shutdown. Returns how many were stopped.
   */
  async stopAllManaged(isOurServer: (id: string) => boolean, timeoutSecs = 30): Promise<number> {
    const list = (await this.managedContainers()).filter((c) => ownedHere(c, isOurServer));
    await Promise.all(
      list.map(async (c) => {
        try {
          await this.docker.getContainer(c.Id).stop({ t: timeoutSecs });
        } catch (err) {
          const code = (err as { statusCode?: number }).statusCode;
          if (code !== 304 && code !== 404) {
            log.warn(`stop ${c.Names?.[0] ?? c.Id} failed`, { error: err });
          }
        }
      }),
    );
    return list.length;
  }

  /** Docker wants every label it is asked for, and a container has only one generation's. */
  private async managedContainers() {
    return (await this.docker.listContainers()).filter(
      (c) => c.Labels?.[MANAGED_LABEL] === 'true' || c.Labels?.[LEGACY_MANAGED_LABEL] === 'true',
    );
  }

  /** IDs of this install's servers with a running container. */
  async runningServerIds(isOurServer: (id: string) => boolean): Promise<string[]> {
    return (await this.managedContainers())
      .filter((c) => ownedHere(c, isOurServer) && !c.Labels?.[TEMP_LABEL])
      .map(serverIdOf)
      .filter((id): id is string => !!id && isOurServer(id));
  }

  /** This install's servers that are up, each with the game port Docker publishes for it. */
  async runningGames(isOurServer: (id: string) => boolean): Promise<{ id: string; port: number }[]> {
    return (await this.managedContainers())
      // A crash-looping container is listed too, as `restarting`.
      .filter((c) => c.State === 'running' && ownedHere(c, isOurServer) && !c.Labels?.[TEMP_LABEL])
      .flatMap((c) => {
        const id = serverIdOf(c);
        const port = c.Ports?.find((p) => p.Type === 'udp' && p.PublicPort)?.PublicPort;
        return id && port && isOurServer(id) ? [{ id, port }] : [];
      });
  }

  /** Whether another FSM install has containers on this Docker host, running or not. */
  async otherInstallHere(isOurServer: (id: string) => boolean): Promise<boolean> {
    return (await this.docker.listContainers({ all: true })).some((c) => isManaged(c) && !ownedHere(c, isOurServer));
  }

  /** IDs of the images this install's containers use, running or not. */
  async imagesInOwnContainers(isOurServer: (id: string) => boolean): Promise<Set<string>> {
    return new Set((await this.docker.listContainers({ all: true })).filter((c) => isManaged(c) && ownedHere(c, isOurServer)).map((c) => c.ImageID));
  }

  /**
   * Host ports currently published by *any* container, ours or not.
   *
   * The allocator's table only knows what this manager handed out; a Factorio
   * server someone runs from another compose file holds a real port that would
   * otherwise be handed out and fail at start. Only running containers publish
   * bindings, so stopped ones are excluded on purpose.
   *
   * `excludeServerId`, when given, skips that server's own container. A restart
   * recreates the container without stopping it first, so its own still-running
   * container would otherwise show its current ports as "taken" — which would
   * bounce the server off its own port on every restart instead of keeping it.
   *
   * This cannot see a native process holding a port — nothing short of binding it
   * can, and the manager runs in its own network namespace. That case is caught
   * at start instead, where Docker reports the conflict.
   */
  async hostPortsInUse(excludeServerId?: string): Promise<Set<number>> {
    const ports = new Set<number>();
    try {
      for (const c of await this.docker.listContainers()) {
        if (
          excludeServerId &&
          (c.Labels?.[SERVER_ID_LABEL] === excludeServerId ||
            c.Labels?.[LEGACY_SERVER_ID_LABEL] === excludeServerId)
        )
          continue;
        for (const p of c.Ports ?? []) {
          if (typeof p.PublicPort === 'number') ports.add(p.PublicPort);
        }
      }
    } catch (err) {
      // Never block an allocation on this: it is an optimisation over the
      // authoritative check, which is the bind itself.
      log.warn('could not list published ports', { error: err });
    }
    return ports;
  }

  async ping(): Promise<void> {
    try {
      await this.docker.ping();
    } catch (err) {
      throw new DockerError(t('docker.unreachable', { error: (err as Error).message }));
    }
  }

  /** Create the shared bridge network if it doesn't already exist. */
  async ensureNetwork(): Promise<void> {
    const name = this.config.factorioNetwork;
    try {
      const networks = await this.docker.listNetworks({ filters: { name: [name] } });
      if (networks.some((n) => n.Name === name)) return;
      await this.docker.createNetwork({ Name: name, Driver: 'bridge', CheckDuplicate: true });
      log.info(`created network ${name}`);
    } catch (err) {
      throw new DockerError(t('docker.network', { error: (err as Error).message }));
    }
  }

  /**
   * Our own container, when the manager runs inside one. Null on a host-mode dev
   * backend, which is not an error — the callers below just skip their work.
   *
   * Docker names a container's hostname after its short ID unless overridden, and
   * the API accepts an ID prefix, so that's the cheap path. Templates that set an
   * explicit hostname (Unraid does) fall through to the container ID that appears
   * in our own mountinfo/cgroup lines.
   */
  private selfIdPromise?: Promise<string | null>;
  async selfContainerId(): Promise<string | null> {
    this.selfIdPromise ??= (async () => {
      try {
        const byHostname = await this.docker.getContainer(os.hostname()).inspect();
        return byHostname.Id;
      } catch {
        /* hostname isn't our container ID (host networking uses the host's name) — fall through */
      }
      for (const file of ['/proc/self/mountinfo', '/proc/self/cgroup']) {
        let text: string;
        try {
          text = fs.readFileSync(file, 'utf8');
        } catch {
          continue;
        }
        for (const candidate of containerIdCandidates(text)) {
          try {
            // Confirm it really is a container we can see, not an image layer hash.
            return (await this.docker.getContainer(candidate).inspect()).Id;
          } catch {
            /* try the next candidate */
          }
        }
      }
      return null;
    })();
    return this.selfIdPromise;
  }

  /**
   * Whether the manager's own container runs on the host's network (`--network host`,
   * Unraid's Network Type: Host). False when it's on a bridge or isn't containerised.
   * A container's network mode can't change without recreating it, so this is asked once.
   */
  private hostNetworkPromise?: Promise<boolean>;
  onHostNetwork(): Promise<boolean> {
    this.hostNetworkPromise ??= (async () => {
      const id = await this.selfContainerId();
      if (!id) return false;
      try {
        return isHostNetwork((await this.docker.getContainer(id).inspect()).HostConfig?.NetworkMode);
      } catch {
        return false;
      }
    })();
    return this.hostNetworkPromise;
  }

  /**
   * How FSM's own container is networked, for the usage ping. `unknown` when FSM isn't in a
   * container or it can't be read; never throws. Asked once, like {@link onHostNetwork}.
   */
  private networkKindPromise?: Promise<NetworkKind>;
  networkKind(): Promise<NetworkKind> {
    this.networkKindPromise ??= (async () => {
      try {
        const id = await this.selfContainerId();
        if (!id) return 'unknown';
        return networkKindOf((await this.docker.getContainer(id).inspect()).HostConfig?.NetworkMode);
      } catch {
        return 'unknown';
      }
    })();
    return this.networkKindPromise;
  }

  /**
   * The image tag FSM's own container was started with, such as `scratch` or `latest`. Null when
   * FSM runs from source (that container's image isn't FSM's), can't find its container, or the
   * image has no tag. It can't change while FSM runs, so it's read once; a failed read is retried.
   */
  private imageTagPromise?: Promise<string | null>;
  async imageTag(): Promise<string | null> {
    if (!this.config.fromImage) return null;
    this.imageTagPromise ??= (async () => {
      const id = await this.selfContainerId();
      if (!id) return null;
      try {
        return imageTagOf((await this.docker.getContainer(id).inspect()).Config?.Image);
      } catch {
        this.imageTagPromise = undefined;
        return null;
      }
    })();
    return this.imageTagPromise;
  }

  /**
   * Attach the manager itself to the Factorio network, so it can reach each
   * server's RCON at `<containerName>:27015`.
   *
   * Without this the manager has to be placed on that network at create time,
   * which compose can express but a one-click install can't: the network doesn't
   * exist until the manager first runs. Getting it wrong is quietly broken rather
   * than obviously broken — servers start and play fine, while the console and
   * player list fail with ENOTFOUND. Doing it here means a plain bridge container
   * works with no manual network setup.
   */
  async ensureSelfOnNetwork(): Promise<void> {
    const id = await this.selfContainerId();
    if (!id) return; // not containerised (host-mode dev) — RCON_MODE=loopback applies
    // On the host's network RCON goes to the published loopback port instead, and
    // Docker can't attach a host-network container to a bridge anyway.
    if (await this.onHostNetwork()) return;
    const name = this.config.factorioNetwork;
    try {
      const net = await this.docker.getNetwork(name).inspect();
      if (Object.keys(net.Containers ?? {}).some((c) => c === id)) return; // already attached
      await this.docker.getNetwork(name).connect({ Container: id });
      log.info(`attached manager to ${name} for RCON`);
    } catch (err) {
      const msg = (err as Error).message;
      if (/already exists|already attached|endpoint with name/i.test(msg)) return;
      log.warn(`could not attach the manager to ${name} — RCON may fail`, { error: err });
    }
  }

  /**
   * The host path backing a path inside our own container, or null if we can't
   * tell. Factorio containers are siblings on the host daemon, so their bind
   * mounts must be expressed in *host* paths — which we otherwise have to be told
   * (HOST_SERVERS_DIR) or have to assume the data dir is mounted at an identical
   * path on both sides. Reading our own mount table removes both requirements,
   * and with them a misconfiguration whose symptom is a server that starts with
   * none of its saves.
   */
  async resolveHostPath(containerPath: string): Promise<string | null> {
    const id = await this.selfContainerId();
    if (!id) return null;
    try {
      const info = await this.docker.getContainer(id).inspect();
      const target = path.resolve(containerPath);
      let best: { source: string; destination: string } | null = null;
      for (const m of info.Mounts ?? []) {
        const dest = path.resolve(m.Destination);
        const inside = target === dest || target.startsWith(`${dest}${path.sep}`);
        if (!inside) continue;
        // Longest matching destination wins — mounts can nest.
        if (!best || dest.length > best.destination.length) {
          best = { source: m.Source, destination: dest };
        }
      }
      if (!best) return null;
      return path.join(best.source, path.relative(best.destination, target));
    } catch {
      return null;
    }
  }

  private envFor(server: ServerRow): string[] {
    const env: Record<string, string> = {
      SAVE_NAME: server.save_name,
      GENERATE_NEW_SAVE: server.generate_new_save === 1 ? 'true' : 'false',
      LOAD_LATEST_SAVE: 'false',
      // The image's startup script rewrites mod-list.json from this; with a shared
      // list it must say exactly what the modpack says.
      DLC_SPACE_AGE: this.packExpansions(server.id)?.join(' ') ?? dlcSpaceAgeFor(server.game_mode),
      // Bind Factorio inside the container to the server's own allocated game port
      // so it matches the host/external/SRV port 1:1 (no translation). RCON stays on
      // the fixed internal port (loopback/Docker-network only, never forwarded).
      PORT: String(server.game_port),
      RCON_PORT: String(RCON_PORT_INTERNAL),
      RCON_PASSWORD: server.rcon_password,
      // We manage mods ourselves via the Mod Portal API, so keep the image from
      // trying to update them on boot (which would also fail without creds). Note
      // this also means the image's USERNAME/TOKEN env vars (its mod-updater's only
      // consumer) are never read — the account credentials for public-server listing
      // go into server-settings.json instead (see ServerFilesService.effectiveSettings).
      UPDATE_MODS_ON_START: 'false',
    };
    if (this.config.puid) env.PUID = this.config.puid;
    if (this.config.pgid) env.PGID = this.config.pgid;
    return Object.entries(env).map(([k, v]) => `${k}=${v}`);
  }

  /**
   * Create (but do not start) the container for a server. `hostDataDir` must be
   * the path as the *Docker daemon* sees it (the host path), not the manager's
   * in-container view. Returns the container id.
   */
  async createContainer(server: ServerRow, hostDataDir: string): Promise<string> {
    const gamePort = String(server.game_port);
    const rconPort = String(server.rcon_port);
    const image = this.imageFor(server);
    await this.ensureImage(image);
    try {
      const container = await this.docker.createContainer({
        name: this.containerName(server.id),
        Image: image,
        Env: this.envFor(server),
        ExposedPorts: {
          [`${gamePort}/udp`]: {},
          [`${RCON_PORT_INTERNAL}/tcp`]: {},
        },
        Labels: {
          [MANAGED_LABEL]: 'true',
          [SERVER_ID_LABEL]: server.id,
          ...this.instanceLabel(),
        },
        // Docker's own stops (host shutdown, daemon restart) wait this long for Factorio to
        // save, the same as FSM's Stop, instead of Docker's 10 s default.
        StopTimeout: 30,
        HostConfig: {
          Binds: this.binds(server.id, hostDataDir),
          PortBindings: {
            // 1:1 — container game port == host game port == external/SRV port.
            [`${gamePort}/udp`]: [{ HostIp: '0.0.0.0', HostPort: gamePort }],
            // RCON published on host loopback only.
            [`${RCON_PORT_INTERNAL}/tcp`]: [{ HostIp: '127.0.0.1', HostPort: rconPort }],
          },
          RestartPolicy: { Name: 'unless-stopped' },
        },
        NetworkingConfig: {
          EndpointsConfig: {
            [this.config.factorioNetwork]: {
              Aliases: [this.containerName(server.id)],
            },
          },
        },
      });
      return container.id;
    } catch (err) {
      throw new DockerError(t('docker.create', { error: (err as Error).message }));
    }
  }

  /**
   * Run the Factorio binary once to completion in a throwaway container (used for
   * offline operations like creating a save). The image entrypoint is overridden
   * to invoke the binary directly with `args`, the server's data dir is bind-
   * mounted at /factorio, no ports are published, and the container is removed
   * afterwards. Returns the exit code and combined logs.
   */
  /**
   * An image's ID plus the `factorio.version` label the factoriotools images carry
   * (free — no container needed). The ID is a content digest, so it makes a sound
   * cache key for anything derived from the image's contents.
   *
   * With `pullIfMissing: false` this returns null instead of fetching, for callers
   * that must stay fast (a UI hint can't block on a ~600 MB pull).
   */
  async imageIdentity(
    image: string,
    opts: { pullIfMissing?: boolean } = {},
  ): Promise<{ id: string; factorioVersion?: string } | null> {
    const inspect = async () => {
      const info = await this.docker.getImage(image).inspect();
      return { id: info.Id, factorioVersion: info.Config?.Labels?.['factorio.version'] };
    };
    try {
      return await inspect();
    } catch {
      if (opts.pullIfMissing === false) return null;
    }
    await this.ensureImage(image);
    return inspect();
  }

  /**
   * Run a shell snippet in a throwaway container of `image` and return its output.
   * Used to read files out of an image (its bundled mod manifests); nothing is
   * mounted and no ports are published.
   */
  async runImageShell(image: string, script: string, timeoutMs = 30_000): Promise<string> {
    const name = `ftm-imageprobe-${randomBytes(4).toString('hex')}`;
    let container: Docker.Container | undefined;
    let temp: TempHandle | undefined;
    try {
      container = await this.docker.createContainer({
        name,
        Image: image,
        Entrypoint: ['/bin/sh', '-c'],
        Cmd: [script],
        Labels: { [MANAGED_LABEL]: 'true', ...this.tempLabel() },
        HostConfig: { AutoRemove: false, NetworkMode: 'none' },
      });
      await container.start();
      const started = container;
      temp = this.temp.add({ what: t('containers.reading_version'), why: image }, () => started.kill());
      const timer = setTimeout(() => void container?.stop({ t: 2 }).catch(() => {}), timeoutMs);
      await container.wait();
      clearTimeout(timer);
      if (temp.stopped) throw new StoppedByUserError();
      return await this.readContainerLogs(container);
    } catch (err) {
      if (err instanceof StoppedByUserError) throw err;
      throw new DockerError(t('docker.inspect', { error: (err as Error).message }));
    } finally {
      temp?.done();
      if (container) await container.remove({ force: true, v: true }).catch(() => {});
    }
  }

  async runOneShot(
    server: ServerRow,
    hostDataDir: string,
    args: string[],
    timeoutMs = 120_000,
    purpose: TempPurpose = { what: t('containers.background_job'), why: server.name ?? server.id },
  ): Promise<{ exitCode: number; logs: string }> {
    const name = `${this.containerName(server.id)}-job-${randomBytes(4).toString('hex')}`;
    const image = this.imageFor(server);
    await this.ensureImage(image);
    let container: Docker.Container | undefined;
    let temp: TempHandle | undefined;
    try {
      container = await this.docker.createContainer({
        name,
        Image: image,
        Entrypoint: ['/opt/factorio/bin/x64/factorio'],
        Cmd: args,
        Labels: { [MANAGED_LABEL]: 'true', [SERVER_ID_LABEL]: server.id, ...this.tempLabel() },
        HostConfig: {
          Binds: this.binds(server.id, hostDataDir),
          AutoRemove: false,
        },
      });
      await container.start();
      const started = container;
      temp = this.temp.add(purpose, () => started.kill());
      const timer = setTimeout(() => void container?.stop({ t: 5 }).catch(() => {}), timeoutMs);
      const result = (await container.wait()) as { StatusCode: number };
      clearTimeout(timer);
      const logs = await this.readContainerLogs(container);
      if (temp.stopped) throw new StoppedByUserError();
      return { exitCode: result.StatusCode, logs };
    } catch (err) {
      if (err instanceof StoppedByUserError) throw err;
      throw new DockerError(t('docker.one_shot', { error: (err as Error).message }));
    } finally {
      temp?.done();
      if (container) await container.remove({ force: true, v: true }).catch(() => {});
    }
  }

  /**
   * Follow a server container's logs live: emit recent scrollback (`tail`) then stream
   * new lines to `onLine`, calling `onEnd` when the stream closes (container stopped or
   * removed). Returns a stop() to tear down. Throws if the container doesn't exist.
   */
  async followLogs(
    serverId: string,
    opts: { tail?: number; onLine: (line: string) => void; onEnd?: () => void },
  ): Promise<() => void> {
    const container = this.docker.getContainer(this.containerName(serverId));
    await container.inspect(); // 404s if there's no container yet
    const stream = (await container.logs({
      follow: true,
      stdout: true,
      stderr: true,
      tail: opts.tail ?? 500,
    })) as unknown as NodeJS.ReadableStream;
    let buf = '';
    const sink = new Writable({
      write: (chunk: Buffer, _enc, cb) => {
        buf += chunk.toString('utf8');
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          // eslint-disable-next-line no-control-regex
          const line = buf.slice(0, nl).replace(/[\r\x00-\x08]/g, '').trimEnd();
          buf = buf.slice(nl + 1);
          if (line) opts.onLine(line);
        }
        cb();
      },
    });
    this.docker.modem.demuxStream(stream, sink, sink);
    stream.on('end', () => opts.onEnd?.());
    stream.on('error', () => opts.onEnd?.());
    return () => {
      try {
        (stream as unknown as { destroy?: () => void }).destroy?.();
      } catch {
        /* already gone */
      }
    };
  }

  /** Start a container that just waits, for running several commands in. */
  async startIdle(image: string, binds: string[]): Promise<{ id: string; remove: () => Promise<void> }> {
    await this.ensureImage(image);
    let container: Docker.Container | undefined;
    try {
      container = await this.docker.createContainer({
        name: `ftm-preview-${randomBytes(4).toString('hex')}`,
        Image: image,
        Entrypoint: ['/bin/sh', '-c'],
        Cmd: ['trap "exit 0" TERM; while :; do sleep 3600 & wait $!; done'],
        Labels: this.tempLabel(),
        HostConfig: { Binds: binds, AutoRemove: false, NetworkMode: 'none', Init: true },
      });
      await container.start();
    } catch (err) {
      await container?.remove({ force: true, v: true }).catch(() => {});
      throw new DockerError(t('docker.preview_start', { error: (err as Error).message }));
    }
    const running = container;
    return { id: running.id, remove: () => running.remove({ force: true, v: true }).catch(() => {}) as Promise<void> };
  }

  /** Run a shell script inside a running container and wait for it. */
  async execIn(containerId: string, script: string): Promise<{ exitCode: number; logs: string }> {
    try {
      const exec = await this.docker
        .getContainer(containerId)
        .exec({ Cmd: ['/bin/sh', '-c', script], AttachStdout: true, AttachStderr: true });
      const stream = await exec.start({ hijack: true, stdin: false });
      const chunks: Buffer[] = [];
      const sink = new Writable({
        write: (chunk: Buffer, _enc, cb) => {
          chunks.push(chunk);
          cb();
        },
      });
      this.docker.modem.demuxStream(stream, sink, sink);
      await new Promise<void>((resolve, reject) => {
        stream.on('end', resolve);
        stream.on('close', resolve);
        stream.on('error', reject);
      });
      const { ExitCode } = await exec.inspect();
      return { exitCode: ExitCode ?? -1, logs: Buffer.concat(chunks).toString('utf8') };
    } catch (err) {
      throw new DockerError(t('docker.preview_run', { error: (err as Error).message }));
    }
  }

  private async readContainerLogs(container: Docker.Container): Promise<string> {
    // No tail limit: one-shots emit results we parse (e.g. a multi-KB exchange-string
    // JSON on a single line) that a small tail can drop. One-shots are short-lived,
    // so the full log is small.
    const buf = (await container.logs({
      stdout: true,
      stderr: true,
      follow: false,
    })) as unknown as Buffer;
    return stripDockerLogHeader(buf);
  }

  async start(serverId: string, containerId?: string): Promise<void> {
    await this.withContainer(serverId, (c) => c.start(), containerId);
  }

  async stop(serverId: string): Promise<void> {
    // Graceful stop; Factorio saves on SIGTERM. Allow up to 30s.
    await this.withContainer(serverId, (c) => c.stop({ t: 30 }).catch((e: { statusCode?: number }) => {
      // 304 = already stopped; treat as success.
      if (e.statusCode === 304) return;
      throw e;
    }));
  }

  async restart(serverId: string): Promise<void> {
    await this.withContainer(serverId, (c) => c.restart({ t: 30 }));
  }

  async remove(serverId: string): Promise<void> {
    try {
      const c = this.docker.getContainer(this.containerName(serverId));
      await c.remove({ force: true, v: false });
    } catch (err) {
      const e = err as { statusCode?: number };
      if (e.statusCode === 404) return; // already gone
      throw new DockerError(t('docker.remove', { error: (err as Error).message }));
    }
  }

  async status(serverId: string): Promise<ContainerStatus> {
    try {
      const c = this.docker.getContainer(this.containerName(serverId));
      const info = await c.inspect();
      const running = info.State.Running === true;
      const factorioVersion = running && info.Image ? await this.factorioVersion(info.Image) : undefined;
      return {
        exists: true,
        containerId: info.Id,
        imageId: info.Image,
        saveName: info.Config?.Env?.find(value => value.startsWith('SAVE_NAME='))?.slice(10),
        running,
        factorioVersion,
        startedAt: info.State.StartedAt,
        state: info.State.Status,
        startError: info.State.Error,
        exitCode: info.State.ExitCode,
        oomKilled: info.State.OOMKilled,
        restartCount: info.RestartCount,
      };
    } catch (err) {
      const e = err as { statusCode?: number };
      if (e.statusCode === 404) return { exists: false, running: false };
      throw new DockerError(t('docker.status', { error: (err as Error).message }));
    }
  }

  /** Read and cache the version label from the immutable image used by a container. */
  private factorioVersion(imageId: string): Promise<string | undefined> {
    let version = this.factorioVersions.get(imageId);
    if (!version) {
      version = this.docker
        .getImage(imageId)
        .inspect()
        .then((info) => info.Config?.Labels?.['factorio.version'])
        .catch(() => undefined);
      this.factorioVersions.set(imageId, version);
    }
    return version;
  }

  /** Tail recent container logs (for surfacing start failures like a bad mod). */
  async logs(serverId: string, tail = 200, boot?: Pick<ContainerStatus, 'containerId' | 'startedAt'>): Promise<string> {
    try {
      const c = this.docker.getContainer(boot?.containerId ?? this.containerName(serverId));
      const buf = (await c.logs({
        stdout: true,
        stderr: true,
        tail,
        since: boot?.startedAt ? Date.parse(boot.startedAt) / 1000 : undefined,
        follow: false,
      })) as unknown as Buffer;
      return stripDockerLogHeader(buf);
    } catch (err) {
      throw new DockerError(t('docker.logs', { error: (err as Error).message }));
    }
  }

  async openLogDownload(serverId: string, signal: AbortSignal, tail: 'all' | 0 = 'all'): Promise<NodeJS.ReadableStream> {
    // container.logs() buffers the whole response when follow is false. Request
    // the same finite snapshot as a stream so large logs can go straight to disk.
    const source = await new Promise<Readable>((resolve, reject) => {
      this.docker.modem.dial({
        path: `/containers/${encodeURIComponent(this.containerName(serverId))}/logs?`,
        method: 'GET',
        options: { stdout: true, stderr: true, follow: false, tail },
        isStream: true,
        abortSignal: signal,
        statusCodes: { 200: true, 404: 'no such container', 500: 'server error' },
      }, (err, response) => {
        if (err && 'statusCode' in err && err.statusCode === 404) {
          reject(new NotFoundError(msg('things.container')));
        } else if (err) {
          reject(new DockerError(err.message));
        } else {
          resolve(response as Readable);
        }
      });
    });
    return source.compose(dockerLogPayloads);
  }

  private async withContainer(serverId: string, fn: (c: Docker.Container) => Promise<unknown>, containerId?: string) {
    try {
      const c = this.docker.getContainer(containerId ?? this.containerName(serverId));
      await fn(c);
    } catch (err) {
      if (err instanceof DockerError) throw err;
      throw new DockerError((err as Error).message);
    }
  }
}

/** Managed containers run without a TTY. Strip each 8-byte stdout/stderr
 * header while forwarding payload bytes unchanged, even across chunk boundaries. */
async function* dockerLogPayloads(source: AsyncIterable<Buffer>) {
  const header = Buffer.alloc(8);
  let headerBytes = 0;
  let payloadLeft = 0;
  for await (const chunk of source) {
    let offset = 0;
    while (offset < chunk.length) {
      if (payloadLeft === 0) {
        const count = chunk.copy(header, headerBytes, offset, offset + header.length - headerBytes);
        headerBytes += count;
        offset += count;
        if (headerBytes === header.length) {
          payloadLeft = header.readUInt32BE(4);
          headerBytes = 0;
        }
      } else {
        const count = Math.min(payloadLeft, chunk.length - offset);
        yield chunk.subarray(offset, offset + count);
        offset += count;
        payloadLeft -= count;
      }
    }
  }
  if (headerBytes || payloadLeft) throw new DockerError(t('docker.log_cut'));
}

/**
 * Docker multiplexes stdout/stderr with an 8-byte header per frame when no TTY.
 * Strip those headers to recover readable text.
 */
function stripDockerLogHeader(buf: Buffer): string {
  const out: string[] = [];
  let i = 0;
  while (i < buf.length) {
    if (i + 8 > buf.length) break;
    const len = buf.readUInt32BE(i + 4);
    const start = i + 8;
    const end = start + len;
    out.push(buf.toString('utf8', start, Math.min(end, buf.length)));
    i = end;
  }
  const text = out.join('');
  // Fallback: if it didn't look framed, return raw.
  return text.length > 0 ? text : buf.toString('utf8');
}
