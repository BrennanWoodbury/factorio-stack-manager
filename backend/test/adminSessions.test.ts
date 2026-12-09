import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import express from 'express';
import cookieParser from 'cookie-parser';
import type { AppContext } from '../src/context.js';
import { authRouter } from '../src/routes/auth.js';
import { LoginAttempts } from '../src/services/loginAttempts.js';
import { sessionSigningKey, validateCredential } from '../src/services/sessionKey.js';

test('concurrent startups share one private signing seed and password rotation revokes old sessions', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fsm-session-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Separate processes exercise atomic publication, including the first start.
  const code = `
    import { sessionSigningKey } from './src/services/sessionKey.ts';
    import { createHash } from 'node:crypto';
    const key = sessionSigningKey(process.argv[1], 'fixture-password');
    console.log(createHash('sha256').update(key).digest('hex'));`;
  const run = () => promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code, dir], {
    cwd: new URL('../', import.meta.url),
  });
  const runs = await Promise.all([run(), run(), run()]);
  assert.equal(new Set(runs.map(result => result.stdout)).size, 1);
  const seedFile = path.join(dir, 'session.key');
  assert.deepEqual(readdirSync(dir), ['session.key']);
  assert.equal(statSync(seedFile).mode & 0o777, 0o600);
  assert.equal(readFileSync(seedFile).length, 32);
  const key = sessionSigningKey(dir, 'fixture-password');
  assert.equal(sessionSigningKey(dir, 'fixture-password'), key);
  assert.notEqual(sessionSigningKey(dir, 'rotated-password'), key);
  const other = path.join(dir, 'other-install');
  assert.notEqual(sessionSigningKey(other, 'fixture-password'), key);

  chmodSync(seedFile, 0o644);
  assert.throws(() => sessionSigningKey(dir, 'fixture-password'), /private 32-byte/);
  chmodSync(seedFile, 0o600);
  writeFileSync(seedFile, 'truncated');
  assert.throws(() => sessionSigningKey(dir, 'fixture-password'), /private 32-byte/);
  assert.equal(readFileSync(seedFile, 'utf8'), 'truncated');
});

test('explicit signing keys remain compatible and published defaults are rejected', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fsm-explicit-key-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(sessionSigningKey(dir, 'fixture-password', 'operator-selected-key'), 'operator-selected-key');
  assert.deepEqual(readdirSync(dir), []);
  for (const value of ['', '  ', 'dev', 'change-me', 'change-this-password']) {
    assert.throws(() => validateCredential('ADMIN_PASSWORD', value), /ADMIN_PASSWORD/);
  }
  assert.throws(() => sessionSigningKey(dir, 'fixture-password', 'dev-secret-change-me'), /JWT_SECRET/);
});

test('failed login windows isolate peers, expire, and clear on success', () => {
  const attempts = new LoginAttempts();
  for (let i = 0; i < 5; i++) attempts.failed('peer-one', 1000 + i);
  assert.equal(attempts.retryAfter('peer-one', 1005), 60);
  assert.equal(attempts.retryAfter('peer-two', 1005), 0);
  assert.equal(attempts.retryAfter('peer-one', 60_500), 1);
  assert.equal(attempts.retryAfter('peer-one', 61_000), 0);
  for (let i = 0; i < 4; i++) attempts.failed('peer-one', 61_000);
  attempts.succeeded('peer-one');
  attempts.failed('peer-one', 61_001);
  assert.equal(attempts.retryAfter('peer-one', 61_001), 0);
});

test('login limits failed attempts by connection peer and accepts a normal session cookie', async t => {
  const app = express();
  app.use(express.json(), cookieParser());
  app.use('/auth', authRouter({ config: { adminPassword: 'fixture-password', jwtSecret: 'session-fixture', appVersion: 'test' } } as AppContext));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port + '/auth';
  const login = (password: string, forwarded: string) => fetch(url + '/login', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': forwarded },
    body: JSON.stringify({ password }),
  });
  const success = await login('fixture-password', '192.0.2.1');
  assert.equal(success.status, 200);
  const cookie = success.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie);
  assert.equal((await fetch(url + '/me', { headers: { cookie } })).status, 200);
  for (let i = 0; i < 5; i++) {
    assert.equal((await login('incorrect', '192.0.2.' + (i + 1))).status, 401);
  }
  const throttled = await login('fixture-password', '192.0.2.6');
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.headers.get('retry-after')) > 0);
});
