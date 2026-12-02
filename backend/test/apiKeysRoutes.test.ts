import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { openDb } from '../src/db/index.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { apiKeysRouter } from '../src/routes/apiKeys.js';
import { ApiKeys } from '../src/services/apiKeys.js';

test('key management validates access and returns the secret only when creating a key', async (t) => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const keys = new ApiKeys(db);
  const app = express();
  app.use('/api/system/api-keys', express.json(), apiKeysRouter(keys), errorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = 'http://127.0.0.1:' + address.port + '/api/system/api-keys';
  const create = (body: object) => fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });

  for (const body of [
    { name: ' ', access: 'read' }, { name: 'x'.repeat(101), access: 'read' },
    { name: 'Agent' }, { name: 'Agent', access: 'admin' }, { access: 'write' },
  ]) {
    const response = await create(body);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'VALIDATION');
  }
  const created = await create({ name: ' Reader ', access: 'read' });
  assert.equal(created.status, 201);
  assert.match(created.headers.get('cache-control') ?? '', /no-store/);
  const { key, token } = await created.json();
  assert.equal(typeof token, 'string');
  assert.equal(typeof key.id, 'string');
  assert.ok(Number.isFinite(Date.parse(key.createdAt)));
  const metadata = { id: key.id, name: 'Reader', access: 'read', createdAt: key.createdAt };
  assert.deepEqual(key, metadata);
  assert.deepEqual({ ...keys.authenticate(token) }, metadata);
  const listing = await fetch(url);
  assert.equal(listing.status, 200);
  assert.match(listing.headers.get('cache-control') ?? '', /no-store/);
  assert.deepEqual(await listing.json(), { keys: [metadata] });

  assert.equal((await fetch(url + '/' + key.id, { method: 'DELETE' })).status, 204);
  assert.equal(keys.authenticate(token), null);
  assert.deepEqual(await (await fetch(url)).json(), { keys: [] });
  assert.equal((await fetch(url + '/' + key.id, { method: 'DELETE' })).status, 404);
});
