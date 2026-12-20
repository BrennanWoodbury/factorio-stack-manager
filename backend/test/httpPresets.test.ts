import test from 'node:test';
import assert from 'node:assert/strict';
import { startApi, type Api } from './http.js';

async function api(t: test.TestContext): Promise<Api> {
  const a = await startApi((ctx) => {
    ctx.packMods.sync = async () => {};
    ctx.packMods.learnVersion = async () => {};
    ctx.mapGenTemplates.ensureGlobals();
  });
  t.after(() => a.close());
  return a;
}

const settings = { seed: 123, autoplace_controls: { 'iron-ore': { frequency: 2, size: 1, richness: 1 } } };

test('a World Gen Preset lives on a template: made in its draft, never on the live version or alone', async (t) => {
  const { call, ctx } = await api(t);
  const builtins = (await call('GET', '/mapgen-templates')).body.templates.filter((p: { builtin: boolean }) => p.builtin);
  assert.ok(builtins.some((p: { name: string }) => p.name === 'Default'), JSON.stringify(builtins.map((p: { name: string }) => p.name)));

  const id = (await call('POST', '/modpacks', { name: 'Ores' })).body.pack.id;
  ctx.modpacksRepo.update(id, { published: 1 });
  assert.equal((await call('POST', '/mapgen-templates', { name: 'Rich', settings, modpackId: id })).status, 409, 'not on the live version');
  assert.equal((await call('POST', '/mapgen-templates', { name: 'Loose', settings })).status, 400, 'not on its own');

  const draftId = (await call('POST', `/modpacks/${id}/draft`)).body.pack.id;
  const made = await call('POST', '/mapgen-templates', { name: 'Rich', description: 'More iron', settings, modpackId: draftId });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal((await call('POST', '/mapgen-templates', { name: 'Rich', settings, modpackId: draftId })).status, 409, 'names are unique in a template');

  const renamed = await call('PATCH', `/mapgen-templates/${made.body.id}`, { name: 'Richer' });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  assert.equal(renamed.body.name, 'Richer');

  // Made default, then deleted: the template goes back to the built-in Default.
  assert.equal((await call('PATCH', `/modpacks/${draftId}`, { defaultPresetId: made.body.id })).status, 200);
  assert.equal((await call('PATCH', `/modpacks/${draftId}`, { defaultPresetId: 'nope0000' })).status, 400);
  assert.equal((await call('DELETE', `/mapgen-templates/${made.body.id}`)).status, 204);
  assert.equal((await call('GET', `/modpacks/${draftId}`)).body.pack.defaultPresetId, null);
});

test('built-in presets are locked; a clone into a live template goes into its draft', async (t) => {
  const { call, ctx } = await api(t);
  const preset = (await call('GET', '/mapgen-templates')).body.templates.find((p: { builtin: boolean }) => p.builtin);
  assert.equal((await call('PATCH', `/mapgen-templates/${preset.id}`, { name: 'Mine' })).status, 409);
  assert.equal((await call('DELETE', `/mapgen-templates/${preset.id}`)).status, 409);

  const id = (await call('POST', '/modpacks', { name: 'Live one' })).body.pack.id;
  ctx.modpacksRepo.update(id, { published: 1 });
  const copy = await call('POST', `/mapgen-templates/${preset.id}/clone`, { name: 'My copy', modpackId: id });
  assert.equal(copy.status, 201, JSON.stringify(copy.body));
  const draftId = (await call('GET', `/modpacks/${id}`)).body.pack.draftId;
  assert.ok(draftId, 'cloning into a live template opened its draft');
  assert.equal(copy.body.modpackId, draftId);
  assert.equal((await call('POST', `/mapgen-templates/${preset.id}/clone`, { name: 'Global copy', modpackId: null })).status, 400);
  assert.equal((await call('POST', `/mapgen-templates/${preset.id}/clone`, { name: 'Nowhere', modpackId: 'missing1' })).status, 404);
});

test('a preset exports and imports into another template, and refuses an import onto a live one', async (t) => {
  const { call, ctx } = await api(t);
  const a = (await call('POST', '/modpacks', { name: 'A' })).body.pack.id;
  const b = (await call('POST', '/modpacks', { name: 'B' })).body.pack.id;
  const made = (await call('POST', '/mapgen-templates', { name: 'Islands', settings, modpackId: a })).body;
  const exported = await call('GET', `/mapgen-templates/${made.id}/export`);
  assert.equal(exported.status, 200);
  assert.equal(exported.body.name, 'Islands');
  const imported = await call('POST', '/mapgen-templates/import', { manifest: exported.body, modpackId: b });
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  assert.equal(imported.body.modpackId, b);
  ctx.modpacksRepo.update(b, { published: 1 });
  assert.equal((await call('POST', '/mapgen-templates/import', { manifest: exported.body, modpackId: b })).status, 409);
  assert.equal((await call('GET', '/mapgen-templates/missing1')).status, 404);
});

test('a built-in preset with a locked seed survives a template export and import', async (t) => {
  const { call } = await api(t);
  const own = async (id: string) =>
    (await call('GET', `/modpacks/${id}`)).body.templates.filter((p: { builtin: boolean }) => !p.builtin);
  const builtin = (await call('GET', '/mapgen-templates')).body.templates.find((p: { name: string; builtin: boolean }) => p.builtin && p.name === 'Default');
  const def = (await call('GET', `/mapgen-templates/${builtin.id}/export`)).body;
  const locked = { ...def, settings: { ...def.settings, seed: 12345678 }, seedLocked: true };

  const id = (await call('POST', '/modpacks', { name: 'Seeded' })).body.pack.id;
  assert.equal((await call('POST', '/mapgen-templates/import', { manifest: locked, modpackId: id })).status, 201, 'the single-preset import keeps it');
  assert.equal((await own(id)).length, 1);

  const file = (await call('GET', `/modpacks/${id}/export`)).body;
  assert.equal(file.templates.length, 1);
  assert.equal(file.templates[0].seedLocked, true);
  const imported = await call('POST', '/modpacks/import', { manifest: file });
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const presets = await own(imported.body.pack.id);
  assert.equal(presets.length, 1, JSON.stringify(presets));
  assert.equal(presets[0].name, 'Default');
  assert.equal(presets[0].seedLocked, true);
  assert.equal(presets[0].settings.seed, 12345678);
});

test('unchanged built-in presets in a template file are skipped; changed ones are kept', async (t) => {
  const { call } = await api(t);
  const all = (await call('GET', '/mapgen-templates')).body.templates;
  const exported = async (name: string) =>
    (await call('GET', `/mapgen-templates/${all.find((p: { name: string; builtin: boolean }) => p.builtin && p.name === name).id}/export`)).body;
  const def = await exported('Default');
  const marathon = await exported('Marathon');
  // Files from before map settings have no such field.
  const olderDefault = { name: def.name, description: def.description, settings: def.settings };
  const templates = [
    def,
    olderDefault,
    marathon,
    { ...marathon, mapSettings: { enemy_expansion: { enabled: false } } },
  ];
  const imported = await call('POST', '/modpacks/import', { manifest: { name: 'Presets', mods: [], templates } });
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const own = (await call('GET', `/modpacks/${imported.body.pack.id}`)).body.templates.filter((p: { builtin: boolean }) => !p.builtin);
  assert.deepEqual(own.map((p: { name: string }) => p.name), ['Marathon'], 'only the changed Marathon is the template\'s own');
});

test('a template\'s default World Gen Preset survives export and import, by name', async (t) => {
  const { call } = await api(t);
  const deathWorld = (await call('GET', '/mapgen-templates')).body.templates.find((p: { name: string; builtin: boolean }) => p.builtin && p.name === 'Death world');
  assert.ok(deathWorld, 'there is a built-in Death world');
  const roundTrip = async (packId: string) => {
    const file = (await call('GET', `/modpacks/${packId}/export`)).body;
    const imported = await call('POST', '/modpacks/import', { manifest: file });
    assert.equal(imported.status, 201, JSON.stringify(imported.body));
    const got = (await call('GET', `/modpacks/${imported.body.pack.id}`)).body;
    return { file, got, preset: got.templates.find((p: { id: string }) => p.id === got.pack.defaultPresetId) };
  };

  // The template's own preset.
  const a = (await call('POST', '/modpacks', { name: 'Own default' })).body.pack.id;
  const islands = (await call('POST', '/mapgen-templates', { name: 'Islands', settings, modpackId: a })).body;
  assert.equal((await call('PATCH', `/modpacks/${a}`, { defaultPresetId: islands.id })).status, 200);
  const own = await roundTrip(a);
  assert.deepEqual(own.file.defaultPreset, { name: 'Islands', builtin: false });
  assert.equal(own.preset?.name, 'Islands');
  assert.equal(own.preset?.builtin, false);
  assert.notEqual(own.preset?.id, islands.id, 'the new template\'s own copy, not the old one');

  // A built-in other than Default.
  const b = (await call('POST', '/modpacks', { name: 'Built-in default' })).body.pack.id;
  assert.equal((await call('PATCH', `/modpacks/${b}`, { defaultPresetId: deathWorld.id })).status, 200);
  const builtin = await roundTrip(b);
  assert.deepEqual(builtin.file.defaultPreset, { name: 'Death world', builtin: true });
  assert.equal(builtin.got.pack.defaultPresetId, deathWorld.id);
});

test('a template file without a default preset, or naming one that isn\'t there, imports with the built-in Default', async (t) => {
  const { call } = await api(t);
  const older = await call('POST', '/modpacks/import', { manifest: { name: 'Older', mods: [], templates: [{ name: 'Islands', settings }] } });
  assert.equal(older.status, 201, JSON.stringify(older.body));
  assert.equal(older.body.pack.defaultPresetId, null);
  const unknown = await call('POST', '/modpacks/import', {
    manifest: { name: 'Unknown', mods: [], defaultPreset: { name: 'Nowhere', builtin: false } },
  });
  assert.equal(unknown.status, 201, JSON.stringify(unknown.body));
  assert.equal(unknown.body.pack.defaultPresetId, null);
});

test('choosing a template\'s own preset named like a built-in as default is a change that publishes; an untouched draft has nothing to publish', async (t) => {
  const { call, ctx } = await api(t);
  const deathWorld = (await call('GET', '/mapgen-templates')).body.templates.find((p: { name: string; builtin: boolean }) => p.builtin && p.name === 'Death world');
  const id = (await call('POST', '/modpacks', { name: 'Wet death' })).body.pack.id;
  const own = await call('POST', '/mapgen-templates', { name: 'Death world', settings, modpackId: id });
  assert.equal(own.status, 201, JSON.stringify(own.body));
  assert.equal((await call('PATCH', `/modpacks/${id}`, { defaultPresetId: deathWorld.id })).status, 200);
  ctx.modpacksRepo.update(id, { published: 1 });

  const untouched = (await call('POST', `/modpacks/${id}/draft`)).body.pack.id;
  assert.equal((await call('GET', `/modpacks/${untouched}/draft/changes`)).body.changed, false, 'the built-in stays the default');
  const copy = (await call('GET', `/modpacks/${untouched}`)).body.templates.find((p: { name: string; builtin: boolean }) => !p.builtin && p.name === 'Death world');
  assert.equal((await call('PATCH', `/modpacks/${untouched}`, { defaultPresetId: copy.id })).status, 200);
  const summary = await call('GET', `/modpacks/${untouched}/draft/changes`);
  assert.equal(summary.body.changed, true, JSON.stringify(summary.body));
  assert.deepEqual(
    ctx.drafts.changes(untouched).map((c) => [c.what, c.from, c.to]),
    [['Default World Gen Preset', 'Death world (built-in)', 'Death world (this template\'s own)']],
  );
  assert.equal((await call('POST', `/modpacks/${untouched}/publish`, { note: 'Own death world' })).status, 200);
  const live = (await call('GET', `/modpacks/${id}`)).body;
  assert.equal(live.pack.defaultPresetId, own.body.id, 'the template\'s own preset is the default now');

  // A fresh draft keeps the own preset as default: nothing changed.
  const again = (await call('POST', `/modpacks/${id}/draft`)).body.pack.id;
  assert.equal((await call('GET', `/modpacks/${again}/draft/changes`)).body.changed, false);
});
