import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db/index.js';
import { ApiKeys } from '../src/services/apiKeys.js';

test('API keys store only the digest and authenticate across restarts until revoked', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fsm-api-keys-'));
  const filename = path.join(dir, 'manager.db');
  let db = openDb(filename);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let keys = new ApiKeys(db);
  const reader = keys.create('Reader', 'read');
  const writer = keys.create('Writer', 'write');
  assert.notEqual(reader.token, writer.token);
  assert.match(reader.token, /^fsm_[A-Za-z0-9_-]{43}$/);
  const digest = createHash('sha256').update(reader.token).digest('hex');
  const record = db.prepare<{ token_hash: string }>('SELECT * FROM api_keys WHERE id = ?').get(reader.key.id)!;
  assert.equal(record.token_hash, digest);
  assert.ok(!JSON.stringify(record).includes(reader.token));

  db.close();
  db = openDb(filename);
  keys = new ApiKeys(db);
  assert.deepEqual({ ...keys.authenticate(reader.token) }, reader.key);
  assert.equal(keys.authenticate(digest), null);
  assert.equal(keys.authenticate(reader.key.id), null);
  keys.revoke(reader.key.id);
  assert.equal(keys.authenticate(reader.token), null);
  assert.deepEqual({ ...keys.authenticate(writer.token) }, writer.key);
});

test('revoking a key notifies its active listeners and respects unsubscribe', (t) => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const keys = new ApiKeys(db);
  const first = keys.create('First', 'read');
  const second = keys.create('Second', 'read');
  const notified: string[] = [];
  keys.onRevoke(first.key.id, () => notified.push('first'));
  const unsubscribe = keys.onRevoke(first.key.id, () => notified.push('closed'));
  keys.onRevoke(first.key.id, () => notified.push('also first'));
  keys.onRevoke(second.key.id, () => notified.push('second'));
  unsubscribe();
  keys.revoke(first.key.id);
  assert.deepEqual(notified, ['first', 'also first']);
  keys.revoke(second.key.id);
  assert.deepEqual(notified, ['first', 'also first', 'second']);
});
