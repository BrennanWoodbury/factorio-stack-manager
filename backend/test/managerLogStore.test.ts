import assert from 'node:assert/strict';
import { syncBuiltinESMExports } from 'node:module';
import fs, { mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test, { type TestContext } from 'node:test';
import { buffer } from 'node:stream/consumers';
import AdmZip from 'adm-zip';
import { ManagerLogStore } from '../src/services/managerLogStore.js';

const defaults = { days: 7, maxMB: 10, archives: 3 };

async function setup(t: TestContext) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'manager-log-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function until(check: () => Promise<boolean> | boolean) {
  const deadline = Date.now() + 5000;
  while (!(await check())) {
    assert.ok(Date.now() < deadline, 'timed out waiting for the log writer');
    await delay(10);
  }
}

test('opens a fixed-length download and follows the last 500 lines without gaps during attachment', async t => {
  const dir = await setup(t);
  const before = new ManagerLogStore(dir, defaults);
  await before.start();
  for (let i = 0; i < 700; i++) before.append('entry ' + i, 'info');
  await before.close();

  const store = new ManagerLogStore(dir, defaults);
  await store.start();
  t.after(() => store.close());
  const snapshot = await store.openDownload('active');
  assert.ok(snapshot);
  const received: string[] = [];
  const attaching = store.follow(lines => received.push(...lines));
  store.append('after restart', 'info');
  const detach = await attaching;
  await until(() => received.includes('after restart'));
  detach();
  assert.deepEqual(received, [...Array.from({ length: 500 }, (_, i) => 'entry ' + (i + 200)), 'after restart']);
  const original = await buffer(snapshot.stream);
  assert.equal(original.length, snapshot.bytes);
  assert.equal(original.toString().split('\n').at(-2), 'entry 699');
  assert.equal(await store.openDownload('../manager.log'), null);
});

test('lowering active size compresses a single text entry and pruning to zero discards future rotations', async t => {
  const dir = await setup(t);
  const store = new ManagerLogStore(dir, defaults);
  await store.start();
  t.after(() => store.close());
  const lines: string[] = [];
  const off = await store.follow(batch => lines.push(...batch));
  const line = 'x'.repeat(40_000);
  for (let i = 0; i < 30; i++) {
    store.append(line, 'debug');
    await until(() => lines.length === i + 1);
  }
  await store.setRetention({ ...defaults, maxMB: 1 });
  await until(async () => (await store.list()).length === 1);
  const [archive] = await store.list();
  const download = await store.openDownload(archive.name);
  assert.ok(download);
  const zip = new AdmZip(await buffer(download.stream));
  const entries = zip.getEntries();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].entryName, 'manager.log');
  assert.equal(entries[0].getData().toString(), (line + '\n').repeat(30));
  assert.ok(archive.start <= archive.end);
  assert.equal(archive.bytes, download.bytes);

  await store.setRetention({ days: 1, maxMB: 1, archives: 0 });
  assert.deepEqual(await store.list(), []);
  assert.equal(await store.openDownload(archive.name), null);
  for (let i = 0; i < 26; i++) {
    store.append(line, 'info');
    await until(() => lines.length === 31 + i);
  }
  store.append('still following', 'info');
  await until(() => lines.at(-1) === 'still following');
  off();
  const active = await store.openDownload('active');
  assert.ok(active);
  assert.ok(active.bytes < 100_000);
  await buffer(active.stream);
  assert.deepEqual(await store.list(), []);
});

test('an old active file rotates on restart and an interrupted ZIP is rebuilt from its closed log', async t => {
  const dir = await setup(t);
  const start = Date.now() - 10 * 86400_000;
  const end = start + 1000;
  const stem = 'manager-' + start + '-' + end + '-12345678-1234-4123-8123-123456789abc';
  await writeFile(path.join(dir, stem + '.pending'), 'previous rotation\n');
  await writeFile(path.join(dir, stem + '.zip.tmp'), 'partial ZIP');
  await writeFile(path.join(dir, 'active-' + end + '.log'), 'before restart\n');
  const store = new ManagerLogStore(dir, defaults);
  await store.start();
  t.after(() => store.close());
  await until(async () => (await store.list()).length === 2);
  const contents = [];
  for (const a of await store.list()) {
    const file = await store.openDownload(a.name);
    assert.ok(file);
    contents.push(new AdmZip(await buffer(file.stream)).getEntries()[0].getData().toString());
  }
  assert.deepEqual(contents.sort(), ['before restart\n', 'previous rotation\n']);
  assert.equal((await readdir(dir)).some(n => /pending$|tmp$/.test(n)), false);
});

test('a failed directory recovers and overload keeps warning messages ahead of queued debug detail', async t => {
  const dir = await setup(t);
  const logDir = path.join(dir, 'logs');
  await writeFile(logDir, 'temporarily unavailable');
  const store = new ManagerLogStore(logDir, defaults);
  await store.start();
  t.after(() => store.close());
  assert.ok(store.error);
  const detail = 'd'.repeat(8_000);
  for (let i = 0; i < 1000; i++) store.append(detail, 'debug');
  store.append('important warning', 'warn');
  await rm(logDir);
  await until(async () => {
    if (store.error) return false;
    const file = await store.openDownload('active');
    return file !== null && (await buffer(file.stream)).includes('important warning');
  });
  const [active] = (await readdir(logDir)).filter(n => n.endsWith('.log'));
  const content = await readFile(path.join(logDir, active), 'utf8');
  assert.match(content, /omitted/i);
  assert.ok(content.length < 2_000_000);
});

test('recovery recognizes an already published ZIP even if its closed log cannot be compressed again', async t => {
  const dir = await setup(t);
  const stem = 'manager-1000-2000-12345678-1234-4123-8123-123456789abc';
  const zip = new AdmZip();
  zip.addFile('manager.log', Buffer.from('original\n'));
  await writeFile(path.join(dir, stem + '.zip'), zip.toBuffer());
  await writeFile(path.join(dir, stem + '.pending'), 'stale copy');
  const store = new ManagerLogStore(dir, defaults);
  await store.start();
  t.after(() => store.close());
  await until(async () => !(await readdir(dir)).includes(stem + '.pending'));
  const download = await store.openDownload(stem + '.zip');
  assert.ok(download);
  assert.equal(new AdmZip(await buffer(download.stream)).getEntries()[0].getData().toString(), 'original\n');
});

test('boot uses persisted retention before touching old logs and keeps early startup entries', async t => {
  const dir = await setup(t);
  await writeFile(path.join(dir, 'active-' + (Date.now() - 10 * 86400_000) + '.log'), 'prior build\n');
  const store = new ManagerLogStore(dir, defaults);
  store.append('early startup', 'info');
  await store.start({ days: 365, maxMB: 1_000_000, archives: 90 });
  await store.close();
  const logs = await readdir(dir);
  assert.equal(logs.length, 1);
  assert.equal(await readFile(path.join(dir, logs[0]), 'utf8'), 'prior build\nearly startup\n');
});

test('a partial append followed by ENOSPC replays the batch once and clears the panel error', async t => {
  const dir = await setup(t);
  const name = 'active-' + Date.now() + '.log';
  const previous = ('x'.repeat(9_999) + '\n').repeat(99); // 990,000 bytes committed.
  const retry = 'r'.repeat(40_000);
  await writeFile(path.join(dir, name), previous);
  const store = new ManagerLogStore(dir, defaults);
  await store.start();
  t.after(() => store.close());
  const handle = await open(path.join(dir, name), 'r');
  const proto = Object.getPrototypeOf(handle);
  const original = proto.write;
  await handle.close();
  let calls = 0;
  const fault = t.mock.method(proto, 'write', async function (this: typeof handle, data: Buffer, offset: number, length: number, position: number) {
    if (++calls === 1) return original.call(this, data, offset, 5, position);
    throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
  });
  const seen: string[] = [];
  await store.follow(lines => seen.push(...lines));
  seen.length = 0;
  store.append(retry, 'warn');
  await until(() => !!store.error);
  assert.deepEqual(seen, []);
  const snapshot = await store.openDownload('active');
  assert.ok(snapshot);
  assert.equal((await buffer(snapshot.stream)).toString(), previous);
  fault.mock.restore();
  await store.setRetention({ ...defaults, maxMB: 1 });
  store.append('after error', 'info');
  await until(() => !store.error && seen.length === 2);
  assert.deepEqual(seen, [retry, 'after error']);
  await until(async () => (await store.list()).length === 1);
  const [archive] = await store.list();
  const zipped = await store.openDownload(archive.name);
  assert.ok(zipped);
  assert.equal(new AdmZip(await buffer(zipped.stream)).getEntries()[0].getData().toString(), previous);
  const [active] = (await readdir(dir)).filter(n => n.endsWith('.log'));
  assert.equal(await readFile(path.join(dir, active), 'utf8'), retry + '\nafter error\n');
});

test('a failed compressor holds one closed file while the next active file reaches its size limit', async t => {
  const dir = await setup(t);
  const stem = 'manager-1000-2000-12345678-1234-4123-8123-123456789abc';
  await writeFile(path.join(dir, stem + '.pending'), 'closed record\n');
  const temporary = path.join(dir, stem + '.zip.tmp');
  await mkdir(temporary); // Simulate an unwritable compression destination.
  const store = new ManagerLogStore(dir, { ...defaults, maxMB: 1 });
  await store.start();
  t.after(() => store.close());
  await until(() => !!store.error);
  const detail = 'x'.repeat(40_000);
  let seen = 0;
  await store.follow(lines => { seen += lines.length; });
  for (let i = 0; i < 24; i++) {
    store.append(detail, 'debug');
    await until(() => seen === i + 1);
  }
  store.append('x'.repeat(39_965), 'info'); // Leave only ten bytes in the active file.
  await until(() => seen === 25);
  store.append(detail, 'debug');
  for (let i = 0; i < 1000; i++) store.append(detail, 'debug');
  store.append('after storm', 'warn');
  const download = await store.openDownload('active');
  assert.ok(download);
  assert.equal((await buffer(download.stream)).length, 999_990);
  assert.equal((await readdir(dir)).filter(n => n.endsWith('.pending')).length, 1);
  await rm(temporary, { recursive: true });
  await until(async () => (await store.list()).length >= 2 && !store.error);
  await store.close();
  const remaining = [];
  for (const a of await store.list()) {
    const file = await store.openDownload(a.name);
    assert.ok(file);
    remaining.push(new AdmZip(await buffer(file.stream)).getEntries()[0].getData().toString());
  }
  const [active] = (await readdir(dir)).filter(n => n.endsWith('.log'));
  remaining.push(await readFile(path.join(dir, active), 'utf8'));
  assert.match(remaining.join(''), /after storm/);
  assert.match(remaining.join(''), /omitted/i);
});

test('an expired empty file keeps its first new record, including after restart', async t => {
  for (const archives of [0, 3]) {
    const dir = await setup(t);
    await writeFile(path.join(dir, 'active-' + (Date.now() - 3 * 86400_000) + '.log'), '');
    const retention = { ...defaults, days: 1, archives };
    const first = new ManagerLogStore(dir, retention);
    first.append('current build starting', 'info');
    await first.start();
    await first.close();
    const restarted = new ManagerLogStore(dir, retention);
    await restarted.start();
    try {
      const active = await restarted.openDownload('active');
      assert.ok(active);
      assert.equal((await buffer(active.stream)).toString(), 'current build starting\n');
      assert.deepEqual(await restarted.list(), []);
    } finally { await restarted.close(); }
  }
});

test('an idle active file rotates when its persisted age crosses the configured deadline', async t => {
  const dir = await setup(t);
  const start = Date.now() - 86_400_000 + 300;
  await writeFile(path.join(dir, 'active-' + start + '.log'), 'quiet manager\n');
  const store = new ManagerLogStore(dir, { ...defaults, days: 1 });
  await store.start();
  t.after(() => store.close());
  await until(async () => (await store.list()).length === 1);
  const [archive] = await store.list();
  assert.equal(archive.start, start);
  assert.ok(archive.end - start >= 86_400_000);
});

test('restart trims a partial UTF-8 record before appending and preserves multibyte tail lines across read chunks', async t => {
  const dir = await setup(t);
  const active = path.join(dir, 'active-' + Date.now() + '.log');
  const lines = Array.from({ length: 565 }, (_, i) => '記'.repeat(101) + i);
  await writeFile(active, Buffer.concat([Buffer.from(lines.join('\n') + '\nunfinished'), Buffer.from([0xe2, 0x82])]));
  const store = new ManagerLogStore(dir, defaults);
  await store.start();
  const tail: string[] = [];
  await store.follow(batch => tail.push(...batch));
  store.append('new build', 'info');
  await store.close();
  assert.deepEqual(tail, [...lines.slice(-500), 'new build']);
  assert.equal(await readFile(active, 'utf8'), lines.join('\n') + '\nnew build\n');
});

test('concurrent shutdowns finish together after queued writes reach disk', async t => {
  const dir = await setup(t);
  const store = new ManagerLogStore(dir, defaults);
  await store.start();
  store.append('last record', 'warn');
  const start = Date.now();
  await Promise.all([store.close(), store.close()]);
  assert.ok(Date.now() - start < 2000, 'a second close should join the current shutdown');
  const [name] = await readdir(dir);
  assert.equal(await readFile(path.join(dir, name), 'utf8'), 'last record\n');
});

test('boot reads only the trailing record until a viewer requests the tail', async t => {
  const dir = await setup(t);
  const file = path.join(dir, 'active-' + Date.now() + '.log');
  const detail = 'z'.repeat(4095) + '\n';
  await writeFile(file, detail.repeat(501));
  const handle = await open(file, 'r');
  const proto = Object.getPrototypeOf(handle);
  const original = proto.read;
  await handle.close();
  let bytesRead = 0;
  t.mock.method(proto, 'read', async function(this: typeof handle, ...args: unknown[]) {
    const result = await original.apply(this, args);
    bytesRead += result.bytesRead;
    return result;
  });
  const store = new ManagerLogStore(dir, defaults);
  await store.start();
  t.after(() => store.close());
  assert.ok(bytesRead <= 65536, 'boot should not preload megabytes of viewer history');
  const lines: string[] = [];
  await store.follow(batch => lines.push(...batch));
  assert.equal(lines.length, 500);
  assert.equal(lines[499], detail.trimEnd());
});

test('failed archive pruning leaves the active writer operational and retries after a cooldown', async t => {
  const dir = await setup(t);
  const archive = path.join(dir, 'manager-1000-2000-12345678-1234-4123-8123-123456789abc.zip');
  await writeFile(archive, 'archive');
  await writeFile(path.join(dir, 'manager-3000-4000-12345678-1234-4123-8123-123456789abc.zip'), 'newer');
  await writeFile(path.join(dir, 'active-' + Date.now() + '.log'), ('x'.repeat(9999) + '\n').repeat(99));
  const unlink = fs.rm;
  const attempts: number[] = [];
  let blocked = true;
  const fault = t.mock.method(fs, 'rm', async (file: string, ...args: []) => {
    if (file === archive && blocked) {
      attempts.push(Date.now());
      throw Object.assign(new Error('read-only archive'), { code: 'EACCES' });
    }
    return unlink(file, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { fault.mock.restore(); syncBuiltinESMExports(); });
  const store = new ManagerLogStore(dir, defaults);
  await store.start();
  t.after(() => store.close());
  const seen: string[] = [];
  await store.follow(lines => seen.push(...lines));
  seen.length = 0;
  await store.setRetention({ ...defaults, maxMB: 1, archives: 1 });
  assert.ok(store.error);
  for (let i = 0; i < 4; i++) {
    store.append('active ' + i, 'warn');
    await until(() => seen.length === i + 1);
  }
  assert.match(store.error!, /cleanup|prun/i);
  // A slow machine may reach the next retry, but the messages in between don't cause one.
  assert.ok(attempts.every((at, i) => i === 0 || at - attempts[i - 1] >= 1000), `tried at ${attempts}`);
  store.append('overflow'.repeat(4000), 'warn');
  const capped = await store.openDownload('active');
  assert.ok(capped);
  assert.equal(capped.bytes, 990_036);
  await buffer(capped.stream);
  assert.equal((await store.list()).length, 2);
  assert.equal(seen.length, 4);
  // No new ZIP is needed with retention zero, even while old ZIP removal is blocked.
  await store.setRetention({ ...defaults, maxMB: 1, archives: 0 });
  await until(() => seen.length === 5);
  blocked = false;
  await until(async () => !store.error && (await store.list()).length === 0);
});

test('failure to discard a published ZIP source on restart leaves the writable active file available', async t => {
  const dir = await setup(t);
  const base = path.join(dir, 'manager-1000-2000-12345678-1234-4123-8123-123456789abc');
  await writeFile(base + '.zip', 'published');
  await writeFile(base + '.pending', 'held source');
  const unlink = fs.rm;
  let blocked = true;
  const fault = t.mock.method(fs, 'rm', async (file: string, ...args: []) => {
    if (blocked && file === base + '.pending') throw Object.assign(new Error(), { code: 'EACCES' });
    return unlink(file, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { fault.mock.restore(); syncBuiltinESMExports(); });
  const store = new ManagerLogStore(dir, defaults);
  await store.start();
  t.after(() => store.close());
  await until(() => !!store.error);
  const seen: string[] = [];
  await store.follow(lines => seen.push(...lines));
  store.append('after restart', 'info');
  await until(() => seen.length === 1);
  blocked = false;
  await until(() => !store.error);
  assert.equal(await readFile(base + '.zip', 'utf8'), 'published');
});

test('a retained startup failure rotates before replay at the size cap and clears only after durable append', async t => {
  const dir = await setup(t);
  const { writeStartupFailure, readStartupFailure } = await import('../src/services/managerLogStartupFailure.js');
  await writeStartupFailure(dir, 'fixture', 'Error at db/index.ts:1:1');
  const diagnostic = await readStartupFailure(dir);
  assert.ok(diagnostic);
  const active = path.join(dir, 'active-' + Date.now() + '.log');
  await writeFile(active, ('x'.repeat(9999) + '\n').repeat(99) + 'z'.repeat(9997) + '\n');
  const store = new ManagerLogStore(dir, { ...defaults, maxMB: 1 });
  store.append('current build', 'info');
  await store.start();
  await store.close();
  const [name] = (await readdir(dir)).filter(n => n.endsWith('.log') && n.startsWith('active-'));
  assert.equal(await readFile(path.join(dir, name), 'utf8'), diagnostic + '\ncurrent build\n');
  assert.equal(await readStartupFailure(dir), null);
});

test('replay after a crash between append and cleanup preserves just one startup failure', async t => {
  const dir = await setup(t);
  const { writeStartupFailure, readStartupFailure } = await import('../src/services/managerLogStartupFailure.js');
  await writeStartupFailure(dir, 'fixture', 'Error at db/index.ts:1:1');
  const diagnostic = await readStartupFailure(dir);
  assert.ok(diagnostic);
  const active = path.join(dir, 'active-' + Date.now() + '.log');
  await writeFile(active, 'previous record\n' + diagnostic + '\n');
  const store = new ManagerLogStore(dir, defaults);
  store.append('current build', 'info');
  await store.start();
  await store.close();
  assert.equal(await readFile(active, 'utf8'), 'previous record\n' + diagnostic + '\ncurrent build\n');
  assert.equal(await readStartupFailure(dir), null);
});

test('a failed disk sync leaves the startup diagnostic recoverable until the writer retries', async t => {
  const dir = await setup(t);
  const { writeStartupFailure, readStartupFailure } = await import('../src/services/managerLogStartupFailure.js');
  await writeStartupFailure(dir, 'fixture', 'Error at db/index.ts:1:1');
  const diagnostic = await readStartupFailure(dir);
  assert.ok(diagnostic);
  const active = path.join(dir, 'active-' + Date.now() + '.log');
  const handle = await open(active, 'wx');
  const proto = Object.getPrototypeOf(handle);
  await handle.close();
  const fault = t.mock.method(proto, 'datasync', async () => { throw Object.assign(new Error(), { code: 'EIO' }); });
  const store = new ManagerLogStore(dir, defaults);
  await store.start();
  t.after(() => store.close());
  assert.match(store.error!, /EIO/);
  assert.equal(await readStartupFailure(dir), diagnostic);
  fault.mock.restore();
  await until(async () => !store.error && await readStartupFailure(dir) === null);
  const content = await readFile(active, 'utf8');
  assert.equal(content, diagnostic + '\n');
});

for (const rotated of [false, true]) {
  test('a blocked startup-marker unlink cannot replay the same diagnostic after ' + (rotated ? 'rotation' : 'later appends'), async t => {
    const dir = await setup(t);
    const { writeStartupFailure, readStartupFailure, startupFailureName } = await import('../src/services/managerLogStartupFailure.js');
    await writeStartupFailure(dir, 'old-build', 'startup failed');
    const diagnostic = await readStartupFailure(dir);
    assert.ok(diagnostic);
    const original = fs.rm;
    const marker = path.join(dir, startupFailureName);
    const fault = t.mock.method(fs, 'rm', async (file: string, ...args: []) => {
      if (file === marker) throw Object.assign(new Error('deletion denied'), { code: 'EACCES' });
      return original(file, ...args);
    });
    syncBuiltinESMExports();
    t.after(() => { fault.mock.restore(); syncBuiltinESMExports(); });

    const first = new ManagerLogStore(dir, { ...defaults, maxMB: 1 });
    await first.start();
    first.append('ordinary message after recovery', 'info');
    if (rotated) {
      const detail = 'x'.repeat(50_000);
      let count = 0;
      await first.follow(lines => { count += lines.filter(line => line === detail).length; });
      for (let i = 0; i < 21; i++) {
        first.append(detail, 'info');
        await until(() => count === i + 1);
      }
    }
    await first.close();
    if (rotated) assert.equal((await first.list()).length, 1);

    const second = new ManagerLogStore(dir, defaults);
    second.append('following restart', 'info');
    await second.start();
    await second.close();
    const archives: string[] = [];
    for (const archive of await second.list()) {
      const file = await second.openDownload(archive.name);
      assert.ok(file);
      archives.push(new AdmZip(await buffer(file.stream)).getEntries()[0].getData().toString());
    }
    const [active] = (await readdir(dir)).filter(n => n.startsWith('active-'));
    const history = archives.concat(await readFile(path.join(dir, active), 'utf8')).join('').split('\n');
    assert.ok(history.includes('ordinary message after recovery'));
    assert.ok(history.includes('following restart'));
    assert.equal(history.filter(line => line === diagnostic).length, 1);
    assert.equal(await readStartupFailure(dir), null);
  });
}

test('a read-only startup marker waits for a writable replacement while ordinary log records continue', async t => {
  const dir = await setup(t);
  const { writeStartupFailure, readStartupFailure, startupFailureName } = await import('../src/services/managerLogStartupFailure.js');
  const { constants } = await import('node:fs');
  const marker = path.join(dir, startupFailureName);
  await writeStartupFailure(dir, 'restored-build', 'failure to recover');
  const diagnostic = await readStartupFailure(dir);
  assert.ok(diagnostic);
  const originalInode = (await fs.stat(marker)).ino;
  const openFile = fs.open;
  const renameFile = fs.rename;
  const openFault = t.mock.method(fs, 'open', async (file: string, flags: number, mode: number) => {
    if (file === marker && (flags & constants.O_RDWR) && (await fs.stat(file)).ino === originalInode) {
      throw Object.assign(new Error('marker is read-only'), { code: 'EACCES' });
    }
    return openFile(file, flags, mode);
  });
  let directoryWritable = false;
  const renameFault = t.mock.method(fs, 'rename', async (source: string, dest: string) => {
    if (dest === marker && !directoryWritable) throw Object.assign(new Error('replacement denied'), { code: 'EACCES' });
    return renameFile(source, dest);
  });
  syncBuiltinESMExports();
  t.after(() => { openFault.mock.restore(); renameFault.mock.restore(); syncBuiltinESMExports(); });

  const store = new ManagerLogStore(dir, defaults);
  store.append('ordinary startup', 'info');
  await store.start();
  t.after(() => store.close());
  assert.match(store.error!, /EACCES/);
  const lines: string[] = [];
  await store.follow(batch => lines.push(...batch));
  assert.deepEqual(lines, ['ordinary startup']);
  assert.equal(await readStartupFailure(dir), diagnostic);
  directoryWritable = true;
  // The line shows before the marker is cleared, so wait for both.
  await until(async () => !store.error && lines.includes(diagnostic) && await readStartupFailure(dir) === null);
  assert.deepEqual(lines, ['ordinary startup', diagnostic]);
});

test('cleanup removes the synced diagnostic marker if its inode cannot be truncated', async t => {
  const dir = await setup(t);
  const { writeStartupFailure, claimStartupFailure, clearStartupFailure, readStartupFailure } =
    await import('../src/services/managerLogStartupFailure.js');
  await writeStartupFailure(dir, 'old-build', 'startup failed');
  const marker = await claimStartupFailure(dir);
  assert.ok(marker);
  t.after(() => marker.handle.close());
  t.mock.method(marker.handle, 'truncate', async () => {
    throw Object.assign(new Error('I/O error'), { code: 'EIO' });
  });
  await clearStartupFailure(dir, marker.handle);
  assert.equal(await readStartupFailure(dir), null);
});
