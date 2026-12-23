import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { getHostServersDir, serversDir } from '../config.js';
import { AppError } from '../lib/errors.js';
import { getLogger } from '../lib/logger.js';
import { t } from '../lib/i18n.js';
import type { DockerService } from './dockerService.js';
import { LINK_MODS, Slots } from './previewPool.js';
import { openSave } from './saveFile.js';
import { serverFiles } from './serverFiles.js';
import type { ServerManager } from './serverManager.js';
import { StoppedByUserError } from './tempContainers.js';

/*
 * The maps on a server's World page: what players have revealed of each planet, one pixel per tile.
 *
 * Only Factorio can read a world, and it has no option to export its map. So a copy of the save is
 * opened in a throwaway container with no network, and that copy is given one console command that
 * writes its map colors to files. Console commands turn off achievements in the world they run in:
 * COMMAND must never be sent to a real server. The container is killed without saving, and the copy
 * is deleted.
 */

const log = getLogger('world-map');

const CHUNK = 32;
/** Chunks along each side of a picture. */
const TILE = 16;
/** Pixels, and so game tiles, along each side of a picture. */
export const TILE_PIXELS = CHUNK * TILE;
const TIMEOUT_SECONDS = 300;
/** Left for everything else on the machine; the container gets what is free beyond it. */
const KEEP_FREE = 512 * 1024 * 1024;
/** Factorio needs about this much to open even a small world. */
const LEAST_MEMORY = 512 * 1024 * 1024;

/** Reads each planet's revealed chunks. It changes nothing in the world it runs in. */
const COMMAND = '/silent-command ' + [
  // Factorio answers the first command in a world with a warning about achievements, so it is sent twice.
  'if not fsm_map then fsm_map = true',
  'local ok, err = pcall(function()',
  'local force, planets = game.forces.player, {}',
  'for _, surface in pairs(game.surfaces) do if surface.planet then',
  'local out = {}',
  'for c in surface.get_chunks() do if force.is_chunk_charted(surface, c) then',
  'local colors = force.get_chunk_chart(surface, c)',
  'if colors then out[#out + 1] = c.x .. "," .. c.y .. "," .. helpers.encode_string(colors) end',
  'end end',
  'if #out > 0 then',
  'local file, spawn = surface.index .. ".txt", force.get_spawn_position(surface)',
  'helpers.write_file(file, table.concat(out, "\\n"))',
  'planets[#planets + 1] = { name = surface.planet.name, order = surface.planet.prototype.order, file = file, x = spawn.x, y = spawn.y }',
  'end end end',
  'helpers.write_file("planets.json", helpers.table_to_json({ planets = planets }))',
  'end)',
  'helpers.write_file("done", ok and "ok" or tostring(err)) end',
].join(' ');

/** Runs Factorio on the copy in /work, gives it the command, and ends it once the files are written. */
const SCRIPT = [
  'd=/tmp/map; mkdir -p $d/mods $d/data; out=$d/data/script-output',
  LINK_MODS,
  "printf '[path]\\nread-data=/opt/factorio/data\\nwrite-data=%s\\n' $d/data > $d/config.ini",
  'mkfifo $d/in',
  '/opt/factorio/bin/x64/factorio -c $d/config.ini --mod-directory $d/mods --start-server /work/world.zip --server-settings /work/settings.json < $d/in & pid=$!',
  'exec 3> $d/in; cat /work/commands >&3',
  `end=$(( $(date +%s) + ${TIMEOUT_SECONDS} ))`,
  'while [ ! -s $out/done ] && kill -0 $pid 2>/dev/null && [ $(date +%s) -lt $end ]; do sleep 0.1; done',
  '[ -s $out/done ] || { [ $(date +%s) -lt $end ] || { kill -9 $pid; exit 124; }; wait $pid; exit $?; }',
  'kill -9 $pid; cp -r $out /work/out && chmod -R a+rX /work/out',
].join('\n');

export interface PlanetMap {
  /** Factorio's name for it, such as `nauvis`. */
  name: string;
  spawn: { x: number; y: number };
  /** The revealed land's edges, in game tiles. */
  bounds: { left: number; top: number; right: number; bottom: number };
  /** Each picture's column, row and file. Column 0, row 0 starts at the world's 0, 0. */
  tiles: [number, number, string][];
}

interface StoredMap {
  /** When the world was as the map shows it. */
  at: string;
  /** The newest save there was when it was drawn. */
  save: string;
  planets: PlanetMap[];
}

export interface WorldMapView {
  map: Omit<StoredMap, 'save'> | null;
  drawing: boolean;
  /** Why the last try didn't work. The map from before stays. */
  error: string | null;
  /** The server has no world yet. */
  noWorld: boolean;
}

/** What the map needs of a server: its row, and its world to copy. */
type Worlds = Pick<ServerManager, 'get' | 'savedWorld' | 'withWorldAsItIs'>;

export class WorldMapService {
  private readonly drawing = new Map<string, Promise<void>>();
  private readonly failed = new Map<string, { save: string; message: string }>();
  /** Opening a big world takes much memory, so one at a time for the whole of FSM. */
  private readonly slots = new Slots(() => 1);

  constructor(
    private readonly manager: Worlds,
    private readonly docker: Pick<DockerService, 'startIdle' | 'execIn' | 'imageFor' | 'modsMount' | 'temp'>,
    private readonly freeMemory: () => number | null = availableMemory,
  ) {}

  /** The map as last drawn. Looking at it draws a newer one when the server has saved since. */
  view(id: string): WorldMapView {
    this.manager.get(id);
    const world = this.manager.savedWorld(id);
    const map = this.stored(id);
    if (world) {
      const save = saveKey(world);
      // A save that couldn't be drawn isn't tried again by itself.
      if (save && save !== map?.save && save !== this.failed.get(id)?.save) this.start(id, save, false);
    }
    return {
      map: map && { at: map.at, planets: map.planets },
      drawing: this.drawing.has(id),
      error: this.drawing.has(id) ? null : (this.failed.get(id)?.message ?? null),
      noWorld: !world,
    };
  }

  /** Draw the world as it is now: a running server saves a copy of it first. */
  refresh(id: string): WorldMapView {
    this.manager.get(id);
    const world = this.manager.savedWorld(id);
    if (world) this.start(id, saveKey(world) ?? '', true);
    return this.view(id);
  }

  /** Resolves once nothing is being drawn for this server. */
  async settled(id: string): Promise<void> {
    await this.drawing.get(id);
  }

  tilePath(id: string, name: string): string | null {
    if (!/^[0-9a-f]{40}\.png$/.test(name)) return null;
    this.manager.get(id);
    const file = path.join(this.dir(id), name);
    return fs.existsSync(file) ? file : null;
  }

  private dir(id: string): string {
    return path.join(serverFiles.localDir(id), '.map');
  }

  private stored(id: string): StoredMap | null {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir(id), 'map.json'), 'utf8')) as StoredMap;
    } catch {
      return null; // none yet, or damaged: drawn again
    }
  }

  private start(id: string, save: string, now: boolean): void {
    if (this.drawing.has(id)) return;
    const work = this.draw(id, save, now)
      .then(() => void this.failed.delete(id))
      .catch((err: Error) => {
        log.warn(`${id}: could not draw the map`, { error: err });
        this.failed.set(id, { save, message: err instanceof AppError ? err.message : t('world_map.errors.failed') });
      })
      .finally(() => this.drawing.delete(id));
    this.drawing.set(id, work);
  }

  private async draw(id: string, save: string, now: boolean): Promise<void> {
    const free = await this.slots.take();
    // Named like a map preview's folder, so one left by a crash is cleared at the next start.
    const scratch = `preview-${id}-map`;
    const work = path.join(serversDir, scratch);
    let container: Awaited<ReturnType<DockerService['startIdle']>> | undefined;
    let temp: ReturnType<DockerService['temp']['add']> | undefined;
    try {
      const row = this.manager.get(id);
      fs.rmSync(work, { recursive: true, force: true });
      fs.mkdirSync(work, { recursive: true });
      const copy = path.join(work, 'world.zip');
      let at = new Date();
      if (now) await this.manager.withWorldAsItIs(id, (file) => fs.copyFileSync(file, copy));
      else {
        const world = this.manager.savedWorld(id);
        if (!world) return;
        at = fs.statSync(world.file).mtime;
        await fs.promises.copyFile(world.file, copy);
      }
      const read = openSave(copy);
      if (!read.complete) throw new AppError(t('world_map.errors.save_unreadable'), 409, 'SAVE_UNREADABLE');
      if (read.version && Number.parseInt(read.version, 10) < 2) throw new AppError(t('world_map.errors.too_old'), 409, 'FACTORIO_TOO_OLD');
      fs.writeFileSync(path.join(work, 'commands'), `${COMMAND}\n${COMMAND}\n`);
      fs.writeFileSync(path.join(work, 'settings.json'), JSON.stringify({
        name: 'map', description: '', visibility: { public: false, lan: false }, require_user_verification: false, autosave_interval: 0,
      }));

      // It only gets memory nothing else is using, so a world too big for that ends its own container, not a server.
      const available = this.freeMemory();
      const memory = available === null ? undefined : available - KEEP_FREE;
      if (memory !== undefined && memory < LEAST_MEMORY) throw new AppError(t('world_map.errors.memory'), 409, 'NOT_ENOUGH_MEMORY');
      const mods = this.docker.modsMount(id) ?? path.join(serverFiles.hostDir(id), 'mods');
      container = await this.docker.startIdle(
        this.docker.imageFor(row),
        [`${mods}:/packmods:ro`, `${path.join(getHostServersDir(), scratch)}:/work`],
        { memory, background: true },
      );
      const running = container;
      temp = this.docker.temp.add({ what: t('containers.world_map'), why: row.name }, () => running.remove());
      const { exitCode, logs } = await this.docker.execIn(container.id, SCRIPT).catch((err: unknown) => {
        if (temp?.stopped) throw new StoppedByUserError();
        throw err;
      });
      if (temp.stopped) throw new StoppedByUserError();
      if (exitCode === 124) throw new AppError(t('world_map.errors.too_slow', { count: TIMEOUT_SECONDS / 60 }), 504, 'TOO_SLOW');
      // Killed by the system: it asked for more than it was given.
      if (exitCode === 137) throw new AppError(t('world_map.errors.memory'), 409, 'NOT_ENOUGH_MEMORY');
      if (exitCode !== 0) throw new AppError(t('world_map.errors.factorio', { logs: logs.trim().split('\n').slice(-3).join('\n') }), 502, 'FACTORIO_FAILED');
      const out = path.join(work, 'out');
      const done = fs.readFileSync(path.join(out, 'done'), 'utf8').trim();
      if (done !== 'ok') throw new AppError(t('world_map.errors.factorio', { logs: done }), 502, 'FACTORIO_FAILED');
      await this.store(id, { at: at.toISOString(), save }, out);
    } finally {
      await container?.remove();
      temp?.done();
      fs.rmSync(work, { recursive: true, force: true });
      free();
    }
  }

  /** Turn what Factorio wrote into pictures. Each is named by its content, so one that didn't change stays as it is. */
  private async store(id: string, about: Pick<StoredMap, 'at' | 'save'>, out: string): Promise<void> {
    const { planets } = JSON.parse(fs.readFileSync(path.join(out, 'planets.json'), 'utf8')) as {
      planets: { name: string; order: string; file: string; x: number; y: number }[] | Record<string, never>;
    };
    // Factorio writes an empty list as {}.
    const list = Array.isArray(planets) ? planets : [];
    list.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
    this.manager.get(id); // deleted meanwhile: leave nothing behind
    const dir = this.dir(id);
    fs.mkdirSync(dir, { recursive: true });
    const map: StoredMap = { ...about, planets: [] };
    const keep = new Set(['map.json']);
    for (const p of list) {
      const tiles: PlanetMap['tiles'] = [];
      const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
      for (const tile of groupChunks(fs.readFileSync(path.join(out, path.basename(p.file)), 'utf8'))) {
        for (const c of tile.chunks) {
          const [left, top] = [tile.x * TILE_PIXELS + c.x * CHUNK, tile.y * TILE_PIXELS + c.y * CHUNK];
          bounds.left = Math.min(bounds.left, left);
          bounds.top = Math.min(bounds.top, top);
          bounds.right = Math.max(bounds.right, left + CHUNK);
          bounds.bottom = Math.max(bounds.bottom, top + CHUNK);
        }
        const pixels = drawTile(tile.chunks);
        const name = `${createHash('sha1').update(pixels).digest('hex')}.png`;
        const file = path.join(dir, name);
        if (!fs.existsSync(file)) {
          // Whole or not at all: a name that exists is never written again.
          fs.writeFileSync(`${file}.part`, await encodePng(pixels, TILE_PIXELS));
          fs.renameSync(`${file}.part`, file);
        }
        keep.add(name);
        tiles.push([tile.x, tile.y, name]);
      }
      map.planets.push({ name: p.name, spawn: { x: p.x, y: p.y }, bounds, tiles });
    }
    const file = path.join(dir, 'map.json');
    // A page that is open still shows the map before this one until it asks again.
    for (const p of this.stored(id)?.planets ?? []) for (const [, , name] of p.tiles) keep.add(name);
    fs.writeFileSync(`${file}.part`, JSON.stringify(map));
    fs.renameSync(`${file}.part`, file);
    for (const f of fs.readdirSync(dir)) if (!keep.has(f)) fs.rmSync(path.join(dir, f), { force: true });
  }
}

/** Says whether a server has saved since: which file, its size and time to the second. */
function saveKey(world: { file: string }): string | null {
  const stat = fs.statSync(world.file, { throwIfNoEntry: false });
  return stat ? `${path.basename(world.file)}|${stat.size}|${Math.floor(stat.mtimeMs / 1000)}` : null;
}

/** Memory programs can still use, or null where the system doesn't say. */
function availableMemory(): number | null {
  try {
    const kb = /^MemAvailable:\s+(\d+) kB/m.exec(fs.readFileSync('/proc/meminfo', 'utf8'))?.[1];
    return kb ? Number(kb) * 1024 : null;
  } catch {
    return null;
  }
}

interface Chunk {
  /** Its place in the picture, in chunks. */
  x: number;
  y: number;
  data: string;
}

/** Sort `x,y,colors` lines into the pictures they belong to. */
export function groupChunks(text: string): { x: number; y: number; chunks: Chunk[] }[] {
  const tiles = new Map<string, { x: number; y: number; chunks: Chunk[] }>();
  for (const line of text.split('\n')) {
    const m = /^(-?\d+),(-?\d+),(\S+)$/.exec(line);
    if (!m) continue;
    const [cx, cy] = [Number(m[1]), Number(m[2])];
    const [x, y] = [Math.floor(cx / TILE), Math.floor(cy / TILE)];
    const key = `${x},${y}`;
    let tile = tiles.get(key);
    if (!tile) tiles.set(key, (tile = { x, y, chunks: [] }));
    tile.chunks.push({ x: cx - x * TILE, y: cy - y * TILE, data: m[3] });
  }
  return [...tiles.values()];
}

/** One picture as RGBA. Factorio gives 16-bit colors, 5 bits red, 6 green and 5 blue. What isn't revealed stays clear. */
export function drawTile(chunks: Chunk[]): Buffer {
  const pixels = Buffer.alloc(TILE_PIXELS * TILE_PIXELS * 4);
  for (const c of chunks) {
    const colors = zlib.inflateSync(Buffer.from(c.data, 'base64'), { maxOutputLength: CHUNK * CHUNK * 2 });
    for (let i = 0; i < colors.length / 2; i++) {
      const v = colors.readUInt16LE(i * 2);
      const row = c.y * CHUNK + Math.floor(i / CHUNK);
      const at = (row * TILE_PIXELS + c.x * CHUNK + (i % CHUNK)) * 4;
      pixels[at] = Math.round(((v >> 11) * 255) / 31);
      pixels[at + 1] = Math.round((((v >> 5) & 63) * 255) / 63);
      pixels[at + 2] = Math.round(((v & 31) * 255) / 31);
      pixels[at + 3] = 255;
    }
  }
  return pixels;
}

const deflate = promisify<zlib.InputType, Buffer>(zlib.deflate);

/** A square RGBA picture as a PNG. */
export async function encodePng(pixels: Buffer, size: number): Promise<Buffer> {
  const line = size * 4;
  const raw = Buffer.alloc((line + 1) * size); // each line starts with 0: no filter
  for (let y = 0; y < size; y++) pixels.copy(raw, y * (line + 1) + 1, y * line, (y + 1) * line);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8); // 8 bits each of red, green, blue and alpha
  const part = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    part('IHDR', header), part('IDAT', await deflate(raw)), part('IEND', Buffer.alloc(0)),
  ]);
}
