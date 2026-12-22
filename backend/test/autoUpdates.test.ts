import test from 'node:test';
import assert from 'node:assert/strict';
import { startApi } from './http.js';

const { ensureBuiltins } = await import('../src/services/builtinTemplates.js');

type Pack = { waiting: boolean; draftId: string | null; modUpdates: { updates: unknown[] } | null; bookmarkChanges: { added: string[]; removed: string[] } | null; autoUpdate: { state: string; reason?: string; retries?: boolean } | null };

/** The real API, templates and drafts, with downloads and the test container answered here. */
async function setup(t: test.TestContext) {
  const out = {
    /** The newest version of each mod. */
    newest: {} as Record<string, string>,
    /** What loading a draft's mods says, or does meanwhile. */
    load: async (_draft: string): Promise<string | null> => null,
    download: async (_draft: string): Promise<void> => {},
    loads: 0,
  };
  const api = await startApi((ctx) => {
    ctx.packMods.sync = async () => {};
    ctx.packMods.ensure = async (id) => out.download(id);
    ctx.packMods.learnVersion = async () => {};
    ctx.packMods.nameImage = async () => {};
    const status = ctx.packMods.status.bind(ctx.packMods);
    ctx.packMods.status = async (id) => ({ ...(await status(id)), ready: true });
    ctx.packMods.modUpdates = async (id) => ({
      updates: ctx.modpacksRepo.listMods(id)
        .filter((m) => m.version && out.newest[m.name] && out.newest[m.name] !== m.version)
        .map((m) => ({ name: m.name, from: m.version!, to: out.newest[m.name] })),
      unchecked: [], notDownloaded: [],
    });
    ctx.mods.latestRelease = (async (name: string) => {
      if (!out.newest[name]) throw new Error('mod portal unreachable');
      return { version: out.newest[name] };
    }) as never;
    ctx.packWorldGen.testLoad = async (id) => {
      out.loads++;
      return out.load(id);
    };
  });
  t.after(() => api.close());
  const { ctx, call } = api;
  const mods = (id: string) => Object.fromEntries(ctx.modpacksRepo.listMods(id).map((m) => [m.name, m.version]));
  return {
    ctx, call, out, mods,
    async live(name: string, have = ['rail'], automated = true): Promise<string> {
      const id = (await call('POST', '/modpacks', { name, automatedUpdates: automated, mods: have.map((m) => ({ name: m, enabled: true, version: '1.0.0' })) })).body.pack.id;
      ctx.modpacksRepo.update(id, { published: 1 });
      return id;
    },
    pack: async (id: string): Promise<Pack> => (await call('GET', `/modpacks/${id}`)).body.pack,
    /** The update check, and the automated updates after it. */
    async check(): Promise<void> {
      await ctx.templateUpdates.run();
      await ctx.autoUpdates.run();
    },
  };
}

test('newer mods are tested and published by themselves, and History says FSM did it and what changed', async (t) => {
  const { live, out, check, mods, pack, call } = await setup(t);
  const id = await live('Auto', ['rail', 'belts']);
  out.newest = { rail: '1.1.0', belts: '1.0.0' };
  await check();
  assert.deepEqual(mods(id), { rail: '1.1.0', belts: '1.0.0' });
  const now = await pack(id);
  assert.deepEqual([now.draftId, now.modUpdates, now.autoUpdate, now.waiting], [null, null, null, false]);
  const { events } = (await call('GET', `/modpacks/${id}/history`)).body;
  assert.deepEqual([events[0].by, events[0].note], ['FSM', 'Automated update: rail 1.0.0 → 1.1.0']);
  await check();
  assert.equal(out.loads, 1, 'nothing is left to do');
});

test('without the setting, or while mod updates are ignored, nothing publishes by itself', async (t) => {
  const { live, out, check, mods, ctx, pack } = await setup(t);
  const off = await live('Off', ['rail'], false);
  const ignoring = await live('Ignoring');
  ctx.modpacksRepo.update(ignoring, { ignore_mod_updates: 1 });
  out.newest = { rail: '1.1.0' };
  await check();
  assert.deepEqual([mods(off), mods(ignoring), out.loads], [{ rail: '1.0.0' }, { rail: '1.0.0' }, 0]);
  assert.equal((await pack(off)).waiting, true, 'only flagged');
});

test('mods that do not load are not published: the draft goes, the flag stays with the reason, and only a new set is tried', async (t) => {
  const { live, out, check, mods, pack } = await setup(t);
  const id = await live('Broken');
  out.newest = { rail: '1.1.0' };
  out.load = async () => 'rail does not load';
  await check();
  const failed = await pack(id);
  assert.deepEqual(failed.autoUpdate, { state: 'failed', reason: 'rail does not load', retries: false });
  assert.deepEqual([failed.draftId, failed.modUpdates?.updates.length, failed.waiting], [null, 1, true]);
  assert.deepEqual(mods(id), { rail: '1.0.0' });
  await check();
  assert.equal(out.loads, 1, 'the same set is not tried again');
  out.newest = { rail: '1.2.0' };
  out.load = async () => null;
  await check();
  assert.deepEqual([mods(id), (await pack(id)).autoUpdate, out.loads], [{ rail: '1.2.0' }, null, 2]);
});

test('a test that could not finish is tried again at the next check', async (t) => {
  const { live, out, check, mods, pack } = await setup(t);
  const id = await live('Unlucky');
  out.newest = { rail: '1.1.0' };
  out.download = async () => { throw new Error('the portal is down'); };
  await check();
  const failed = await pack(id);
  assert.equal(failed.autoUpdate?.retries, true);
  assert.match(failed.autoUpdate!.reason!, /the portal is down/);
  assert.equal(failed.draftId, null);
  out.download = async () => {};
  await check();
  assert.deepEqual(mods(id), { rail: '1.1.0' });
});

test('a draft someone has open is never touched, only flagged', async (t) => {
  const { live, out, check, mods, call, pack } = await setup(t);
  const id = await live('Mine');
  const draft = (await call('POST', `/modpacks/${id}/draft`)).body.pack.id;
  out.newest = { rail: '1.1.0' };
  await check();
  assert.deepEqual([mods(id), mods(draft), out.loads], [{ rail: '1.0.0' }, { rail: '1.0.0' }, 0]);
  assert.equal((await pack(id)).modUpdates?.updates.length, 1);
});

for (const [what, touch] of [
  ['opens', (id: string) => ['GET', `/modpacks/${id}`]],
  ['tests', (id: string) => ['POST', `/modpacks/${id}/test`]],
] as const) {
  test(`someone who ${what} the automatic draft while it is tested takes it over, untested`, async (t) => {
    const { live, out, check, mods, call, pack, ctx } = await setup(t);
    const id = await live('Taken');
    out.newest = { rail: '1.1.0' };
    out.load = async (draft) => {
      const [method, url] = touch(draft);
      await call(method, url);
      return null;
    };
    await check();
    assert.deepEqual(mods(id), { rail: '1.0.0' }, 'not published');
    const now = await pack(id);
    assert.ok(now.draftId, 'and not discarded');
    assert.deepEqual([now.autoUpdate, now.waiting], [null, true], "it is someone's draft now");
    const publish = await call('POST', `/modpacks/${now.draftId}/publish`, { note: 'x' });
    assert.equal(publish.status, 409);
    assert.match(publish.body.error.message, /Test the mods first/, 'the automatic test does not count for them');
    assert.equal(ctx.modpacksRepo.getById(now.draftId!)?.auto_draft, 0);
  });
}

test('Edit while an automatic draft is tested opens that draft, taken over', async (t) => {
  const { live, out, check, mods, call, pack } = await setup(t);
  const id = await live('Edited');
  out.newest = { rail: '1.1.0' };
  let opened = '';
  out.load = async () => {
    opened = (await call('POST', `/modpacks/${id}/draft`)).body.pack.id;
    return 'does not load';
  };
  await check();
  assert.deepEqual([(await pack(id)).draftId, mods(opened), mods(id)], [opened, { rail: '1.1.0' }, { rail: '1.0.0' }]);
});

test('files that change after the test are not published', async (t) => {
  const { live, out, check, mods, ctx, pack } = await setup(t);
  const id = await live('Swapped');
  out.newest = { rail: '1.1.0' };
  out.load = async (draft) => {
    ctx.modpacksRepo.replaceMods(draft, [{ name: 'rail', enabled: true, version: '9.9.9' }]);
    return null;
  };
  await check();
  assert.deepEqual(mods(id), { rail: '1.0.0' });
  assert.equal((await pack(id)).autoUpdate?.retries, true);
});

test('a restart part-way throws the automatic draft away and keeps everyone else\'s', async (t) => {
  const { live, ctx, call, mods, pack } = await setup(t);
  const id = await live('Interrupted');
  const other = await live('Mine');
  const mine = (await call('POST', `/modpacks/${other}/draft`)).body.pack.id;
  ctx.drafts.startAutomatic(id, { updates: [{ name: 'rail', from: '1.0.0', to: '1.1.0' }], added: [], removed: [] }, {});
  ctx.autoUpdates.cleanUp();
  assert.deepEqual([(await pack(id)).draftId, (await pack(other)).draftId, mods(id)], [null, mine, { rail: '1.0.0' }]);
});

test('the counter stays quiet while FSM handles the updates, and counts them when it failed', async (t) => {
  const { live, out, check, call } = await setup(t);
  await live('Quiet');
  out.newest = { rail: '1.1.0' };
  const counted = async () => (await call('GET', '/system/status')).body.templatesWaiting;
  const seen: number[] = [];
  out.load = async () => {
    seen.push(await counted());
    return 'no';
  };
  await check();
  assert.deepEqual([seen, await counted()], [[0], 1]);
});

test('a mod that is turned off is left for someone to update', async (t) => {
  const { live, out, check, mods, ctx, pack } = await setup(t);
  const id = await live('Off mod', ['rail', 'belts']);
  ctx.modpacksRepo.replaceMods(id, [{ name: 'rail', enabled: true, version: '1.0.0' }, { name: 'belts', enabled: false, version: '1.0.0' }]);
  out.newest = { rail: '1.1.0', belts: '1.1.0' };
  await check();
  assert.deepEqual(mods(id), { rail: '1.1.0', belts: '1.0.0' });
  assert.equal(out.loads, 1);
  assert.equal((await pack(id)).waiting, true);
});

/** Bookmarked Mods with these mods, allowed to update by itself, and these bookmark changes flagged. */
async function bookmarked(t: test.TestContext, added: string[], removed: string[]) {
  const s = await setup(t);
  ensureBuiltins(s.ctx.modpacksRepo);
  const id = s.ctx.modpacksRepo.getBuiltin('bookmarks')!.id;
  s.ctx.modpacksRepo.replaceMods(id, ['rail', 'lib'].map((name) => ({ name, enabled: true, version: '1.0.0' })));
  s.ctx.modpacksRepo.update(id, { automated_updates: 1 });
  s.ctx.modpacksRepo.setBookmarkChanges(id, JSON.stringify({ checkedAt: '', added, removed }));
  return { ...s, id };
}

test('new bookmarks and what they need publish by themselves', async (t) => {
  const { id, out, check, mods, pack, call } = await bookmarked(t, ['belts', 'pipes'], []);
  out.newest = { belts: '2.0.0', pipes: '3.0.0' };
  await check();
  assert.deepEqual(mods(id), { rail: '1.0.0', lib: '1.0.0', belts: '2.0.0', pipes: '3.0.0' });
  assert.deepEqual([(await pack(id)).bookmarkChanges, (await pack(id)).waiting], [null, false]);
  assert.equal((await call('GET', `/modpacks/${id}/history`)).body.events[0].note, 'Automated update: added belts 2.0.0, added pipes 3.0.0');
});

test('a removed bookmark only flags: nothing is taken out by itself', async (t) => {
  const { id, out, check, mods, pack } = await bookmarked(t, [], ['rail', 'lib']);
  await check();
  assert.deepEqual([mods(id), out.loads], [{ rail: '1.0.0', lib: '1.0.0' }, 0]);
  const now = await pack(id);
  assert.deepEqual([now.bookmarkChanges?.removed, now.waiting, now.autoUpdate, now.draftId], [['rail', 'lib'], true, null, null]);
});

test('with additions, updates and removals at once, the first two publish and the flag keeps the removals', async (t) => {
  const { id, out, check, mods, pack, call } = await bookmarked(t, ['belts'], ['lib']);
  // lib stays for now, so it is updated like the rest.
  out.newest = { belts: '2.0.0', rail: '1.1.0', lib: '1.5.0' };
  await check();
  assert.deepEqual(mods(id), { rail: '1.1.0', lib: '1.5.0', belts: '2.0.0' });
  const now = await pack(id);
  assert.deepEqual([now.bookmarkChanges?.added, now.bookmarkChanges?.removed, now.modUpdates, now.waiting], [[], ['lib'], null, true]);
  const draft = await call('POST', `/modpacks/${id}/mod-updates/draft`);
  assert.equal(draft.status, 201);
  assert.deepEqual(mods(draft.body.pack.id), { rail: '1.1.0', belts: '2.0.0' }, 'the button takes out what is left');
});

test('an added mod that failed is tried again once it has a newer version', async (t) => {
  const { id, out, check, mods, pack } = await bookmarked(t, ['belts'], []);
  out.newest = { belts: '2.0.0' };
  out.load = async () => 'belts does not load';
  await check();
  await check();
  assert.deepEqual([out.loads, (await pack(id)).autoUpdate?.reason], [1, 'belts does not load']);
  out.newest = { belts: '2.0.1' };
  out.load = async () => null;
  await check();
  assert.equal(mods(id).belts, '2.0.1');
});

test('an automated update keeps the Factorio version, also while a newer one is on hold', async (t) => {
  const { live, out, check, ctx } = await setup(t);
  const id = await live('Held');
  ctx.modpacksRepo.update(id, { resolved_tag: '2.1.25', held_json: JSON.stringify({ version: '2.1.26', reason: 'x', folder: id }) });
  out.newest = { rail: '1.1.0' };
  let ran: string | null | undefined;
  out.load = async (draft) => {
    ran = ctx.modpacksRepo.getById(draft)?.resolved_tag;
    return null;
  };
  await check();
  assert.equal(ran, '2.1.25');
});
