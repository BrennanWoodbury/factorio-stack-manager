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
  assert.equal(serverFiles.readSave(id, target).toString(), 'restore me');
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
  assert.equal(serverFiles.readSave(id, target).toString(), 'named save');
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
  const { repo, manager, events } = harness(undefined, true);
  const id = await activeServer(repo, manager);
  repo.setSettingsJson(id, JSON.stringify({ autosave_slots: 1 }));
  serverFiles.writeSave(id, '_autosave1', Buffer.from('reviewed'));
  const history = manager.history(id);
  const serial = history.checkpoints[0].serial;

  const restored = await manager.restoreCheckpoint(id, serial, {
    expectedRunId: history.runs[0].id, expectedLatest: serial, retain: [serial],
    expectedKeep: 1, expectedEndpointHolds: [{ serial, holds: [] }],
  });

  assert.deepEqual(events, ['stop', 'remove', 'start']);
  assert.equal(serverFiles.readSave(id, repo.getById(id)!.save_name).toString(), 'reviewed');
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
  const { repo, manager, events } = harness(undefined, true, {
    stop: async (id: string) => {
      events.push('stop');
      serverFiles.writeSave(id, '_autosave1', Buffer.from('final outgoing save'));
      await manager.updateSettings(id, { autosave_slots: 3 });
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
    const { repo, manager, createContainerCalls } = harness(undefined, true, {
      start: async (id: string) => {
        if (++starts === 1) {
          if (changeRetention) await manager.updateSettings(id, { autosave_slots: 0 });
          throw new Error('Bind for 0.0.0.0:27015 failed: port is already allocated');
        }
      },
    });
    const id = await activeServer(repo, manager);
    await manager.updateSettings(id, { autosave_slots: 1 });
    serverFiles.writeSave(id, '_autosave1', Buffer.from('selected'));
    const { runs, checkpoints } = manager.history(id);
    const serial = checkpoints[0].serial;
    const restore = manager.restoreCheckpoint(id, serial, {
      expectedRunId: runs[0].id, expectedLatest: serial, expectedKeep: 1, retain: [serial],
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

test('checkpoint retention follows effective autosave slots, including zero', async () => {
  const { repo, manager } = harness();
  const id = await activeServer(repo, manager);
  assert.equal(manager.history(id).keep, 25);
  repo.setSettingsJson(id, JSON.stringify({ autosave_slots: 'invalid' }));
  assert.equal(manager.history(id).keep, 25);
  repo.setSettingsJson(id, JSON.stringify({ autosave_slots: 0 }));
  serverFiles.writeSave(id, '_autosave1', Buffer.from('record only'));
  const history = manager.history(id);
  assert.equal(history.keep, 0);
  assert.equal(history.checkpoints[0].available, false);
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
  manager.uploadSave(id, 'checkpoint-123-abcd', Buffer.from('uploaded bytes'));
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
  assert.equal(serverFiles.readSave(id, draft.save_name).toString(), 'generated baseline');
  manager.uploadSave(id, draft.save_name, Buffer.from('player upload'));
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

  repo.setSettingsJson(id, JSON.stringify({ autosave_slots: 0 }));
  await manager.restart(id);
  assert.equal(manager.history(id).checkpoints[0].available, false);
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
  manager.uploadSave(id, 'next-world', Buffer.from('unrelated'));
  await manager.captureSave(id, 'milestone');
  assert.equal(serverFiles.readSave(id, 'milestone').toString(), 'active checkpoint');
  assert.equal(manager.listSaves(id).saves.find(s => s.name === 'milestone')?.origin, 'manual');
  await assert.rejects(() => manager.captureSave(id, 'milestone'), /already exists/);
  serverFiles.writeSave(id, 'my-world', Buffer.from('clean shutdown'));
  const backup = await manager.backupNow(id, undefined, 'auto');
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
  assert.deepEqual(serverFiles.readSave(id, 'live capture'), bytes);
  fail = true;
  await assert.rejects(() => manager.captureSave(id, 'failed'), /RCON disconnected/);
  assert.deepEqual(fs.readdirSync(serverFiles.savesDir(id)).sort(), ['live capture.zip', 'my-world.zip']);
  assert.equal(manager.get(id).save_name, 'my-world');
  db.close();
});

test('manual backup retention and restore preserve independently owned files', async () => {
  const { db, repo, manager } = harness();
  const id = await activeServer(repo, manager);
  repo.update(id, { backup_keep_manual: 1, backup_keep: 1 } as never);
  manager.uploadSave(id, 'player', Buffer.from('original'));
  const old = await manager.backupNow(id, 'player');
  await manager.backupNow(id, 'my-world');
  assert.equal(manager.listBackups(id).length, 2);
  manager.deleteSave(id, 'player');
  manager.uploadSave(id, 'player', Buffer.from('next upload'));
  const working = await manager.restoreBackup(id, old.name);
  assert.notEqual(working, 'player');
  assert.equal(serverFiles.readSave(id, 'player').toString(), 'next upload');
  assert.equal(serverFiles.readSave(id, working).toString(), 'original');
  await manager.backupNow(id, 'player', 'auto');
  const newest = await manager.backupNow(id, 'my-world', 'auto');
  assert.deepEqual(manager.listBackups(id).filter(b => b.kind === 'auto').map(b => b.name), [newest.name]);
  assert.deepEqual(manager.listBackups(id).map(b => b.kind).sort(), ['auto', 'manual', 'manual']);
  db.close();
});

test('starting an uploaded world protects its source from Factorio shutdown saves', async () => {
  const { db, repo, manager, createContainerCalls } = harness();
  const id = await activeServer(repo, manager);
  manager.uploadSave(id, 'my-world', Buffer.from('persistent'));
  await manager.start(id);
  const loaded = (createContainerCalls[0] as { save_name: string }).save_name;
  assert.notEqual(loaded, 'my-world');
  serverFiles.writeSave(id, loaded, Buffer.from('progress on shutdown'));
  assert.equal(serverFiles.readSave(id, 'my-world').toString(), 'persistent');
  const automatic = await manager.backupNow(id, undefined, 'auto');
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
  manager.uploadSave(id, 'my-world', Buffer.from('unplayed upload'));
  await manager.captureSave(id, 'before-restart');
  assert.equal(serverFiles.readSave(id, 'before-restart').toString(), 'played checkpoint');
  serverFiles.writeSave(id, 'my-world', Buffer.from('later shutdown'));
  fs.utimesSync(serverFiles.savePath(id, 'my-world'), Date.now() / 1000 + 1, Date.now() / 1000 + 1);
  await manager.captureSave(id, 'after-stop');
  assert.equal(serverFiles.readSave(id, 'after-stop').toString(), 'later shutdown');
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
      assert.deepEqual(serverFiles.readSave(id, captureName), bytes);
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
  assert.deepEqual(serverFiles.readSave(id, 'before'), bytes);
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
  assert.deepEqual(serverFiles.readSave(id, 'former working name'), bytes);
  assert.equal(manager.listSaves(id).saves.find(s => s.name === 'former working name')?.working, false);
  db.close();
});

const oldImage = 'sha256:' + '1'.repeat(64);
const newImage = 'sha256:' + '2'.repeat(64);

function imageUpdateHarness({ exists = true, initiallyRunning = true, finalSave = true, failCreation = false,
  loadedWorld = '', shutdownWorld = 'my-world', bootLogError = false, exitCode = 0, shutdownTail = '  34.095 Goodbye', oomKilled = false,
  stopServersOnShutdown = false, onCreate = () => {}, onStart = async () => {}, interruptAt = '', requireScopedLogs = false } = {}) {
  let running = initiallyRunning;
  let containerId = exists ? 'original-container' : undefined;
  let imageId = exists ? oldImage : undefined;
  let bootSave = 'my-world';
  let localId = newImage;
  let updateLabel: string | undefined;
  let created = false;
  const interrupt = (boundary: string) => {
    if (interruptAt === boundary) {
      interruptAt = '';
      throw new Error('interrupted ' + boundary);
    }
  };
  const operations: string[] = [];
  const { rcon } = liveWorld();
  const finalZip = new AdmZip();
  finalZip.addFile('world/level.dat0', Buffer.from('after the recovery capture'));
  const final = finalZip.toBuffer();
  let serverId: string;
  const h = harness(undefined, initiallyRunning, {
    imageFor: (row: { factorio_tag: string }) => 'factorio:' + (row.factorio_tag || 'stable'),
    pullImage: async (image: string) => { operations.push('pull ' + image); },
    imageIdentity: async (ref: string) => ({
      id: ref === oldImage ? oldImage : localId, factorioVersion: '2.0.1',
    }),
    status: async (id: string) => {
      serverId = id;
      return { exists: !!containerId, running, containerId, imageId, imageUpdateId: updateLabel, saveName: bootSave,
        state: running ? 'running' : created ? 'created' : 'exited', exitCode, oomKilled, restartCount: 0 };
    },
    stopForImageUpdate: async (container: string) => {
      assert.equal(container, containerId);
      interrupt('before stop');
      operations.push(container === 'original-container' ? 'stop' : 'stop replacement');
      running = false;
      if (container === 'original-container' && finalSave) serverFiles.writeSave(serverId, 'my-world', final);
      interrupt('after stop');
    },
    stop: async () => {
      if (!containerId) throw new Error('No such container');
      interrupt('operator stop');
      operations.push('operator stop');
      running = false;
    },
    removeStopped: async (container: string) => {
      assert.equal(container, containerId);
      assert.equal(running, false);
      operations.push('remove');
      containerId = undefined;
      imageId = undefined;
    },
    createContainer: async (row: { save_name: string; generate_new_save: number }, _dir: string, pinned?: string, label?: string) => {
      operations.push('create');
      onCreate();
      if (failCreation) { failCreation = false; throw new Error('disk full'); }
      if (pinned !== undefined) assert.equal(pinned, newImage);
      assert.equal(row.generate_new_save, 0);
      bootSave = row.save_name;
      imageId = pinned ?? localId;
      updateLabel = label;
      created = true;
      containerId = pinned ? 'new-container' : 'restored-container';
      interrupt('after create');
      return containerId;
    },
    start: async () => { operations.push('start'); await onStart(); running = true; created = false; },
    stopAllManaged: async () => { operations.push('sweep'); running = false; return 0; },
    logs: async (_id: string, _tail: number, boot?: { containerId?: string }) => {
      if (requireScopedLogs) assert.equal(boot?.containerId, containerId);
      if (!running && containerId === 'original-container') {
        return '  33.816 Quitting: signal.\n  33.816 Info MainLoop.cpp:447: Saving map as /factorio/saves/' + shutdownWorld + '.zip\n' + shutdownTail;
      }
      if (bootLogError) { bootLogError = false; throw new Error('lost Docker response'); }
      return '   0.917 Loading map /factorio/saves/' + (loadedWorld || bootSave) + '.zip: 123 bytes\nHosting game at IP ADDR';
    },
  }, { ...rcon, disconnect: async () => {} }, { stopServersOnShutdown });
  return { ...h, final, operations, retag: () => { localId = oldImage; } };
}

test('per-server checks pull the configured tag and compare immutable IDs, even with identical version labels', async () => {
  for (const exists of [true, false]) {
    const { repo, manager, operations } = imageUpdateHarness({ exists, initiallyRunning: false });
    const id = await activeServer(repo, manager);
    repo.update(id, { factorio_tag: 'experimental' });
    const check = await manager.checkImageUpdate(id);
    assert.equal(check.image, 'factorio:experimental');
    assert.equal(check.targetId, newImage);
    assert.equal(check.currentId, exists ? oldImage : null);
    assert.equal(check.available, exists);
    assert.equal(check.running, false);
    assert.deepEqual(operations, ['pull factorio:experimental']);
  }
});

test('a stopped server receives the pinned image without starting or saving', async () => {
  const { repo, manager, operations } = imageUpdateHarness({ initiallyRunning: false });
  const id = await activeServer(repo, manager);
  await manager.applyImageUpdate(id, newImage);
  assert.deepEqual(operations, ['remove', 'create']);
  assert.equal(manager.get(id).desired_state, 'stopped');
  assert.equal(manager.get(id).container_id, 'new-container');
  assert.deepEqual(manager.listSaves(id).saves.map(s => s.name), ['my-world']);
});

test('a moved image tag or a cancelled update leaves the current game intact', async () => {
  const { repo, manager, operations, retag } = imageUpdateHarness();
  const id = await activeServer(repo, manager);
  await assert.rejects(() => manager.applyImageUpdate(id, newImage, async () => {
    await assert.rejects(() => manager.stop(id), /in progress/);
    throw new Error('player joined');
  }), /player joined/);
  retag();
  await assert.rejects(() => manager.applyImageUpdate(id, newImage), /changed|check again/i);
  assert.deepEqual(operations, []);
  assert.deepEqual(manager.listSaves(id).saves.map(s => s.name), ['my-world']);
});

test('image update continues the same history run from the verified final shutdown world', async () => {
  const { repo, manager, operations, final } = imageUpdateHarness();
  const id = await activeServer(repo, manager);
  const run = manager.history(id).runs[0].id;
  await manager.applyImageUpdate(id, newImage, async () => { operations.push('ready'); });
  assert.deepEqual(operations, ['ready', 'stop', 'remove', 'create', 'start']);
  assert.deepEqual(serverFiles.readSave(id, manager.get(id).save_name), final);
  assert.equal(manager.history(id).runs[0].id, run);
  assert.equal(manager.get(id).container_id, 'new-container');
  assert.equal(manager.get(id).desired_state, 'running');
  assert.equal(manager.listSaves(id).saves.filter(s => s.name.startsWith('image-update-recovery-')).length, 1);
});

test('an unverified shutdown keeps the stopped container and a named recovery copy', async () => {
  const { repo, manager, operations } = imageUpdateHarness({ finalSave: false });
  const id = await activeServer(repo, manager);
  await assert.rejects(() => manager.applyImageUpdate(id, newImage), /shutdown.*image-update-recovery-/i);
  assert.deepEqual(operations, ['stop']);
  assert.equal(manager.get(id).desired_state, 'stopped');
  assert.equal(manager.listSaves(id).saves.filter(s => s.name.startsWith('image-update-recovery-')).length, 1);
});

test('creation failure leaves the exact verified final world selected for a retry', async () => {
  const { repo, manager, final } = imageUpdateHarness({ failCreation: true });
  const id = await activeServer(repo, manager);
  repo.update(id, { save_name: 'queued-save', generate_new_save: 1 });
  await assert.rejects(() => manager.applyImageUpdate(id, newImage), /disk full/);
  const row = manager.get(id);
  assert.equal(row.generate_new_save, 0);
  assert.deepEqual(serverFiles.readSave(id, row.save_name), final);
  assert.equal(row.desired_state, 'stopped');
});

test('wizard drafts cannot check or apply game image updates', async () => {
  const { manager, operations } = imageUpdateHarness();
  const draft = await manager.createDraft({ source: 'generate' });
  await assert.rejects(() => manager.checkImageUpdate(draft.id), /not found/i);
  await assert.rejects(() => manager.applyImageUpdate(draft.id, newImage), /not found/i);
  assert.deepEqual(operations, []);
});

test('cancellation immediately before a stopped-container replacement preserves the original', async () => {
  const { repo, manager, operations } = imageUpdateHarness({ initiallyRunning: false });
  const id = await activeServer(repo, manager);
  await assert.rejects(() => manager.applyImageUpdate(id, newImage, async running => {
    assert.equal(running, false);
    throw new Error('disabled');
  }), /disabled/);
  assert.deepEqual(operations, []);
});

test('failed stopped creation can be retried without starting the game', async () => {
  const { repo, manager, operations } = imageUpdateHarness({ initiallyRunning: false, failCreation: true });
  const id = await activeServer(repo, manager);
  await assert.rejects(() => manager.applyImageUpdate(id, newImage), /disk full/);
  const retry = await manager.checkImageUpdate(id);
  assert.equal(retry.available, true);
  assert.equal(retry.currentId, null);
  await manager.applyImageUpdate(id, newImage);
  assert.deepEqual(operations, ['remove', 'create', 'pull factorio:stable', 'create']);
  assert.equal(manager.get(id).container_id, 'new-container');
  assert.equal(manager.get(id).desired_state, 'stopped');
});

test('interrupted verification releases the lifecycle lock when the boot log identifies a different world', async () => {
  const { repo, manager, operations } = imageUpdateHarness({ loadedWorld: 'different-world', bootLogError: true });
  const id = await activeServer(repo, manager);
  await assert.rejects(() => manager.applyImageUpdate(id, newImage), /lost Docker response/);
  await manager.scanHistory({ captureAutosaves: false });
  assert.doesNotThrow(() => manager.history(id));
  assert.equal(manager.get(id).desired_state, 'stopped');
  assert.deepEqual(operations, ['stop', 'remove', 'create', 'start', 'stop replacement']);
  assert.equal((await manager.checkImageUpdate(id)).running, false);
});

test('a changed save cannot stand in for a different world written during shutdown', async () => {
  const { repo, manager, operations } = imageUpdateHarness({ shutdownWorld: 'other-factory' });
  const id = await activeServer(repo, manager);
  await assert.rejects(() => manager.applyImageUpdate(id, newImage), /shutdown.*image-update-recovery-/i);
  assert.deepEqual(operations, ['stop']);
});

test('a replacement that explicitly loads a different world is stopped with the verified world still selected', async () => {
  const { repo, manager, operations, final } = imageUpdateHarness({ loadedWorld: 'a-different-factory' });
  const id = await activeServer(repo, manager);
  await assert.rejects(() => manager.applyImageUpdate(id, newImage), /loaded.*different-factory/i);
  assert.deepEqual(operations, ['stop', 'remove', 'create', 'start', 'stop replacement']);
  assert.equal((await manager.checkImageUpdate(id)).running, false);
  assert.equal(manager.get(id).desired_state, 'stopped');
  assert.deepEqual(serverFiles.readSave(id, manager.get(id).save_name), final);
  assert.doesNotThrow(() => manager.history(id));
});

test('a SIGTERM shutdown can finish saving before the entrypoint cuts off Goodbye', async () => {
  const progress = '1353.660 Info MainLoop.cpp:444: Saving progress: 100.000000%';
  const disconnect = '1353.855 Info ServerMultiplayerManager.cpp:120: Disconnecting multiplayer connection.';
  const completed = [progress, disconnect, 'Session terminated, killing shell... ...killed.'].join('\n');
  for (const options of [{}, { interruptAt: 'after stop' }]) {
    const { repo, manager, final } = imageUpdateHarness({ exitCode: 143, shutdownTail: completed, ...options });
    const id = await activeServer(repo, manager);
    if (options.interruptAt) {
      await assert.rejects(() => manager.applyImageUpdate(id, newImage), /interrupted after stop/);
      await manager.scanHistory();
    } else {
      await manager.applyImageUpdate(id, newImage);
    }
    assert.equal(manager.get(id).container_id, 'new-container');
    assert.deepEqual(serverFiles.readSave(id, manager.get(id).save_name), final);
  }

  for (const options of [
    { shutdownTail: '' }, { shutdownTail: progress }, { shutdownTail: disconnect },
    { shutdownTail: [disconnect, progress].join('\n') },
    { shutdownTail: [progress, '1353.700 Error Util.cpp:81: Failed to save map', disconnect].join('\n') },
    { exitCode: 137 }, { oomKilled: true }, { finalSave: false }, { shutdownWorld: 'other' },
  ]) {
    const { repo, manager, operations } = imageUpdateHarness({ exitCode: 143, shutdownTail: completed, ...options });
    const id = await activeServer(repo, manager);
    await assert.rejects(() => manager.applyImageUpdate(id, newImage), /shutdown/i);
    assert.deepEqual(operations, ['stop']);
  }
});

test('a complete shutdown save and Goodbye verify a SIGTERM wrapper exit', async () => {
  const { repo, manager, operations } = imageUpdateHarness({ exitCode: 143 });
  const id = await activeServer(repo, manager);
  await manager.applyImageUpdate(id, newImage);
  assert.ok(operations.includes('start'));
});

test('a shutdown during replacement creation keeps the boot intent for the next startup', async () => {
  for (const stopServersOnShutdown of [true, false]) {
    const { repo, manager, db, operations, final } = imageUpdateHarness({
      stopServersOnShutdown, onCreate: () => manager.stopHistoryScans(),
    });
    const id = await activeServer(repo, manager);
    const apply = manager.applyImageUpdate(id, newImage);
    if (stopServersOnShutdown) {
      await assert.rejects(apply, /shutting down/i);
      assert.equal(operations.includes('start'), false);
      const intent = db.prepare('SELECT target_json FROM pending_image_updates WHERE server_id = ?').get(id);
      assert.ok(JSON.parse(intent.target_json).resumeAfterShutdown);
    } else {
      await apply;
      assert.ok(operations.includes('start'));
    }
    assert.deepEqual(serverFiles.readSave(id, manager.get(id).save_name), final);
  }
});

test('shutdown sweeps again after an already-issued image replacement start completes', async () => {
  const issued = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { repo, manager, db, operations } = imageUpdateHarness({
    stopServersOnShutdown: true, onStart: async () => { issued.resolve(); await release.promise; },
  });
  const id = await activeServer(repo, manager);
  const apply = manager.applyImageUpdate(id, newImage);
  await issued.promise;
  manager.stopHistoryScans();
  const shutdown = manager.stopManagedOnShutdown(30);
  release.resolve();
  await assert.rejects(apply, /shutting down/i);
  await shutdown;
  assert.equal(operations.filter(op => op === 'sweep').length, 2);
  const intent = db.prepare('SELECT target_json FROM pending_image_updates WHERE server_id = ?').get(id);
  assert.ok(JSON.parse(intent.target_json).resumeAfterShutdown);
});

test('a resumed image boot waits for hosting in the new boot before completing its intent', async () => {
  let running = false;
  let hosting = false;
  const startedAt = new Date().toISOString();
  const { repo, manager, db } = harness(undefined, false, {
    status: async () => ({ containerId: 'replacement', imageId: newImage, running, startedAt,
      state: running ? 'running' : 'exited', exitCode: 0, restartCount: 0 }),
    start: async () => { running = true; },
    logs: async (_id: string, _tail: number, boot?: { startedAt: string }) => {
      if (running && !hosting && boot?.startedAt === startedAt) return 'Loading mods';
      return '   0.917 Loading map /factorio/saves/my-world.zip: 123 bytes.\nHosting game at IP ADDR';
    },
  });
  const id = await activeServer(repo, manager);
  db.prepare("INSERT INTO pending_image_updates (server_id, phase, container_id, target_json) VALUES (?, 'booting', ?, ?)").run(id, 'replacement', JSON.stringify({
    saveName: 'my-world', source: 'Image update', sourceSerial: null, continueRun: true,
    imageId: newImage, resumeAfterShutdown: true,
  }));
  await manager.scanHistory({ captureAutosaves: false });
  assert.equal(running, true);
  await manager.scanHistory({ captureAutosaves: false });
  assert.throws(() => manager.history(id), /in progress/);
  hosting = true;
  await manager.scanHistory({ captureAutosaves: false });
  assert.doesNotThrow(() => manager.history(id));
  assert.equal(manager.get(id).desired_state, 'running');
});

for (const boundary of ['after stop', 'after create']) {
  test(`recovery completes the verified image handoff interrupted ${boundary} exactly once`, async () => {
    const { db, repo, manager, operations, final } = imageUpdateHarness({ interruptAt: boundary });
    const id = await activeServer(repo, manager);
    repo.setDesiredState(id, 'running');
    await assert.rejects(() => manager.applyImageUpdate(id, newImage), /interrupted/);
    assert.equal(manager.get(id).desired_state, 'stopped');
    assert.equal(db.prepare('SELECT 1 FROM history_boot_intents').get(), undefined);
    await manager.reconcileStartupServers(true);
    await manager.scanHistory();
    const row = manager.get(id);
    assert.equal(row.desired_state, 'running');
    assert.deepEqual(serverFiles.readSave(id, row.save_name), final);
    assert.equal(row.container_id, 'new-container');
    assert.equal(db.prepare('SELECT 1 FROM pending_image_updates').get(), undefined);
    await manager.scanHistory();
    assert.deepEqual(operations, ['stop', 'remove', 'create', 'start']);
  });
}

test('a lost stop request cannot stop a subsequently populated server on recovery and permits an explicit restore', async () => {
  const { db, repo, manager, operations } = imageUpdateHarness({ interruptAt: 'before stop' });
  const id = await activeServer(repo, manager);
  repo.setDesiredState(id, 'running');
  await assert.rejects(() => manager.applyImageUpdate(id, newImage, async () => {}), /interrupted/);
  await manager.reconcileStartupServers(true);
  assert.deepEqual(operations, []);
  assert.equal(manager.get(id).desired_state, 'stopped');
  assert.ok(db.prepare('SELECT 1 FROM pending_image_updates WHERE server_id = ?').get(id));
  await assert.rejects(() => manager.restoreFromSave(id, 'missing'), /missing/);
  assert.ok(db.prepare('SELECT 1 FROM pending_image_updates WHERE server_id = ?').get(id));
  serverFiles.writeSave(id, 'chosen', Buffer.from('different save'));
  await manager.restoreFromSave(id, 'chosen');
  assert.equal(manager.get(id).save_name, 'chosen');
  assert.equal(manager.get(id).container_id, 'restored-container');
  assert.equal(manager.get(id).desired_state, 'running');
  assert.equal(db.prepare('SELECT 1 FROM pending_image_updates').get(), undefined);
  assert.equal(manager.listSaves(id).saves.filter(s => s.name.startsWith('image-update-recovery-')).length, 1);
});

test('image verification reads the specific replacement boot log', async () => {
  const { repo, manager } = imageUpdateHarness({ requireScopedLogs: true });
  const id = await activeServer(repo, manager);
  await manager.applyImageUpdate(id, newImage);
  assert.equal(manager.get(id).desired_state, 'running');
});

for (const boundary of ['after stop', 'after create']) {
  test(`an upload on v17 following interruption ${boundary} cannot stand in for the verified world`, async () => {
    const { db, repo, manager, operations } = imageUpdateHarness({ interruptAt: boundary });
    const id = await activeServer(repo, manager);
    await assert.rejects(() => manager.applyImageUpdate(id, newImage), /interrupted/);
    const selected = manager.get(id).save_name;
    const uploaded = new AdmZip();
    uploaded.addFile('other/level.dat0', Buffer.from('operator upload'));
    const bytes = uploaded.toBuffer();
    // On v17 uploadSave writes the file, then records this revision's origin.
    serverFiles.writeSave(id, selected, bytes);
    const { recordSaveOrigin } = await import('../src/services/saveOrigins.js');
    recordSaveOrigin(db, id, selected, 'uploaded');
    await manager.reconcileStartupServers(true);
    await manager.scanHistory();
    assert.equal(manager.get(id).desired_state, 'stopped');
    assert.deepEqual(serverFiles.readSave(id, selected), bytes);
    assert.ok(!operations.includes('start'));
    assert.equal(db.prepare('SELECT 1 FROM pending_image_updates').get(), undefined);
  });
}

test('a shutdown marker cannot restart an exited replacement whose last boot hosted a different world', async () => {
  const { repo, manager, db, events } = harness('  3.2 Loading map /factorio/saves/different.zip: 123 bytes\nHosting game', false, {
    status: async () => ({ containerId: 'replacement', imageId: newImage, saveName: 'my-world',
      state: 'exited', running: false, exitCode: 0, restartCount: 0 }),
  });
  const id = await activeServer(repo, manager);
  db.prepare("INSERT INTO pending_image_updates (server_id, phase, container_id, target_json) VALUES (?, 'booting', ?, ?)").run(
    id, 'replacement', JSON.stringify({ saveName: 'my-world', imageId: newImage, resumeAfterShutdown: true }),
  );
  await manager.reconcileStartupServers(true);
  assert.deepEqual(events, []);
  assert.equal(manager.get(id).desired_state, 'stopped');
  assert.equal(db.prepare('SELECT 1 FROM pending_image_updates').get(), undefined);
});

test('Stop cancels a pending update while no Docker container exists', async () => {
  const { db, repo, manager, operations } = imageUpdateHarness({ failCreation: true });
  const id = await activeServer(repo, manager);
  await assert.rejects(() => manager.applyImageUpdate(id, newImage), /disk full/);
  const selected = manager.get(id).save_name;
  await manager.stop(id);
  await manager.reconcileStartupServers(true);
  assert.equal(manager.get(id).save_name, selected);
  assert.equal(manager.get(id).desired_state, 'stopped');
  assert.equal(db.prepare('SELECT 1 FROM pending_image_updates').get(), undefined);
  assert.deepEqual(operations, ['stop', 'remove', 'create']);
});

test('a lost Docker response during explicit Stop cannot revive a canceled image update', async () => {
  const { db, repo, manager, operations } = imageUpdateHarness({ bootLogError: true, interruptAt: 'operator stop' });
  const id = await activeServer(repo, manager);
  await assert.rejects(() => manager.applyImageUpdate(id, newImage), /lost Docker response/);
  await assert.rejects(() => manager.stop(id), /interrupted operator stop/);
  await manager.reconcileStartupServers(true);
  assert.equal(manager.get(id).desired_state, 'stopped');
  assert.equal(db.prepare('SELECT 1 FROM pending_image_updates').get(), undefined);
  assert.deepEqual(operations, ['stop', 'remove', 'create', 'start']);
});

test('a late boot-log response cannot revive an image update already canceled', async () => {
  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { db, repo, manager } = harness(undefined, true, {
    status: async () => ({ exists: true, containerId: 'replacement', imageId: newImage, running: true }),
    logs: async () => {
      requested.resolve();
      await release.promise;
      return '   0.9 Loading map /factorio/saves/my-world.zip: 123 bytes\nHosting game';
    },
  });
  const id = await activeServer(repo, manager);
  db.prepare("INSERT INTO pending_image_updates (server_id, phase, container_id, target_json) VALUES (?, 'booting', ?, ?)").run(
    id, 'replacement', JSON.stringify({ saveName: 'my-world', imageId: newImage, continueRun: true }),
  );
  const scan = manager.scanHistory({ captureAutosaves: false });
  await requested.promise;
  db.prepare('DELETE FROM pending_image_updates WHERE server_id = ?').run(id);
  release.resolve();
  await scan;
  assert.equal(manager.get(id).desired_state, 'stopped');
  assert.equal(db.prepare('SELECT 1 FROM kv WHERE key = ?').get('active-save:' + id), undefined);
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

test('scheduled backup warnings with debug off omit RCON and dependency payloads', async t => {
  const { attachManagerLog } = await import('../src/lib/logger.js');
  const events: string[] = [];
  const detach = attachManagerLog(line => events.push(line));
  t.after(detach);
  const { repo, manager } = harness(undefined, false, {
    status: () => { throw Object.assign(new Error('GET https://user:pw@service/?token=private /command private'), { code: 'ETIMEDOUT' }); },
  });
  const id = await activeServer(repo, manager);
  repo.update(id, { auto_backup: 1 });
  await manager.runDueBackups();
  assert.ok(events.some(line => line.includes(id) && line.includes('ETIMEDOUT') && /services\/serverManager\.ts:\d+/.test(line)));
  assert.doesNotMatch(events.join('\n'), /private|user:pw|command| debug: /);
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
