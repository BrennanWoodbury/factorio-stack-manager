import './env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { ImageCleanup, type FactorioImage } from '../src/services/imageCleanup.js';
import { setAdvanced } from '../src/services/advancedSettings.js';

const img = (id: string, tags: string[], size = 100): FactorioImage => ({ id, tags, size, version: '2.0.0' });

function cleanup(images: FactorioImage[], opts: { wanted?: string[]; inContainers?: string[]; refuse?: string } = {}) {
  const db = openDb(':memory:');
  const removed: string[] = [];
  const c = new ImageCleanup(db, {
    images: async () => images.filter((i) => !removed.includes(i.id)),
    imagesInContainers: async () => new Set(opts.inContainers ?? []),
    wanted: () => new Set(opts.wanted ?? []),
    remove: async (i) => {
      if (i.id === opts.refuse) throw new Error('image is being used');
      removed.push(i.id);
    },
  });
  return { db, c, removed };
}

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

test('the scheduled sweep only removes images unused for the days set', async () => {
  const { db, c, removed } = cleanup([img('old', []), img('new', [])]);
  setAdvanced(db, { unusedImageDays: 3 });
  db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(
    'image_unused_since_json',
    JSON.stringify({ old: Date.now() - 4 * 86_400_000 }),
  );
  await c.sweep();
  assert.deepEqual(removed, ['old']);
  assert.deepEqual((await c.unused()).map((i) => i.id), ['new']);
});
