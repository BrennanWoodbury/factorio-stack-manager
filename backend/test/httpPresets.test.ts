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
