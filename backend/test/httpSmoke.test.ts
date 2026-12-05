import test from 'node:test';
import assert from 'node:assert/strict';
import { startApi } from './http.js';

test('the API needs a login, and every list page answers on a fresh install', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  assert.equal((await api.call('GET', '/servers', undefined, { auth: false })).status, 401);
  for (const url of ['/servers', '/modpacks', '/mapgen-templates', '/global/defaults', '/global/advanced', '/global/factorio', '/global/dns', '/restarts', '/system/api-keys']) {
    const r = await api.call('GET', url);
    assert.equal(r.status, 200, `${url}: ${JSON.stringify(r.body)}`);
  }
  const unknown = await api.call('GET', '/no/such/route');
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error.code, 'NOT_FOUND');
});
