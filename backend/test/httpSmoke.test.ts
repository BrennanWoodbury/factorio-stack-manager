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

test('wrong passwords are limited per address; the right one still works before the limit', async (t) => {
  const { LOGIN_ATTEMPTS } = await import('../src/routes/auth.js');
  const api = await startApi();
  t.after(() => api.close());
  const login = (password: string) => api.call('POST', '/auth/login', { password }, { auth: false });
  assert.equal((await login('wrong')).status, 401);
  assert.equal((await login('http-test')).status, 200, 'a success clears the count');
  for (let i = 0; i < LOGIN_ATTEMPTS; i++) assert.equal((await login('wrong')).status, 401);
  const blocked = await login('http-test');
  assert.equal(blocked.status, 429);
  assert.match(blocked.body.error.message, /Too many wrong passwords. Try again in 15 minutes/);
});

test('another site gets no permission to read the API with the session cookie', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  // Asked the way a page on another origin would.
  const res = await fetch(`${api.base}/servers`, { headers: { origin: 'http://elsewhere.example:3000', cookie: api.cookie } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
  assert.equal(res.headers.get('access-control-allow-credentials'), null);
});

test('a change sent with the session cookie from another page is refused; FSM\'s own page and reads are fine', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  const send = (method: string, site?: string) =>
    fetch(`${api.base}/restarts/all`, { method, headers: { cookie: api.cookie, ...(site ? { 'sec-fetch-site': site } : {}) } });
  assert.equal((await send('POST', 'same-site')).status, 403);
  assert.equal((await send('POST', 'cross-site')).status, 403);
  assert.equal((await send('POST', 'same-origin')).status, 202);
  assert.equal((await send('POST')).status, 202, 'a client that does not say, such as curl');
  assert.equal((await fetch(`${api.base}/restarts`, { headers: { cookie: api.cookie, 'sec-fetch-site': 'cross-site' } })).status, 200);
});
