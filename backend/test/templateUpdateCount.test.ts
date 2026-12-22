import test from 'node:test';
import assert from 'node:assert/strict';
import { startApi } from './http.js';

const { TemplateUpdateJob } = await import('../src/jobs/templateUpdates.js');
const { fallbackProfile } = await import('../src/services/imageProfile.js');

/** The real API and the real update job, told what is out: newer mods, and whether the new Factorio loads. */
async function setup(t: test.TestContext) {
  const api = await startApi((ctx) => {
    ctx.packMods.sync = async () => {};
  });
  t.after(() => api.close());
  const { ctx, call } = api;
  const out = { mods: {} as Record<string, string>, factorio: '2.1.25', problem: null as string | null };
  const job = new TemplateUpdateJob(ctx.modpacksRepo, ctx.repo, ctx.drafts.events, {
    image: (tag) => tag,
    pull: async () => {},
    peek: async () => fallbackProfile('image', out.factorio),
    nameImage: async () => {},
    mods: () => ({ list: [], installed: [] }),
    testLoad: async () => out.problem,
    modUpdates: async (id) => ({
      updates: ctx.modpacksRepo.listMods(id)
        .filter((m) => out.mods[m.name] && out.mods[m.name] !== m.version)
        .map((m) => ({ name: m.name, from: m.version!, to: out.mods[m.name] })),
      unchecked: [],
    }),
  });
  return {
    ctx, call, out, job,
    /** A live template on Stable with these mods at 1.0.0. */
    async live(name: string, mods: string[] = ['rail'], ignoreModUpdates = false): Promise<string> {
      const made = await call('POST', '/modpacks', { name, mods: mods.map((m) => ({ name: m, enabled: true, version: '1.0.0' })) });
      const id = made.body.pack.id;
      ctx.modpacksRepo.update(id, { published: 1, resolved_tag: '2.1.25', ignore_mod_updates: ignoreModUpdates ? 1 : 0 });
      return id;
    },
    /** The status' number, checked against the templates that say so themselves. */
    async counted(): Promise<string[]> {
      const { modpacks } = (await call('GET', '/modpacks')).body as { modpacks: { name: string; updatesWaiting: boolean }[] };
      const names = modpacks.filter((p) => p.updatesWaiting).map((p) => p.name);
      assert.equal((await call('GET', '/system/status')).body.templateUpdatesWaiting, names.length, 'the top bar and the list agree');
      return names;
    },
  };
}

test('with nothing out, no template has updates waiting', async (t) => {
  const { live, job, counted } = await setup(t);
  await live('Quiet');
  await job.run();
  assert.deepEqual(await counted(), []);
});

test('a template with many mod updates counts once, and one without any does not count', async (t) => {
  const { live, job, out, counted } = await setup(t);
  await live('Many', ['rail', 'belts', 'pipes']);
  await live('Current', ['walls']);
  out.mods = { rail: '1.1.0', belts: '1.1.0', pipes: '1.1.0' };
  await job.run();
  assert.deepEqual(await counted(), ['Many']);
});

test('a template whose Factorio update is on hold counts until the hold clears', async (t) => {
  const { live, job, out, counted } = await setup(t);
  await live('Held');
  Object.assign(out, { factorio: '2.1.26', problem: 'rail does not load' });
  await job.run();
  assert.deepEqual(await counted(), ['Held']);
  Object.assign(out, { factorio: '2.1.27', problem: null });
  await job.run();
  assert.deepEqual(await counted(), []);
});

test('a template with both mod updates and a hold counts once', async (t) => {
  const { live, job, out, counted, call } = await setup(t);
  const id = await live('Both');
  Object.assign(out, { mods: { rail: '1.1.0' }, factorio: '2.1.26', problem: 'rail does not load' });
  await job.run();
  const { pack } = (await call('GET', `/modpacks/${id}`)).body;
  assert.ok(pack.held && pack.modUpdates.updates.length === 1);
  assert.deepEqual(await counted(), ['Both']);
});

test('a template that ignores mod updates does not count for them, but does for a hold', async (t) => {
  const { live, job, out, counted, ctx } = await setup(t);
  const id = await live('Ignoring');
  out.mods = { rail: '1.1.0' };
  await job.run();
  assert.deepEqual(await counted(), ['Ignoring']);
  // Turned on after they were found, and before the job looks again.
  ctx.modpacksRepo.update(id, { ignore_mod_updates: 1 });
  assert.deepEqual(await counted(), []);
  Object.assign(out, { factorio: '2.1.26', problem: 'rail does not load' });
  await job.run();
  assert.deepEqual(await counted(), ['Ignoring']);
});

test('a Factorio update FSM installs by itself does not count', async (t) => {
  const { live, job, out, counted, ctx } = await setup(t);
  const id = await live('Moves itself');
  out.factorio = '2.1.26';
  await job.run();
  assert.equal(ctx.modpacksRepo.getById(id)?.resolved_tag, '2.1.26');
  assert.deepEqual(await counted(), []);
});

test('drafts and unpublished templates do not count, whatever is recorded on them', async (t) => {
  const { live, counted, call, ctx } = await setup(t);
  const id = await live('Live');
  const draft = (await call('POST', `/modpacks/${id}/draft`)).body.pack.id;
  const unpublished = (await call('POST', '/modpacks', { name: 'Unpublished' })).body.pack.id;
  for (const each of [draft, unpublished]) {
    ctx.modpacksRepo.update(each, {
      held_json: JSON.stringify({ version: '2.1.26', reason: 'x', folder: each }),
      mod_updates_json: JSON.stringify({ checkedAt: '', updates: [{ name: 'rail', from: '1.0.0', to: '1.1.0' }] }),
    });
    assert.equal((await call('GET', `/modpacks/${each}`)).body.pack.updatesWaiting, false);
  }
  assert.deepEqual(await counted(), []);
});

test('the number drops once the update is published, not while it is still a draft', async (t) => {
  const { live, job, out, counted, call, ctx } = await setup(t);
  const id = await live('Updated');
  await live('Not yet');
  out.mods = { rail: '1.1.0' };
  await job.run();
  assert.deepEqual(await counted(), ['Not yet', 'Updated']);

  // Its files are here and its test passed.
  const status = ctx.packMods.status.bind(ctx.packMods);
  ctx.packMods.status = async (p) => ({ ...(await status(p)), ready: true });
  ctx.packMods.learnVersion = async () => {};
  ctx.packMods.nameImage = async () => {};
  ctx.drafts.testPassed = () => true;
  const draft = (await call('POST', `/modpacks/${id}/draft`)).body.pack.id;
  assert.equal((await call('PUT', `/modpacks/${draft}/mods`, { mods: [{ name: 'rail', enabled: true, version: '1.1.0' }] })).status, 200);
  assert.deepEqual(await counted(), ['Not yet', 'Updated']);
  const published = await call('POST', `/modpacks/${draft}/publish`, { note: 'Newer rail' });
  assert.equal(published.status, 200, JSON.stringify(published.body));
  assert.deepEqual(await counted(), ['Not yet']);
  await job.run();
  assert.deepEqual(await counted(), ['Not yet'], 'the next check finds nothing newer for it');
});

test('changed bookmarks count until the template ignores updates', async (t) => {
  const { live, counted, ctx } = await setup(t);
  const id = await live('Bookmarks');
  ctx.modpacksRepo.setBookmarkChanges(id, JSON.stringify({ checkedAt: '', added: ['belts'], removed: [] }));
  assert.deepEqual(await counted(), ['Bookmarks']);
  ctx.modpacksRepo.update(id, { ignore_mod_updates: 1 });
  assert.deepEqual(await counted(), []);
});
