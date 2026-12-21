import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Factorio refuses to make a world whose map-gen-settings name a map control the loaded
 * mods don't define ("coal" is not a valid autoplace control name). Pyanodons removes coal
 * and crude oil, and a Base Game template has no Space Age planets, so the file a new world
 * is made with keeps only the controls the template's mods define.
 */
process.env.ADMIN_PASSWORD ??= 'test-only';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ftm-new-world-controls-'));
const { openDb } = await import('../src/db/index.js');
const { ServersRepo } = await import('../src/db/serversRepo.js');
const { ServerManager } = await import('../src/services/serverManager.js');
const { serverFiles } = await import('../src/services/serverFiles.js');
const { groupWorldGen } = await import('../src/services/packWorldGen.js');

const profile = {
  imageId: 'img',
  gameVersion: '2.1.26',
  derived: true,
  mods: new Map([
    ['base', { name: 'base', version: '2.1.26', requires: [] }],
    ['space-age', { name: 'space-age', version: '2.1.26', requires: ['quality', 'elevated-rails'] }],
    ['quality', { name: 'quality', version: '2.1.26', requires: [] }],
    ['elevated-rails', { name: 'elevated-rails', version: '2.1.26', requires: [] }],
  ]),
};

/** What packWorldGen reads from a template whose Nauvis has these controls. */
const nauvisWith = (...keys: string[]) =>
  groupWorldGen({
    controls: keys.map((key, i) => ({ key, richness: true, category: 'resource', order: String(i) })),
    planets: [{ key: 'nauvis', order: 'a', controls: keys }],
  });
const VANILLA = ['coal', 'stone', 'copper-ore', 'iron-ore', 'uranium-ore', 'crude-oil', 'water', 'trees', 'enemy-base', 'nauvis_cliff', 'rocks'];
const PACK = 'pack-1';

function harness(worldGen?: (packId: string) => Promise<ReturnType<typeof nauvisWith>>) {
  const db = openDb(':memory:');
  const repo = new ServersRepo(db);
  const oneShots: string[][] = [];
  const manager = new ServerManager(
    db,
    repo,
    { allocatePair: () => ({ gamePort: 34197, rconPort: 27015 }), reallocate: () => 27016, releaseServerPorts: () => {} } as never,
    {
      ensureNetwork: async () => {},
      runOneShot: async (row: { id: string }, _hostDir: string, args: string[]) => {
        oneShots.push(args);
        if (args[0] === '--create') serverFiles.writeSave(row.id, path.basename(args[1], '.zip'), Buffer.from('made'));
        return { exitCode: 0, logs: 'FTM_BEGIN{"map_gen_settings":{}}FTM_END' };
      },
      status: async () => ({ running: false, exists: true, containerId: 'c' }),
      logs: async () => 'Hosting game at IP ADDR',
      hostPortsInUse: async () => new Set<number>(),
      stop: async () => {},
      remove: async () => {},
      createContainer: async () => 'c',
      start: async () => {},
    } as never,
    { createServerSrv: async () => {} } as never,
    {} as never,
    {} as never,
    { installedMods: () => [], downloadMissing: async () => [] } as never,
    { forServer: async () => profile, peekImage: async () => profile } as never,
  );
  const asked: string[] = [];
  if (worldGen) {
    manager.worldGen = (id) => {
      asked.push(id);
      return worldGen(id);
    };
  }
  return { repo, manager, oneShots, asked };
}

/** An active server that makes its world on first start, following template PACK. */
async function newServer(h: ReturnType<typeof harness>, settings: Record<string, unknown> | null, subdomain: string) {
  const draft = await h.manager.createDraft({ source: 'generate' });
  h.repo.update(draft.id, { lifecycle: 'active', subdomain, dns_enabled: 0 } as never);
  h.repo.setMapGenSettingsJson(draft.id, settings ? JSON.stringify(settings) : null);
  return draft.id;
}

/** Start a server linked to template PACK, and read the map-gen-settings.json it wrote. */
async function startLinked(h: ReturnType<typeof harness>, id: string) {
  const linked = serverFiles.linkedPack;
  serverFiles.linkedPack = (sid) => (sid === id ? PACK : null);
  try {
    await h.manager.start(id);
  } finally {
    serverFiles.linkedPack = linked;
  }
  return JSON.parse(fs.readFileSync(serverFiles.mapGenSettingsPath(id), 'utf8')) as {
    autoplace_controls: Record<string, unknown>;
    [k: string]: unknown;
  };
}

test('a template without coal or crude oil makes its world with neither, keeping its own controls', async () => {
  const h = harness(async () => nauvisWith('iron-ore', 'stone', 'water', 'trees', 'enemy-base', 'borax', 'ore-quartz'));
  // The built-in Default preset names vanilla resources.
  const id = await newServer(h, { autoplace_controls: { coal: { richness: 2 }, 'iron-ore': { size: 2 }, borax: { frequency: 3 } } }, 'py');
  const file = await startLinked(h, id);
  assert.deepEqual(h.asked, [PACK]);
  assert.deepEqual(Object.keys(file.autoplace_controls).sort(), ['borax', 'enemy-base', 'iron-ore', 'stone', 'trees', 'water']);
  assert.deepEqual(file.autoplace_controls['iron-ore'], { frequency: 1, size: 2, richness: 1 });
  assert.deepEqual(file.autoplace_controls.borax, { frequency: 3 });
  // The other defaults still fill in.
  assert.equal(file.starting_area, 1);
  assert.equal((file.cliff_settings as { name: string }).name, 'cliff');
});

test('a template without coal gets no coal even with default world settings, instead of the image\'s example', async () => {
  const h = harness(async () => nauvisWith('iron-ore', 'water'));
  const id = await newServer(h, null, 'py-default');
  const file = await startLinked(h, id);
  assert.deepEqual(Object.keys(file.autoplace_controls).sort(), ['iron-ore', 'water']);
});

test('a vanilla template still gets every default map control', async () => {
  const h = harness(async () => nauvisWith(...VANILLA));
  const id = await newServer(h, null, 'vanilla');
  const file = await startLinked(h, id);
  assert.deepEqual(file.autoplace_controls, serverFiles.defaultMapGenSettings().autoplace_controls);
});

test('a Base Game template drops the Space Age planets\' controls a map string brought', async () => {
  const h = harness(async () => nauvisWith(...VANILLA));
  const id = await newServer(h, {
    autoplace_controls: { coal: { size: 2 }, aquilo_crude_oil: { size: 1 }, vulcanus_coal: { size: 1 }, gleba_stone: { size: 1 } },
  }, 'base-game');
  const file = await startLinked(h, id);
  assert.deepEqual(Object.keys(file.autoplace_controls).sort(), Object.keys(serverFiles.defaultMapGenSettings().autoplace_controls as object).sort());
  assert.deepEqual(file.autoplace_controls.coal, { frequency: 1, size: 2, richness: 1 });
});

test('when the template\'s controls can\'t be read, only the person\'s own controls are written', async () => {
  const h = harness(async () => {
    throw new Error('mods did not load');
  });
  const id = await newServer(h, { autoplace_controls: { 'iron-ore': { size: 2 } } }, 'unknown');
  const file = await startLinked(h, id);
  assert.deepEqual(file.autoplace_controls, { 'iron-ore': { size: 2 } });
  assert.equal(file.starting_area, 1);
});

test('a start that loads an existing world doesn\'t read the template\'s controls', async () => {
  const h = harness(async () => nauvisWith('iron-ore'));
  const id = await newServer(h, { autoplace_controls: { coal: { size: 2 } } }, 'loads');
  serverFiles.writeSave(id, 'default', Buffer.from('a world'));
  const linked = serverFiles.linkedPack;
  serverFiles.linkedPack = (sid) => (sid === id ? PACK : null);
  try {
    await h.manager.start(id);
  } finally {
    serverFiles.linkedPack = linked;
  }
  assert.deepEqual(h.asked, []);
});

test('Make save creates the world with the server\'s mods and their controls only', async () => {
  const h = harness(async () => nauvisWith('iron-ore', 'water'));
  const id = await newServer(h, { autoplace_controls: { coal: { size: 2 } } }, 'make-save');
  const linked = serverFiles.linkedPack;
  serverFiles.linkedPack = (sid) => (sid === id ? PACK : null);
  try {
    await h.manager.createSave(id, 'extra');
  } finally {
    serverFiles.linkedPack = linked;
  }
  const args = h.oneShots.find((a) => a[0] === '--create')!;
  assert.ok(args.includes('--map-gen-settings'));
  assert.equal(args[args.indexOf('--mod-directory') + 1], '/factorio/mods');
  const file = JSON.parse(fs.readFileSync(serverFiles.mapGenSettingsPath(id), 'utf8')) as { autoplace_controls: object };
  assert.deepEqual(Object.keys(file.autoplace_controls).sort(), ['iron-ore', 'water']);
});

test('map strings are read and made with the server\'s mods, not every expansion Factorio ships', async () => {
  const h = harness();
  const id = await newServer(h, null, 'strings');
  await h.manager.importExchangeString(id, '>>>abc<<<');
  await h.manager.exportExchangeString(id, {}).catch(() => {}); // the fake gives no string back
  assert.equal(h.oneShots.length, 2);
  for (const args of h.oneShots) assert.equal(args[args.indexOf('--mod-directory') + 1], '/factorio/mods');
});
