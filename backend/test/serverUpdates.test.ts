import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { AppError } from '../src/lib/errors.js';
import { openDb } from '../src/db/index.js';
import { ServerUpdateJob, type ServerUpdateConfig } from '../src/jobs/serverUpdates.js';

const config: ServerUpdateConfig = { enabled: true, time: '04:00', timeZone: 'UTC', players: 'wait' };
const minute = 60_000;

function fixture(t: TestContext, now = '2026-12-01T03:59:00Z') {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.parse(now) });
  const db = openDb(':memory:');
  db.exec("INSERT INTO servers(id,name,subdomain,game_port,rcon_port,rcon_password) VALUES ('a','A','a',1,2,'rpc')");
  const state = { image: 'repo:tag', exists: true, currentId: 'old' as string | null, running: true, available: true, count: 0, checks: 0, applied: [] as string[], notices: [] as string[] };
  const presence = {
    image: () => state.image,
    status: async () => ({ running: state.running, exists: state.exists, imageId: state.currentId ?? undefined }),
    players: async () => {
      assert.ok(state.running, 'RCON on stopped server');
      return state.count;
    },
    announce: async (_id: string, message: string) => {
      assert.ok(state.running, 'notice on stopped server');
      state.notices.push(message);
    },
  };
  const manager = {
    checkImageUpdate: async (_id?: string, _signal?: AbortSignal) => {
      state.checks++;
      return { image: state.image, currentId: state.currentId, targetId: 'target', available: state.available, running: state.running };
    },
    applyImageUpdate: async (_id: string, target: string, guard?: (running: boolean) => Promise<void>) => {
      await guard?.(state.running);
      state.applied.push(target);
    },
  };
  const make = () => new ServerUpdateJob(db, manager, presence);
  const job = make();
  t.after(async () => { await job.stop(); db.close(); });
  async function tick(n: number) {
    t.mock.timers.tick(n * minute);
    await flush();
  }
  function start(players: ServerUpdateConfig['players'] = 'wait') {
    job.configure('a', { ...config, players });
    job.start();
  }
  return { job, state, manager, presence, start, tick, make };
}

test('existing servers default off and invalid schedules are rejected without losing settings', (t) => {
  const { job } = fixture(t);
  assert.deepEqual(job.get('a'), { ...config, enabled: false, lastResult: null, nextCheck: null });
  assert.throws(() => job.get('absent'), /not found/i);
  const original = job.configure('a', config);
  for (const bad of [{ time: '24:00' }, { timeZone: 'Mars/Base' }, { players: 'kick' }, { enabled: 'true' }]) {
    assert.throws(() => job.configure('a', { ...config, ...bad } as ServerUpdateConfig));
    assert.deepEqual(job.get('a'), original);
  }
});

test('spring skips a missing local minute and fall checks only once on a repeated local day', async (t) => {
  const { job, state, tick } = fixture(t, '2026-03-08T06:59:00Z');
  const ny = { ...config, time: '02:30', timeZone: 'America/New_York' };
  assert.equal(job.configure('a', ny).nextCheck, '2026-03-09T06:30:00.000Z');
  t.mock.timers.setTime(Date.parse('2026-11-01T05:29:00Z'));
  assert.equal(job.configure('a', { ...ny, time: '01:30' }).nextCheck, '2026-11-01T05:30:00.000Z');
  state.available = false;
  job.start();
  await tick(1);
  assert.equal(state.checks, 1);
  assert.equal(job.get('a').nextCheck, '2026-11-02T06:30:00.000Z');
});

test('startup skips a daily check missed while offline', async (t) => {
  const { job, start, tick, state } = fixture(t);
  start();
  await job.stop();
  await tick(30);
  job.start();
  await flush();
  assert.equal(state.checks, 0);
  assert.equal(job.get('a').nextCheck, '2026-12-02T04:00:00.000Z');
});

test('wait persists across restart and later windows, polls at five minutes and announces once', async (t) => {
  const { job, start, tick, make, state } = fixture(t);
  state.count = 3;
  start();
  await tick(1);
  assert.equal(state.notices.length, 1);
  assert.equal(job.get('a').nextCheck, '2026-12-01T04:05:00.000Z');
  await job.stop();
  await tick(24 * 60);
  const resumed = make();
  t.after(() => resumed.stop());
  resumed.start();
  await flush();
  state.count = 0;
  await tick(4);
  assert.deepEqual(state.applied, []);
  await tick(1);
  assert.deepEqual(state.applied, ['target']);
  assert.equal(state.checks, 1);
  assert.equal(state.notices.length, 1);
});

test('a player joining at the final check prevents the stop and triggers the chosen policy', async (t) => {
  const { state, start, tick, presence } = fixture(t);
  let checks = 0;
  presence.players = async () => checks++;
  start();
  await tick(1);
  assert.deepEqual(state.applied, []);
  assert.equal(state.notices.length, 1);
  presence.players = async () => 0;
  await tick(5);
  assert.deepEqual(state.applied, ['target']);
});

test('skip leaves occupied and unreachable servers running until the next daily window', async (t) => {
  const { state, job, start, tick, presence } = fixture(t);
  state.count = 1;
  start('skip');
  await tick(1);
  assert.deepEqual(state.applied, []);
  assert.equal(job.get('a').nextCheck, '2026-12-02T04:00:00.000Z');
  presence.players = async () => { throw new Error('connection refused'); };
  await tick(24 * 60);
  assert.deepEqual(state.applied, []);
  assert.equal(job.get('a').nextCheck, '2026-12-03T04:00:00.000Z');
});

test('warn gives five and one minute notices before applying an occupied server update', async (t) => {
  const { state, start, tick } = fixture(t);
  state.count = 2;
  start('warn');
  await tick(1);
  assert.match(state.notices[0], /5 minutes/i);
  await tick(3);
  assert.deepEqual(state.applied, []);
  assert.equal(state.notices.length, 1);
  await tick(1);
  assert.match(state.notices[1], /1 minute/i);
  await tick(1);
  assert.deepEqual(state.applied, ['target']);
});

test('changing settings cancels a warning countdown and an already queued stop', async (t) => {
  const { state, job, start, tick, manager } = fixture(t);
  state.count = 2;
  start('warn');
  await tick(1);
  job.configure('a', { ...config, enabled: false });
  await tick(5);
  assert.equal(state.notices.length, 1);
  assert.deepEqual(state.applied, []);
  state.count = 0;
  job.configure('a', { ...config, time: '04:06' });
  let release!: () => void;
  const queued = new Promise<void>((done) => { release = done; });
  const apply = manager.applyImageUpdate;
  manager.applyImageUpdate = async (...args) => { await queued; await apply(...args); };
  await tick(1);
  job.configure('a', { ...config, enabled: false });
  release();
  await flush();
  assert.deepEqual(state.applied, []);
  assert.equal(job.get('a').nextCheck, null);
});

test('stopped servers apply without sending player queries or warnings', async (t) => {
  const { state, start, tick } = fixture(t);
  state.running = false;
  start('warn');
  await tick(1);
  assert.deepEqual(state.applied, ['target']);
  assert.deepEqual(state.notices, []);
});

test('wait keeps a discovered update through a failed notice and a transient Docker outage', async (t) => {
  const { job, state, start, presence, tick } = fixture(t);
  state.count = 1;
  const announce = presence.announce;
  presence.announce = async () => { throw new Error('RCON offline'); };
  start();
  await tick(1);
  assert.equal(job.get('a').nextCheck, '2026-12-01T04:05:00.000Z');
  presence.announce = announce;
  const status = presence.status;
  presence.status = async () => { throw new Error('Docker offline'); };
  await tick(5);
  assert.equal(job.get('a').nextCheck, '2026-12-01T04:10:00.000Z');
  presence.status = status;
  await tick(5);
  assert.equal(state.notices.length, 1);
  state.count = 0;
  await tick(5);
  assert.deepEqual(state.applied, ['target']);
});

test('an unavailable player count is never treated as zero while waiting', async (t) => {
  const { state, start, presence, tick } = fixture(t);
  presence.players = async () => NaN;
  start();
  await tick(1);
  assert.deepEqual(state.applied, []);
  presence.players = async () => 0;
  await tick(5);
  assert.deepEqual(state.applied, ['target']);
});

test('a slow check cannot be duplicated by another tick or apply after shutdown', async (t) => {
  const { job, state, start, manager, tick } = fixture(t);
  let checks = 0;
  let pullSignal: AbortSignal | undefined;
  let release!: () => void;
  const queued = new Promise<void>((done) => { release = done; });
  const check = manager.checkImageUpdate;
  manager.checkImageUpdate = async (_id, signal) => { checks++; pullSignal = signal; await queued; return check(); };
  start();
  await tick(1);
  await tick(5);
  assert.equal(checks, 1);
  const drained = job.stop();
  release();
  assert.equal(pullSignal?.aborted, true);
  await drained;
  assert.deepEqual(state.applied, []);
});

test('a stopped pending server applies the image without entering RCON', async (t) => {
  const { state, start, tick } = fixture(t);
  state.count = 1;
  start();
  await tick(1);
  state.running = false;
  await tick(5);
  assert.deepEqual(state.applied, ['target']);
  assert.equal(state.notices.length, 1);
});

test('an overdue final warning after downtime starts a fresh countdown', async (t) => {
  const { job, state, start, tick, make } = fixture(t);
  state.count = 1;
  start('warn');
  await tick(1);
  await job.stop();
  await tick(60);
  const resumed = make();
  t.after(() => resumed.stop());
  resumed.start();
  await flush();
  assert.match(state.notices[1], /5 minutes/i);
  await tick(4);
  assert.match(state.notices[2], /1 minute/i);
  await tick(1);
  assert.deepEqual(state.applied, ['target']);
});

test('a manager resuming from host suspension skips an expired daily window', async (t) => {
  const { job, state, start, tick } = fixture(t);
  start();
  t.mock.timers.setTime(Date.parse('2026-12-01T08:00:00Z'));
  await tick(1);
  assert.equal(state.checks, 0);
  assert.equal(job.get('a').nextCheck, '2026-12-02T04:00:00.000Z');
});

test('04:00 Los Angeles follows the local clock in winter and summer', (t) => {
  const { job } = fixture(t);
  const pacific = { ...config, timeZone: 'America/Los_Angeles' };
  assert.equal(job.configure('a', pacific).nextCheck, '2026-12-01T12:00:00.000Z');
  job.configure('a', { ...pacific, enabled: false });
  t.mock.timers.setTime(Date.parse('2027-07-01T00:00:00Z'));
  assert.equal(job.configure('a', pacific).nextCheck, '2027-07-01T11:00:00.000Z');
});

test('a server with no installed image is waiting for its first start', async (t) => {
  const { state, job, start, tick } = fixture(t);
  state.available = false;
  state.currentId = null;
  start();
  await tick(1);
  assert.match(job.get('a').lastResult!, /first start/i);
  assert.deepEqual(state.applied, []);
});

test('a countdown ends quietly when a manual update installs the pending image', async (t) => {
  const { state, job, start, tick } = fixture(t);
  state.count = 1;
  start('warn');
  await tick(1);
  state.currentId = 'target';
  await tick(4);
  assert.match(job.get('a').lastResult!, /already up to date/i);
  assert.equal(state.notices.length, 1);
  assert.deepEqual(state.applied, []);
  assert.equal(job.get('a').nextCheck, '2026-12-02T04:00:00.000Z');
});

test('deleting a container during a wait clears its pending update', async (t) => {
  const { state, job, start, tick } = fixture(t);
  state.count = 1;
  start();
  await tick(1);
  state.exists = false;
  state.running = false;
  await tick(5);
  assert.deepEqual(state.applied, []);
  assert.equal(job.get('a').nextCheck, '2026-12-02T04:00:00.000Z');
});

test('a manager restart during notice delivery preserves the wait and avoids duplicate notices', async (t) => {
  const { job, state, presence, start, tick, make } = fixture(t);
  state.count = 1;
  let release!: () => void;
  const sent = new Promise<void>((done) => { release = done; });
  const announce = presence.announce;
  presence.announce = async (...args) => { await announce(...args); await sent; };
  start();
  await tick(1);
  const stopped = job.stop();
  release();
  await stopped;
  await tick(60);
  const resumed = make();
  t.after(() => resumed.stop());
  resumed.start();
  await flush();
  state.count = 0;
  await tick(5);
  assert.deepEqual(state.applied, ['target']);
  assert.equal(state.notices.length, 1);
  assert.equal(state.checks, 1);
});

for (const policy of ['wait', 'warn'] as const) {
  test(`changing the image tag retires the ${policy} update after a manager restart`, async (t) => {
    const { job, state, start, tick, make } = fixture(t);
    state.count = 1;
    start(policy);
    await tick(1);
    await job.stop();
    state.image = 'repo:another-tag';
    state.count = 0;
    const resumed = make();
    t.after(() => resumed.stop());
    resumed.start();
    await tick(5);
    assert.equal(state.notices.length, 1);
    assert.deepEqual(state.applied, []);
    assert.equal(resumed.get('a').nextCheck, '2026-12-02T04:00:00.000Z');
    assert.match(resumed.get('a').lastResult!, /image.*changed/i);
  });
}

test('wait retries lifecycle contention with the same image and no duplicate notice', async (t) => {
  const { job, state, start, tick, manager } = fixture(t);
  state.count = 1;
  start();
  await tick(1);
  state.count = 0;
  const apply = manager.applyImageUpdate;
  manager.applyImageUpdate = async () => { throw new AppError('Busy', 409, 'SERVER_BUSY'); };
  await tick(5);
  assert.equal(job.get('a').nextCheck, '2026-12-01T04:10:00.000Z');
  manager.applyImageUpdate = apply;
  state.count = 1;
  await tick(5);
  state.count = 0;
  await tick(5);
  assert.equal(state.notices.length, 1);
  assert.deepEqual(state.applied, ['target']);
  assert.equal(state.checks, 1);
});
