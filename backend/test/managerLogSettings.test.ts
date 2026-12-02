import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { ManagerLogSettings } from '../src/services/managerLogSettings.js';

test('debug defaults off, expires while idle, and permits replacing a timer', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const db = openDb(':memory:');
  const applied: boolean[] = [];
  const settings = new ManagerLogSettings(db, (enabled) => applied.push(enabled));
  t.after(() => { settings.close(); db.close(); });
  assert.deepEqual(settings.debug, { mode: 'off', expiresAt: null });
  assert.deepEqual(settings.retention, { days: 7, maxMB: 10, archives: 3 });
  assert.deepEqual(applied, [false]);
  settings.setDebug({ mode: 'timed', duration: 1, unit: 'minutes' });
  assert.deepEqual(settings.debug, { mode: 'timed', expiresAt: 61000 });
  t.mock.timers.tick(60000);
  assert.deepEqual(settings.debug, { mode: 'off', expiresAt: null });
  assert.equal(applied.at(-1), false);
  settings.setDebug({ mode: 'timed', duration: 1, unit: 'hours' });
  settings.setDebug({ mode: 'on' });
  t.mock.timers.tick(3600000);
  assert.deepEqual(settings.debug, { mode: 'on', expiresAt: null });
  assert.equal(applied.at(-1), true);
});

test('a wall-clock jump past expiry immediately stops capture and updates status', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const { attachManagerLog, getLogger, setManagerDebug } = await import('../src/lib/logger.js');
  const db = openDb(':memory:');
  const settings = new ManagerLogSettings(db, setManagerDebug);
  const captured: string[] = [];
  const detach = attachManagerLog(line => captured.push(line));
  t.after(() => { detach(); settings.close(); setManagerDebug(false); db.close(); });
  const log = getLogger('manager');
  settings.setDebug({ mode: 'timed', duration: 6, unit: 'hours' });
  log.debug('before suspend');
  // Simulate waking after the absolute deadline, with no timer callbacks run.
  t.mock.timers.setTime(1000 + 7 * 3_600_000);
  log.debug('after resume');
  assert.equal(captured.length, 1);
  assert.match(captured[0], /before suspend/);
  assert.deepEqual(settings.debug, { mode: 'off', expiresAt: null });

  settings.setDebug({ mode: 'timed', duration: 1, unit: 'hours' });
  t.mock.timers.setTime(1000 + 9 * 3_600_000);
  assert.deepEqual(settings.debug, { mode: 'off', expiresAt: null });
});

test('retains large limits and the original deadline through restart', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000000 });
  const db = openDb(':memory:');
  let settings = new ManagerLogSettings(db, () => {});
  t.after(() => { settings.close(); db.close(); });
  const retention = { days: 365, maxMB: 1000000, archives: 90 };
  settings.setRetention(retention);
  settings.setDebug({ mode: 'timed', duration: 31, unit: 'days' });
  const expected = { mode: 'timed', expiresAt: 1000000 + 31 * 86400000 };
  settings.close();
  t.mock.timers.tick(25 * 86400000);
  settings = new ManagerLogSettings(db, () => {});
  assert.deepEqual(settings.debug, expected);
  assert.deepEqual(settings.retention, retention);
  settings.close();
  t.mock.timers.tick(7 * 86400000);
  settings = new ManagerLogSettings(db, () => {});
  assert.deepEqual(settings.debug, { mode: 'off', expiresAt: null });
  settings.setRetention({ ...retention, archives: 0 });
  assert.equal(settings.retention.archives, 0);
});

test('invalid settings preserve the active policy', () => {
  const db = openDb(':memory:');
  const settings = new ManagerLogSettings(db, () => {});
  try {
    for (const patch of [{ days: 0 }, { archives: -1 }, { maxMB: 1.5 }, { days: '7' }]) {
      assert.throws(() => settings.setRetention({ ...settings.retention, ...patch }));
    }
    for (const input of [
      { mode: 'timed', duration: 0, unit: 'hours' },
      { mode: 'timed', duration: 10, unit: 'weeks' },
      { mode: 'timed', duration: Number.MAX_SAFE_INTEGER, unit: 'days' },
      { mode: 'maybe' },
    ]) assert.throws(() => settings.setDebug(input));
    assert.deepEqual(settings.retention, { days: 7, maxMB: 10, archives: 3 });
    assert.deepEqual(settings.debug, { mode: 'off', expiresAt: null });
  } finally { settings.close(); db.close(); }
});
