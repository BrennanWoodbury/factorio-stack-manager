import assert from 'node:assert/strict';
import { once } from 'node:events';
import test, { type TestContext } from 'node:test';
import express from 'express';
import cookieParser from 'cookie-parser';
import { cookieName, issueToken, requireAuth } from '../src/middleware/auth.js';
import { requireSameOriginWrite } from '../src/middleware/browserOrigin.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { authRouter } from '../src/routes/auth.js';
import { ApiKeys } from '../src/services/apiKeys.js';

process.env.ADMIN_PASSWORD ??= 'browser-origin-test';
const { config } = await import('../src/config.js');
const { buildContext } = await import('../src/context.js');
const { serversRouter } = await import('../src/routes/servers.js');

async function dashboard(t: TestContext) {
  const ctx = buildContext({ ...config, dbPath: ':memory:' });
  t.after(() => ctx.db.close());
  const keys = new ApiKeys(ctx.db);
  const app = express();
  app.use('/api', requireSameOriginWrite);
  app.use(cookieParser(), express.json());
  app.use('/api/auth', authRouter(ctx));
  app.use('/api', requireAuth(config, keys));
  app.use('/api/servers', serversRouter(ctx));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return { server, ctx, keys, origin: 'http://127.0.0.1:' + address.port, cookie: cookieName + '=' + issueToken(config) };
}

test('same-origin checks cover login, logout and multipart writes before parsing', async t => {
  const { origin, cookie } = await dashboard(t);
  const login = (headers: Record<string, string>) => fetch(origin + '/api/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ password: config.adminPassword }),
  });

  // Direct HTTP, proxy-terminated HTTPS with browser metadata, and an explicit CLI request.
  for (const headers of [
    { origin }, { origin: 'https://dashboard.example', 'sec-fetch-site': 'same-origin' }, { 'x-fsm-request': '1' },
  ] as Record<string, string>[]) {
    const response = await login(headers);
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('set-cookie')?.includes(cookieName));
  }
  for (const headers of [
    {}, { origin: 'null' }, { origin: origin.replace('http:', 'https:') },
    { origin: 'https://other.example', 'x-forwarded-host': 'other.example', 'x-forwarded-proto': 'https' },
    { origin: 'https://other.example', 'x-fsm-request': '1' },
    { origin, 'sec-fetch-site': 'same-site' }, { origin, 'sec-fetch-site': 'cross-site' },
  ] as Record<string, string>[]) {
    const response = await login(headers);
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('set-cookie'), null);
  }

  const untrusted = { origin: 'https://other.example', cookie };
  const logout = await fetch(origin + '/api/auth/logout', { method: 'POST', headers: untrusted });
  assert.equal(logout.status, 403);
  assert.equal(logout.headers.get('set-cookie'), null);
  const form = new FormData();
  form.append('name', 'world');
  const upload = await fetch(origin + '/api/servers/draft/00000001/save', {
    method: 'POST', headers: untrusted, body: form,
  });
  assert.equal(upload.status, 403);
  const read = await fetch(origin + '/api/auth/me', { headers: untrusted });
  assert.equal(read.status, 200);
  assert.equal(read.headers.get('access-control-allow-origin'), null);
  const preflight = await fetch(origin + '/api/auth/logout', {
    method: 'OPTIONS', headers: { ...untrusted, 'access-control-request-method': 'POST' },
  });
  assert.equal(preflight.headers.get('access-control-allow-origin'), null);
});

test('only an admitted session POST runs a draft probe and optional finalization', async t => {
  const { server, origin, cookie, ctx, keys } = await dashboard(t);
  const id = '00000001';
  ctx.db.exec(`
    INSERT INTO servers (id, name, subdomain, game_port, rcon_port, rcon_password, lifecycle)
      VALUES ('00000001', 'Factory', 'factory', 0, 0, 'pw', 'draft')
  `);
  const probe = t.mock.method(ctx.manager, 'probeDraft', async () => ({ ok: true, errors: [] }));
  const finalize = t.mock.method(ctx.manager, 'finalize', async () => ctx.manager.getDraft(id));
  const url = origin + '/api/servers/draft/' + id + '/test-create';
  for (const method of ['GET', 'HEAD']) {
    assert.equal((await fetch(url, { method, headers: { cookie } })).status, 404);
  }
  const { token } = keys.create('operator', 'write');
  const denied = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer ' + token, cookie } });
  assert.equal(denied.status, 403);
  assert.match((await denied.json()).error.message, /API key/);
  assert.equal(probe.mock.callCount(), 0);
  for (const create of [0, 1]) {
    const response = await fetch(url + '?create=' + create, { method: 'POST', headers: { cookie, origin } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/event-stream');
    const progress = await response.text();
    assert.match(progress, /event: status/);
    assert.match(progress, create ? /event: done/ : /event: passed/);
    assert.equal(finalize.mock.callCount(), create);
  }
  assert.equal(probe.mock.callCount(), 2);

  // Closing the wizard while its probe is running must not finalize the draft.
  let finishProbe!: () => void;
  const gate = new Promise<void>(resolve => { finishProbe = resolve; });
  probe.mock.mockImplementation(async () => { await gate; return { ok: true, errors: [] }; });
  const closed = once(server, 'request').then(([, res]) => once(res, 'close'));
  const controller = new AbortController();
  await fetch(url, { method: 'POST', headers: { cookie, origin }, signal: controller.signal });
  controller.abort();
  await closed;
  finishProbe();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finalize.mock.callCount(), 1);
});
