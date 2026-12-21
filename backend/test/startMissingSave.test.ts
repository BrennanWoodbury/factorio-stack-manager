import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { say } from '../src/lib/i18n.js';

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
const { savePoints } = await import('../src/services/savePoints.js');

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

test('a missing save never falls back to one a crash left half written', async () => {
  const { repo, manager } = harness();
  const id = await activeServer(repo, manager);
  serverFiles.deleteSave(id, 'my-world');
  serverFiles.writeSave(id, '_autosave1', Buffer.from('autosave'));
  serverFiles.writeSave(id, '_autosave2.tmp', Buffer.from('half an autosave'));
  const later = new Date(Date.now() + 60_000);
  fs.utimesSync(serverFiles.savePath(id, '_autosave2.tmp'), later, later);
  await manager.start(id);
  assert.equal(repo.getById(id)!.save_name, '_autosave1');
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

  await assert.rejects(() => manager.start(id), /my-world.*isn't there.*no other save/s);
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

test('a restart stops Factorio gracefully before replacing its container, so it saves its world first', async () => {
  const { repo, manager, events } = harness(undefined, true);
  const id = await activeServer(repo, manager);
  await manager.restart(id);
  assert.deepEqual(events.slice(0, 3), ['stop', 'remove', 'start']);
});

test('starting a stopped server has nothing to stop', async () => {
  const { repo, manager, events } = harness(undefined, false);
  const id = await activeServer(repo, manager);
  await manager.start(id);
  assert.ok(!events.includes('stop'));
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
  assert.equal(fs.readFileSync(serverFiles.backupPath(id, 'Caf')).toString(), 'a backup');
  assert.deepEqual(manager.fixSaveNames(id), [], 'a second pass has nothing to do');
  const { serverEvents } = await import('../src/db/history.js');
  assert.ok(serverEvents(db, id).some((e) => e.message === 'Renamed save My Base (v2)!.zip to My Base-v2-2, a name FSM can use.'));
});

test('a save Factorio is still writing is never renamed', async () => {
  const { repo, manager } = harness();
  const id = await activeServer(repo, manager);
  fs.writeFileSync(path.join(serverFiles.savesDir(id), 'World #1.tmp.zip'), 'half a zip');
  assert.deepEqual(manager.fixSaveNames(id), []);
  assert.ok(fs.existsSync(path.join(serverFiles.savesDir(id), 'World #1.tmp.zip')));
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


test('debug logs time server start stages, completed and failed', async t => {
  const { attachManagerLog, setManagerDebug } = await import('../src/lib/logger.js');
  const lines: string[] = [];
  const detach = attachManagerLog(line => lines.push(line));
  setManagerDebug(true);
  t.after(() => { detach(); setManagerDebug(false); });
  const { repo, manager } = harness();
  const id = await activeServer(repo, manager);
  await manager.start(id);
  serverFiles.deleteSave(id, 'my-world');
  await assert.rejects(() => manager.start(id), /no other save to start from/);
  assert.ok(lines.some(l => l.includes(id) && /server start failed.*\d+ ms/i.test(l)));
  assert.ok(lines.some(l => l.includes(id) && /start.*container.*completed.*\d+ ms/i.test(l)));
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
  const texts = () => manager.restartReasons(id).map((r) => say(r.message));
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
  assert.deepEqual(manager.restartReasons(id).map((r) => ({ kind: r.kind, text: say(r.message) })), [{ kind: 'update', text: 'Factorio 2.1.25 → 2.1.26' }]);
  next = { ...base, config: '{"maxPlayers":3}' };
  note = 'fewer players';
  assert.deepEqual(manager.restartReasons(id).map((r) => ({ kind: r.kind, text: say(r.message) })), [{ kind: 'template', text: 'New version of Pack: fewer players' }]);
  db.close();
});

test('a new Factorio image repository counts as an update for a running server', async () => {
  const { db, repo, manager } = harness('Hosting game at IP ADDR', true);
  const id = await activeServer(repo, manager, 'new-repo');
  repo.update(id, { factorio_tag: '2.1.25' } as never);
  await manager.start(id);
  const key = manager.nextStartKey(id);
  assert.deepEqual(manager.restartReasons(id), []);
  setAdvanced(db, { factorioImageRepo: 'someone/factorio' });
  assert.deepEqual(
    manager.restartReasons(id).map((r) => ({ kind: r.kind, text: say(r.message) })),
    [{ kind: 'update', text: 'Factorio image factoriotools/factorio → someone/factorio' }],
  );
  assert.notEqual(manager.nextStartKey(id), key, 'the restart job sees a new change');
  await manager.start(id);
  assert.deepEqual(manager.restartReasons(id), [], 'its next start picks up the new image');
  db.close();
});

test('a start records the exact Factorio version first, and goes ahead when it can\'t', async () => {
  const { repo, manager } = harness('Hosting game at IP ADDR', true);
  const id = await activeServer(repo, manager, 'exact');
  repo.update(id, { factorio_tag: 'stable' } as never);
  manager.recordVersion = async (server) => repo.update(server, { factorio_tag: '2.1.25' } as never);
  await manager.start(id);
  assert.equal(JSON.parse(repo.getById(id)!.applied_json!).tag, '2.1.25');
  assert.deepEqual(manager.restartReasons(id), []);
  manager.recordVersion = async () => { throw new Error('no Docker'); };
  await manager.start(id);
  assert.equal(repo.getById(id)!.status, 'running');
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
  assert.ok(serverFiles.saveExists(id, warning.backup), 'kept first, as an Automatic save');
  assert.equal(savePoints(t.db, id).get(warning.backup)?.kind, 'missing-mods');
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
  const manager = t.manager as unknown as { keepWorldAs: () => string };
  const real = manager.keepWorldAs;
  manager.keepWorldAs = () => {
    throw new Error('disk full');
  };
  try {
    await assert.rejects(() => t.manager.start(id), /gone.*couldn't be backed up.*disk full/s);
  } finally {
    manager.keepWorldAs = real;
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


/** What the Saves tab shows for a server that has started: one timeline, one branch, one kept save. */
function onlyStartingWorld(db: ReturnType<typeof harness>['db'], manager: InstanceType<typeof ServerManager>, id: string, name: string) {
  const view = manager.restorePointsView(id);
  assert.deepEqual(view.trees.map((tree) => ({ id: tree.id, name: tree.name })), [{ id: view.currentTree, name }], 'one timeline, named after the server');
  assert.deepEqual(view.runs.map((run) => run.treeId), [view.currentTree], 'with one branch');
  assert.deepEqual(view.points.map((p) => ({ name: p.name, kind: p.kind, tree: p.tree })), [{ name: 'starting-world', kind: 'starting', tree: view.currentTree }], 'and one kept save, in that timeline');
  assert.equal(savePoints(db, id).size, 1, 'the world itself has no label');
}

test('a new server with a tested world has one kept save, its starting world, in its timeline', async () => {
  const { db, repo, manager } = harness();
  const { id } = await manager.createDraft({ source: 'generate', name: 'Tested', subdomain: 'tested', mapGen: { terrain_segmentation: 2 } });
  const made = path.join(os.tmpdir(), `tested-${id}.zip`);
  fs.writeFileSync(made, world('tested map'));
  manager.keepTestedWorld(id, made);
  await manager.finalize(id);
  onlyStartingWorld(db, manager, id, 'Tested');
  await manager.start(id);
  await manager.scanHistory({ captureAutosaves: false });
  onlyStartingWorld(db, manager, id, 'Tested');
  assert.equal(label(fs.readFileSync(serverFiles.savePath(id, 'starting-world'))), 'tested map');
  assert.equal(label(fs.readFileSync(serverFiles.savePath(id, repo.getById(id)!.save_name))), 'tested map');
});

test('a new server whose world Factorio makes keeps its starting world once, at the first check after the world is there', async () => {
  const { db, repo, manager } = harness();
  const { id } = await manager.createDraft({ source: 'generate', name: 'Made', subdomain: 'made' });
  await manager.finalize(id);
  await manager.start(id);
  await manager.scanHistory({ captureAutosaves: false });
  assert.equal(serverFiles.saveExists(id, 'starting-world'), false, 'nothing yet');
  const name = repo.getById(id)!.save_name;
  serverFiles.writeSave(id, name, Buffer.from('half written'));
  await manager.scanHistory({ captureAutosaves: false });
  assert.equal(serverFiles.saveExists(id, 'starting-world'), false, 'not while Factorio is writing it');
  serverFiles.writeSave(id, name, world('fresh map'));
  await manager.scanHistory({ captureAutosaves: false });
  serverFiles.writeSave(id, name, world('played'));
  await manager.start(id);
  await manager.scanHistory({ captureAutosaves: false });
  onlyStartingWorld(db, manager, id, 'Made');
  assert.equal(label(fs.readFileSync(serverFiles.savePath(id, 'starting-world'))), 'fresh map');
});

test('a new server made directly, without the wizard, keeps its starting world the same way', async () => {
  const { db, manager } = harness();
  const { id } = await manager.create({ name: 'Direct', subdomain: 'direct' });
  await manager.start(id);
  serverFiles.writeSave(id, 'default', world('fresh map'));
  await manager.scanHistory({ captureAutosaves: false });
  await manager.start(id);
  onlyStartingWorld(db, manager, id, 'Direct');
});

test('a new server from an uploaded save keeps that save, unplayed, as its starting world', async () => {
  const { db, repo, manager } = harness();
  const { id } = await manager.createDraft({ source: 'save', name: 'Uploaded', subdomain: 'uploaded' });
  await manager.stageDraftSave(id, world('wrong one'), 'wrong.zip');
  await manager.stageDraftSave(id, world('their world'), 'their.zip');
  assert.equal(serverFiles.saveExists(id, 'wrong'), false, 'an upload replaced in the wizard leaves nothing behind');
  await manager.finalize(id);
  await manager.start(id);
  await manager.scanHistory({ captureAutosaves: false });
  onlyStartingWorld(db, manager, id, 'Uploaded');
  assert.equal(repo.getById(id)!.save_name, 'their');
  assert.equal(label(fs.readFileSync(serverFiles.savePath(id, 'their'))), 'their world');
  assert.equal(label(fs.readFileSync(serverFiles.savePath(id, 'starting-world'))), 'their world');
});

test('an uploaded save whose version can\'t be read is kept as it was uploaded, not after it has been played', async () => {
  const { db, manager } = harness();
  const { id } = await manager.createDraft({ source: 'save', name: 'Odd', subdomain: 'odd' });
  const zip = new AdmZip();
  zip.addFile('world/level-init.dat', Buffer.from('odd'));
  await manager.stageDraftSave(id, zip.toBuffer(), 'odd.zip');
  await manager.finalize(id);
  onlyStartingWorld(db, manager, id, 'Odd');
  assert.deepEqual(fs.readFileSync(serverFiles.savePath(id, 'starting-world')), zip.toBuffer());
});

test('uploading a save after testing a generated world leaves only the upload', async () => {
  const { db, manager } = harness();
  const { id } = await manager.createDraft({ source: 'generate', name: 'Changed', subdomain: 'changed' });
  const made = path.join(os.tmpdir(), `tested-${id}.zip`);
  fs.writeFileSync(made, world('tested map'));
  manager.keepTestedWorld(id, made);
  await manager.updateDraft(id, { source: 'save' });
  await manager.stageDraftSave(id, world('their world'), 'their.zip');
  await manager.finalize(id);
  await manager.start(id);
  onlyStartingWorld(db, manager, id, 'Changed');
  assert.equal(label(fs.readFileSync(serverFiles.savePath(id, 'starting-world'))), 'their world');
});
