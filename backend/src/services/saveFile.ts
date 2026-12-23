import fs from 'node:fs';
import zlib from 'node:zlib';
import { ValidationError } from '../lib/errors.js';
import { readTree, settingsIn, TreeTruncatedError, type SettingValues } from './modSettings.js';
import type { SaveHeader, SaveMod } from './saveInspect.js';
import { t } from '../lib/i18n.js';

/*
 * The one way FSM reads a Factorio save: its game version, scenario and mods, whether the zip
 * is whole, and whether it holds a world at all. Every caller goes through openSave.
 *
 * It reads only what it needs, at file offsets: the zip's end records, its central directory
 * and the start of one entry, never the whole save. ZIP64 saves (over 4 GB, or with offsets
 * past 4 GB) are read the same way. Entries are inflated only as far as the header needs, with
 * a cap on the output, so a hostile zip can't use up memory.
 *
 * Fields that can't be read are null; only `requireSave` throws. Callers decide whether an
 * unknown version or mod list blocks what they're doing.
 */

/** Where a save's bytes come from: a file read at offsets, or an upload in memory. */
interface Source {
  size: number;
  read(position: number, length: number): Buffer;
}

function fileSource(fd: number, size: number): Source {
  return {
    size,
    read(position, length) {
      const buf = Buffer.alloc(Math.max(0, Math.min(length, size - position)));
      let done = 0;
      while (done < buf.length) {
        const n = fs.readSync(fd, buf, done, buf.length - done, position + done);
        if (n === 0) break;
        done += n;
      }
      return done === buf.length ? buf : buf.subarray(0, done);
    },
  };
}

function bufferSource(buf: Buffer): Source {
  return { size: buf.length, read: (position, length) => buf.subarray(position, Math.min(buf.length, position + length)) };
}

/* ------------------------------------------------------------------ *
 * Zip
 *
 * Factorio writes entries with a streaming data descriptor, so the local header's sizes are
 * zero: the central directory has the true ones, so that's what is read.
 * ------------------------------------------------------------------ */

interface Entry {
  name: string;
  method: number;
  compressedSize: number;
  localOffset: number;
}

interface Directory {
  entries: Entry[];
}

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
/** A central directory bigger than this isn't a save. */
const MAX_DIRECTORY = 64 * 1024 * 1024;

/** The central directory, or null when the end records are missing or don't add up. */
function readDirectory(src: Source): Directory | null {
  if (src.size < 22) return null;
  const tailLength = Math.min(src.size, 65_535 + 22 + 20);
  const tailStart = src.size - tailLength;
  const tail = src.read(tailStart, tailLength);
  if (tail.length !== tailLength) return null;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) !== EOCD || i + 22 + tail.readUInt16LE(i + 20) !== tail.length) continue;
    let count = tail.readUInt16LE(i + 10);
    let length = tail.readUInt32LE(i + 12);
    let offset = tail.readUInt32LE(i + 16);
    let directoryEnd = tailStart + i;
    if (i >= 20 && tail.readUInt32LE(i - 20) === ZIP64_LOCATOR) {
      const recordAt = Number(tail.readBigUInt64LE(i - 12));
      if (!Number.isSafeInteger(recordAt) || recordAt < 0 || recordAt >= tailStart + i) return null;
      const record = src.read(recordAt, 56);
      if (record.length !== 56 || record.readUInt32LE(0) !== ZIP64_EOCD) return null;
      count = Number(record.readBigUInt64LE(32));
      length = Number(record.readBigUInt64LE(40));
      offset = Number(record.readBigUInt64LE(48));
      directoryEnd = recordAt;
    }
    if (count === 0 || length < 46 || length > MAX_DIRECTORY || offset + length !== directoryEnd) return null;
    const dir = src.read(offset, length);
    if (dir.length !== length) return null;
    const entries: Entry[] = [];
    let p = 0;
    for (let n = 0; n < count; n++) {
      if (p + 46 > dir.length || dir.readUInt32LE(p) !== CENTRAL) return null;
      const method = dir.readUInt16LE(p + 10);
      let compressedSize = dir.readUInt32LE(p + 20);
      const uncompressed32 = dir.readUInt32LE(p + 24);
      const nameLength = dir.readUInt16LE(p + 28);
      const extraLength = dir.readUInt16LE(p + 30);
      const commentLength = dir.readUInt16LE(p + 32);
      let localOffset = dir.readUInt32LE(p + 42);
      const name = dir.toString('utf8', p + 46, p + 46 + nameLength);
      // ZIP64 extra field: the 64-bit values, in order, for each 32-bit one that is all ones.
      let e = p + 46 + nameLength;
      const extraEnd = e + extraLength;
      while (e + 4 <= extraEnd) {
        const id = dir.readUInt16LE(e);
        const size = dir.readUInt16LE(e + 2);
        if (id === 0x0001) {
          let q = e + 4;
          const next = () => {
            const v = q + 8 <= e + 4 + size ? Number(dir.readBigUInt64LE(q)) : NaN;
            q += 8;
            return v;
          };
          if (uncompressed32 === 0xffffffff) next();
          if (compressedSize === 0xffffffff) compressedSize = next();
          if (localOffset === 0xffffffff) localOffset = next();
        }
        e += 4 + size;
      }
      if (!Number.isSafeInteger(compressedSize) || !Number.isSafeInteger(localOffset)) return null;
      entries.push({ name, method, compressedSize, localOffset });
      p = extraEnd + commentLength;
    }
    return { entries };
  }
  return null;
}

/** Where an entry's data starts, from its local header. */
function dataStart(src: Source, entry: Entry): number | null {
  const local = src.read(entry.localOffset, 30);
  if (local.length !== 30 || local.readUInt32LE(0) !== LOCAL) return null;
  return entry.localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
}

/**
 * The stored (uncompressed) entries of a zip on disk, with where each one's bytes are, for
 * copying them out without reading the whole archive: a timeline export. Null when the file
 * isn't a whole zip. Compressed entries are left out.
 */
export function storedEntries(file: string): { name: string; start: number; size: number }[] | null {
  return diskOpener(file)((src) => {
    const dir = readDirectory(src);
    if (!dir) return null;
    const out: { name: string; start: number; size: number }[] = [];
    for (const entry of dir.entries) {
      if (entry.method !== 0) continue;
      const start = dataStart(src, entry);
      if (start === null || start + entry.compressedSize > src.size) return null;
      out.push({ name: entry.name, start, size: entry.compressedSize });
    }
    return out;
  });
}

/** Output larger than this from one header read means something is wrong with the file. */
const MAX_INFLATED = 16 * 1024 * 1024;

/**
 * Up to `want` compressed bytes from the start of an entry, decompressed as far as they go.
 * A stored entry comes back as is; a deflated one is inflated without needing its end.
 */
function entryPrefix(src: Source, entry: Entry, want: number): Buffer | null {
  const start = dataStart(src, entry);
  if (start === null) return null;
  const raw = src.read(start, Math.min(want, entry.compressedSize));
  if (entry.method === 0) return raw;
  if (entry.method !== 8) return null;
  return zlib.inflateRawSync(raw, { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: MAX_INFLATED });
}

/* ------------------------------------------------------------------ *
 * Header
 * ------------------------------------------------------------------ */

interface Cursor {
  p: number;
}

/** Factorio "space optimized" uint: one byte, or 0xFF then a LE uint32. */
function optUint(b: Buffer, o: Cursor): number {
  if (o.p >= b.length) throw new Error('truncated');
  const v = b[o.p++];
  if (v !== 0xff) return v;
  if (o.p + 4 > b.length) throw new Error('truncated');
  const full = b.readUInt32LE(o.p);
  o.p += 4;
  return full;
}

/**
 * A mod version part: a space-optimized uint16, one byte, or 0xff and then two bytes. Reading
 * the long form as optUint's four bytes threw every later mod out of place.
 */
function optUint16(b: Buffer, o: Cursor): number {
  if (o.p >= b.length) throw new Error('truncated');
  const v = b[o.p++];
  if (v !== 0xff) return v;
  if (o.p + 2 > b.length) throw new Error('truncated');
  const full = b.readUInt16LE(o.p);
  o.p += 2;
  return full;
}

function readString(b: Buffer, o: Cursor): string {
  const len = optUint(b, o);
  if (o.p + len > b.length) throw new Error('truncated');
  const s = b.toString('utf8', o.p, o.p + len);
  o.p += len;
  return s;
}

const MOD_NAME_RE = /^[A-Za-z0-9_\-. ]{1,100}$/;
/** More mods than this in a header means it was read from the wrong place. */
const MAX_MODS = 65_535;

/**
 * The mod list at `pos`, or null unless the whole list decodes cleanly and names `base`:
 * that check is what lets the reader find the list if the block before it changes width.
 */
function tryModList(b: Buffer, pos: number): { mods: SaveMod[]; end: number } | null {
  try {
    const o: Cursor = { p: pos };
    const count = optUint(b, o);
    if (count < 1 || count > MAX_MODS) return null;
    const mods: SaveMod[] = [];
    for (let i = 0; i < count; i++) {
      const name = readString(b, o);
      if (!MOD_NAME_RE.test(name)) return null;
      const version = [optUint16(b, o), optUint16(b, o), optUint16(b, o)].join('.');
      o.p += 4; // crc32
      if (o.p > b.length) return null;
      mods.push({ name, version });
    }
    if (!mods.some((m) => m.name === 'base')) return null;
    return { mods, end: o.p };
  } catch {
    return null;
  }
}

/**
 * The version that wrote a header: its first three uint16s. Numbers no Factorio release could
 * have mean the bytes aren't a header at all.
 */
function headerVersion(dat: Buffer): string | null {
  if (dat.length < 8) return null;
  const [main, major, minor] = [dat.readUInt16LE(0), dat.readUInt16LE(2), dat.readUInt16LE(4)];
  if (main > 99 || major > 999 || minor > 9999) return null;
  return `${main}.${major}.${minor}`;
}

/**
 * Decode a save header: the start of `level.dat0` (once inflated) or `level-init.dat`.
 *
 * Layout (Factorio 2.x), little-endian throughout:
 *   u16 x4   version (main, major, minor, patch)
 *   u8       flag
 *   string   campaign      ("")
 *   string   level name    ("freeplay")
 *   string   base mod name ("base")
 *   ...      fixed scenario/difficulty/replay fields: 20 bytes on 2.0.77
 *   optUint  mod count
 *   per mod: string name, optUint16 x3 version, u32 crc
 *
 * The fixed block is the one part whose width could change between releases, so rather than
 * trust it the reader tries a window of offsets and keeps the one whose mod list decodes.
 */
export function parseSaveHeader(dat: Buffer): SaveHeader {
  return parseHeader(dat).header;
}

function parseHeader(dat: Buffer): { header: SaveHeader; modsEnd: number } {
  if (dat.length < 16) throw new Error('save header is truncated');
  const gameVersion = headerVersion(dat);
  if (!gameVersion) throw new Error('not a save header');
  const o: Cursor = { p: 8 };
  o.p += 1; // flag
  readString(dat, o); // campaign
  const scenario = readString(dat, o);
  readString(dat, o); // base mod name
  const expected = o.p + 20;
  const candidates = [expected, ...Array.from({ length: 64 }, (_, i) => o.p + i)];
  for (const pos of candidates) {
    if (pos >= dat.length) continue;
    const list = tryModList(dat, pos);
    if (list) return { header: { gameVersion, scenario, mods: list.mods }, modsEnd: list.end };
  }
  throw new Error('could not locate the mod list in the save header');
}

/**
 * The mods' startup settings a save was made with: a property tree after the mod list and a u32
 * checksum. `end` is where it stops. Null when it isn't one; throws TreeTruncatedError when more is needed.
 */
function startupSettingsAt(dat: Buffer, modsEnd: number): { values: SettingValues; end: number } | null {
  // Tried without the checksum too, in case a release drops it.
  for (const at of [modsEnd + 4, modsEnd]) {
    if (dat[at] !== 5) continue; // not a dictionary
    try {
      const { node, end } = readTree(dat, at);
      return { values: settingsIn(node), end };
    } catch (err) {
      if (err instanceof TreeTruncatedError) throw err;
    }
  }
  return null;
}

/**
 * The map tick a save was made at, or null. After the mod list and its startup settings come the
 * scenario's victory and defeat messages, then the tick three times over as u64s (verified on Factorio 2.1.25
 * freeplay saves made 60 s, 120 s and 139 s in: 3601, 7201, 8350). The messages' layout is the
 * scenario's, so rather than parse them this looks for an image path (`….png`) followed by
 * three equal u64s, within a few kB of the mod list. Anything else is unknown.
 */
function findTicks(dat: Buffer, from: number): number | null {
  const end = Math.min(dat.length - 25, from + 8192);
  for (let i = from + 5; i <= end; i++) {
    if (dat[i - 1] !== 0 || dat.toString('latin1', i - 5, i - 1) !== '.png') continue;
    const a = dat.readBigUInt64LE(i);
    if (a !== dat.readBigUInt64LE(i + 8) || a !== dat.readBigUInt64LE(i + 16) || a > 2n ** 42n) continue;
    return Number(a);
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * SaveFile
 * ------------------------------------------------------------------ */

/** What FSM knows about one save. Every field is read the first time it's asked for. */
export interface SaveFile {
  /** The zip's end records and central directory are whole: Factorio finished writing it. */
  readonly complete: boolean;
  /** It holds a Factorio world (`level.dat0` or `level-init.dat`). */
  readonly isFactorioSave: boolean;
  /** The Factorio version that last saved it, such as "2.1.25", or null. */
  readonly version: string | null;
  /** Its scenario, version and full mod list, or null when they can't be read. */
  readonly header: SaveHeader | null;
  readonly mods: SaveMod[] | null;
  readonly scenario: string | null;
  /** Every startup setting of its mods, as the world was last loaded with, or null when they can't be read. */
  readonly startupSettings: SettingValues | null;
  /** The map tick it was saved at (60 a second of play), or null when it can't be found. */
  readonly ticks: number | null;
}

const entryNamed = (file: string) => (n: string) => n === file || n.endsWith(`/${file}`);

/** Compressed bytes tried in turn when looking for the header; the first that parses wins. */
// The first is small enough that even a zip bomb can't pass the output cap on it, so the
// version is always read; real headers parse on the first or second.
const HEADER_READS = [1024, 16 * 1024, 256 * 1024, 4 * 1024 * 1024];

/** Runs `read` with the save's bytes open, and closes them after. */
type Opener = <T>(read: (src: Source) => T) => T;

class Save implements SaveFile {
  private dir?: Directory | null;
  private headerRead?: { header: SaveHeader | null; version: string | null; ticks: number | null; settings: SettingValues | null };

  constructor(private readonly open: Opener) {}

  private directory(): Directory | null {
    if (this.dir === undefined) {
      try {
        this.dir = this.open(readDirectory);
      } catch {
        this.dir = null;
      }
    }
    return this.dir;
  }

  private find(file: string): Entry | undefined {
    return this.directory()?.entries.find((e) => entryNamed(file)(e.name));
  }

  get complete(): boolean {
    return this.directory() !== null;
  }

  get isFactorioSave(): boolean {
    return !!(this.find('level.dat0') ?? this.find('level-init.dat'));
  }

  /**
   * `level.dat0` is the start of the world as last saved: it names the version and mods the
   * save is played with now. `level-init.dat` is the snapshot from when the map was made and
   * is never rewritten, so it's only the fallback when `level.dat0` can't be read.
   */
  private read(): { header: SaveHeader | null; version: string | null; ticks: number | null; settings: SettingValues | null } {
    if (this.headerRead) return this.headerRead;
    this.headerRead = this.open((src) => this.readHeader(src));
    return this.headerRead;
  }

  private readHeader(src: Source): { header: SaveHeader | null; version: string | null; ticks: number | null; settings: SettingValues | null } {
    const attempt = (entry: Entry | undefined, zlibWrapped: boolean) => {
      if (!entry) return null;
      let version: string | null = null;
      for (const want of HEADER_READS) {
        let dat: Buffer | null;
        try {
          dat = entryPrefix(src, entry, want);
          // level.dat0 holds a zlib stream inside the zip entry.
          if (dat && zlibWrapped) dat = zlib.inflateSync(dat, { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: MAX_INFLATED });
        } catch {
          return version === null ? null : { header: null, version, ticks: null, settings: null };
        }
        if (!dat) return null;
        version ??= headerVersion(dat);
        try {
          const { header, modsEnd } = parseHeader(dat);
          let settings: ReturnType<typeof startupSettingsAt> = null;
          try {
            settings = startupSettingsAt(dat, modsEnd);
          } catch {
            if (want < entry.compressedSize && want !== HEADER_READS.at(-1)) continue; // they go on past what was read
          }
          return { header, version, ticks: zlibWrapped ? findTicks(dat, settings?.end ?? modsEnd) : null, settings: settings?.values ?? null };
        } catch {
          if (want >= entry.compressedSize) break; // nothing more to read
        }
      }
      return version === null ? null : { header: null, version, ticks: null, settings: null };
    };
    let result: { header: SaveHeader | null; version: string | null; ticks: number | null; settings: SettingValues | null } = { header: null, version: null, ticks: null, settings: null };
    try {
      const current = attempt(this.find('level.dat0'), true);
      const init = current?.header ? null : attempt(this.find('level-init.dat'), false);
      result = {
        header: current?.header ?? init?.header ?? null,
        version: current?.version ?? init?.version ?? null,
        ticks: current?.ticks ?? null,
        settings: (current?.header ? current : init)?.settings ?? null,
      };
    } catch {
      /* unreadable: everything stays null */
    }
    return result;
  }

  get header(): SaveHeader | null {
    return this.read().header;
  }

  get version(): string | null {
    return this.read().version;
  }

  get mods(): SaveMod[] | null {
    return this.header?.mods ?? null;
  }

  get startupSettings(): SettingValues | null {
    return this.read().settings;
  }

  get scenario(): string | null {
    return this.header?.scenario ?? null;
  }

  get ticks(): number | null {
    return this.read().ticks;
  }
}

/** Opens a save on disk for one read. A missing file reads as empty. */
function diskOpener(file: string): Opener {
  return (read) => {
    let fd: number;
    try {
      fd = fs.openSync(file, 'r');
    } catch {
      return read(bufferSource(Buffer.alloc(0)));
    }
    try {
      return read(fileSource(fd, fs.fstatSync(fd).size));
    } finally {
      fs.closeSync(fd);
    }
  };
}

const empty: Opener = (read) => read(bufferSource(Buffer.alloc(0)));

/* Cache: one SaveFile per (path, size, mtime), so a list that reads many saves again is cheap.
 * The key is only for caching; it says nothing about which save this is. */
const CACHE_LIMIT = 300;
const cache = new Map<string, SaveFile>();

/** Read a save on disk. Nothing is read until a field is asked for. */
export function openSave(file: string): SaveFile {
  const stat = fs.statSync(file, { throwIfNoEntry: false, bigint: true });
  if (!stat?.isFile()) return new Save(empty);
  const key = `${file}\0${stat.size}\0${stat.mtimeNs}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const save = new Save(diskOpener(file));
  cache.set(key, save);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  return save;
}

/** Read a save held in memory, such as an upload. */
export function openSaveBuffer(buf: Buffer): SaveFile {
  return new Save((read) => read(bufferSource(buf)));
}

/**
 * Throw unless the save is a zip with a Factorio world in it, so an upload of something else is
 * refused straight away rather than failing when a server loads it. Only checks the world is
 * there: reading its header can fail on a release this doesn't know yet.
 */
export function requireSave(save: SaveFile): void {
  if (!save.complete) throw new ValidationError(t('saves.errors.not_a_save', { reason: t('saves.errors.reason_not_zip') }));
  if (!save.isFactorioSave) throw new ValidationError(t('saves.errors.not_a_save', { reason: t('saves.errors.reason_no_world') }));
}

/** The header, or an error saying why it couldn't be read. For callers that need the mods. */
export function requireHeader(save: SaveFile): SaveHeader {
  const header = save.header;
  if (header) return header;
  if (!save.complete) throw new Error(t('saves.errors.header_not_zip'));
  if (!save.isFactorioSave) throw new Error(t('saves.errors.header_no_world'));
  if (save.version) throw new Error(t('saves.errors.header_no_mods', { version: save.version }));
  throw new Error(t('saves.errors.header_generic'));
}
