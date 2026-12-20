import { startApi } from './http.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { kvGet, openDb } from '../src/db/index.js';
import { imageRepo, pastImageRepos, seedImageRepo, setAdvanced, useAdvancedSettingsDb } from '../src/services/advancedSettings.js';
import { dockerHubRepo, imageRepoProblem, repoOf } from '../src/services/imageRepo.js';
import { DockerService } from '../src/services/dockerService.js';
import type { AppConfig } from '../src/config.js';
import { ensureBuiltins } from '../src/services/builtinTemplates.js';

/** Answers Docker Hub with `answer` (null: offline) while a test runs, and records what was asked. */
function fakeHub(t: { after: (fn: () => void) => void }, answer: ((path: string) => { status: number; body?: unknown }) | null): string[] {
  const asked: string[] = [];
  const fenced = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname !== 'hub.docker.com') return fenced(input, init);
    asked.push(url.pathname + url.search);
    if (!answer) return Promise.reject(new TypeError('getaddrinfo ENOTFOUND hub.docker.com'));
    const { status, body } = answer(url.pathname);
    return Promise.resolve(new Response(JSON.stringify(body ?? {}), { status }));
  }) as typeof fetch;
  t.after(() => (globalThis.fetch = fenced));
  return asked;
}

test('the image repository is seeded once from FACTORIO_IMAGE, without its tag, keeping a registry port', () => {
  const db = openDb(':memory:');
  seedImageRepo(db, 'registry.lan:5000/games/factorio:2.0.55');
  assert.equal(imageRepo(db), 'registry.lan:5000/games/factorio');
  assert.ok(kvGet(db, 'factorio_image_repo_seeded'), 'seeding is recorded');
  db.close();
});

test('after the first start FACTORIO_IMAGE is ignored, and a different one is mentioned in the log once', () => {
  const db = openDb(':memory:');
  assert.equal(seedImageRepo(db, 'factoriotools/factorio:stable'), false);
  setAdvanced(db, { factorioImageRepo: 'someone/factorio' });
  assert.equal(seedImageRepo(db, 'factoriotools/factorio:stable'), true, 'the difference is logged');
  assert.equal(seedImageRepo(db, 'factoriotools/factorio:stable'), false, 'only once');
  assert.equal(imageRepo(db), 'someone/factorio', 'the setting stays');
  assert.equal(seedImageRepo(db, 'other/factorio:stable'), true, 'a new difference is logged again');
  assert.equal(imageRepo(db), 'someone/factorio');
  db.close();
});

test('a repository saved before the first start is kept, not replaced by FACTORIO_IMAGE', () => {
  const db = openDb(':memory:');
  setAdvanced(db, { factorioImageRepo: 'someone/factorio' });
  seedImageRepo(db, 'factoriotools/factorio:stable');
  assert.equal(imageRepo(db), 'someone/factorio');
  db.close();
});

test('a server image is the setting\'s repository with the server\'s version, stable when it has none', (t) => {
  const db = openDb(':memory:');
  useAdvancedSettingsDb(db);
  t.after(() => useAdvancedSettingsDb(undefined));
  const docker = new DockerService({ dockerSocket: '/nowhere', factorioImage: 'ignored/image:latest' } as unknown as AppConfig);
  assert.equal(docker.imageFor({ factorio_tag: '2.0.55' }), 'factoriotools/factorio:2.0.55');
  assert.equal(docker.imageFor({ factorio_tag: '' }), 'factoriotools/factorio:stable');
  setAdvanced(db, { factorioImageRepo: 'registry.lan:5000/factorio' });
  assert.equal(docker.imageFor({ factorio_tag: null }), 'registry.lan:5000/factorio:stable');
  assert.equal(docker.imageFor({ factorio_tag: '2.0.55' }), 'registry.lan:5000/factorio:2.0.55');
  db.close();
});

test('a repository is a name without a tag or spaces; only Docker Hub ones have their versions listed', () => {
  for (const ok of ['factoriotools/factorio', 'factorio', 'registry.lan:5000/games/factorio', 'localhost/factorio', 'ghcr.io/some-one/factorio_server']) {
    assert.equal(imageRepoProblem(ok), null, ok);
  }
  for (const bad of ['', 'factoriotools/factorio:stable', 'factorio:2.0.55', 'Factoriotools/Factorio', 'my repo/factorio', 'a/b@sha256:00', '/factorio', 'factorio/']) {
    assert.ok(imageRepoProblem(bad), bad);
  }
  assert.equal(dockerHubRepo('factoriotools/factorio'), 'factoriotools/factorio');
  assert.equal(dockerHubRepo('factorio'), 'library/factorio');
  assert.equal(dockerHubRepo('docker.io/factoriotools/factorio'), 'factoriotools/factorio');
  assert.equal(dockerHubRepo('ghcr.io/someone/factorio'), null);
  assert.equal(dockerHubRepo('registry.lan:5000/factorio'), null);
  assert.equal(repoOf('registry.lan:5000/factorio'), 'registry.lan:5000/factorio');
  const db = openDb(':memory:');
  assert.throws(() => setAdvanced(db, { factorioImageRepo: 'factoriotools/factorio:stable' }), /without a tag/);
  db.close();
});

test('a repository saves like any other setting: a name with a tag is refused, any other is saved without asking Docker Hub', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  const asked = fakeHub(t, null);
  assert.equal((await api.call('PUT', '/global/advanced', { factorioImageRepo: 'someone/factorio:stable' })).status, 400);
  const saved = await api.call('PUT', '/global/advanced', { factorioImageRepo: 'someone/factorio' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.settings.factorioImageRepo, 'someone/factorio');
  assert.deepEqual(asked, []);
});

test('a repository in another registry is saved, and its versions aren\'t listed', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  const asked = fakeHub(t, null);
  const saved = await api.call('PUT', '/global/advanced', { factorioImageRepo: 'registry.lan:5000/factorio' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual((await api.call('GET', '/system/factorio-versions')).body.versions, []);
  assert.deepEqual(asked, []);
});

test('the version list comes from the repository in the setting', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  const asked = fakeHub(t, (path) => ({ status: 200, body: path.includes('/tags') ? { results: [{ name: '2.0.55' }, { name: 'stable' }, { name: '2.0.60' }], next: null } : {} }));
  assert.equal((await api.call('PUT', '/global/advanced', { factorioImageRepo: 'someone/factorio-builds' })).status, 200);
  assert.deepEqual((await api.call('GET', '/system/factorio-versions')).body.versions, ['2.0.60', '2.0.55']);
  assert.ok(asked.some((p) => p.startsWith('/v2/repositories/someone/factorio-builds/tags?')), asked.join(' '));
});

test('after the repository changes, the old one\'s images are unused, stable included, and can be cleaned up', async (t) => {
  const api = await startApi((ctx) => {
    const d = ctx.docker;
    d.factorioImages = DockerService.prototype.factorioImages;
    d.imagesInContainers = async () => new Set();
    d.otherInstallHere = async () => false;
    d.imagesInOwnContainers = async () => new Set();
  });
  t.after(() => api.close());
  const { ctx } = api;
  ensureBuiltins(ctx.modpacksRepo, ctx.mapGenTemplates, ctx.drafts);
  // The real filter, over images as Docker lists them.
  (ctx.docker as unknown as { docker: unknown }).docker = {
    listImages: async () => [
      { Id: 'old-stable', RepoTags: ['factoriotools/factorio:stable'], RepoDigests: [], Size: 1, Labels: { 'factorio.version': '2.0.55' } },
      { Id: 'new-stable', RepoTags: ['someone/factorio:stable'], RepoDigests: [], Size: 1, Labels: { 'factorio.version': '2.0.60' } },
      { Id: 'not-ours', RepoTags: ['else/thing:1'], RepoDigests: [], Size: 1, Labels: { 'factorio.version': '2.0.1' } },
    ],
  };
  const ids = async () => (await ctx.images.unused()).map((i) => i.id).sort();
  ctx.db.prepare("UPDATE modpacks SET factorio_tag = 'stable', resolved_tag = NULL").run();
  assert.deepEqual(await ids(), [], 'stable is kept while the default template uses it');
  assert.equal((await api.call('PUT', '/global/advanced', { factorioImageRepo: 'someone/factorio' })).status, 200);
  assert.deepEqual(pastImageRepos(ctx.db), ['factoriotools/factorio']);
  assert.deepEqual(await ids(), ['old-stable'], 'only the old repository\'s image is unused');
  ctx.db.prepare("UPDATE modpacks SET factorio_tag = '2.0.60'").run();
  assert.deepEqual(await ids(), ['new-stable', 'old-stable'], 'stable has no special keeping when nothing uses it');
});
