import test from 'node:test';
import assert from 'node:assert/strict';
import { startApi } from './http.js';

const { addNotification, addRestartEvent, notifications } = await import('../src/db/history.js');
const { msg } = await import('../src/lib/i18n.js');
const { ApiKeys } = await import('../src/services/apiKeys.js');

test('a notification the browser sends is kept once, with when, what kind and who', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  assert.deepEqual((await api.call('GET', '/system/notifications')).body, { notifications: [] });
  assert.equal((await api.call('POST', '/system/notifications', { kind: 'success', message: 'Saved' })).status, 204);
  assert.equal((await api.call('POST', '/system/notifications', { kind: 'error', message: 'Docker is down' })).status, 204);
  const { notifications: list } = (await api.call('GET', '/system/notifications')).body;
  assert.deepEqual(list.map((n: { kind: string; message: string; by: string }) => [n.kind, n.message, n.by]), [['error', 'Docker is down', 'Admin'], ['success', 'Saved', 'Admin']]);
  assert.ok(Math.abs(Date.now() - Date.parse(list[0].at)) < 60_000);
});

test('signed out, with an API key, or with a bad body, nothing is kept', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  const good = { kind: 'info', message: 'x' };
  assert.equal((await api.call('POST', '/system/notifications', good, { auth: false })).status, 401);
  assert.equal((await api.call('GET', '/system/notifications', undefined, { auth: false })).status, 401);
  const { token } = new ApiKeys(api.ctx.db).create('agent', 'write');
  const keyed = await fetch(`${api.base}/system/notifications`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(good),
  });
  assert.equal(keyed.status, 403);
  for (const bad of [{}, { kind: 'loud', message: 'x' }, { kind: 'info', message: '  ' }, { kind: 'info', message: 'x'.repeat(2001) }]) {
    assert.equal((await api.call('POST', '/system/notifications', bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  }
  assert.deepEqual(notifications(api.ctx.db), []);
  assert.equal((await api.call('POST', '/system/notifications', { kind: 'info', message: 'x'.repeat(2000) })).status, 204);
});

test('a restart is kept when it happens, named after its server, with no browser open', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  api.ctx.db.exec("INSERT INTO servers (id, name, subdomain, game_port, rcon_port, rcon_password) VALUES ('s1', 'Nauvis', 'n', 1, 2, 'pw')");
  addRestartEvent(api.ctx.db, 's1', 'restarted', msg('common.on'), new Date('2026-12-01T10:00:00Z'));
  addRestartEvent(api.ctx.db, 's1', 'failed', msg('common.off'));
  addRestartEvent(api.ctx.db, 's1', 'countdown', msg('common.not_set'));
  const list = notifications(api.ctx.db);
  assert.deepEqual(list.map((n) => [n.kind, n.message, n.by]), [['info', 'Nauvis: not set', 'FSM'], ['error', 'Nauvis: off', 'FSM'], ['success', 'Nauvis: on', 'FSM']]);
  assert.equal(list[2].at, '2026-12-01T10:00:00.000Z');
});

test('only the newest 500 are kept', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  for (let i = 1; i <= 503; i++) addNotification(api.ctx.db, 'info', `Notice ${i}`);
  const list = notifications(api.ctx.db);
  assert.equal(list.length, 500);
  assert.equal(list[0].message, 'Notice 503');
  assert.equal(list[499].message, 'Notice 4');
});
