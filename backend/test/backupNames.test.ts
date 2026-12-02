import test from 'node:test';
import assert from 'node:assert/strict';

process.env.ADMIN_PASSWORD ??= 'test-only';
const { parseBackupName } = await import('../src/services/serverFiles.js');

test('only a scheduled archive suffix qualifies a file for automatic pruning', () => {
  const source = 'factory__auto-before-expansion';
  const stamp = '2026-12-01T15-05-00-123Z';
  assert.deepEqual(parseBackupName(source + '__manual-' + stamp), { source, kind: 'manual' });
  assert.deepEqual(parseBackupName(source + '__' + stamp), { source, kind: 'manual' });
  assert.deepEqual(parseBackupName(source + '__auto-' + stamp), { source, kind: 'auto' });
  assert.deepEqual(parseBackupName(source + '__auto-' + stamp + '-1'), { source, kind: 'auto' });
  assert.deepEqual(parseBackupName(source), { source, kind: 'manual' });
});
