import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db/index.js';

process.env.ADMIN_PASSWORD ??= 'test-only';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fsm-restore-history-'));
process.env.DATA_DIR = root;
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { serverFiles } = await import('../src/services/serverFiles.js');
const { SaveHistory } = await import('../src/services/saveHistory.js');
const { saveRevision } = await import('../src/services/saveOrigins.js');

test('History preserves the name of an unavailable pre-restore save', () => {
  const db = openDb(':memory:');
  try {
    db.exec("INSERT INTO servers(id, name, subdomain, game_port, rcon_port, rcon_password) VALUES ('a', 'A', 'a', 1, 2, 'test')");
    const history = new SaveHistory(db);
    history.recordRestore('a', 'factory', null, [], 0, { name: 'my-factory', revision: 'missing-file' });
    const [restored, original] = history.view('a', 0).runs;
    assert.deepEqual(restored.preRestoreSave, { name: 'my-factory', available: false });
    assert.equal(Object.hasOwn(original, 'preRestoreSave'), false);
  } finally {
    db.close();
  }
});

test('a restore links its own capture across restart, pruning, deletion and name reuse', () => {
  const dbFile = path.join(root, 'manager.db');
  let db = openDb(dbFile);
  try {
    const id = 'b';
    const name = 'before-the-trains';
    db.exec("INSERT INTO servers(id, name, subdomain, game_port, rcon_port, rcon_password) VALUES ('b', 'B', 'b', 1, 2, 'test')");
    serverFiles.writeSave(id, name, Buffer.from('first capture'));
    serverFiles.writeSave(id, '_autosave1', Buffer.from('rolling slot'));
    const file = serverFiles.savePath(id, name);
    fs.utimesSync(file, 100, 100);
    let history = new SaveHistory(db);
    history.sync(id, 1);
    history.recordRestore(id, '#1', 1, [], 0, { name, revision: saveRevision(id, name)! });
    db.close();

    db = openDb(dbFile);
    history = new SaveHistory(db);
    const timeline = history.view(id, 0);
    assert.deepEqual(timeline.runs[0].preRestoreSave, { name, available: true });
    assert.equal(timeline.checkpoints[0].available, true, 'the autosave the run starts from stays');
    assert.equal(fs.readFileSync(serverFiles.savePath(id, name)).toString(), 'first capture');

    serverFiles.deleteSave(id, name);
    assert.deepEqual(history.view(id, 0).runs[0].preRestoreSave, { name, available: false });
    // Reuse the name, byte length and mtime, as can happen when importing a copy.
    serverFiles.writeSave(id, name, Buffer.from('other capture'));
    fs.utimesSync(file, 100, 100);
    history.recordRestore(id, 'factory', null, [], 0, { name, revision: saveRevision(id, name)! });
    const [latest, earlier] = history.view(id, 0).runs;
    assert.deepEqual(latest.preRestoreSave, { name, available: true });
    assert.deepEqual(earlier.preRestoreSave, { name, available: false });
  } finally {
    db.close();
  }
});
