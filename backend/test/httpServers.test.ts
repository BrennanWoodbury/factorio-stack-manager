import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startApi, type Api } from './http.js';

const { ensureBuiltins } = await import('../src/services/builtinTemplates.js');

/** The API with Docker answering "nothing is running", and a published template to use. */
async function api(t: test.TestContext): Promise<Api & { template: string }> {
  const a = await startApi((ctx) => {
    ctx.packMods.sync = async () => {};
    ctx.packMods.ensure = async () => {};
    ctx.packMods.learnVersion = async () => {};
    ctx.docker.hostPortsInUse = async () => new Set<number>();
    ctx.docker.status = async () => ({ exists: false, running: false }) as never;
  });
  t.after(() => a.close());
  const template = (await a.call('POST', '/modpacks', { name: 'Plain' })).body.pack.id;
  a.ctx.modpacksRepo.update(template, { published: 1 });
  return { ...a, template };
}

async function newServer(a: Api & { template: string }, name: string, subdomain?: string): Promise<string> {
  const draft = await a.call('POST', '/servers/draft', { source: 'generate', name, subdomain });
  assert.equal(draft.status, 201, JSON.stringify(draft.body));
  const id = draft.body.draft.id;
  const picked = await a.call('PUT', `/servers/draft/${id}/template`, { templateId: a.template });
  assert.equal(picked.status, 200, JSON.stringify(picked.body));
  const made = await a.call('POST', `/servers/draft/${id}/finalize`, {});
  assert.equal(made.status, 201, JSON.stringify(made.body));
  return made.body.server.id;
}

test('a new server goes from draft to server, with ports, its template and a History entry', async (t) => {
  const a = await api(t);
  const draft = await a.call('POST', '/servers/draft', { source: 'generate', name: 'Nauvis' });
  const id = draft.body.draft.id;
  assert.deepEqual((await a.call('GET', '/servers')).body.servers, [], 'a draft is not a server yet');
  assert.equal((await a.call('GET', '/servers/draft')).body.drafts.length, 1);
  assert.equal((await a.call('POST', `/servers/draft/${id}/finalize`, {})).status, 400, 'it needs a template first');
  assert.equal((await a.call('PUT', `/servers/draft/${id}/template`, { templateId: 'missing1' })).status, 400);
  await a.call('PUT', `/servers/draft/${id}/template`, { templateId: a.template });
  const made = await a.call('POST', `/servers/draft/${id}/finalize`, {});
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const server = made.body.server;
  assert.equal(server.name, 'Nauvis');
  assert.equal(server.templateName, 'Plain');
  assert.ok(server.gamePort > 0 && server.rconPort > 0);
  assert.equal((await a.call('GET', '/servers/draft')).body.drafts.length, 0);
  const events = (await a.call('GET', `/servers/${id}/events`)).body.events;
  assert.equal(events[0].message, 'Server created.');
  assert.equal(events[0].by, 'Admin');
});

test('a map string that was never decoded can\'t make a server from the settings left before it', async (t) => {
  const a = await api(t);
  const id = (await a.call('POST', '/servers/draft', { source: 'generate', name: 'Strung' })).body.draft.id;
  await a.call('PUT', `/servers/draft/${id}/template`, { templateId: a.template });
  await a.call('PATCH', `/servers/draft/${id}`, { mapGen: { seed: 1 } });
  await a.call('PATCH', `/servers/draft/${id}`, { source: 'import', exchangeString: 'junk' });
  const refused = await a.call('POST', `/servers/draft/${id}/finalize`, {});
  assert.equal(refused.status, 400, JSON.stringify(refused.body));
  assert.match(refused.body.error.message, /Decode the map string/);
  await a.call('PATCH', `/servers/draft/${id}`, { exchangeString: '>>>abc<<<', decodedString: '>>>abc<<<', mapGen: { seed: 2 } });
  assert.equal((await a.call('POST', `/servers/draft/${id}/finalize`, {})).status, 201, 'once decoded it can');
});

test('a server still being set up can\'t be started', async (t) => {
  const a = await api(t);
  const id = (await a.call('POST', '/servers/draft', { source: 'generate', name: 'Not yet' })).body.draft.id;
  const r = await a.call('POST', `/servers/${id}/start`);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.match(r.body.error.message, /still being set up/);
});

test('a discarded draft frees its ports and leaves nothing behind', async (t) => {
  const a = await api(t);
  const id = (await a.call('POST', '/servers/draft', { source: 'generate', name: 'Gone' })).body.draft.id;
  assert.equal((await a.call('DELETE', `/servers/draft/${id}`)).status, 204);
  assert.equal((await a.call('GET', `/servers/draft/${id}`)).status, 404);
  assert.equal(a.ctx.db.prepare<{ n: number }>('SELECT COUNT(*) AS n FROM port_allocations').get()!.n, 0);
});

test('discarding a brought save deletes the template made from it, unless a server uses it by now', async (t) => {
  const a = await api(t);
  const bring = async (name: string) => {
    const id = (await a.call('POST', '/servers/draft', { source: 'import', name })).body.draft.id;
    const made = (await a.call('POST', '/modpacks', { name: `${name} template` })).body.pack.id;
    a.ctx.modpacksRepo.update(made, { published: 1 });
    await a.ctx.manager.updateDraft(id, { importTemplateId: made });
    return { id, made };
  };

  const alone = await bring('Brought');
  const listed = (await a.call('GET', '/servers/draft')).body.drafts.find((d: { id: string }) => d.id === alone.id);
  assert.equal(listed.importTemplateId, alone.made, 'the list says a template goes with it');
  assert.equal((await a.call('DELETE', `/servers/draft/${alone.id}`)).status, 204);
  assert.equal((await a.call('GET', `/modpacks/${alone.made}`)).status, 404);

  const shared = await bring('Shared');
  const other = (await a.call('POST', '/servers/draft', { source: 'generate', name: 'Other' })).body.draft.id;
  await a.call('PUT', `/servers/draft/${other}/template`, { templateId: shared.made });
  await a.call('POST', `/servers/draft/${other}/finalize`, {});
  assert.equal((await a.call('DELETE', `/servers/draft/${shared.id}`)).status, 204);
  assert.equal((await a.call('GET', `/modpacks/${shared.made}`)).status, 200, 'a server uses it, so it stays');
});

test('bringing a different save starts the import over: the first save\'s template goes and a new one is made', async (t) => {
  const { saveZip } = await import('./saveFixture.js');
  const a = await api(t);
  a.ctx.packMods.status = async () => ({ mods: [] }) as never;
  const id = (await a.call('POST', '/servers/draft', { source: 'save', name: 'Brought' })).body.draft.id;
  const state = async () => (await a.call('GET', `/servers/draft/${id}`)).body.state;
  const imported = async (name: string) => {
    const res = await a.call('POST', `/servers/draft/${id}/import`, { name });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    for (let i = 0; i < 100 && !(await state()).importDone; i++) await new Promise((r) => setTimeout(r, 20));
    return res.body.templateId as string;
  };

  assert.equal((await a.upload(`/servers/draft/${id}/save`, saveZip([{ name: 'base', version: '2.0.77' }]), 'base.zip')).status, 201);
  const first = await imported('Base');
  assert.equal((await state()).templateId, first);

  const spaceAge = saveZip([{ name: 'base', version: '2.0.77' }, { name: 'space-age', version: '2.0.77' }, { name: 'quality', version: '2.0.77' }]);
  assert.equal((await a.upload(`/servers/draft/${id}/save`, spaceAge, 'space.zip')).status, 201);
  const after = await state();
  for (const k of ['importTemplateId', 'importDone', 'importMissing', 'importError', 'templateId']) assert.equal(after[k], undefined, k);
  assert.equal(a.ctx.manager.getDraft(id).applied_modpack_id, null, 'the draft has no template until the new one is made');
  assert.equal((await a.call('GET', `/modpacks/${first}`)).status, 404, 'the template made from the first save is deleted');

  const second = await imported('Space');
  assert.notEqual(second, first);
  assert.equal((await state()).templateId, second);
  assert.equal(a.ctx.manager.getDraft(id).applied_modpack_id, second);
});

test('a server is renamed, its settings saved and reset, and each change is in its History', async (t) => {
  const a = await api(t);
  const id = await newServer(a, 'Vulcanus');
  const renamed = await a.call('PATCH', `/servers/${id}`, { name: 'Vulcanus 2', description: 'Hot', maxPlayers: 4 });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  assert.equal(renamed.body.server.name, 'Vulcanus 2');
  assert.equal((await a.call('PATCH', `/servers/${id}`, { name: '' })).status, 400);
  assert.equal((await a.call('PATCH', `/servers/${id}`, { saveName: 'other' })).status, 400);

  const saved = await a.call('PATCH', `/servers/${id}/settings`, { settings: { autosave_interval: 15, auto_pause: false }, fields: ['autosave_interval', 'auto_pause'] });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const settings = (await a.call('GET', `/servers/${id}/settings`)).body;
  assert.equal(settings.settings.autosave_interval, 15);
  assert.deepEqual([...settings.overridden].sort(), ['auto_pause', 'autosave_interval']);
  // A field named with no value goes back to inheriting.
  assert.equal((await a.call('PATCH', `/servers/${id}/settings`, { settings: {}, fields: ['auto_pause'] })).status, 200);
  assert.deepEqual((await a.call('GET', `/servers/${id}/settings`)).body.overridden, ['autosave_interval']);
  // FSM's own settings reset one at a time.
  assert.equal((await a.call('GET', `/servers/${id}`)).body.server.overrides.maxPlayers, true);
  const reset = await a.call('POST', `/servers/${id}/settings/reset`, { setting: 'maxPlayers' });
  assert.equal(reset.status, 200, JSON.stringify(reset.body));
  assert.equal(reset.body.server.overrides.maxPlayers, false);
  assert.equal((await a.call('POST', `/servers/${id}/settings/reset`, { setting: 'nonsense' })).status, 400);

  assert.equal((await a.call('PUT', `/servers/${id}/whitelist`, { whitelist: ['alice', ' alice '] })).status, 200);
  assert.deepEqual((await a.call('GET', `/servers/${id}/whitelist`)).body.whitelist, ['alice']);
  const messages = (await a.call('GET', `/servers/${id}/events`)).body.events.map((e: { message: string }) => e.message);
  assert.ok(messages.includes('Changed the whitelist (1 player).'), JSON.stringify(messages));
});

test('two servers cannot share a subdomain', async (t) => {
  const a = await api(t);
  await newServer(a, 'One', 'factory');
  const id = (await a.call('POST', '/servers/draft', { source: 'generate', name: 'Two', subdomain: 'factory' })).body.draft.id;
  await a.call('PUT', `/servers/draft/${id}/template`, { templateId: a.template });
  const clash = await a.call('POST', `/servers/draft/${id}/finalize`, {});
  assert.equal(clash.status, 409, JSON.stringify(clash.body));
  assert.equal((await a.call('GET', `/servers/draft/${id}`)).status, 200, 'the draft is still there to fix');
});

test('a server whose container Docker can\'t remove is not deleted', async (t) => {
  const a = await api(t);
  const id = await newServer(a, 'Stuck');
  // Docker is out of reach: the container may still be running on its ports.
  const refused = await a.call('DELETE', `/servers/${id}`);
  assert.notEqual(refused.status, 204, 'not deleted');
  assert.equal((await a.call('GET', `/servers/${id}`)).status, 200, 'still there');
  assert.ok(a.ctx.db.prepare<{ n: number }>('SELECT COUNT(*) AS n FROM port_allocations WHERE server_id = ?').get(id)!.n > 0, 'its ports stay taken');

  a.ctx.docker.remove = async () => {};
  assert.equal((await a.call('DELETE', `/servers/${id}`)).status, 204);
  assert.equal((await a.call('GET', `/servers/${id}`)).status, 404);
});

test('saves are uploaded, listed, downloaded and deleted; other files and odd names are refused', async (t) => {
  const { saveZip } = await import('./saveFixture.js');
  const a = await api(t);
  const id = await newServer(a, 'Saves');
  const world = saveZip([{ name: 'base', version: '2.0.77' }]);

  const up = await a.upload(`/servers/${id}/saves`, world, 'my world.zip');
  assert.equal(up.status, 201, JSON.stringify(up.body));
  const names = (await a.call('GET', `/servers/${id}/saves`)).body.saves.map((s: { name: string }) => s.name);
  assert.ok(names.length === 1, JSON.stringify(names));
  const name = names[0];
  const down = await a.download(`/servers/${id}/saves/${encodeURIComponent(name)}/download`);
  assert.equal(down.status, 200);
  assert.ok(down.bytes.equals(world), 'the same bytes come back');

  const text = await a.upload(`/servers/${id}/saves`, Buffer.from('not a save'), 'notes.zip');
  assert.equal(text.status, 400, JSON.stringify(text.body));
  assert.match(text.body.error.message, /isn't a Factorio save/);
  const emptyZip = (await import('adm-zip')).default;
  const zip = new emptyZip();
  zip.addFile('readme.txt', Buffer.from('hi'));
  assert.equal((await a.upload(`/servers/${id}/saves`, zip.toBuffer(), 'other.zip')).status, 400);

  // A name can't climb out of the server's folder.
  const sneaky = await a.upload(`/servers/${id}/saves`, world, '../../escape.zip');
  assert.equal(sneaky.status, 201);
  const fs = await import('node:fs');
  const path = await import('node:path');
  assert.ok(!fs.existsSync(path.join(process.env.DATA_DIR!, 'escape.zip')));
  assert.notEqual((await a.download(`/servers/${id}/saves/..%2F..%2Fmanager.db/download`)).status, 200);

  assert.equal((await a.call('DELETE', `/servers/${id}/saves/${encodeURIComponent(name)}`)).status, 204);
  const after = (await a.call('GET', `/servers/${id}/saves`)).body.saves.map((s: { name: string }) => s.name);
  assert.ok(!after.includes(name), JSON.stringify(after));
});

test('a timeline is exported as one zip and imported beside the others; anything else is refused', async (t) => {
  const { saveZip } = await import('./saveFixture.js');
  const a = await api(t);
  const id = await newServer(a, 'Timelines');
  const world = saveZip([{ name: 'base', version: '2.0.77' }]);
  assert.equal((await a.upload(`/servers/${id}/saves`, world, 'friends.zip')).status, 201);
  const view = (await a.call('GET', `/servers/${id}/restore-points`)).body;
  const tree = view.trees.find((x: { name: string }) => x.name === 'friends').id;

  const down = await a.download(`/servers/${id}/trees/${tree}/export`);
  assert.equal(down.status, 200);
  assert.match(down.headers.get('content-disposition') ?? '', /friends\.fsm-timeline\.zip/);
  const up = await a.upload(`/servers/${id}/trees/import`, down.bytes, 'friends.fsm-timeline.zip');
  assert.equal(up.status, 201, JSON.stringify(up.body));
  const copy = up.body.view.trees.find((x: { id: number }) => x.id === up.body.tree);
  assert.deepEqual({ name: copy.name, origin: copy.origin }, { name: 'friends', origin: 'imported' });
  assert.ok(up.body.view.points.some((p: { name: string; tree: number }) => p.name === 'friends-2' && p.tree === up.body.tree));

  const junk = await a.upload(`/servers/${id}/trees/import`, world, 'a-save.zip');
  assert.equal(junk.status, 400);
  assert.match(junk.body.error.message, /isn't a timeline export/);
  assert.equal((await a.download(`/servers/${id}/trees/9999/export`)).status, 404);
  const fs = await import('node:fs');
  const path = await import('node:path');
  const uploads = path.join(process.env.DATA_DIR!, 'tmp', 'uploads');
  assert.deepEqual(fs.existsSync(uploads) ? fs.readdirSync(uploads) : [], [], 'uploaded exports are removed afterwards');
});

test('a new server\'s save upload is checked the same way', async (t) => {
  const { saveZip } = await import('./saveFixture.js');
  const a = await api(t);
  const id = (await a.call('POST', '/servers/draft', { source: 'save', name: 'From a save' })).body.draft.id;
  assert.equal((await a.upload(`/servers/draft/${id}/save`, Buffer.from('nope'), 'x.zip')).status, 400);
  const ok = await a.upload(`/servers/draft/${id}/save`, saveZip([{ name: 'base', version: '2.0.77' }, { name: 'rail', version: '1.0.0' }]), 'world.zip');
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.gameVersion, '2.0.77');
  assert.deepEqual(ok.body.mods.map((m: { name: string }) => m.name), ['base', 'rail']);
});

test('a subdomain must be a valid DNS label, unique, and can be cleared', async (t) => {
  const a = await api(t);
  const id = await newServer(a, 'Labels', 'labels');
  for (const bad of ['Has Space', 'under_score', '-dash', 'x'.repeat(64), 'dot.ted']) {
    const r = await a.call('PATCH', `/servers/${id}`, { subdomain: bad });
    assert.equal(r.status, 400, `${bad}: ${r.status} ${JSON.stringify(r.body)}`);
  }
  // The page lowercases as you type; the API takes lower case only.
  assert.equal((await a.call('PATCH', `/servers/${id}`, { subdomain: 'Factory-2' })).status, 400);
  const ok = await a.call('PATCH', `/servers/${id}`, { subdomain: 'factory-2' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.server.subdomain, 'factory-2');
  await newServer(a, 'Other', 'taken');
  assert.equal((await a.call('PATCH', `/servers/${id}`, { subdomain: 'taken' })).status, 409);
  const cleared = await a.call('PATCH', `/servers/${id}`, { subdomain: '' });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  assert.equal(cleared.body.server.subdomain, '');
});

test('a server reports the space its own files take: saves and backups, not its template\'s mods', async (t) => {
  const { serverFiles } = await import('../src/services/serverFiles.js');
  const a = await api(t);
  const id = await newServer(a, 'Disk');
  serverFiles.writeSave(id, 'one', Buffer.alloc(1000));
  serverFiles.writeSave(id, 'two', Buffer.alloc(2000));
  fs.mkdirSync(serverFiles.backupsDir(id), { recursive: true });
  fs.writeFileSync(serverFiles.backupPath(id, 'one__manual-2026-01-01T00-00-00Z'), Buffer.alloc(1000));
  const settings = (await a.call('GET', `/servers/${id}`)).body.server.diskBytes;
  // Two saves, an old backup, and the small config files a new server has.
  assert.ok(settings >= 4000 && settings < 4000 + 20_000, String(settings));
});

test('POST /backups saves the world now, as Save now does', async (t) => {
  const { serverFiles } = await import('../src/services/serverFiles.js');
  const a = await api(t);
  const id = await newServer(a, 'Backed');
  // A world it has played, so there is one to save.
  a.ctx.repo.update(id, { generate_new_save: 0 } as never);
  serverFiles.writeSave(id, a.ctx.manager.get(id).save_name, Buffer.from('the world'));
  const named = await a.call('POST', `/servers/${id}/backups`, { saveName: 'before-rails' });
  assert.equal(named.status, 201, JSON.stringify(named.body));
  assert.equal(named.body.name, 'before-rails');
  assert.ok(named.body.saves.some((s: { name: string }) => s.name === 'before-rails'));
  assert.equal(fs.readFileSync(serverFiles.savePath(id, 'before-rails')).toString(), 'the world');
  const unnamed = await a.call('POST', `/servers/${id}/backups`);
  assert.equal(unnamed.status, 201, JSON.stringify(unnamed.body));
  assert.match(unnamed.body.name, /^saved-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}$/);
  const events = (await a.call('GET', `/servers/${id}/events`)).body.events;
  assert.ok(events.some((e: { message: string }) => e.message === 'Saved the world as before-rails.'));
});

test('the other old backup routes answer 410 and say where old backups went', async (t) => {
  const a = await api(t);
  const id = await newServer(a, 'Gone');
  for (const [method, route, body] of [
    ['GET', `/servers/${id}/backups`],
    ['GET', `/servers/${id}/backups/old/download`],
    ['POST', `/servers/${id}/backups/old/restore`, { reason: 'try it' }],
    ['DELETE', `/servers/${id}/backups/old`],
    ['POST', `/servers/${id}/restore`, { point: { backup: 'old' }, reason: 'try it' }],
  ] as const) {
    const r = await a.call(method, route, body);
    assert.equal(r.status, 410, `${method} ${route}: ${JSON.stringify(r.body)}`);
    assert.match(r.body.error.message, /Old backups are ordinary saves now, each a timeline of its own on the Saves tab/);
  }
});

test('the old Test & Create stream answers 410 and points to the test routes', async (t) => {
  const a = await api(t);
  const draft = await a.call('POST', '/servers/draft', { source: 'generate', name: 'Tested' });
  const r = await a.call('GET', `/servers/draft/${draft.body.draft.id}/test-create?create=0`);
  assert.equal(r.status, 410, JSON.stringify(r.body));
  assert.equal(r.body.error.code, 'GONE');
  assert.match(r.body.error.message, /\/servers\/draft\/:id\/test/);
});

test("a server's old map preview answers 410 and points to its template's, which has its mods", async (t) => {
  const a = await api(t);
  const id = await newServer(a, 'Pictured');
  const r = await a.call('POST', `/servers/${id}/mapgen/preview`, { planet: 'nauvis' });
  assert.equal(r.status, 410, JSON.stringify(r.body));
  assert.equal(r.body.error.code, 'GONE');
  assert.match(r.body.error.message, /\/modpacks\/:id\/preview/);
});

test('the old per-server image update routes answer 410 and say servers update through their template', async (t) => {
  const a = await api(t);
  const id = await newServer(a, 'Steady');
  for (const [method, route, body] of [
    ['POST', `/servers/${id}/image-update/check`],
    ['POST', `/servers/${id}/image-update/apply`],
    ['GET', `/servers/${id}/image-update/schedule`],
    ['PUT', `/servers/${id}/image-update/schedule`, { enabled: true }],
  ] as const) {
    const r = await a.call(method, route, body);
    assert.equal(r.status, 410, `${method} ${route}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error.code, 'GONE');
    assert.match(r.body.error.message, /update through their Server Template/);
  }
});

test('the Saves tab reads trees and points, keeps notes, and refuses deleting the tree being played', async (t) => {
  const a = await api(t);
  const id = await newServer(a, 'Gleba', 'gleba');
  const view = (await a.call('GET', `/servers/${id}/restore-points`)).body;
  assert.equal(view.trees.length, 1);
  assert.equal(view.trees[0].name, 'Gleba', 'named after the server');
  assert.equal(view.keep, 48);
  assert.equal(view.undo, null);
  const tree = view.currentTree;

  const named = await a.call('PATCH', `/servers/${id}/trees/${tree}`, { name: 'Main base', note: 'since launch' });
  assert.equal(named.status, 200, JSON.stringify(named.body));
  assert.deepEqual({ name: named.body.trees[0].name, note: named.body.trees[0].note }, { name: 'Main base', note: 'since launch' });
  assert.equal((await a.call('PATCH', `/servers/${id}/runs/${view.currentRun}`, { note: 'first run' })).body.runs[0].note, 'first run');

  const refused = await a.call('DELETE', `/servers/${id}/trees/${tree}`);
  assert.equal(refused.status, 400, JSON.stringify(refused.body));
  assert.match(refused.body.error.message, /plays now/);
  assert.equal((await a.call('GET', `/servers/${id}/trees/999/delete-summary`)).body.runs, 0);
  assert.equal((await a.call('POST', `/servers/${id}/restore`, { point: { save: 'nothing-here' }, reason: 'try it' })).status, 404);
  assert.equal((await a.call('POST', `/servers/${id}/restore`, { point: { nope: 1 }, reason: 'try it' })).status, 400);
  const noReason = await a.call('POST', `/servers/${id}/restore`, { point: { save: 'nothing-here' }, reason: '  ' });
  assert.equal(noReason.status, 400);
  assert.match(noReason.body.error.message, /Say why/);
  assert.equal((await a.call('POST', `/servers/${id}/restore/undo`)).status, 409);
});

test('a server made through the API without a template uses the default, Space Age (Stable) until another is chosen', async (t) => {
  const a = await api(t);
  ensureBuiltins(a.ctx.modpacksRepo);
  const made = await a.call('POST', '/servers', { name: 'Aquilo' });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.server.templateName, 'Space Age (Stable)');
  await a.call('PUT', '/global/defaults', { modpackId: a.template });
  assert.equal((await a.call('POST', '/servers', { name: 'Gleba' })).body.server.templateName, 'Plain');
});

test('a server made with DNS turned off keeps it off, with or without a subdomain', async (t) => {
  const a = await api(t);
  const plain = await a.call('POST', '/servers', { name: 'Vulcanus', dnsEnabled: false, templateId: a.template });
  assert.equal(plain.status, 201, JSON.stringify(plain.body));
  assert.equal(plain.body.server.dnsEnabled, false);
  assert.equal((await a.call('GET', `/servers/${plain.body.server.id}`)).body.server.dnsEnabled, false);
  const named = await a.call('POST', '/servers', { name: 'Fulgora', subdomain: 'fulgora', dnsEnabled: false, templateId: a.template });
  assert.equal(named.status, 201, JSON.stringify(named.body));
  assert.equal((await a.call('GET', `/servers/${named.body.server.id}`)).body.server.dnsEnabled, false);
  const left = await a.call('POST', '/servers', { name: 'Gleba', templateId: a.template });
  assert.equal(left.body.server.dnsEnabled, true, 'left out, DNS stays on');
});

test('a server nobody has played yet shows a play time of 0 soon after it starts', async (t) => {
  const a = await api(t);
  const id = await newServer(a, 'Fresh');
  a.ctx.docker.status = async () => ({ exists: true, running: true }) as never;
  a.ctx.rcon.send = async () => '\n';
  a.ctx.playTime.start();
  t.after(() => a.ctx.playTime.stop());
  assert.equal((await a.call('GET', '/servers')).body.servers[0].playTime, null);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  a.ctx.manager.onStarted(id);
  t.mock.timers.tick(3_000);
  await new Promise((r) => setImmediate(r));
  t.mock.timers.reset();
  assert.equal((await a.call('GET', '/servers')).body.servers[0].playTime.seconds, 0);
});

test('the server list says whether a server is public, has a password and is whitelisted, wherever that was set', async (t) => {
  const a = await api(t);
  const id = await newServer(a, 'Fulgora');
  const access = async () => {
    const s = (await a.call('GET', '/servers')).body.servers.find((x: { id: string }) => x.id === id);
    return [s.public, s.hasPassword, s.whitelistCount];
  };
  const ok = async (method: string, url: string, body: unknown) => assert.equal((await a.call(method, url, body)).status, 200, `${method} ${url}`);
  const on = { visibility: { public: true, lan: true }, game_password: 'test-only-pass' };
  const off = { visibility: { public: false, lan: true }, game_password: '' };
  const template = (config: object) => {
    a.ctx.modpacksRepo.update(a.template, { config_json: JSON.stringify(config) });
    a.ctx.drafts.useNewest(id); // as its next start does
  };
  const own = (settings: object) => ok('PUT', `/servers/${id}/settings`, { settings });
  assert.deepEqual(await access(), [false, false, 0], 'nothing set');

  await ok('PUT', '/global/advanced-settings', { settings: on });
  await ok('PUT', '/global/whitelist', { whitelist: ['alice'] });
  assert.deepEqual(await access(), [true, true, 1], 'from Global Config');
  template({ settings: off });
  assert.deepEqual(await access(), [false, false, 1], 'its template turns both off');

  await ok('PUT', '/global/advanced-settings', { settings: {} });
  await ok('PUT', '/global/whitelist', { whitelist: [] });
  template({ settings: on, whitelist: ['bob', 'carol'] });
  assert.deepEqual(await access(), [true, true, 2], 'from its template');
  await own(off);
  assert.deepEqual(await access(), [false, false, 2], 'the server turns both off');

  template({});
  await own(on);
  await ok('PUT', `/servers/${id}/whitelist`, { whitelist: ['dave'] });
  assert.deepEqual(await access(), [true, true, 1], 'its own');
  const listed = JSON.stringify((await a.call('GET', '/servers')).body) + JSON.stringify((await a.call('GET', `/servers/${id}`)).body);
  assert.ok(!listed.includes(on.game_password), 'the password itself is never sent');

  await ok('PUT', '/global/whitelist', { whitelist: ['alice', 'Dave'] });
  template({ whitelist: ['ALICE', 'bob'] });
  assert.equal((await access())[2], 3, 'alice, bob and dave count once each, whatever the capitals');
});

test("a stopped server shows its template's newest published settings, and a running one what it started with", async (t) => {
  const a = await api(t);
  const id = await newServer(a, 'Fulgora');
  const shown = async () => {
    const s = (await a.call('GET', '/servers')).body.servers.find((x: { id: string }) => x.id === id);
    const config = (await a.call('GET', `/servers/${id}/settings`)).body;
    const list = (await a.call('GET', `/servers/${id}/whitelist`)).body;
    return { password: [s.hasPassword, !!config.settings.game_password], whitelist: [s.whitelistCount, list.inherited.length] };
  };
  const publish = (config: object) => a.ctx.modpacksRepo.update(a.template, { config_json: JSON.stringify(config) });
  const open = { password: [false, false], whitelist: [0, 0] };
  const closed = { password: [true, true], whitelist: [2, 2] };

  publish({ settings: { game_password: 'test-only-pass' }, whitelist: ['bob', 'carol'] });
  assert.deepEqual(await shown(), closed, 'stopped: the whitelist its next start will use');
  a.ctx.drafts.useNewest(id); // as a start does

  publish({});
  assert.deepEqual(await shown(), open, 'stopped again: it would start open, so it says so');

  for (const status of ['running', 'crashed']) {
    a.ctx.repo.setStatus(id, status);
    assert.deepEqual(await shown(), closed, `${status}: still the whitelist it started with`);
  }
});

test('a server whose whitelist is damaged still lists, without saying who can join', async (t) => {
  const a = await api(t);
  const id = await newServer(a, 'Damaged');
  await newServer(a, 'Fine');
  a.ctx.db.prepare('UPDATE servers SET whitelist_json = ? WHERE id = ?').run('5', id);
  const list = await a.call('GET', '/servers');
  assert.equal(list.status, 200);
  const [damaged, fine] = ['Damaged', 'Fine'].map((name) => list.body.servers.find((s: { name: string }) => s.name === name));
  for (const key of ['public', 'hasPassword', 'whitelistCount']) assert.ok(!(key in damaged), key);
  assert.equal(fine.whitelistCount, 0);
});
