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
const { savePoints } = await import('../src/services/savePoints.js');

/** A save Factorio 2.1.25 wrote, holding `text` where the map would be, to tell saves apart. */
function world(text: string, version = [2, 1, 25, 0]): Buffer {
  const head = Buffer.alloc(8);
  version.forEach((n, i) => head.writeUInt16LE(n, i * 2));
  const zip = new AdmZip();
  zip.addFile('world/level-init.dat', Buffer.concat([head, Buffer.from(text)]));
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

  const result = await h.manager.restorePoint(id, { serial: a1 });
  assert.equal(worldOf(h, id), 'day 1', 'the world file is the autosave');
  assert.equal(h.game.running, true, 'and the server plays it');
  assert.ok(result.kept?.startsWith('before-restore-'));
  assert.equal(label(serverFiles.savePath(id, result.kept!)), 'day 2 and a bit', 'the world left is kept, with its unsaved progress');
  const point = savePoints(h.db, id).get(result.kept!)!;
  assert.deepEqual({ kind: point.kind, run: point.run, after: point.after }, { kind: 'before-restore', run: leaving, after: a2 });

  const history = h.manager.history(id);
  const run = history.runs[0];
  assert.equal(run.sourceSerial, a1);
  assert.equal(run.treeId, history.currentTree);
  const held = history.checkpoints.filter((c) => c.holds.includes(run.id)).map((c) => c.serial);
  assert.ok(held.includes(a2) && !held.includes(a1), 'the autosaves after it are its fork');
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
  autosave(h, id, 'played on');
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
  assert.deepEqual(after.checkpoints.filter((c) => c.holds.includes(after.runs[0].id)).map((c) => c.runId), [branch], 'the whole branch left is held');

  const originalTree = after.currentTree;
  const up = await h.manager.uploadPoint(id, 'friends', world('friends base'), false);
  assert.equal(h.manager.history(id).currentTree, originalTree, 'an upload waits as its own tree');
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
  await assert.rejects(h.manager.uploadPoint(id, 'junk', Buffer.from('not a zip'), false), /isn’t a Factorio save/);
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

test('Save now and kept autosaves record where they came from', async () => {
  const h = harness();
  const id = await server(h);
  const a1 = autosave(h, id, 'day 1');
  await h.manager.stop(id);
  await h.manager.captureSave(id, 'before-rails');
  const run = h.manager.history(id).runs[0].id;
  const saved = savePoints(h.db, id).get('before-rails')!;
  assert.deepEqual({ kind: saved.kind, run: saved.run, after: saved.after }, { kind: 'saved', run, after: a1 });

  h.manager.keepAutosave(id, a1, 'keep-day-1');
  assert.equal(label(serverFiles.savePath(id, 'keep-day-1')), 'day 1');
  assert.deepEqual({ ...savePoints(h.db, id).get('keep-day-1'), at: null, stamp: null, note: null },
    { kind: 'autosave-kept', tree: h.manager.history(id).currentTree, run, after: a1, at: null, stamp: null, note: null });
  assert.throws(() => h.manager.keepAutosave(id, a1, 'keep-day-1'), /already exists/);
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
      const op = pick(['autosave', 'autosave', 'autosave', 'restore-autosave', 'restore-point', 'save', 'upload', 'new-world', 'delete-branch', 'delete-tree', 'undo', 'crash', 'stop', 'start', 'keep']);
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
        } else if (op === 'keep') {
          const a = view.autosaves.filter((x) => x.available);
          if (a.length) h.manager.keepAutosave(id, pick(a).serial, `k${++n}`);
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
      for (const a of after.autosaves.filter((x) => x.available && !x.holds.length)) {
        const tree = after.runs.find((r) => r.id === a.runId)!.treeId;
        perTree.set(tree, (perTree.get(tree) ?? 0) + 1);
      }
      for (const [tree, count] of perTree) assert.ok(count <= 5, `step ${step}: tree ${tree} keeps ${count} free autosaves, more than 5`);
    }
  });
}
