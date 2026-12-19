import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TempContainers } from '../src/services/tempContainers.js';

process.env.ADMIN_PASSWORD ??= 'test-only';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ftm-previews-'));
const { serversDir } = await import('../src/config.js');
const { PreviewPool } = await import('../src/services/previewPool.js');
const { PackWorldGenService } = await import('../src/services/packWorldGen.js');

const PACK = 'aaaaaaaa';
const pack = { id: PACK, name: 'Pack', image: 'factorio:stable' };
type Answer = { exitCode: number; logs: string };

/** Docker that only remembers which containers are up, and waits to be told how each job ends. */
function harness() {
  const up = new Set<string>();
  let started = 0;
  const jobs: { container: string; end: (r?: Answer) => void }[] = [];
  const waiting: (() => void)[] = [];
  const docker = {
    temp: new TempContainers(),
    imageFor: () => pack.image,
    startIdle: async () => {
      const id = `c${++started}`;
      up.add(id);
      return { id, remove: async () => void up.delete(id) };
    },
    execIn: (container: string, script: string) =>
      new Promise<Answer>((resolve) => {
        const job = /d=\/tmp\/(\w+);/.exec(script)![1];
        jobs.push({
          container,
          end: (r = { exitCode: 0, logs: '' }) => {
            if (r.exitCode === 0) fs.writeFileSync(path.join(serversDir, `preview-${PACK}`, job, 'test.zip'), 'world');
            resolve(r);
          },
        });
        waiting.shift()?.();
      }),
  };
  const pool = new PreviewPool(docker as never);
  const bundled = ['base', 'elevated-rails', 'quality', 'recycler', 'space-age'];
  const profile = { gameVersion: '2.1.25', derived: true, mods: new Map(bundled.map((name) => [name, { name, version: '2.1.25', requires: [] }])) };
  const packMods = { ensure: async () => {}, storageId: () => PACK, revision: () => 'r1', profile: async () => profile };
  const worldGen = new PackWorldGenService(
    docker as never, { installedMods: () => [] } as never,
    { getById: () => ({ id: PACK, name: 'Pack', factorio_tag: 'stable' }) } as never, packMods as never, pool,
  );
  /** The next job to reach its container. */
  const next = async () => {
    if (jobs.length === 0) await new Promise<void>((resolve) => waiting.push(resolve));
    return jobs.shift()!;
  };
  const preview = () => pool.run(pack, 'r1', { what: 'Drawing', prepare: () => [], collect: () => 'drawn' });
  return { up, docker, pool, worldGen, next, preview };
}

test('a background mod test closes its container when it ends, whether the mods load or not', async () => {
  const h = harness();
  const passing = h.worldGen.testLoad(PACK, 'factorio:latest');
  const job = await h.next();
  assert.deepEqual([...h.up], [job.container]);
  job.end();
  assert.equal(await passing, null);
  assert.equal(h.up.size, 0);

  const failing = h.worldGen.testLoad(PACK, 'factorio:latest');
  (await h.next()).end({ exitCode: 1, logs: 'Error: foo broke' });
  assert.equal(await failing, 'Error: foo broke');
  assert.equal(h.up.size, 0);

  h.docker.execIn = async () => { throw new Error('Docker went away'); };
  await assert.rejects(() => h.worldGen.testLoad(PACK, 'factorio:latest'), /Docker went away/);
  assert.equal(h.up.size, 0);
  assert.deepEqual(h.docker.temp.list(), []);
});

test("a background mod test leaves the container someone's previews use, with its own idle time", async () => {
  const h = harness();
  h.pool.open(PACK, 'viewer');
  const first = h.preview();
  const { container, end } = await h.next();
  end();
  await first;
  const [before] = h.docker.temp.list();
  assert.equal(before.idle, true);

  const testing = h.worldGen.testLoad(PACK, 'factorio:latest');
  const job = await h.next();
  assert.notEqual(job.container, container);
  job.end();
  await testing;
  assert.deepEqual([...h.up], [container]);
  assert.deepEqual(h.docker.temp.list(), [before]);

  const again = h.preview();
  const second = await h.next();
  assert.equal(second.container, container, 'the next preview uses the same container');
  second.end();
  await again;
  await h.pool.stopAll();
});

test('a preview asked for while a background mod test runs is not cut off when the test ends', async () => {
  const h = harness();
  const testing = h.worldGen.testLoad(PACK, 'factorio:latest');
  const job = await h.next();
  h.pool.open(PACK, 'viewer');
  const drawing = h.preview();
  const draw = await h.next();
  job.end();
  assert.equal(await testing, null, 'the preview did not stop the test either');
  assert.deepEqual([...h.up], [draw.container]);
  draw.end();
  assert.equal(await drawing, 'drawn');
  assert.deepEqual([...h.up], [draw.container], 'it waits for the next preview');
  await h.pool.stopAll();
  assert.equal(h.up.size, 0);
});

test('closing the page removes its container but lets a background mod test finish', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  h.pool.open(PACK, 'viewer');
  const drawing = h.preview();
  (await h.next()).end();
  await drawing;
  const testing = h.worldGen.testLoad(PACK, 'factorio:latest');
  const job = await h.next();
  h.pool.close(PACK, 'viewer');
  t.mock.timers.tick(5_000);
  assert.deepEqual([...h.up], [job.container]);
  job.end();
  assert.equal(await testing, null);
  assert.equal(h.up.size, 0);
});

test("changing a template's mods stops both its previews and its background mod test", async () => {
  const h = harness();
  const drawing = h.preview();
  (await h.next()).end();
  await drawing;
  const testing = h.worldGen.testLoad(PACK, 'factorio:latest');
  const job = await h.next();
  assert.equal(h.up.size, 2);
  await h.pool.stop(PACK);
  assert.equal(h.up.size, 0);
  job.end();
  await assert.rejects(testing);
});
