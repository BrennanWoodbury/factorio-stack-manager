import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';

/*
 * Restore points: restores of any point, Undo, uploads and new worlds as trees, Save now and
 * kept autosaves with provenance, deleting branches and trees, per-tree retention, crash
 * safety and recovery of an interrupted restore. The fake Docker behaves like Factorio where
 * it matters: a graceful stop writes what was being played back to the loaded file, and a
 * start loads the world file.
 */
process.env.ADMIN_PASSWORD ??= 'test-only';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fsm-restore-points-'));
const { openDb, kvSet } = await import('../src/db/index.js');
const { ServersRepo } = await import('../src/db/serversRepo.js');
const { ServerManager } = await import('../src/services/serverManager.js');
const { serverFiles } = await import('../src/services/serverFiles.js');
const { setAdvanced } = await import('../src/services/advancedSettings.js');
const { recordPoint, savePoints } = await import('../src/services/savePoints.js');
const { writeBundle, MANIFEST } = await import('../src/services/timelineBundle.js');

/** A save Factorio 2.1.25 wrote, holding `text` where the map would be, to tell saves apart. */
function world(text: string, version = [2, 1, 25, 0]): Buffer {
  const head = Buffer.alloc(8);
  version.forEach((n, i) => head.writeUInt16LE(n, i * 2));
  const zip = new AdmZip();
  zip.addFile('world/level-init.dat', Buffer.concat([head, Buffer.from(text)]));
  // A fixed time in the zip, so the same world is the same bytes whenever it's written.
  zip.getEntry('world/level-init.dat')!.header.time = new Date(2026, 0, 1);
  return zip.toBuffer();
}
const label = (file: string) => new AdmZip(fs.readFileSync(file)).getEntry('world/level-init.dat')!.getData().subarray(8).toString();

const profile = {
  imageId: 'img', gameVersion: '2.1.25', derived: true,
  mods: new Map([
    ['base', { name: 'base', version: '2.1.25', requires: [] }],
    ['space-age', { name: 'space-age', version: '2.1.25', requires: ['quality', 'elevated-rails'] }],
    ['quality', { name: 'quality', version: '2.1.25', requires: [] }],
    ['elevated-rails', { name: 'elevated-rails', version: '2.1.25', requires: [] }],
  ]),
};

/** A clock for file times, a second apart, so every write is newer than the last. */
let clock = Math.floor(Date.now() / 1000) - 100_000;
function stamp(file: string): void {
  clock += 2;
  fs.utimesSync(file, clock, clock);
}

function harness() {
  const db = openDb(':memory:');
  const repo = new ServersRepo(db);
  const game = { running: false, playing: '', exitCode: 0 };
  const manager = new ServerManager(
    db, repo,
    { allocatePair: () => ({ gamePort: 34197, rconPort: 27015 }), reallocate: () => 27016, releaseServerPorts: () => {} } as never,
    {
      ensureNetwork: async () => {},
      runOneShot: async (row: { id: string }, _dir: string, args: string[]) => {
        const file = serverFiles.savePath(row.id, path.basename(args[1], '.zip'));
        fs.writeFileSync(file, world('fresh map'));
        stamp(file);
        return { exitCode: 0, logs: '' };
      },
      status: async () => ({ running: game.running, exists: true, containerId: 'c1', exitCode: game.exitCode }),
      logs: async () => 'Hosting game at IP ADDR',
      hostPortsInUse: async () => new Set<number>(),
      stop: async (id: string) => {
        if (!game.running) return;
        // Factorio writes its world back to the file it loaded.
        const file = serverFiles.savePath(id, repo.getById(id)!.save_name);
        fs.writeFileSync(file, world(game.playing));
        stamp(file);
        game.running = false;
      },
      remove: async () => {},
      createContainer: async () => 'c1',
      start: async (id: string) => {
        game.running = true;
        game.exitCode = 0;
        game.playing = label(serverFiles.savePath(id, repo.getById(id)!.save_name));
      },
    } as never,
    { createServerSrv: async () => {} } as never,
    {
      disconnect: () => {},
      // `/save <dir>/world`: Factorio writes the game being played there.
      send: async (row: { id: string }, command: string) => {
        const name = /^\/save (.+)$/.exec(command)?.[1];
        if (name) fs.writeFileSync(path.join(serverFiles.savesDir(row.id), name + '.zip'), world(game.playing));
        return name ? `Saving map to ${name}` : '';
      },
    } as never,
    {} as never,
    { installedMods: () => [], downloadMissing: async () => [] } as never,
    { forServer: async () => profile, peekImage: async () => profile } as never,
  );
  return { db, repo, manager, game };
}

async function server(h: ReturnType<typeof harness>, subdomain = 'srv') {
  const draft = await h.manager.createDraft({ source: 'save' });
  serverFiles.ensureDirs(draft.id);
  const file = serverFiles.savePath(draft.id, 'world');
  fs.writeFileSync(file, world('day 0'));
  stamp(file);
  h.repo.update(draft.id, { lifecycle: 'active', subdomain, dns_enabled: 0, save_name: 'world', generate_new_save: 0 } as never);
  await h.manager.start(draft.id);
  return draft.id;
}

/** Play on: Factorio autosaves `text` to its next slot, and that's the game state now. */
function autosave(h: ReturnType<typeof harness>, id: string, text: string) {
  h.game.playing = text;
  const slots = fs.readdirSync(serverFiles.savesDir(id)).filter((f) => /^_autosave\d+\.zip$/.test(f)).length;
  const file = serverFiles.savePath(id, `_autosave${slots + 1}`);
  fs.writeFileSync(file, world(text));
  stamp(file);
  return h.manager.history(id).checkpoints[0].serial;
}

const worldOf = (h: ReturnType<typeof harness>, id: string) => label(serverFiles.savePath(id, h.repo.getById(id)!.save_name));

test('restoring an autosave of the run being played keeps the world it leaves and forks the later autosaves', async () => {
  const h = harness();
  const id = await server(h);
  const a1 = autosave(h, id, 'day 1');
  const a2 = autosave(h, id, 'day 2');
  h.game.playing = 'day 2 and a bit';
  const leaving = h.manager.history(id).runs[0].id;

  const result = await h.manager.restorePoint(id, { serial: a1 }, { reason: 'biters wrecked the north wall' });
  assert.equal(worldOf(h, id), 'day 1', 'the world file is the autosave');
  assert.equal(h.game.running, true, 'and the server plays it');
  assert.ok(result.kept?.startsWith('before-restore-'));
  assert.equal(label(serverFiles.savePath(id, result.kept!)), 'day 2 and a bit', 'the world left is kept, with its unsaved progress');
  const point = savePoints(h.db, id).get(result.kept!)!;
  assert.deepEqual({ kind: point.kind, run: point.run, after: point.after }, { kind: 'before-restore', run: leaving, after: a2 });

  assert.ok(!h.manager.restorePointsView(id).points.some((p) => p.name.startsWith('_autosave')), 'autosave slots show only as archived autosaves');
  const history = h.manager.history(id);
  const run = history.runs[0];
  assert.equal(run.sourceSerial, a1);
  assert.equal(run.note, 'biters wrecked the north wall', 'the reason is the new run\'s note');
  const said = h.db.prepare<{ message: string }>("SELECT message FROM server_events WHERE server_id = ? AND kind = 'restore' ORDER BY id DESC").get(id)?.message;
  assert.equal(said, `Restored autosave #${a1}: biters wrecked the north wall.`);
  assert.equal(run.treeId, history.currentTree);
  const held = history.checkpoints.filter((c) => c.holds.includes(run.id)).map((c) => c.serial);
  assert.ok(held.includes(a2), 'the autosaves after it are its fork');
  assert.ok(held.includes(a1), 'and the autosave it starts from is kept by it too');
});

test('Undo puts back the world a restore replaced, until anything is played', async () => {
  const h = harness();
  const id = await server(h);
  const a1 = autosave(h, id, 'day 1');
  autosave(h, id, 'day 2');
  await h.manager.restorePoint(id, { serial: a1 });
  assert.ok(h.manager.undoInfo(id));
  await h.manager.undoRestore(id);
  assert.equal(worldOf(h, id), 'day 2');
  assert.equal(h.manager.restorePointsView(id).points.filter((p) => p.kind === 'before-restore').length, 1, 'undo keeps no second copy of an unplayed world');

  await h.manager.restorePoint(id, { serial: a1 });
  assert.ok(h.manager.undoInfo(id));
  autosave(h, id, 'played on');
  assert.equal(h.manager.undoInfo(id), null, 'the first autosave of the restored run ends Undo, even while running');
  await h.manager.stop(id);
  assert.equal(h.manager.undoInfo(id), null);
  await assert.rejects(h.manager.undoRestore(id), /no restore to undo/);
});

test('a point from another run keeps the whole run left; an upload switches trees and back', async () => {
  const h = harness();
  const id = await server(h);
  const a1 = autosave(h, id, 'day 1');
  autosave(h, id, 'day 2');
  await h.manager.restorePoint(id, { serial: a1 });
  const branch = h.manager.history(id).runs[0].id;
  autosave(h, id, 'branch day 3');
  const original = h.manager.history(id).runs.find((r) => r.id !== branch)!;
  const a2 = h.manager.history(id).checkpoints.find((c) => c.runId === original.id && c.serial !== a1)!.serial;

  await h.manager.restorePoint(id, { serial: a2 });
  const after = h.manager.history(id);
  const held = after.checkpoints.filter((c) => c.holds.includes(after.runs[0].id));
  assert.deepEqual(held.filter((c) => c.serial !== a2).map((c) => c.runId), [branch], 'the whole branch left is held');
  assert.ok(held.some((c) => c.serial === a2), 'and so is the autosave the new branch starts from');

  const originalTree = after.currentTree;
  const up = await h.manager.uploadPoint(id, 'friends', world('friends base'), false);
  assert.equal(h.manager.history(id).currentTree, originalTree, 'an upload waits as its own tree');
  assert.equal(h.manager.history(id).trees.find((t) => t.id === up.tree)?.name, 'friends', 'named just as it was uploaded');
  assert.equal(savePoints(h.db, id).get('friends')?.tree, up.tree);
  await h.manager.restorePoint(id, { save: 'friends' });
  const switched = h.manager.history(id);
  assert.equal(switched.currentTree, up.tree);
  assert.equal(worldOf(h, id), 'friends base');
  assert.equal(label(serverFiles.savePath(id, 'friends')), 'friends base', 'the upload itself is never played');
  autosave(h, id, 'friends day 1');
  assert.equal(h.manager.history(id).checkpoints[0].runId, switched.runs[0].id);

  const back = h.manager.restorePointsView(id).points.find((p) => p.kind === 'before-restore' && p.tree === originalTree)!;
  await h.manager.restorePoint(id, { save: back.name });
  assert.equal(h.manager.history(id).currentTree, originalTree);
});

test('an upload with switch plays it at once; a name taken is refused', async () => {
  const h = harness();
  const id = await server(h);
  await h.manager.uploadPoint(id, 'base', world('uploaded'), true);
  assert.equal(worldOf(h, id), 'uploaded');
  await assert.rejects(h.manager.uploadPoint(id, 'base', world('again'), false), /already exists/);
  await assert.rejects(h.manager.uploadPoint(id, 'junk', Buffer.from('not a zip'), false), /isn't a Factorio save/);
});

test('New world plays a fresh map in a tree of its own and keeps the world it leaves', async () => {
  const h = harness();
  const id = await server(h);
  autosave(h, id, 'day 1');
  const before = h.manager.history(id).currentTree;
  const { name, tree } = await h.manager.newWorldTree(id, 'fresh');
  const view = h.manager.restorePointsView(id);
  assert.equal(view.currentTree, tree);
  assert.notEqual(tree, before);
  assert.equal(worldOf(h, id), 'fresh map');
  assert.equal(savePoints(h.db, id).get(name)?.kind, 'starting');
  const kept = view.points.find((p) => p.kind === 'before-new-world')!;
  assert.equal(kept.tree, before);
  assert.equal(label(serverFiles.savePath(id, kept.name)), 'day 1');
  assert.equal(h.game.running, true);
});

test('a new server can go back to its starting world, which is never changed by playing', async () => {
  const h = harness();
  const { id } = await h.manager.createDraft({ source: 'generate', name: 'Nauvis', subdomain: 'nauvis' });
  const made = path.join(os.tmpdir(), `made-${id}.zip`);
  fs.writeFileSync(made, world('day 0'));
  h.manager.keepTestedWorld(id, made);
  await h.manager.finalize(id);
  await h.manager.start(id);
  autosave(h, id, 'day 1');
  const tree = h.manager.history(id).currentTree;

  await h.manager.restorePoint(id, { save: 'starting-world' });
  assert.equal(worldOf(h, id), 'day 0');
  assert.equal(h.manager.history(id).currentTree, tree, 'still its own timeline');
  h.game.playing = 'day 1 again';
  await h.manager.stop(id);
  assert.equal(label(serverFiles.savePath(id, 'starting-world')), 'day 0');
  assert.deepEqual(h.manager.restorePointsView(id).points.map((p) => [p.kind, p.tree]).sort(), [['before-restore', tree], ['starting', tree]]);
});

test('a New world on a server that has never started is kept once, not again as a starting world', async () => {
  const h = harness();
  const { id } = await h.manager.createDraft({ source: 'generate', name: 'Unstarted', subdomain: 'unstarted' });
  await h.manager.finalize(id);
  const { name, tree } = await h.manager.newWorldTree(id, 'fresh');
  await h.manager.scanHistory({ captureAutosaves: false });
  const view = h.manager.restorePointsView(id);
  assert.deepEqual(view.points.map((p) => ({ name: p.name, kind: p.kind, tree: p.tree })), [{ name, kind: 'starting', tree }]);
});

test('New world leaves one copy of the new map and one of the world it left, each in its timeline', async () => {
  const h = harness();
  const id = await server(h);
  const before = h.manager.history(id).currentTree;
  const { tree } = await h.manager.newWorldTree(id, 'second');
  await h.manager.scanHistory({ captureAutosaves: false });
  assert.deepEqual(h.manager.restorePointsView(id).points.map((p) => [p.kind, p.tree]).sort(), [['before-new-world', before], ['starting', tree]]);
});

test('Save now records where it came from', async () => {
  const h = harness();
  const id = await server(h);
  const a1 = autosave(h, id, 'day 1');
  await h.manager.stop(id);
  await h.manager.captureSave(id, 'before-rails');
  const run = h.manager.history(id).runs[0].id;
  const saved = savePoints(h.db, id).get('before-rails')!;
  assert.deepEqual({ kind: saved.kind, run: saved.run, after: saved.after }, { kind: 'saved', run, after: a1 });

});

test('deleting a branch frees what only it keeps; the run being played and the current tree can\'t be deleted', async () => {
  const h = harness();
  const id = await server(h);
  const a1 = autosave(h, id, 'day 1');
  autosave(h, id, 'day 2');
  await h.manager.restorePoint(id, { serial: a1 });
  const branchRun = h.manager.history(id).runs[0].id;
  autosave(h, id, 'branch day 2');
  await h.manager.stop(id);
  await h.manager.captureSave(id, 'branch-save');
  const original = h.manager.history(id).runs.find((r) => r.sourceSerial === null)!;
  const a2 = h.manager.history(id).checkpoints.find((c) => c.runId === original.id && c.serial !== a1)!.serial;
  await h.manager.restorePoint(id, { serial: a2 });

  const summary = h.manager.branchSummary(id, branchRun);
  // Its own points: Save now in it, and the copy of it the restore that left it kept.
  assert.deepEqual(summary.points.map((p) => p.replace(/-\d{4}-\d\d-\d\d-\d{4}(-\d+)?$/, '')).sort(), ['before-restore', 'branch-save']);
  assert.ok(summary.autosaves >= 1 && summary.bytes > 0);
  h.manager.deleteBranch(id, branchRun);
  const after = h.manager.history(id);
  assert.equal(after.runs.some((r) => r.id === branchRun), false);
  assert.equal(serverFiles.saveExists(id, 'branch-save'), false);
  assert.ok(after.checkpoints.some((c) => c.serial === a1), 'the autosave the branch came from stays');
  assert.throws(() => h.manager.deleteBranch(id, after.runs[0].id), /plays now/);
  assert.throws(() => h.manager.deleteTree(id, after.currentTree), /plays now/);

  const up = await h.manager.uploadPoint(id, 'other', world('other'), false);
  assert.deepEqual(h.manager.treeSummary(id, up.tree).points, ['other']);
  h.manager.deleteTree(id, up.tree);
  assert.equal(serverFiles.saveExists(id, 'other'), false);
  assert.equal(h.manager.history(id).trees.some((t) => t.id === up.tree), false);
});

test('Keep only this branch prunes the world to the line from its start to the run being played', async () => {
  const h = harness();
  const id = await server(h);
  const a1 = autosave(h, id, 'day 1');
  const a2 = autosave(h, id, 'day 2');
  const a3 = autosave(h, id, 'day 3');
  // A branch from #2 that's left again, then the branch from #1 that is kept.
  await h.manager.restorePoint(id, { serial: a2 }, { reason: 'try east' });
  const east = h.manager.history(id).runs[0].id;
  autosave(h, id, 'east day 3');
  await h.manager.stop(id);
  await h.manager.captureSave(id, 'east-save');
  await h.manager.restorePoint(id, { serial: a1 }, { reason: 'go west' });
  const west = h.manager.history(id).runs[0].id;
  const w1 = autosave(h, id, 'west day 2');
  const up = await h.manager.uploadPoint(id, 'other', world('other'), false);

  const plan = h.manager.restorePointsView(id).prune;
  assert.equal(plan.runs, 1, 'the east branch');
  assert.deepEqual(plan.points.map((p) => p.replace(/-\d{4}-\d\d-\d\d-\d{4}(-\d+)?$/, '')).sort(), ['before-restore', 'before-restore', 'east-save']);
  const result = await h.manager.keepOnlyThisBranch(id);
  assert.match(result.saved, /^kept-\d{4}-\d\d-\d\d$/);
  assert.equal(label(serverFiles.savePath(id, result.saved)), 'west day 2', 'the world as it was is kept first');

  const after = h.manager.history(id);
  const inTree = after.runs.filter((r) => r.treeId === after.currentTree);
  assert.deepEqual(inTree.map((r) => r.id), [west], 'one branch is left: the one being played, with the line before it merged in');
  assert.deepEqual({ source: inTree[0].source, from: inTree[0].sourceSerial, note: inTree[0].note }, { source: 'Start', from: null, note: 'go west' });
  const kept = after.checkpoints.filter((c) => c.runId === west).map((c) => c.serial).sort((x, y) => x - y);
  assert.deepEqual(kept, [a1, w1], 'up to #1 from before, where it went back to, then its own');
  assert.ok(!after.checkpoints.some((c) => c.serial === a2 || c.serial === a3));
  assert.equal(serverFiles.saveExists(id, 'east-save'), false);
  assert.equal(serverFiles.saveExists(id, 'other'), true, 'other worlds are untouched');
  assert.ok(after.trees.some((t) => t.id === up.tree));
  assert.equal(h.manager.restorePointsView(id).prune.runs + h.manager.restorePointsView(id).prune.autosaves, 0, 'nothing left to prune');
  await assert.rejects(h.manager.keepOnlyThisBranch(id), /nothing besides this branch/);
});

test('Keep only this branch deletes nothing when the saves changed after its dialog opened, and the plan shown now goes through', async () => {
  const h = harness();
  const id = await server(h);
  const a1 = autosave(h, id, 'day 1');
  const a2 = autosave(h, id, 'day 2');
  await h.manager.restorePoint(id, { serial: a1 }, { reason: 'go back' });
  autosave(h, id, 'back day 2');
  const shown = h.manager.restorePointsView(id).prune;
  assert.ok(shown.plan, 'the dialog gets a plan to send back');

  // Meanwhile, in another tab: a save by name, a restore to another branch, a stop.
  await h.manager.stop(id);
  await h.manager.captureSave(id, 'SaveFromOtherTab');
  await h.manager.restorePoint(id, { serial: a2 }, { reason: 'other tab' });
  await h.manager.stop(id);
  const files = () => fs.readdirSync(serverFiles.savesDir(id)).sort();
  const before = { files: files(), autosaves: h.manager.history(id).checkpoints.map((c) => c.serial), runs: h.manager.history(id).runs.map((r) => r.id) };

  await assert.rejects(h.manager.keepOnlyThisBranch(id, shown.plan), (err: { status: number; message: string }) =>
    err.status === 409 && /saves changed since you looked, so nothing was deleted/.test(err.message));
  assert.deepEqual({ files: files(), autosaves: h.manager.history(id).checkpoints.map((c) => c.serial), runs: h.manager.history(id).runs.map((r) => r.id) }, before,
    'nothing is deleted, and no kept- save is made');

  const now = h.manager.restorePointsView(id).prune;
  assert.notEqual(now.plan, shown.plan);
  assert.ok(now.points.includes('SaveFromOtherTab'), 'the new plan lists the save made meanwhile');
  await h.manager.keepOnlyThisBranch(id, now.plan);
  assert.equal(serverFiles.saveExists(id, 'SaveFromOtherTab'), false, 'what the new plan listed is deleted');
  assert.equal(h.manager.restorePointsView(id).prune.plan, '', 'nothing left to prune');
});

test('the plan Keep only this branch shows stays the same until the saves change', async () => {
  const h = harness();
  const id = await server(h);
  const a1 = autosave(h, id, 'day 1');
  autosave(h, id, 'day 2');
  await h.manager.restorePoint(id, { serial: a1 }, { reason: 'go back' });
  const first = h.manager.restorePointsView(id).prune.plan;
  assert.equal(h.manager.restorePointsView(id).prune.plan, first);
  autosave(h, id, 'back day 2');
  assert.equal(h.manager.restorePointsView(id).prune.plan, first, 'an autosave in the branch kept deletes nothing more');
  await h.manager.stop(id);
  await h.manager.captureSave(id, 'kept-anyway');
  assert.equal(h.manager.restorePointsView(id).prune.plan, first, 'nor does a save in the branch kept');
});

test('Keep only this branch on a straight line of restores merges it into one branch, saves made along it included', async () => {
  const h = harness();
  const id = await server(h);
  autosave(h, id, 'day 1');
  const a2 = autosave(h, id, 'day 2');
  await h.manager.restorePoint(id, { serial: a2 }, { reason: 'again' });
  const b1 = autosave(h, id, 'again day 3');
  await h.manager.stop(id);
  await h.manager.captureSave(id, 'mid-line');
  await h.manager.restorePoint(id, { serial: b1 }, { reason: 'once more' });
  const playing = h.manager.history(id).runs[0].id;
  assert.equal(h.manager.restorePointsView(id).prune.merges, 2);
  h.manager.setRun(id, playing, { name: 'Megabase' });
  const { saved } = await h.manager.keepOnlyThisBranch(id);
  assert.equal(savePoints(h.db, id).get(saved)?.run, playing, 'the save it makes sits in the branch kept');
  const tree = h.manager.history(id).trees.find((t) => t.id === h.manager.history(id).currentTree)!;
  assert.equal(tree.name, 'Megabase', 'the branch kept names the timeline');
  const after = h.manager.history(id);
  assert.deepEqual(after.runs.filter((r) => r.treeId === after.currentTree).map((r) => r.id), [playing]);
  assert.equal(savePoints(h.db, id).get('mid-line')?.run, playing, 'a save made along the line moves with it');
  assert.equal(h.manager.restorePointsView(id).prune.merges, 0, 'nothing left to merge');
});

test('a save is renamed with its label and Undo; the world being played and taken names are refused; branches take names', async () => {
  const h = harness();
  const id = await server(h);
  const a1 = autosave(h, id, 'day 1');
  const { kept } = await h.manager.restorePoint(id, { serial: a1 }, { reason: 'oops' });
  h.manager.renameSave(id, kept!, 'before-the-oops');
  assert.equal(serverFiles.saveExists(id, 'before-the-oops'), true);
  assert.equal(serverFiles.saveExists(id, kept!), false);
  assert.equal(savePoints(h.db, id).get('before-the-oops')?.kind, 'before-restore');
  assert.deepEqual(h.manager.undoInfo(id), { point: 'before-the-oops' }, 'Undo follows the rename');
  await h.manager.uploadPoint(id, 'taken', world('x'), false);
  assert.throws(() => h.manager.renameSave(id, 'before-the-oops', 'taken'), /already exists/);
  assert.throws(() => h.manager.renameSave(id, 'world', 'other'), /keeps its name/);

  const run = h.manager.history(id).runs[0].id;
  h.manager.setRun(id, run, { name: ' West expansion ', note: 'more iron' });
  assert.deepEqual({ name: h.manager.history(id).runs[0].name, note: h.manager.history(id).runs[0].note }, { name: 'West expansion', note: 'more iron' });
  h.manager.setRun(id, run, { name: '' });
  assert.equal(h.manager.history(id).runs[0].name, '', 'an empty name puts back the default');
});

test('retention keeps the newest autosaves of each tree, and never fewer than five', async () => {
  const h = harness();
  const id = await server(h);
  setAdvanced(h.db, { autosavesKeptPerTree: 5 });
  for (let i = 1; i <= 8; i++) autosave(h, id, `old ${i}`);
  await h.manager.uploadPoint(id, 'second', world('second'), true);
  for (let i = 1; i <= 3; i++) autosave(h, id, `new ${i}`);
  const view = h.manager.history(id);
  const kept = (tree: number) => view.checkpoints.filter((c) => c.available && view.runs.find((r) => r.id === c.runId)?.treeId === tree && !c.holds.length).length;
  assert.equal(kept(view.currentTree), 3, 'a young tree keeps all it has');
  const old = view.trees.find((t) => t.id !== view.currentTree)!.id;
  const oldAll = view.checkpoints.filter((c) => c.available && view.runs.find((r) => r.id === c.runId)?.treeId === old).length;
  assert.equal(oldAll, 5, 'the tree left keeps what it had: a switch holds its run whole');
});

test('the autosave a branch starts from never ages out while the branch exists', async () => {
  const h = harness();
  const id = await server(h);
  setAdvanced(h.db, { autosavesKeptPerTree: 5 });
  const a1 = autosave(h, id, 'day 1');
  const a2 = autosave(h, id, 'day 2');
  await h.manager.restorePoint(id, { serial: a1 });
  const branch = h.manager.history(id).runs[0].id;
  for (let i = 1; i <= 6; i++) autosave(h, id, `branch day ${i}`);
  const view = h.manager.history(id);
  const source = view.checkpoints.find((c) => c.serial === a1)!;
  assert.equal(source.available, true, 'the branch still starts from an autosave you can restore');
  assert.deepEqual(source.holds, [branch], 'kept by the branch that starts from it');
  assert.equal(view.checkpoints.find((c) => c.serial === a2)?.available, true, 'the fork left stays too');
  assert.equal(view.checkpoints.filter((c) => c.available && !c.holds.length && !c.pinned).length, 5, 'the branch keeps its newest 5');

  // Once the branch is gone, the autosave it started from ages out like the rest.
  await h.manager.restorePoint(id, { serial: a2 });
  h.manager.deleteBranch(id, branch);
  for (let i = 1; i <= 5; i++) autosave(h, id, `day 2 again ${i}`);
  const after = h.manager.history(id).checkpoints.find((c) => c.serial === a1)!;
  assert.deepEqual({ available: after.available, holds: after.holds }, { available: false, holds: [] });
});

test('a pinned autosave never ages out; unpinned, it ages out like the rest', async () => {
  const h = harness();
  const id = await server(h);
  setAdvanced(h.db, { autosavesKeptPerTree: 5 });
  const first = autosave(h, id, 'day 1');
  h.manager.pinAutosave(id, first, true);
  for (let i = 2; i <= 9; i++) autosave(h, id, `day ${i}`);
  const view = h.manager.history(id);
  assert.equal(view.checkpoints.find((c) => c.serial === first)?.available, true);
  assert.equal(view.checkpoints.find((c) => c.serial === first)?.pinned, true);
  h.manager.pinAutosave(id, first, false);
  assert.equal(h.manager.history(id).checkpoints.find((c) => c.serial === first)?.available, false);
});

test('a save added by hand, and an old backup, each become a timeline of their own', async () => {
  const h = harness();
  const id = await server(h);
  fs.writeFileSync(serverFiles.savePath(id, 'by-hand'), world('by hand'));
  fs.mkdirSync(path.join(serverFiles.localDir(id), 'backups'), { recursive: true });
  fs.writeFileSync(serverFiles.backupPath(id, 'world__manual-2026-01-01T00-00-00Z'), world('old backup'));
  fs.writeFileSync(serverFiles.backupPath(id, 'world__auto-2026-01-02T00-00-00-000Z'), world('old scheduled'));
  h.manager.adoptLooseSaves(id);
  const view = h.manager.restorePointsView(id);
  assert.deepEqual(serverFiles.listBackups(id), [], 'old backups move into the saves');
  const byHand = view.points.find((p) => p.name === 'by-hand')!;
  const backup = view.points.find((p) => p.kind === 'backup')!;
  const scheduled = view.points.find((p) => p.kind === 'old-scheduled')!;
  assert.equal(byHand.kind, 'added-by-hand');
  assert.equal(scheduled.name, 'world__auto-2026-01-02T00-00-00-000Z');
  assert.equal(label(serverFiles.savePath(id, scheduled.name)), 'old scheduled');
  const trees = [byHand.tree, backup.tree, scheduled.tree];
  assert.ok(trees.every((tree) => tree !== null));
  assert.equal(new Set(trees).size, 3, 'each its own timeline');
  assert.equal(label(serverFiles.savePath(id, backup.name)), 'old backup');
  h.manager.adoptLooseSaves(id);
  assert.equal(h.manager.restorePointsView(id).trees.length, view.trees.length, 'adopted once');
});

test('a save Factorio is still writing is never listed or given a timeline', async () => {
  const h = harness();
  const id = await server(h);
  const before = h.manager.restorePointsView(id).trees.length;
  for (const name of ['_autosave3.tmp', 'my-world.tmp']) fs.writeFileSync(serverFiles.savePath(id, name), 'half a zip');
  h.manager.adoptLooseSaves(id);
  const view = h.manager.restorePointsView(id);
  assert.equal(view.trees.length, before);
  assert.equal(view.points.some((p) => p.name.endsWith('.tmp')), false);
  assert.equal(serverFiles.listSaves(id).some((s) => s.name.endsWith('.tmp')), false);
  assert.ok(fs.existsSync(serverFiles.savePath(id, '_autosave3.tmp')), 'the file is Factorio\'s, so it stays');
});

test('an uploaded save named like an unfinished one is kept under its real name, so it shows', async () => {
  const h = harness();
  const id = await server(h);
  const up = await h.manager.uploadPoint(id, '_rescued.tmp', world('rescued'), false);
  assert.equal(up.name, '_rescued');
  assert.ok(h.manager.restorePointsView(id).points.some((p) => p.name === '_rescued'));
});

test('a timeline FSM once made from an unfinished save is removed, and only that', async () => {
  const h = harness();
  const id = await server(h);
  fs.writeFileSync(serverFiles.savePath(id, 'by-hand'), world('by hand'));
  h.manager.adoptLooseSaves(id);
  const before = h.manager.restorePointsView(id).trees.map((t) => t.id);
  const tree = h.manager.saveHistory.createTree(id, '_autosave3.tmp', 'imported');
  recordPoint(h.db, id, '_autosave3.tmp', { kind: 'added-by-hand', tree });
  // A save by hand whose file went missing keeps its timeline: only unfinished saves are cleared.
  fs.rmSync(serverFiles.savePath(id, 'by-hand'));
  h.manager.adoptLooseSaves(id);
  assert.deepEqual(h.manager.restorePointsView(id).trees.map((t) => t.id), before);
  assert.equal(savePoints(h.db, id).has('_autosave3.tmp'), false);
  assert.equal(savePoints(h.db, id).has('by-hand'), true);
});

test('after a crash, a start picks up the newest autosave rather than the world as of the last stop', async () => {
  const h = harness();
  const id = await server(h);
  autosave(h, id, 'day 3');
  h.game.running = false;
  h.game.exitCode = 137;
  await h.manager.start(id);
  assert.equal(worldOf(h, id), 'day 3');
  assert.ok(h.manager.events?.length !== 0);
});

test('a restore FSM was stopped in the middle of is recorded if its file landed, and forgotten if not', async () => {
  const h = harness();
  const id = await server(h);
  const a1 = autosave(h, id, 'day 1');
  const runs = h.manager.history(id).runs.length;
  const world = serverFiles.savePath(id, 'world');
  const statOf = (f: string) => {
    const s = fs.statSync(f, { bigint: true });
    return `${s.size}:${s.mtimeNs / 1_000_000_000n}`;
  };
  kvSet(h.db, 'restore-intent:' + id, JSON.stringify({ tree: h.manager.history(id).currentTree, source: 'Autosave #1', after: a1, hold: [], stamp: statOf(world), kept: null }));
  h.manager.recoverRestores();
  assert.equal(h.manager.history(id).runs.length, runs + 1);

  kvSet(h.db, 'restore-intent:' + id, JSON.stringify({ tree: 1, source: 'Autosave #1', after: a1, hold: [], stamp: 'other', kept: null }));
  h.manager.recoverRestores();
  assert.equal(h.manager.history(id).runs.length, runs + 1);
});

test('a save too new for the server, or a stale view, is refused before anything changes', async () => {
  const h = harness();
  const id = await server(h);
  h.repo.update(id, { factorio_tag: '2.1.20' } as never);
  const file = serverFiles.savePath(id, 'newer');
  fs.writeFileSync(file, world('newer', [2, 1, 26, 0]));
  await assert.rejects(h.manager.restorePoint(id, { save: 'newer' }), /Saved in Factorio 2\.1\.26/);
  assert.equal(h.manager.restorePointsView(id).points.find((p) => p.name === 'newer')?.problem, 'Saved in Factorio 2.1.26; this server runs 2.1.20.');
  h.repo.update(id, { factorio_tag: 'stable' } as never);
  const a1 = autosave(h, id, 'day 1');
  await assert.rejects(h.manager.restorePoint(id, { serial: a1 }, { expected: { tree: 999, run: 1 } }), { code: 'HISTORY_CHANGED' });
  assert.equal(worldOf(h, id), 'day 0');
});

test('a labelled save picked as the world by hand keeps its label on a copy when a restore replaces the world', async () => {
  const h = harness();
  const id = await server(h);
  const a1 = autosave(h, id, 'day 1');
  await h.manager.stop(id);
  await h.manager.captureSave(id, 'mine');
  h.repo.update(id, { save_name: 'mine' } as never);
  await h.manager.restorePoint(id, { serial: a1 });
  assert.equal(label(serverFiles.savePath(id, 'mine-point')), 'day 1'.replace('day 1', label(serverFiles.savePath(id, 'mine-point'))));
  assert.equal(savePoints(h.db, id).has('mine'), false);
  assert.equal(savePoints(h.db, id).get('mine-point')?.kind, 'saved');
});

/* ------------------------------------------------------------------ *
 * Export and import
 * ------------------------------------------------------------------ */

let exports = 0;
/** Export a timeline to a file, as the browser downloads it. */
async function exportTo(h: ReturnType<typeof harness>, id: string, tree: number): Promise<string> {
  const { manifest, files } = await h.manager.timelineExport(id, tree);
  const file = path.join(process.env.DATA_DIR!, `export-${++exports}.zip`);
  const out = fs.createWriteStream(file);
  writeBundle(out, manifest, files);
  await new Promise((resolve, reject) => out.on('finish', resolve).on('error', reject));
  return file;
}

/** A timeline's shape, without the ids a server gives: branches by name, what each holds, and where it started. */
function shape(h: ReturnType<typeof harness>, id: string, tree: number) {
  const view = h.manager.restorePointsView(id);
  const runs = view.runs.filter((r) => r.treeId === tree).sort((a, b) => a.id - b.id);
  const autosaves = view.autosaves.filter((a) => runs.some((r) => r.id === a.runId)).sort((a, b) => a.serial - b.serial);
  const content = (serial: number | null) => {
    if (serial === null) return null;
    const a = view.autosaves.find((x) => x.serial === serial);
    return a?.available ? label(h.manager.checkpointDownload(id, serial)) : `aged out #${autosaves.findIndex((x) => x.serial === serial)}`;
  };
  return {
    tree: (({ name, note }) => ({ name, note }))(view.trees.find((t) => t.id === tree)!),
    branches: runs.map((r) => ({
      name: r.name, note: r.note, from: content(r.sourceSerial),
      autosaves: autosaves.filter((a) => a.runId === r.id).map((a) => ({ world: content(a.serial), pinned: a.pinned, held: a.holds.length > 0 })),
    })),
    saves: view.points.filter((p) => p.tree === tree).map((p) => ({
      world: label(serverFiles.savePath(id, p.name)), kind: p.kind, note: p.note,
      branch: runs.findIndex((r) => r.id === p.run), after: content(p.after),
    })).sort((a, b) => a.world.localeCompare(b.world)),
  };
}

test('a timeline exported and imported on another server comes back whole: branches, autosaves, saves, pins and notes', async () => {
  const h = harness();
  const id = await server(h);
  const a1 = autosave(h, id, 'day 1');
  autosave(h, id, 'day 2');
  await h.manager.captureSave(id, 'before the boss');
  autosave(h, id, 'day 3');
  await h.manager.restorePoint(id, { serial: a1 }, { reason: 'try the west route' });
  const west = autosave(h, id, 'west day 2');
  h.manager.pinAutosave(id, west, true);
  const tree = h.manager.history(id).currentTree;
  h.manager.setTree(id, tree, { name: 'Main base', note: 'since launch' });
  h.manager.setRun(id, h.manager.restorePointsView(id).currentRun, { name: 'West' });
  await h.manager.stop(id);
  const before = shape(h, id, tree);
  const file = await exportTo(h, id, tree);

  const other = harness();
  const target = await server(other, 'other');
  const playing = other.manager.history(target).currentTree;
  const result = await other.manager.importTimeline(target, file);
  assert.equal(other.manager.history(target).currentTree, playing, 'the server keeps playing what it played');
  const imported = other.manager.history(target).trees.find((t) => t.id === result.tree)!;
  assert.equal(imported.origin, 'imported');
  const after = shape(other, target, result.tree);
  const left = after.saves.find((s) => s.world === 'west day 2');
  assert.ok(left && left.kind === 'before-restore', 'the world, stopped, comes along as Left off here');
  assert.deepEqual({ ...after, saves: after.saves.filter((s) => s !== left) }, before);
  const said = other.db.prepare<{ message: string }>("SELECT message FROM server_events WHERE server_id = ? ORDER BY id DESC").get(target)?.message;
  assert.equal(said, 'Imported the timeline Main base: 2 branches, 4 autosaves and 3 saves.');
});

test('while the server runs, the world it plays stays out of the export; its newest autosave stands in', async () => {
  const h = harness();
  const id = await server(h);
  const tree = h.manager.history(id).currentTree;
  await assert.rejects(h.manager.timelineExport(id, tree), /no saves to export yet/, 'nothing to export before its first autosave');
  autosave(h, id, 'day 1');
  const { manifest } = await h.manager.timelineExport(id, tree);
  assert.deepEqual(manifest.saves, []);
  assert.equal(manifest.autosaves.length, 1);
  await h.manager.stop(id);
  assert.deepEqual((await h.manager.timelineExport(id, tree)).manifest.saves.map((s) => s.kind), ['before-restore']);
});

test('importing on the same server keeps both; taken save names get a number', async () => {
  const h = harness();
  const id = await server(h);
  await h.manager.uploadPoint(id, 'friends', world('friends base'), false);
  const tree = h.manager.history(id).trees.find((t) => t.name === 'friends')!.id;
  const file = await exportTo(h, id, tree);
  const { tree: copy } = await h.manager.importTimeline(id, file);
  const names = h.manager.restorePointsView(id).points.filter((p) => p.tree === copy).map((p) => p.name);
  assert.deepEqual(names, ['friends-2']);
  assert.equal(label(serverFiles.savePath(id, 'friends')), 'friends base', 'the original stays as it was');
});

test('a damaged or foreign export is refused and adds nothing', async () => {
  const h = harness();
  const id = await server(h);
  autosave(h, id, 'day 1');
  await h.manager.captureSave(id, 'kept');
  const file = await exportTo(h, id, h.manager.history(id).currentTree);
  const state = () => ({
    trees: h.manager.history(id).trees.length,
    saves: fs.readdirSync(serverFiles.savesDir(id)).sort(),
    autosaves: h.manager.history(id).checkpoints.length,
    folder: fs.readdirSync(serverFiles.localDir(id)).sort(),
  });
  const before = state();

  // A save in it that isn't one.
  const broken = new AdmZip(fs.readFileSync(file));
  const entry = broken.getEntries().find((e) => e.entryName.startsWith('saves/'))!;
  broken.updateFile(entry, Buffer.from('not a save'));
  const brokenFile = file + '.broken.zip';
  fs.writeFileSync(brokenFile, broken.toBuffer());
  await assert.rejects(h.manager.importTimeline(id, brokenFile), /damaged|export/);
  assert.deepEqual(state(), before);

  // A manifest that names a branch it doesn't list.
  const odd = new AdmZip(fs.readFileSync(file));
  const manifest = JSON.parse(odd.getEntry(MANIFEST)!.getData().toString());
  manifest.autosaves[0].branch = 999;
  odd.updateFile(MANIFEST, Buffer.from(JSON.stringify(manifest)));
  const oddFile = file + '.odd.zip';
  fs.writeFileSync(oddFile, odd.toBuffer());
  await assert.rejects(h.manager.importTimeline(id, oddFile), /doesn't add up|isn't a timeline export/);

  // Not an export at all: a save.
  const save = path.join(process.env.DATA_DIR!, 'just-a-save.zip');
  fs.writeFileSync(save, world('day 9'));
  await assert.rejects(h.manager.importTimeline(id, save), /isn't a timeline export/);
  assert.deepEqual(state(), before);
});

/* ------------------------------------------------------------------ *
 * Random sequences
 *
 * Seeded runs of everything a server's saves go through, with what must always hold checked
 * after every step. Kept as a permanent test (decision 16 of the restore points plan).
 * ------------------------------------------------------------------ */

function rng(seed: number) {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    return x / 0x7fffffff;
  };
}

for (const seed of [1, 7, 42]) {
  test(`random sequence ${seed}: the world, autosaves, points and trees stay consistent`, async () => {
    const h = harness();
    const id = await server(h, `fuzz${seed}`);
    setAdvanced(h.db, { autosavesKeptPerTree: 5 });
    const random = rng(seed);
    const pick = <T>(xs: T[]) => xs[Math.floor(random() * xs.length)];
    let n = 0;
    for (let step = 0; step < 60; step++) {
      const view = h.manager.restorePointsView(id);
      const op = pick(['autosave', 'autosave', 'autosave', 'restore-autosave', 'restore-point', 'save', 'upload', 'new-world', 'delete-branch', 'delete-tree', 'undo', 'crash', 'stop', 'start', 'pin', 'export-import']);
      if (process.env.FUZZ_LOG) console.log(`step ${step}: ${op}`);
      try {
        if (op === 'autosave') {
          if (!h.game.running) await h.manager.start(id);
          autosave(h, id, `s${seed}-${++n}`);
        } else if (op === 'restore-autosave') {
          const a = view.autosaves.filter((x) => x.available);
          if (a.length) await h.manager.restorePoint(id, { serial: pick(a).serial }, { expected: { tree: view.currentTree, run: view.currentRun } });
        } else if (op === 'restore-point' && view.points.length) {
          await h.manager.restorePoint(id, { save: pick(view.points).name });
        } else if (op === 'save') {
          await h.manager.captureSave(id, `p${++n}`).catch(() => {});
        } else if (op === 'upload') {
          await h.manager.uploadPoint(id, `u${++n}`, world(`upload ${n}`), random() < 0.5);
        } else if (op === 'new-world') {
          await h.manager.newWorldTree(id, `w${++n}`);
        } else if (op === 'delete-branch') {
          const other = view.runs.filter((r) => r.id !== view.currentRun);
          if (other.length) {
            try {
              h.manager.deleteBranch(id, pick(other).id);
            } catch (err) {
              if (!/plays now/.test((err as Error).message)) throw err;
            }
          }
        } else if (op === 'delete-tree') {
          const other = view.trees.filter((t) => t.id !== view.currentTree);
          if (other.length) h.manager.deleteTree(id, pick(other).id);
        } else if (op === 'undo') {
          if (h.manager.undoInfo(id)) await h.manager.undoRestore(id);
        } else if (op === 'crash') {
          if (h.game.running) {
            h.game.running = false;
            h.game.exitCode = 137;
          }
        } else if (op === 'stop') {
          await h.manager.stop(id);
        } else if (op === 'start') {
          await h.manager.start(id);
        } else if (op === 'export-import') {
          const file = await exportTo(h, id, pick(view.trees).id).catch((err: Error) => {
            if (!/no saves to export/.test(err.message)) throw err;
          });
          if (file) await h.manager.importTimeline(id, file);
        } else if (op === 'pin') {
          const a = view.autosaves.filter((x) => x.available);
          if (a.length) h.manager.pinAutosave(id, pick(a).serial, true);
        }
      } catch (err) {
        throw new Error(`seed ${seed}, step ${step} (${op}): ${(err as Error).message}`, { cause: err });
      }

      // What must always hold:
      const after = h.manager.restorePointsView(id);
      const row = h.repo.getById(id)!;
      assert.ok(serverFiles.saveExists(id, row.save_name), `step ${step} (${op}): the world file exists`);
      assert.ok(!after.points.some((p) => p.name === row.save_name), `step ${step}: the world is never a point`);
      assert.ok(!savePoints(h.db, id).has(row.save_name), `step ${step}: the world has no label`);
      const archive = path.join(serverFiles.localDir(id), 'checkpoints');
      const files = fs.existsSync(archive) ? fs.readdirSync(archive).map((f) => Number(f.replace('.zip', ''))) : [];
      for (const a of after.autosaves.filter((x) => x.available)) assert.ok(files.includes(a.serial), `step ${step}: autosave #${a.serial} has its file`);
      for (const serial of files) assert.ok(after.autosaves.some((a) => a.serial === serial && a.available), `step ${step}: archive file ${serial} has its row`);
      const trees = new Set(after.trees.map((t) => t.id));
      assert.ok(trees.has(after.currentTree), `step ${step}: the current tree exists`);
      for (const r of after.runs) assert.ok(trees.has(r.treeId), `step ${step}: run ${r.id} is in a tree`);
      for (const r of after.runs.filter((x) => x.sourceSerial !== null)) {
        const parent = after.autosaves.find((a) => a.serial === r.sourceSerial);
        if (parent) assert.equal(after.runs.find((x) => x.id === parent.runId)?.treeId, r.treeId, `step ${step}: run ${r.id} sits in its parent's tree`);
      }
      for (const p of after.points.filter((x) => x.tree !== null)) assert.ok(trees.has(p.tree!), `step ${step}: point ${p.name} is in a tree`);
      const perTree = new Map<number, number>();
      for (const a of view.autosaves.filter((x) => x.pinned)) {
        const now = after.autosaves.find((x) => x.serial === a.serial);
        if (now && op !== 'delete-branch' && op !== 'delete-tree') assert.ok(now.available, `step ${step}: pinned autosave #${a.serial} never ages out`);
      }
      for (const a of after.autosaves.filter((x) => x.available && !x.holds.length && !x.pinned)) {
        const tree = after.runs.find((r) => r.id === a.runId)!.treeId;
        perTree.set(tree, (perTree.get(tree) ?? 0) + 1);
      }
      for (const [tree, count] of perTree) assert.ok(count <= 5, `step ${step}: tree ${tree} keeps ${count} free autosaves, more than 5`);
      for (const r of after.runs.filter((x) => x.sourceSerial !== null)) {
        const was = view.autosaves.find((a) => a.serial === r.sourceSerial)?.available;
        const now = after.autosaves.find((a) => a.serial === r.sourceSerial);
        if (was) assert.ok(now?.available && now.holds.includes(r.id), `step ${step}: autosave #${r.sourceSerial}, which run ${r.id} starts from, never ages out`);
      }
    }
  });
}
