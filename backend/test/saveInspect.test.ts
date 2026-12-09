import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import AdmZip from 'adm-zip';
import {
  parseSaveHeader,
  readSaveHeader,
  portalModsFor,
  bundledModsFor,
  gameModeForSave,
  type SaveMod,
} from '../src/services/saveInspect.js';

/**
 * Build a `level-init.dat` header the way Factorio writes one. The byte layout here
 * was derived from real 2.0.77 saves (see the parser's doc comment); `fixedWidth`
 * lets a test simulate a future release changing the fixed block's size.
 */
function buildHeader(
  opts: {
    version?: [number, number, number, number];
    campaign?: string;
    scenario?: string;
    baseMod?: string;
    mods?: SaveMod[];
    fixedWidth?: number;
  } = {},
): Buffer {
  const {
    version = [2, 0, 77, 0],
    campaign = '',
    scenario = 'freeplay',
    baseMod = 'base',
    mods = [{ name: 'base', version: '2.0.77' }],
    fixedWidth = 20,
  } = opts;

  const parts: Buffer[] = [];
  const v = Buffer.alloc(8);
  version.forEach((n, i) => v.writeUInt16LE(n, i * 2));
  parts.push(v);
  parts.push(Buffer.from([0])); // flag

  const str = (s: string) => Buffer.concat([Buffer.from([s.length]), Buffer.from(s, 'utf8')]);
  parts.push(str(campaign), str(scenario), str(baseMod));
  parts.push(Buffer.alloc(fixedWidth)); // fixed scenario/difficulty block

  parts.push(Buffer.from([mods.length])); // mod count
  for (const m of mods) {
    parts.push(str(m.name));
    parts.push(Buffer.from(m.version.split('.').map(Number)));
    parts.push(Buffer.alloc(4)); // crc32
  }
  // Trailing map data — the parser must not depend on the header ending here.
  parts.push(Buffer.alloc(64, 0xab));
  return Buffer.concat(parts);
}

/** Write a save zip to disk with each entry under the save's folder, as Factorio does. */
function writeSave(entries: Record<string, Buffer>, stored = false): string {
  const zip = new AdmZip();
  for (const [name, data] of Object.entries(entries)) {
    const filename = 'my-world/' + name;
    zip.addFile(filename, data);
    if (stored) zip.getEntry(filename)!.header.method = 0;
  }
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fsm-save-inspect-')), 'my-world.zip');
  zip.writeZip(file);
  return file;
}

test('reads game version, scenario and mods from a header', () => {
  const buf = buildHeader({
    mods: [
      { name: 'base', version: '2.0.77' },
      { name: 'space-age', version: '2.0.77' },
      { name: 'hdrprobe', version: '3.7.11' },
    ],
  });
  const h = parseSaveHeader(buf);
  assert.equal(h.gameVersion, '2.0.77');
  assert.equal(h.scenario, 'freeplay');
  assert.deepEqual(h.mods, [
    { name: 'base', version: '2.0.77' },
    { name: 'space-age', version: '2.0.77' },
    { name: 'hdrprobe', version: '3.7.11' },
  ]);
});

test('a vanilla save reports only base', () => {
  const h = parseSaveHeader(buildHeader());
  assert.deepEqual(h.mods, [{ name: 'base', version: '2.0.77' }]);
  assert.deepEqual(portalModsFor(h), []);
  assert.deepEqual(bundledModsFor(h), []);
});

test('variable-length scenario names do not shift the parse', () => {
  const h = parseSaveHeader(
    buildHeader({
      scenario: 'a-much-longer-scenario-name',
      mods: [
        { name: 'base', version: '2.0.77' },
        { name: 'krastorio2', version: '1.3.24' },
      ],
    }),
  );
  assert.equal(h.scenario, 'a-much-longer-scenario-name');
  assert.deepEqual(
    h.mods.map((m) => m.name),
    ['base', 'krastorio2'],
  );
});

test('recovers when the fixed block changes width (future Factorio release)', () => {
  const h = parseSaveHeader(
    buildHeader({
      fixedWidth: 26,
      mods: [
        { name: 'base', version: '2.1.0' },
        { name: 'somemod', version: '1.0.0' },
      ],
    }),
  );
  assert.deepEqual(
    h.mods.map((m) => m.name),
    ['base', 'somemod'],
  );
});

test('splits bundled expansion mods from portal mods', () => {
  const h = parseSaveHeader(
    buildHeader({
      mods: [
        { name: 'base', version: '2.0.77' },
        { name: 'space-age', version: '2.0.77' },
        { name: 'quality', version: '2.0.77' },
        { name: 'krastorio2', version: '1.3.24' },
        { name: 'aai-industry', version: '0.5.19' },
      ],
    }),
  );
  assert.deepEqual(bundledModsFor(h), ['space-age', 'quality']);
  assert.deepEqual(portalModsFor(h), [
    { name: 'krastorio2', version: '1.3.24' },
    { name: 'aai-industry', version: '0.5.19' },
  ]);
});

test('rejects a buffer that is not a save header', () => {
  assert.throws(() => parseSaveHeader(Buffer.alloc(400, 0x7f)), /could not locate the mod list/);
});

test('rejects a truncated header', () => {
  assert.throws(() => parseSaveHeader(Buffer.alloc(4)), /truncated/);
});

test('reads the mods a save was last played with, not the ones its map was created with', async () => {
  // level-init.dat is the snapshot from map creation and Factorio never rewrites it,
  // so a mod removed since then — or the game update since — would come back from it.
  // The current header opens level.dat0, the world's first zlib chunk.
  const file = writeSave({
    'level-init.dat': buildHeader({
      version: [2, 0, 72, 0],
      mods: [
        { name: 'base', version: '2.0.72' },
        { name: 'removedmod', version: '1.0.0' },
      ],
    }),
    'level.dat0': zlib.deflateSync(
      buildHeader({
        mods: [
          { name: 'base', version: '2.0.77' },
          { name: 'addedmod', version: '2.3.4' },
        ],
      }),
    ),
  });
  const h = await readSaveHeader(file);
  assert.equal(h.gameVersion, '2.0.77');
  assert.deepEqual(h.mods, [
    { name: 'base', version: '2.0.77' },
    { name: 'addedmod', version: '2.3.4' },
  ]);
});

test('reads only the header prefix in both forms of a large world entry', async () => {
  const header = buildHeader({ scenario: 'large-world' });
  const world = Buffer.concat([header, Buffer.alloc(768 * 1024, 42)]);
  for (const entries of [{ 'level.dat0': zlib.deflateSync(world) }, { 'level-init.dat': world }]) {
    assert.deepEqual(await readSaveHeader(writeSave(entries)), parseSaveHeader(header));
  }
});

test('reads bounded ranges from stored ZIP entries, including a partially read inner stream', async t => {
  const header = buildHeader({ scenario: 'stored' });
  const world = Buffer.concat([header, Buffer.alloc(768 * 1024)]);
  for (const entries of [{ 'level.dat0': zlib.deflateSync(world, { level: 0 }) }, { 'level-init.dat': world }]) {
    const file = writeSave(entries, true);
    t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
    const reads = t.mock.method(fs, 'readSync');
    try {
      assert.deepEqual(await readSaveHeader(file), parseSaveHeader(header));
      const total = reads.mock.calls.reduce((n, call) => n + call.result, 0);
      assert.ok(total > 0 && total < world.length / 2, 'header inspection should read only a prefix and directory');
    } finally {
      reads.mock.restore();
    }
  }
});

test('falls back to level-init.dat when level.dat0 is missing or unreadable', async () => {
  const init = buildHeader({
    mods: [
      { name: 'base', version: '2.0.77' },
      { name: 'flib', version: '0.16.3' },
    ],
  });
  for (const extra of [{}, { 'level.dat0': Buffer.from('not a zlib stream') }]) {
    const h = await readSaveHeader(writeSave({ 'level-init.dat': init, ...extra }));
    assert.deepEqual(
      h.mods.map((m) => m.name),
      ['base', 'flib'],
    );
  }
});

function saveWithCorruptOuterEntry(fallback?: Buffer): string {
  const entries: Record<string, Buffer> = { 'level.dat0': zlib.deflateSync(buildHeader()) };
  if (fallback) entries['level-init.dat'] = fallback;
  const file = writeSave(entries);
  const archive = fs.readFileSync(file);
  const entry = new AdmZip(archive).getEntry('my-world/level.dat0')!;
  assert.equal(entry.header.method, 8);
  const offset = entry.header.offset;
  const dataStart = offset + 30 + archive.readUInt16LE(offset + 26) + archive.readUInt16LE(offset + 28);
  archive[dataStart] |= 0x06; // Reserved DEFLATE block type in the outer ZIP stream.
  fs.writeFileSync(file, archive);
  return file;
}

test('reads the fallback when the outer level.dat0 ZIP entry cannot inflate', async () => {
  const init = buildHeader({ scenario: 'fallback' });
  assert.deepEqual(await readSaveHeader(saveWithCorruptOuterEntry(init)), parseSaveHeader(init));
});

test('reports the outer level.dat0 extraction error when the fallback is missing or invalid', async () => {
  for (const fallback of [undefined, Buffer.from('truncated')]) {
    await assert.rejects(() => readSaveHeader(saveWithCorruptOuterEntry(fallback)), {
      message: /level\.dat0.*invalid block type/,
    });
  }
});

test('rejects a zip that is not a Factorio save', async () => {
  await assert.rejects(
    () => readSaveHeader(writeSave({ 'readme.txt': Buffer.from('hello') })),
    /not a Factorio save/,
  );
});

test('the game mode a save should run as names the base its mods sit on', () => {
  // A save owns its mod set, so the mode it adopts must not enforce a bundled set
  // of its own — it only says which base to read the map-gen sliders against.
  const sa = parseSaveHeader(
    buildHeader({
      mods: [
        { name: 'base', version: '2.0.77' },
        { name: 'space-age', version: '2.0.77' },
        { name: 'krastorio2', version: '1.3.24' },
      ],
    }),
  );
  assert.equal(gameModeForSave(sa), 'modded_space_age');

  const vanilla = parseSaveHeader(
    buildHeader({ mods: [{ name: 'base', version: '2.0.77' }, { name: 'krastorio2', version: '1.3.24' }] }),
  );
  assert.equal(gameModeForSave(vanilla), 'modded_vanilla');
  assert.equal(gameModeForSave(parseSaveHeader(buildHeader())), 'modded_vanilla');
});
