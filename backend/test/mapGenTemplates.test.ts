import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { MapGenTemplatesRepo } from '../src/db/mapGenTemplatesRepo.js';
import { ModpacksRepo } from '../src/db/modpacksRepo.js';
import { ServersRepo } from '../src/db/serversRepo.js';

// The service reaches serverFiles for the built-in defaults, which loads the
// env-backed config at import time. Nothing here reads it.
process.env.ADMIN_PASSWORD ??= 'test-only';
const { MapGenTemplateService } = await import('../src/services/mapGenTemplateService.js');

/**
 * The listing carries each template's settings so a client holding a settings
 * object can tell which template produced it. The editor is handed raw settings
 * with no record of their origin — a resumed wizard draft, or the global default
 * template applied at creation — and without this it can only claim that no
 * template is loaded over settings that plainly came from one.
 */
/** A preset belongs to a Server Template, so each test has one. */
const P = 'p';
function withPack(db: ReturnType<typeof openDb>) {
  const packs = new ModpacksRepo(db);
  packs.insert({ id: P, name: 'P', description: '', factorio_version: '' });
  return packs;
}

function service() {
  const db = openDb(':memory:');
  return new MapGenTemplateService(new MapGenTemplatesRepo(db), new ServersRepo(db), withPack(db));
}

test('listed templates carry the settings that identify them', () => {
  const svc = service();
  svc.create({ name: 'Peaceful', settings: { peaceful_mode: true, water: 1 }, modpackId: P });
  svc.create({ name: 'Rich resources', settings: { water: 2 }, modpackId: P });

  const listed = svc.list();
  const peaceful = listed.find((t) => t.name === 'Peaceful');

  assert.deepEqual(peaceful?.settings, { peaceful_mode: true, water: 1 });
  assert.equal(listed.every((t) => typeof t.settings === 'object'), true);
});

test('listed settings match what fetching the template returns', () => {
  const svc = service();
  const created = svc.create({
    name: 'Islands',
    settings: { water: 6, autoplace_controls: { 'iron-ore': { frequency: 2, size: 1 } } },
    modpackId: P,
  });

  const listed = svc.list().find((t) => t.id === created.id);

  assert.deepEqual(listed?.settings, svc.get(created.id).settings);
});

test('a seed never survives onto a template — it belongs to a server', () => {
  const svc = service();
  // Saving a server's settings as a template would otherwise pin that server's seed.
  const created = svc.create({ name: 'From server', settings: { water: 1, seed: 123456 }, modpackId: P });
  assert.deepEqual(created.settings, { water: 1 });
  assert.equal('seed' in svc.get(created.id).settings, false);

  // And it can't be reintroduced by a later edit.
  const updated = svc.update(created.id, { settings: { water: 2, seed: 999 } });
  assert.deepEqual(updated.settings, { water: 2 });
});

test('a template with unreadable settings lists as empty rather than breaking the list', () => {
  // parseSettings already tolerates corrupt JSON; the listing must not be the one
  // place that throws, or a single bad row would empty the picker.
  const db = openDb(':memory:');
  const repo = new MapGenTemplatesRepo(db);
  const svc = new MapGenTemplateService(repo, new ServersRepo(db), withPack(db));
  svc.create({ name: 'Good', settings: { water: 1 }, modpackId: P });
  db.prepare("UPDATE map_gen_templates SET settings_json = 'not json' WHERE name = 'Good'").run();

  const listed = svc.list();

  assert.equal(listed.length, 1);
  assert.deepEqual(listed[0].settings, {});
});

test('a template belongs to a pack and is deleted with it', async () => {
  const { ModpackService } = await import('../src/services/modpackService.js');
  const db = openDb(':memory:');
  const repo = new MapGenTemplatesRepo(db);
  const packsRepo = new ModpacksRepo(db);
  const packs = new ModpackService(packsRepo, new ServersRepo(db), {} as never, repo);
  const svc = new MapGenTemplateService(repo, new ServersRepo(db), packsRepo);
  const pack = packs.create({ name: 'Ores', baseGame: 'vanilla' });

  svc.create({ name: 'Rich', settings: { water: 1 }, modpackId: pack.id });
  const other = svc.create({ name: 'Plain', settings: {}, builtin: true });
  assert.deepEqual(svc.listFor(pack.id).map((t) => t.name), ['Rich']);
  assert.equal(other.modpackId, null, 'only a built-in one is in no template');
  assert.throws(() => svc.create({ name: 'Mine', settings: {} }), /belongs to a Server Template/);
  assert.throws(() => svc.create({ name: 'X', settings: {}, modpackId: 'nope' }), /not found/i);

  packs.delete(pack.id);
  assert.deepEqual(svc.list().map((t) => t.name), ['Plain']);
});

test('presets whose template is gone are re-homed, and global ones stay global', () => {
  const db = openDb(':memory:');
  const packs = new ModpacksRepo(db);
  withPack(db);
  const svc = new MapGenTemplateService(new MapGenTemplatesRepo(db), new ServersRepo(db), packs);
  const t = svc.create({ name: 'Old', settings: { water: 3 }, modpackId: P });
  const global = svc.create({ name: 'Mine', settings: {}, builtin: true });
  db.prepare("UPDATE map_gen_templates SET modpack_id = 'gone' WHERE id = ?").run(t.id);
  svc.adoptOrphans();
  assert.equal(packs.getById(svc.get(t.id).modpackId!)?.name, 'Space Age');
  assert.deepEqual(svc.get(t.id).settings, { water: 3 });
  assert.equal(svc.get(global.id).modpackId, null);
});

test('a pack report is grouped by planet, and unknown controls are dropped', async () => {
  const { groupWorldGen, keepKnownControls } = await import('../src/services/packWorldGen.js');
  const schema = groupWorldGen({
    controls: [
      { key: 'tin', richness: true, category: 'resource', order: 'b' },
      { key: 'iron-ore', richness: true, category: 'resource', order: 'a' },
    ],
    planets: [
      { key: 'moon', order: 'b', controls: {} as never },
      { key: 'nauvis', order: 'a', controls: ['tin', 'iron-ore'] },
    ],
  });
  assert.deepEqual(schema.planets.map((p) => [p.key, p.controls.map((c) => c.key)]), [
    ['nauvis', ['iron-ore', 'tin']],
    ['moon', []],
  ]);
  assert.deepEqual(keepKnownControls({ water: 1, autoplace_controls: { tin: {}, gone: {} } }, schema), {
    water: 1,
    autoplace_controls: { tin: {} },
  });
});
