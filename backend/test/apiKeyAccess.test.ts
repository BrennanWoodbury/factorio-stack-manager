import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import cookieParser from 'cookie-parser';
import type { AppConfig } from '../src/config.js';
import { requireAuth, cookieName, issueToken } from '../src/middleware/auth.js';
import { openDb } from '../src/db/index.js';
import { ApiKeys } from '../src/services/apiKeys.js';
import { apiKeysRouter } from '../src/routes/apiKeys.js';
import { attachManagerLog } from '../src/lib/logger.js';

test('bearer access is manager-wide, limited by operation, and attributed to the key', async t => {
  const config = { jwtSecret: 'api-key-access-test' } as AppConfig;
  const db = openDb(':memory:');
  t.after(() => db.close());
  const keys = new ApiKeys(db);
  const { key: readerKey, token: read } = keys.create('observer', 'read');
  const { token: write } = keys.create('operator', 'write');
  const app = express();
  const audit: string[] = [];
  t.after(attachManagerLog(line => audit.push(line)));
  app.use(cookieParser(), express.json());
  app.use('/api', requireAuth(config, keys));
  app.use('/api/system/api-keys', apiKeysRouter(keys));
  app.get('/api/system/manager-logs/stream', (_req, res) => {
    res.type('text/event-stream').flushHeaders();
  });
  app.use('/api', (_req, res) => res.status(204).end());
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port + '/api';
  const admin = cookieName + '=' + issueToken(config);
  async function status(method: string, path: string, token?: string, body?: object, cookie?: string) {
    const headers = new Headers({ 'content-type': 'application/json' });
    if (token !== undefined) headers.set('authorization', 'Bearer ' + token);
    if (cookie) headers.set('cookie', cookie);
    return (await fetch(base + path, { method, headers, body: JSON.stringify(body) })).status;
  }

  const s = '/servers/ab1234ef';
  assert.equal(await status('GET', '/servers', read), 204);
  for (const path of [s, s + '/status', s + '/logs/active', '/servers/11223344/logs', '/system/manager-logs/active']) {
    assert.equal(await status('GET', path, read), 204, path);
  }
  assert.equal(await status('HEAD', s + '/logs/active', read), 204);
  assert.equal(await status('GET', '/servers'), 401);
  assert.equal(await status('GET', '/servers', 'unknown', undefined, admin), 401);
  assert.equal(await status('GET', '/servers?api_key=' + read), 401);
  assert.equal(await status('POST', s + '/restart', read, {}, admin), 403);
  for (const action of ['start', 'stop', 'restart']) {
    assert.equal(await status('POST', s + '/' + action, write), 204);
  }
  assert.equal(await status('PUT', '/system/manager-logs/debug', write, { mode: 'on' }), 204);
  assert.equal(await status('PATCH', s, write, { maxPlayers: 8, description: 'private-body-value' }), 204);
  assert.equal(await status('PATCH', s, write, { name: 'server', backupKeepManual: 1 }), 403);
  for (const [method, path] of [['DELETE', s], ['DELETE', s + '/saves/foo'], ['POST', s + '/rcon'],
    ['GET', '/global/factorio'], ['PUT', '/system/manager-logs/retention'], ['GET', s + '/settings'],
    ['GET', '/servers/draft'], ['GET', '/servers/draft/ab1234ef/test-create'], ['GET', '/system/api-keys'],
    ['POST', '/system/api-keys'], ['DELETE', '/system/api-keys/1'], ['GET', '/some-future-route']]) {
    assert.equal(await status(method, path, write), 403, path);
  }
  assert.equal(await status('GET', '/system/api-keys', undefined, undefined, admin), 200);
  const proxy = await fetch(base + '/system/api-keys', { headers: { authorization: 'Basic proxy-auth', cookie: admin } });
  assert.equal(proxy.status, 200);
  const stream = await fetch(base + '/system/manager-logs/stream', {
    headers: { authorization: 'Bearer ' + read }, signal: AbortSignal.timeout(5000),
  });
  assert.equal(stream.status, 200);
  assert.equal(await status('DELETE', '/system/api-keys/' + readerKey.id, undefined, undefined, admin), 204);
  await assert.rejects(stream.text(), { name: 'TypeError' });
  assert.equal(await status('GET', '/servers', read), 401);
  assert.equal(await status('GET', '/servers', write), 204);
  assert.ok(audit.some(line => line.includes('operator') && line.includes('restart') && line.includes('ab1234ef')));
  assert.ok(audit.every(line => !line.includes(write) && !line.includes('private-body-value')));
});
