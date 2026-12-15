import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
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
