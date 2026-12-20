import './env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ImageCleanup, type FactorioImage, type UnusedVolume } from '../src/services/imageCleanup.js';

const img = (id: string, tags: string[], size = 100): FactorioImage => ({ id, tags, size, version: '2.0.0' });

function cleanup(images: FactorioImage[], opts: { wanted?: string[]; inContainers?: string[]; refuse?: string; shared?: boolean; own?: string[]; remembered?: string[]; volumes?: UnusedVolume[] | Error; refuseVolume?: string } = {}) {
  const removed: string[] = [];
  const volumesRemoved: string[] = [];
  let remembered = opts.remembered ?? [];
  const c = new ImageCleanup({
    images: async () => images.filter((i) => !removed.includes(i.id)),
    imagesInContainers: async () => new Set(opts.inContainers ?? []),
    wanted: () => new Set(opts.wanted ?? []),
    remove: async (i) => {
      if (i.id === opts.refuse) throw new Error('image is being used');
      removed.push(i.id);
    },
    otherInstallHere: async () => opts.shared ?? false,
    imagesInOwnContainers: async () => new Set(opts.own ?? []),
    remembered: () => remembered,
    remember: (ids) => { remembered = ids; },
    unusedVolumes: async () => {
      if (opts.volumes instanceof Error) throw opts.volumes;
      return opts.volumes ?? [];
    },
    anonymousUnusedVolumeCount: async () => {
      if (opts.volumes instanceof Error) throw opts.volumes;
      return (opts.volumes ?? []).filter((v) => v.anonymous && !v.inUse).length;
    },
    removeVolume: async (name) => {
      if (name === opts.refuseVolume) throw new Error('volume is in use');
      volumesRemoved.push(name);
    },
  });
  return { c, removed, volumesRemoved, remembered: () => remembered };
}

test('beside another FSM install, only images this install has used are removed', async () => {
  const images = [
    img('old-mine', []), // an old Stable this install ran, which lost its name
    img('theirs', ['factoriotools/factorio:2.0.9']), // the other install's, with no container yet
    img('named', ['factoriotools/factorio:stable']),
  ];
  const { c, removed, remembered } = cleanup(images, { shared: true, wanted: ['factoriotools/factorio:stable'], remembered: ['old-mine', 'gone-from-host'] });
  await c.cleanUp();
  assert.deepEqual(removed, ['old-mine'], "another install's image stays");
  assert.deepEqual(remembered().sort(), ['named', 'old-mine'], 'what it names now is remembered; what left the host is forgotten');
  const alone = cleanup(images, { wanted: ['factoriotools/factorio:stable'] });
  await alone.c.cleanUp();
  assert.deepEqual(alone.removed.sort(), ['old-mine', 'theirs'], 'alone on the host, every unused image goes, as before');
});

test('images a server, template or container uses are kept; the rest are unused', async () => {
  const { c } = cleanup(
    [
      img('a', ['factoriotools/factorio:stable']),
      img('b', ['factoriotools/factorio:2.0.1']),
      img('c', []),
      img('d', ['factoriotools/factorio:2.0.2']),
    ],
    { wanted: ['docker.io/factoriotools/factorio:stable'], inContainers: ['d'] },
  );
  assert.deepEqual((await c.unused()).map((i) => i.id), ['b', 'c']);
});

test('clean up removes every unused image now and reports the space freed and any refusal', async () => {
  const { c, removed } = cleanup([img('a', ['x:1'], 400), img('b', [], 20), img('c', ['x:2'], 7)], { refuse: 'c' });
  const r = await c.cleanUp();
  assert.deepEqual(removed, ['a', 'b']);
  assert.equal(r.removed, 2);
  assert.equal(r.freedBytes, 420);
  assert.deepEqual(r.failed.map((f) => f.image), ['x:2']);
});

const vol = (name: string, v: Partial<UnusedVolume> = {}): UnusedVolume => ({ name, anonymous: true, size: 0, inUse: false, ...v });

test('clean up removes only empty, unused, anonymous volumes, and says how many', async () => {
  const { c, removed, volumesRemoved } = cleanup([img('a', ['x:1'])], {
    volumes: [
      vol('empty-1'),
      vol('named', { anonymous: false }), // someone named it: never touched
      vol('taken', { inUse: true }), // a container took it since the list
      vol('has-data', { size: 4096 }), // another program's data, perhaps
      vol('size-unknown', { size: null }),
      vol('empty-2'),
    ],
  });
  const r = await c.cleanUp();
  assert.deepEqual(removed, ['a'], 'images go as before');
  assert.deepEqual(volumesRemoved, ['empty-1', 'empty-2']);
  assert.equal(r.volumesRemoved, 2);
});

test('a volume that cannot be listed or removed is skipped, and the image clean-up still succeeds', async () => {
  const refused = cleanup([img('a', ['x:1'], 50)], { volumes: [vol('busy'), vol('free')], refuseVolume: 'busy' });
  const r = await refused.c.cleanUp();
  assert.deepEqual(refused.volumesRemoved, ['free']);
  assert.equal(r.volumesRemoved, 1);
  assert.equal(r.removed, 1);
  const unlisted = cleanup([img('a', ['x:1'], 50)], { volumes: new Error('Docker is too old') });
  const r2 = await unlisted.c.cleanUp();
  assert.deepEqual([r2.removed, r2.freedBytes, r2.volumesRemoved], [1, 50, 0]);
  assert.equal(await unlisted.c.volumesLeft(), 0, "when Docker can't be asked, there are none to offer");
});

test('a template no server uses keeps no image, but servers and template drafts do', async () => {
  const { openDb } = await import('../src/db/index.js');
  const { tagsInUse } = await import('../src/services/imageCleanup.js');
  const db = openDb(':memory:');
  const { ModpacksRepo } = await import('../src/db/modpacksRepo.js');
  const packs = new ModpacksRepo(db);
  const pack = (id: string, tag: string, resolved: string | null, draftOf: string | null) => {
    packs.insert({ id, name: id, description: '', factorio_version: tag, base_game: 'vanilla' });
    db.prepare('UPDATE modpacks SET factorio_tag = ?, resolved_tag = ?, draft_of = ? WHERE id = ?').run(tag, resolved, draftOf, id);
  };
  pack('experimental', 'latest', '2.1.26', null);
  pack('stable', 'stable', '2.1.25', null);
  pack('draft', '2.1.27', null, 'stable');
  assert.deepEqual(tagsInUse(db).filter(Boolean).sort(), ['2.1.27'], 'only the draft being edited counts');
});

test('the default template\'s image and those new servers wait for are kept before any server uses them', async () => {
  const { openDb } = await import('../src/db/index.js');
  const { tagsInUse } = await import('../src/services/imageCleanup.js');
  const { setGlobalDefaults } = await import('../src/services/globalDefaults.js');
  const { ModpacksRepo } = await import('../src/db/modpacksRepo.js');
  const db = openDb(':memory:');
  const packs = new ModpacksRepo(db);
  for (const [id, tag, resolved] of [['experimental', 'latest', '2.1.26'], ['pinned', '2.0.9', null], ['unused', '2.0.8', null]] as const) {
    packs.insert({ id, name: id, description: '', factorio_version: tag, base_game: 'vanilla' });
    db.prepare('UPDATE modpacks SET factorio_tag = ?, resolved_tag = ?, published = 1 WHERE id = ?').run(tag, resolved, id);
  }
  setGlobalDefaults(db, { modpackId: 'experimental' });
  assert.deepEqual(tagsInUse(db), ['2.1.26']);
  const draft = (id: string, port: number, state: string) => db
    .prepare(`INSERT INTO servers (id, name, subdomain, game_port, rcon_port, rcon_password, save_name, draft_state_json) VALUES (?, ?, ?, ?, ?, 'pw', 'save', ?)`)
    .run(id, id, id, port, port + 1, state);
  draft('waiting', 34197, JSON.stringify({ source: 'generate', chosenTemplateId: 'pinned' }));
  draft('broken', 34199, '{not json');
  assert.deepEqual(tagsInUse(db).filter(Boolean).sort(), ['2.0.9', '2.1.26']);
});
