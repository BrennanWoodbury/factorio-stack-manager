import test from 'node:test';
import assert from 'node:assert/strict';
import { kvSet, openDb } from '../src/db/index.js';
import { advanced, advancedDefaults, advancedLimits, setAdvanced, useAdvancedSettingsDb } from '../src/services/advancedSettings.js';
import { inWords } from '../src/jobs/restarts.js';
import { say } from '../src/lib/i18n.js';

test('advanced settings start at their defaults and keep only valid values', () => {
  const db = openDb(':memory:');
  assert.deepEqual(advanced(db), advancedDefaults());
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

test('automatic world previews are a switch: on by default, 0 or 1 only', t => {
  const db = openDb(':memory:');
  useAdvancedSettingsDb(undefined, 'x64');
  t.after(() => useAdvancedSettingsDb(undefined));
  assert.equal(advanced(db).autoPreviews, 1);
  setAdvanced(db, { autoPreviews: 0 });
  assert.equal(advanced(db).autoPreviews, 0);
  assert.throws(() => setAdvanced(db, { autoPreviews: 2 }), /from 0 to 1/);
  db.close();
});

test('automatic world previews are off by default on arm64, and a choice someone made is kept on either', t => {
  const db = openDb(':memory:');
  t.after(() => {
    useAdvancedSettingsDb(undefined);
    db.close();
  });
  useAdvancedSettingsDb(undefined, 'arm64');
  assert.equal(advanced(db).autoPreviews, 0);
  assert.deepEqual(advancedLimits().autoPreviews, { default: 0, min: 0, max: 1 });
  setAdvanced(db, { previewsAtOnce: 1 });
  useAdvancedSettingsDb(undefined, 'x64');
  assert.equal(advanced(db).autoPreviews, 1, 'saving another setting is not a choice about this one');
  assert.equal(advancedLimits().autoPreviews.default, 1);
  setAdvanced(db, { autoPreviews: 1 });
  useAdvancedSettingsDb(undefined, 'arm64');
  assert.equal(advanced(db).autoPreviews, 1, 'turned on by hand');
  setAdvanced(db, { autoPreviews: 0 });
  useAdvancedSettingsDb(undefined, 'x64');
  assert.equal(advanced(db).autoPreviews, 0, 'turned off by hand');
});

test('countdown times read naturally', () => {
  assert.equal(say(inWords(300)), '5 minutes');
  assert.equal(say(inWords(60)), '1 minute');
  assert.equal(say(inWords(10)), '10 seconds');
  assert.equal(say(inWords(120)), '2 minutes');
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

process.env.ADMIN_PASSWORD ??= 'test-only';
const { getGlobalAdvancedSettings, setGlobalAdvancedSettings } = await import('../src/services/globalDefaults.js');

test('saving individual settings preserves other overrides and supports resetting a field', t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const original = getGlobalAdvancedSettings(db);
  setGlobalAdvancedSettings(db, { autosave_slots: 7, auto_pause: false });
  setGlobalAdvancedSettings(db, { autosave_interval: 17 }, ['autosave_interval']);
  assert.deepEqual(getGlobalAdvancedSettings(db), {
    ...original, autosave_slots: 7, auto_pause: false, autosave_interval: 17,
  });
  setGlobalAdvancedSettings(db, {}, ['autosave_slots']);
  assert.deepEqual(getGlobalAdvancedSettings(db), { ...original, auto_pause: false, autosave_interval: 17 });
});

test('resetting server autosave slots leaves unrelated nested overrides sparse', async t => {
  const { ServersRepo } = await import('../src/db/serversRepo.js');
  const { ServerManager } = await import('../src/services/serverManager.js');
  const db = openDb(':memory:');
  t.after(() => db.close());
  db.exec("INSERT INTO servers(id, name, subdomain, game_port, rcon_port, rcon_password, auto_restart) VALUES ('s', 'Server', 'server', 1, 2, 'test', 0)");
  const repo = new ServersRepo(db);
  const unused = undefined as never;
  const manager = new ServerManager(db, repo, unused, unused, unused, unused, unused, unused, unused);
  await manager.updateSettings('s', { autosave_slots: 7, visibility: { lan: false } });
  await manager.updateSettings('s', { autosave_interval: 15 }, ['autosave_slots', 'autosave_interval']);
  setGlobalAdvancedSettings(db, { autosave_slots: 9, visibility: { public: false } });
  const { settings, overridden } = manager.getSettings('s');
  assert.equal(settings.autosave_slots, 9);
  assert.equal(settings.autosave_interval, 15);
  assert.deepEqual(settings.visibility, { lan: false, public: false });
  assert.deepEqual(overridden.sort(), ['autosave_interval', 'visibility']);
});
