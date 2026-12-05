import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startApi, type Api } from './http.js';
import { saveZip } from './saveFixture.js';

const { serverFiles } = await import('../src/services/serverFiles.js');
const { newestFitting, savedIn, tooNew } = await import('../src/services/worldVersion.js');

const world = (version: [number, number, number]) => saveZip([{ name: 'base', version: version.join('.') }], [...version, 0]);
const hoursAgo = (file: string, hours: number) => {
  const at = new Date(Date.now() - hours * 3_600_000);
  fs.utimesSync(file, at, at);
};

test('a version is too new only when it is known and newer, patch releases included', () => {
  assert.equal(tooNew('2.0.77', '2.0.76'), true);
  assert.equal(tooNew('2.1.0', '2.0.76'), true);
  assert.equal(tooNew('2.0.76', '2.0.76'), false);
  assert.equal(tooNew('2.0.5', '2.0.76'), false);
  assert.equal(tooNew(null, '2.0.76'), false, 'an unreadable save is let through');
  assert.equal(tooNew('2.1.0', 'stable'), false, 'nor is a version not pinned down');
});

/** A server on a template pinned to Factorio 2.0.10, with starts recorded instead of run. */
async function rolledBack(t: test.TestContext) {
  const api: Api = await startApi((ctx) => {
    ctx.packMods.sync = async () => {};
    ctx.packMods.ensure = async () => {};
    ctx.packMods.learnVersion = async () => {};
    ctx.docker.hostPortsInUse = async () => new Set<number>();
    ctx.docker.status = async () => ({ exists: false, running: false }) as never;
  });
  t.after(() => api.close());
  const template = (await api.call('POST', '/modpacks', { name: 'Rolled back', factorioTag: '2.0.10' })).body.pack.id;
  api.ctx.modpacksRepo.update(template, { published: 1 });
  const draft = (await api.call('POST', '/servers/draft', { source: 'generate', name: 'Nauvis' })).body.draft.id;
  await api.call('PUT', `/servers/draft/${draft}/template`, { templateId: template });
  const id = (await api.call('POST', `/servers/draft/${draft}/finalize`, {})).body.server.id;
  const boots: (string | undefined)[] = [];
  const manager = api.ctx.manager as unknown as { bootServer: (row: unknown, restore?: { saveName: string }) => Promise<void> };
  manager.bootServer = async (_row, restore) => void boots.push(restore?.saveName);
  // The world the server last played, saved in 2.1.0.
  const row = api.ctx.repo.getById(id)!;
  api.ctx.repo.update(id, { generate_new_save: 0 } as never);
  serverFiles.writeSave(id, row.save_name, world([2, 1, 0]));
  return { api, id, boots, saveName: row.save_name };
}

test('a world too new for the server\'s Factorio is kept, and the newest save it can open starts instead', async (t) => {
  const { api, id, boots, saveName } = await rolledBack(t);
  // Older saves: a library save from 2.0.5 (3 hours ago) and a backup from 2.0.9 (1 hour ago),
  // and a newer-version library save from 30 minutes ago that can't be used.
  serverFiles.writeSave(id, 'old-library', world([2, 0, 5]));
  hoursAgo(serverFiles.savePath(id, 'old-library'), 3);
  serverFiles.writeSave(id, 'tmp', world([2, 0, 9]));
  const backup = serverFiles.backupSave(id, 'tmp', 'manual');
  serverFiles.deleteSave(id, 'tmp');
  hoursAgo(serverFiles.backupPath(id, backup), 1);
  serverFiles.writeSave(id, 'too-new', world([2, 1, 0]));
  hoursAgo(serverFiles.savePath(id, 'too-new'), 0.5);
  hoursAgo(serverFiles.savePath(id, saveName), 0.1);

  const started = await api.call('POST', `/servers/${id}/start`);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(boots.length, 1);
  const startedFrom = boots[0]!;
  assert.match(startedFrom, /^older-world-/);
  assert.equal(savedIn(serverFiles.savePath(id, startedFrom)), '2.0.9', 'the newest save 2.0.10 can open');

  const server = (await api.call('GET', `/servers/${id}`)).body.server;
  const w = server.worldWarning.olderWorld;
  assert.deepEqual({ saved: w.saved, runs: w.runs, started: w.started }, { saved: '2.1.0', runs: '2.0.10', started: `backup "${backup}"` });
  assert.equal(savedIn(serverFiles.backupPath(id, w.kept)), '2.1.0', 'the newer world is kept');
  const events = (await api.call('GET', `/servers/${id}/events`)).body.events.map((e: { message: string }) => e.message);
  assert.ok(events.some((m: string) => m.startsWith('Factorio 2.0.10 can\'t open the world saved in Factorio 2.1.0, so the server started from backup')), JSON.stringify(events));
});

test('with no save the server\'s Factorio can open, it isn\'t started and says why', async (t) => {
  const { api, id, boots } = await rolledBack(t);
  const refused = await api.call('POST', `/servers/${id}/start`);
  assert.equal(refused.status, 409);
  assert.match(refused.body.error.message, /has no save from 2.0.10 or older/);
  assert.deepEqual(boots, []);
  assert.equal(api.ctx.repo.getById(id)!.world_warning_json, null);
});

test('a world the server\'s Factorio can open starts as it is', async (t) => {
  const { api, id, boots, saveName } = await rolledBack(t);
  serverFiles.writeSave(id, saveName, world([2, 0, 10]));
  assert.equal((await api.call('POST', `/servers/${id}/start`)).status, 200);
  assert.deepEqual(boots, [undefined], 'a normal start, no restore');
});

test('restoring a save too new for the server\'s Factorio is refused', async (t) => {
  const { api, id, boots } = await rolledBack(t);
  api.ctx.repo.update(id, { factorio_tag: '2.0.10' } as never);
  serverFiles.writeSave(id, 'newer', world([2, 1, 0]));
  const refused = await api.call('POST', `/servers/${id}/saves/newer/restore`, {});
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.match(refused.body.error.message, /saved in Factorio 2.1.0. Pick a save from Factorio 2.0.10 or older/);
  assert.deepEqual(boots, []);
});

test('the newest fitting save is chosen by date, whatever kind it is', () => {
  const dir = fs.mkdtempSync('/tmp/fsm-wv-');
  const file = (name: string, v: [number, number, number]) => {
    const f = `${dir}/${name}.zip`;
    fs.writeFileSync(f, world(v));
    return f;
  };
  const pick = newestFitting([
    { file: file('a', [2, 0, 1]), label: 'a', at: 1, serial: null },
    { file: file('b', [2, 0, 3]), label: 'autosave #4', at: 3, serial: 4 },
    { file: file('c', [2, 1, 0]), label: 'c', at: 5, serial: null },
  ], '2.0.10');
  assert.deepEqual(pick && { label: pick.label, serial: pick.serial, version: pick.version }, { label: 'autosave #4', serial: 4, version: '2.0.3' });
  assert.equal(newestFitting([{ file: file('d', [2, 1, 0]), label: 'd', at: 1, serial: null }], '2.0.10'), null);
});
