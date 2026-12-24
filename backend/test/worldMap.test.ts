import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { startApi, type Api } from './http.js';

const { serverFiles } = await import('../src/services/serverFiles.js');
const { serversDir } = await import('../src/config.js');
const { WorldMapService, drawTile, encodePng, groupChunks, TILE_PIXELS } = await import('../src/services/worldMap.js');

const SAVE = fs.readFileSync(new URL('./fixtures/freeplay-2.1.25-60s.zip', import.meta.url));
const ID = 'abcd1234';

/** A chunk of one 16-bit color, as Factorio's `encode_string` writes it. */
function chunk(color: number): string {
  const b = Buffer.alloc(32 * 32 * 2);
  for (let i = 0; i < b.length; i += 2) b.writeUInt16LE(color, i);
  return zlib.deflateSync(b).toString('base64');
}

interface Planet { name: string; order: string; lines: string[] }
const nauvis = (color = 0xf800): Planet => ({ name: 'nauvis', order: 'a', lines: [`0,0,${chunk(color)}`, `-1,-1,${chunk(0x07e0)}`] });

interface World {
  api: Api;
  /** Every command a real server was sent. */
  sent: string[];
  /** What was mounted into each throwaway container. */
  mounts: string[][];
  /** The commands given to the copies. */
  given: string[];
  running: boolean;
  planets: Planet[];
  /** What the next runs end with instead of a map. */
  exit: number;
  hold: Promise<void> | null;
  removed: number;
  /** The most copies there were at once. */
  most: number;
  autosave: (at: number) => void;
}

/** A server with a world, and a Docker whose throwaway containers answer like Factorio does. */
async function world(t: test.TestContext, { save = true, running = false } = {}): Promise<World> {
  const w: World = { api: null as never, sent: [], mounts: [], given: [], running, planets: [nauvis()], exit: 0, hold: null, removed: 0, most: 0, autosave: () => {} };
  w.api = await startApi((ctx) => {
    // Whatever this machine has free, or a busy one draws nothing.
    (ctx.worldMaps as unknown as { freeMemory: () => number }).freeMemory = () => 8 * 1024 ** 3;
    ctx.docker.status = async () => ({ exists: true, running: w.running }) as never;
    ctx.docker.modsMount = () => '/host/mods';
    ctx.docker.startIdle = async (_image, binds) => {
      w.mounts.push(binds);
      w.most = Math.max(w.most, w.mounts.length - w.removed);
      return { id: 'copy', remove: async () => void w.removed++ };
    };
    ctx.docker.execIn = async (id) => {
      assert.equal(id, 'copy');
      const work = fs.readdirSync(serversDir).find((d) => d.startsWith('preview-'))!;
      const dir = path.join(serversDir, work);
      w.given.push(fs.readFileSync(path.join(dir, 'commands'), 'utf8'));
      assert.ok(fs.readFileSync(path.join(dir, 'world.zip')).equals(SAVE), 'it opens a copy of the save');
      if (w.hold) await w.hold;
      if (w.exit) return { exitCode: w.exit, logs: 'Error: mod problem' };
      const out = path.join(dir, 'out');
      fs.mkdirSync(out);
      w.planets.forEach((p, i) => fs.writeFileSync(path.join(out, `${i}.txt`), p.lines.join('\n')));
      fs.writeFileSync(path.join(out, 'planets.json'), JSON.stringify({
        planets: w.planets.length ? w.planets.map((p, i) => ({ name: p.name, order: p.order, file: `${i}.txt`, x: 1, y: 2 })) : {},
      }));
      fs.writeFileSync(path.join(out, 'done'), 'ok');
      return { exitCode: 0, logs: '' };
    };
    ctx.rcon.send = async (_row, command) => {
      w.sent.push(command);
      const name = /^\/save (.+)$/.exec(command)?.[1];
      if (name) fs.writeFileSync(path.join(serverFiles.savesDir(ID), `${name}.zip`), SAVE);
      return '';
    };
  });
  t.after(() => w.api.close());
  t.after(() => fs.rmSync(serverFiles.localDir(ID), { recursive: true, force: true }));
  w.api.ctx.db.prepare(
    "INSERT INTO servers (id, name, subdomain, game_port, rcon_port, rcon_password, save_name, generate_new_save, status, lifecycle) VALUES (?, 'Main', '', 34197, 27015, 'x', 'world', 0, 'stopped', 'active')",
  ).run(ID);
  serverFiles.ensureDirs(ID);
  if (save) serverFiles.writeSave(ID, 'world', SAVE);
  w.autosave = (at) => {
    const file = path.join(serverFiles.savesDir(ID), 'world.zip');
    fs.utimesSync(file, at, at);
  };
  return w;
}

const look = async (w: World) => (await w.api.call('GET', `/servers/${ID}/world`)).body;
/** Open the page and wait for the map it asks for. */
async function drawn(w: World) {
  await look(w);
  await w.api.ctx.worldMaps.settled(ID);
  return look(w);
}

test('opening the page draws the map, and a real server is never sent a command that ends its achievements', async (t) => {
  const w = await world(t, { running: true });
  const first = await look(w);
  assert.deepEqual([first.map, first.drawing], [null, true]);
  const after = await drawn(w);
  assert.equal(after.drawing, false);
  assert.deepEqual(after.map.planets.map((p: { name: string }) => p.name), ['nauvis']);
  assert.deepEqual(after.map.planets[0].bounds, { left: -32, top: -32, right: 32, bottom: 32 }, 'the revealed chunks, not whole pictures');
  assert.deepEqual(w.sent, [], 'looking at the map asks the server for nothing');

  assert.equal((await w.api.call('POST', `/servers/${ID}/world/refresh`)).status, 200);
  await w.api.ctx.worldMaps.settled(ID);
  assert.equal(w.sent.length, 1);
  assert.match(w.sent[0], /^\/save fsm-capture-\w+\/world$/, 'Refresh only has it save a copy');
  assert.deepEqual(w.mounts.flat().filter((m) => !/^\/host\/mods:\/packmods:ro$|\/preview-abcd1234-map:\/work$/.test(m)), [], 'the copy can reach neither the server nor its saves');
  assert.ok(w.given.every((c) => c.startsWith('/silent-command ')), 'the command only goes to the copy');
  assert.equal(w.removed, 2);
  assert.equal(fs.readdirSync(serversDir).filter((d) => d.startsWith('preview-')).length, 0, 'the copy is deleted');
});

test('the map is drawn again only after the server has saved again', async (t) => {
  const w = await world(t);
  await drawn(w);
  await drawn(w);
  assert.equal(w.given.length, 1);
  w.autosave(1_900_000_000);
  assert.equal((await drawn(w)).map.at, new Date(1_900_000_000_000).toISOString());
  assert.equal(w.given.length, 2);
});

test('pictures that did not change keep their file, and old ones are cleared once nothing shows them', async (t) => {
  const w = await world(t);
  w.planets = [nauvis(0x001f)];
  const names = (v: { map: { planets: { tiles: [number, number, string][] }[] } }) => v.map.planets[0].tiles.map((x) => x[2]);
  const one = names(await drawn(w));
  w.planets = [nauvis(0xffff)];
  w.autosave(1_900_000_000);
  const two = names(await drawn(w));
  assert.equal(two[1], one[1], 'the unchanged picture');
  assert.notEqual(two[0], one[0]);
  const picture = (name: string) => w.api.download(`/servers/${ID}/world/tiles/${name}`);
  assert.equal((await picture(one[0])).status, 200, 'an open page may still show it');
  w.planets = [nauvis(0x0000)];
  w.autosave(1_900_000_100);
  await drawn(w);
  assert.equal((await picture(one[0])).status, 404);
  assert.equal((await picture(two[0])).headers.get('content-type'), 'image/png');
});

test('planets come in the game order, and a world nobody has explored has none', async (t) => {
  const w = await world(t);
  w.planets = [{ ...nauvis(), name: 'vulcanus', order: 'b' }, nauvis()];
  assert.deepEqual((await drawn(w)).map.planets.map((p: { name: string }) => p.name), ['nauvis', 'vulcanus']);
  w.planets = [];
  w.autosave(1_900_000_000);
  assert.deepEqual((await drawn(w)).map.planets, []);
});

test('a map that could not be drawn says why, keeps the one before, and is not tried again by itself', async (t) => {
  const w = await world(t);
  await drawn(w);
  for (const [exit, says] of [[1, /mod problem/], [137, /enough free memory/], [124, /more than 5 minutes/]] as const) {
    w.exit = exit;
    w.autosave(1_900_000_000 + exit);
    const runs = w.given.length;
    const v = await drawn(w);
    assert.match(v.error, says);
    assert.equal(v.map.planets.length, 1);
    await drawn(w);
    assert.equal(w.given.length, runs + 1);
  }
  w.exit = 0;
  await w.api.call('POST', `/servers/${ID}/world/refresh`);
  await w.api.ctx.worldMaps.settled(ID);
  assert.equal((await look(w)).error, null, 'Refresh tries again');
});

test('with too little free memory nothing is started', async (t) => {
  const w = await world(t);
  const { manager, docker } = w.api.ctx;
  const maps = new WorldMapService(manager, docker, () => 700 * 1024 * 1024);
  maps.view(ID);
  await maps.settled(ID);
  assert.match(maps.view(ID).error!, /enough free memory/);
  assert.equal(w.mounts.length, 0);
});

test('only one map is drawn at a time, and asking twice draws it once', async (t) => {
  const w = await world(t);
  let go = () => {};
  w.hold = new Promise((r) => (go = r));
  await look(w);
  await look(w);
  await w.api.call('POST', `/servers/${ID}/world/refresh`);
  w.api.ctx.db.prepare(
    "INSERT INTO servers (id, name, subdomain, game_port, rcon_port, rcon_password, save_name, generate_new_save, status, lifecycle) VALUES ('abcd9999', 'Other', 'o', 34198, 27016, 'x', 'world', 0, 'stopped', 'active')",
  ).run();
  serverFiles.ensureDirs('abcd9999');
  t.after(() => fs.rmSync(serverFiles.localDir('abcd9999'), { recursive: true, force: true }));
  serverFiles.writeSave('abcd9999', 'world', SAVE);
  assert.equal((await w.api.call('GET', '/servers/abcd9999/world')).body.drawing, true);
  while (w.given.length === 0) await new Promise((r) => setTimeout(r, 5));
  // Time for a second copy to start, if anything let it.
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(w.mounts.length, 1);
  go();
  await w.api.ctx.worldMaps.settled(ID);
  await w.api.ctx.worldMaps.settled('abcd9999');
  assert.deepEqual([w.mounts.length, w.most], [2, 1]);
});

test('a server without a world says so, and names that are not pictures are refused', async (t) => {
  const w = await world(t, { save: false });
  const v = await look(w);
  assert.deepEqual([v.noWorld, v.drawing, v.map], [true, false, null]);
  assert.equal((await w.api.download(`/servers/${ID}/world/tiles/..%2Fmap.json`)).status, 404);
  assert.equal((await w.api.call('GET', '/servers/abcd0000/world')).status, 404);
});

test('chunks land in the right place of the right picture, and the rest stays clear', () => {
  const tiles = groupChunks([`0,0,${chunk(0xf800)}`, `17,1,${chunk(0x07e0)}`, `-1,-1,${chunk(0x001f)}`, 'damaged'].join('\n'));
  assert.deepEqual(tiles.map((x) => [x.x, x.y]), [[0, 0], [1, 0], [-1, -1]]);
  const at = (i: number, x: number, y: number) => [...drawTile(tiles[i].chunks).subarray((y * TILE_PIXELS + x) * 4, (y * TILE_PIXELS + x) * 4 + 4)];
  assert.deepEqual(at(0, 0, 0), [255, 0, 0, 255]);
  assert.deepEqual(at(0, 32, 0), [0, 0, 0, 0]);
  assert.deepEqual(at(1, 32, 32), [0, 255, 0, 255]);
  assert.deepEqual(at(2, 511, 511), [0, 0, 255, 255]);
});

test('a picture is a whole PNG with every pixel as given', async () => {
  const pixels = Buffer.from([1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 0, 10, 11, 12, 255]);
  const png = await encodePng(pixels, 2);
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  let at = 8;
  const parts: Record<string, Buffer> = {};
  while (at < png.length) {
    const size = png.readUInt32BE(at);
    const body = png.subarray(at + 4, at + 8 + size);
    assert.equal(png.readUInt32BE(at + 8 + size), zlib.crc32(body));
    parts[body.subarray(0, 4).toString()] = body.subarray(4);
    at += size + 12;
  }
  assert.deepEqual([parts.IHDR.readUInt32BE(0), parts.IHDR.readUInt32BE(4)], [2, 2]);
  assert.deepEqual([...zlib.inflateSync(parts.IDAT)], [0, ...pixels.subarray(0, 8), 0, ...pixels.subarray(8)]);
});
