import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { getFactorioAccount, setFactorioAccount, testFactorioAccount } from '../src/services/factorioAccount.js';

test('probes the form username and effective token without saving or exposing either', async (t) => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const saved = { username: 'saved-user', token: 'saved-token' };
  setFactorioAccount(db, saved);
  for (const token of [undefined, '', '  ', ' new+&token ']) {
    let url: URL | undefined;
    const result = await testFactorioAccount(db, { username: ' new user ', token }, async input => {
      url = new URL(String(input));
      return Response.json([]);
    });
    assert.equal(url?.origin, 'https://mods.factorio.com');
    assert.equal(url.pathname, '/api/bookmarks');
    assert.equal(url.searchParams.get('username'), 'new user');
    assert.equal(url.searchParams.get('token'), token?.trim() || saved.token);
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(getFactorioAccount(db), saved);
  }
});

test('requires a username and effective token before contacting the portal', async (t) => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const unused = async () => assert.fail('unexpected request');
  assert.deepEqual(await testFactorioAccount(db, { username: 'name' }, unused),
    { ok: false, error: 'Enter a Factorio.com token.' });
  setFactorioAccount(db, { username: 'stored', token: 'stored-token' });
  assert.deepEqual(await testFactorioAccount(db, { username: ' ' }, unused),
    { ok: false, error: 'Enter a Factorio.com username.' });
});

test('distinguishes rejected credentials from portal errors without returning upstream details', async (t) => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const candidate = { username: 'test', token: 'private-token' };
  const cases: [() => Promise<Response>, string][] = [
    ...[401, 403].map((status): [() => Promise<Response>, string] => [
      async () => new Response(candidate.token, { status }), 'Factorio.com rejected the username or token.',
    ]),
    [async () => { throw new TypeError(candidate.token); }, 'Couldn’t reach the Factorio mod portal. Try again later.'],
    [async () => { throw new DOMException(candidate.token, 'TimeoutError'); }, 'Couldn’t reach the Factorio mod portal. Try again later.'],
    [async () => new Response(null, { status: 503 }), 'The Factorio mod portal is unavailable. Try again later.'],
    [async () => new Response(null, { status: 429 }), 'Too many portal requests. Try again later.'],
    [async () => new Response('<html>login</html>'), 'Unexpected response from the Factorio mod portal.'],
    [async () => Response.json({ error: candidate.token }), 'Unexpected response from the Factorio mod portal.'],
  ];
  for (const [fetchImpl, error] of cases) {
    assert.deepEqual(await testFactorioAccount(db, candidate, fetchImpl), { ok: false, error });
  }
  assert.deepEqual(getFactorioAccount(db), { username: '', token: '' });
});
