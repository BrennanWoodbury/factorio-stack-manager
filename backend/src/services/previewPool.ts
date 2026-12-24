import fs from 'node:fs';
import { advanced } from './advancedSettings.js';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { serversDir, getHostServersDir } from '../config.js';
import { AppError, DockerError } from '../lib/errors.js';
import type { DockerService } from './dockerService.js';
import { serverFiles } from './serverFiles.js';
import { StoppedByUserError, type TempHandle } from './tempContainers.js';
import { t } from '../lib/i18n.js';

/** Covers a page reload, which closes and reopens the page. */
const CLOSE_GRACE_MS = 4_000;
const JOB_TIMEOUT_SECONDS = 120;

interface Warm {
  packId: string;
  revision: string;
  containerId: string;
  remove: () => Promise<void>;
  temp: TempHandle;
  jobs: number;
  closed: boolean;
  timer?: NodeJS.Timeout;
}

/** Shell: give `$d/mods` the read-only mods in /packmods, as links, because Factorio writes into its mods folder. */
export const LINK_MODS =
  'for f in /packmods/*.zip; do [ -e "$f" ] && ln -s "$f" $d/mods/; done; ' +
  'cp /packmods/mod-list.json /packmods/mod-settings.dat $d/mods/ 2>/dev/null';

export class CancelledError extends AppError {
  constructor() {
    super('Replaced by a newer preview', 409, 'CANCELLED');
  }
}

/** Run at most `size` jobs at once, in order; a cancelled job gives up its place. */
export class Slots {
  private busy = 0;
  private readonly queue: (() => void)[] = [];
  /** How many at once; read each time, so a change applies to the next one. */
  constructor(private readonly size: () => number) {}

  async take(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw new CancelledError();
    if (this.busy >= this.size()) {
      await new Promise<void>((resolve, reject) => {
        const go = () => {
          signal?.removeEventListener('abort', give);
          resolve();
        };
        const give = () => {
          const at = this.queue.indexOf(go);
          if (at >= 0) this.queue.splice(at, 1);
          reject(new CancelledError());
        };
        this.queue.push(go);
        signal?.addEventListener('abort', give, { once: true });
      });
    } else this.busy++;
    let freed = false;
    return () => {
      if (freed) return;
      freed = true;
      this.busy--;
      while (this.queue.length > 0 && this.busy < this.size()) {
        this.busy++;
        this.queue.shift()!();
      }
    };
  }
}

/**
 * One waiting container per modpack, so previews skip container startup. The pack's
 * mods are mounted read-only and linked into a private folder per run, because
 * Factorio writes into its mods folder and several runs share this container.
 *
 * A background job (`once`) gets a container of its own, removed when the job ends, so it
 * leaves nothing behind and never takes the waiting container from someone's previews.
 */
export class PreviewPool {
  private readonly warm = new Map<string, Warm>();
  /** Containers of background jobs, in use until their job ends. */
  private readonly once = new Set<Warm>();
  private readonly starting = new Map<string, { revision: string; promise: Promise<Warm> }>();
  private readonly viewers = new Map<string, Set<string>>();
  private readonly slots = new Slots(() => advanced().previewsAtOnce);

  constructor(private readonly docker: DockerService) {}

  open(packId: string, viewer: string): void {
    const set = this.viewers.get(packId) ?? new Set();
    set.add(viewer);
    this.viewers.set(packId, set);
  }

  close(packId: string, viewer: string): void {
    const set = this.viewers.get(packId);
    if (!set?.delete(viewer) || set.size > 0) return;
    this.viewers.delete(packId);
    setTimeout(() => {
      const w = this.warm.get(packId);
      if (w && !this.viewers.has(packId)) void this.discard(w);
    }, CLOSE_GRACE_MS).unref();
  }

  /** Throw away a pack's containers, after its mods or setup changed. */
  async stop(packId: string): Promise<void> {
    await Promise.all([...this.warm.values(), ...this.once].filter((w) => w.packId === packId).map((w) => this.discard(w)));
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.warm.values(), ...this.once].map((w) => this.discard(w)));
  }

  private async discard(w: Warm): Promise<void> {
    if (w.closed) return;
    w.closed = true;
    clearTimeout(w.timer);
    if (this.warm.get(w.packId) === w) this.warm.delete(w.packId);
    this.once.delete(w);
    w.temp.done();
    await w.remove();
  }

  private async get(pack: { id: string; name: string; image: string }, revision: string): Promise<Warm> {
    const have = this.warm.get(pack.id);
    if (have && have.revision === revision) return have;
    const pending = this.starting.get(pack.id);
    if (pending) {
      const w = await pending.promise;
      if (w.revision === revision && !w.closed) return w;
    }
    if (have) await this.discard(have);
    const again = this.starting.get(pack.id);
    if (again) return again.promise;
    const promise = this.start(pack, revision).finally(() => this.starting.delete(pack.id));
    this.starting.set(pack.id, { revision, promise });
    return promise;
  }

  private async start(pack: { id: string; name: string; image: string }, revision: string, once = false): Promise<Warm> {
    const mods = serverFiles.hostPackModsDir(pack.id);
    const scratch = `preview-${pack.id}`;
    fs.mkdirSync(path.join(serversDir, scratch), { recursive: true });
    const { id, remove } = await this.docker.startIdle(pack.image, [
      `${mods}:/packmods:ro`,
      `${path.join(getHostServersDir(), scratch)}:/work`,
    ]);
    const w = { packId: pack.id, revision, containerId: id, remove, jobs: 0, closed: false } as Warm;
    w.temp = this.docker.temp.add({ what: t('containers.map_previews'), why: t('containers.why_template', { name: pack.name }) }, () => this.discard(w));
    if (once) this.once.add(w);
    else {
      this.warm.set(pack.id, w);
      this.rest(w);
    }
    return w;
  }

  private rest(w: Warm): void {
    if (w.closed || w.jobs > 0) return;
    clearTimeout(w.timer);
    const idleMs = advanced().previewIdleMinutes * 60_000;
    w.timer = setTimeout(() => void this.discard(w), idleMs);
    w.timer.unref();
    w.temp.update({
      idle: true, what: t('containers.map_previews_idle'), loses: undefined, stopsAt: new Date(Date.now() + idleMs).toISOString(),
    });
  }

  /**
   * Run Factorio in the pack's container. `prepare` fills the job's folder, which the
   * container sees as `/work/<job>`; `collect` reads the results before it is removed.
   */
  async run<T>(
    pack: { id: string; name: string; image: string },
    revision: string,
    opts: {
      what: string;
      prepare: (dir: string, containerDir: string) => string[];
      collect: (r: { exitCode: number; logs: string }, dir: string) => T;
      signal?: AbortSignal;
      /** Load the mods with their default startup settings instead of the pack's. */
      defaultSettings?: boolean;
      /** A file Factorio writes to its script-output folder, copied to the job's folder. */
      output?: string;
      /** A background job: run it in its own container, removed when it ends. */
      once?: boolean;
    },
  ): Promise<T> {
    const free = await this.slots.take(opts.signal);
    let w: Warm | undefined;
    const job = randomUUID().slice(0, 8);
    const dir = path.join(serversDir, `preview-${pack.id}`, job);
    const abort = () => {
      if (w && !w.closed) void this.docker.execIn(w.containerId, `kill $(cat /tmp/${job}/pid) 2>/dev/null`).catch(() => {});
    };
    try {
      w = opts.once ? await this.start(pack, revision, true) : await this.get(pack, revision);
      if (opts.signal?.aborted) throw new CancelledError();
      w.jobs++;
      clearTimeout(w.timer);
      w.temp.update({ idle: false, what: opts.what, stopsAt: null, loses: t('containers.preview_loses') });
      fs.mkdirSync(dir, { recursive: true });
      const args = opts.prepare(dir, `/work/${job}`).map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ');
      opts.signal?.addEventListener('abort', abort, { once: true });
      const result = await this.docker.execIn(
        w.containerId,
        `d=/tmp/${job}; mkdir -p $d/mods $d/data; ` +
          `${LINK_MODS}; ` +
          (opts.defaultSettings ? 'rm -f $d/mods/mod-settings.dat; ' : '') +
          // A scenario, when the job has one, is read from Factorio's own data folder.
          `[ -d /work/${job}/scenarios ] && cp -r /work/${job}/scenarios $d/data/; ` +
          "printf '[path]\\nread-data=/opt/factorio/data\\nwrite-data=%s\\n' $d/data > $d/config.ini; " +
          `timeout ${JOB_TIMEOUT_SECONDS} /opt/factorio/bin/x64/factorio -c $d/config.ini --mod-directory $d/mods ${args} & ` +
          'echo $! > $d/pid; wait $!; code=$?; ' +
          (opts.output ? `cp $d/data/script-output/${opts.output} /work/${job}/ 2>/dev/null; ` : '') +
          'rm -rf $d; exit $code',
      );
      if (w.temp.stopped) throw new StoppedByUserError();
      if (opts.signal?.aborted) throw new CancelledError();
      if (w.closed) throw new DockerError(t('templates.errors.changed_while_drawing'));
      return opts.collect(result, dir);
    } catch (err) {
      if (w?.temp.stopped) throw new StoppedByUserError();
      throw err;
    } finally {
      opts.signal?.removeEventListener('abort', abort);
      free();
      fs.rmSync(dir, { recursive: true, force: true });
      if (w && opts.once) await this.discard(w);
      else if (w && !w.closed) {
        w.jobs = Math.max(0, w.jobs - 1);
        this.rest(w);
      }
    }
  }
}
