import { EventEmitter } from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApi, type Api, type Ctx } from './http.js';

const { PullProgress } = await import('../src/services/imagePulls.js');
const { DockerService } = await import('../src/services/dockerService.js');
const { downloadDefaultImage } = await import('../src/services/defaultImage.js');
const { ensureBuiltins } = await import('../src/services/builtinTemplates.js');
const { config } = await import('../src/config.js');
type PullEvent = import('../src/services/imagePulls.js').PullEvent;

const STABLE = 'factoriotools/factorio:stable';
const settle = () => new Promise((r) => setTimeout(r, 5));

/** A Docker that only downloads images: each pull is left for the test to feed and finish. */
class FakeDocker {
  here = new Set<string>();
  pulls: { image: string; aborted: boolean; event(e: PullEvent): void; end(): void }[] = [];
  offline = false;
  modem = {
    followProgress: (stream: EventEmitter, done: (err: Error | null) => void, onEvent: (e: PullEvent) => void) => {
      stream.on('event', onEvent);
      stream.on('end', () => done(null));
      stream.on('error', done);
    },
  };
  pull = (image: string, opts: { abortSignal: AbortSignal }, cb: (err: Error | null, stream?: EventEmitter) => void) => {
    const stream = new EventEmitter();
    const pull = { image, aborted: false, event: (e: PullEvent) => void stream.emit('event', e), end: () => void stream.emit('end') };
    this.pulls.push(pull);
    if (this.offline) return cb(new Error('registry is offline'));
    opts.abortSignal.addEventListener('abort', () => {
      pull.aborted = true;
      stream.emit('error', new Error('aborted'));
    });
    cb(null, stream);
  };
  getImage = (image: string) => ({
    inspect: async () => {
      if (!this.here.has(image)) throw new Error('no such image');
      return { Id: `sha256:${image}`, Config: { Labels: { 'factorio.version': '2.1.25' } } };
    },
  });
  /** The latest pull ends with its image here. */
  finish(): void {
    const pull = this.pulls.at(-1)!;
    this.here.add(pull.image);
    pull.end();
  }
}

function service(): { docker: InstanceType<typeof DockerService>; fake: FakeDocker } {
  const docker = new DockerService({ ...config, factorioImage: STABLE });
  return { docker, fake: use(docker) };
}

function use(docker: object): FakeDocker {
  const fake = new FakeDocker();
  (docker as { docker: unknown }).docker = fake;
  return fake;
}

test('progress never goes backwards: layers already here, sizes learned late, a retry and a late layer', () => {
  const MB = 1_000_000;
  const p = new PullProgress();
  const seen: { percent: number; received: number; state: string; total: number | null }[] = [];
  const add = (id: string, status: string, current?: number, total?: number) => {
    p.add({ id, status, progressDetail: current === undefined ? {} : { current: current * MB, total: total! * MB } });
    seen.push(p.get());
  };
  p.add({ status: 'Pulling from factoriotools/factorio', id: 'stable' });
  assert.deepEqual(p.get(), { state: 'downloading', percent: 0, received: 0, total: null });
  add('base', 'Already exists');
  for (const id of ['tools', 'game', 'scripts', 'tiny']) add(id, 'Pulling fs layer');
  add('tiny', 'Waiting');
  add('tools', 'Downloading', 10, 30);
  add('scripts', 'Downloading', 1, 1);
  add('scripts', 'Verifying Checksum');
  add('scripts', 'Download complete');
  assert.equal(p.get().total, null, 'the large layer\'s size isn\'t known yet');
  add('tools', 'Downloading', 30, 30);
  add('tools', 'Download complete');
  const early = p.get().percent;
  add('game', 'Downloading', 5, 600); // the largest, found out last
  assert.equal(p.get().percent, early, 'holds still while the new size corrects it');
  add('tools', 'Extracting', 10, 30);
  add('game', 'Downloading', 400, 600);
  add('game', 'Downloading', 0, 600); // tried again
  add('game', 'Downloading', 300, 600);
  assert.equal(p.get().state, 'downloading', 'unpacking one layer while another downloads is still downloading');
  add('tiny', 'Download complete'); // too small for Docker to mention its size
  assert.equal(p.get().total, 631 * MB);
  add('game', 'Downloading', 590, 600);
  add('late', 'Pulling fs layer');
  add('late', 'Downloading', 20, 100);
  add('late', 'Download complete');
  add('game', 'Download complete');
  assert.deepEqual(p.get(), { state: 'unpacking', percent: 100, received: 731 * MB, total: 731 * MB });
  add('game', 'Extracting', 60, 600);
  add('game', 'Pull complete');
  p.add({ status: 'Status: Downloaded newer image' });
  assert.equal(p.get().state, 'unpacking');
  for (const [i, now] of seen.entries()) {
    const before = seen[i - 1] ?? { percent: 0, received: 0 };
    assert.ok(now.percent >= before.percent && now.received >= before.received, `event ${i}: ${JSON.stringify([before, now])}`);
    assert.ok(now.percent < 100 || now.state === 'unpacking', `event ${i} is done too soon`);
    assert.ok(now.total === null || now.received <= now.total);
  }
});

test('everyone who needs an image shares one download of it; another image has its own', async () => {
  const { docker, fake } = service();
  const all = [docker.ensureImage(STABLE), docker.downloadImage(STABLE), docker.imageIdentity(STABLE, { pullIfMissing: true }), docker.pullImage(STABLE)];
  await settle();
  assert.equal(fake.pulls.length, 1);
  fake.pulls[0].event({ id: 'a', status: 'Downloading', progressDetail: { current: 25, total: 100 } });
  assert.deepEqual(docker.imageDownload(STABLE), { download: { state: 'downloading', percent: 25, received: 25, total: 100 }, error: null });
  const other = docker.pullImage('factoriotools/factorio:latest');
  assert.equal(fake.pulls.length, 2);
  fake.finish();
  await other;
  fake.here.add(STABLE);
  fake.pulls[0].end();
  await Promise.all(all);
  assert.deepEqual(docker.imageDownload(STABLE), { download: null, error: null });

  // A server start still looks for a newer release each time.
  const again = docker.ensureImage(STABLE);
  assert.equal(fake.pulls.length, 3);
  fake.finish();
  await again;
});

test('one giving up leaves the download to the others; it stops when the last one has', async () => {
  const { docker, fake } = service();
  const [a, b] = [new AbortController(), new AbortController()];
  const first = docker.pullImage(STABLE, a.signal);
  const second = docker.pullImage(STABLE);
  a.abort();
  await assert.rejects(first, /request canceled/);
  assert.equal(fake.pulls[0].aborted, false);
  fake.finish();
  await second;

  const [c, d] = [docker.pullImage(STABLE, b.signal), docker.pullImage(STABLE, b.signal)];
  b.abort();
  await assert.rejects(c, /request canceled/);
  await assert.rejects(d, /request canceled/);
  assert.equal(fake.pulls[1].aborted, true);
  assert.deepEqual(docker.imageDownload(STABLE), { download: null, error: null }, 'giving up isn\'t a failure');
  const fresh = docker.pullImage(STABLE);
  assert.equal(fake.pulls.length, 3, 'the next one starts over');
  fake.finish();
  await fresh;
});

test('a download that fails part way through, or just stops, is a failure with its reason', async () => {
  const { docker, fake } = service();
  const failing = docker.pullImage(STABLE);
  fake.pulls[0].event({ error: 'no space left on device' });
  fake.pulls[0].end();
  await assert.rejects(failing, /no space left on device/);
  assert.match(docker.imageDownload(STABLE).error!, /no space left on device/);
  const cut = docker.pullImage(STABLE);
  assert.equal(docker.imageDownload(STABLE).error, null, 'trying again clears it');
  fake.pulls[1].end();
  await assert.rejects(cut, /Docker sent nothing back/);
});

function builtins(ctx: Ctx): void {
  ensureBuiltins(ctx.modpacksRepo, ctx.mapGenTemplates, ctx.drafts);
}

test('startup downloads the default template\'s image when it\'s missing, and doesn\'t look for updates when it\'s here', async (t) => {
  const api = await startApi(builtins);
  t.after(() => api.close());
  const { db, modpacksRepo } = api.ctx;
  const { docker, fake } = service();
  const done = downloadDefaultImage(db, modpacksRepo, docker);
  await settle();
  assert.deepEqual(fake.pulls.map((p) => p.image), [STABLE]);
  fake.finish();
  await done;
  await downloadDefaultImage(db, modpacksRepo, docker);
  assert.equal(fake.pulls.length, 1, 'already here');
  // Once the update check has recorded the exact version, that is the one it runs.
  modpacksRepo.update(modpacksRepo.getBuiltin('space-age-stable')!.id, { resolved_tag: '2.1.25' });
  const exact = downloadDefaultImage(db, modpacksRepo, docker);
  await settle();
  assert.equal(fake.pulls.at(-1)!.image, 'factoriotools/factorio:2.1.25');
  fake.finish();
  await exact;
});

test('a startup download that fails doesn\'t stop FSM', async (t) => {
  const api = await startApi(builtins);
  t.after(() => api.close());
  const { docker, fake } = service();
  fake.offline = true;
  await downloadDefaultImage(api.ctx.db, api.ctx.modpacksRepo, docker);
  assert.match(docker.imageDownload(STABLE).error!, /registry is offline/);
  // Nothing to download before there are templates, either.
  api.ctx.db.prepare('UPDATE modpacks SET published = 0').run();
  await downloadDefaultImage(api.ctx.db, api.ctx.modpacksRepo, docker);
  assert.equal(fake.pulls.length, 1);
});

/** The API with Docker's image methods real again, on a fake Docker. */
async function apiWithImages(t: test.TestContext): Promise<Api & { fake: FakeDocker }> {
  let fake!: FakeDocker;
  const api = await startApi((ctx) => {
    builtins(ctx);
    for (const name of ['imageIdentity', 'ensureImage', 'downloadImage', 'runPull']) delete (ctx.docker as unknown as Record<string, unknown>)[name];
    fake = use(ctx.docker);
  });
  t.after(() => api.close());
  return { ...api, fake };
}

test('the API starts a download, says how far it is and why it failed, and tries again', async (t) => {
  const a = await apiWithImages(t);
  const look = async () => (await a.call('GET', '/system/factorio-image?tag=stable')).body;
  const start = () => a.call('POST', '/system/factorio-image/download', { tag: 'stable' });
  assert.deepEqual(await look(), { known: false, image: STABLE, download: null, error: null });
  assert.equal(a.fake.pulls.length, 0, 'looking never downloads');
  assert.equal((await a.call('POST', '/system/factorio-image/download', { tag: 'no/pe' })).status, 400);

  assert.equal((await start()).status, 202);
  assert.equal((await start()).status, 202);
  assert.equal(a.fake.pulls.length, 1);
  a.fake.pulls[0].event({ id: 'a', status: 'Downloading', progressDetail: { current: 30, total: 60 } });
  assert.deepEqual((await look()).download, { state: 'downloading', percent: 50, received: 30, total: 60 });
  const template = a.ctx.modpacksRepo.getBuiltin('space-age-stable')!.id;
  assert.equal((await a.call('GET', `/modpacks/${template}/downloads`)).body.factorio.download.percent, 50, 'the template\'s page too');
  a.fake.pulls[0].event({ error: 'connection reset' });
  a.fake.pulls[0].end();
  await settle();
  assert.match((await look()).error, /connection reset/);

  await start();
  a.fake.finish();
  await settle();
  assert.equal((await look()).known, true);
  await start();
  assert.equal(a.fake.pulls.length, 2, 'nothing to do once it\'s here');
});

test('setting a new server\'s template still waits for the image, joining its download', async (t) => {
  const a = await apiWithImages(t);
  const template = a.ctx.modpacksRepo.getBuiltin('space-age-stable')!.id;
  const id = (await a.call('POST', '/servers/draft', { source: 'generate', name: 'Nauvis' })).body.draft.id;
  const picked = await a.call('PATCH', `/servers/draft/${id}`, { chosenTemplateId: template });
  assert.equal(picked.body.state.chosenTemplateId, template);
  assert.equal(picked.body.draft.templateId, template, 'the dashboard lists it under the template already');
  assert.equal((await a.call('POST', `/servers/draft/${id}/finalize`, {})).status, 400, 'picked, but not set up yet');

  await a.call('POST', '/system/factorio-image/download', { tag: 'stable' });
  let answered = false;
  const put = a.call('PUT', `/servers/draft/${id}/template`, { templateId: template }).finally(() => { answered = true; });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(answered, false);
  assert.equal(a.fake.pulls.length, 1);
  a.fake.finish();
  const done = await put;
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.state.templateId, template);
  assert.equal(done.body.state.chosenTemplateId, null);
  assert.equal(a.ctx.manager.getDraft(id).applied_modpack_id, template);
});
