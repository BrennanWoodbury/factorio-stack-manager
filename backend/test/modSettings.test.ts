import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { startApi } from './http.js';
import { buildHeader } from './saveFixture.js';

const { readStartupSettings, sameValue, settingsFile, storeSettings, valueProblem, writeStartupSettings } = await import('../src/services/modSettings.js');
type SettingValues = import('../src/services/modSettings.js').SettingValues;
type ModSetting = import('../src/services/modSettings.js').ModSetting;
const { groupModSettings } = await import('../src/services/packWorldGen.js');
const { openSaveBuffer } = await import('../src/services/saveFile.js');
const { serverFiles } = await import('../src/services/serverFiles.js');
const { templateSettings } = await import('../src/services/templateModSettings.js');

const folder = (t: test.TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fsm-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const setting = (over: Partial<ModSetting>): ModSetting => ({ name: 's', mod: 'm', type: 'int', default: 1, label: 'S', description: '', ...over });

/** A mod-settings.dat Factorio 2.1.28 wrote: `n` is a map setting, `s` a startup one. */
const FACTORIO_FILE = Buffer.from([
  '0200010000001c0000', '0500', '03000000',
  '00077374617274757000'.replace(/00$/, ''), '0500', '01000000', '000173', '0500', '01000000', '000576616c7565', '0300', '00', '026869',
  '000e72756e74696d652d676c6f62616c', '0500', '01000000', '00016e', '0500', '01000000', '000576616c7565', '0600', '0700000000000000',
  '001072756e74696d652d7065722d75736572', '0500', '00000000',
].join(''), 'hex');

test('any settings written to a mod-settings.dat are read back the same', (t) => {
  const dir = folder(t);
  let seed = 7;
  const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const make: (() => SettingValues[string])[] = [
    () => rand(2) === 1, () => rand(1e6) - 5e5, () => rand(1e6) / 997, () => 'é'.repeat(rand(400)), () => '',
    () => ({ r: rand(256) / 255, g: rand(256) / 255, b: rand(256) / 255, a: rand(101) / 100 }),
  ];
  for (let i = 0; i < 200; i++) {
    const values = Object.fromEntries(Array.from({ length: rand(12) }, (_, n) => [`${'x'.repeat(rand(300))}${n}`, make[rand(make.length)]()]));
    writeStartupSettings(dir, values, '2.1');
    assert.deepEqual(readStartupSettings(dir), values);
  }
  assert.deepEqual(fs.readdirSync(dir), ['mod-settings.dat'], 'nothing half-written stays');
});

test("writing startup settings leaves the file's map settings alone, and names the Factorio that reads it", (t) => {
  const dir = folder(t);
  fs.writeFileSync(settingsFile(dir), FACTORIO_FILE);
  assert.deepEqual(readStartupSettings(dir), { s: 'hi' });
  writeStartupSettings(dir, { s: 'yo' }, '2.0');
  const now = fs.readFileSync(settingsFile(dir));
  assert.deepEqual([now.readUInt16LE(0), now.readUInt16LE(2)], [2, 0]);
  const map = (b: Buffer) => b.subarray(b.indexOf('runtime-global'));
  assert.deepEqual(map(now), map(FACTORIO_FILE));
});

test('a damaged file counts as no settings, as it does to Factorio', (t) => {
  const dir = folder(t);
  assert.deepEqual(readStartupSettings(dir), {});
  for (const bad of [Buffer.alloc(0), FACTORIO_FILE.subarray(0, 60), Buffer.concat([FACTORIO_FILE, Buffer.from([1])]), Buffer.alloc(200, 0xff)]) {
    fs.writeFileSync(settingsFile(dir), bad);
    assert.deepEqual(readStartupSettings(dir), {});
  }
  writeStartupSettings(dir, { s: 1 }, '2.1');
  assert.deepEqual(readStartupSettings(dir), { s: 1 });
});

test('values Factorio would quietly replace, or not start with, are refused', () => {
  const ok = (s: ModSetting, v: unknown) => assert.equal(valueProblem(s, v), null, JSON.stringify(v));
  const bad = (s: ModSetting, v: unknown) => assert.ok(valueProblem(s, v), JSON.stringify(v));
  const int = setting({ min: 0, max: 10 });
  ok(int, 0); ok(int, 10); bad(int, -1); bad(int, 11); bad(int, 7.6); bad(int, '7'); bad(int, Number.NaN);
  bad(setting({}), 2 ** 60);
  ok(setting({ type: 'double' }), 7.6);
  const text = setting({ type: 'string' });
  ok(text, 'x'); bad(text, ' '); bad(text, 1); ok(setting({ type: 'string', blank: true }), '');
  const list = setting({ type: 'string', allowed: ['a', 'b'] });
  ok(list, 'a'); bad(list, 'c');
  bad(setting({ allowed: [1, 2] }), 3);
  bad(setting({ type: 'bool' }), 1);
  const color = setting({ type: 'color' });
  ok(color, { r: 0, g: 0.5, b: 1, a: 1 }); bad(color, { r: 255, g: 0, b: 0, a: 1 }); bad(color, '#fff');
  assert.ok(sameValue({ r: 0.1, g: 0, b: 0, a: 1 }, { r: Math.fround(0.1), g: 0, b: 0, a: 1 }), 'Factorio keeps colors less exactly');
});

test("settings are listed by mod in each mod's own order, with names in words and without Factorio's markup", () => {
  const raw = (name: string, mod: string, order: string, more = {}) => ({ name, mod, order, type: 'bool-setting', default: true, ...more });
  const list = groupModSettings(
    [raw('z', 'beta', 'b'), raw('y', 'beta', 'a', { hidden: true }), raw('x', 'Alpha', '', { type: 'int-setting', default: 1, min: 0, allowed: {} }), raw('w', 'beta', 'c', { type: 'new-setting' })],
    { z: '[color=red]Red[/color] [item=pipe] pipes', y: '' }, { z: 'More' },
  );
  assert.deepEqual(list, [
    { name: 'x', mod: 'Alpha', type: 'int', default: 1, min: 0, label: 'x', description: '' },
    { name: 'y', mod: 'beta', type: 'bool', default: true, hidden: true, label: 'y', description: '' },
    { name: 'z', mod: 'beta', type: 'bool', default: true, label: 'Red pipe pipes', description: 'More' },
  ]);
});

/** A save whose mods had these startup settings. */
function saveWith(t: test.TestContext, values: SettingValues): Buffer {
  const dir = folder(t);
  writeStartupSettings(dir, values, '2.1');
  const file = fs.readFileSync(settingsFile(dir));
  // The startup part alone: between its name and the next one's length.
  const tree = file.subarray(file.indexOf('startup') + 7, file.indexOf('runtime-global') - 2);
  const header = buildHeader([{ name: 'base', version: '2.1.25' }, { name: 'trains', version: '1.0.0' }], [2, 1, 25, 0]);
  const zip = new AdmZip();
  zip.addFile('w/level-init.dat', Buffer.concat([header.subarray(0, -64), Buffer.alloc(4, 9), tree, Buffer.alloc(64, 0xab)]));
  return zip.toBuffer();
}

test('a save says which startup settings its world was made with', (t) => {
  const values = { cars: 8, sign: 'x'.repeat(300), on: false };
  assert.deepEqual(openSaveBuffer(saveWith(t, values)).startupSettings, values);
  const zip = new AdmZip();
  zip.addFile('w/level-init.dat', buildHeader([{ name: 'base', version: '2.1.25' }]));
  assert.equal(openSaveBuffer(zip.toBuffer()).startupSettings, null);
});

const LIST = [
  setting({ name: 'cars', mod: 'trains', default: 4, min: 1, max: 10, label: 'Cars' }),
  setting({ name: 'sign', mod: 'trains', type: 'string', default: 'Hi', label: 'Sign' }),
  setting({ name: 'secret', mod: 'trains', type: 'bool', default: false, hidden: true }),
];

async function api(t: test.TestContext, list = LIST) {
  const a = await startApi((ctx) => {
    ctx.packMods.sync = async () => {};
    // As if its mods had downloaded.
    ctx.packMods.status = async () => ({ ready: true, working: false, mods: [], done: 1, total: 1, error: null }) as never;
    ctx.packWorldGen.modSettings = async () => list;
    // The update check that follows a publish would outlive the test.
    ctx.drafts.onPublished = () => {};
  });
  t.after(() => a.close());
  const make = async (name: string) => (await a.call('POST', '/modpacks', { name, mods: [{ name: 'trains', enabled: true }] })).body.pack.id as string;
  const put = (id: string, values: SettingValues) => a.call('PUT', `/modpacks/${id}/mod-settings`, { values });
  const get = async (id: string) => (await a.call('GET', `/modpacks/${id}/mod-settings`)).body;
  const file = (id: string) => readStartupSettings(serverFiles.modsDir(`pack-${id}`));
  /** As if its test passed and it was published. */
  const publish = (id: string) => {
    a.ctx.drafts.testPassed = () => true;
    return a.ctx.drafts.publish(id, 'note');
  };
  return { ...a, make, put, get, file, publish };
}

test("a draft keeps only what differs from the defaults, and Factorio's file follows", async (t) => {
  const { make, put, get, file, ctx, call } = await api(t);
  const id = await make('Rails');
  assert.deepEqual((await get(id)).settings.map((s: ModSetting) => s.name), ['cars', 'sign'], 'hidden ones stay out of sight');
  const before = ctx.packMods.revision(id);
  const saved = await put(id, { cars: 8, sign: 'Hi' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.values, { cars: 8 });
  assert.deepEqual(file(id), { cars: 8 });
  assert.notEqual(ctx.packMods.revision(id), before, 'previews and the mod test start over');
  assert.equal(ctx.packMods.revision(id, { settings: false }), ctx.packMods.revision(id, { settings: false }));

  // Factorio adds every default to the file when it starts, which changes nothing.
  const now = ctx.packMods.revision(id);
  writeStartupSettings(serverFiles.modsDir(`pack-${id}`), { cars: 8, sign: 'Hi', secret: false }, '2.1');
  assert.equal(ctx.packMods.revision(id), now);

  const bad = await put(id, { cars: 11, sign: '', nope: 1 });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.message, "trains: Cars can be at most 10.\ntrains: Sign can't be empty.\nnope isn't a setting of this template's mods.");
  assert.deepEqual((await get(id)).values, { cars: 8 }, 'nothing was saved');
  assert.equal((await call('PUT', `/modpacks/${id}/mod-settings`, { values: { cars: [1] } })).status, 400);
  assert.equal((await call('GET', '/modpacks/nope0000/mod-settings')).status, 404);
});

test("settings already in a template's file are shown, and saving keeps them, hidden ones too", async (t) => {
  const { make, put, get, file } = await api(t);
  const id = await make('By hand');
  const dir = serverFiles.modsDir(`pack-${id}`);
  fs.mkdirSync(dir, { recursive: true });
  writeStartupSettings(dir, { cars: 7, sign: 'Hi', secret: true, old: 3 }, '2.1');
  assert.deepEqual([(await get(id)).values, (await get(id)).unused], [{ cars: 7 }, { old: 3 }]);
  await put(id, { cars: 7, sign: 'Yo', old: 3 });
  assert.deepEqual(file(id), { cars: 7, old: 3, secret: true, sign: 'Yo' });
  // Values for a mod that's gone can be dropped, not made up.
  assert.equal((await put(id, { old: 4 })).status, 400);
  assert.deepEqual((await put(id, {})).body.unused, {});
});

test('a published template is changed only through its draft, which lists what differs and carries the settings on', async (t) => {
  const { make, put, get, file, call, ctx, publish } = await api(t);
  const draft = await make('Rails');
  await put(draft, { cars: 8 });
  const id = (await publish(draft)).id;
  assert.equal((await put(id, { cars: 9 })).status, 409);
  const next = (await call('POST', `/modpacks/${id}/draft`)).body.pack.id;
  assert.deepEqual((await get(next)).values, { cars: 8 });
  const status = async () => (await call('GET', `/modpacks/${next}/draft/changes`)).body;
  assert.equal((await status()).changed, false);
  await put(next, { sign: 'Yo' });
  assert.equal((await status()).needsTest, true);
  assert.deepEqual(ctx.drafts.changes(next).map((c) => [c.what, c.from, c.to]), [['Mod setting cars', '8', 'default'], ['Mod setting sign', 'default', 'Yo']]);
  await put(next, { cars: 8 });
  assert.deepEqual([(await status()).changed, (await status()).needsTest], [false, false], 'put back, so there is nothing to test');
  await put(next, { cars: 9 });
  await publish(next);
  assert.deepEqual([(await get(id)).values, file(id)], [{ cars: 9 }, { cars: 9 }]);

  const clone = (await call('POST', `/modpacks/${id}/clone`, { name: 'Copy' })).body.pack.id;
  assert.deepEqual((await get(clone)).values, { cars: 9 });
  const { name: _name, ...exported } = (await call('GET', `/modpacks/${id}/export`)).body;
  assert.deepEqual(exported.modSettings, { cars: 9 });
  const imported = await call('POST', '/modpacks/import', { manifest: { ...exported, name: 'Imported' } });
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  assert.deepEqual(templateSettings(ctx.modpacksRepo.getById(imported.body.pack.id)!), { cars: 9 });
});

test("a template made from a save takes the world's startup settings", async (t) => {
  const { ctx } = await api(t);
  const file = path.join(folder(t), 'w.zip');
  fs.writeFileSync(file, saveWith(t, { cars: 6 }));
  const pack = ctx.modpacks.createFromSave(file, 'From a save');
  assert.deepEqual(templateSettings(pack), { cars: 6 });
});

test("a world is copied before its first start with other mod settings, and not when they already match", async (t) => {
  const { ctx, make, put, publish } = await api(t);
  const draft = await make('Rails');
  await put(draft, { cars: 8 });
  const template = (await publish(draft)).id;
  ctx.db.prepare("INSERT INTO servers (id, name, subdomain, game_port, rcon_port, rcon_password, save_name, applied_modpack_id, modpack_mounted) VALUES ('s1', 'S', 's', 1, 2, 'x', 'world', ?, 1)").run(template);
  const saves = serverFiles.savesDir('s1');
  fs.mkdirSync(saves, { recursive: true });
  const world = (values: SettingValues) => fs.writeFileSync(path.join(saves, 'world.zip'), saveWith(t, values));
  ctx.docker.status = async () => ({ exists: false, running: false }) as never;
  const start = async () => {
    const kept = await (ctx.manager as unknown as { backupBeforeUpdate(id: string): Promise<string | null> }).backupBeforeUpdate('s1');
    ctx.drafts.useNewest('s1');
    return kept;
  };
  world({ cars: 8, sign: 'Hi' });
  assert.equal(await start(), null, 'the world has these already');
  const next = ctx.drafts.open(template).id;
  await put(next, { cars: 2 });
  await publish(next);
  const kept = await start();
  assert.match(kept!, /^before-update/);
  assert.ok(fs.existsSync(path.join(saves, `${kept}.zip`)));
  assert.equal(await start(), null, 'once');
});

test('stored settings are written the same whatever order they were set in', () => {
  assert.equal(storeSettings({ b: 1, a: { a: 1, b: 0, g: 0, r: 1 } }), storeSettings({ a: { r: 1, g: 0, b: 0, a: 1 }, b: 1 }));
});

test('a mod that needs others says which are missing, so the page can add them', async (t) => {
  const a = await startApi((ctx) => {
    ctx.packMods.sync = async () => {};
    ctx.packMods.ensure = async () => {};
    ctx.packMods.profile = async () => ({ gameVersion: '2.1.25', mods: new Map([['base', { name: 'base', version: '2.1.25', requires: [] }]]) }) as never;
  });
  t.after(() => a.close());
  const id = (await a.call('POST', '/modpacks', { name: 'Rails', mods: [{ name: 'trains', enabled: true }] })).body.pack.id;
  const zip = new AdmZip();
  zip.addFile('trains_1.0.0/info.json', Buffer.from(JSON.stringify({ name: 'trains', version: '1.0.0', factorio_version: '2.1', dependencies: ['base', 'rails >= 1.0', '? lamps'] })));
  const dir = serverFiles.modsDir(`pack-${id}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'trains_1.0.0.zip'), zip.toBuffer());
  serverFiles.writeModList(`pack-${id}`, [{ name: 'trains', enabled: true }]);
  const { status, body } = await a.call('GET', `/modpacks/${id}/mod-settings`);
  assert.equal(status, 400);
  assert.deepEqual(body.error.details, { missingMods: ['rails'] });
});
