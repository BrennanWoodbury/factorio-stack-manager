// Saves smoke test on real Factorio: restore points, timelines, export and import, end to end.
//
// From the repo, against the dev stack (it logs in with the container's ADMIN_PASSWORD and never
// prints it):
//
//   docker exec -w /app fsm-dev-backend-1 node scripts/smoke-saves.mjs
//
// It uses the container's own PORT and DATA_DIR. For another FSM, set SMOKE_API to its API (such as
// http://127.0.0.1:34191/api) and DATA_DIR to its data folder, which this has to be able to read.
// Expected messages come from src/i18n/en.json by key, never typed out here.
//
// Makes two throwaway servers from the "Space Age (Stable)" template (SMOKE_TEMPLATE names
// another), autosaving every minute, and deletes them at the end, pass or fail. Takes about five
// minutes. Not run in CI: it needs Docker and the Factorio image. Other servers are left alone.
//
// Server A: real autosaves, Save now, restore, Undo, a pin, names and notes, then an export while
// running (the world stays out) and stopped (the world goes in as Left off here).
// Server B: imports A's timeline and checks everything came along, plays an imported save and an
// imported autosave, imports again (taken names numbered) and deletes the copy, refuses damaged
// imports without leaving anything behind, and checks the other upload routes still work.
import fs from 'node:fs';
import { createRequire } from 'node:module';

const AdmZip = createRequire(import.meta.url)('adm-zip');
const base = process.env.SMOKE_API || `http://127.0.0.1:${process.env.PORT || 8080}/api`;
const data = process.env.DATA_DIR || '/data';
const en = JSON.parse(fs.readFileSync(new URL('../src/i18n/en.json', import.meta.url), 'utf8'));
const escape = (x) => String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The English for a message key as a pattern: the given values filled in, any other value matching anything. */
function said(key, values = {}) {
  const text = key.split('.').reduce((o, k) => o?.[k], en);
  if (typeof text !== 'string') throw new Error(`no message ${key} in en.json`);
  return escape(text).replace(/\\\{\\\{(\w+)\\\}\\\}/g, (_, name) => (name in values ? escape(values[name]) : '[\\s\\S]*'));
}
/** Whether a message is the English of one of these keys, whole. */
const isMessage = (message, ...keys) => keys.some((k) => new RegExp(`^${said(k)}$`).test(message ?? ''));
let cookie = '';
async function login() {
  const r = await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }) });
  if (!r.ok) throw new Error('login ' + r.status);
  cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
async function call(method, path, body) {
  const r = await fetch(base + path, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json };
}
async function download(path) {
  const r = await fetch(base + path, { headers: { cookie } });
  return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()), headers: r.headers };
}
async function upload(path, bytes, filename, fields = {}) {
  const form = new FormData();
  form.append('file', new Blob([bytes]), filename);
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  const r = await fetch(base + path, { method: 'POST', headers: { cookie }, body: form });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(ok, what, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${!ok && detail !== undefined ? '  -> ' + JSON.stringify(detail).slice(0, 400) : ''}`);
  if (!ok) failures++;
}
const done = () => {
  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exitCode = failures ? 1 : 0;
};

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
await login();
const packs = (await call('GET', '/modpacks')).body.modpacks;
const TEMPLATE = packs.find((p) => p.name === (process.env.SMOKE_TEMPLATE ?? 'Space Age (Stable)'))?.id;
if (!TEMPLATE) throw new Error('No template named ' + (process.env.SMOKE_TEMPLATE ?? 'Space Age (Stable)'));

const made = [];
async function newServer(name) {
  const d = await call('POST', '/servers/draft', { source: 'generate', name });
  const id = d.body.draft.id;
  await call('PUT', `/servers/draft/${id}/template`, { templateId: TEMPLATE });
  const f = await call('POST', `/servers/draft/${id}/finalize`, { start: false });
  if (f.status !== 201) throw new Error('finalize ' + JSON.stringify(f.body));
  made.push(f.body.server.id);
  const s = await call('PATCH', `/servers/${f.body.server.id}/settings`, { settings: { autosave_interval: 1, auto_pause: false }, fields: ['autosave_interval', 'auto_pause'] });
  check(s.status === 200, `${name}: autosave every minute, no pause`, s.body);
  return f.body.server.id;
}
async function waitRunning(id, what) {
  for (let i = 0; i < 90; i++) {
    const r = await call('POST', `/servers/${id}/rcon`, { command: '/time' });
    if (r.status === 200) return true;
    await sleep(2000);
  }
  check(false, `${what}: server answers RCON`);
  return false;
}
const view = async (id) => (await call('GET', `/servers/${id}/restore-points`)).body;
async function waitAutosaves(id, n, what) {
  for (let i = 0; i < 60; i++) {
    const v = await view(id);
    const mine = v.autosaves.filter((a) => a.available && v.runs.find((r) => r.id === a.runId)?.treeId === v.currentTree);
    if (mine.length >= n) return v;
    await sleep(5000);
  }
  check(false, `${what}: ${n} autosaves arrive`);
  return view(id);
}

try {
  // ---------- Server A: build a real timeline ----------
  const A = await newServer('rt-a');
  log('A', A);
  check((await call('POST', `/servers/${A}/start`)).status === 200, 'A starts');
  await waitRunning(A, 'A');
  // What the template runs now, so a new Factorio release doesn't fail the checks below.
  const version = (await call('GET', `/servers/${A}/status`)).body.factorioVersion;
  check(/^\d+\.\d+\.\d+$/.test(version ?? ''), 'the status says which Factorio A runs', version);
  let v = await waitAutosaves(A, 1, 'A');
  const first = v.autosaves.filter((a) => a.available).sort((a, b) => a.serial - b.serial)[0];
  check(first.version === version && first.ticks > 0, 'a real autosave is read: version and ticks', first);
  const cap = await call('POST', `/servers/${A}/saves/capture`, { name: 'rt-saved' });
  check(cap.status === 201, 'Save now on a running server', cap.body);
  v = await waitAutosaves(A, 2, 'A');
  const r1 = await call('POST', `/servers/${A}/restore`, { point: { serial: first.serial }, reason: 'regression: go back', expected: { tree: v.currentTree, run: v.currentRun } });
  check(r1.status === 200 && r1.body.kept?.startsWith('before-restore'), 'restore a real autosave keeps the world left', r1.body);
  await waitRunning(A, 'A after restore');
  const u = await call('POST', `/servers/${A}/restore/undo`);
  check(u.status === 200, 'Undo restore', u.body);
  await waitRunning(A, 'A after undo');
  v = await view(A);
  const r2 = await call('POST', `/servers/${A}/restore`, { point: { serial: first.serial }, reason: 'try the west route', expected: { tree: v.currentTree, run: v.currentRun } });
  check(r2.status === 200, 'restore again', r2.body);
  await waitRunning(A, 'A after second restore');
  v = await waitAutosaves(A, 3, 'A on the new branch');
  const pinMe = v.autosaves.filter((a) => a.available && a.runId === v.currentRun)[0];
  check((await call('PUT', `/servers/${A}/history/${pinMe.serial}/pinned`, { pinned: true })).status === 200, 'pin an autosave');
  check((await call('PATCH', `/servers/${A}/trees/${v.currentTree}`, { name: 'RT main', note: 'regression note' })).status === 200, 'name the timeline');
  check((await call('PATCH', `/servers/${A}/runs/${v.currentRun}`, { name: 'West' })).status === 200, 'name the branch');
  check((await call('PATCH', `/servers/${A}/restore-points/rt-saved`, { note: 'before the boss' })).status === 200, 'note a save');
  const upl = await upload(`/servers/${A}/restore-points/upload`, Buffer.alloc(0), 'empty.zip', { name: 'empty', switch: 'false', reason: '' });
  check(upl.status === 400, 'an empty upload is refused (upload path still checks files)', upl.body);

  // Export while running: the world stays out.
  v = await view(A);
  const tree = v.currentTree;
  const running = await download(`/servers/${A}/trees/${tree}/export`);
  check(running.status === 200 && /RT main\.fsm-timeline\.zip/.test(running.headers.get('content-disposition') ?? ''), 'export while running downloads', running.status);
  const zr = new AdmZip(running.bytes);
  const mr = JSON.parse(zr.getEntry('timeline.json').getData().toString());
  check(!mr.saves.some((s) => s.kind === 'before-restore' && s.note === '' && s.name === v.world.name), 'running: the world isn\'t in it');
  check(zr.getEntries().every((e) => e.header.method === 0), 'every entry is stored, not compressed');
  check(mr.autosaves.every((a) => !a.file || a.factorio === version), 'each autosave has its Factorio version');
  check(mr.saves.find((s) => s.name === 'rt-saved')?.mods?.some((m) => m.name === 'space-age'), 'each save lists its mods');

  // Stop, export again: the world comes along as Left off here.
  check((await call('POST', `/servers/${A}/stop`)).status === 200, 'A stops');
  await sleep(3000);
  const stopped = await download(`/servers/${A}/trees/${tree}/export`);
  const ms = JSON.parse(new AdmZip(stopped.bytes).getEntry('timeline.json').getData().toString());
  check(ms.saves.some((s) => s.kind === 'before-restore' && s.name === v.world.name), 'stopped: the world goes in as Left off here', ms.saves.map((s) => [s.name, s.kind]));
  const before = await view(A);
  const treeRuns = before.runs.filter((r) => r.treeId === tree);
  const treeAutos = before.autosaves.filter((a) => treeRuns.some((r) => r.id === a.runId));

  // ---------- Server B: import and play it ----------
  const B = await newServer('rt-b');
  log('B', B);
  check((await call('POST', `/servers/${B}/start`)).status === 200, 'B starts');
  await waitRunning(B, 'B');
  const imp = await upload(`/servers/${B}/trees/import`, stopped.bytes, 'RT main.fsm-timeline.zip');
  check(imp.status === 201, 'import on another server', imp.body);
  const bv = imp.body.view;
  const it = imp.body.tree;
  check(bv.currentTree !== it, 'B keeps playing its own world');
  const t = bv.trees.find((x) => x.id === it);
  check(t?.name === 'RT main' && t.note === 'regression note' && t.origin === 'imported', 'name, note and origin come along', t);
  const iruns = bv.runs.filter((r) => r.treeId === it);
  check(iruns.length === treeRuns.length && iruns.some((r) => r.name === 'West'), 'every branch comes along, with its name', iruns.map((r) => r.name));
  const iautos = bv.autosaves.filter((a) => iruns.some((r) => r.id === a.runId));
  check(iautos.filter((a) => a.available).length === treeAutos.filter((a) => a.available).length, 'every kept autosave comes along', [iautos.length, treeAutos.length]);
  check(iautos.filter((a) => a.pinned).length === 1, 'the pin comes along');
  check(iautos.filter((a) => a.available).every((a) => a.version === version && a.ticks > 0), 'imported autosaves read as real saves');
  const ipoints = bv.points.filter((p) => p.tree === it);
  check(ipoints.some((p) => p.name === 'rt-saved' && p.note === 'before the boss'), 'saves come along with notes', ipoints.map((p) => p.name));
  const branched = iruns.filter((r) => r.sourceSerial !== null);
  check(branched.every((r) => iautos.some((a) => a.serial === r.sourceSerial)), 'branches still start from their autosave');

  // Play the imported save, then an imported autosave, on real Factorio.
  const p1 = await call('POST', `/servers/${B}/restore`, { point: { save: 'rt-saved' }, reason: 'play the import' });
  check(p1.status === 200, 'restore an imported save', p1.body);
  check(await waitRunning(B, 'B on the imported save'), 'real Factorio loads the imported save');
  const pv = await view(B);
  check(pv.currentTree === it, 'B now plays the imported timeline');
  const autoPick = iautos.find((a) => a.available && a.pinned);
  const p2 = await call('POST', `/servers/${B}/restore`, { point: { serial: autoPick.serial }, reason: 'play an imported autosave', expected: { tree: pv.currentTree, run: pv.currentRun } });
  check(p2.status === 200, 'restore an imported autosave', p2.body);
  check(await waitRunning(B, 'B on the imported autosave'), 'real Factorio loads the imported autosave');
  // It autosaves every minute; a busy machine may take longer.
  let after = await view(B);
  const autosaved = () => after.autosaves.some((a) => a.available && a.runId === after.currentRun);
  for (let i = 0; i < 24 && !autosaved(); i++) {
    await sleep(5000);
    after = await view(B);
  }
  check(autosaved(), 'B autosaves into the imported timeline');

  // Import again: names get a number; deleting that copy removes its files.
  const again = await upload(`/servers/${B}/trees/import`, stopped.bytes, 'again.zip');
  check(again.status === 201 && again.body.view.points.some((p) => p.name === 'rt-saved-2'), 'a second import numbers taken names', again.body.view?.points?.map((p) => p.name));
  const sum = await call('GET', `/servers/${B}/trees/${again.body.tree}/delete-summary`);
  const del = await call('DELETE', `/servers/${B}/trees/${again.body.tree}`);
  check(del.status === 200 && !del.body.view.points.some((p) => p.name === 'rt-saved-2'), 'the copy deletes cleanly', sum.body);

  // Bad files: refused, nothing added, nothing left behind.
  const treesBefore = (await view(B)).trees.length;
  const aSave = await download(`/servers/${A}/saves/rt-saved/download`);
  check(aSave.status === 200, 'a save still downloads');
  const bad = [
    ['a save', aSave.bytes, ['timelines.errors.not_export', 'timelines.errors.file_twice']],
    ['random bytes', Buffer.from('nope'), ['timelines.errors.not_export', 'timelines.errors.file_twice']],
    ['half an export', stopped.bytes.subarray(0, Math.floor(stopped.bytes.length / 2)),
      ['timelines.errors.not_export', 'timelines.errors.file_twice', 'timelines.errors.ends_early', 'timelines.errors.damaged']],
  ];
  for (const [what, bytes, keys] of bad) {
    const r = await upload(`/servers/${B}/trees/import`, bytes, 'x.zip');
    check(r.status === 400 && isMessage(r.body?.error?.message, ...keys), `import of ${what} is refused`, r.body);
  }
  check((await view(B)).trees.length === treesBefore, 'no timeline was added by them');
  const uploads = `${data}/tmp/uploads`;
  const up = fs.existsSync(uploads) ? fs.readdirSync(uploads) : [];
  check(up.length === 0, `no uploads left in ${uploads}`, up);
  const leftovers = fs.readdirSync(`${data}/servers/${B}`).filter((f) => f.startsWith('.import-'));
  check(leftovers.length === 0, 'no staging folders left', leftovers);

  // The other upload paths that now share sendFile's route shapes still work.
  const up1 = await upload(`/servers/${B}/restore-points/upload`, aSave.bytes, 'from-a.zip', { name: 'from-a', switch: 'false', reason: '' });
  check(up1.status === 201, 'Upload a save as its own timeline', up1.body);
  const d = await call('POST', '/servers/draft', { source: 'save', name: 'rt-draft' });
  const did = d.body.draft.id;
  const ex = await upload(`/servers/draft/${did}/exchange-from-save`, aSave.bytes, 'a.zip');
  check(ex.status === 200 && typeof ex.body.exchangeString === 'string' && ex.body.exchangeString.length > 20, 'wizard: map exchange string from a save', ex.body);
  const ds = await upload(`/servers/draft/${did}/save`, aSave.bytes, 'a.zip');
  check(ds.status === 201 && ds.body.mods?.some((m) => m.name === 'space-age'), 'wizard: bring a save reads its mods', ds.body);
  await call('DELETE', `/servers/draft/${did}`);

  // History says what happened.
  const hist = await call('GET', `/servers/${B}/events`);
  const imported = new RegExp(`^${said('history.imported_timeline', { name: 'RT main' })}$`);
  check(hist.body?.events?.some((e) => imported.test(e.message)), 'History records the import', hist.status);
} catch (err) {
  check(false, 'script error', String(err?.stack ?? err));
} finally {
  for (const id of made) {
    await call('POST', `/servers/${id}/stop`).catch(() => {});
    const r = await call('DELETE', `/servers/${id}`);
    log('deleted', id, r.status);
  }
  done();
}
