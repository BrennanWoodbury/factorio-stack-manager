import test from 'node:test';
import assert from 'node:assert/strict';
import { startApi, type Ctx } from './http.js';

const { ensureBuiltins } = await import('../src/services/builtinTemplates.js');
const { defaultTemplateId, seedDefaultTemplate } = await import('../src/services/globalDefaults.js');
const { kvGet } = await import('../src/db/index.js');

/** What FSM does with templates each time it starts. */
function start(ctx: Ctx): void {
  ensureBuiltins(ctx.modpacksRepo, ctx.mapGenTemplates, ctx.drafts);
  seedDefaultTemplate(ctx.db);
}

test('a new install defaults to Space Age (Stable), whatever it is called', async (t) => {
  const api = await startApi(start);
  t.after(() => api.close());
  const { call, ctx } = api;
  const spaceAge = ctx.modpacksRepo.getBuiltin('space-age-stable')!.id;
  assert.equal(kvGet(ctx.db, 'default_modpack_id'), spaceAge, 'it is stored');
  const { defaults } = (await call('GET', '/global/defaults')).body;
  assert.deepEqual([defaults.modpackId, defaults.modpackName], [spaceAge, 'Space Age (Stable)']);
  ctx.modpacksRepo.update(spaceAge, { name: 'Weltraumzeitalter' });
  assert.equal(defaultTemplateId(ctx.db), spaceAge);
});

test('a chosen default is kept across a restart, and Space Age (Stable) takes over once it is unpublished, deleted or cleared', async (t) => {
  const api = await startApi((c) => { c.packMods.sync = async () => {}; start(c); });
  t.after(() => api.close());
  const { call, ctx } = api;
  const spaceAge = ctx.modpacksRepo.getBuiltin('space-age-stable')!.id;
  const current = async () => (await call('GET', '/global/defaults')).body.defaults.modpackId;
  const id = (await call('POST', '/modpacks', { name: 'Mine' })).body.pack.id;
  ctx.modpacksRepo.update(id, { published: 1 });
  await call('PUT', '/global/defaults', { modpackId: id });
  start(ctx);
  assert.equal(await current(), id);

  ctx.modpacksRepo.update(id, { published: 0 });
  assert.equal(await current(), spaceAge, 'unpublished');
  ctx.modpacksRepo.update(id, { published: 1 });
  assert.equal(await current(), id);
  assert.equal((await call('DELETE', `/modpacks/${id}`)).status, 204);
  assert.equal(await current(), spaceAge, 'deleted');
  assert.equal((await call('PUT', '/global/defaults', { modpackId: null })).body.defaults.modpackId, spaceAge, 'cleared');
});

test('the default template must be a published one, and one deleted since is no default', async (t) => {
  const api = await startApi((c) => { c.packMods.sync = async () => {}; });
  t.after(() => api.close());
  const { call, ctx } = api;
  const id = (await call('POST', '/modpacks', { name: 'Default one' })).body.pack.id;
  assert.equal((await call('PUT', '/global/defaults', { modpackId: id })).status, 400, 'not published yet');
  assert.equal((await call('PUT', '/global/defaults', { modpackId: 'missing1' })).status, 400);
  ctx.modpacksRepo.update(id, { published: 1 });
  const draftId = (await call('POST', `/modpacks/${id}/draft`)).body.pack.id;
  assert.equal((await call('PUT', '/global/defaults', { modpackId: draftId })).status, 400, 'a draft is not a template to start from');
  const set = await call('PUT', '/global/defaults', { modpackId: id });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(set.body.defaults.modpackId, id);
  assert.equal(set.body.defaults.modpackName, 'Default one');
  assert.equal((await call('PUT', '/global/defaults', { modpackId: null })).body.defaults.modpackId, null);
  await call('PUT', '/global/defaults', { modpackId: id });
  assert.equal((await call('DELETE', `/modpacks/${id}`)).status, 204);
  assert.equal((await call('GET', '/global/defaults')).body.defaults.modpackId, null);
});

test('global defaults and advanced settings refuse bad values and keep the rest', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  const { call } = api;
  assert.equal((await call('PUT', '/global/defaults', { maxPlayers: -1 })).status, 400);
  assert.equal((await call('PUT', '/global/defaults', { maxPlayers: 'many' })).status, 400);
  const ok = await call('PUT', '/global/defaults', { maxPlayers: 12, autoRestart: true });
  assert.equal(ok.body.defaults.maxPlayers, 12);
  assert.equal(ok.body.defaults.autoRestart, true);

  const before = (await call('GET', '/global/advanced')).body.settings;
  assert.equal((await call('PUT', '/global/advanced', { bookmarksSchedule: 'sometimes' })).status, 400);
  assert.equal((await call('PUT', '/global/advanced', { nonsense: 1 })).status, 400);
  assert.equal((await call('PUT', '/global/advanced', { restartCountdownMinutes: 0 })).status, 400);
  assert.deepEqual((await call('GET', '/global/advanced')).body.settings, before, 'a refused save changes nothing');
  const saved = await call('PUT', '/global/advanced', { bookmarksSchedule: '0 3 * * *', previewsAtOnce: 2 });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.settings.bookmarksSchedule, '0 3 * * *');
  assert.equal(saved.body.scheduleDefaults.bookmarksSchedule, '15 * * * *');
});

test('global player lists take valid names only, and the account never shows its token', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  const { call } = api;
  assert.equal((await call('PUT', '/global/whitelist', { whitelist: ['alice', 'bob'] })).status, 200);
  assert.deepEqual((await call('GET', '/global/whitelist')).body.whitelist, ['alice', 'bob']);
  // Blanks, spaces around names and repeats (in any case) are dropped.
  const cleaned = await call('PUT', '/global/whitelist', { whitelist: [' alice ', '', 'ALICE', 'dave'] });
  assert.deepEqual(cleaned.body.whitelist, ['alice', 'dave']);
  assert.equal((await call('PUT', '/global/adminlist', { adminlist: 'alice' })).status, 400);
  assert.equal((await call('PUT', '/global/adminlist', { adminlist: ['carol'] })).status, 200);

  const saved = await call('PUT', '/global/factorio', { username: ' someone ', token: ' secret-token ' });
  assert.deepEqual(saved.body.factorio, { username: 'someone', hasToken: true, configured: true });
  assert.ok(!JSON.stringify((await call('GET', '/global/factorio')).body).includes('secret-token'));
  const test1 = await call('POST', '/global/factorio/test', { username: '' });
  assert.deepEqual(test1.body, { ok: false, error: 'Enter a Factorio.com username.' });
  // The portal is out of reach here; the answer still says so plainly, without the token.
  const test2 = await call('POST', '/global/factorio/test', { username: 'someone' });
  assert.equal(test2.body.ok, false);
  assert.ok(!JSON.stringify(test2.body).includes('secret-token'));
});

test('DNS settings keep the token to themselves and refuse a broken DDNS schedule', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  const { call } = api;
  const dns = await call('GET', '/global/dns');
  assert.equal(dns.status, 200);
  assert.equal(dns.body.dns.configured, false, JSON.stringify(dns.body.dns));
  const bad = await call('PUT', '/global/dns', { ddnsSchedule: 'often' });
  assert.equal(bad.status, 400, JSON.stringify(bad.body));
  const saved = await call('PUT', '/global/dns', { baseDomain: 'example.com', cloudflareToken: 'cf-secret', ddnsSchedule: '*/10 * * * *' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.ok(!JSON.stringify(saved.body).includes('cf-secret'));
  assert.equal(saved.body.dns.ddnsSchedule, '*/10 * * * *');
  assert.equal((await call('PUT', '/global/dns', { ipCheckUrl: 'not a url' })).status, 400);
});

test('game settings check the fields FSM knows, and let any other server-settings.json field through', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  const { call } = api;
  const bad = await call('PUT', '/global/advanced-settings', { settings: { autosave_interval: 'often' } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error.message, /autosave_interval/);
  assert.equal((await call('PATCH', '/global/advanced-settings', { settings: { visibility: { public: 'yes' } }, fields: ['visibility'] })).status, 400);
  assert.equal((await call('PATCH', '/global/advanced-settings', { settings: { allow_commands: 'sometimes' }, fields: ['allow_commands'] })).status, 400);
  const ok = await call('PATCH', '/global/advanced-settings', {
    settings: { visibility: { lan: false }, max_upload_in_kilobytes_per_second: 500, autosave_interval: 0 },
    fields: ['visibility', 'max_upload_in_kilobytes_per_second', 'autosave_interval'],
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.settings.max_upload_in_kilobytes_per_second, 500);
  // Only the fields being saved are checked, so an odd value saved before doesn't block the rest.
  assert.equal((await call('PATCH', '/global/advanced-settings', { settings: { autosave_interval: 'x', auto_pause: true }, fields: ['auto_pause'] })).status, 200);
});

test('saving some game settings keeps the others, and one named without a value goes back to its default', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  const { call } = api;
  const first = await call('PATCH', '/global/advanced-settings', { settings: { game_password: 'secret', autosave_interval: 23 }, fields: ['game_password', 'autosave_interval'] });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  // Another tab, loaded before that save, changes only Auto-pause.
  const second = await call('PATCH', '/global/advanced-settings', { settings: { autosave_interval: 10, auto_pause: false }, fields: ['auto_pause'] });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.settings.game_password, 'secret');
  assert.equal(second.body.settings.autosave_interval, 23);
  assert.equal(second.body.settings.auto_pause, false);
  const reset = await call('PATCH', '/global/advanced-settings', { settings: {}, fields: ['autosave_interval'] });
  assert.notEqual(reset.body.settings.autosave_interval, 23);
  assert.equal(reset.body.settings.game_password, 'secret');
});

test('date and time display is a global setting, checked, with defaults until set', async (t) => {
  const a = await startApi();
  t.after(() => a.close());
  assert.deepEqual((await a.call('GET', '/global/display')).body.prefs, { clock: 'auto', date: 'auto', relative: true, language: 'auto' });
  const set = await a.call('PUT', '/global/display', { clock: '24', date: 'iso', relative: true });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.deepEqual((await a.call('GET', '/global/display')).body.prefs, { clock: '24', date: 'iso', relative: true, language: 'auto' }, 'a client that sends no language keeps Browser default');
  assert.equal((await a.call('PUT', '/global/display', { clock: '25', date: 'iso', relative: true })).status, 400);
});

test('Clean up removes unused images and the empty volumes left behind, and says how many of each', async (t) => {
  const api = await startApi((ctx) => {
    const d = ctx.docker;
    d.factorioImages = async () => [{ id: 'old', tags: ['factoriotools/factorio:2.0.1'], size: 400, version: '2.0.1' }];
    d.imagesInContainers = async () => new Set();
    d.otherInstallHere = async () => false;
    d.imagesInOwnContainers = async () => new Set();
    d.removeImage = async () => {};
    d.unusedVolumes = async () => [
      { name: 'empty', anonymous: true, size: 0, inUse: false },
      { name: 'someones-data', anonymous: false, size: 0, inUse: false },
    ];
    d.removeVolume = async () => {};
    d.anonymousUnusedVolumeCount = async () => 2;
  });
  t.after(() => api.close());
  const listed = await api.call('GET', '/global/images');
  assert.equal(listed.body.leftoverVolumes, 2, 'the page shows how many leftover volumes there are');
  assert.deepEqual(listed.body.unused.map((i: { id: string }) => i.id), ['old']);
  const { status, body } = await api.call('POST', '/global/images/clean-up');
  assert.equal(status, 200);
  assert.deepEqual(body, { removed: 1, freedBytes: 400, failed: [], volumesRemoved: 1 });
});
