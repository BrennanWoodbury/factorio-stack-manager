// From backend/: node --import tsx scripts/seed-history.ts WORLD.zip NEW_DATA_DIR [--saves]
// Uses one playable world for the mock checkpoints. The timeline and holds are real records.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const [world, target, mode] = process.argv.slice(2);
if (!world || !target || (mode && mode !== '--saves')) {
  throw new Error('Usage: seed-history.ts WORLD.zip NEW_DATA_DIR [--saves]');
}
const savesPreview = mode === '--saves';
const source = fs.readFileSync(world);
const directory = path.resolve(target);
if (fs.existsSync(directory) && fs.readdirSync(directory).length) {
  throw new Error('Choose an empty directory for the local history fixture.');
}
process.env.DATA_DIR = directory;
process.env.DB_PATH = path.join(directory, 'manager.db');
process.env.ADMIN_PASSWORD ??= 'local-history';
const { openDb, kvSet } = await import('../src/db/index.js');
const { recordSaveOrigin } = await import('../src/services/saveOrigins.js');
const { serverFiles } = await import('../src/services/serverFiles.js');
const { SaveHistory } = await import('../src/services/saveHistory.js');
const { PortAllocator } = await import('../src/services/portAllocator.js');
const db = openDb(process.env.DB_PATH);
const id = randomUUID().slice(0, 8);
const history = new SaveHistory(db);
const keep = 5;
const date = new Date();
date.setDate(date.getDate() - 1);
function time(hour: number, minute: number): Date {
  const at = new Date(date);
  at.setHours(hour, minute, 0, 0);
  return at;
}

try {
  db.prepare(`INSERT INTO servers
    (id, name, subdomain, description, game_port, rcon_port, rcon_password, save_name,
     generate_new_save, game_mode, dns_enabled, lifecycle, settings_json)
    VALUES (?, 'Main factory', 'main-factory', 'Local history preview', 0, 0, ?, 'main-factory',
      0, 'space_age', 0, 'active', ?)`)
    .run(id, randomBytes(20).toString('hex'), JSON.stringify({ autosave_slots: keep }));
  const ports = new PortAllocator(db, savesPreview ? [34680, 34780] : [34570, 34670],
    savesPreview ? [27680, 27780] : [27570, 27670]).allocatePair(id);
  db.prepare('UPDATE servers SET game_port=?, rcon_port=?, created_at=? WHERE id=?')
    .run(ports.gamePort, ports.rconPort, time(18, 10).toISOString(), id);
  serverFiles.writeSave(id, 'main-factory', source);

  function checkpoint(serial: number, at: Date) {
    const slot = '_autosave' + ((serial - 1) % keep + 1);
    serverFiles.writeSave(id, slot, source);
    fs.utimesSync(serverFiles.savePath(id, slot), at, at);
    history.sync(id, keep);
  }

  function restore(serial: number, retained: number[], at: Date) {
    history.recordRestore(id, 'Autosave #' + serial, serial, retained, keep);
    db.prepare('UPDATE save_runs SET started_at=? WHERE id=(SELECT max(id) FROM save_runs WHERE server_id=?)')
      .run(at.toISOString(), id);
  }

  for (let n = 1; n <= 14; n++) checkpoint(n, time(18, 10 + n * 10));
  db.prepare('UPDATE save_runs SET started_at=? WHERE server_id=?').run(time(18, 10).toISOString(), id);
  restore(10, [10, 14], time(20, 42));
  checkpoint(15, time(20, 52));
  restore(12, [], time(20, 55));
  checkpoint(16, time(21, 5));
  restore(10, [10], time(21, 15));
  checkpoint(17, time(21, 25));

  const view = history.view(id, keep);
  assert.equal(view.runs.length, 4);
  assert.equal(view.checkpoints.length, 17);
  assert.equal(view.checkpoints.find(c => c.serial === 10)?.holds.length, 2);
  assert.equal(view.checkpoints.find(c => c.serial === 14)?.holds.length, 1);
  assert.deepEqual(view.checkpoints.filter(c => c.available).map(c => c.serial), [17, 16, 15, 14, 13, 10]);
  if (savesPreview) {
    // SAVE_NAME selects the actual latest slot and ordinary Start continues the current run.
    db.prepare('UPDATE servers SET save_name=? WHERE id=?').run('_autosave2', id);
    assert.equal(history.serialForSlot(id, '_autosave2'), 17);
    assert.deepEqual(serverFiles.readSave(id, '_autosave2'), fs.readFileSync(history.pathFor(id, 17)));

    fs.utimesSync(serverFiles.savePath(id, 'main-factory'), time(18, 10), time(18, 10));
    recordSaveOrigin(db, id, 'main-factory', 'generated');
    for (const [name, origin, at] of [
      ['rail-outpost', 'uploaded', time(18, 20)],
      ['before-oil-expansion', 'manual', time(19, 10)],
    ] as const) {
      serverFiles.writeSave(id, name, source);
      fs.utimesSync(serverFiles.savePath(id, name), at, at);
      recordSaveOrigin(db, id, name, origin);
    }
    // Old backups, as releases with scheduled backups left them; FSM moves them into saves/.
    fs.mkdirSync(serverFiles.backupsDir(id), { recursive: true });
    fs.copyFileSync(serverFiles.savePath(id, 'before-oil-expansion'), serverFiles.backupPath(id, 'before-oil-expansion__manual-2026-01-01T00-00-00-000Z'));
    fs.copyFileSync(serverFiles.savePath(id, 'main-factory'), serverFiles.backupPath(id, 'main-factory__auto-2026-01-01T00-00-00-000Z'));
    kvSet(db, 'backup_last_' + id, String(Date.now()));
  }
  console.log('Seeded /servers/' + id + '?tab=' + (savesPreview ? 'saves' : 'history') + ' in ' + directory);
} finally {
  db.close();
}
