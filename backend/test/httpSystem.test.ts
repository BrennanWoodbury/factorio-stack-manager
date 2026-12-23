import test from 'node:test';
import assert from 'node:assert/strict';
import { startApi } from './http.js';

test('the status says when Docker is out of reach instead of failing', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  const status = await api.call('GET', '/system/status');
  assert.equal(status.status, 200, JSON.stringify(status.body));
  assert.equal(status.body.docker.ok, false);
  assert.match(status.body.docker.error, /not available in tests/);
  assert.ok(status.body.ports.game.range.length === 2);
  assert.deepEqual((await api.call('GET', '/system/temp-containers')).body, { containers: [] });
});

test('restart actions on a server that doesn\'t exist say so', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  for (const action of ['now', 'countdown']) {
    const r = await api.call('POST', `/restarts/missing1/${action}`);
    assert.equal(r.status, 404, `${action}: ${JSON.stringify(r.body)}`);
  }
  // Nothing is counting down for it, which is the answer that matters.
  for (const action of ['delay', 'cancel']) {
    const r = await api.call('POST', `/restarts/missing1/${action}`);
    assert.match(r.body.error.message, /no restart counting down/, action);
  }
  assert.deepEqual((await api.call('POST', '/restarts/all')).body, { count: 0 });
  const list = await api.call('GET', '/restarts?after=abc');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body, { pending: {}, events: [] });
});

test('the status gives the image tag, and still answers when the tag can\'t be read', async (t) => {
  const api = await startApi((ctx) => {
    ctx.docker.ping = async () => {};
    ctx.docker.hostPortsInUse = async () => new Set();
  });
  t.after(() => api.close());
  const without = await api.call('GET', '/system/status');
  assert.equal(without.status, 200, JSON.stringify(without.body));
  assert.equal(without.body.imageTag, null);
  api.ctx.docker.imageTag = async () => 'scratch';
  assert.equal((await api.call('GET', '/system/status')).body.imageTag, 'scratch');
});

test('the next run of a schedule is worked out on the server\'s clock, and a bad schedule says what is wrong', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  const daily = await api.call('GET', `/system/next-run?cron=${encodeURIComponent('47 19 * * *')}`);
  assert.equal(daily.status, 200, JSON.stringify(daily.body));
  assert.equal(daily.body.problem, null);
  const next = new Date(daily.body.next);
  // 19:47 on the server's own clock, within the next day, which has 25 hours when summer time ends.
  assert.deepEqual([next.getHours(), next.getMinutes()], [19, 47]);
  assert.ok(next.getTime() > Date.now() && next.getTime() <= Date.now() + 25 * 3600_000);

  const bad = await api.call('GET', `/system/next-run?cron=${encodeURIComponent('every day')}`);
  assert.equal(bad.body.next, null);
  assert.match(bad.body.problem, /five, six, or seven/);
  const never = await api.call('GET', `/system/next-run?cron=${encodeURIComponent('0 0 31 2 *')}`);
  assert.deepEqual(never.body, { next: null, problem: 'It never runs.' });
});
