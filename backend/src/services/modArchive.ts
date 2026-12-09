import fs from 'node:fs';
import { crc32, inflateRawSync } from 'node:zlib';
import { ValidationError } from '../lib/errors.js';
import { installedFromInfo, type InstalledMod } from './modCompat.js';

export const MAX_MOD_BYTES = 1024 ** 3;
const MAX_DIRECTORY_BYTES = 8 * 1024 ** 2;
const MAX_MANIFEST_BYTES = 1024 ** 2;
const ZIP32_MAX = 0xffffffff;
type ReadAt = (offset: number, length: number) => Buffer;

export function validModVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+$/.test(version) && version.split('.').every(n => Number(n) <= 65535);
}

export function archiveName(name: string, version: string): string {
  const file = name + '_' + version + '.zip';
  // Manual mods can have punctuation or Unicode names. Require a single safe
  // filename component, and the three integer version fields understood by Factorio.
  if (typeof name !== 'string' || !name.trim() || name === '.' || name === '..' ||
      /[<>:"/\\|?*\x00-\x1f\x7f]/u.test(name) || [...name].length > 100 ||
      typeof version !== 'string' || !validModVersion(version) || Buffer.byteLength(file) > 255) {
    throw new ValidationError('Invalid Factorio mod name or version');
  }
  return file;
}

function uint64(buf: Buffer, offset: number): number {
  const n = Number(buf.readBigUInt64LE(offset));
  if (!Number.isSafeInteger(n)) throw new Error('Invalid ZIP64 offset or size');
  return n;
}

/** Read the fixed-size ZIP trailer, then only the bounded central directory. */
function directory(read: ReadAt, size: number) {
  const tailOffset = Math.max(0, size - (22 + 0xffff));
  const tail = read(tailOffset, size - tailOffset);
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) !== 0x06054b50 || i + 22 + tail.readUInt16LE(i + 20) !== tail.length) continue;
    let end = tailOffset + i;
    let entries = tail.readUInt16LE(i + 10);
    let length = tail.readUInt32LE(i + 12);
    let offset = tail.readUInt32LE(i + 16);
    if (tail.readUInt32LE(i + 4) !== 0 || tail.readUInt16LE(i + 8) !== entries) throw new Error('Unsupported multi-disk ZIP');
    if (end >= 20 && read(end - 20, 4).readUInt32LE() === 0x07064b50) {
      const locator = read(end - 20, 20);
      const zip64 = uint64(locator, 8);
      const record = read(zip64, 56);
      if (record.readUInt32LE(0) !== 0x06064b50 || zip64 + 12 + uint64(record, 4) !== end - 20 ||
          locator.readUInt32LE(4) !== 0 || locator.readUInt32LE(16) !== 1 || uint64(record, 16) !== 0 ||
          uint64(record, 24) !== uint64(record, 32)) throw new Error('Invalid ZIP64 directory');
      entries = uint64(record, 32);
      length = uint64(record, 40);
      offset = uint64(record, 48);
      end = zip64;
    }
    if (entries > 65_535 || length > MAX_DIRECTORY_BYTES || offset + length > end) throw new Error('Invalid or oversized ZIP directory');
    return { data: read(offset, length), offset, entries };
  }
  throw new Error('Missing ZIP directory');
}

/** Only info.json at the root or directly inside the mod folder can identify a mod. */
function manifestEntry(data: Buffer, entries: number): Buffer {
  let root: Buffer | undefined;
  let folder: Buffer | undefined;
  let folderCount = 0;
  let p = 0;
  for (let i = 0; i < entries; i++) {
    if (p + 46 > data.length || data.readUInt32LE(p) !== 0x02014b50) throw new Error('Invalid ZIP directory entry');
    const nameEnd = p + 46 + data.readUInt16LE(p + 28);
    const next = nameEnd + data.readUInt16LE(p + 30) + data.readUInt16LE(p + 32);
    if (next > data.length) throw new Error('Truncated ZIP directory entry');
    const name = data.toString('utf8', p + 46, nameEnd);
    if (name === 'info.json') {
      if (root) throw new Error('Multiple root mod manifests');
      root = data.subarray(p, next);
    } else if (/^[^/\\]+\/info\.json$/.test(name) && !name.startsWith('./') && !name.startsWith('../')) {
      folderCount++;
      folder = data.subarray(p, next);
    }
    p = next;
  }
  if (p !== data.length) throw new Error('Invalid ZIP directory length');
  if (root && folderCount) throw new Error('Conflicting package-level mod manifests');
  if (root) return root;
  if (!folder || folderCount !== 1) throw new Error('Expected a single package-level info.json');
  return folder;
}

function readManifest(read: ReadAt, size: number): InstalledMod {
  if (size > MAX_MOD_BYTES) throw new Error('Mod archive exceeds 1 GiB');
  const dir = directory(read, size);
  const central = manifestEntry(dir.data, dir.entries);
  const method = central.readUInt16LE(10);
  if ((central.readUInt16LE(8) & 1) || (method !== 0 && method !== 8)) throw new Error('Unsupported ZIP manifest compression');
  const filename = central.subarray(46, 46 + central.readUInt16LE(28));
  let length = central.readUInt32LE(24);
  let compressed = central.readUInt32LE(20);
  let local = central.readUInt32LE(42);
  if ([length, compressed, local].includes(ZIP32_MAX)) {
    // ZIP64 fields appear in this order, and only for overflowing ZIP32 fields.
    const extra = central.subarray(46 + filename.length, 46 + filename.length + central.readUInt16LE(30));
    for (let i = 0; i + 4 <= extra.length;) {
      const id = extra.readUInt16LE(i);
      const end = i + 4 + extra.readUInt16LE(i + 2);
      if (end > extra.length) throw new Error('Truncated ZIP64 extra field');
      if (id === 1) {
        const field = extra.subarray(i + 4, end);
        let p = 0;
        if (length === ZIP32_MAX) { length = uint64(field, p); p += 8; }
        if (compressed === ZIP32_MAX) { compressed = uint64(field, p); p += 8; }
        if (local === ZIP32_MAX) local = uint64(field, p);
        break;
      }
      i = end;
    }
  }
  if (!length || length > MAX_MANIFEST_BYTES || compressed > MAX_MANIFEST_BYTES + 1024) throw new Error('Invalid or oversized mod manifest');
  const header = read(local, 30);
  const nameLength = header.readUInt16LE(26);
  const start = local + 30 + nameLength + header.readUInt16LE(28);
  if (header.readUInt32LE(0) !== 0x04034b50 || header.readUInt16LE(8) !== method ||
      header.readUInt16LE(6) !== central.readUInt16LE(8) || start + compressed > dir.offset ||
      nameLength !== filename.length || !read(local + 30, nameLength).equals(filename)) throw new Error('Mismatched ZIP manifest headers');
  const bytes = read(start, compressed);
  const contents = method === 0 ? bytes : inflateRawSync(bytes, { maxOutputLength: length });
  if (contents.length !== length || crc32(contents) !== central.readUInt32LE(16)) throw new Error('Invalid ZIP manifest size or checksum');
  const info = installedFromInfo(JSON.parse(contents.toString('utf8')));
  if (!info) throw new Error('Missing mod name or version in info.json');
  archiveName(info.name, info.version);
  return info;
}

/** Inspect uploads in-place and on-disk archives by range, without reading their assets. */
export function readModZipInfo(source: Buffer | string): InstalledMod {
  if (Buffer.isBuffer(source)) {
    return readManifest((offset, length) => {
      if (offset + length > source.length) throw new Error('Truncated ZIP archive');
      return source.subarray(offset, offset + length);
    }, source.length);
  }
  const fd = fs.openSync(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error('Expected a regular mod archive');
    return readManifest((offset, length) => {
      if (offset + length > stat.size) throw new Error('Truncated ZIP archive');
      const out = Buffer.allocUnsafe(length);
      for (let n = 0; n < length;) {
        const bytes = fs.readSync(fd, out, n, length - n, offset + n);
        if (!bytes) throw new Error('Truncated ZIP archive');
        n += bytes;
      }
      return out;
    }, stat.size);
  } finally {
    fs.closeSync(fd);
  }
}
