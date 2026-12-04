import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { SaveMod } from '../src/services/saveInspect.js';

/** A save brings a world; its Server Template brings the mods. */
process.env.ADMIN_PASSWORD ??= 'test-only';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ftm-save-mods-'));
const { openDb } = await import('../src/db/index.js');
const { ServersRepo } = await import('../src/db/serversRepo.js');
const { ServerManager } = await import('../src/services/serverManager.js');
const { serverFiles } = await import('../src/services/serverFiles.js');

/** A `level-init.dat` header, in the byte layout the parser documents. */
function buildHeader(mods: SaveMod[]): Buffer {
  const str = (s: string) => Buffer.concat([Buffer.from([s.length]), Buffer.from(s, 'utf8')]);
  const version = Buffer.alloc(8);
  [2, 0, 77, 0].forEach((n, i) => version.writeUInt16LE(n, i * 2));
  return Buffer.concat([
    version,
    Buffer.from([0]), // flag
    str(''), // campaign
    str('freeplay'),
    str('base'),
    Buffer.alloc(20), // fixed scenario/difficulty block
    Buffer.from([mods.length]),
    ...mods.flatMap((m) => [
      str(m.name),
      Buffer.from(m.version.split('.').map(Number)),
      Buffer.alloc(4), // crc32
    ]),
    Buffer.alloc(64, 0xab), // trailing map data
  ]);
}

/** A save file carrying that header — what the wizard's upload receives. */
function saveZip(mods: SaveMod[]): Buffer {
  const zip = new AdmZip();
  zip.addFile('my-world/level-init.dat', buildHeader(mods));
  return zip.toBuffer();
}

const SA_SAVE: SaveMod[] = [
  { name: 'base', version: '2.0.77' },
  { name: 'space-age', version: '2.0.77' },
  { name: 'quality', version: '2.0.77' },
  { name: 'flib', version: '0.16.3' },
  { name: 'Krastorio2', version: '1.3.25' },
];
const VANILLA_SAVE: SaveMod[] = [{ name: 'base', version: '2.0.77' }];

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

function harness() {
  const db = openDb(':memory:');
  const repo = new ServersRepo(db);
  const manager = new ServerManager(
    db,
    repo,
    // Finalize claims ports and a DNS record; neither is what these are about.
    { allocatePair: () => ({ gamePort: 34197, rconPort: 27015 }), releaseServerPorts: () => {} } as never,
    { hostPortsInUse: async () => [] } as never,
    { createServerSrv: async () => {}, updateServerSrv: async () => {} } as never,
    undefined as never,
    undefined as never,
    { installedMods: () => [] } as never,
    { forServer: async () => profile } as never,
  );
  return { db, repo, manager };
}

/** Upload a save into a fresh draft, ready to finalize. */
async function draftFromSave(
  manager: InstanceType<typeof ServerManager>,
  mods: SaveMod[],
  subdomain: string,
) {
  const draft = await manager.createDraft({ source: 'save' });
  const staged = await manager.stageDraftSave(draft.id, saveZip(mods), 'my-world.zip');
  await manager.updateDraft(draft.id, { name: 'From save', subdomain });
  return { id: draft.id, staged };
}

const packList = (id: string, names: string[]) =>
  serverFiles.writeModList(`pack-${id}`, names.map((name) => ({ name, enabled: true })));

test('a draft says which of its save\'s mods the template lacks, and never installs its own', async () => {
  const { repo, manager } = harness();
  const { id } = await draftFromSave(manager, SA_SAVE, 'lacks');
  assert.deepEqual(manager.draftMissingMods(id), []);
  packList('t1', ['flib', 'space-age', 'quality']);
  repo.setAppliedModpack(id, 't1');
  assert.deepEqual(manager.draftMissingMods(id), ['Krastorio2']);
  const before = serverFiles.readModList(id);
  await manager.finalize(id);
  assert.deepEqual(serverFiles.readModList(id), before);
});

test('the template decides the version and base game, whatever the draft form or save says', async () => {
  const { repo, manager } = harness();
  const { id } = await draftFromSave(manager, SA_SAVE, 'decides');
  repo.setAppliedModpack(id, 't1');
  repo.update(id, { factorio_tag: '2.0.77', game_mode: 'modded_vanilla' } as never);
  await manager.updateDraft(id, { factorioTag: 'latest', gameMode: 'space_age' });
  await manager.stageDraftSave(id, saveZip(SA_SAVE), 'again.zip');
  const row = repo.getById(id)!;
  assert.deepEqual([row.factorio_tag, row.game_mode], ['2.0.77', 'modded_vanilla']);
});

test('choosing another template drops a tested world, but never an uploaded one', async () => {
  const { repo, manager } = harness();
  const made = await manager.createDraft({ source: 'generate' });
  serverFiles.ensureDirs(made.id);
  serverFiles.writeSave(made.id, 'default', Buffer.from('tested'));
  repo.update(made.id, { generate_new_save: 0, save_name: 'default' } as never);
  manager.dropTestedWorld(made.id);
  assert.equal(serverFiles.saveExists(made.id, 'default'), false);
  const { id } = await draftFromSave(manager, VANILLA_SAVE, 'keeps');
  manager.dropTestedWorld(id);
  assert.equal(repo.getById(id)!.generate_new_save, 0);
});

test('an unreadable save lists nothing as missing', async () => {
  const { repo, manager } = harness();
  const draft = await manager.createDraft({ source: 'save' });
  await manager.stageDraftSave(draft.id, Buffer.from('junk'), 'junk.zip');
  repo.setAppliedModpack(draft.id, 't1');
  assert.deepEqual(manager.draftMissingMods(draft.id), []);
});

test('a server needs no subdomain, and two without one do not clash', async () => {
  const { repo, manager } = harness();
  const { toDto } = await import('../src/db/models.js');
  const a = await draftFromSave(manager, VANILLA_SAVE, '');
  const b = await draftFromSave(manager, VANILLA_SAVE, '  ');
  await manager.finalize(a.id);
  await manager.finalize(b.id);
  for (const id of [a.id, b.id]) {
    assert.equal(repo.getById(id)!.lifecycle, 'active');
    assert.equal(toDto(repo.getById(id)!).subdomain, '', 'no subdomain shows as empty');
  }
  await manager.update(a.id, { subdomain: 'named' });
  assert.equal(repo.getById(a.id)!.subdomain, 'named');
  await manager.update(a.id, { subdomain: '' });
  assert.equal(toDto(repo.getById(a.id)!).subdomain, '');
});

test('a draft can leave its save for a new world: the save goes and a world is generated again', async () => {
  const { repo, manager } = harness();
  const { id, staged } = await draftFromSave(manager, VANILLA_SAVE, 'switch');
  assert.equal(repo.getById(id)!.generate_new_save, 0);
  assert.ok(serverFiles.saveExists(id, staged.saveName));
  await manager.updateDraft(id, { source: 'generate' });
  assert.equal(repo.getById(id)!.generate_new_save, 1);
  assert.equal(serverFiles.saveExists(id, staged.saveName), false);
  const state = JSON.parse(repo.getById(id)!.draft_state_json!);
  assert.equal(state.source, 'generate');
  assert.equal(state.saveStaged, undefined);
});
