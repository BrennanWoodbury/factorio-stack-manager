import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { openSave, openSaveBuffer, requireHeader, requireSave } from '../src/services/saveFile.js';
import type { SaveMod } from '../src/services/saveInspect.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fsm-save-file-'));

/** A Factorio header as 2.x writes one; `fixedWidth` simulates a release changing that block. */
function header({ version = [2, 1, 25, 0], scenario = 'freeplay', mods = [{ name: 'base', version: '2.1.25' }] as SaveMod[], fixedWidth = 20 } = {}): Buffer {
  const optUint = (n: number) => (n < 255 ? Buffer.from([n]) : Buffer.concat([Buffer.from([0xff]), u32(n)]));
  const u32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    return b;
  };
  const part16 = (n: number) => (n < 255 ? Buffer.from([n]) : Buffer.from([0xff, n & 0xff, n >> 8]));
  const str = (s: string) => Buffer.concat([optUint(Buffer.byteLength(s)), Buffer.from(s)]);
  const v = Buffer.alloc(8);
  version.forEach((n, i) => v.writeUInt16LE(n, i * 2));
  return Buffer.concat([
    v, Buffer.from([0]), str(''), str(scenario), str('base'), Buffer.alloc(fixedWidth),
    optUint(mods.length),
    ...mods.flatMap((m) => [str(m.name), ...m.version.split('.').map((x) => part16(Number(x))), Buffer.alloc(4)]),
    Buffer.alloc(256, 0xab), // map data follows; the reader must not care where the header ends
  ]);
}

interface ZipEntry {
  name: string;
  data: Buffer;
  deflate?: boolean;
}

/**
 * A zip written the way Factorio writes one: sizes only in the central directory (the local
 * headers say zero, with a data descriptor). `zip64` writes ZIP64 records and extra fields.
 */
function zip(entries: ZipEntry[], { zip64 = false } = {}): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const body = e.deflate ? zlib.deflateRawSync(e.data) : e.data;
    const name = Buffer.from(e.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(0x0008, 6); // data descriptor
    local.writeUInt16LE(e.deflate ? 8 : 0, 8);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, body);
    const extra = zip64 ? Buffer.alloc(28) : Buffer.alloc(0);
    if (zip64) {
      extra.writeUInt16LE(0x0001, 0);
      extra.writeUInt16LE(24, 2);
      extra.writeBigUInt64LE(BigInt(e.data.length), 4);
      extra.writeBigUInt64LE(BigInt(body.length), 12);
      extra.writeBigUInt64LE(BigInt(offset), 20);
    }
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(e.deflate ? 8 : 0, 10);
    c.writeUInt32LE(zip64 ? 0xffffffff : body.length, 20);
    c.writeUInt32LE(zip64 ? 0xffffffff : e.data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt16LE(extra.length, 30);
    c.writeUInt32LE(zip64 ? 0xffffffff : offset, 42);
    central.push(c, name, extra);
    offset += 30 + name.length + body.length;
  }
  const dirBuf = Buffer.concat(central);
  const dirAt = offset;
  const tail: Buffer[] = [];
  if (zip64) {
    const rec = Buffer.alloc(56);
    rec.writeUInt32LE(0x06064b50, 0);
    rec.writeBigUInt64LE(44n, 4);
    rec.writeBigUInt64LE(BigInt(entries.length), 24);
    rec.writeBigUInt64LE(BigInt(entries.length), 32);
    rec.writeBigUInt64LE(BigInt(dirBuf.length), 40);
    rec.writeBigUInt64LE(BigInt(dirAt), 48);
    const loc = Buffer.alloc(20);
    loc.writeUInt32LE(0x07064b50, 0);
    loc.writeBigUInt64LE(BigInt(dirAt + dirBuf.length), 8);
    loc.writeUInt32LE(1, 16);
    tail.push(rec, loc);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(zip64 ? 0xffff : entries.length, 8);
  end.writeUInt16LE(zip64 ? 0xffff : entries.length, 10);
  end.writeUInt32LE(zip64 ? 0xffffffff : dirBuf.length, 12);
  end.writeUInt32LE(zip64 ? 0xffffffff : dirAt, 16);
  return Buffer.concat([...parts, dirBuf, ...tail, end]);
}

/**
 * A save with `level.dat0` (a zlib stream, stored) and `level-init.dat`. `rawCurrent` is put
 * in level.dat0 as it is, for a broken or hostile one.
 */
function save(opts: { current?: Buffer | null; rawCurrent?: Buffer; init?: Buffer | null; zip64?: boolean } = {}): Buffer {
  const { current = header(), init = header({ version: [2, 0, 77, 0], mods: [{ name: 'base', version: '2.0.77' }] }) } = opts;
  const dat0 = opts.rawCurrent ?? (current && zlib.deflateSync(current));
  return zip([
    ...(init ? [{ name: 'world/level-init.dat', data: init, deflate: true }] : []),
    ...(dat0 ? [{ name: 'world/level.dat0', data: dat0 }] : []),
    { name: 'world/script.dat', data: Buffer.from('lua'), deflate: true },
  ], { zip64: opts.zip64 });
}

function onDisk(bytes: Buffer, name = `s${Math.random().toString(36).slice(2)}.zip`): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, bytes);
  return file;
}

test('reads the version, scenario and mods from level.dat0, the world as last saved', () => {
  const mods = [{ name: 'base', version: '2.1.25' }, { name: 'space-age', version: '2.1.25' }, { name: 'flib', version: '0.17.2' }];
  const s = openSave(onDisk(save({ current: header({ mods }) })));
  assert.equal(s.complete, true);
  assert.equal(s.isFactorioSave, true);
  assert.equal(s.version, '2.1.25');
  assert.equal(s.scenario, 'freeplay');
  assert.deepEqual(s.mods, mods);
});

test('falls back to level-init.dat when level.dat0 is missing or broken, version included', () => {
  assert.equal(openSave(onDisk(save({ current: null }))).version, '2.0.77');
  const broken = openSave(onDisk(save({ rawCurrent: Buffer.from('not zlib at all') })));
  assert.equal(broken.version, '2.0.77');
  assert.equal(broken.mods?.[0].version, '2.0.77');
});

test('a header whose mod list can\'t be found still gives its version', () => {
  const s = openSave(onDisk(save({ current: header({ fixedWidth: 200 }), init: null })));
  assert.equal(s.version, '2.1.25');
  assert.equal(s.header, null);
  assert.throws(() => requireHeader(s), /mod list/);
});

test('finds the mod list when the block before it changes width', () => {
  assert.equal(openSave(onDisk(save({ current: header({ fixedWidth: 27 }) }))).mods?.length, 1);
});

test('reads more than 500 mods, and version parts above 254', () => {
  const mods = [{ name: 'base', version: '2.1.25' }, ...Array.from({ length: 700 }, (_, i) => ({ name: `mod-${i}`, version: `1.${i % 300}.${i}` }))];
  const s = openSave(onDisk(save({ current: header({ mods }) })));
  assert.equal(s.mods?.length, 701);
  assert.deepEqual(s.mods?.at(-1), { name: 'mod-699', version: '1.99.699' });
});

test('reads a ZIP64 save', () => {
  const s = openSave(onDisk(save({ zip64: true })));
  assert.equal(s.complete, true);
  assert.equal(s.version, '2.1.25');
});

test('a save cut short is incomplete and has nothing to read', () => {
  const whole = save();
  const s = openSave(onDisk(whole.subarray(0, whole.length - 10)));
  assert.equal(s.complete, false);
  assert.equal(s.isFactorioSave, false);
  assert.equal(s.version, null);
  assert.throws(() => requireSave(s), /isn’t a zip archive/);
});

test('a zip without a world, or not a zip at all, is refused as a save', () => {
  assert.throws(() => requireSave(openSaveBuffer(zip([{ name: 'notes.txt', data: Buffer.from('hi') }]))), /no world in it/);
  assert.throws(() => requireSave(openSaveBuffer(Buffer.from('plain text'))), /isn’t a zip archive/);
  assert.doesNotThrow(() => requireSave(openSaveBuffer(save())));
});

test('a zip bomb in level.dat0 is cut off rather than inflated', () => {
  // 64 MB of zeros after the header compresses to about 64 kB; only the start is inflated.
  const bomb = zlib.deflateSync(Buffer.concat([header(), Buffer.alloc(64 * 1024 * 1024)]));
  const s = openSave(onDisk(save({ rawCurrent: bomb })));
  const before = process.memoryUsage().rss;
  assert.equal(s.version, '2.1.25');
  assert.ok(process.memoryUsage().rss - before < 200 * 1024 * 1024);
});

test('a missing file reads as nothing, and the cache follows changes to the file', () => {
  assert.equal(openSave(path.join(dir, 'gone.zip')).complete, false);
  const file = onDisk(save(), 'changing.zip');
  assert.equal(openSave(file).version, '2.1.25');
  fs.writeFileSync(file, save({ current: header({ version: [2, 1, 26, 0] }) }));
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(file, later, later);
  assert.equal(openSave(file).version, '2.1.26');
});

test('a real Factorio 2.1.25 autosave, 60 s into a freeplay map, reads in full', () => {
  // Made by the 2.1.25 headless server: --create, then --start-server with a 1 minute autosave.
  const s = openSave(path.join(import.meta.dirname, 'fixtures', 'freeplay-2.1.25-60s.zip'));
  assert.equal(s.complete, true);
  assert.equal(s.isFactorioSave, true);
  assert.equal(s.version, '2.1.25');
  assert.equal(s.scenario, 'freeplay');
  assert.deepEqual(s.mods?.map((m) => m.name), ['base', 'elevated-rails', 'recycler', 'quality', 'space-age']);
  assert.equal(s.ticks, 3601);
});
