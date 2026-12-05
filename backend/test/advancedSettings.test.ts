import test from 'node:test';
import assert from 'node:assert/strict';
import { kvSet, openDb } from '../src/db/index.js';
import { ADVANCED_DEFAULTS, advanced, setAdvanced } from '../src/services/advancedSettings.js';
import { inWords } from '../src/jobs/restarts.js';

test('advanced settings start at their defaults and keep only valid values', () => {
  const db = openDb(':memory:');
  assert.deepEqual(advanced(db), ADVANCED_DEFAULTS);
  assert.equal(advanced(db).restartCountdownMinutes, 5);
  setAdvanced(db, { restartDelayMinutes: 60, restartCountdownMinutes: 2 });
  assert.equal(advanced(db).restartDelayMinutes, 60);
  assert.equal(advanced(db).restartCountdownMinutes, 2);
  assert.equal(advanced(db).testRunMinutes, 10, 'the rest keep their values');
  assert.throws(() => setAdvanced(db, { restartDelayMinutes: 0 }), /from 1 to 240/);
  assert.throws(() => setAdvanced(db, { previewsAtOnce: 2.5 }), /whole number/);
  assert.throws(() => setAdvanced(db, { nope: 3 }), /Unknown setting/);
  assert.equal(advanced(db).restartDelayMinutes, 60, 'a refused save changes nothing');
  // A value out of range in the database, as from a hand edit, falls back to its default.
  kvSet(db, 'advanced_settings_json', JSON.stringify({ previewsAtOnce: 99, modDownloadAttempts: 4 }));
  assert.equal(advanced(db).previewsAtOnce, 3);
  assert.equal(advanced(db).modDownloadAttempts, 4);
  db.close();
});

test('automatic world previews are a switch: on by default, 0 or 1 only', () => {
  const db = openDb(':memory:');
  assert.equal(advanced(db).autoPreviews, 1);
  setAdvanced(db, { autoPreviews: 0 });
  assert.equal(advanced(db).autoPreviews, 0);
  assert.throws(() => setAdvanced(db, { autoPreviews: 2 }), /from 0 to 1/);
  db.close();
});

test('countdown times read naturally', () => {
  assert.equal(inWords(300), '5 minutes');
  assert.equal(inWords(60), '1 minute');
  assert.equal(inWords(10), '10 seconds');
  assert.equal(inWords(120), '2 minutes');
});

test('job schedules are cron, checked on save, and made from the old intervals until saved', () => {
  const db = openDb(':memory:');
  assert.equal(advanced(db).updateCheckSchedule, '*/30 * * * *');
  assert.equal(advanced(db).playTimeSchedule, '*/10 * * * *');
  // Saved by an older version as intervals.
  kvSet(db, 'advanced_settings_json', JSON.stringify({ updateCheckMinutes: 60, playTimeMinutes: 5 }));
  assert.equal(advanced(db).updateCheckSchedule, '0 * * * *');
  assert.equal(advanced(db).templateUpdateSchedule, '0 * * * *');
  assert.equal(advanced(db).playTimeSchedule, '*/5 * * * *');
  setAdvanced(db, { updateCheckSchedule: ' 0 4 * * * ' });
  assert.equal(advanced(db).updateCheckSchedule, '0 4 * * *');
  assert.equal(advanced(db).templateUpdateSchedule, '0 * * * *', 'each job has its own');
  assert.throws(() => setAdvanced(db, { playTimeSchedule: 'every so often' }), /playTimeSchedule/);
  const stored = JSON.parse(db.prepare<{ value: string }>("SELECT value FROM kv WHERE key = 'advanced_settings_json'").get()!.value);
  assert.equal(stored.updateCheckMinutes, 60, 'the old interval stays, for a rollback');
  db.close();
});
