import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';

/**
 * A server's recorded save can go missing on disk — deleted by hand, lost in a
 * restore, or a wizard step that pinned generate_new_save=0 before the upload
 * actually landed a file. Before this fix, start() handed that name straight to
 * the Factorio image as SAVE_NAME, which errors out looking for a file that was
 * never there — surfacing as a raw container-log error instead of anything this
 * app explains. It should instead boot the newest save on disk, which is where
 * autosaves land, rather than fail outright when a good save still exists.
 */
process.env.ADMIN_PASSWORD ??= 'test-only';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ftm-missing-save-'));
const { openDb } = await import('../src/db/index.js');
const { ServersRepo } = await import('../src/db/serversRepo.js');
const { ServerManager } = await import('../src/services/serverManager.js');
const { serverFiles } = await import('../src/services/serverFiles.js');
const { setAdvanced } = await import('../src/services/advancedSettings.js');

/** An upload has to be a Factorio save: a zip with a world. `label` tells them apart. */
/** A save Factorio 2.1.25 wrote, holding `text` where the map would be, to tell saves apart. */
function world(text: string): Buffer {
  const version = Buffer.alloc(8);
  [2, 1, 25, 0].forEach((n, i) => version.writeUInt16LE(n, i * 2));
  const zip = new AdmZip();
  zip.addFile('world/level-init.dat', Buffer.concat([version, Buffer.from(text)]));
  return zip.toBuffer();
}
const label = (save: Buffer) => new AdmZip(save).getEntry('world/level-init.dat')!.getData().subarray(8).toString();

// Satisfies the default 'space_age' game mode's dependency closure so
// applyGameModeMods/modProblems don't reject it.
const profile = {
  imageId: 'img',
  gameVersion: '2.0.77',
  derived: true,
  mods: new Map([
    ['base', { name: 'base', version: '2.0.77', requires: [] }],
    ['space-age', { name: 'space-age', version: '2.0.77', requires: ['quality', 'elevated-rails'] }],
    ['quality', { name: 'quality', version: '2.0.77', requires: [] }],
    ['elevated-rails', { name: 'elevated-rails', version: '2.0.77', requires: [] }],
  ]),
};

function harness(bootLog: string | Error = 'Hosting game at IP ADDR', running = false, dockerOverrides = {}, rcon = {}, config = {}) {
  const db = openDb(':memory:');
  const repo = new ServersRepo(db);
  const createContainerCalls: unknown[] = [];
  const events: string[] = [];
  const manager = new ServerManager(
    db,
    repo,
    { allocatePair: () => ({ gamePort: 34197, rconPort: 27015 }), reallocate: () => 27016, releaseServerPorts: () => {} } as never,
    {
      ensureNetwork: async () => {},
      runOneShot: async (row: { id: string }, _hostDir: string, args: string[]) => {
        serverFiles.writeSave(row.id, path.basename(args[1], '.zip'), Buffer.from('manual map'));
        return { exitCode: 0, logs: '' };
      },
      status: async () => ({ running, exists: true, containerId: 'fake-container-id' }),
      logs: async () => {
        if (bootLog instanceof Error) throw bootLog;
        return bootLog;
      },
      hostPortsInUse: async () => new Set<number>(),
      stop: async (id: string) => {
        events.push('stop');
        serverFiles.writeSave(id, '_autosave2', Buffer.from('outgoing final autosave'));
      },
      remove: async () => { events.push('remove'); },
      createContainer: async (row: unknown) => {
        createContainerCalls.push(row);
        return 'fake-container-id';
      },
      start: async () => { events.push('start'); },
      ...dockerOverrides,
    } as never,
    { createServerSrv: async () => {} } as never,
    rcon as never,
    config as never,
    { installedMods: () => [], downloadMissing: async () => [] } as never,
    { forServer: async () => profile, peekImage: async () => profile } as never,
  );
  return { db, repo, manager, events, createContainerCalls };
}

/** A real, active (non-draft) server ready to start, pointed at a save that exists. */
async function activeServer(repo: InstanceType<typeof ServersRepo>, manager: InstanceType<typeof ServerManager>, subdomain = 'test-server') {
  const draft = await manager.createDraft({ source: 'save' });
  serverFiles.ensureDirs(draft.id);
  serverFiles.writeSave(draft.id, 'my-world', Buffer.from('a save'));
  repo.update(
    draft.id,
    {
      lifecycle: 'active',
      subdomain,
      dns_enabled: 0,
      save_name: 'my-world',
      generate_new_save: 0,
    } as never,
  );
  return draft.id;
}

test('starting with a missing save falls back to the newest save on disk', async () => {
  const { repo, manager } = harness();
  const id = await activeServer(repo, manager);

  // The recorded save disappears (deleted by hand, a lost restore, ...), but an
  // autosave from a previous run is still sitting in the same directory.
  serverFiles.deleteSave(id, 'my-world');
  serverFiles.writeSave(id, '_autosave1', Buffer.from('autosave'));

  await manager.start(id);

  assert.equal(repo.getById(id)!.save_name, '_autosave1');
  assert.equal(repo.getById(id)!.status, 'running');
});

test('a save that still exists is left alone', async () => {
  const { repo, manager } = harness();
  const id = await activeServer(repo, manager);

  await manager.start(id);

  assert.equal(repo.getById(id)!.save_name, 'my-world');
});

test('no save anywhere fails loudly instead of booting a broken container', async () => {
  const { repo, manager, createContainerCalls } = harness();
  const id = await activeServer(repo, manager);
  serverFiles.deleteSave(id, 'my-world');

  await assert.rejects(() => manager.start(id), /my-world.*not found.*no other saves/s);
  assert.equal(createContainerCalls.length, 0);
});

test('a server meant to generate a new map is untouched even with no save yet', async () => {
  const { repo, manager } = harness();
  const draft = await manager.createDraft({ source: 'generate' });
  repo.update(
    draft.id,
    { lifecycle: 'active', subdomain: 'fresh-server', dns_enabled: 0 } as never,
  );

  await manager.start(draft.id);

  assert.equal(repo.getById(draft.id)!.save_name, 'default');
  assert.equal(repo.getById(draft.id)!.status, 'running');
});

test('a checkpoint restore boots archived bytes exactly once and ordinary starts continue its run', async () => {
  const { repo, manager, createContainerCalls } = harness();
  const id = await activeServer(repo, manager);
  serverFiles.writeSave(id, '_autosave1', Buffer.from('restore me'));
  const first = manager.history(id);
  serverFiles.writeSave(id, '_autosave1', Buffer.from('keep this newer state'));
  await manager.captureHistory();
  const before = manager.history(id);
  repo.update(id, { auto_restart: 1 } as never);

  await assert.rejects(() => manager.restoreCheckpoint(id, first.checkpoints[0].serial, {
    expectedRunId: first.runs[0].id, expectedLatest: first.checkpoints[0].serial, retain: [],
  }), /history.*changed/i);
  assert.equal(createContainerCalls.length, 0);

  const latest = before.checkpoints[0].serial;
  assert.equal(fs.readFileSync(manager.checkpointDownload(id, first.checkpoints[0].serial), 'utf8'), 'restore me');
  await assert.rejects(() => manager.restoreCheckpoint(id, first.checkpoints[0].serial, {
    expectedRunId: before.runs[0].id, expectedLatest: latest, retain: [],
    expectedKeep: before.keep, expectedEndpointHolds: [{ serial: latest, holds: [before.runs[0].id] }],
  }), /history.*changed/i);
  const after = await manager.restoreCheckpoint(id, first.checkpoints[0].serial, {
    expectedRunId: before.runs[0].id, expectedLatest: latest, retain: [latest],
  });
  assert.equal(createContainerCalls.length, 1);
  const target = repo.getById(id)!.save_name;
  assert.equal(fs.readFileSync(serverFiles.savePath(id, target)).toString(), 'restore me');
  assert.equal(after.runs.length, 2);
  assert.equal(after.runs[0].sourceSerial, first.checkpoints[0].serial);
  assert.deepEqual(after.checkpoints[0].holds, [after.runs[0].id]);
  serverFiles.writeSave(id, target, Buffer.from('played world'));
  await manager.start(id);
  assert.equal(manager.history(id).runs.length, 2);
  const release = { expectedHolds: [after.runs[0].id], expectedKeep: after.keep, expectedLatest: latest };
  assert.throws(() => manager.releaseHistoryHold(id, latest, after.runs[0].id, { ...release, expectedHolds: [] }), /changed/i);
  manager.releaseHistoryHold(id, latest, after.runs[0].id, release);
  assert.deepEqual(manager.history(id).checkpoints[0].holds, []);
  await manager.restoreFromSave(id, 'my-world');
  assert.equal(serverFiles.saveExists(id, target), false);
  assert.equal(serverFiles.saveExists(id, 'my-world'), true);
});

test('named and backup restores each start a run and ordinary starts continue it', async () => {
  const { repo, manager, createContainerCalls } = harness();
  const id = await activeServer(repo, manager);
  await manager.start(id);
  const original = manager.history(id).runs[0].id;
  await manager.restoreFromSave(id, 'my-world');
  assert.equal(createContainerCalls.length, 2);
  assert.notEqual(manager.history(id).runs[0].id, original);
  serverFiles.writeSave(id, 'second', Buffer.from('a second save'));
  const backup = serverFiles.backupSave(id, 'second');
  await manager.restoreBackup(id, backup);
  assert.equal(createContainerCalls.length, 3);
  assert.equal(manager.history(id).runs.length, 3);
  assert.equal(manager.history(id).runs[0].source, 'Backup ' + backup);
  await manager.start(id);
  assert.equal(manager.history(id).runs.length, 3);
});

test('a restart stops Factorio gracefully before replacing its container, so it saves its world first', async () => {
  const { repo, manager, events } = harness(undefined, true);
  const id = await activeServer(repo, manager);
  await manager.restart(id);
  assert.deepEqual(events.slice(0, 3), ['stop', 'remove', 'start']);
});

test('a named restore of a running server stops it gracefully before replacing its container', async () => {
  const { repo, manager, events } = harness(undefined, true);
  const id = await activeServer(repo, manager);
  serverFiles.writeSave(id, 'other', Buffer.from('another world'));
  await manager.restoreFromSave(id, 'other');
  assert.deepEqual(events.slice(0, 3), ['stop', 'remove', 'start']);
});

test('starting a stopped server has nothing to stop', async () => {
  const { repo, manager, events } = harness(undefined, false);
  const id = await activeServer(repo, manager);
  await manager.start(id);
  assert.ok(!events.includes('stop'));
});

test('replacing the world a running server plays is refused, since its shutdown save would overwrite it', async () => {
  const running = harness(undefined, true);
  const id = await activeServer(running.repo, running.manager);
  await assert.rejects(() => running.manager.requireStoppedToReplace(id, 'my-world.zip'), /Stop the server before replacing it/);
  await running.manager.requireStoppedToReplace(id, 'another-name');
  const stopped = harness(undefined, false);
  const other = await activeServer(stopped.repo, stopped.manager, 'stopped-server');
  await stopped.manager.requireStoppedToReplace(other, 'my-world');
});

test('the world the server plays is marked current and cannot be deleted; other deletes are written to History', async () => {
  const { repo, manager, db } = harness();
  const id = await activeServer(repo, manager);
  serverFiles.writeSave(id, 'spare', Buffer.from('a spare world'));
  const saves = manager.listSaves(id).saves;
  assert.equal(saves.find((s) => s.name === 'my-world')?.current, true);
  assert.equal(saves.find((s) => s.name === 'spare')?.current, false);
  assert.throws(() => manager.deleteSave(id, 'my-world'), /the world this server plays/);
  assert.ok(serverFiles.saveExists(id, 'my-world'));
  manager.deleteSave(id, 'spare');
  const { serverEvents } = await import('../src/db/history.js');
  assert.equal(serverEvents(db, id)[0].message, 'Deleted save spare.');
});

test('a server set to make a new world still protects the world it made', async () => {
  const { repo, manager } = harness();
  const id = await activeServer(repo, manager);
  repo.update(id, { generate_new_save: 1, save_name: 'my-world' } as never);
  assert.throws(() => manager.deleteSave(id, 'my-world'), /the world this server plays/);
});

test('saves and backups added by hand get a usable name, keeping their label and History records it', async () => {
  const { repo, manager, db } = harness();
  const id = await activeServer(repo, manager);
  fs.writeFileSync(path.join(serverFiles.savesDir(id), 'My Base (v2)!.zip'), 'hand placed');
  fs.writeFileSync(path.join(serverFiles.savesDir(id), 'Loud.ZIP'), 'upper case');
  fs.writeFileSync(path.join(serverFiles.savesDir(id), 'My Base-v2.zip'), 'already taken');
  fs.mkdirSync(serverFiles.backupsDir(id), { recursive: true });
  fs.writeFileSync(path.join(serverFiles.backupsDir(id), 'Café.zip'), 'a backup');
  const renamed = manager.fixSaveNames(id).sort();
  assert.deepEqual(renamed, ['Caf', 'Loud', 'My Base-v2-2']);
  assert.equal(fs.readFileSync(serverFiles.savePath(id, 'My Base-v2-2')).toString(), 'hand placed');
  assert.equal(fs.readFileSync(serverFiles.savePath(id, 'Loud')).toString(), 'upper case');
  assert.equal(serverFiles.readBackup(id, 'Caf').toString(), 'a backup');
  assert.deepEqual(manager.fixSaveNames(id), [], 'a second pass has nothing to do');
  const { serverEvents } = await import('../src/db/history.js');
  assert.ok(serverEvents(db, id).some((e) => e.message === 'Renamed save My Base (v2)!.zip to My Base-v2-2, a name FSM can use.'));
});

test('the world a running server plays keeps its name until it stops, then follows the rename', async () => {
  const { repo, manager } = harness();
  const id = await activeServer(repo, manager);
  fs.renameSync(serverFiles.savePath(id, 'my-world'), path.join(serverFiles.savesDir(id), 'World #1.zip'));
  repo.update(id, { save_name: 'World #1' } as never);
  repo.setStatus(id, 'running', 'c');
  assert.deepEqual(manager.fixSaveNames(id), []);
  repo.setStatus(id, 'stopped');
  assert.deepEqual(manager.fixSaveNames(id), ['World-1']);
  assert.equal(repo.getById(id)!.save_name, 'World-1');
});

for (const running of [false, true]) {
  test(`immediate archive restore hosts a working copy when running=${running}`, async () => {
    const { repo, manager, events } = harness(undefined, running);
    const id = await activeServer(repo, manager);
    const archive = serverFiles.backupSave(id, 'my-world', 'auto');
    const working = await manager.restoreBackup(id, archive);
    assert.ok(events.includes('start'));
    assert.equal(manager.get(id).status, 'running');
    assert.equal(manager.get(id).save_name, working);
    assert.equal(manager.history(id).runs[0].source, 'Backup ' + archive);
    assert.notEqual(working, 'my-world');
    serverFiles.writeSave(id, working, Buffer.from('later progress'));
    assert.equal(serverFiles.readBackup(id, archive).toString(), 'a save');
  });
}

test('the backup restore route rejects a deferred request before starting the server', async () => {
  const { serversRouter } = await import('../src/routes/servers.js');
  const { repo, manager, events } = harness();
  const id = await activeServer(repo, manager);
  const backup = serverFiles.backupSave(id, 'my-world');
  const router = serversRouter({ manager } as never);
  const request = { method: 'POST', url: `/${id}/backups/${backup}/restore`, body: { startNow: false } };

  await assert.rejects(new Promise((resolve, reject) => {
    router(request as never, { json: resolve } as never, reject);
  }), { status: 400 });
  assert.deepEqual(events, []);
  assert.equal(repo.getById(id)!.save_name, 'my-world');
});

test('backup restore preserves custom names resembling slots by staging an independent copy', async () => {
  const { repo, manager } = harness();
  const id = await activeServer(repo, manager);
  serverFiles.writeSave(id, '_AutoSave1', Buffer.from('named save'));
  const backup = serverFiles.backupSave(id, '_AutoSave1');
  serverFiles.deleteSave(id, '_AutoSave1');
  const target = await manager.restoreBackup(id, backup);
  assert.equal(fs.readFileSync(serverFiles.savePath(id, target)).toString(), 'named save');
  assert.equal(manager.listSaves(id).saves.find(s => s.name === target)?.working, true);
  assert.equal(serverFiles.saveExists(id, '_AutoSave1'), false);
});

test('a failed Factorio load leaves the previous selection and run intact', async () => {
  const { repo, manager } = harness('Error while loading level');
  const id = await activeServer(repo, manager);
  serverFiles.writeSave(id, 'broken', Buffer.from('invalid'));
  const before = manager.history(id);
  await assert.rejects(() => manager.restoreFromSave(id, 'broken'), /before hosting|loading level/i);
  assert.deepEqual(manager.history(id).runs, before.runs);
  assert.equal(repo.getById(id)!.save_name, 'my-world');
});

test('recovery records a hosted restore before collecting autosaves made while the manager was down', async () => {
  const { db, repo, manager } = harness(undefined, true);
  const id = await activeServer(repo, manager);
  const original = manager.history(id).runs[0].id;
  // The manager stopped after asking this specific container to start but
  // before it could observe Factorio hosting the restored save.
  db.prepare('INSERT INTO history_boot_intents (server_id, container_id, target_json) VALUES (?, ?, ?)').run(
    id, 'fake-container-id', JSON.stringify({ saveName: 'my-world', source: 'Save my-world', sourceSerial: null }),
  );
  serverFiles.writeSave(id, '_autosave1', Buffer.from('from restored game'));
  await manager.scanHistory({ captureAutosaves: false });
  const history = manager.history(id);
  assert.notEqual(history.runs[0].id, original);
  assert.equal(history.checkpoints[0].runId, history.runs[0].id);
  await manager.scanHistory();
  assert.equal(manager.history(id).runs.length, 2);
});

test('overlapping recovery scans record each interrupted restore only once', async () => {
  let releaseFirst!: () => void;
  const waiting = new Promise<void>(resolve => { releaseFirst = resolve; });
  let statusCalls = 0;
  const { db, repo, manager } = harness(undefined, true, {
    status: async () => {
      if (++statusCalls === 1) await waiting;
      return { running: true, containerId: 'fake-container-id' };
    },
  });
  const first = await activeServer(repo, manager);
  repo.update(first, { subdomain: 'first-server' });
  const second = await activeServer(repo, manager);
  for (const id of [first, second]) {
    manager.history(id);
    db.prepare('INSERT INTO history_boot_intents (server_id, container_id, target_json) VALUES (?, ?, ?)').run(
      id, 'fake-container-id', JSON.stringify({ saveName: 'my-world', source: 'Save my-world', sourceSerial: null }),
    );
  }

  const slowScan = manager.scanHistory();
  await manager.scanHistory();
  releaseFirst();
  await slowScan;
  for (const id of [first, second]) assert.equal(manager.history(id).runs.length, 2);
  assert.equal(statusCalls, 2);
});

test('healthy servers keep capturing on later ticks while the recovery pool is busy', async () => {
  const gates = new Map<string, () => void>();
  const calls: string[] = [];
  const { db, repo, manager } = harness(undefined, true, {
    status: async (id: string) => {
      calls.push(id);
      await new Promise<void>(resolve => gates.set(id, resolve));
      return { running: true, containerId: 'fake-container-id' };
    },
  });
  const pending: string[] = [];
  for (let n = 0; n < 6; n++) {
    const id = await activeServer(repo, manager, 'recover-' + n);
    manager.history(id);
    db.prepare('INSERT INTO history_boot_intents (server_id, container_id, target_json) VALUES (?, ?, ?)').run(
      id, 'fake-container-id', JSON.stringify({ saveName: 'my-world', source: 'Save my-world', sourceSerial: null }),
    );
    serverFiles.writeSave(id, '_autosave1', Buffer.from('restored'));
    pending.push(id);
  }
  const healthy = await activeServer(repo, manager, 'healthy');
  repo.setStatus(healthy, 'running', 'fake-container-id');
  const counts = db.prepare<{ n: number }>('SELECT COUNT(*) AS n FROM save_checkpoints WHERE server_id = ?');
  const startup = manager.scanHistory({ captureAutosaves: false });
  assert.equal(calls.length, 4);
  for (let tick = 1; tick <= 2; tick++) {
    serverFiles.writeSave(healthy, '_autosave' + tick, Buffer.from('healthy'));
    await manager.scanHistory();
    assert.equal(counts.get(healthy)?.n, tick);
    for (const id of pending) assert.equal(counts.get(id)?.n, 0);
  }
  // A free worker picks up the remaining queued servers even while the first is stuck.
  for (let i = 1; i < pending.length; i++) {
    gates.get(calls[i])!();
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(new Set(calls).size, pending.length);
  gates.get(calls[0])!();
  await startup;
  await manager.scanHistory();
  for (const id of pending) {
    const history = manager.history(id);
    assert.equal(history.runs.length, 2);
    assert.equal(history.checkpoints[0].runId, history.runs[0].id);
  }
});

test('periodic capture yields between servers and rechecks restore intents before copying', async () => {
  const { db, repo, manager } = harness();
  const ids: string[] = [];
  for (let n = 0; n < 3; n++) {
    const id = await activeServer(repo, manager, 'capture-' + n);
    repo.setStatus(id, 'running', 'fake-container-id');
    ids.push(id);
    serverFiles.writeSave(id, '_autosave1', Buffer.from('slot'));
  }
  // A restore can begin on another request while the poll is yielding.
  let restoring: string | undefined;
  const scan = manager.scanHistory();
  const request = new Promise<void>(resolve => setImmediate(() => {
    const captured = db.prepare('SELECT 1 FROM save_checkpoints WHERE server_id = ?');
    if (ids.some(id => captured.get(id))) restoring = ids.find(id => !captured.get(id));
    if (restoring) db.prepare('INSERT INTO history_boot_intents VALUES (?, ?, ?)').run(restoring, 'new-boot', '{}');
    resolve();
  }));
  await Promise.all([request, scan]);
  assert.ok(restoring, 'a request ran before the scan finished');
  assert.equal(db.prepare('SELECT 1 FROM save_checkpoints WHERE server_id = ?').get(restoring), undefined);
  assert.equal(db.prepare<{ n: number }>('SELECT COUNT(*) AS n FROM save_checkpoints').get()?.n, 2);
});

test('recovery leaves a replacement boot intent alone when an old Docker response arrives', async () => {
  let hosted!: (logs: string) => void;
  const { db, manager, repo } = harness(undefined, true, {
    logs: () => new Promise<string>(resolve => { hosted = resolve; }),
  });
  const id = await activeServer(repo, manager);
  const original = manager.history(id).runs[0].id;
  db.prepare('INSERT INTO history_boot_intents (server_id, container_id, target_json) VALUES (?, ?, ?)').run(
    id, 'fake-container-id', JSON.stringify({ saveName: 'my-world', source: 'old attempt', sourceSerial: null }),
  );
  const scan = manager.scanHistory();
  await new Promise(resolve => setImmediate(resolve));
  db.prepare('UPDATE history_boot_intents SET container_id = ? WHERE server_id = ?').run('new-container', id);
  hosted('Hosting game');
  await scan;
  assert.equal(db.prepare<{ id: number }>('SELECT MAX(id) AS id FROM save_runs WHERE server_id = ?').get(id)?.id, original);
  assert.equal(db.prepare<{ container_id: string }>('SELECT container_id FROM history_boot_intents WHERE server_id = ?').get(id)?.container_id, 'new-container');
});

test('startup resumes an ordinary server while another restore waits for Docker', async () => {
  let slow: string;
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let resumed!: () => void;
  const started = new Promise<void>(resolve => { resumed = resolve; });
  const { db, repo, manager } = harness(undefined, false, {
    status: async (id: string) => {
      if (id === slow) await blocked;
      return { running: id === slow, containerId: 'fake-container-id' };
    },
    start: async (id: string) => { if (id !== slow) resumed(); },
  });
  slow = await activeServer(repo, manager, 'interrupted');
  const ordinary = await activeServer(repo, manager, 'ordinary');
  repo.setDesiredState(ordinary, 'running');
  db.prepare('INSERT INTO history_boot_intents VALUES (?, ?, ?)').run(
    slow, 'fake-container-id', JSON.stringify({ saveName: 'my-world', source: 'restore', sourceSerial: null }),
  );
  const startup = manager.reconcileStartupServers(true);
  try {
    await started;
    assert.ok(db.prepare('SELECT 1 FROM history_boot_intents WHERE server_id = ?').get(slow));
  } finally {
    release();
    await startup;
  }
  assert.equal(repo.getById(ordinary)?.status, 'running');
});

for (const operatorStops of [false, true]) {
  test(operatorStops ? 'operator Stop wins during startup inspection' : 'dashboard status refresh preserves automatic resume', async () => {
    let releaseInspect!: () => void;
    const blocked = new Promise<void>(resolve => { releaseInspect = resolve; });
    let inspections = 0;
    const { manager, repo, events } = harness(undefined, false, {
      status: async () => {
        if (++inspections === 1) await blocked;
        return { running: false, state: 'exited', containerId: 'fake-container-id' };
      },
    }, { disconnect: async () => {} });
    const id = await activeServer(repo, manager);
    repo.setStatus(id, 'running', 'fake-container-id');
    repo.setDesiredState(id, 'running');
    const startup = manager.reconcileStartupServers(true);
    assert.equal((await manager.status(id)).status, 'stopped');
    if (operatorStops) await manager.stop(id);
    releaseInspect();
    await startup;
    assert.equal(events.filter(event => event === 'start').length, operatorStops ? 0 : 1);
    assert.equal(repo.getById(id)?.desired_state, operatorStops ? 'stopped' : 'running');
  });
}

test('shutdown captures stopped worlds and finishes when a Docker start never returns', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let healthy: string;
  let sweeps = 0;
  let issued!: () => void;
  const startIssued = new Promise<void>(resolve => { issued = resolve; });
  const { db, repo, manager } = harness(undefined, false, {
    status: async () => ({ state: 'created', containerId: 'fake-container-id' }),
    start: () => {
      issued();
      return new Promise<void>(() => {});
    },
    stopAllManaged: async () => {
      if (++sweeps === 1) serverFiles.writeSave(healthy, '_autosave1', Buffer.from('final world'));
      return sweeps === 1 ? 1 : 0;
    },
  });
  healthy = await activeServer(repo, manager, 'healthy');
  const restoring = await activeServer(repo, manager, 'restoring');
  db.prepare('INSERT INTO history_boot_intents VALUES (?, ?, ?)').run(restoring, 'fake-container-id', '{}');
  void manager.scanHistory({ captureAutosaves: false });
  await startIssued;
  manager.stopHistoryScans();
  const shutdown = manager.stopManagedOnShutdown(30);
  await new Promise(resolve => setImmediate(resolve));
  const checkpoint = db.prepare('SELECT serial FROM save_checkpoints WHERE server_id = ?').get(healthy);
  assert.ok(checkpoint, 'the shutdown save was archived before waiting for Docker');
  assert.equal(sweeps, 1);
  t.mock.timers.tick(5_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sweeps, 2, 'the final stop sweep ran despite the stalled start');
  assert.equal(await shutdown, 1);
  assert.ok(db.prepare('SELECT 1 FROM history_boot_intents WHERE server_id = ?').get(restoring));
});

for (const firstSweepFails of [false, true]) {
  const name = firstSweepFails ? 'shutdown retries after Docker rejects the first stop sweep'
    : 'shutdown waits for issued Docker starts and preserves pending recovery for the next startup';
  test(name, async () => {
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    let starts = 0;
    let sweeps = 0;
    const { db, repo, manager } = harness(undefined, false, {
      status: async () => ({ state: 'created', containerId: 'fake-container-id' }),
      start: async () => { starts++; await blocked; },
      stopAllManaged: async () => {
        sweeps++;
        if (sweeps === 1 && firstSweepFails) throw new Error('Docker list unavailable');
        return sweeps === 1 ? 5 : 4;
      },
    });
    for (let n = 0; n < 5; n++) {
      const id = await activeServer(repo, manager, 'interrupted-' + n);
      db.prepare('INSERT INTO history_boot_intents VALUES (?, ?, ?)').run(id, 'fake-container-id', '{}');
    }
    const scan = manager.scanHistory();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(starts, 4);
    manager.stopHistoryScans();
    let drained = false;
    const drain = manager.stopManagedOnShutdown(30).then(total => { drained = true; return total; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(drained, false);
    assert.equal(sweeps, 1);
    release();
    await scan;
    assert.equal(await drain, firstSweepFails ? 4 : 9);
    assert.equal(sweeps, 2);
    assert.equal(starts, 4);
    assert.equal(db.prepare<{ n: number }>('SELECT COUNT(*) AS n FROM history_boot_intents').get()?.n, 5);
  });
}

test('restoring a running server keeps the reviewed checkpoint when shutdown writes a final autosave', async () => {
  const { db, repo, manager, events } = harness(undefined, true);
  const id = await activeServer(repo, manager);
  setAdvanced(db, { autosavesKeptPerTree: 5 });
  serverFiles.writeSave(id, '_autosave1', Buffer.from('reviewed'));
  const history = manager.history(id);
  const serial = history.checkpoints[0].serial;

  const restored = await manager.restoreCheckpoint(id, serial, {
    expectedRunId: history.runs[0].id, expectedLatest: serial, retain: [serial],
    expectedKeep: 5, expectedEndpointHolds: [{ serial, holds: [] }],
  });

  assert.deepEqual(events, ['stop', 'remove', 'start']);
  assert.equal(fs.readFileSync(serverFiles.savePath(id, repo.getById(id)!.save_name)).toString(), 'reviewed');
  assert.equal(restored.runs.length, 2);
  const [final, reviewed] = restored.checkpoints;
  assert.equal(final.runId, history.runs[0].id);
  assert.equal(restored.runs[0].previousSerial, final.serial);
  assert.equal(restored.runs[0].sourceSerial, serial);
  assert.deepEqual(reviewed.holds, [restored.runs[0].id]);
  assert.equal(fs.readFileSync(manager.checkpointDownload(id, final.serial), 'utf8'), 'outgoing final autosave');
  assert.equal(fs.readFileSync(manager.checkpointDownload(id, serial), 'utf8'), 'reviewed');
});

test('changing retention during shutdown rejects restore and resumes the outgoing server', async () => {
  const { db, repo, manager, events } = harness(undefined, true, {
    stop: async (id: string) => {
      events.push('stop');
      serverFiles.writeSave(id, '_autosave1', Buffer.from('final outgoing save'));
      setAdvanced(db, { autosavesKeptPerTree: 6 });
    },
  });
  const id = await activeServer(repo, manager);
  serverFiles.writeSave(id, '_autosave1', Buffer.from('reviewed'));
  const history = manager.history(id);
  const serial = history.checkpoints[0].serial;
  await assert.rejects(() => manager.restoreCheckpoint(id, serial, {
    expectedRunId: history.runs[0].id, expectedLatest: serial, expectedKeep: history.keep, retain: [],
  }), { code: 'HISTORY_CHANGED' });
  assert.deepEqual(events, ['stop', 'start']);
  serverFiles.writeSave(id, '_autosave1', Buffer.from('after resuming'));
  const after = manager.history(id);
  assert.equal(after.runs.length, 1);
  assert.equal(after.checkpoints.length, 3);
  const final = after.checkpoints[1];
  assert.equal(final.runId, history.runs[0].id);
  assert.equal(fs.readFileSync(manager.checkpointDownload(id, final.serial), 'utf8'), 'final outgoing save');
});

for (const changeRetention of [false, true]) {
  test(`checkpoint restore port retry ${changeRetention ? 'rejects changed retention' : 'keeps the reviewed checkpoint'}`, async () => {
    let starts = 0;
    const { db, repo, manager, createContainerCalls } = harness(undefined, true, {
      start: async (id: string) => {
        if (++starts === 1) {
          if (changeRetention) setAdvanced(db, { autosavesKeptPerTree: 6 });
          throw new Error('Bind for 0.0.0.0:27015 failed: port is already allocated');
        }
      },
    });
    const id = await activeServer(repo, manager);
    setAdvanced(db, { autosavesKeptPerTree: 5 });
    serverFiles.writeSave(id, '_autosave1', Buffer.from('selected'));
    const { runs, checkpoints } = manager.history(id);
    const serial = checkpoints[0].serial;
    const restore = manager.restoreCheckpoint(id, serial, {
      expectedRunId: runs[0].id, expectedLatest: serial, expectedKeep: 5, retain: [serial],
    });
    if (changeRetention) {
      await assert.rejects(restore, { code: 'HISTORY_CHANGED' });
      assert.equal(createContainerCalls.length, 1);
      assert.equal(manager.history(id).runs.length, 1);
    } else {
      const restored = await restore;
      assert.equal(createContainerCalls.length, 2);
      assert.equal(restored.runs.length, 2);
      assert.deepEqual(restored.checkpoints.find(c => c.serial === serial)?.holds, [restored.runs[0].id]);
      assert.equal(fs.readFileSync(manager.checkpointDownload(id, serial), 'utf8'), 'selected');
    }
  });
}

test('losing Docker connectivity while the new world boots preserves its restore intent', async () => {
  const { db, repo, manager, events } = harness(new Error('Docker socket unavailable'));
  const id = await activeServer(repo, manager);
  await assert.rejects(() => manager.restoreFromSave(id, 'my-world'), /Docker socket unavailable/);
  assert.equal(events.filter(event => event === 'remove').length, 1);
  assert.ok(db.prepare('SELECT 1 FROM history_boot_intents WHERE server_id = ?').get(id));
  await assert.rejects(() => manager.backupNow(id), /operation is in progress/i);
});

test('archived autosaves follow FSM\'s own per-tree setting, not Factorio\'s autosave slots', async () => {
  const { db, repo, manager } = harness();
  const id = await activeServer(repo, manager);
  assert.equal(manager.history(id).keep, 48);
  repo.setSettingsJson(id, JSON.stringify({ autosave_slots: 0 }));
  serverFiles.writeSave(id, '_autosave1', Buffer.from('still archived'));
  assert.equal(manager.history(id).checkpoints[0].available, true);
  setAdvanced(db, { autosavesKeptPerTree: 5 });
  assert.equal(manager.history(id).keep, 5);
  assert.throws(() => setAdvanced(db, { autosavesKeptPerTree: 4 }), /from 5/);
});

test('save inventory identifies only the selected slot revision and explicitly owned files', async () => {
  const { db, repo, manager } = harness();
  const id = await activeServer(repo, manager);
  serverFiles.writeSave(id, '_autosave1', Buffer.from('first'));
  manager.history(id);
  serverFiles.writeSave(id, '_autosave2', Buffer.from('second'));
  manager.history(id);
  await manager.restoreFromSave(id, '_autosave1');
  serverFiles.writeSave(id, 'checkpoint-123-abcd', Buffer.from('private restore'));
  db.prepare('INSERT INTO history_working_saves VALUES (?, ?)').run(id, 'checkpoint-123-abcd');
  serverFiles.writeSave(id, 'checkpoint-456-abcd', Buffer.from('user chose this name'));

  const inventory = manager.listSaves(id);
  assert.equal(inventory.selected, '_autosave1');
  assert.equal(inventory.selectedCheckpointSerial, 1);
  assert.deepEqual(inventory.saves.filter(s => s.working).map(s => s.name), ['checkpoint-123-abcd']);
  assert.ok(inventory.saves.every(s => s.origin === null));

  repo.update(id, { generate_new_save: 1 });
  assert.equal(manager.listSaves(id).selectedCheckpointSerial, null);
  repo.update(id, { generate_new_save: 0 });
  serverFiles.writeSave(id, '_autosave1', Buffer.from('replaced on disk'));
  assert.notEqual(manager.listSaves(id).selectedCheckpointSerial, 1);
  manager.uploadSave(id, 'checkpoint-123-abcd', world('uploaded bytes'));
  const uploaded = manager.listSaves(id).saves.find(s => s.name === 'checkpoint-123-abcd')!;
  assert.equal(uploaded.working, false);
  assert.equal(uploaded.origin, 'uploaded');
  manager.deleteSave(id, uploaded.name);
  serverFiles.writeSave(id, uploaded.name, Buffer.from('external save with reused name'));
  assert.equal(manager.listSaves(id).saves.find(s => s.name === uploaded.name)?.origin, null);
  db.close();
});

test('wizard-generated baselines stay on disk after restoring a manually created save', async () => {
  const { db, repo, manager } = harness();
  const draft = await manager.createDraft({ source: 'generate' });
  const id = draft.id;
  const made = path.join(process.env.DATA_DIR!, 'made.zip');
  fs.writeFileSync(made, 'generated baseline');
  manager.keepTestedWorld(id, made);
  repo.update(id, { lifecycle: 'active', subdomain: 'factory', dns_enabled: 0 } as never);
  await manager.createSave(id, 'another-map');
  const listing = manager.listSaves(id);
  assert.equal(listing.saves.find(s => s.name === draft.save_name)?.working, true);
  assert.equal(listing.saves.find(s => s.name === 'another-map')?.origin, 'manual');
  await manager.restoreFromSave(id, 'another-map');
  assert.equal(fs.readFileSync(serverFiles.savePath(id, draft.save_name)).toString(), 'generated baseline');
  manager.uploadSave(id, draft.save_name, world('player upload'));
  const replacement = manager.listSaves(id).saves.find(s => s.name === draft.save_name)!;
  assert.equal(replacement.working, false);
  assert.equal(replacement.origin, 'uploaded');
  db.close();
});

test('archive failure leaves the current game running when a restart is requested', async () => {
  const { repo, manager, events } = harness(undefined, true);
  const id = await activeServer(repo, manager);
  repo.setStatus(id, 'running', 'fake-container-id');
  serverFiles.writeSave(id, '_autosave1', Buffer.from('new revision'));
  fs.writeFileSync(path.join(serverFiles.localDir(id), 'checkpoints'), 'cannot archive here');

  await assert.rejects(() => manager.restart(id), /EEXIST|ENOTDIR/);
  assert.deepEqual(events, []);
  assert.equal(repo.getById(id)!.status, 'running');

  fs.rmSync(path.join(serverFiles.localDir(id), 'checkpoints'));
  await manager.restart(id);
  assert.equal(manager.history(id).checkpoints[0].available, true);
});

test('a confirmed Docker start failure releases an interrupted restore for retry', async () => {
  const status = { running: false, containerId: 'fake-container-id', state: 'created' };
  const { db, repo, manager, events } = harness(undefined, false, {
    status: async () => status,
    start: async () => {
      throw new Error('Bind for 0.0.0.0:34197 failed: port is already allocated');
    },
  });
  const id = await activeServer(repo, manager);
  db.prepare('INSERT INTO history_boot_intents (server_id, container_id, target_json) VALUES (?, ?, ?)').run(
    id, status.containerId, JSON.stringify({ saveName: 'my-world', source: 'Save my-world', sourceSerial: null }),
  );
  await manager.scanHistory();
  await manager.scanHistory();
  assert.deepEqual(events, ['remove']);
  assert.equal(manager.history(id).runs.length, 1);
  assert.equal(repo.getById(id)!.status, 'stopped');
});

test('a lost Docker start response leaves the intent available for recovery', async () => {
  const { db, repo, manager, events } = harness(undefined, false, {
    start: async () => { throw new Error('socket hang up'); },
  });
  const id = await activeServer(repo, manager);
  await assert.rejects(() => manager.restoreFromSave(id, 'my-world'), /socket hang up/);
  assert.deepEqual(events, ['remove']);
  assert.ok(db.prepare('SELECT 1 FROM history_boot_intents WHERE server_id = ?').get(id));
});

test('offline capture and scheduled backups use the active run even with a newer upload', async () => {
  const { db, repo, manager } = harness();
  const id = await activeServer(repo, manager);
  fs.utimesSync(serverFiles.savePath(id, 'my-world'), 100, 100);
  serverFiles.writeSave(id, '_autosave1', Buffer.from('active checkpoint'));
  fs.utimesSync(serverFiles.savePath(id, '_autosave1'), 110, 110);
  manager.uploadSave(id, 'next-world', world('unrelated'));
  await manager.captureSave(id, 'milestone');
  assert.equal(fs.readFileSync(serverFiles.savePath(id, 'milestone')).toString(), 'active checkpoint');
  assert.equal(manager.listSaves(id).saves.find(s => s.name === 'milestone')?.origin, 'manual');
  await assert.rejects(() => manager.captureSave(id, 'milestone'), /already exists/);
  serverFiles.writeSave(id, 'my-world', Buffer.from('clean shutdown'));
  const backup = await manager.backupNow(id);
  assert.equal(serverFiles.readBackup(id, backup.name).toString(), 'clean shutdown');
  assert.equal(manager.listSaves(id).selected, 'my-world');
  db.close();
});

test('live capture publishes a completed save produced by this RCON call and removes staging files', async () => {
  const zip = new AdmZip();
  zip.addFile('world/level.dat0', Buffer.from('world bytes'));
  const bytes = zip.toBuffer();
  let fail = false;
  const rcon = { send: async (row: { id: string }, command: string) => {
    const match = /^\/save (fsm-capture-[^/]+\/world)$/.exec(command);
    assert.ok(match);
    const output = path.join(serverFiles.savesDir(row.id), match[1] + '.zip');
    const mode = fs.statSync(path.dirname(output)).mode;
    assert.equal(mode & 0o077, 0o077, 'Factorio running under a different UID must be able to list and write the capture directory');
    if (fail) throw new Error('RCON disconnected');
    // Simulate a save whose central directory arrives after the RCON response.
    fs.writeFileSync(output, bytes.subarray(0, bytes.length - 22));
    setTimeout(() => fs.writeFileSync(output, bytes), 20);
    return 'Saving map to /factorio/saves/' + match[1];
  } };
  const { db, repo, manager } = harness(undefined, true, {}, rcon);
  const id = await activeServer(repo, manager);
  const capture = manager.captureSave(id, 'live capture');
  await assert.rejects(() => manager.captureSave(id, 'overlap'), /operation is in progress/);
  await capture;
  assert.deepEqual(fs.readFileSync(serverFiles.savePath(id, 'live capture')), bytes);
  fail = true;
  await assert.rejects(() => manager.captureSave(id, 'failed'), /RCON disconnected/);
  assert.deepEqual(fs.readdirSync(serverFiles.savesDir(id)).sort(), ['live capture.zip', 'my-world.zip']);
  assert.equal(manager.get(id).save_name, 'my-world');
  db.close();
});

test('manual backup retention and restore preserve independently owned files', async () => {
  const { db, repo, manager } = harness();
  const id = await activeServer(repo, manager);
  repo.update(id, { backup_keep_manual: 1 } as never);
  manager.uploadSave(id, 'player', world('original'));
  const old = await manager.backupNow(id, 'player');
  await manager.backupNow(id, 'my-world');
  assert.equal(manager.listBackups(id).length, 2);
  manager.deleteSave(id, 'player');
  manager.uploadSave(id, 'player', world('next upload'));
  const working = await manager.restoreBackup(id, old.name);
  assert.notEqual(working, 'player');
  assert.equal(label(fs.readFileSync(serverFiles.savePath(id, 'player'))), 'next upload');
  assert.equal(label(fs.readFileSync(serverFiles.savePath(id, working))), 'original');
  // Scheduled backups from before they were removed stay listed, and nothing prunes them.
  serverFiles.backupSave(id, 'player', 'auto');
  serverFiles.backupSave(id, 'my-world', 'auto');
  await manager.backupNow(id, 'my-world');
  assert.deepEqual(manager.listBackups(id).map(b => b.kind).sort(), ['auto', 'auto', 'manual', 'manual', 'manual']);
  db.close();
});

test('starting an uploaded world protects its source from Factorio shutdown saves', async () => {
  const { db, repo, manager, createContainerCalls } = harness();
  const id = await activeServer(repo, manager);
  manager.uploadSave(id, 'my-world', world('persistent'));
  await manager.start(id);
  const loaded = (createContainerCalls[0] as { save_name: string }).save_name;
  assert.notEqual(loaded, 'my-world');
  serverFiles.writeSave(id, loaded, Buffer.from('progress on shutdown'));
  assert.equal(label(fs.readFileSync(serverFiles.savePath(id, 'my-world'))), 'persistent');
  const automatic = await manager.backupNow(id);
  assert.equal(automatic.source, 'test-server');
  assert.equal(serverFiles.readBackup(id, automatic.name).toString(), 'progress on shutdown');
  db.close();
});

test('capture rejects ambiguous names, rotating slots and a reserved missing boot file', async () => {
  const { repo, manager } = harness();
  const id = await activeServer(repo, manager);
  serverFiles.writeSave(id, '_autosave1', Buffer.from('checkpoint'));
  repo.update(id, { save_name: 'planned-world' });
  for (const name of ['.zip', 'foo.zip.zip', 'remaining .zip', '_autosave9', 'planned-world']) {
    await assert.rejects(() => manager.captureSave(id, name));
  }
  assert.deepEqual(serverFiles.listSaves(id).map(s => s.name).sort(), ['_autosave1','my-world']);
});

test('uploading over the current file never passes unplayed bytes off as saved progress', async () => {
  const { repo, manager } = harness();
  const id = await activeServer(repo, manager);
  serverFiles.writeSave(id, '_autosave1', Buffer.from('played checkpoint'));
  fs.utimesSync(serverFiles.savePath(id, '_autosave1'), 101, 101);
  manager.uploadSave(id, 'my-world', world('unplayed upload'));
  await manager.captureSave(id, 'before-restart');
  assert.equal(fs.readFileSync(serverFiles.savePath(id, 'before-restart')).toString(), 'played checkpoint');
  serverFiles.writeSave(id, 'my-world', Buffer.from('later shutdown'));
  fs.utimesSync(serverFiles.savePath(id, 'my-world'), Date.now() / 1000 + 1, Date.now() / 1000 + 1);
  await manager.captureSave(id, 'after-stop');
  assert.equal(fs.readFileSync(serverFiles.savePath(id, 'after-stop')).toString(), 'later shutdown');
});

function liveWorld() {
  const zip = new AdmZip();
  zip.addFile('world/level.dat0', Buffer.from('current progress'));
  const bytes = zip.toBuffer();
  const rcon = { send: async (row: { id: string }, command: string) => {
    const match = /^\/save (fsm-capture-[^/]+\/world)$/.exec(command);
    assert.ok(match);
    fs.writeFileSync(path.join(serverFiles.savesDir(row.id), match[1] + '.zip'), bytes);
    return 'Saving map to ' + match[1];
  } };
  return { rcon, bytes };
}

for (const target of ['named save', 'checkpoint', 'backup']) {
  test(`an immediate ${target} restore publishes the requested live copy before shutdown`, async () => {
    const { rcon, bytes } = liveWorld();
    const captureName = 'Before expansion';
    const checkPublished = async (id: string) => {
      assert.deepEqual(fs.readFileSync(serverFiles.savePath(id, captureName)), bytes);
    };
    const { db, repo, manager } = harness(undefined, true, { stop: checkPublished, remove: checkPublished }, rcon);
    const id = await activeServer(repo, manager);
    if (target === 'named save') {
      await manager.restoreFromSave(id, 'my-world', captureName);
    } else if (target === 'checkpoint') {
      serverFiles.writeSave(id, '_autosave1', Buffer.from('checkpoint'));
      const { runs, checkpoints } = manager.history(id);
      const serial = checkpoints[0].serial;
      await manager.restoreCheckpoint(id, serial, { expectedRunId: runs[0].id, expectedLatest: serial, retain: [serial] }, captureName);
      assert.deepEqual(manager.history(id).checkpoints[0].holds, [manager.history(id).runs[0].id]);
    } else {
      const backup = serverFiles.backupSave(id, 'my-world', 'auto');
      await manager.restoreBackup(id, backup, captureName);
    }
    assert.equal(manager.listSaves(id).saves.find(save => save.name === captureName)?.origin, 'manual');
    assert.deepEqual(manager.history(id).runs[0].preRestoreSave, { name: captureName, available: true });
    db.close();
  });
}

test('invalid or duplicate capture names and an RCON failure leave the outgoing world running', async () => {
  const { repo, manager, events } = harness(undefined, true, {}, { send: async () => { throw new Error('RCON disconnected'); } });
  const id = await activeServer(repo, manager);
  repo.setStatus(id, 'running', 'fake-container-id');
  for (const name of ['my-world', 'bad/name', '_autosave10', 'a'.repeat(101)]) {
    await assert.rejects(() => manager.restoreFromSave(id, 'my-world', name), { code: 'PRE_RESTORE_SAVE_NAME' });
  }
  await assert.rejects(() => manager.restoreFromSave(id, 'my-world', 'capture'), /RCON disconnected/);
  assert.deepEqual(events, []);
  assert.equal(manager.get(id).status, 'running');
  assert.equal(manager.history(id).runs.length, 1);
  assert.deepEqual(serverFiles.listSaves(id).map(s => s.name), ['my-world']);
});

test('an invalid target does not trigger a capture and a later load failure preserves the requested copy', async () => {
  const { rcon, bytes } = liveWorld();
  let running = true;
  const { repo, manager } = harness('Error loading level', true, {
    status: async () => ({ running, exists: true, containerId: 'fake-container-id' }),
    remove: async () => { running = false; },
  }, rcon);
  const id = await activeServer(repo, manager);
  await assert.rejects(() => manager.restoreFromSave(id, 'absent', 'before'), /missing/);
  assert.equal(serverFiles.saveExists(id, 'before'), false);
  await assert.rejects(() => manager.restoreFromSave(id, 'my-world', 'before'), /before hosting/);
  assert.deepEqual(fs.readFileSync(serverFiles.savePath(id, 'before')), bytes);
  assert.equal(manager.listSaves(id).saves.find(save => save.name === 'before')?.origin, 'manual');
  assert.equal(manager.history(id).runs.length, 1);
});

test('a server that stopped after review cannot substitute an offline save for a requested live capture', async () => {
  const { repo, manager, events } = harness();
  const id = await activeServer(repo, manager);
  repo.setStatus(id, 'running', 'fake-container-id');
  await assert.rejects(() => manager.restoreFromSave(id, 'my-world', 'before'), /running/);
  assert.deepEqual(events, []);
  assert.equal(serverFiles.saveExists(id, 'before'), false);
});

test('a recovered restore links to the capture made before the manager lost contact', async () => {
  const { rcon } = liveWorld();
  let reportHosting = false;
  const { repo, manager } = harness(undefined, true, {
    logs: async () => {
      if (!reportHosting) throw new Error('Docker connection interrupted');
      return 'Hosting game';
    },
  }, rcon);
  const id = await activeServer(repo, manager);
  await assert.rejects(() => manager.restoreFromSave(id, 'my-world', 'before'), /connection interrupted/);
  reportHosting = true;
  await manager.scanHistory();
  assert.deepEqual(manager.history(id).runs[0].preRestoreSave, { name: 'before', available: true });
});

test('capturing under a former working filename gives the new manual save normal retention', async () => {
  const { rcon, bytes } = liveWorld();
  const { db, repo, manager } = harness(undefined, true, {}, rcon);
  const id = await activeServer(repo, manager);
  // A previous working file was removed externally before its cleanup finished.
  db.prepare('INSERT INTO history_working_saves (server_id, save_name) VALUES (?, ?)').run(id, 'former working name');
  await manager.restoreFromSave(id, 'my-world', 'former working name');
  assert.deepEqual(fs.readFileSync(serverFiles.savePath(id, 'former working name')), bytes);
  assert.equal(manager.listSaves(id).saves.find(s => s.name === 'former working name')?.working, false);
  db.close();
});


test('debug logs time server start and backup stages without recording dependency errors or input names', async t => {
  const { attachManagerLog, setManagerDebug } = await import('../src/lib/logger.js');
  const lines: string[] = [];
  const detach = attachManagerLog(line => lines.push(line));
  setManagerDebug(true);
  t.after(() => { detach(); setManagerDebug(false); });
  const { repo, manager } = harness();
  const id = await activeServer(repo, manager);
  await manager.start(id);
  await manager.backupNow(id, 'my-world');
  await assert.rejects(() => manager.backupNow(id, 'private-save-title'));
  serverFiles.deleteSave(id, 'my-world');
  await assert.rejects(() => manager.start(id), /no other saves/);
  assert.ok(lines.some(l => l.includes(id) && /server start failed.*\d+ ms/i.test(l)));
  assert.ok(lines.some(l => l.includes(id) && /start.*container.*completed.*\d+ ms/i.test(l)));
  assert.ok(lines.some(l => l.includes(id) && /backup.*completed.*\d+ ms/i.test(l)));
  assert.ok(lines.some(l => l.includes(id) && /backup.*failed.*\d+ ms/i.test(l)));
  assert.doesNotMatch(lines.join('\n'), /private-save-title/);
});

test('a server on a template cannot pick its own Factorio version, but can set its player limit', async () => {
  const { repo, manager } = harness();
  const id = await activeServer(repo, manager);
  repo.update(id, { modpack_mounted: 1, factorio_tag: '2.1.25' } as never);
  await assert.rejects(() => manager.update(id, { factorioTag: 'stable' }), /Server Template decides its Factorio version/);
  await manager.update(id, { factorioTag: '2.1.25', maxPlayers: 4 });
  const row = repo.getById(id)!;
  assert.deepEqual([row.factorio_tag, row.max_players, row.max_players_overridden], ['2.1.25', 4, 1]);
});

test('a running server knows what its next start would change, and undoing it clears that', async () => {
  const { db, repo, manager } = harness('Hosting game at IP ADDR', true);
  const id = await activeServer(repo, manager, 'reasons');
  const texts = () => manager.restartReasons(id).map((r) => r.text);
  assert.deepEqual(texts(), []);
  await manager.start(id);
  assert.deepEqual(texts(), []);
  await manager.setServerWhitelist(id, ['secret-ann']);
  await manager.update(id, { maxPlayers: 4 });
  await manager.updateSettings(id, { game_password: 'hush' });
  assert.deepEqual(texts(), ['Settings changed', 'Whitelist changed']);
  const stored = repo.getById(id)!.applied_json!;
  assert.ok(!stored.includes('hush') && !stored.includes('secret-ann'));
  await manager.setServerWhitelist(id, []);
  await manager.updateSettings(id, {});
  manager.resetSetting(id, 'maxPlayers');
  assert.deepEqual(texts(), []);
  // Template changes: a new version, then its settings, then the game alone.
  const base = { template: 't', name: 'Pack', folder: 't', tag: '2.1.25', config: null as string | null };
  let next = base;
  let note = '';
  manager.templates = { nextStart: () => next, publishNote: () => note, useNewest() {}, nextVersion: () => null, releaseFolder() {} } as never;
  repo.update(id, { modpack_mounted: 1, applied_modpack_id: 't', mods_folder: 't', factorio_tag: '2.1.25' } as never);
  repo.update(id, { applied_json: JSON.stringify({ ...JSON.parse(stored), at: '', template: 't', folder: 't', tag: '2.1.25', config: null, parts: { ...JSON.parse(stored).parts, mods: 'template' } }) } as never);
  assert.deepEqual(texts(), []);
  next = { ...base, tag: '2.1.26' };
  assert.deepEqual(manager.restartReasons(id), [{ kind: 'update', text: 'Factorio 2.1.25 → 2.1.26' }]);
  next = { ...base, config: '{"maxPlayers":3}' };
  note = 'fewer players';
  assert.deepEqual(manager.restartReasons(id), [{ kind: 'template', text: 'New version of Pack: fewer players' }]);
  db.close();
});

/** A save whose header lists these mods. */
async function worldWith(names: string[]): Promise<Buffer> {
  const { default: AdmZip } = await import('adm-zip');
  const str = (t: string) => Buffer.concat([Buffer.from([t.length]), Buffer.from(t)]);
  const version = Buffer.alloc(8);
  [2, 0, 77, 0].forEach((n, i) => version.writeUInt16LE(n, i * 2));
  const zip = new AdmZip();
  zip.addFile('w/level-init.dat', Buffer.concat([
    version, Buffer.from([0]), str(''), str('freeplay'), str('base'), Buffer.alloc(20), Buffer.from([names.length]),
    ...names.flatMap((n) => [str(n), Buffer.from([1, 0, 0]), Buffer.alloc(4)]), Buffer.alloc(64, 0xab),
  ]));
  return zip.toBuffer();
}

async function templateServer(t: ReturnType<typeof harness>, subdomain: string, mods: string[]) {
  const id = await activeServer(t.repo, t.manager, subdomain);
  t.repo.update(id, { modpack_mounted: 1, applied_modpack_id: 'tpl', mods_folder: 'tpl' } as never);
  serverFiles.writeModList('pack-tpl', [{ name: 'base', enabled: true }, ...mods.map((name) => ({ name, enabled: true }))]);
  t.manager.packMods = { ensure: async () => {} } as never;
  t.manager.templates = {
    nextStart: () => ({ template: 'tpl', name: 'T', folder: 'tpl', tag: '', config: null }),
    publishNote: () => '', useNewest() {}, nextVersion: () => null, releaseFolder() {},
  } as never;
  return id;
}

test('a world that loses mods is backed up first, started, and says so until dismissed', async () => {
  const t = harness();
  const id = await templateServer(t, 'loses', ['kept']);
  serverFiles.writeSave(id, 'my-world', await worldWith(['base', 'kept', 'gone']));
  await t.manager.start(id);
  const warning = JSON.parse(t.repo.getById(id)!.world_warning_json!);
  assert.deepEqual(warning.missing, ['gone']);
  assert.ok(serverFiles.listBackups(id).some((b) => b.name === warning.backup));
  assert.match(t.db.prepare<{ message: string }>('SELECT message FROM restart_events').get()!.message, /without mods its world uses: gone/);
  t.manager.dismissWorldWarning(id);
  assert.equal(t.repo.getById(id)!.world_warning_json, null);
});

test('a world with all its mods starts without a backup or warning', async () => {
  const t = harness();
  const id = await templateServer(t, 'complete', ['kept']);
  serverFiles.writeSave(id, 'my-world', await worldWith(['base', 'kept']));
  await t.manager.start(id);
  assert.equal(t.repo.getById(id)!.world_warning_json ?? null, null);
  assert.deepEqual(serverFiles.listBackups(id), []);
});

test('without a backup, a world that would lose mods is not started', async () => {
  const t = harness();
  const id = await templateServer(t, 'nobackup', []);
  serverFiles.writeSave(id, 'my-world', await worldWith(['base', 'gone']));
  const real = serverFiles.backupSave;
  serverFiles.backupSave = () => {
    throw new Error('disk full');
  };
  try {
    await assert.rejects(() => t.manager.start(id), /gone.*couldn't be backed up.*disk full/s);
  } finally {
    serverFiles.backupSave = real;
  }
  assert.equal(t.createContainerCalls.length, 0);
});

test('a world made without testing is still checked for missing mods', async () => {
  const t = harness();
  const id = await templateServer(t, 'untested', []);
  serverFiles.writeSave(id, 'my-world', await worldWith(['base', 'gone']));
  t.repo.update(id, { generate_new_save: 1 } as never);
  await t.manager.start(id);
  assert.deepEqual(JSON.parse(t.repo.getById(id)!.world_warning_json!).missing, ['gone']);
});

test('changing templates says what is lost, and refuses an older Factorio', async () => {
  const t = harness();
  const id = await templateServer(t, 'switch', ['kept']);
  serverFiles.writeSave(id, 'my-world', await worldWith(['base', 'kept', 'gone']));
  t.repo.update(id, { template_config_json: JSON.stringify({ maxPlayers: 5, whitelist: ['ann'], adminlist: ['bob'], settings: { autosave_interval: 3 } }) } as never);
  const to = (version: string, config: object | null = null) =>
    t.manager.templateChange(id, { id: 'tpl', name: 'New', version, config_json: config && JSON.stringify(config) }, 'Old');
  const c = await to('2.1.0');
  assert.equal(c.blocked, null);
  assert.deepEqual([c.missing, c.version], [['gone'], { from: '2.0.77', to: '2.1.0' }]);
  assert.deepEqual([c.whitelistLost, c.adminsLost, c.opens], [['ann'], ['bob'], true]);
  assert.ok(c.settings.some((x) => x.what === 'Minutes between autosaves' && x.from === '3' && x.to === '10'));
  assert.equal((await to('2.1.0', { whitelist: ['eve'] })).opens, false);
  // What the server sets itself doesn't change.
  t.repo.update(id, { max_players: 2, max_players_overridden: 1 } as never);
  assert.ok(!(await to('2.1.0')).settings.some((x) => x.what === 'Max players'));
  assert.match((await to('2.0.60')).blocked!, /last used in Factorio 2.0.77/);
  assert.equal((await to('stable')).blocked, null, 'an unknown version blocks nothing');
  serverFiles.deleteSave(id, 'my-world');
  assert.equal((await to('2.0.60')).blocked, null, 'no world, nothing to open');
});


test('restoring a save keeps the autosaves made since it as a fork, unless told not to, and a fork releases whole', async () => {
  const { repo, manager } = harness();
  const id = await activeServer(repo, manager);
  const old = new Date(Date.now() - 3_600_000);
  fs.utimesSync(serverFiles.savePath(id, 'my-world'), old, old);
  await manager.start(id);
  // Play since the save: an autosave, archived on the next look at the history.
  serverFiles.writeSave(id, '_autosave1', world('played since'));
  const before = manager.history(id);
  assert.equal(before.checkpoints.length, 1);

  await manager.restoreFromSave(id, 'my-world');
  const after = manager.history(id);
  const fork = after.runs[0].id;
  const kept = after.checkpoints.filter((c) => c.holds.includes(fork)).map((c) => c.serial).sort();
  // The autosave played since. (A running server's last autosave as it stops would join it.)
  assert.equal(kept.length, 1, JSON.stringify(after.checkpoints));

  assert.equal(manager.forkSummary(id).count, 1, 'the card counts one fork');
  assert.ok(manager.forkSummary(id).bytes > 0);
  const review = { expectedHolds: kept, expectedKeep: after.keep, expectedLatest: after.checkpoints[0]?.serial ?? null };
  assert.throws(() => manager.releaseFork(id, fork, { ...review, expectedHolds: [] }), /changed/i);
  manager.releaseFork(id, fork, review);
  assert.ok(manager.history(id).checkpoints.every((c) => c.holds.length === 0));
  assert.deepEqual(manager.forkSummary(id), { count: 0, bytes: 0 });

  // Told not to keep them: nothing is held.
  serverFiles.writeSave(id, '_autosave1', world('more play'));
  manager.history(id);
  await manager.restoreFromSave(id, 'my-world', undefined, false);
  const none = manager.history(id);
  assert.ok(none.checkpoints.every((c) => !c.holds.includes(none.runs[0].id)));
});

test('a new world is made from the map settings; starting on it keeps the whole run it leaves as a fork', async () => {
  const { repo, manager } = harness();
  const id = await activeServer(repo, manager);
  await manager.start(id);
  serverFiles.writeSave(id, '_autosave1', world('old world'));
  const before = manager.history(id);
  assert.equal(before.checkpoints.length, 1);

  // Only made: no restore, no fork.
  await manager.newWorld(id, 'fresh', { start: false, keepFork: true });
  assert.equal(serverFiles.saveExists(id, 'fresh'), true);
  assert.equal(manager.history(id).runs.length, before.runs.length);
  await assert.rejects(manager.newWorld(id, 'fresh', { start: false, keepFork: true }), /already exists/);

  await manager.newWorld(id, 'fresh-2', { start: true, keepFork: true });
  const after = manager.history(id);
  assert.equal(after.runs[0].source, 'New world fresh-2');
  assert.deepEqual(after.checkpoints.filter((c) => c.holds.includes(after.runs[0].id)).map((c) => c.serial), [before.checkpoints[0].serial]);
});

test('a new server keeps its world, as it was made, in Manual saves; one from an upload keeps the upload', async () => {
  const { repo, manager } = harness();
  // A tested world: kept straight away when the server is created.
  const tested = await manager.createDraft({ source: 'generate', name: 'Tested' });
  const testedFile = path.join(os.tmpdir(), `tested-${tested.id}.zip`);
  fs.writeFileSync(testedFile, world('tested map'));
  manager.keepTestedWorld(tested.id, testedFile);
  await manager.finalize(tested.id);
  assert.equal(label(fs.readFileSync(serverFiles.savePath(tested.id, 'starting-world'))), 'tested map');
  assert.equal(manager.listSaves(tested.id).saves.find((s) => s.name === 'starting-world')?.origin, 'manual');

  // A world Factorio makes at the first start: kept at the first check once it's there, once.
  const made = await manager.createDraft({ source: 'generate', name: 'Made' });
  await manager.finalize(made.id);
  repo.setStatus(made.id, 'running', 'fake-container-id');
  await manager.scanHistory({ captureAutosaves: false });
  assert.equal(serverFiles.saveExists(made.id, 'starting-world'), false, 'nothing yet');
  serverFiles.writeSave(made.id, repo.getById(made.id)!.save_name, world('fresh map'));
  await manager.scanHistory({ captureAutosaves: false });
  assert.equal(label(fs.readFileSync(serverFiles.savePath(made.id, 'starting-world'))), 'fresh map');
  serverFiles.writeSave(made.id, repo.getById(made.id)!.save_name, world('played'));
  await manager.scanHistory({ captureAutosaves: false });
  assert.equal(serverFiles.saveExists(made.id, 'starting-world-2'), false, 'only the first time');

  // From an uploaded save: the upload itself is the kept copy, listed as uploaded.
  const uploaded = await manager.createDraft({ source: 'save', name: 'Uploaded' });
  await manager.stageDraftSave(uploaded.id, world('their world'), 'their.zip');
  await manager.finalize(uploaded.id);
  await manager.scanHistory({ captureAutosaves: false });
  assert.equal(serverFiles.saveExists(uploaded.id, 'starting-world'), false);
  assert.equal(manager.listSaves(uploaded.id).saves.find((s) => s.name === 'their')?.origin, 'uploaded');
});
