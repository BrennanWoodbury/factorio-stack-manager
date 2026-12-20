import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { addServerHistory, serverEvents } from '../src/db/history.js';
import { joined, msg, say, setLanguage, t } from '../src/lib/i18n.js';

test('messages fill in their values and pick the plural form by count', () => {
  assert.equal(t('saves.errors.exists', { name: 'base' }), 'A save named "base" already exists.');
  assert.equal(t('counts.autosaves', { count: 1 }), '1 autosave');
  assert.equal(t('counts.autosaves', { count: 3 }), '3 autosaves');
});

test('a value can be a message of its own, worded with it; a list is joined by its message', () => {
  assert.equal(say(msg('history.restored', { what: msg('saves.label.autosave', { serial: 4 }) })), 'Restored autosave #4.');
  const reasons = joined([msg('servers.reasons.settings'), msg('servers.reasons.mods')], 'history.reasons_join');
  assert.equal(say(msg('history.restarted_because', { reasons })), 'Restarted: Settings changed; Mods changed.');
  assert.equal(say(msg('restarts.restarted', { why: msg('common.nothing') })), 'Restarted.', 'an empty value leaves no stray space');
});

test('a language FSM has no file for speaks English', () => {
  setLanguage('xx');
  assert.equal(t('history.stopped'), 'Stopped.');
  setLanguage('en');
});

test('History keeps a line as its key and values, and a line from before keys as written', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO servers(id, name, subdomain, game_port, rcon_port, rcon_password) VALUES ('s1', 'N', 'n', 1, 2, 'pw')").run();
  addServerHistory(db, 's1', 'save', msg('history.saved_world', { name: 'kept' }));
  db.prepare("INSERT INTO server_events (server_id, at, kind, message, actor) VALUES ('s1', '2026-01-01T00:00:00Z', 'start', 'Started, the old way.', 'FSM')").run();
  const row = db.prepare<{ message_key: string; message_params: string }>("SELECT message_key, message_params FROM server_events WHERE kind = 'save'").get()!;
  assert.deepEqual({ ...row }, { message_key: 'history.saved_world', message_params: '{"name":"kept"}' });
  assert.deepEqual(serverEvents(db, 's1').map((e) => e.message), ['Saved the world as kept.', 'Started, the old way.']);
  db.close();
});

test('a History line naming something this build no longer has a word for reads as written', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO servers(id, name, subdomain, game_port, rcon_port, rcon_password) VALUES ('s1', 'N', 'n', 1, 2, 'pw')").run();
  db.prepare(`INSERT INTO server_events (server_id, at, kind, message, actor, message_key, message_params)
    VALUES ('s1', '2026-01-01T00:00:00Z', 'restore', 'Restored backup b1.', 'Admin', 'history.restored', ?)`)
    .run(JSON.stringify({ what: msg('saves.label.gone_since', { name: 'b1' }) }));
  assert.deepEqual(serverEvents(db, 's1').map((e) => e.message), ['Restored backup b1.']);
  db.close();
});

test('Browser default answers each request in the best language its browser asks for, and English without one', async () => {
  const { bestLanguage, speakFor, language } = await import('../src/lib/i18n.js');
  assert.equal(bestLanguage('de-DE,de;q=0.9,en;q=0.8'), 'en', 'German isn\'t here yet, so the next choice');
  assert.equal(bestLanguage('en-GB'), 'en');
  assert.equal(bestLanguage('fr'), undefined);
  setLanguage('auto');
  assert.equal(speakFor('en-US', () => language()), 'en');
  assert.equal(language(), 'en', 'outside a request: English');
  setLanguage('en');
});
