import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDb, type DB } from '../src/db/index.js';

process.env.ADMIN_PASSWORD ??= 'test-only';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fsm-history-'));
process.env.DATA_DIR = root;
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { serverFiles } = await import('../src/services/serverFiles.js');
const { SaveHistory } = await import('../src/services/saveHistory.js');

function server(db: DB) {
  const id = randomUUID();
  db.prepare(`INSERT INTO servers(id, name, subdomain, game_port, rcon_port, rcon_password)
              VALUES (?, 'Factory', ?, 34197, 27015, 'test')`).run(id, id);
  serverFiles.ensureDirs(id);
  return id;
}

function save(id: string, slot: string, content: string, seconds: number) {
  const file = path.join(serverFiles.savesDir(id), slot);
  fs.writeFileSync(file, content);
  fs.utimesSync(file, seconds, seconds);
}

test('captures completed slots in time order, preserving each revision across restart', () => {
  const file = path.join(root, 'history.db');
  let db = openDb(file);
  const id = server(db);
  let history = new SaveHistory(db);
  save(id, '_autosave1.zip', 'later', 102);
  save(id, '_autosave2.zip', 'earlier', 101);
  save(id, '_autosave3.zip.tmp', 'in progress', 103);
  save(id, 'factory.zip', 'named save', 104);
  fs.symlinkSync(path.join(serverFiles.savesDir(id), 'factory.zip'), path.join(serverFiles.savesDir(id), '_autosave4.zip'));

  const first = history.view(id, 3);
  assert.deepEqual(first.checkpoints.map(c => [c.serial, c.runId, c.createdAt]), [
    [2, first.runs[0].id, '1970-01-01T00:01:42.000Z'],
    [1, first.runs[0].id, '1970-01-01T00:01:41.000Z'],
  ]);
  assert.equal(first.runs[0].source, 'Start');
  assert.equal(history.serialForSlot(id, '_autosave1'), 2);
  const archive = history.pathFor(id, 2);
  save(id, '_autosave1.zip', 'replacement', 105);
  assert.equal(history.serialForSlot(id, '_autosave1.zip'), null);
  assert.equal(fs.readFileSync(archive, 'utf8'), 'later');
  db.close();

  db = openDb(file);
  history = new SaveHistory(db);
  const second = history.view(id, 3);
  assert.deepEqual(second.checkpoints.map(c => c.serial), [3, 2, 1]);
  assert.deepEqual(second.runs, first.runs);
  assert.equal(history.serialForSlot(id, '_autosave1.zip'), 3);
  assert.equal(fs.readFileSync(history.pathFor(id, 3), 'utf8'), 'replacement');
  history.sync(id, 3);
  assert.deepEqual(history.view(id, 3), second);
  db.close();
});

test('restores preserve shared holds until released, and the autosave each branch starts from stays', () => {
  const db = openDb(':memory:');
  const id = server(db);
  const history = new SaveHistory(db);
  save(id, '_autosave1.zip', 'one', 101);
  save(id, '_autosave2.zip', 'two', 102);
  const original = history.view(id, 2).runs[0].id;
  const archive = history.pathFor(id, 2);
  history.recordRestore(id, '#1', 1, [2, 2], 2);
  history.recordRestore(id, '#2', 2, [2], 2);
  save(id, '_autosave1.zip', 'three', 103);

  const timeline = history.view(id, 1);
  const [current, previous] = timeline.runs;
  assert.deepEqual(timeline.runs.map(r => [r.sourceSerial, r.previousSerial]), [[2, 1], [1, 2], [null, null]]);
  assert.deepEqual(timeline.checkpoints.map(c => [c.serial, c.runId, c.available, c.holds]), [
    [3, current.id, true, []],
    [2, original, true, [previous.id, current.id]],
    [1, original, true, [previous.id]],
  ]);
  history.release(id, 2, previous.id, 1);
  history.release(id, 2, previous.id, 1);
  assert.ok(fs.existsSync(archive));
  assert.deepEqual(history.view(id, 1).checkpoints[1].holds, [current.id]);
  history.release(id, 2, current.id, 1);
  assert.ok(fs.existsSync(archive), 'the branch being played starts from it, so it stays');
  assert.deepEqual(history.view(id, 1).checkpoints[1].holds, [current.id]);
  assert.equal(history.view(id, 1).checkpoints.length, 3);
  assert.throws(() => history.recordRestore(id, '#999', 999, [], 1));
  assert.throws(() => history.recordRestore(id, 'named', null, [999], 1));
  assert.deepEqual(history.view(id, 1).runs, timeline.runs);
  // An existing live slot can still be loaded even if its archive expired.
  history.recordRestore(id, '_autosave2', 2, [], 1);
  assert.equal(history.view(id, 1).runs[0].sourceSerial, 2);
  db.close();
});

test('checkpoint serials and release operations are scoped to each server', () => {
  const db = openDb(':memory:');
  const a = server(db);
  const b = server(db);
  const history = new SaveHistory(db);
  for (const id of [a, b]) {
    save(id, '_autosave1.zip', id, 100);
    history.sync(id, 1);
    history.recordRestore(id, 'factory', null, [1], 1);
    assert.equal(fs.readFileSync(history.pathFor(id, 1), 'utf8'), id);
  }
  const bRun = history.view(b, 1).runs[0].id;
  assert.throws(() => history.release(a, 1, bRun, 1));
  assert.deepEqual(history.view(b, 1).checkpoints[0].holds, [bRun]);

  fs.unlinkSync(history.pathFor(a, 1));
  assert.equal(history.view(a, 1).checkpoints[0].available, false);
  assert.throws(() => history.pathFor(a, 1));
  db.close();
});

test('rolling back a hold release keeps its archive restorable', () => {
  const db = openDb(':memory:');
  const id = server(db);
  const history = new SaveHistory(db);
  save(id, '_autosave1.zip', 'one', 101);
  history.sync(id, 1);
  history.recordRestore(id, 'other', null, [1], 1);
  const owner = history.view(id, 1).runs[0].id;
  save(id, '_autosave2.zip', 'two', 102);
  history.sync(id, 1);
  assert.throws(db.transaction(() => {
    history.release(id, 1, owner, 1);
    throw new Error('abort');
  }), /abort/);
  assert.equal(fs.readFileSync(history.pathFor(id, 1), 'utf8'), 'one');
  assert.deepEqual(history.view(id, 1).checkpoints[1].holds, [owner]);
  db.close();
});
