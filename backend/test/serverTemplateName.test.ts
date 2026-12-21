import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import cookieParser from 'cookie-parser';
import { cookieName, issueToken, requireAuth } from '../src/middleware/auth.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { ApiKeys } from '../src/services/apiKeys.js';

process.env.ADMIN_PASSWORD ??= 'server-template-name-test';
const { config } = await import('../src/config.js');
const { buildContext } = await import('../src/context.js');
const { serversRouter } = await import('../src/routes/servers.js');

test('a server says which Server Template it is tied to', async (t) => {
  const ctx = buildContext({ ...config, dbPath: ':memory:' });
  t.after(() => ctx.db.close());
  ctx.db.exec(`
    INSERT INTO modpacks (id, name) VALUES ('pack0001', 'Spectrum Vanilla');
    INSERT INTO servers (id, name, subdomain, game_port, rcon_port, rcon_password, lifecycle, applied_modpack_id) VALUES
      ('00000001', 'Factory', 'factory', 34197, 27015, 'pw', 'active', 'pack0001'),
      ('00000002', 'Loose', 'loose', 34198, 27016, 'pw', 'active', NULL)
  `);
  const app = express();
  app.use(cookieParser(), express.json());
  app.use('/api', requireAuth(config, new ApiKeys(ctx.db)));
  app.use('/api/servers', serversRouter(ctx));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const headers = { cookie: cookieName + '=' + issueToken(config) };
  const res = await fetch('http://127.0.0.1:' + address.port + '/api/servers', { headers });
  const servers = (await res.json()).servers;
  const names = servers.map((s: { id: string; templateName: string | null }) => [s.id, s.templateName]);
  assert.deepEqual(names, [['00000001', 'Spectrum Vanilla'], ['00000002', null]]);
  assert.ok(servers[0].folder.endsWith('/servers/00000001'), 'its folder on the host is named after its id');
});
