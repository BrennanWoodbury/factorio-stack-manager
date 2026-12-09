import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import yazl from 'yazl';
import { buffer } from 'node:stream/consumers';
import { readModZipInfo } from '../src/services/modArchive.js';
import type { ServerRow } from '../src/db/models.js';

/**
 * A mod list is written before its downloads run, so a failure part-way leaves
 * mods enabled with no zips — a server that refuses to start and can only be
 * fixed by re-saving the list by hand. These cover finding that state and
 * healing it.
 */
process.env.ADMIN_PASSWORD ??= 'test-only';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ftm-ondemand-'));
const { ModService } = await import('../src/services/modService.js');
const { serverFiles } = await import('../src/services/serverFiles.js');

function installZip(serverId: string, name: string, version = '1.0.0'): void {
  const dir = serverFiles.modsDir(serverId);
  fs.mkdirSync(dir, { recursive: true });
  const zip = new AdmZip();
  zip.addFile(
    `${name}_${version}/info.json`,
    Buffer.from(JSON.stringify({ name, version, factorio_version: '2.0', dependencies: ['base'] })),
  );
  zip.writeZip(path.join(dir, `${name}_${version}.zip`));
}

function server(id: string): ServerRow {
  serverFiles.ensureDirs(id);
  return { id, factorio_tag: '' } as ServerRow;
}

test('mods enabled with no zip on disk are the missing ones', () => {
  const mods = new ModService(undefined as never);
  const id = 'srv-missing';
  server(id);
  installZip(id, 'flib');
  serverFiles.writeModList(id, [
    { name: 'base', enabled: true },
    { name: 'space-age', enabled: true },
    { name: 'flib', enabled: true },
    { name: 'Milestones', enabled: true },
    { name: 'RateCalculator', enabled: false },
  ]);

  assert.deepEqual(
    mods.missingMods(id),
    ['Milestones'],
    'base and space-age ship in the image; flib is installed; a disabled mod is not needed',
  );
});

test('nothing is missing when every enabled mod is present', () => {
  const mods = new ModService(undefined as never);
  const id = 'srv-complete';
  server(id);
  installZip(id, 'flib');
  serverFiles.writeModList(id, [
    { name: 'base', enabled: true },
    { name: 'flib', enabled: true },
  ]);

  assert.deepEqual(mods.missingMods(id), []);
});

test('downloadMissing reports every failure rather than stopping at the first', async () => {
  // Without credentials each download fails the same way — which is exactly the
  // case that needs all of them named, not just the first.
  const mods = new ModService({
    prepare: () => ({ get: () => undefined, all: () => [], run: () => undefined }),
  } as never);
  const id = 'srv-nofetch';
  server(id);
  serverFiles.writeModList(id, [
    { name: 'base', enabled: true },
    { name: 'Milestones', enabled: true },
    { name: 'RateCalculator', enabled: true },
  ]);

  const failures = await mods.downloadMissing({ id, factorio_tag: '' } as ServerRow);

  assert.deepEqual(
    failures.map((f) => f.name),
    ['Milestones', 'RateCalculator'],
  );
  assert.match(failures[0].error, /Factorio\.com account is required/);
});

test('downloadMissing does nothing when there is nothing to fetch', async () => {
  const mods = new ModService(undefined as never);
  const id = 'srv-nothing';
  server(id);
  installZip(id, 'flib');
  serverFiles.writeModList(id, [
    { name: 'base', enabled: true },
    { name: 'flib', enabled: true },
  ]);

  // No DB access, no network: with nothing missing neither is reached.
  assert.deepEqual(await mods.downloadMissing({ id, factorio_tag: '' } as ServerRow), []);
});

test('a corrupt zip counts as missing, so the mod is re-fetched rather than trusted', () => {
  const mods = new ModService(undefined as never);
  const id = 'srv-corrupt';
  server(id);
  fs.writeFileSync(path.join(serverFiles.modsDir(id), 'flib_1.0.0.zip'), 'not a zip');
  serverFiles.writeModList(id, [
    { name: 'base', enabled: true },
    { name: 'flib', enabled: true },
  ]);

  assert.deepEqual(mods.missingMods(id), ['flib']);
});

function modArchive(name: string, version: string, description = ''): Buffer {
  const zip = new AdmZip();
  zip.addFile('info.json', Buffer.from(JSON.stringify({ name, version, description })));
  return zip.toBuffer();
}

test('upload replacement retains other mods and rejects invalid metadata before changing files', () => {
  const mods = new ModService(undefined as never);
  const id = 'srv-upload';
  server(id);
  installZip(id, 'sample');
  installZip(id, 'sample_tools');
  const dir = serverFiles.modsDir(id);
  const before = fs.readdirSync(dir).sort();
  for (const data of [modArchive('folder/name', '1.0.0'), modArchive('sample', 'bad version'),
    modArchive('sample', '2.0.0', 'a'.repeat(1024 * 1024))]) {
    assert.throws(() => mods.uploadModZip(id, data), /valid Factorio mod zip/);
    assert.deepEqual(fs.readdirSync(dir).sort(), before);
  }
  const updated = modArchive('sample', '2.0.0');
  mods.uploadModZip(id, updated);
  assert.ok(fs.existsSync(path.join(dir, 'sample_tools_1.0.0.zip')));
  assert.ok(!fs.existsSync(path.join(dir, 'sample_1.0.0.zip')));
  assert.deepEqual(fs.readFileSync(path.join(dir, 'sample_2.0.0.zip')), updated);
});

test('portal downloads verify the release filename and manifest before replacing the installed version', async t => {
  const { openDb } = await import('../src/db/index.js');
  const { setFactorioAccount } = await import('../src/services/factorioAccount.js');
  const db = openDb(':memory:');
  t.after(() => db.close());
  setFactorioAccount(db, { username: 'test', token: 'test' });
  const mods = new ModService(db);
  const row = server('srv-download');
  const release = { version: '2.0.0', download_url: '/download/sample/2', file_name: 'other_2.0.0.zip' };
  t.mock.method(mods, 'getRelease', async () => release);
  const dir = serverFiles.modsDir(row.id);
  installZip(row.id, 'sample');
  const before = fs.readdirSync(dir).sort();
  let data = modArchive('other', '2.0.0');
  const download = t.mock.method(globalThis, 'fetch', async () => new Response(new Uint8Array(data)));
  await assert.rejects(mods.downloadMod(row, 'sample'), /filename/);
  assert.equal(download.mock.callCount(), 0);
  release.file_name = 'sample_2.0.0.zip';
  release.download_url = 'https://example.invalid/download/sample/2';
  await assert.rejects(mods.downloadMod(row, 'sample'), /download URL/);
  assert.equal(download.mock.callCount(), 0);
  release.download_url = '/download/sample/2';
  await assert.rejects(mods.downloadMod(row, 'sample'), /does not match/);
  assert.deepEqual(fs.readdirSync(dir).sort(), before);
  data = modArchive('sample', '2.0.0');
  assert.equal(await mods.downloadMod(row, 'sample'), '2.0.0');
  assert.deepEqual(fs.readFileSync(path.join(dir, release.file_name)), data);
  assert.ok(!fs.existsSync(path.join(dir, 'sample_1.0.0.zip')));
});

test('accepts one package-level manifest and ignores deeper assets', () => {
  const info = Buffer.from(JSON.stringify({ name: "Décor's Pack", version: '1.2.3' }));
  const archive = (names: string[]) => {
    const zip = new AdmZip();
    for (const name of names) zip.addFile(name, info);
    return zip.toBuffer();
  };
  assert.throws(() => readModZipInfo(archive(['assets/examples/info.json'])), /single package-level/);
  assert.throws(() => readModZipInfo(archive(['folder/info.json', 'other/info.json'])), /single package-level/);
  assert.throws(() => readModZipInfo(archive(['info.json', 'other/info.json'])), /Conflicting/);
  for (const names of [['info.json'], ['arbitrary-folder/info.json', 'arbitrary-folder/scenario/info.json']]) {
    assert.equal(readModZipInfo(archive(names)).name, "Décor's Pack");
  }
});

test('reads a ZIP64 package on disk without loading unrelated assets', async t => {
  const id = 'srv-ranges';
  const dir = serverFiles.modsDir(server(id).id);
  const file = path.join(dir, 'range_1.0.0.zip');
  const zip = new yazl.ZipFile();
  zip.addBuffer(Buffer.alloc(512 * 1024, 42), 'range/assets.dat', { compress: false });
  zip.addBuffer(Buffer.from(JSON.stringify({ name: 'range', version: '1.0.0' })), 'range/info.json', { forceZip64Format: true });
  const content = buffer(zip.outputStream);
  zip.end({ forceZip64Format: true });
  fs.writeFileSync(file, await content);
  const reads = t.mock.method(fs, 'readSync');
  assert.equal(readModZipInfo(file).name, 'range');
  const bytes = reads.mock.calls.reduce((sum, call) => sum + call.result, 0);
  assert.ok(bytes > 0 && bytes < 128 * 1024, 'assets should be skipped during manifest inspection');
});

test('list update failure keeps previous archives and removes unpublished replacements', t => {
  const id = 'srv-list-failure';
  const mods = new ModService(undefined as never);
  const dir = serverFiles.modsDir(server(id).id);
  const filename = path.join(dir, 'sample_1.0.0.zip');
  installZip(id, 'sample');
  const original = fs.readFileSync(filename);
  t.mock.method(serverFiles, 'writeModList', () => { throw new Error('list update failed'); });
  for (const version of ['1.0.0', '2.0.0']) {
    assert.throws(() => mods.uploadModZip(id, modArchive('sample', version)), /list update failed/);
    assert.deepEqual(fs.readdirSync(dir), ['sample_1.0.0.zip']);
    assert.deepEqual(fs.readFileSync(filename), original);
  }
});

test('installation preserves disabled entries and archives belonging to a different mod', () => {
  const id = 'srv-mislabeled';
  const dir = serverFiles.modsDir(server(id).id);
  const mods = new ModService(undefined as never);
  serverFiles.writeModList(id, [{ name: 'sample', enabled: false }]);
  const other = modArchive('different', '1.0.0');
  fs.writeFileSync(path.join(dir, 'sample_1.0.0.zip'), other);
  assert.throws(() => mods.uploadModZip(id, modArchive('sample', '1.0.0')), /different mod/);
  mods.uploadModZip(id, modArchive('sample', '2.0.0'));
  assert.deepEqual(fs.readFileSync(path.join(dir, 'sample_1.0.0.zip')), other);
  assert.deepEqual(mods.installedMods(id).map(m => m.name), ['sample']);
  assert.deepEqual(serverFiles.readModList(id).find(m => m.name === 'sample'), { name: 'sample', enabled: false });
});

test('rejects a manifest whose actual length disagrees with its directory', () => {
  const zip = modArchive('sample', '1.0.0');
  const entry = zip.readUInt32LE(zip.length - 22 + 16);
  assert.equal(zip.readUInt32LE(entry), 0x02014b50);
  zip.writeUInt32LE(zip.readUInt32LE(entry + 24) - 1, entry + 24);
  assert.throws(() => readModZipInfo(zip));
});
