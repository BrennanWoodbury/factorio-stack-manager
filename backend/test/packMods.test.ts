import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { openDb } from '../src/db/index.js';
import { ModpacksRepo } from '../src/db/modpacksRepo.js';
import { ServersRepo } from '../src/db/serversRepo.js';
import { MapGenTemplatesRepo } from '../src/db/mapGenTemplatesRepo.js';
import { StoppedByUserError, TempContainers } from '../src/services/tempContainers.js';

process.env.ADMIN_PASSWORD ??= 'test-only';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ftm-packmods-'));
const { DraftTestService, NewServerTestService } = await import('../src/services/draftTest.js');
const { ModService } = await import('../src/services/modService.js');
const { PackModsService } = await import('../src/services/packMods.js');
const { BUILTINS, ensureBuiltins } = await import('../src/services/builtinTemplates.js');
const { importTemplateFromSave } = await import('../src/services/importFromSave.js');
const { saveZip } = await import('./saveFixture.js');
const { TemplateUpdateJob } = await import('../src/jobs/templateUpdates.js');
const { TemplateDraftService } = await import('../src/services/templateDrafts.js');
const { ModpackService } = await import('../src/services/modpackService.js');
const { MapGenTemplateService } = await import('../src/services/mapGenTemplateService.js');
const { serverFiles } = await import('../src/services/serverFiles.js');

const PACK = 'aaaaaaaa';

function zip(name: string, version: string): Buffer {
  const z = new AdmZip();
  z.addFile(`${name}_${version}/info.json`, Buffer.from(JSON.stringify({ name, version, factorio_version: '2.1', dependencies: [] })));
  return z.toBuffer();
}

function harness() {
  fs.rmSync(path.join(process.env.DATA_DIR!, 'ModPacks'), { recursive: true, force: true });
  const db = openDb(':memory:');
  const packs = new ModpacksRepo(db);
  const servers = new ServersRepo(db);
  serverFiles.linkedPack = (id) => servers.linkedPack(id);
  const profile = { gameVersion: '2.1.25', mods: new Map(['base', 'space-age'].map((n) => [n, { name: n, dependencies: [] }])) };
  const profiles = { peekServer: async () => profile, forServer: async () => profile } as never;
  const mods = new ModService(db, profiles);
  const failing = new Set<string>();
  const fetched: string[] = [];
  mods.downloadMod = async (row, name, version) => {
    if (failing.has(name)) throw new Error('no account');
    fetched.push(name);
    mods.uploadModZip(row.id, zip(name, version ?? '1.0.0'));
    return version ?? '1.0.0';
  };
  packs.insert({ id: PACK, name: 'Pack', description: '', factorio_version: '', base_game: 'vanilla' });
  packs.replaceMods(PACK, [{ name: 'foo', enabled: true }, { name: 'bar', enabled: true }]);
  const packMods = new PackModsService(packs, mods, profiles);
  const modpacks = new ModpackService(packs, servers, mods, new MapGenTemplatesRepo(db), packMods);
  const addServer = (id: string, lifecycle = 'active') =>
    db.prepare(
      `INSERT INTO servers (id, name, subdomain, game_port, rcon_port, rcon_password, lifecycle) VALUES (?, ?, ?, 0, 0, 'pw', ?)`,
    ).run(id, id, id, lifecycle);
  const presets = new MapGenTemplatesRepo(db);
  serverFiles.packFolder = (id) => packs.getById(id)?.folder ?? id;
  serverFiles.serverFolder = (id) => servers.modsFolder(id);
  const drafts = new TemplateDraftService(db, packs, presets, servers, packMods);
  drafts.testPassed = () => true;
  return { presets, drafts, db, packs, servers, mods, packMods, modpacks, failing, fetched, addServer };
}

const modsDir = () => path.join(process.env.DATA_DIR!, 'ModPacks', PACK, 'mods');

test('a pack downloads once into its own folder, and drops removed mods', async () => {
  const h = harness();
  assert.equal((await h.packMods.status(PACK)).ready, false);
  await h.packMods.sync(PACK);
  assert.equal((await h.packMods.status(PACK)).ready, true);
  await h.packMods.ensure(PACK);
  assert.deepEqual(h.fetched, ['bar', 'foo']);
  const before = h.packMods.revision(PACK);
  h.packs.replaceMods(PACK, [{ name: 'foo', enabled: true }]);
  await h.packMods.sync(PACK);
  assert.deepEqual(fs.readdirSync(modsDir()).filter((f) => f.endsWith('.zip')), ['foo_1.0.0.zip']);
  assert.notEqual(h.packMods.revision(PACK), before);
});

test('a pin of 0.1.1 is met by the portal\'s 0.1.01, so it is not downloaded again', async () => {
  const h = harness();
  h.packs.replaceMods(PACK, [{ name: 'foo', enabled: true, version: '0.1.1' }]);
  h.mods.downloadMod = async (row, name) => {
    h.fetched.push(name);
    h.mods.uploadModZip(row.id, zip(name, '0.1.01'));
    return '0.1.01';
  };
  await h.packMods.sync(PACK);
  assert.equal((await h.packMods.status(PACK)).mods.find((m) => m.name === 'foo')!.state, 'downloaded');
  await h.packMods.sync(PACK);
  assert.deepEqual(h.fetched, ['foo'], 'downloaded once');
});

test('a failed download keeps its reason, blocks use, and can be retried', async () => {
  const h = harness();
  h.failing.add('bar');
  await h.packMods.sync(PACK);
  const status = await h.packMods.status(PACK);
  assert.equal(status.done, 1);
  assert.equal(status.mods.find((m) => m.name === 'bar')?.error, 'no account');
  await assert.rejects(() => h.packMods.ensure(PACK), /bar: no account/);
  h.failing.clear();
  await h.packMods.ensure(PACK);
});

test('servers share the pack folder, and the pack cannot be deleted under them', async () => {
  const h = harness();
  h.addServer('s1');
  await h.modpacks.apply(PACK, 's1');
  assert.equal(serverFiles.modsDir('s1'), modsDir());
  assert.equal(h.servers.getById('s1')?.game_mode, 'modded_vanilla');
  assert.throws(() => h.modpacks.delete(PACK), /s1 runs on this template\. Move it to another template first/);
  const fallback = JSON.parse(fs.readFileSync(path.join(serverFiles.ownModsDir('s1'), 'mod-list.json'), 'utf8'));
  assert.ok(fallback.mods.some((m: { name: string }) => m.name === 'foo'), 'an older build can still find the mods');
  h.servers.delete('s1');
  h.modpacks.delete(PACK);
  assert.equal(fs.existsSync(modsDir()), false);
});

test('a new-server draft gets a copy of its template, and the new server shares it', async () => {
  const h = harness();
  h.addServer('d1', 'draft');
  assert.throws(() => h.modpacks.linkNew('d1'), /Choose a published Server Template/);
  await h.modpacks.useForDraft(PACK, 'd1');
  assert.equal(serverFiles.modsDir('d1'), serverFiles.ownModsDir('d1'));
  assert.deepEqual(h.mods.installedMods('d1').map((m) => m.name).sort(), ['bar', 'foo']);
  assert.equal(h.servers.getById('d1')!.game_mode, 'modded_vanilla');
  h.packs.update(PACK, { config_json: JSON.stringify({ maxPlayers: 6 }) });
  await h.modpacks.useForDraft(PACK, 'd1');
  assert.equal(JSON.parse(h.servers.getById('d1')!.template_config_json!).maxPlayers, 6, 'its settings show the template\'s');
  // Changing its copy can't change the template.
  serverFiles.writeModList('d1', [{ name: 'foo', enabled: true }, { name: 'bar', enabled: false }]);
  assert.equal(serverFiles.readModList(`pack-${PACK}`).find((m) => m.name === 'bar')?.enabled, true);
  h.modpacks.linkNew('d1');
  assert.equal(h.servers.linkedPack('d1'), PACK);
  const draft = h.drafts.open(PACK);
  await assert.rejects(() => h.modpacks.useForDraft(draft.id, 'd1'), /published/);
});

test('replacing a mod never removes another mod whose name starts the same', () => {
  const h = harness();
  h.mods.uploadModZip('own', zip('foo_bar', '1.0.0'));
  h.mods.uploadModZip('own', zip('foo', '1.0.0'));
  h.mods.uploadModZip('own', zip('foo', '2.0.0'));
  assert.deepEqual(h.mods.installedMods('own').map((m) => `${m.name}@${m.version}`).sort(), ['foo@2.0.0', 'foo_bar@1.0.0']);
});

test('a locked seed is kept, reports what changed, and can be accepted or unlocked', async () => {
  const h = harness();
  await h.packMods.sync(PACK);
  const svc = new MapGenTemplateService(new MapGenTemplatesRepo(h.db), h.servers, h.packs, (id) => h.packMods.describe(id));
  const t = svc.create({ name: 'T', settings: { seed: 5, water: 1 }, modpackId: PACK, lockSeed: true });
  assert.equal(svc.worldOf(t.id).mapGen.seed, 5);
  assert.deepEqual(svc.get(t.id).seedChanges, []);
  h.packs.replaceMods(PACK, [{ name: 'foo', enabled: true }]);
  assert.match(svc.get(t.id).seedChanges.join(), /mods \(bar\)/);
  svc.update(t.id, { settings: { water: 2 } });
  assert.equal(svc.worldOf(t.id).mapGen.seed, 5, 'an edit that says nothing about the seed keeps it');
  assert.match(svc.get(t.id).seedChanges.join(), /world settings/);
  svc.update(t.id, { settings: { seed: 5, water: 2 }, lockSeed: true, acceptChanges: true });
  assert.deepEqual(svc.get(t.id).seedChanges, []);
  const copy = svc.importManifest(svc.exportManifest(t.id), PACK);
  assert.equal(copy.settings.seed, 5);
  assert.equal(svc.update(t.id, { settings: { seed: 5, water: 2 }, lockSeed: false }).seedLocked, false);
  assert.equal('seed' in svc.worldOf(t.id).mapGen, false);
  assert.throws(() => svc.create({ name: 'Bad', settings: { seed: -1 }, modpackId: PACK, lockSeed: true }), /seed/);
});

test('stopping idle containers leaves working ones alone', async () => {
  const temp = new TempContainers();
  const stopped: string[] = [];
  const idle = temp.add({ what: 'idle', why: '' }, async () => void stopped.push('idle'));
  const busy = temp.add({ what: 'busy', why: '' }, async () => void stopped.push('busy'));
  idle.update({ idle: true });
  await temp.stopIdle();
  assert.deepEqual(stopped, ['idle']);
  await temp.stop(busy.id);
  assert.equal(busy.stopped, true);
  busy.done();
  await assert.rejects(() => temp.stop(busy.id));
  assert.equal(new StoppedByUserError().code, 'STOPPED_BY_USER');
});

const folderFiles = (folder: string) =>
  fs.readdirSync(path.join(process.env.DATA_DIR!, 'ModPacks', folder, 'mods')).filter((f) => f.endsWith('.zip')).sort();

test('a draft changes nothing until published, and a running server keeps its files until its next start', async () => {
  const h = harness();
  await h.packMods.sync(PACK);
  h.addServer('srv');
  await h.modpacks.apply(PACK, 'srv');
  h.presets.insert({ id: 'p1', name: 'Rich', description: '', settings_json: '{"a":1}', modpack_id: PACK });

  assert.throws(() => h.drafts.requireEditable(PACK), /live/);
  const draft = h.drafts.open(PACK);
  assert.equal(h.drafts.open(PACK).id, draft.id, 'one draft at a time');
  h.drafts.requireEditable(draft.id);
  assert.equal(h.modpacks.list().length, 1, 'drafts are not listed as templates');
  await assert.rejects(() => h.modpacks.apply(draft.id, 'srv'), /Publish/);

  h.packs.replaceMods(draft.id, [{ name: 'foo', enabled: true }, { name: 'new', enabled: true }]);
  h.packs.update(draft.id, { name: 'Renamed' });
  const copy = h.presets.listByModpack(draft.id)[0];
  h.presets.update(copy.id, { settings_json: '{"a":2}' });
  await assert.rejects(() => h.drafts.publish(draft.id, 'note'), /downloaded/);
  await h.packMods.sync(draft.id);
  assert.deepEqual(folderFiles(PACK), ['bar_1.0.0.zip', 'foo_1.0.0.zip'], 'live files untouched');
  assert.equal(h.packs.getById(PACK)!.name, 'Pack');
  assert.equal(h.presets.getById('p1')!.settings_json, '{"a":1}');
  assert.deepEqual(h.drafts.changes(draft.id).map((c) => c.what).sort(), ['Mod bar', 'Mod new', 'Name', 'Preset Rich']);

  const result = await h.drafts.publish(draft.id, 'Trains!');
  assert.deepEqual(result, { id: PACK, servers: ['srv'] });
  assert.equal(h.packs.getById(PACK)!.name, 'Renamed');
  assert.equal(h.presets.getById('p1')!.settings_json, '{"a":2}', 'the preset keeps its id');
  assert.equal(h.packs.draftOf(PACK), undefined);
  assert.deepEqual(h.packs.listMods(PACK).map((m) => `${m.name}@${m.version}`), ['foo@1.0.0', 'new@1.0.0'], 'versions are pinned');
  assert.deepEqual(folderFiles(PACK), ['bar_1.0.0.zip', 'foo_1.0.0.zip'], 'the running server still has its mods');
  assert.equal(serverFiles.modsDir('srv'), path.join(process.env.DATA_DIR!, 'ModPacks', PACK, 'mods'));

  h.drafts.useNewest('srv');
  assert.deepEqual(fs.readdirSync(serverFiles.modsDir('srv')).filter((f) => f.endsWith('.zip')).sort(), ['foo_1.0.0.zip', 'new_1.0.0.zip']);
  assert.equal(fs.existsSync(path.join(process.env.DATA_DIR!, 'ModPacks', PACK)), false, 'the old version is deleted');
  assert.equal(h.drafts.events.list(PACK).map((e) => e.note).join(), 'Trains!');
  assert.equal((await h.packMods.status(PACK)).ready, true);
});

test('discarding a draft leaves the live template exactly as it was', async () => {
  const h = harness();
  await h.packMods.sync(PACK);
  h.presets.insert({ id: 'p1', name: 'Rich', description: '', settings_json: '{}', modpack_id: PACK });
  const draft = h.drafts.open(PACK);
  h.packs.replaceMods(draft.id, []);
  h.presets.deleteByModpack(draft.id);
  await h.packMods.sync(draft.id);
  h.drafts.discard(PACK);
  assert.equal(h.packs.draftOf(PACK), undefined);
  assert.equal(fs.existsSync(path.join(process.env.DATA_DIR!, 'ModPacks', draft.id)), false);
  assert.deepEqual(folderFiles(PACK), ['bar_1.0.0.zip', 'foo_1.0.0.zip']);
  assert.equal(h.presets.listByModpack(PACK).length, 1);
});

test('a clone is independent, unpublished, and reuses downloaded files', async () => {
  const h = harness();
  await h.packMods.sync(PACK);
  h.presets.insert({ id: 'p1', name: 'Rich', description: '', settings_json: '{}', modpack_id: PACK });
  const before = h.fetched.length;
  const clone = h.drafts.clone(PACK, 'Copy');
  await h.packMods.sync(clone.id);
  assert.equal(h.fetched.length, before, 'nothing downloaded again');
  const zip = (id: string) => path.join(process.env.DATA_DIR!, 'ModPacks', h.packs.getById(id)!.folder ?? id, 'mods', 'foo_1.0.0.zip');
  assert.equal(fs.statSync(zip(clone.id)).nlink, 1, 'a copy, not a hard link');
  assert.equal(fs.statSync(zip(PACK)).nlink, 1);
  assert.equal(clone.published, 0);
  assert.equal(h.presets.listByModpack(clone.id)[0].name, 'Rich', 'the same preset name is fine in another template');
  h.packs.replaceMods(clone.id, []);
  await h.packMods.sync(clone.id);
  assert.deepEqual(folderFiles(PACK), ['bar_1.0.0.zip', 'foo_1.0.0.zip']);
  await h.drafts.publish(clone.id, 'note');
  assert.equal(h.packs.getById(clone.id)!.published, 1);
});

test('a draft needs a test only when what Factorio loads changed', async () => {
  const h = harness();
  await h.packMods.sync(PACK);
  h.packs.update(PACK, { published: 1 });
  const draft = h.drafts.open(PACK);
  await h.packMods.sync(draft.id);
  assert.equal(h.drafts.needsTest(draft.id), false, 'a fresh draft loads the same as live');
  h.drafts.setConfig(draft.id, { maxPlayers: 8 });
  h.presets.insert({ id: 'pp', name: 'Mine', description: '', settings_json: '{}', modpack_id: draft.id });
  assert.equal(h.drafts.summary(draft.id).needsTest, false, 'config and presets need no test');
  await h.drafts.publish(draft.id, 'more players');
  assert.equal(h.drafts.config(PACK).maxPlayers, 8, 'published without a test');
  const next = h.drafts.open(PACK);
  h.packs.replaceMods(next.id, [{ name: 'foo', enabled: true }]);
  await h.packMods.sync(next.id);
  assert.equal(h.drafts.needsTest(next.id), true, 'a mod change needs a test');
  h.drafts.testPassed = () => false;
  await assert.rejects(() => h.drafts.publish(next.id, 'x'), /Test the mods first/);
});

test('the default World Gen Preset is chosen in a draft and follows its preset to the live template', async () => {
  const h = harness();
  const svc = new MapGenTemplateService(h.presets, h.servers, h.packs);
  svc.ensureGlobals();
  await h.packMods.sync(PACK);
  h.packs.update(PACK, { published: 1 });
  const draft = h.drafts.open(PACK);
  await h.packMods.sync(draft.id);
  const mine = svc.create({ name: 'Mine', settings: { water: 2 }, modpackId: draft.id });
  assert.throws(() => h.modpacks.update(draft.id, { defaultPresetId: 'nope' }), /World Gen Presets/);
  h.modpacks.update(draft.id, { defaultPresetId: mine.id });
  assert.deepEqual(h.drafts.changes(draft.id).find((c) => c.what === 'Default World Gen Preset'), { what: 'Default World Gen Preset', from: 'Default', to: 'Mine' });
  await h.drafts.publish(draft.id, 'my world');
  const live = h.modpacks.get(PACK).pack.defaultPresetId!;
  assert.equal(svc.get(live).name, 'Mine');
  assert.equal(svc.get(live).modpackId, PACK, 'it points at the published copy');
  // The next draft points at its own copy, and deleting it goes back to the built-in Default.
  const next = h.drafts.open(PACK);
  const copy = h.modpacks.get(next.id).pack.defaultPresetId!;
  assert.deepEqual([svc.get(copy).name, svc.get(copy).modpackId], ['Mine', next.id]);
  svc.delete(copy);
  assert.equal(h.modpacks.get(next.id).pack.defaultPresetId, null);
});

test('Ignore mod updates is changed in a draft and published like the rest, without a test', async () => {
  const h = harness();
  await h.packMods.sync(PACK);
  h.packs.update(PACK, { published: 1 });
  await assert.rejects(async () => h.drafts.requireEditable(PACK), /Make the change in its draft/);
  const draft = h.drafts.open(PACK);
  await h.packMods.sync(draft.id);
  h.modpacks.update(draft.id, { ignoreModUpdates: true });
  assert.equal(h.modpacks.get(PACK).pack.ignoreModUpdates, false, 'live is unchanged until it is published');
  assert.deepEqual(h.drafts.changes(draft.id).find((c) => c.what === 'Ignore mod updates'), { what: 'Ignore mod updates', from: 'off', to: 'on' });
  assert.equal(h.drafts.needsTest(draft.id), false);
  await h.drafts.publish(draft.id, 'quiet');
  assert.equal(h.modpacks.get(PACK).pack.ignoreModUpdates, true);
  // The next draft starts from it.
  assert.equal(h.modpacks.get(h.drafts.open(PACK).id).pack.ignoreModUpdates, true);
  assert.equal(h.modpacks.exportManifest(PACK).ignoreModUpdates, true);
});

test('publishing needs a note and a passed test of the draft as it is now', async () => {
  const h = harness();
  await h.packMods.sync(PACK);
  const draft = h.drafts.open(PACK);
  // A mod change, so a test is needed.
  h.packs.replaceMods(draft.id, [{ name: 'foo', enabled: true }]);
  await h.packMods.sync(draft.id);
  const tests = new DraftTestService(h.packs, h.packMods, h.mods, {} as never);
  h.drafts.testPassed = (id) => tests.passed(id);
  const result = (state: string, revision = h.packMods.revision(draft.id)) => h.packs.setTest(draft.id, JSON.stringify({ state, revision, problems: [] }));
  await h.packMods.learnVersion(draft.id);
  await assert.rejects(() => h.drafts.publish(draft.id, '  '), /note/);
  await assert.rejects(() => h.drafts.publish(draft.id, 'x'), /Test the mods/);
  result('failed');
  await assert.rejects(() => h.drafts.publish(draft.id, 'x'), /Test the mods/);
  result('passed', 'older');
  await assert.rejects(() => h.drafts.publish(draft.id, 'x'), /Test the mods/);
  result('passed');
  tests.clear(draft.id);
  assert.equal(tests.get(draft.id), null);
  await assert.rejects(() => h.drafts.publish(draft.id, 'x'), /Test the mods/);
  assert.ok(h.packs.draftOf(PACK), 'the draft is kept');
  result('passed');
  await h.drafts.publish(draft.id, 'x');
  assert.equal(h.packs.draftOf(PACK), undefined);
});

test('a note is suggested only when every change is a mod or game update', async () => {
  const h = harness();
  await h.packMods.sync(PACK);
  h.packs.replaceMods(PACK, [{ name: 'foo', enabled: true, version: '1.0.0' }, { name: 'bar', enabled: true, version: '1.0.0' }]);
  const draft = h.drafts.open(PACK);
  assert.deepEqual(h.drafts.summary(draft.id), { changed: false, suggestedNote: '', warning: null, needsTest: false });
  h.packs.replaceMods(draft.id, [{ name: 'foo', enabled: true, version: '1.1.0' }, { name: 'bar', enabled: true, version: '1.0.0' }]);
  h.packs.update(draft.id, { factorio_tag: '2.1.26' });
  assert.equal(h.drafts.summary(draft.id).suggestedNote, 'Factorio stable → 2.1.26, foo 1.0.0 → 1.1.0');
  h.packs.update(draft.id, { description: 'new' });
  assert.equal(h.drafts.summary(draft.id).suggestedNote, '');
});

test('the four built-in templates take over the plain packs and leave changed ones alone, under their own names', async () => {
  const h = harness();
  const svc = new MapGenTemplateService(h.presets, h.servers, h.packs);
  h.packs.insert({ id: 'bbbbbbbb', name: 'Vanilla', description: '', factorio_version: '', base_game: 'vanilla' });
  h.packs.insert({ id: 'cccccccc', name: 'Space Age', description: '', factorio_version: '' });
  h.packs.replaceMods('cccccccc', [{ name: 'foo', enabled: true }]);
  ensureBuiltins(h.packs);
  ensureBuiltins(h.packs);
  assert.equal(h.packs.getBuiltin('base-stable')!.id, 'bbbbbbbb');
  assert.equal(h.packs.getById('cccccccc')!.name, 'Space Age', 'a changed pack keeps the name its owner gave it');
  assert.equal(h.packs.list().filter((p) => p.builtin).length, 5);
  for (const p of h.packs.list().filter((x) => x.builtin)) assert.equal(h.presets.listByModpack(p.id).length, 0, 'factory presets are global');
  assert.throws(() => h.modpacks.delete('bbbbbbbb'), /Built-in/);
  assert.throws(() => h.drafts.requireUnlocked(h.drafts.open('bbbbbbbb').id), /Clone it/);
  h.drafts.requireUnlocked(h.drafts.clone('bbbbbbbb', 'Mine').id);
});

test('built-in templates take their current names, with their drafts, and a template of yours with that name moves aside', async () => {
  const h = harness();
  const svc = new MapGenTemplateService(h.presets, h.servers, h.packs);
  ensureBuiltins(h.packs);
  const id = h.packs.getBuiltin('space-age-stable')!.id;
  h.packs.update(id, { name: 'Space Age Stable', description: 'Old words.' });
  const draft = h.drafts.open(id);
  h.packs.update(draft.id, { name: 'Space Age Stable', description: 'Old words.' });
  const base = h.packs.getBuiltin('base-stable')!.id;
  h.packs.update(base, { name: 'Base Game Stable' });
  h.packs.insert({ id: 'mine0001', name: 'Base Game (Stable)', description: '', factorio_version: '', base_game: 'vanilla', factorio_tag: 'stable' });
  ensureBuiltins(h.packs);
  assert.equal(h.packs.getById(id)!.name, 'Space Age (Stable)');
  assert.equal(h.packs.getById(draft.id)!.name, 'Space Age (Stable)');
  assert.equal(h.packs.getById('mine0001')!.name, 'Base Game (Stable) (yours)');
  assert.equal(h.packs.getById(base)!.name, 'Base Game (Stable)');
  assert.equal(h.packs.getById(id)!.description, 'Space Age with no other mods. Players need the Space Age DLC. Follows the stable release.');
  assert.equal(h.packs.getById(draft.id)!.description, h.packs.getById(id)!.description);
});

test('a built-in template can be reset: its draft, presets and config go, and servers hear of it', async () => {
  const h = harness();
  ensureBuiltins(h.packs);
  const id = h.packs.getBuiltin('base-stable')!.id;
  h.packs.update(id, { config_json: JSON.stringify({ maxPlayers: 8 }) });
  h.presets.insert({ id: 'own1', name: 'Mine', description: '', settings_json: '{}', modpack_id: id });
  const draft = h.drafts.open(id);
  assert.equal(h.modpacks.get(id).pack.hasConfig, true);
  let told = '';
  h.drafts.onPublished = (x) => { told = x; };
  h.drafts.reset(id);
  assert.equal(h.modpacks.get(id).pack.hasConfig, false);
  assert.equal(h.packs.getById(draft.id), undefined, 'the draft is gone');
  assert.equal(h.presets.listByModpack(id).length, 0);
  assert.equal(h.packs.getById(id)!.config_json ?? null, null);
  assert.equal(told, id);
  assert.match(h.drafts.events.list(id)[0].note, /Reset/);
  assert.throws(() => h.drafts.reset(PACK), /Only a built-in/);
});

test('a new Factorio release is used only once the mods pass, and held updates say why once', async () => {
  const h = harness();
  await h.packMods.sync(PACK);
  h.addServer('srv');
  h.packs.update(PACK, { resolved_tag: '2.1.25' });
  await h.modpacks.apply(PACK, 'srv');
  assert.equal(h.servers.getById('srv')!.factorio_tag, '2.1.25');
  let version = '2.1.26';
  let answer: string | null = 'Error: foo broke';
  const job = new TemplateUpdateJob(h.packs, h.servers, h.drafts.events, {
    image: (t: string) => t, pull: async () => {}, nameImage: async () => {},
    peek: async () => ({ imageId: 'i', gameVersion: version, mods: new Map([['base', { name: 'base', version, requires: [] }]]), derived: true }),
    mods: () => ({ list: serverFiles.readModList(h.packMods.storageId(PACK)), installed: h.packMods.installed(PACK) }),
    testLoad: async () => answer,
    modUpdates: async () => ({ updates: [], unchecked: [] }),
  });
  await job.run();
  await job.run();
  assert.equal(h.packs.getById(PACK)!.resolved_tag, '2.1.25');
  assert.match(h.packs.getById(PACK)!.held_json!, /foo broke/);
  assert.equal(h.drafts.events.list(PACK).length, 0, 'only published changes are recorded');
  version = '2.2.0';
  answer = null;
  await job.run();
  assert.match(h.packs.getById(PACK)!.held_json!, /Incompatible Factorio version/);
  version = '2.1.27';
  await job.run();
  assert.equal(h.packs.getById(PACK)!.resolved_tag, '2.1.27');
  assert.equal(h.packs.getById(PACK)!.held_json, null);
  assert.deepEqual(h.drafts.events.list(PACK).map((e) => e.note), ['Factorio 2.1.25 → 2.1.27']);
  assert.equal(h.servers.getById('srv')!.factorio_tag, '2.1.27');
});

test('a template without mods moves to a new release without a test load, and its servers follow', async () => {
  const h = harness();
  ensureBuiltins(h.packs);
  const bookmarks = h.packs.getBuiltin('bookmarks')!.id;
  // The user's own, with only Factorio's mods on.
  h.packs.replaceMods(PACK, [{ name: 'base', enabled: true }, { name: 'quality', enabled: true }, { name: 'foo', enabled: false }]);
  await h.packMods.sync(PACK);
  h.addServer('srv');
  h.packs.update(PACK, { resolved_tag: '2.1.25' });
  await h.modpacks.apply(PACK, 'srv');
  let version = '2.1.26';
  const bundled = ['base', 'elevated-rails', 'quality', 'recycler', 'space-age'];
  const tested: string[] = [];
  const named: string[] = [];
  const job = new TemplateUpdateJob(h.packs, h.servers, h.drafts.events, {
    image: (t: string) => t, pull: async () => {}, nameImage: async (from, to) => void named.push(`${from} ${to}`),
    peek: async () => ({ imageId: 'i', gameVersion: version, mods: new Map(bundled.map((name) => [name, { name, version, requires: [] }])), derived: true }),
    mods: (id) => ({ list: serverFiles.readModList(h.packMods.storageId(id)), installed: h.packMods.installed(id) }),
    testLoad: async (id) => { tested.push(id); return null; },
    modUpdates: async () => ({ updates: [], unchecked: [] }),
  });
  await job.run();
  assert.deepEqual(tested, []);
  for (const t of h.packs.list()) assert.equal(t.resolved_tag, '2.1.26', t.name);
  assert.ok(named.includes('stable 2.1.26') && named.includes('latest 2.1.26'));
  assert.equal(h.servers.getById('srv')!.factorio_tag, '2.1.26');
  assert.deepEqual(h.drafts.events.list(PACK).map((e) => e.note), ['Factorio 2.1.25 → 2.1.26']);

  // Bookmarked Mods is tested once it has a mod, even before that mod is downloaded.
  h.packs.replaceMods(bookmarks, [...h.packs.listMods(bookmarks).map((m) => ({ ...m, enabled: m.enabled === 1 })), { name: 'bar', enabled: true }]);
  version = '2.1.27';
  await job.run();
  assert.deepEqual(tested, [bookmarks]);
});

test('a template\'s first start records the exact version, so the next update check finds nothing new', async () => {
  const h = harness();
  h.packs.update(PACK, { published: 1, factorio_tag: 'stable', resolved_tag: null });
  h.packs.replaceMods(PACK, [{ name: 'base', enabled: true }]);
  h.addServer('srv');
  h.servers.update('srv', { modpack_mounted: 1, applied_modpack_id: PACK, factorio_tag: 'stable' } as never);
  let here = true;
  let version = '2.1.25';
  const job = new TemplateUpdateJob(h.packs, h.servers, h.drafts.events, {
    image: (t: string) => t, pull: async () => { if (!here) throw new Error('offline'); }, nameImage: async () => true,
    peek: async () => (here ? { imageId: 'i', gameVersion: version, mods: new Map([['base', { name: 'base', version, requires: [] }]]), derived: true } : null),
    mods: () => ({ list: [], installed: [] }), testLoad: async () => null,
    modUpdates: async () => ({ updates: [], unchecked: [] }),
  });
  // No image and no internet: nothing to record, and the start itself says what's wrong.
  here = false;
  await job.recordFirstVersion('srv');
  assert.equal(h.packs.getById(PACK)!.resolved_tag, null);

  here = true;
  await job.recordFirstVersion('srv');
  assert.equal(h.drafts.nextStart('srv')!.tag, '2.1.25');
  assert.equal(h.servers.getById('srv')!.factorio_tag, '2.1.25');
  const started = h.drafts.nextStart('srv');
  await job.run();
  assert.deepEqual(h.drafts.nextStart('srv'), started, 'the same game, so no restart');

  // A later start never moves it to an untested release; the update check does.
  version = '2.1.26';
  await job.recordFirstVersion('srv');
  assert.equal(h.packs.getById(PACK)!.resolved_tag, '2.1.25');
  await job.run();
  assert.equal(h.packs.getById(PACK)!.resolved_tag, '2.1.26');
});

test('the update job flags newer mod releases, skips templates that ignore them, and keeps unanswered ones', async () => {
  const h = harness();
  h.packs.update(PACK, { published: 1 });
  let found: { updates: { name: string; from: string; to: string }[]; unchecked: string[] } = {
    updates: [{ name: 'foo', from: '1.0.0', to: '1.1.0' }], unchecked: [],
  };
  const job = new TemplateUpdateJob(h.packs, h.servers, h.drafts.events, {
    image: (t: string) => t, pull: async () => {}, nameImage: async () => {}, peek: async () => null,
    mods: () => ({ list: [], installed: [] }), testLoad: async () => null, modUpdates: async () => found,
  });
  await job.run();
  assert.deepEqual(h.modpacks.get(PACK).pack.modUpdates?.updates, [{ name: 'foo', from: '1.0.0', to: '1.1.0' }]);
  // The mod site didn't answer this time: what was found stays.
  found = { updates: [], unchecked: ['foo'] };
  await job.run();
  assert.equal(h.modpacks.get(PACK).pack.modUpdates?.updates.length, 1);
  found = { updates: [], unchecked: [] };
  await job.run();
  assert.equal(h.modpacks.get(PACK).pack.modUpdates, null);

  found = { updates: [{ name: 'foo', from: '1.0.0', to: '1.1.0' }], unchecked: [] };
  h.packs.update(PACK, { ignore_mod_updates: 1 });
  await job.run();
  assert.equal(h.packs.getById(PACK)!.mod_updates_json ?? null, null);
  assert.equal(h.modpacks.get(PACK).pack.ignoreModUpdates, true);
});

test('a mod update draft takes the found versions, notes why, and only one draft at a time', async () => {
  const h = harness();
  h.packs.update(PACK, { published: 1 });
  h.packs.setModUpdates(PACK, JSON.stringify({ checkedAt: 'now', updates: [{ name: 'foo', from: '1.0.0', to: '1.1.0' }] }));
  const draft = h.drafts.takeFlagged(PACK);
  assert.equal(draft.draft_note, 'Updating mods');
  assert.equal(h.packs.listMods(draft.id).find((m) => m.name === 'foo')?.version, '1.1.0');
  assert.match(h.drafts.summary(draft.id).suggestedNote, /^Updating mods/);
  assert.throws(() => h.drafts.takeFlagged(PACK), /already has a draft/);
});

test('a template can turn a built-in mod off, but not one that another needs', async () => {
  const h = harness();
  const bundled = { base: [], recycler: ['base'], 'elevated-rails': ['base'], quality: ['base', 'recycler'], 'space-age': ['base', 'elevated-rails', 'recycler'] };
  const profile = { gameVersion: '2.1.25', mods: new Map(Object.entries(bundled).map(([name, requires]) => [name, { name, version: '2.1.25', requires }])) };
  const packMods = new PackModsService(h.packs, h.mods, { peekServer: async () => profile, forServer: async () => profile } as never);
  h.packs.update(PACK, { base_game: 'space_age' } as never);
  h.packs.replaceMods(PACK, [{ name: 'foo', enabled: true }, { name: 'quality', enabled: false }, { name: 'recycler', enabled: false }]);
  await packMods.sync(PACK);
  const on = Object.fromEntries(serverFiles.readModList(packMods.storageId(PACK)).map((m) => [m.name, m.enabled]));
  assert.equal(on.quality, false);
  assert.equal(on.recycler, true, 'Space Age needs it');
  assert.equal(on['space-age'], true);
  const { mods } = await packMods.builtinMods('stable');
  assert.deepEqual(mods.find((m) => m.name === 'quality'), { name: 'quality', requires: ['recycler'], vanilla: false, space_age: true });
});

test('the factory presets are global, and copies in templates and drafts move there', () => {
  const h = harness();
  const svc = new MapGenTemplateService(h.presets, h.servers, h.packs);
  const mine = svc.create({ name: 'Death world', settings: { water: 9 }, modpackId: PACK });
  const old = svc.create({ name: 'Marathon', settings: {}, modpackId: PACK, builtin: true });
  const draft = h.drafts.open(PACK).id;
  const moved: string[][] = [];
  svc.ensureGlobals((from, to) => moved.push([from, to]));
  svc.ensureGlobals();
  const globals = svc.list().filter((p) => p.modpackId === null);
  assert.equal(globals.length, 10);
  assert.ok(globals.every((p) => p.builtin));
  assert.equal(globals[0].name, 'Default');
  assert.deepEqual(svc.listFor(PACK).map((p) => p.name), ['Death world'], 'its own preset of that name stays');
  assert.deepEqual(svc.listFor(draft).map((p) => p.name), ['Death world']);
  assert.ok(moved.some(([from, to]) => from === old.id && to === globals.find((g) => g.name === 'Marathon')!.id));
  assert.equal(h.drafts.changes(draft).length, 0, 'the draft has nothing to publish because of it');
  assert.deepEqual(svc.get(mine.id).settings, { water: 9 });
  const marathon = globals.find((p) => p.name === 'Marathon')!;
  assert.deepEqual(svc.worldOf(marathon.id).mapSettings, { difficulty_settings: { technology_price_multiplier: 4 } });
  assert.throws(() => svc.update(marathon.id, { name: 'Mine' }), /Clone it/);
  assert.throws(() => svc.delete(marathon.id), /can't be deleted/);
  // A copy goes into a template; there is no shared list of custom ones.
  assert.throws(() => svc.clone(marathon.id, 'Mine', null), /belongs to a Server Template/);
  const own = svc.clone(marathon.id, 'Mine', draft);
  assert.deepEqual([own.settings, own.mapSettings], [marathon.settings, marathon.mapSettings]);
  assert.throws(() => svc.clone(marathon.id, 'Mine', draft), /already/i);
  assert.ok(svc.isPremade(svc.exportManifest(marathon.id)));
});

test('a preset only keeps the enemy settings it may hold, and an export carries them', () => {
  const h = harness();
  const svc = new MapGenTemplateService(h.presets, h.servers, h.packs);
  const p = svc.create({
    name: 'x', settings: {}, modpackId: PACK,
    mapSettings: { path_finder: { a: 1 }, enemy_evolution: { time_factor: 1, odd: 2 }, enemy_expansion: { enabled: 'no' } },
  });
  assert.deepEqual(p.mapSettings, { enemy_evolution: { time_factor: 1 } });
  const back = svc.importManifest(svc.exportManifest(p.id), PACK);
  assert.deepEqual(back.mapSettings, p.mapSettings);
});

test('a clone keeps a locked seed in the same template, and can only go into a template', () => {
  const h = harness();
  const svc = new MapGenTemplateService(h.presets, h.servers, h.packs);
  const seeded = svc.create({ name: 's', settings: { seed: 7 }, modpackId: PACK, lockSeed: true });
  const copy = svc.clone(seeded.id, 's copy', PACK);
  assert.deepEqual([copy.seedLocked, copy.settings.seed], [true, 7]);
  assert.throws(() => svc.clone(seeded.id, 's global', null), /belongs to a Server Template/);
});

test('an update check says which mods it could not check and which are not downloaded', async () => {
  const h = harness();
  h.packs.replaceMods(PACK, ['foo', 'bar', 'new'].map((name) => ({ name, enabled: true })));
  h.failing.add('new');
  await h.packMods.sync(PACK).catch(() => {});
  h.mods.latestRelease = (async (name: string) => {
    if (name === 'bar') throw new Error('no answer');
    return { version: '1.0.0' };
  }) as never;
  assert.deepEqual(await h.packMods.modUpdates(PACK), { updates: [], unchecked: ['bar'], notDownloaded: ['new'] });
});

test('an uploaded mod is kept, never fetched or updated, and refuses a name already there', async () => {
  const h = harness();
  await h.packMods.sync(PACK);
  assert.throws(() => h.packMods.upload(PACK, zip('foo', '9.0.0')), /already in this template/);
  assert.throws(() => h.packMods.upload(PACK, zip('quality', '9.0.0')), /comes with Factorio/);
  assert.throws(() => h.packMods.upload(PACK, zip('../../evil', '1.0.0')), /unusual characters/);
  assert.throws(() => h.packMods.upload(PACK, Buffer.from('nope')), /isn't a Factorio mod/);
  h.packMods.upload(PACK, zip('mine', '0.1.0'));
  const saved = h.modpacks.setMods(PACK, h.modpacks.get(PACK).mods.map((m) => ({ ...m })));
  assert.equal(saved.find((m) => m.name === 'mine')!.uploaded, true);
  await h.packMods.sync(PACK, { update: true });
  assert.ok(!h.fetched.includes('mine'));
  assert.equal((await h.packMods.status(PACK)).mods.find((m) => m.name === 'mine')!.state, 'downloaded');
  assert.ok(h.packMods.uploadedFile(PACK, 'mine').endsWith('mine_0.1.0.zip'));
  assert.throws(() => h.packMods.uploadedFile(PACK, 'foo'), /not found/i);
  const asked: string[] = [];
  h.mods.latestRelease = (async (n: string) => (asked.push(n), { version: '1.0.0' })) as never;
  await h.packMods.modUpdates(PACK);
  assert.deepEqual(asked.sort(), ['bar', 'foo']);
  // Removing it drops its file.
  h.modpacks.setMods(PACK, saved.filter((m) => m.name !== 'mine'));
  await h.packMods.sync(PACK);
  assert.ok(!fs.readdirSync(modsDir()).some((f) => f.startsWith('mine_')));
});

test('replacing an uploaded file counts as a change and leaves the live file alone', async () => {
  const h = harness();
  h.packMods.upload(PACK, zip('mine', '0.1.0'));
  await h.packMods.sync(PACK);
  const draft = h.drafts.open(PACK);
  const live = fs.readFileSync(h.packMods.uploadedFile(PACK, 'mine'));
  assert.equal(h.drafts.summary(draft.id).changed, false);
  const before = h.packMods.revision(draft.id);
  const other = new AdmZip(zip('mine', '0.1.0'));
  other.addFile('mine_0.1.0/control.lua', Buffer.from('-- new'));
  assert.throws(() => h.packMods.upload(draft.id, zip('else', '1.0.0'), 'mine'), /not mine/);
  h.packMods.upload(draft.id, other.toBuffer(), 'mine');
  await h.packMods.sync(draft.id);
  assert.notEqual(h.packMods.revision(draft.id), before);
  assert.equal(h.drafts.summary(draft.id).changed, true);
  assert.deepEqual(fs.readFileSync(h.packMods.uploadedFile(PACK, 'mine')), live);
  await h.drafts.publish(draft.id, 'new file');
  assert.equal(h.modpacks.get(PACK).mods.find((m) => m.name === 'mine')!.uploaded, true);
  assert.notDeepEqual(fs.readFileSync(h.packMods.uploadedFile(PACK, 'mine')), live);
  const copy = h.drafts.clone(PACK, 'Copy');
  assert.ok(fs.existsSync(h.packMods.uploadedFile(copy.id, 'mine')));
});

test('an imported list says which mods need their file uploaded', async () => {
  const h = harness();
  h.packMods.upload(PACK, zip('mine', '0.1.0'));
  const made = h.modpacks.importManifest({ ...h.modpacks.exportManifest(PACK), name: 'Imported' });
  await h.packMods.sync(made.id);
  assert.ok(!h.fetched.includes('mine'));
  assert.match((await h.packMods.status(made.id)).mods.find((m) => m.name === 'mine')!.error!, /Upload/);
  h.packMods.upload(made.id, zip('mine', '0.2.0'), 'mine');
  assert.equal((await h.packMods.status(made.id)).mods.find((m) => m.name === 'mine')!.state, 'downloaded');
});

test('an uploaded mod whose file is missing says so, enabled or not', async () => {
  const h = harness();
  h.packMods.upload(PACK, zip('mine', '0.1.0'));
  h.packMods.upload(PACK, zip('off', '0.1.0'));
  h.modpacks.setMods(PACK, h.modpacks.get(PACK).mods.map((m) => ({ ...m, enabled: m.name !== 'off' })));
  await h.packMods.sync(PACK);
  const here = (await h.packMods.status(PACK)).mods;
  assert.deepEqual(['mine', 'off'].map((n) => here.find((m) => m.name === n)!.file), [true, true]);
  const made = h.modpacks.importManifest({ ...h.modpacks.exportManifest(PACK), name: 'Imported' });
  await h.packMods.sync(made.id);
  const gone = (await h.packMods.status(made.id)).mods;
  const off = gone.find((m) => m.name === 'off')!;
  assert.deepEqual([off.state, off.file], ['disabled', false]);
  assert.equal(gone.find((m) => m.name === 'mine')!.file, false);
  assert.throws(() => h.packMods.uploadedFile(made.id, 'off'), /not found/i);
  h.packMods.upload(made.id, zip('off', '0.1.0'), 'off');
  assert.equal((await h.packMods.status(made.id)).mods.find((m) => m.name === 'off')!.file, true);
});

const globals = await import('../src/services/globalDefaults.js');
const { parseConfig, settingsProblem, storeConfig, templateConfigSchema } = await import('../src/services/templateConfig.js');

function configHarness() {
  const h = harness();
  h.modpacks.refreshConfig = (id) => globals.refreshInherited(h.db, id);
  h.addServer('srv');
  return h;
}

test('a template sets what its servers use, between the global defaults and their own settings', async () => {
  const h = configHarness();
  globals.setGlobalDefaults(h.db, { maxPlayers: 5 });
  globals.setGlobalAdvancedSettings(h.db, { autosave_interval: 7, auto_pause: false });
  assert.equal(h.servers.getById('srv')!.max_players, 5);
  const draft = h.drafts.open(PACK);
  assert.throws(() => h.drafts.setConfig(PACK, {}), /live/);
  h.drafts.setConfig(draft.id, { maxPlayers: 9, settings: { autosave_interval: 3 }, whitelist: ['ann', 'ann'] });
  assert.equal(h.drafts.summary(draft.id).changed, true);
  await h.packMods.sync(draft.id);
  await h.drafts.publish(draft.id, 'config');
  await h.modpacks.apply(PACK, 'srv');
  let srv = h.servers.getById('srv')!;
  assert.equal(srv.max_players, 9);
  const settings = globals.inheritedSettings(h.db, srv);
  assert.deepEqual([settings.autosave_interval, settings.auto_pause], [3, false]);
  assert.deepEqual(parseConfig(srv.template_config_json).whitelist, ['ann']);
  // A global change reaches only what the template doesn't set.
  globals.setGlobalDefaults(h.db, { maxPlayers: 20, autoRestart: true });
  srv = h.servers.getById('srv')!;
  assert.deepEqual([srv.max_players, srv.auto_restart], [9, 1]);
  // What the server sets itself stays, until it is reset.
  h.servers.update('srv', { max_players: 2, max_players_overridden: 1 } as never);
  globals.refreshInherited(h.db);
  assert.equal(h.servers.getById('srv')!.max_players, 2);
  globals.resetServerSetting(h.db, 'srv', 'maxPlayers');
  assert.equal(h.servers.getById('srv')!.max_players, 9);
});

test('servers restart themselves by default; turning it off globally, on a template or on a server still counts', async () => {
  const h = configHarness();
  const switches = () => {
    const s = h.servers.getById('srv')!;
    return [s.auto_restart, s.auto_restart_templates, s.auto_restart_updates];
  };
  const { autoRestart, autoRestartTemplates, autoRestartUpdates } = globals.getGlobalDefaults(h.db);
  assert.deepEqual([autoRestart, autoRestartTemplates, autoRestartUpdates], [true, true, true]);
  // An upgrade from when they were off: what FSM does as it starts.
  h.servers.update('srv', { auto_restart: 0, auto_restart_templates: 0, auto_restart_updates: 0, auto_restart_updates_overridden: 1 } as never);
  globals.refreshInherited(h.db);
  assert.deepEqual(switches(), [1, 1, 0], 'the one set on the server stays off');
  globals.setGlobalDefaults(h.db, { autoRestart: false });
  globals.refreshInherited(h.db);
  assert.equal(globals.getGlobalDefaults(h.db).autoRestart, false);
  assert.deepEqual(switches(), [0, 1, 0]);
});

test('non-blocking saving is on by default in the file Factorio reads; off globally, on a template or on a server is kept', async () => {
  const h = configHarness();
  // What every start writes.
  const written = () => {
    const srv = h.servers.getById('srv')!;
    serverFiles.writeServerSettings(srv, globals.inheritedSettings(h.db, srv));
    const file = path.join(serverFiles.configDir('srv'), 'server-settings.json');
    return (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>).non_blocking_saving;
  };
  assert.equal(globals.getGlobalAdvancedSettings(h.db).non_blocking_saving, true, 'Global Config shows it on');
  assert.equal(written(), true);
  globals.setGlobalAdvancedSettings(h.db, { autosave_interval: 7 }, ['autosave_interval']);
  assert.equal(written(), true, 'another setting saved on its own leaves the default');
  globals.setGlobalAdvancedSettings(h.db, { non_blocking_saving: false });
  assert.equal(globals.getGlobalAdvancedSettings(h.db).non_blocking_saving, false);
  assert.equal(written(), false, 'an explicit off is kept');
  // A template's value wins over the global one, and the server's own over both.
  h.servers.update('srv', { template_config_json: storeConfig({ settings: { non_blocking_saving: true } }) } as never);
  assert.equal(written(), true);
  h.servers.setSettingsJson('srv', JSON.stringify({ non_blocking_saving: false }));
  assert.equal(written(), false);
  globals.setGlobalAdvancedSettings(h.db, {});
  h.servers.setSettingsJson('srv', '{}');
  h.servers.update('srv', { template_config_json: storeConfig({ settings: { non_blocking_saving: false } }) } as never);
  assert.equal(written(), false, 'a template that turns it off keeps it off');
});

test('published settings reach a server at its next start', async () => {
  const h = configHarness();
  await h.modpacks.apply(PACK, 'srv');
  const draft = h.drafts.open(PACK);
  h.drafts.setConfig(draft.id, { maxPlayers: 3 });
  await h.packMods.sync(draft.id);
  await h.drafts.publish(draft.id, 'limit');
  assert.equal(h.servers.getById('srv')!.max_players, 0);
  h.drafts.useNewest('srv');
  assert.equal(h.servers.getById('srv')!.max_players, 3);
});

test('restart switches follow a published template right away, under what the server sets itself', async () => {
  const h = configHarness();
  globals.setGlobalDefaults(h.db, { autoRestartTemplates: false, autoRestartUpdates: true });
  await h.modpacks.apply(PACK, 'srv');
  const draft = h.drafts.open(PACK);
  h.drafts.setConfig(draft.id, { autoRestartTemplates: true, autoRestartUpdates: false });
  await h.packMods.sync(draft.id);
  await h.drafts.publish(draft.id, 'restart on new versions');
  globals.refreshInherited(h.db); // what publishing does (context.ts)
  let srv = h.servers.getById('srv')!;
  assert.deepEqual([srv.auto_restart_templates, srv.auto_restart_updates], [1, 0], 'no restart needed to take effect');
  assert.equal(globals.inheritedValue(h.db, globals.CASCADE.find((d) => d.key === 'autoRestartTemplates')!, srv).from, 'template');
  // The server's own choice still wins.
  h.servers.update('srv', { auto_restart_updates: 1, auto_restart_updates_overridden: 1 } as never);
  globals.refreshInherited(h.db);
  srv = h.servers.getById('srv')!;
  assert.equal(srv.auto_restart_updates, 1);
  assert.equal(templateConfigSchema.safeParse({ autoRestart: 'yes' }).success, false);
});

test('clones keep settings; exported files leave out player names and the password', () => {
  const h = configHarness();
  h.packs.update(PACK, { config_json: storeConfig({ maxPlayers: 3, whitelist: ['ann'], adminlist: ['bob'], settings: { game_password: 'pw', auto_pause: false } }) });
  const copy = h.drafts.config(h.drafts.clone(PACK, 'Copy').id);
  assert.deepEqual(copy.whitelist, ['ann']);
  assert.equal(copy.settings?.game_password, 'pw');
  const file = h.modpacks.exportManifest(PACK);
  assert.deepEqual(file.config, { maxPlayers: 3, settings: { auto_pause: false } });
  assert.deepEqual(h.drafts.config(h.modpacks.importManifest({ ...file, name: 'In' }).id), { maxPlayers: 3, settings: { auto_pause: false } });
  h.packs.update(PACK, { config_json: storeConfig({ maxPlayers: 3, settings: { game_password: 'pw' } }) });
  assert.deepEqual(h.modpacks.exportManifest(PACK).config, { maxPlayers: 3 });
});

test('an autosave interval of 0 turns autosaves off, the same for templates, servers and the global defaults', () => {
  assert.equal(templateConfigSchema.safeParse({ settings: { autosave_interval: 0 } }).success, true);
  assert.equal(templateConfigSchema.safeParse({ settings: { autosave_interval: -1 } }).success, false);
  assert.equal(settingsProblem({ autosave_interval: 0 }), null);
  assert.notEqual(settingsProblem({ autosave_interval: -1 }), null);
});

test('a new server tests the world it will have, and only an unchanged one counts', async () => {
  const h = harness();
  await h.packMods.sync(PACK);
  h.addServer('d1', 'draft');
  const kept: string[] = [];
  const madeWith: (string | null)[] = [];
  const getDraft = (id: string) => h.servers.getById(id)!;
  const tests = new NewServerTestService(h.db, {
    getDraft, fullMapSettings: async () => null, keepTestedWorld: (id) => void kept.push(id),
    newWorldMapGen: async (_row, packId) => (madeWith.push(packId), { autoplace_controls: { 'iron-ore': {} } }),
  }, h.packs, h.packMods, h.mods, {} as never);
  assert.throws(() => tests.get('d1'), /Choose a published Server Template/);
  await h.modpacks.useForDraft(PACK, 'd1');
  assert.equal(tests.get('d1'), null);
  const raw = tests as unknown as { revision(id: string): string; keep(id: string, r: string | null): void; prepare(id: string, dir: string): Promise<void>; passedWith(id: string, dir: string): void };
  const pass = () => raw.keep('d1', JSON.stringify({ state: 'passed', revision: raw.revision('d1'), problems: [] }));
  pass();
  assert.equal(tests.passed('d1'), true);
  // The world pinned by a passed test isn't a change; other settings are.
  h.servers.update('d1', { generate_new_save: 0 } as never);
  assert.equal(tests.passed('d1'), true);
  h.servers.setMapGenSettingsJson('d1', '{"water":2}');
  assert.equal(tests.passed('d1'), false);
  pass();
  h.packs.replaceMods(PACK, [{ name: 'foo', enabled: true }]);
  assert.equal(tests.passed('d1'), false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ftm-nst-'));
  await raw.prepare('d1', dir);
  assert.deepEqual(fs.readdirSync(dir), ['map-gen-settings.json']);
  // The test makes its world from the same settings the server would, for its template's mods.
  assert.deepEqual(madeWith, [PACK]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'map-gen-settings.json'), 'utf8')), { autoplace_controls: { 'iron-ore': {} } });
  raw.passedWith('d1', dir);
  assert.deepEqual(kept, []);
  fs.writeFileSync(path.join(dir, 'made.zip'), 'x');
  raw.passedWith('d1', dir);
  assert.deepEqual(kept, ['d1']);

  // An uploaded save is tested as it is.
  h.servers.setDraftState('d1', '{"source":"save"}');
  serverFiles.writeSave('d1', 'up', Buffer.from('world'));
  h.servers.update('d1', { save_name: 'up' } as never);
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'ftm-nst-'));
  await raw.prepare('d1', own);
  assert.deepEqual(fs.readdirSync(own), ['given.zip']);
  tests.clear('d1');
  assert.equal(tests.get('d1'), null);
});

test('a new-server draft on a template is not listed as a server using it', async () => {
  const h = harness();
  h.addServer('d1', 'draft');
  h.addServer('s1');
  await h.modpacks.useForDraft(PACK, 'd1');
  await h.modpacks.apply(PACK, 's1');
  assert.deepEqual(h.modpacks.get(PACK).usedBy.map((s) => s.id), ['s1']);
  assert.deepEqual((await h.modpacks.applyToAllUsing(PACK)).map((r) => r.serverId), ['s1']);
});

test('a template can be deleted under a new-server draft, which then needs another template', async () => {
  const h = harness();
  h.addServer('d1', 'draft');
  await h.modpacks.useForDraft(PACK, 'd1');
  assert.equal(h.modpacks.get(PACK).newServerDrafts, 1);
  assert.deepEqual(h.modpacks.get(PACK).usedBy, []);
  h.modpacks.delete(PACK);
  assert.equal(h.servers.getById('d1')?.applied_modpack_id ?? null, null);
});

test('importing a save makes a published template, leaves out mods the portal lacks, and gives the draft its template', async () => {
  const h = harness();
  h.addServer('d1', 'draft');
  h.failing.add('gone');
  const file = path.join(process.env.DATA_DIR!, 'import.zip');
  fs.writeFileSync(file, saveZip([{ name: 'base', version: '2.0.77' }, { name: 'foo', version: '1.0.0' }, { name: 'gone', version: '1.0.0' }]));
  const patches: Record<string, unknown>[] = [];
  const deps = { modpacks: h.modpacks, packs: h.packs, packMods: h.packMods, updateDraft: async (_id: string, p: Record<string, unknown>) => void patches.push(p), importOf: () => patches[0]?.importTemplateId as string };
  const { templateId, done } = await importTemplateFromSave(deps, 'd1', file, 'Old Host');
  assert.equal(h.packs.getById(templateId)!.published, 1, 'published straight away');
  assert.equal(h.packs.getById(templateId)!.factorio_tag, 'stable');
  assert.equal(patches[0].importTemplateId, templateId, 'the draft knows before the reply');
  await done;
  assert.deepEqual(h.packs.listMods(templateId).map((m) => m.name), ['foo'], 'the mod the portal lacks is left out');
  assert.deepEqual(patches.at(-1), { templateId, importDone: true, importMissing: ['gone'] });
  assert.equal(h.servers.getById('d1')!.applied_modpack_id, templateId);

  // A save newer than Stable can open goes on Experimental.
  ensureBuiltins(h.packs);
  h.packs.update(h.packs.getBuiltin('base-stable')!.id, { resolved_tag: '2.0.50' });
  h.addServer('d2', 'draft');
  const newer = await importTemplateFromSave(deps, 'd2', file, 'Newer');
  assert.equal(h.packs.getById(newer.templateId)!.factorio_tag, 'latest');
  await newer.done;
});

test('an import whose save was replaced while its mods downloaded leaves the draft alone', async () => {
  const h = harness();
  h.addServer('d1', 'draft');
  const file = path.join(process.env.DATA_DIR!, 'replaced.zip');
  fs.writeFileSync(file, saveZip([{ name: 'base', version: '2.0.77' }, { name: 'foo', version: '1.0.0' }]));
  const patches: Record<string, unknown>[] = [];
  let importing: string | undefined;
  const deps = { modpacks: h.modpacks, packs: h.packs, packMods: h.packMods, updateDraft: async (_id: string, p: Record<string, unknown>) => void patches.push(p), importOf: () => importing };
  const { templateId, done } = await importTemplateFromSave(deps, 'd1', file, 'First');
  importing = undefined; // another save was uploaded
  await done;
  assert.equal(patches.length, 1, 'only the start was recorded');
  assert.equal(h.servers.getById('d1')!.applied_modpack_id ?? null, null);
  assert.ok(templateId);
});

test('a template config from before scheduled backups were removed keeps everything else', () => {
  const old = JSON.stringify({ maxPlayers: 8, autoBackup: true, backupIntervalMinutes: 30, backupKeep: 4, whitelist: ['ann'] });
  assert.deepEqual(parseConfig(old), { maxPlayers: 8, whitelist: ['ann'] });
});

test('an open draft only gets flagged updates when asked, and only the ones it lacks', () => {
  const h = harness();
  h.packs.update(PACK, { published: 1 });
  h.packs.replaceMods(PACK, ['foo', 'bar', 'gone'].map((name) => ({ name, enabled: name !== 'bar', version: '1.0.0' })));
  const mine = h.drafts.open(PACK);
  h.packs.replaceMods(mine.id, [{ name: 'foo', enabled: true, version: '1.2.0' }, { name: 'bar', enabled: false, version: '1.0.0' }, { name: 'extra', enabled: true }]);
  const update = (name: string) => ({ name, from: '1.0.0', to: '1.1.0' });
  h.packs.setModUpdates(PACK, JSON.stringify({ checkedAt: 'now', updates: ['foo', 'bar', 'gone'].map(update) }));

  // foo is newer already, and gone was taken out of the draft on purpose.
  assert.deepEqual(h.modpacks.get(PACK).pack.draftLacks, ['bar']);
  assert.throws(() => h.drafts.takeFlagged(PACK), /already has a draft/);
  assert.equal(h.packs.listMods(mine.id).find((m) => m.name === 'bar')?.version, '1.0.0', 'nothing changes without asking');

  h.drafts.takeFlagged(PACK, true);
  assert.deepEqual(h.packs.listMods(mine.id).map((m) => [m.name, m.enabled, m.version]), [['bar', 0, '1.1.0'], ['extra', 1, null], ['foo', 1, '1.2.0']]);
  assert.deepEqual(h.modpacks.get(PACK).pack.draftLacks, []);
  assert.equal(h.packs.getById(mine.id)!.draft_note ?? null, null, 'the note of a draft someone started stays theirs');
});

test('changed bookmarks flag the Bookmarked Mods template, and never make or change a draft', async () => {
  const { BookmarksJob, lastBookmarksCheck } = await import('../src/jobs/bookmarks.js');
  const { AppError, ValidationError } = await import('../src/lib/errors.js');
  let portalDown = new Set<string>();
  const h = harness();
  ensureBuiltins(h.packs);
  const id = h.packs.getBuiltin('bookmarks')!.id;
  assert.equal(h.modpacks.get(id).pack.followsBookmarks, true);
  let answer: { ok: true; bookmarks: string[] } | { ok: false; error: string } = { ok: true, bookmarks: ['rail', 'belts', 'gone', 'old', 'space-age'] };
  const job = new BookmarksJob(h.db, h.packs, {
    bookmarks: async () => answer,
    needs: async (name, have) => {
      if (name === 'gone') throw new ValidationError('The mod portal has no mod named "gone".');
      if (name === 'old') throw new ValidationError('Mod "old" has no release for Factorio 2.0 (newest is 1.2.0 for 1.1).');
      if (portalDown.has(name)) throw new AppError('Mod portal unreachable: timeout', 502, 'MOD_PORTAL');
      return name === 'rail' ? ['lib', 'belts'].filter((n) => !have.includes(n)) : [];
    },
  });
  const names = (t: string) => h.packs.listMods(t).map((m) => m.name).sort();
  const flag = () => {
    const c = h.modpacks.get(id).pack.bookmarkChanges;
    return c && { added: c.added, removed: c.removed };
  };
  const touched = h.packs.getById(id)!.updated_at;

  const first = await job.run();
  assert.equal(h.packs.draftOf(id), undefined, 'no draft is made');
  assert.deepEqual(flag(), { added: ['belts', 'lib', 'rail'], removed: [] }, 'with what they need');
  assert.equal(h.packs.getById(id)!.updated_at, touched, 'a flag is no change to the template');
  assert.deepEqual(first, {
    ...first, bookmarks: 4, error: null, unchecked: [], changes: { added: ['belts', 'lib', 'rail'], removed: [] },
    skipped: [{ name: 'gone', reason: 'not on the mod portal' }, { name: 'old', reason: 'no release for Factorio 2.0' }],
  });

  // Someone starts the draft; a later check leaves it alone and the flag says what it lacks.
  const draft = h.drafts.takeFlagged(id);
  assert.deepEqual(names(draft.id), ['belts', 'lib', 'rail']);
  assert.equal(h.drafts.summary(draft.id).suggestedNote, 'Bookmarks changed: added belts, lib, rail');
  answer = { ok: true, bookmarks: ['rail', 'belts', 'pipes'] };
  await job.run();
  assert.deepEqual(names(draft.id), ['belts', 'lib', 'rail']);
  assert.deepEqual(h.modpacks.get(id).pack.draftLacks, ['pipes']);
  h.drafts.takeFlagged(id, true);
  assert.deepEqual(names(draft.id), ['belts', 'lib', 'pipes', 'rail']);
  assert.equal(h.packs.getById(draft.id)!.draft_note, 'Bookmarks changed: added belts, lib, pipes, rail');

  // Its changes are published: the flag clears by itself, before the next check.
  h.packs.replaceMods(id, h.packs.listMods(draft.id).map((m) => ({ ...m, enabled: true })));
  h.drafts.discard(draft.id);
  assert.equal(flag(), null);

  // The portal doesn't answer for rail: neither it nor what it needs is flagged for removal.
  portalDown = new Set(['rail']);
  const hiccup = await job.run();
  assert.deepEqual([hiccup!.unchecked, flag()], [['rail'], null]);
  portalDown = new Set();

  // Bookmarks go, and one comes back before anyone acts.
  answer = { ok: true, bookmarks: ['belts'] };
  await job.run();
  assert.deepEqual(flag(), { added: [], removed: ['lib', 'pipes', 'rail'] });
  answer = { ok: true, bookmarks: ['belts', 'rail'] };
  portalDown = new Set(['belts']);
  await job.run();
  assert.deepEqual(flag(), { added: [], removed: ['pipes'] }, 'an unanswered mod changes nothing else that was flagged');
  portalDown = new Set();
  answer = { ok: true, bookmarks: ['belts', 'rail', 'pipes'] };
  await job.run();
  assert.equal(flag(), null, 'a bookmark put back clears its flag');

  // Ignoring mod updates also stops new bookmarks, and clears what was flagged.
  answer = { ok: true, bookmarks: ['belts', 'brand-new'] };
  await job.run();
  assert.ok(flag());
  h.packs.update(id, { ignore_mod_updates: 1 });
  assert.equal(await job.run(), null);
  h.packs.update(id, { ignore_mod_updates: 0 });
  assert.equal(flag(), null);

  // A check that fails keeps the flag as it was.
  await job.run();
  const before = flag();
  const broken = new BookmarksJob(h.db, h.packs, { bookmarks: async () => { throw new Error('disk full'); }, needs: async () => [] });
  assert.equal((await broken.run())!.error, 'The check failed: disk full');
  answer = { ok: false, error: 'Factorio.com rejected the username or token.' };
  await job.run();
  assert.equal(lastBookmarksCheck(h.db)!.error, 'Factorio.com rejected the username or token.');
  assert.deepEqual(flag(), before);
});

test("the background mod check never downloads a template's Factorio image", async () => {
  const h = harness();
  await h.packMods.sync(PACK);
  h.packs.update(PACK, { factorio_tag: 'latest', resolved_tag: '2.0.77' } as never);
  const noImage = {
    peekServer: async () => null,
    forServer: async () => assert.fail('downloaded an image'),
  } as never;
  const background = new PackModsService(h.packs, h.mods, noImage);
  const asked: (string | undefined)[] = [];
  h.mods.latestRelease = (async (_n: string, series?: string) => (asked.push(series), { version: '1.0.0' })) as never;
  await background.modUpdates(PACK);
  assert.deepEqual([...new Set(asked)], ['2.0'], 'mods are checked against the recorded version');
});
