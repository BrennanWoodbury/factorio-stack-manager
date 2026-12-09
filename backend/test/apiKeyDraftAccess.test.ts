import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import cookieParser from 'cookie-parser';
import { cookieName, issueToken, requireAuth } from '../src/middleware/auth.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { ApiKeys } from '../src/services/apiKeys.js';

process.env.ADMIN_PASSWORD ??= 'api-key-draft-test';
process.env.JWT_SECRET = 'api-key-draft-test-signing-key';
const { config } = await import('../src/config.js');
const { buildContext } = await import('../src/context.js');
const { serversRouter } = await import('../src/routes/servers.js');

test('API keys can address active servers and cannot read or edit a draft by its server ID', async (t) => {
  const ctx = buildContext({ ...config, dbPath: ':memory:' });
  t.after(() => ctx.db.close());
  ctx.db.exec(`
    INSERT INTO servers (id, name, subdomain, game_port, rcon_port, rcon_password, lifecycle) VALUES
      ('00000001', 'Factory', 'factory', 34197, 27015, 'pw', 'active'),
      ('00000002', 'Wizard', 'draft', 0, 0, 'pw', 'draft')
  `);
  const keys = new ApiKeys(ctx.db);
  const { token } = keys.create('Operations', 'write');
  const app = express();
  app.use(cookieParser(), express.json());
  app.use('/api', requireAuth(config, keys));
  app.use('/api/servers', serversRouter(ctx));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = 'http://127.0.0.1:' + address.port + '/api/servers';
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };

  const listing = await fetch(url, { headers });
  assert.deepEqual((await listing.json()).servers.map((s: { id: string }) => s.id), ['00000001']);
  const active = await fetch(url + '/00000001', { headers });
  assert.equal((await active.json()).server.name, 'Factory');
  const draft = await fetch(url + '/00000002', { headers });
  assert.equal(draft.status, 404);
  const missing = await fetch(url + '/00000003', { headers });
  assert.equal(missing.status, 404);
  assert.deepEqual(await draft.json(), await missing.json());
  const update = await fetch(url + '/00000002', {
    method: 'PATCH', headers, body: JSON.stringify({ name: 'Changed' }),
  });
  assert.equal(update.status, 404);
  const browser = await fetch(url + '/draft/00000002', {
    headers: { cookie: cookieName + '=' + issueToken(config) },
  });
  assert.equal((await browser.json()).draft.name, 'Wizard');
});
