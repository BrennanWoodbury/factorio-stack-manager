import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db/index.js';

process.env.ADMIN_PASSWORD ??= 'test-only';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fsm-save-trees-'));
process.env.DATA_DIR = root;
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { serverFiles } = await import('../src/services/serverFiles.js');
const { SaveHistory } = await import('../src/services/saveHistory.js');
const { knownSaveOrigins, recordSaveOrigin, renameSaveOrigin } = await import('../src/services/saveOrigins.js');
const { savePoints, notePoint } = await import('../src/services/savePoints.js');

let n = 0;
function server() {
  const db = openDb(':memory:');
  const id = `t${++n}`;
  db.prepare("INSERT INTO servers(id, name, subdomain, game_port, rcon_port, rcon_password) VALUES (?, 'T', ?, 1, 2, 'pw')").run(id, id);
  return { db, id, history: new SaveHistory(db) };
}

/** Copy a file to a new inode with the same bytes and times, as moving the data folder does. */
function moveFile(file: string) {
  const stat = fs.statSync(file);
  const copy = file + '.moved';
  fs.copyFileSync(file, copy);
  fs.renameSync(copy, file);
  fs.utimesSync(file, stat.atime, stat.mtime);
}

test('a server\'s history starts in a tree named after the server, and every run belongs to it', () => {
  const { db, id, history } = server();
  const view = history.view(id, 5);
  assert.equal(view.trees.length, 1);
  assert.deepEqual({ name: view.trees[0].name, origin: view.trees[0].origin }, { name: 'T', origin: 'created' });
  assert.equal(view.currentTree, view.trees[0].id);
  assert.deepEqual(view.runs.map((r) => r.treeId), [view.currentTree]);
  db.close();
});

test('an upload or new world starts its own tree; switching back plays that tree\'s newest run', () => {
  const { db, id, history } = server();
  serverFiles.writeSave(id, '_autosave1', Buffer.from('original progress'));
  const original = history.view(id, 5);
  const { tree, run } = history.startTree(id, 'Uploaded friends-base', 'uploaded', 'Upload friends-base');
  serverFiles.writeSave(id, '_autosave2', Buffer.from('friends progress'));
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(serverFiles.savePath(id, '_autosave2'), later, later);
  const view = history.view(id, 5);
  assert.equal(view.currentTree, tree);
  assert.deepEqual(view.trees.map((t) => t.origin), ['uploaded', 'created']);
  assert.equal(view.checkpoints.find((c) => c.serial === 2)?.runId, run, 'new autosaves go to the new tree');
  assert.equal(view.checkpoints.find((c) => c.serial === 1)?.runId, original.runs[0].id, 'the old tree keeps its own');

  history.switchTree(id, original.currentTree);
  assert.equal(history.currentRun(id).id, original.runs[0].id);
  assert.throws(() => history.switchTree(id, 999), /Timeline/);
  db.close();
});

test('notes and names on trees and runs', () => {
  const { db, id, history } = server();
  const { currentTree, runs } = history.view(id, 5);
  history.setTreeName(id, currentTree, 'Main base');
  history.setTreeNote(id, currentTree, 'Since launch');
  history.setRunNote(id, runs[0].id, 'before biters');
  const view = history.view(id, 5);
  assert.deepEqual({ name: view.trees[0].name, note: view.trees[0].note }, { name: 'Main base', note: 'Since launch' });
  assert.equal(view.runs[0].note, 'before biters');
  assert.throws(() => history.setRunNote(id, 999, 'x'), /Branch/);
  db.close();
});

test('an autosave is archived once, and moving the data folder doesn\'t archive it again', () => {
  const { db, id, history } = server();
  serverFiles.writeSave(id, '_autosave1', Buffer.from('progress'));
  assert.equal(history.view(id, 5).checkpoints.length, 1);
  moveFile(serverFiles.savePath(id, '_autosave1'));
  assert.equal(history.view(id, 5).checkpoints.length, 1);
  assert.equal(history.serialForSlot(id, '_autosave1'), 1);
  db.close();
});

test('labels are kept by name: moving the folder keeps them, renaming moves them, deleting forgets them', () => {
  const { db, id } = server();
  serverFiles.writeSave(id, 'friends', Buffer.from('upload'));
  recordSaveOrigin(db, id, 'friends', 'uploaded', { tree: 4, note: 'from Sam' });
  moveFile(serverFiles.savePath(id, 'friends'));
  assert.equal(knownSaveOrigins(db, id).get('friends'), 'uploaded');
  assert.deepEqual({ ...savePoints(db, id).get('friends'), at: null, stamp: null }, { kind: 'uploaded', tree: 4, run: null, after: null, note: 'from Sam', at: null, stamp: null });

  notePoint(db, id, 'friends', 'from Sam, day 3');
  renameSaveOrigin(db, id, 'friends', 'friends-base');
  assert.equal(savePoints(db, id).get('friends-base')?.note, 'from Sam, day 3');
  assert.equal(savePoints(db, id).has('friends'), false);
  recordSaveOrigin(db, id, 'friends-base', null);
  assert.equal(savePoints(db, id).size, 0);
  db.close();
});
