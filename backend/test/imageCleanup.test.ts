import './env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ImageCleanup, type FactorioImage } from '../src/services/imageCleanup.js';

const img = (id: string, tags: string[], size = 100): FactorioImage => ({ id, tags, size, version: '2.0.0' });

function cleanup(images: FactorioImage[], opts: { wanted?: string[]; inContainers?: string[]; refuse?: string; shared?: boolean; own?: string[]; remembered?: string[] } = {}) {
  const removed: string[] = [];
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
  });
  return { c, removed, remembered: () => remembered };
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
