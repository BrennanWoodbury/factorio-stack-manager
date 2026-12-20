import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** A server's History: what happened to it, and who did it. */
process.env.ADMIN_PASSWORD ??= 'test-only';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ftm-server-events-'));
const { openDb } = await import('../src/db/index.js');
const { ServersRepo } = await import('../src/db/serversRepo.js');
const { ServerManager } = await import('../src/services/serverManager.js');
const { serverFiles } = await import('../src/services/serverFiles.js');
const { serverEvents } = await import('../src/db/history.js');
const { getPlayTime, PlayTimeJob } = await import('../src/jobs/playTime.js');
const { actAs } = await import('../src/lib/actor.js');

// Satisfies the default 'space_age' game mode's dependency closure so
// applyGameModeMods/modProblems don't reject it.
const profile = {
  imageId: 'img',
  gameVersion: '2.0.77',
  derived: true,
  mods: new Map([
    ['base', { name: 'base', version: '2.0.77', requires: [] }],
    ['space-age', { name: 'space-age', version: '2.0.77', requires: ['quality', 'elevated-rails'] }],
    ['quality', { name: 'quality', version: '2.0.77', requires: [] }],
    ['elevated-rails', { name: 'elevated-rails', version: '2.0.77', requires: [] }],
  ]),
};

function harness(bootLog: string | Error = 'Hosting game at IP ADDR', running = false, dockerOverrides = {}, rcon = {}, config = {}) {
  const db = openDb(':memory:');
  const repo = new ServersRepo(db);
  const createContainerCalls: unknown[] = [];
  const events: string[] = [];
  const manager = new ServerManager(
    db,
    repo,
    { allocatePair: () => ({ gamePort: 34197, rconPort: 27015 }), reallocate: () => 27016, releaseServerPorts: () => {} } as never,
    {
      ensureNetwork: async () => {},
      runOneShot: async (row: { id: string }, _hostDir: string, args: string[]) => {
        serverFiles.writeSave(row.id, path.basename(args[1], '.zip'), Buffer.from('manual map'));
        return { exitCode: 0, logs: '' };
      },
      status: async () => ({ running, exists: true, containerId: 'fake-container-id' }),
      logs: async () => {
        if (bootLog instanceof Error) throw bootLog;
        return bootLog;
      },
      hostPortsInUse: async () => new Set<number>(),
      stop: async (id: string) => {
        events.push('stop');
        serverFiles.writeSave(id, '_autosave2', Buffer.from('outgoing final autosave'));
      },
      remove: async () => { events.push('remove'); },
      createContainer: async (row: unknown) => {
        createContainerCalls.push(row);
        return 'fake-container-id';
      },
      start: async () => { events.push('start'); },
      ...dockerOverrides,
    } as never,
    { createServerSrv: async () => {} } as never,
    rcon as never,
    config as never,
    { installedMods: () => [], downloadMissing: async () => [] } as never,
    { forServer: async () => profile, peekImage: async () => profile } as never,
  );
  return { db, repo, manager, events, createContainerCalls };
}

/** A real, active (non-draft) server ready to start, pointed at a save that exists. */
async function activeServer(repo: InstanceType<typeof ServersRepo>, manager: InstanceType<typeof ServerManager>, subdomain = 'test-server') {
  const draft = await manager.createDraft({ source: 'save' });
  serverFiles.ensureDirs(draft.id);
  serverFiles.writeSave(draft.id, 'my-world', Buffer.from('a save'));
  repo.update(
    draft.id,
    {
      lifecycle: 'active',
      subdomain,
      dns_enabled: 0,
      save_name: 'my-world',
      generate_new_save: 0,
    } as never,
  );
  return draft.id;
}

const lines = (db: Parameters<typeof serverEvents>[0], id: string) =>
  serverEvents(db, id).map((e) => `${e.kind} | ${e.message} | ${e.by}`).reverse();

test('starts, restarts and stops are written down, with who did them', async () => {
  let running = false;
  const { db, repo, manager } = harness('Hosting game at IP ADDR', false, { status: async () => ({ running, exists: true, containerId: 'c' }) }, { disconnect: async () => {} });
  const id = await activeServer(repo, manager);

  await manager.start(id);
  running = true;
  await actAs('Admin', () => manager.restart(id));
  await actAs('API key "bot"', () => manager.stop(id));

  assert.deepEqual(lines(db, id), [
    'start | Started. | FSM',
    'restart | Restarted. | Admin',
    'stop | Stopped. | API key "bot"',
  ]);
});

test('a start that fails says why', async () => {
  const { db, repo, manager } = harness('Hosting game at IP ADDR', false, { createContainer: async () => { throw new Error('container exploded'); } });
  const id = await activeServer(repo, manager);
  await assert.rejects(() => manager.start(id));
  const [last] = serverEvents(db, id);
  assert.equal(last.kind, 'failed');
  assert.match(last.message, /^Start failed: /);
});

test('settings changes name what changed, and a save that changes nothing is left out', async () => {
  const { db, repo, manager } = harness();
  const id = await activeServer(repo, manager);
  await actAs('Admin', () => manager.update(id, { name: 'New name', description: repo.getById(id)!.description }));
  await manager.update(id, { name: 'New name' });
  await manager.updateSettings(id, { afk_autokick_interval: 5 });
  assert.deepEqual(lines(db, id), [
    'settings | Changed name. | Admin',
    'settings | Changed server settings: AFK autokick minutes. | FSM',
  ]);
});

test('restart countdowns show too, but not their own "restarted" line', async () => {
  const { db, repo, manager } = harness();
  const x = await activeServer(repo, manager);
  const add = db.prepare('INSERT INTO restart_events (server_id, at, kind, message) VALUES (?, ?, ?, ?)');
  add.run(x, '2026-01-01T00:00:00.000Z', 'countdown', 'Restarts in 5 minutes.');
  add.run(x, '2026-01-01T00:05:00.000Z', 'restarted', 'Restarted.');
  assert.deepEqual(lines(db, x), ['countdown | Restarts in 5 minutes. | FSM']);
});

test('Save now is written down with the save it made', async () => {
  const { db, repo, manager } = harness();
  const id = await activeServer(repo, manager);
  await actAs('Admin', () => manager.captureSave(id, 'milestone'));
  assert.deepEqual(lines(db, id), ['save | Saved the world as milestone. | Admin']);
});

test('every kind of start is announced once, and one that fails is not', async () => {
  let running = false;
  let broken = false;
  const { repo, manager } = harness('Hosting game at IP ADDR', false, {
    status: async () => ({ running, exists: true, containerId: 'fake-container-id' }),
    createContainer: async () => {
      if (broken) throw new Error('container exploded');
      return 'fake-container-id';
    },
  });
  const started: string[] = [];
  manager.onStarted = (id) => started.push(repo.getById(id)!.status);
  const id = await activeServer(repo, manager);
  await manager.start(id);
  assert.deepEqual(started, ['running'], 'started');
  await manager.reconcileStartupServers(true);
  assert.equal(started.length, 2, 'resumed at startup');
  running = true;
  await manager.restart(id);
  assert.equal(started.length, 3, 'restarted, by hand or by itself');
  broken = true;
  await assert.rejects(() => manager.restart(id));
  assert.equal(started.length, 3);
});

test('a play time that can\'t be read doesn\'t fail the start', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { db, repo, manager } = harness();
  let asked = 0;
  const job = new PlayTimeJob(db, {
    servers: () => manager.list(),
    running: async () => true,
    time: async () => {
      asked++;
      throw new Error('connection refused');
    },
    world: (id) => manager.currentWorld(id),
  });
  job.start();
  t.after(() => job.stop());
  manager.onStarted = (id) => job.readSoon(id);
  const id = await activeServer(repo, manager);
  await manager.start(id);
  t.mock.timers.tick(3_000);
  await new Promise((r) => setImmediate(r));
  assert.ok(asked > 0);
  assert.equal(repo.getById(id)!.status, 'running');
  assert.equal(getPlayTime(db, id), null);
  assert.equal(serverEvents(db, id)[0].kind, 'start');
});
