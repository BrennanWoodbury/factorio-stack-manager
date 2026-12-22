import test from 'node:test';
import assert from 'node:assert/strict';
import { startApi, type Api } from './http.js';

const { ensureBuiltins } = await import('../src/services/builtinTemplates.js');

async function api(t: test.TestContext): Promise<Api> {
  const a = await startApi((ctx) => {
    // Mods never download here; a template's folder just stays as it is.
    ctx.packMods.sync = async () => {};
  });
  t.after(() => a.close());
  return a;
}

test('a new template is made unpublished, edited, and refuses a name already taken', async (t) => {
  const { call } = await api(t);
  const made = await call('POST', '/modpacks', { name: '  Rails  ', description: 'Trains', mods: [{ name: 'rail', enabled: true }] });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.pack.id;
  assert.equal(made.body.pack.name, 'Rails', 'names are trimmed');
  assert.equal(made.body.pack.published, false);
  assert.deepEqual(made.body.mods.map((m: { name: string }) => m.name), ['rail']);

  assert.equal((await call('POST', '/modpacks', { name: 'Rails' })).status, 409);
  assert.equal((await call('POST', '/modpacks', { name: '' })).status, 400);
  assert.equal((await call('POST', '/modpacks', { name: 'x'.repeat(500) })).status, 400);

  const renamed = await call('PATCH', `/modpacks/${id}`, { name: 'Rail World', description: 'More trains' });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  assert.equal(renamed.body.pack.name, 'Rail World');
  const mods = await call('PUT', `/modpacks/${id}/mods`, { mods: [{ name: 'rail', enabled: true }, { name: 'belts', enabled: false, version: '1.2.3' }] });
  assert.equal(mods.status, 200, JSON.stringify(mods.body));
  assert.deepEqual(mods.body.mods.map((m: { name: string; enabled: boolean }) => [m.name, m.enabled]), [['belts', false], ['rail', true]]);

  const list = await call('GET', '/modpacks');
  assert.ok(list.body.modpacks.some((p: { id: string }) => p.id === id));
  assert.equal((await call('GET', '/modpacks/nope0000')).status, 404);
});

test('a live template is only changed through its draft, and the draft can be discarded', async (t) => {
  const { call, ctx } = await api(t);
  const id = (await call('POST', '/modpacks', { name: 'Live' })).body.pack.id;
  ctx.modpacksRepo.update(id, { published: 1 });

  assert.equal((await call('PATCH', `/modpacks/${id}`, { name: 'Changed' })).status, 409);
  assert.equal((await call('PUT', `/modpacks/${id}/mods`, { mods: [] })).status, 409);
  assert.equal((await call('PUT', `/modpacks/${id}/config`, { config: { maxPlayers: 4 } })).status, 409);

  const draft = await call('POST', `/modpacks/${id}/draft`);
  assert.equal(draft.status, 201, JSON.stringify(draft.body));
  const draftId = draft.body.pack.id;
  assert.equal(draft.body.pack.draftOf, id);
  assert.equal((await call('POST', `/modpacks/${id}/draft`)).body.pack.id, draftId, 'opening again resumes the same draft');
  assert.equal((await call('GET', `/modpacks/${id}`)).body.pack.draftId, draftId);

  assert.equal((await call('PATCH', `/modpacks/${draftId}`, { name: 'Changed' })).status, 200);
  const config = await call('PUT', `/modpacks/${draftId}/config`, { config: { maxPlayers: 4 } });
  assert.equal(config.status, 200, JSON.stringify(config.body));
  assert.equal(config.body.config.maxPlayers, 4);
  const changes = await call('GET', `/modpacks/${draftId}/draft/changes`);
  assert.equal(changes.body.changed, true);

  // Nothing to publish without a note.
  assert.equal((await call('POST', `/modpacks/${draftId}/publish`, { note: '  ' })).status, 400);

  assert.equal((await call('DELETE', `/modpacks/${draftId}/draft`)).status, 204);
  assert.equal((await call('GET', `/modpacks/${draftId}`)).status, 404);
  const after = (await call('GET', `/modpacks/${id}`)).body.pack;
  assert.equal(after.name, 'Live', 'the live version never changed');
  assert.equal(after.draftId, null);
});

test('a draft with only a config change publishes without a test, and is recorded in its history', async (t) => {
  const { call, ctx } = await api(t);
  const id = (await call('POST', '/modpacks', { name: 'Settings only' })).body.pack.id;
  ctx.modpacksRepo.update(id, { published: 1 });
  const draftId = (await call('POST', `/modpacks/${id}/draft`)).body.pack.id;
  await call('PUT', `/modpacks/${draftId}/config`, { config: { maxPlayers: 6 } });
  const summary = await call('GET', `/modpacks/${draftId}/draft/changes`);
  assert.equal(summary.body.needsTest, false, JSON.stringify(summary.body));
  const published = await call('POST', `/modpacks/${draftId}/publish`, { note: 'Six players' });
  assert.equal(published.status, 200, JSON.stringify(published.body));
  assert.equal(published.body.id, id);
  const config = await call('GET', `/modpacks/${id}/config`);
  assert.equal(config.body.config.maxPlayers, 6);
  const history = await call('GET', `/modpacks/${id}/history`);
  assert.deepEqual(history.body.events.map((e: { note: string; by: string }) => [e.note, e.by]), [['Six players', 'Admin']]);
});

test('an untouched draft runs the version its live template runs, so only a new version needs a test', async (t) => {
  const { call, ctx } = await api(t);
  const id = (await call('POST', '/modpacks', { name: 'Pinned', factorioTag: 'stable' })).body.pack.id;
  ctx.modpacksRepo.update(id, { published: 1, resolved_tag: '2.1.25' });
  ctx.packMods.learnVersion = async () => {};
  const draftId = (await call('POST', `/modpacks/${id}/draft`)).body.pack.id;
  await call('PATCH', `/modpacks/${draftId}`, { description: 'Just words' });
  assert.equal((await call('GET', `/modpacks/${draftId}`)).body.pack.runsVersion, '2.1.25');
  assert.equal((await call('GET', `/modpacks/${draftId}/draft/changes`)).body.needsTest, false);

  // Another tag drops the exact version, and coming back looks it up again.
  await call('PATCH', `/modpacks/${draftId}`, { factorioTag: 'latest' });
  assert.equal((await call('GET', `/modpacks/${draftId}/draft/changes`)).body.needsTest, true);
  await call('PATCH', `/modpacks/${draftId}`, { factorioTag: 'stable' });
  assert.equal((await call('GET', `/modpacks/${draftId}`)).body.pack.runsVersion, null);
  await call('DELETE', `/modpacks/${draftId}/draft`);

  // With a newer release on hold, the draft is where its mods are fixed, so it runs that release.
  ctx.modpacksRepo.update(id, { held_json: JSON.stringify({ version: '2.1.26', reason: 'x', folder: id }) });
  const fixing = (await call('POST', `/modpacks/${id}/draft`)).body.pack.id;
  assert.equal((await call('GET', `/modpacks/${fixing}`)).body.pack.runsVersion, null);
  assert.equal((await call('GET', `/modpacks/${fixing}/draft/changes`)).body.needsTest, true);
});

test('built-in templates keep their mods and name, can be cloned, and cannot be deleted', async (t) => {
  const { call, ctx } = await api(t);
  ensureBuiltins(ctx.modpacksRepo);
  const list = (await call('GET', '/modpacks')).body.modpacks as { id: string; name: string; builtin: boolean; followsBookmarks: boolean }[];
  const builtins = list.filter((p) => p.builtin).map((p) => p.name).sort();
  assert.deepEqual(builtins, ['Base Game (Experimental)', 'Base Game (Stable)', 'Bookmarked Mods', 'Space Age (Experimental)', 'Space Age (Stable)']);
  const base = list.find((p) => p.name === 'Base Game (Stable)')!;
  assert.equal(list.filter((p) => p.followsBookmarks).length, 1);

  const draftId = (await call('POST', `/modpacks/${base.id}/draft`)).body.pack.id;
  assert.equal((await call('PUT', `/modpacks/${draftId}/mods`, { mods: [{ name: 'rail', enabled: true }] })).status, 409);
  assert.equal((await call('PATCH', `/modpacks/${draftId}`, { name: 'Mine' })).status, 409);
  assert.equal((await call('PUT', `/modpacks/${draftId}/config`, { config: { maxPlayers: 2 } })).status, 200, 'config is fine');
  assert.equal((await call('DELETE', `/modpacks/${base.id}`)).status, 409);

  const clone = await call('POST', `/modpacks/${base.id}/clone`, { name: 'My Base' });
  assert.equal(clone.status, 201, JSON.stringify(clone.body));
  assert.equal(clone.body.pack.builtin, false);
  assert.equal((await call('POST', `/modpacks/${base.id}/clone`, { name: 'My Base' })).status, 409);

  // Reset takes the draft and the config away.
  assert.equal((await call('POST', `/modpacks/${base.id}/reset`)).status, 200);
  assert.equal((await call('GET', `/modpacks/${base.id}`)).body.pack.draftId, null);
  assert.equal((await call('POST', `/modpacks/${clone.body.pack.id}/reset`)).status, 409, 'only a built-in resets');
});

test('a built-in template whose default World Gen Preset was changed counts as customized, and Reset puts Default back', async (t) => {
  const { call, ctx } = await api(t);
  ctx.mapGenTemplates.ensureGlobals();
  ensureBuiltins(ctx.modpacksRepo);
  const base = ((await call('GET', '/modpacks')).body.modpacks as { id: string; name: string }[]).find((p) => p.name === 'Base Game (Stable)')!;
  const presets = (await call('GET', '/mapgen-templates')).body.templates as { id: string; name: string; builtin: boolean }[];
  const builtin = (name: string) => presets.find((p) => p.builtin && p.name === name)!.id;
  const pack = async () => (await call('GET', `/modpacks/${base.id}`)).body.pack;
  assert.equal((await pack()).customDefaultPreset, false, 'a fresh built-in starts with Default');

  // As if a draft choosing Death world had been published.
  ctx.modpacksRepo.update(base.id, { default_preset_id: builtin('Death world') });
  assert.equal((await pack()).customDefaultPreset, true);
  ctx.modpacksRepo.update(base.id, { default_preset_id: builtin('Default') });
  assert.equal((await pack()).customDefaultPreset, false, 'choosing Default itself changes nothing');

  ctx.modpacksRepo.update(base.id, { default_preset_id: builtin('Death world') });
  assert.equal((await call('POST', `/modpacks/${base.id}/draft`)).status, 201);
  assert.equal((await call('POST', `/modpacks/${base.id}/reset`)).status, 200);
  const after = await pack();
  assert.equal(after.defaultPresetId, null);
  assert.equal(after.customDefaultPreset, false);
  assert.equal(after.draftId, null);
});

test('a template exports without player lists or the password and imports as a new one', async (t) => {
  const { call } = await api(t);
  const id = (await call('POST', '/modpacks', { name: 'Shared', mods: [{ name: 'rail', enabled: true, version: '1.0.0' }] })).body.pack.id;
  await call('PUT', `/modpacks/${id}/config`, { config: { maxPlayers: 3, whitelist: ['alice'], settings: { game_password: 'hunter2', auto_pause: false } } });
  const exported = await call('GET', `/modpacks/${id}/export`);
  assert.equal(exported.status, 200);
  const text = JSON.stringify(exported.body);
  assert.ok(!text.includes('hunter2') && !text.includes('alice'), text);
  const imported = await call('POST', '/modpacks/import', { manifest: exported.body });
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  assert.equal(imported.body.pack.name, 'Shared (2)', 'a clashing name gets a number');
  assert.deepEqual(imported.body.mods.map((m: { name: string; version: string }) => [m.name, m.version]), [['rail', '1.0.0']]);
  assert.equal((await call('POST', '/modpacks/import', { manifest: { factorioTag: 'not a tag!!' } })).status, 400);
});

test('an import that lists a mod twice is refused and makes no template', async (t) => {
  const { call } = await api(t);
  const res = await call('POST', '/modpacks/import', {
    manifest: { name: 'Imported', mods: [{ name: 'myMod', enabled: true }, { name: 'myMod', enabled: true }] },
  });
  assert.equal(res.status, 400, JSON.stringify(res.body));
  assert.equal(res.body.error.code, 'VALIDATION');
  assert.match(res.body.error.message, /myMod more than once/);
  const list = await call('GET', '/modpacks');
  assert.ok(!list.body.modpacks.some((p: { name: string }) => p.name.startsWith('Imported')), 'no empty template is left');
});

test('an import with a mod that has no name is refused and makes no template', async (t) => {
  const { call } = await api(t);
  const res = await call('POST', '/modpacks/import', { manifest: { name: 'Nameless', mods: [{ enabled: true }] } });
  assert.equal(res.status, 400, JSON.stringify(res.body));
  const list = await call('GET', '/modpacks');
  assert.ok(!list.body.modpacks.some((p: { name: string }) => p.name.startsWith('Nameless')));
});

test('an import that fails part-way leaves no template behind', async (t) => {
  const { call, ctx } = await api(t);
  ctx.mapGenTemplates.importManifest = () => {
    throw new Error('preset failed');
  };
  const res = await call('POST', '/modpacks/import', {
    manifest: {
      name: 'Halfway',
      mods: [{ name: 'rail', enabled: true }],
      templates: [{ name: 'My Preset', settings: { seed: 1 } }],
    },
  });
  assert.equal(res.status, 500);
  const list = await call('GET', '/modpacks');
  assert.ok(!list.body.modpacks.some((p: { name: string }) => p.name.startsWith('Halfway')), 'the template and its mods are rolled back');
  assert.equal((ctx.db.prepare("SELECT COUNT(*) AS n FROM modpack_mods WHERE name = 'rail'").get() as { n: number }).n, 0);
});

test('a template a server runs on cannot be deleted; an unused one goes with its draft', async (t) => {
  const { call, ctx } = await api(t);
  const id = (await call('POST', '/modpacks', { name: 'Used' })).body.pack.id;
  ctx.modpacksRepo.update(id, { published: 1 });
  ctx.db.exec(`INSERT INTO servers (id, name, subdomain, game_port, rcon_port, rcon_password, lifecycle, applied_modpack_id, modpack_mounted)
    VALUES ('srv00001', 'Factory', 'factory', 1, 2, 'pw', 'active', '${id}', 1)`);
  const refused = await call('DELETE', `/modpacks/${id}`);
  assert.equal(refused.status, 409);
  assert.match(refused.body.error.message, /Factory runs on this template/);

  const other = (await call('POST', '/modpacks', { name: 'Unused' })).body.pack.id;
  ctx.modpacksRepo.update(other, { published: 1 });
  const draftId = (await call('POST', `/modpacks/${other}/draft`)).body.pack.id;
  assert.equal((await call('DELETE', `/modpacks/${other}`)).status, 204);
  assert.equal((await call('GET', `/modpacks/${draftId}`)).status, 404);
});

test('mod updates make a draft only when there are some', async (t) => {
  const { call, ctx } = await api(t);
  const id = (await call('POST', '/modpacks', { name: 'Updates', mods: [{ name: 'rail', enabled: true, version: '1.0.0' }] })).body.pack.id;
  ctx.modpacksRepo.update(id, { published: 1 });
  assert.equal((await call('POST', `/modpacks/${id}/mod-updates/draft`)).status, 400);
  ctx.modpacksRepo.setModUpdates(id, JSON.stringify({ checkedAt: new Date().toISOString(), updates: [{ name: 'rail', from: '1.0.0', to: '1.1.0' }] }));
  const made = await call('POST', `/modpacks/${id}/mod-updates/draft`);
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.deepEqual(made.body.mods.map((m: { name: string; version: string }) => [m.name, m.version]), [['rail', '1.1.0']]);
  assert.equal(made.body.pack.draftOf, id);
  assert.equal((await call('POST', `/modpacks/${id}/mod-updates/draft`)).status, 409, 'one draft at a time');
  const again = await call('POST', `/modpacks/${id}/mod-updates/draft`, { addToOpenDraft: true });
  assert.deepEqual([again.status, again.body.pack.id], [201, made.body.pack.id], 'the open draft, when asked for');
});

test('the bookmarks check answers only on the Bookmarked Mods template, and says why it can\'t run', async (t) => {
  const { call, ctx } = await api(t);
  ensureBuiltins(ctx.modpacksRepo);
  const list = (await call('GET', '/modpacks')).body.modpacks as { id: string; name: string; followsBookmarks: boolean }[];
  const bookmarks = list.find((p) => p.followsBookmarks)!;
  const other = list.find((p) => !p.followsBookmarks)!;
  assert.equal((await call('GET', `/modpacks/${other.id}/bookmarks`)).status, 404);
  assert.equal((await call('POST', `/modpacks/${other.id}/bookmarks/check`)).status, 404);
  assert.deepEqual((await call('GET', `/modpacks/${bookmarks.id}/bookmarks`)).body, { check: null });
  const checked = await call('POST', `/modpacks/${bookmarks.id}/bookmarks/check`);
  assert.equal(checked.status, 200);
  assert.match(checked.body.check.error, /Factorio.com account/);
  // With an account the portal is asked; it can't be reached here, which is also said.
  await call('PUT', '/global/factorio', { username: 'someone', token: 'secret' });
  const offline = await call('POST', `/modpacks/${bookmarks.id}/bookmarks/check`);
  assert.match(offline.body.check.error, /Couldn't reach the Factorio mod portal/);
  assert.equal((await call('GET', `/modpacks/${bookmarks.id}`)).body.pack.draftId, null, 'a failed check makes no draft');

  // Changed bookmarks go into a draft the way mod updates do.
  ctx.modpacksRepo.setBookmarkChanges(bookmarks.id, JSON.stringify({ checkedAt: 'now', added: ['rail'], removed: [] }));
  const draft = await call('POST', `/modpacks/${bookmarks.id}/mod-updates/draft`);
  assert.equal(draft.status, 201);
  assert.ok(draft.body.mods.some((m: { name: string }) => m.name === 'rail'));
});

test('an uploaded mod must be a real mod zip; a good one joins the draft', async (t) => {
  const { call, upload, ctx } = await api(t);
  const AdmZip = (await import('adm-zip')).default;
  const id = (await call('POST', '/modpacks', { name: 'Uploads' })).body.pack.id;
  const junk = await upload(`/modpacks/${id}/mods/upload`, Buffer.from('nope'), 'thing.zip');
  assert.equal(junk.status, 400, JSON.stringify(junk.body));
  const noInfo = new AdmZip();
  noInfo.addFile('mymod_1.0.0/readme.txt', Buffer.from('hi'));
  assert.equal((await upload(`/modpacks/${id}/mods/upload`, noInfo.toBuffer(), 'mymod_1.0.0.zip')).status, 400);
  const badInfo = new AdmZip();
  badInfo.addFile('mymod_1.0.0/info.json', Buffer.from('{ not json'));
  assert.equal((await upload(`/modpacks/${id}/mods/upload`, badInfo.toBuffer(), 'mymod_1.0.0.zip')).status, 400);

  const good = new AdmZip();
  good.addFile('mymod_1.0.0/info.json', Buffer.from(JSON.stringify({ name: 'mymod', version: '1.0.0', factorio_version: '2.0', title: 'Mine' })));
  const ok = await upload(`/modpacks/${id}/mods/upload`, good.toBuffer(), 'mymod_1.0.0.zip');
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.deepEqual(ok.body, { name: 'mymod', version: '1.0.0' });
  const mods = (await call('GET', `/modpacks/${id}`)).body.mods;
  assert.deepEqual(mods.map((m: { name: string; uploaded?: boolean }) => [m.name, !!m.uploaded]), [['mymod', true]]);
  // A live template takes uploads only in its draft.
  ctx.modpacksRepo.update(id, { published: 1 });
  assert.equal((await upload(`/modpacks/${id}/mods/upload`, good.toBuffer(), 'mymod_1.0.0.zip')).status, 409);
});

test('a draft whose mods changed needs a passed test and every mod downloaded before it publishes', async (t) => {
  const { call, ctx } = await api(t);
  const id = (await call('POST', '/modpacks', { name: 'Needs a test' })).body.pack.id;
  ctx.modpacksRepo.update(id, { published: 1 });
  const draftId = (await call('POST', `/modpacks/${id}/draft`)).body.pack.id;
  await call('PUT', `/modpacks/${draftId}/mods`, { mods: [{ name: 'rail', enabled: true }] });
  // Its mod isn't downloaded (downloads are off here).
  const notReady = await call('POST', `/modpacks/${draftId}/publish`, { note: 'Rails' });
  assert.equal(notReady.status, 409, JSON.stringify(notReady.body));
  assert.match(notReady.body.error.message, /downloaded/);
  // Downloaded but untested.
  ctx.packMods.status = async () => ({ ready: true, working: false, done: 1, total: 1, error: null, mods: [], revision: 'r' }) as never;
  ctx.packMods.learnVersion = async () => {};
  assert.equal((await call('GET', `/modpacks/${draftId}/draft/changes`)).body.needsTest, true);
  const untested = await call('POST', `/modpacks/${draftId}/publish`, { note: 'Rails' });
  assert.equal(untested.status, 409, JSON.stringify(untested.body));
  assert.match(untested.body.error.message, /Test the mods first/);
  assert.equal((await call('GET', `/modpacks/${id}`)).body.pack.draftId, draftId, 'the draft is still there');
});

test('a passed mod test survives a new name or description, and a mod or version change clears it', async (t) => {
  const { call, ctx } = await api(t);
  const id = (await call('POST', '/modpacks', { name: 'Tested', mods: [{ name: 'rail', enabled: true }] })).body.pack.id;
  const pass = () => ctx.modpacksRepo.setTest(id, JSON.stringify({ state: 'passed', revision: ctx.packMods.revision(id), problems: [] }));
  pass();
  assert.equal(ctx.draftTests.passed(id), true);

  const words = await call('PATCH', `/modpacks/${id}`, { name: 'Tested well', description: 'Only words', baseGame: 'space_age', factorioTag: 'stable' });
  assert.equal(words.status, 200, JSON.stringify(words.body));
  assert.equal(ctx.draftTests.passed(id), true, 'the same base game and version, sent again, keep the pass');

  await call('PUT', `/modpacks/${id}/mods`, { mods: [{ name: 'rail', enabled: true }, { name: 'belts', enabled: true }] });
  assert.equal(ctx.draftTests.passed(id), false, 'a mod change needs a new test');

  pass();
  await call('PATCH', `/modpacks/${id}`, { factorioTag: 'latest' });
  assert.equal(ctx.draftTests.passed(id), false, 'a new Factorio version needs a new test');
});
