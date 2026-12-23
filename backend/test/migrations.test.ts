import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DB, openDb } from '../src/db/index.js';
import { SCHEMA_SQL } from '../src/db/schema.js';
import {
  runMigrations,
  schemaVersion,
  LATEST_SCHEMA_VERSION,
  SchemaTooNewError, INTERRUPTED_IMAGE_UPDATE } from '../src/db/migrations.js';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ftm-mig-'));
}

test('a fresh database ends up at the latest schema version', () => {
  const dir = tmpDir();
  try {
    const db = openDb(path.join(dir, 'manager.db'));
    assert.equal(schemaVersion(db), LATEST_SCHEMA_VERSION);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a newer database with an unreadable change is refused', () => {
  const db = new DB(':memory:');
  db.exec(SCHEMA_SQL);
  db.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION + 5}`);
  // A future release recorded that it made a one-way change.
  db.prepare('INSERT INTO kv (key, value) VALUES (?, ?)').run(
    'schema_min_compatible',
    String(LATEST_SCHEMA_VERSION + 3),
  );
  assert.throws(
    () => runMigrations(db),
    (err: unknown) => {
      assert.ok(err instanceof SchemaTooNewError);
      // The message has to tell an operator what to actually do about it.
      assert.match(err.message, new RegExp(`v${LATEST_SCHEMA_VERSION + 5}`));
      assert.match(err.message, /Roll forward/i);
      assert.match(err.message, /db-backups/);
      return true;
    },
  );
  db.close();
});

test('a newer database whose changes are all additive still opens', () => {
  const db = new DB(':memory:');
  db.exec(SCHEMA_SQL);
  runMigrations(db); // records a floor at the current build
  db.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION + 4}`);
  // This is the point of the floor: rolling back across ADD COLUMN migrations —
  // 18 of the 20 operations in this file — should not cost the user anything.
  assert.doesNotThrow(() => runMigrations(db));
  db.close();
});

test('a newer database with no recorded floor is refused, not guessed at', () => {
  const db = new DB(':memory:');
  db.exec(SCHEMA_SQL);
  db.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION + 1}`);
  assert.throws(() => runMigrations(db), SchemaTooNewError);
  db.close();
});

test('the floor is backfilled from the migrations already applied', () => {
  const db = new DB(':memory:');
  db.exec(SCHEMA_SQL);
  runMigrations(db);
  const floor = db
    .prepare<{ value: string }>('SELECT value FROM kv WHERE key = ?')
    .get('schema_min_compatible');
  // v3 is the only one-way migration in the current set.
  assert.equal(floor?.value, '3');
  db.close();
});

test('an up-to-date database migrates nothing and takes no snapshot', () => {
  const db = new DB(':memory:');
  db.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION}`);
  let called = false;
  runMigrations(db, { onBeforeMigrate: () => (called = true) });
  assert.equal(called, false, 'should not snapshot when there is nothing to migrate');
  db.close();
});

test('the pre-migration hook fires once, before anything is applied', () => {
  const db = new DB(':memory:');
  db.exec(SCHEMA_SQL);
  const seen: number[] = [];
  runMigrations(db, {
    onBeforeMigrate: (from) => {
      seen.push(from);
      // The snapshot must be taken while the schema is still the old one.
      assert.equal(schemaVersion(db), 0);
    },
  });
  assert.deepEqual(seen, [0]);
  assert.equal(schemaVersion(db), LATEST_SCHEMA_VERSION);
  db.close();
});

test('opening an existing database snapshots it before upgrading', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'manager.db');
  try {
    // A database as an older build would have left it: the base schema, stamped
    // with the version that build had reached. Reusing a fully-migrated database
    // and rewinding user_version would not be the same thing — the columns later
    // migrations add would already be there.
    const old = new DB(file);
    old.exec(SCHEMA_SQL);
    old.exec('PRAGMA user_version = 2');
    old.close();

    const db = openDb(file);
    assert.equal(schemaVersion(db), LATEST_SCHEMA_VERSION);
    db.close();

    const snapshots = fs.readdirSync(path.join(dir, 'db-backups'));
    assert.equal(snapshots.length, 1);
    assert.match(snapshots[0], /^manager-v2-.*\.db$/);
    // A real, openable database — not a zero-byte file.
    const restored = new DB(path.join(dir, 'db-backups', snapshots[0]));
    assert.equal(schemaVersion(restored), 2);
    restored.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a first run and a no-op open both leave no snapshot behind', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'manager.db');
  try {
    openDb(file).close(); // brand new: migrates from 0, but there is nothing to save
    openDb(file).close(); // already current: nothing to migrate at all
    assert.equal(fs.existsSync(path.join(dir, 'db-backups')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a v15 database acquires the history tables without changing its compatibility floor', () => {
  const db = new DB(':memory:');
  try {
    db.exec('CREATE TABLE servers (id TEXT PRIMARY KEY)');
    db.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    db.exec("INSERT INTO servers VALUES ('factory')");
    db.exec("INSERT INTO kv VALUES ('schema_min_compatible', '3')");
    db.exec('PRAGMA user_version = 15');
    runMigrations(db);
    db.exec("INSERT INTO save_runs (server_id, started_at, source) VALUES ('factory', '2026-12-01', 'Original run')");
    assert.equal(db.prepare<{ n: number }>('SELECT COUNT(*) AS n FROM save_checkpoints').get()?.n, 0);
    assert.equal(db.prepare<{ value: string }>("SELECT value FROM kv WHERE key = 'schema_min_compatible'").get()?.value, '3');
  } finally {
    db.close();
  }
});

test('opening v17 cancels staged loads across upgrades and keeps interrupted restores recoverable', t => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'manager.db');
  const old = new DB(file);
  old.exec(SCHEMA_SQL);
  // Build the tables used by the v17 restore paths before the first open.
  old.exec(`
    CREATE TABLE pending_history_restores (server_id TEXT PRIMARY KEY, save_name TEXT NOT NULL, source TEXT NOT NULL);
    CREATE TABLE history_boot_intents (server_id TEXT PRIMARY KEY, container_id TEXT NOT NULL, target_json TEXT NOT NULL);
    PRAGMA user_version = 17;
    INSERT INTO kv VALUES ('schema_min_compatible', '3');
  `);
  const insertServer = old.prepare(`INSERT INTO servers (id, name, subdomain, game_port, rcon_port, rcon_password, save_name, generate_new_save)
    VALUES (?, 'Factory', ?, 1, 2, 'pass', ?, 0)`);
  const queue = old.prepare('INSERT INTO pending_history_restores VALUES (?, ?, ?)');
  const remember = old.prepare('INSERT INTO kv VALUES (?, ?)');
  for (const [id, selected, pending, active] of [
    ['named', 'uploaded-map', 'uploaded-map', 'working-map'],
    ['backup', 'backup-restore-abcd', 'backup-restore-abcd', 'last-world'],
    ['unknown', 'only-known-target', 'only-known-target', ''],
    ['legacy', 'legacy-target', 'legacy-target', null],
    ['stale', 'new-selection', 'old-selection', 'old-world'],
    ['unqueued', 'ordinary-world', null, 'old-world'],
  ] as const) {
    insertServer.run(id, id, selected);
    if (pending) queue.run(id, pending, id === 'backup' ? 'Backup archive' : `Save ${pending}`);
    if (active !== null) remember.run('active-save:' + id, active);
  }
  const intent = JSON.stringify({ saveName: 'restoring-world', source: 'Autosave #4', sourceSerial: 4 });
  old.prepare('INSERT INTO history_boot_intents VALUES (?, ?, ?)').run('named', 'starting-container', intent);
  old.close();

  const db = openDb(file);
  try {
    const selected = (id: string) => db.prepare<{ save_name: string }>('SELECT save_name FROM servers WHERE id = ?').get(id)?.save_name;
    assert.equal(selected('named'), 'working-map');
    assert.equal(selected('backup'), 'last-world');
    assert.equal(selected('unknown'), 'only-known-target');
    assert.equal(selected('legacy'), 'legacy-target');
    assert.equal(db.prepare<{ value: string }>("SELECT value FROM kv WHERE key = 'active-save:legacy'").get()?.value, '');
    assert.equal(selected('stale'), 'new-selection');
    assert.equal(selected('unqueued'), 'ordinary-world');
    assert.equal(db.prepare<{ target_json: string }>('SELECT target_json FROM history_boot_intents WHERE server_id = ? AND container_id = ?')
      .get('named', 'starting-container')?.target_json, intent);
    assert.equal(db.prepare('SELECT 1 FROM pending_history_restores').get(), undefined);
    assert.equal(db.prepare<{ value: string }>("SELECT value FROM kv WHERE key = 'schema_min_compatible'").get()?.value, '3');
  } finally {
    db.close();
  }

  // The old binary can still stage another restore after a rollback.
  const downgraded = new DB(file);
  downgraded.exec(`
    UPDATE servers SET save_name = 'second-selection' WHERE id = 'backup';
    INSERT INTO pending_history_restores VALUES ('backup', 'second-selection', 'Save second-selection');
  `);
  downgraded.close();
  const upgraded = openDb(file);
  try {
    assert.equal(upgraded.prepare<{ save_name: string }>("SELECT save_name FROM servers WHERE id = 'backup'").get()?.save_name, 'last-world');
    assert.equal(upgraded.prepare('SELECT 1 FROM pending_history_restores').get(), undefined);
  } finally {
    upgraded.close();
  }
});

test('an image update an older build left unfinished leaves its server stopped with a warning', t => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'manager.db');
  const old = openDb(file);
  old.exec(`
    DROP TRIGGER IF EXISTS cancel_image_update_on_desired_state;
    DROP TRIGGER IF EXISTS cancel_image_update_on_tag_change;
    DROP TABLE IF EXISTS pending_image_updates;
    DROP TABLE api_keys;
    PRAGMA user_version = 18;
    INSERT INTO servers (id, name, subdomain, game_port, rcon_port, rcon_password)
      VALUES ('factory','Factory','factory',1,2,'pw'), ('other','Other','other',3,4,'pw');
    INSERT INTO server_update_schedules (server_id, enabled, time, time_zone, players, next_check,
      phase, target_id, image_ref) VALUES
      ('factory',1,'04:00','America/Los_Angeles','warn',123,'warn-apply','sha256:new','repo:stable'),
      ('other',1,'02:00','UTC','warn',999,'daily',NULL,NULL);
  `);
  const image = JSON.stringify({ saveName: 'final-world', imageId: 'sha256:new', continueRun: true });
  const restore = JSON.stringify({ saveName: 'explicit-restore', source: 'Save explicit-restore' });
  const boot = old.prepare('INSERT INTO history_boot_intents VALUES (?, ?, ?)');
  boot.run('factory', 'replacement', image);
  boot.run('other', 'manual-container', restore);
  old.close();

  const db = openDb(file);
  try {
    assert.equal(db.prepare('SELECT 1 FROM pending_image_updates').get(), undefined);
    assert.deepEqual({ ...db.prepare('SELECT * FROM history_boot_intents').get() },
      { server_id: 'other', container_id: 'manual-container', target_json: restore });
    assert.equal(db.prepare("SELECT desired_state FROM servers WHERE id='factory'").get()?.desired_state, 'stopped');
    assert.deepEqual(db.prepare('SELECT server_id, kind, message FROM restart_events').all().map((r) => ({ ...r })),
      [{ server_id: 'factory', kind: 'warning', message: INTERRUPTED_IMAGE_UPDATE }]);
    // An older build can write one again after a rollback.
    db.prepare('INSERT INTO pending_image_updates (server_id, phase, container_id, target_json) VALUES (?, ?, ?, ?)')
      .run('other', 'booting', 'replacement', image);
    db.prepare("INSERT INTO kv (key, value) VALUES ('image-update-recovery:other', '{}')").run();
  } finally {
    db.close();
  }
  const reopened = openDb(file);
  try {
    assert.equal(reopened.prepare('SELECT 1 FROM pending_image_updates').get(), undefined);
    assert.equal(reopened.prepare("SELECT 1 FROM kv WHERE key LIKE 'image-update-recovery:%'").get(), undefined);
    assert.equal(reopened.prepare("SELECT COUNT(*) AS n FROM restart_events WHERE kind = 'warning'").get()?.n, 2);
  } finally {
    reopened.close();
  }
});

test('older managers can supersede a pending image update by stopping or changing its tag', () => {
  const db = openDb(':memory:');
  try {
    db.exec(`INSERT INTO servers (id, name, subdomain, game_port, rcon_port, rcon_password)
      VALUES ('factory','Factory','factory',1,2,'pw')`);
    const prepare = db.prepare("INSERT INTO pending_image_updates VALUES ('factory','prepared','outgoing','{}')");
    const pending = db.prepare('SELECT 1 FROM pending_image_updates');
    prepare.run();
    db.exec("UPDATE servers SET status='stopped', factorio_tag=NULL WHERE id='factory'");
    assert.ok(pending.get(), 'an ordinary status refresh preserves recovery');
    db.exec("UPDATE servers SET desired_state='stopped' WHERE id='factory'");
    assert.equal(pending.get(), undefined, 'an explicit stop counts even if the server is already stopped');
    prepare.run();
    db.exec("UPDATE servers SET factorio_tag='stable' WHERE id='factory'");
    assert.equal(pending.get(), undefined);
  } finally {
    db.close();
  }
});

test('v34 removes shared custom presets and gives each template the old default it can still use', t => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'manager.db');
  const old = openDb(file);
  old.exec(`
    PRAGMA user_version = 33;
    UPDATE modpacks SET default_preset_id = NULL;
    INSERT INTO modpacks (id, name, description, factorio_version) VALUES ('a','A','',''), ('b','B','','');
    INSERT INTO map_gen_templates (id, name, description, settings_json, builtin, modpack_id) VALUES
      ('shared','Shared','','{}',0,NULL), ('builtin','Rich','','{}',1,NULL), ('own','Own','','{}',0,'a');
    INSERT OR REPLACE INTO kv (key, value) VALUES ('default_map_template_id', 'own');
  `);
  old.close();

  const db = openDb(file);
  try {
    const ids = db.prepare<{ id: string }>('SELECT id FROM map_gen_templates WHERE id IN (\'shared\',\'builtin\',\'own\') ORDER BY id').all().map((r) => r.id);
    assert.deepEqual(ids, ['builtin', 'own']);
    const defaults = Object.fromEntries(db.prepare<{ id: string; d: string | null }>("SELECT id, default_preset_id AS d FROM modpacks WHERE id IN ('a','b')").all().map((r) => [r.id, r.d]));
    assert.deepEqual(defaults, { a: 'own', b: null }, 'only the template that owns it takes it');
    assert.equal(db.prepare("SELECT 1 FROM kv WHERE key = 'default_map_template_id'").get(), undefined);
  } finally {
    db.close();
  }
});

test('v35 adds server History and says who acted on restart countdowns, keeping old ones as FSM', t => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'manager.db');
  const old = openDb(file);
  old.exec(`
    DROP TABLE server_events;
    DROP TABLE restart_events;
    CREATE TABLE restart_events (id INTEGER PRIMARY KEY AUTOINCREMENT, server_id TEXT NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, message TEXT NOT NULL);
    INSERT INTO restart_events (server_id, at, kind, message) VALUES ('s', '2026-01-01', 'countdown', 'Restarts in 5 minutes.');
    PRAGMA user_version = 34;
  `);
  old.close();

  const db = openDb(file);
  try {
    assert.equal(db.prepare<{ actor: string }>('SELECT actor FROM restart_events').get()?.actor, 'FSM');
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='server_events'").get());
  } finally {
    db.close();
  }
});

test('v36 forgets the scheduled backup defaults and timers, and nothing else', t => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'manager.db');
  const old = openDb(file);
  old.exec(`
    INSERT OR REPLACE INTO kv (key, value) VALUES ('default_auto_backup', '1'), ('default_backup_keep', '5'),
      ('backup_last_s1', '1'), ('backup_mark_s1', 'x'), ('default_backup_keep_manual', '7'), ('backuplast', 'keep');
    PRAGMA user_version = 35;
  `);
  old.close();

  const db = openDb(file);
  try {
    const keys = db.prepare<{ key: string }>("SELECT key FROM kv WHERE key LIKE '%backup%' ORDER BY key").all().map((r) => r.key);
    assert.deepEqual(keys, ['backuplast', 'default_backup_keep_manual']);
  } finally {
    db.close();
  }
});

test('v37 puts every server\'s history in an Original world tree, keys labels by name and slots without inodes', t => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'manager.db');
  const old = openDb(file);
  old.exec(`
    DROP TABLE save_trees;
    ALTER TABLE save_runs DROP COLUMN tree_id;
    ALTER TABLE save_runs DROP COLUMN note;
    ALTER TABLE servers DROP COLUMN current_tree_id;
    ALTER TABLE save_checkpoints DROP COLUMN slot_key;
    INSERT INTO servers (id, name, subdomain, game_port, rcon_port, rcon_password, save_name, created_at)
      VALUES ('s1', 'Nauvis', 'nauvis', 34197, 27015, 'pw', 'world', '2026-11-01 10:00:00');
    INSERT INTO save_runs (id, server_id, started_at, source) VALUES (1, 's1', '2026-11-01T10:00:00Z', 'Original run'), (2, 's1', '2026-11-02T10:00:00Z', 'Autosave #1');
    INSERT INTO save_checkpoints (server_id, serial, run_id, created_at, slot, revision, available)
      VALUES ('s1', 1, 1, '2026-11-01T11:00:00Z', '_autosave1.zip', '2049:12345:600:1700000000000000000', 1);
    INSERT INTO kv (key, value) VALUES ('save-origins:s1', '{"friends":{"origin":"uploaded","revision":"1:2:3:4"},"before-rails":{"origin":"manual","revision":"x"},"fresh":{"origin":"generated","revision":"y"}}');
    PRAGMA user_version = 36;
  `);
  old.close();

  const db = openDb(file);
  try {
    const tree = db.prepare<{ id: number; name: string; origin: string; created_at: string }>('SELECT id, name, origin, created_at FROM save_trees WHERE server_id = ?').get('s1')!;
    // v37 names it "Original world"; v39 then names it after the server.
    assert.deepEqual({ name: tree.name, origin: tree.origin, at: tree.created_at }, { name: 'Nauvis', origin: 'created', at: '2026-11-01T10:00:00.000Z' });
    assert.equal(db.prepare<{ t: number }>('SELECT current_tree_id AS t FROM servers WHERE id = ?').get('s1')?.t, tree.id);
    assert.deepEqual(db.prepare<{ t: number }>('SELECT tree_id AS t FROM save_runs ORDER BY id').all().map((r) => r.t), [tree.id, tree.id]);
    assert.equal(db.prepare<{ k: string }>('SELECT slot_key AS k FROM save_checkpoints').get()?.k, '600:1700000000');
    const points = JSON.parse(db.prepare<{ value: string }>("SELECT value FROM kv WHERE key = 'save-points:s1'").get()!.value);
    assert.deepEqual(Object.fromEntries(Object.entries(points).map(([n, p]) => [n, (p as { kind: string; tree: number }).kind])), {
      friends: 'uploaded', 'before-rails': 'saved', fresh: 'starting',
    });
    assert.equal(points.friends.tree, tree.id);
    assert.ok(db.prepare("SELECT 1 FROM kv WHERE key = 'save-origins:s1'").get(), 'older builds still read their origins');
  } finally {
    db.close();
  }
});

test('v38 lets branches take a name, empty for every branch so far', t => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'manager.db');
  const old = openDb(file);
  old.exec(`
    ALTER TABLE save_runs DROP COLUMN name;
    INSERT INTO servers (id, name, subdomain, game_port, rcon_port, rcon_password) VALUES ('s1', 'N', 'n', 1, 2, 'pw');
    INSERT INTO save_runs (id, server_id, started_at, source) VALUES (1, 's1', '2026-11-01T10:00:00Z', 'Start');
    PRAGMA user_version = 37;
  `);
  old.close();
  const db = openDb(file);
  try {
    assert.equal(db.prepare<{ name: string }>('SELECT name FROM save_runs WHERE id = 1').get()?.name, '');
  } finally {
    db.close();
  }
});

test('v39 names each server\'s first timeline after the server, unless it was renamed', t => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'manager.db');
  const old = openDb(file);
  old.exec(`
    INSERT INTO servers (id, name, subdomain, game_port, rcon_port, rcon_password) VALUES ('s1', 'Nauvis', 'n', 1, 2, 'pw'), ('s2', 'Gleba', 'g', 3, 4, 'pw');
    INSERT INTO save_trees (server_id, name, origin, created_at) VALUES ('s1', 'Original world', 'created', 'x'), ('s2', 'Main base', 'created', 'x'), ('s2', 'Original world', 'uploaded', 'x');
    PRAGMA user_version = 38;
  `);
  old.close();
  const db = openDb(file);
  try {
    assert.deepEqual(db.prepare<{ name: string }>('SELECT name FROM save_trees ORDER BY id').all().map((r) => r.name), ['Nauvis', 'Main base', 'Original world']);
  } finally {
    db.close();
  }
});

test('v41 lets History lines keep a message key and values; lines already written keep their text', t => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'manager.db');
  const old = openDb(file);
  old.exec(`
    ALTER TABLE server_events DROP COLUMN message_key;
    ALTER TABLE server_events DROP COLUMN message_params;
    ALTER TABLE restart_events DROP COLUMN message_key;
    ALTER TABLE restart_events DROP COLUMN message_params;
    INSERT INTO servers (id, name, subdomain, game_port, rcon_port, rcon_password) VALUES ('s1', 'N', 'n', 1, 2, 'pw');
    INSERT INTO server_events (server_id, at, kind, message, actor) VALUES ('s1', '2026-11-01T10:00:00Z', 'start', 'Started.', 'Admin');
    PRAGMA user_version = 40;
  `);
  old.close();
  const db = openDb(file);
  try {
    const row = db.prepare<{ message: string; message_key: string | null }>('SELECT message, message_key FROM server_events').get();
    assert.deepEqual({ ...row }, { message: 'Started.', message_key: null });
    assert.ok(db.prepare<{ name: string }>('PRAGMA table_info(restart_events)').all().some((c) => c.name === 'message_params'));
  } finally {
    db.close();
  }
});

test('v42 adds FSM\'s own History, empty, without touching server History', t => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'manager.db');
  const old = openDb(file);
  old.exec(`
    DROP TABLE notifications;
    INSERT INTO servers (id, name, subdomain, game_port, rcon_port, rcon_password) VALUES ('s1', 'N', 'n', 1, 2, 'pw');
    INSERT INTO server_events (server_id, at, kind, message, actor) VALUES ('s1', '2026-11-01T10:00:00Z', 'start', 'Started.', 'Admin');
    PRAGMA user_version = 41;
  `);
  old.close();
  const db = openDb(file);
  try {
    assert.equal(db.prepare<{ n: number }>('SELECT COUNT(*) AS n FROM notifications').get()?.n, 0);
    assert.equal(db.prepare<{ n: number }>('SELECT COUNT(*) AS n FROM server_events').get()?.n, 1);
  } finally {
    db.close();
  }
});

test('v43 adds a place for changed bookmarks and leaves templates as they are', t => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'manager.db');
  const old = openDb(file);
  old.exec(`
    ALTER TABLE modpacks DROP COLUMN bookmark_changes_json;
    INSERT INTO modpacks (id, name, mod_updates_json) VALUES ('p1', 'Mine', '{"updates":[]}');
    PRAGMA user_version = 42;
  `);
  old.close();
  const db = openDb(file);
  try {
    const row = db.prepare<Record<string, unknown>>('SELECT name, mod_updates_json, bookmark_changes_json FROM modpacks').get();
    assert.deepEqual({ ...row }, { name: 'Mine', mod_updates_json: '{"updates":[]}', bookmark_changes_json: null });
  } finally {
    db.close();
  }
});

test('v44 adds automated updates, off for every template there is', t => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'manager.db');
  const old = openDb(file);
  old.exec(`
    ALTER TABLE modpacks DROP COLUMN automated_updates;
    ALTER TABLE modpacks DROP COLUMN auto_failed_json;
    ALTER TABLE modpacks DROP COLUMN auto_draft;
    INSERT INTO modpacks (id, name) VALUES ('p1', 'Mine');
    INSERT INTO modpacks (id, name, draft_of, published) VALUES ('d1', 'draft:d1', 'p1', 0);
    PRAGMA user_version = 43;
  `);
  old.close();
  const db = openDb(file);
  try {
    const rows = db.prepare<Record<string, unknown>>('SELECT id, automated_updates, auto_failed_json, auto_draft FROM modpacks ORDER BY id').all();
    assert.deepEqual(rows.map((r) => ({ ...r })), [
      { id: 'd1', automated_updates: 0, auto_failed_json: null, auto_draft: 0 },
      { id: 'p1', automated_updates: 0, auto_failed_json: null, auto_draft: 0 },
    ]);
  } finally {
    db.close();
  }
});

test('v45 adds inherited bans: every ban a server has already is its own, and templates ban nobody', t => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'manager.db');
  const old = openDb(file);
  old.exec(`
    ALTER TABLE modpacks DROP COLUMN bans_json;
    ALTER TABLE servers DROP COLUMN inherited_bans_json;
    INSERT INTO modpacks (id, name, config_json) VALUES ('p1', 'Mine', '{"whitelist":["ann"]}');
    PRAGMA user_version = 44;
  `);
  old.close();
  const db = openDb(file);
  try {
    const row = db.prepare<Record<string, unknown>>('SELECT config_json, bans_json FROM modpacks').get();
    assert.deepEqual({ ...row }, { config_json: '{"whitelist":["ann"]}', bans_json: null });
    assert.ok(db.prepare<{ name: string; dflt_value: unknown }>('PRAGMA table_info(servers)').all().some((c) => c.name === 'inherited_bans_json' && c.dflt_value === null));
  } finally {
    db.close();
  }
});

test('v46 adds mod settings: templates and servers have none saved, so files made by hand still decide', t => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'manager.db');
  const old = openDb(file);
  old.exec(`
    ALTER TABLE modpacks DROP COLUMN mod_settings_json;
    ALTER TABLE servers DROP COLUMN template_mod_settings_json;
    INSERT INTO modpacks (id, name) VALUES ('p1', 'Mine');
    PRAGMA user_version = 45;
  `);
  old.close();
  const db = openDb(file);
  try {
    assert.deepEqual({ ...db.prepare<Record<string, unknown>>('SELECT name, mod_settings_json FROM modpacks').get() }, { name: 'Mine', mod_settings_json: null });
    assert.ok(db.prepare<{ name: string }>('PRAGMA table_info(servers)').all().some((c) => c.name === 'template_mod_settings_json'));
  } finally {
    db.close();
  }
});

test('v47 adds the lists a server does not inherit: every server still inherits them all', t => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'manager.db');
  const old = openDb(file);
  old.exec('ALTER TABLE servers DROP COLUMN not_inherited_json; PRAGMA user_version = 46;');
  old.close();
  const db = openDb(file);
  try {
    assert.ok(db.prepare<{ name: string; dflt_value: unknown }>('PRAGMA table_info(servers)').all().some((c) => c.name === 'not_inherited_json' && c.dflt_value === null));
  } finally {
    db.close();
  }
});
