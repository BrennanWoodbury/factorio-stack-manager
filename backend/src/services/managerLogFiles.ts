import { constants, createReadStream, createWriteStream } from 'node:fs';
import { open, opendir, rm, stat, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yazl from 'yazl';

export const maxLineBytes = 64 * 1024;
export const tailLength = 500;
export const archiveName = /^manager-(\d{1,16})-(\d{1,16})-([a-f0-9-]{36})\.zip$/;
export const pendingName = /^manager-\d{1,16}-\d{1,16}-[a-f0-9-]{36}\.pending$/;
export const activeName = /^active-(\d{1,16})\.log$/;

interface ArchiveRange { name: string; start: number; end: number }

function newestFirst(a: ArchiveRange, b: ArchiveRange) {
  return b.end - a.end || b.start - a.start || b.name.localeCompare(a.name);
}

async function* archiveRanges(dir: string) {
  for await (const entry of await opendir(dir)) {
    const match = archiveName.exec(entry.name);
    if (!match || !entry.isFile()) continue;
    yield { name: entry.name, start: Number(match[1]), end: Number(match[2]) };
  }
}

export async function inventory(dir: string) {
  const archives = [];
  for await (const archive of archiveRanges(dir)) {
    const { size } = await stat(path.join(dir, archive.name));
    archives.push({ ...archive, bytes: size });
  }
  return archives.sort(newestFirst);
}

export async function download(file: string, committedBytes = Infinity) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stats = await handle.stat();
    const size = Math.min(stats.size, committedBytes);
    if (stats.isFile() && size > 0) {
      return { stream: handle.createReadStream({ start: 0, end: size - 1 }), bytes: size };
    }
    await handle.close();
    return stats.isFile() ? { stream: Readable.from([]), bytes: 0 } : null;
  } catch (e) {
    await handle.close();
    throw e;
  }
}

export async function compressLog(file: string, tmp: string, signal: AbortSignal) {
  const zip = new yazl.ZipFile();
  const input = createReadStream(file, { signal });
  const output = zip.outputStream as Readable;
  input.on('error', err => output.destroy(err));
  zip.on('error', err => output.destroy(err));
  const writing = pipeline(output, createWriteStream(tmp, { flags: 'wx', mode: 0o600 }), { signal });
  try {
    zip.addReadStream(input, 'manager.log');
    zip.end(); // yazl promotes large entries and offsets to ZIP64 automatically.
    await writing;
  } finally {
    input.destroy();
  }
}

async function* readBackwards(handle: FileHandle, end: number) {
  const buffer = Buffer.allocUnsafe(Math.min(maxLineBytes, end));
  while (end > 0) {
    const length = Math.min(end, buffer.length);
    end -= length;
    const { bytesRead } = await handle.read(buffer, 0, length, end);
    if (bytesRead !== length) throw new Error('Log changed while reading');
    yield { chunk: buffer.subarray(0, length), position: end };
  }
}

// A killed process can leave an incomplete final record. A clean startup only
// checks the last byte; no viewer history stays resident between subscriptions.
export async function restoreSize(handle: FileHandle) {
  const { size } = await handle.stat();
  if (!size) return 0;
  const last = Buffer.alloc(1);
  await handle.read(last, 0, 1, size - 1);
  if (last[0] === 10) return size;
  let committed = 0;
  for await (const { chunk, position } of readBackwards(handle, size - 1)) {
    const newline = chunk.lastIndexOf(10);
    if (newline < 0) continue;
    committed = position + newline + 1;
    break;
  }
  await handle.truncate(committed);
  return committed;
}

export async function endsWithRecord(handle: FileHandle, committed: number, record: Buffer) {
  if (committed < record.length) return false;
  const boundary = committed > record.length ? 1 : 0;
  const tail = Buffer.alloc(record.length + boundary);
  const { bytesRead } = await handle.read(tail, 0, tail.length, committed - tail.length);
  return bytesRead === tail.length && (!boundary || tail[0] === 10) && tail.subarray(boundary).equals(record);
}

export async function readTail(handle: FileHandle, committed: number) {
  if (!committed) return [];
  const reversed: string[] = [];
  let suffix = Buffer.alloc(0);
  // The committed length always ends on a newline. Skip that terminator.
  for await (const { chunk } of readBackwards(handle, committed - 1)) {
    let right = chunk.length;
    for (let i = right - 1; i >= 0; i--) {
      if (chunk[i] !== 10) continue;
      reversed.push(Buffer.concat([chunk.subarray(i + 1, right), suffix]).toString());
      if (reversed.length === tailLength) return reversed.reverse();
      right = i;
      suffix = Buffer.alloc(0);
    }
    // Even a malformed external record cannot grow the carry beyond one line.
    suffix = Buffer.concat([chunk.subarray(0, right), suffix]).subarray(0, maxLineBytes);
  }
  reversed.push(suffix.toString());
  return reversed.reverse();
}

// A completed archive is published by rename, so any unpaired temporary ZIP
// left at startup can be discarded. A pending source owns its own temp file.
export async function cleanTemporaryArchives(dir: string, pending?: string) {
  const owned = pending?.replace(/\.pending$/, '.zip.tmp');
  for await (const file of await opendir(dir)) {
    if (file.isFile() && file.name !== owned && file.name.endsWith('.tmp') && archiveName.test(file.name.slice(0, -4))) {
      await rm(path.join(dir, file.name), { force: true });
    }
  }
}

// The UI inventory necessarily lists every archive. The background writer
// only needs the oldest excess files, even if retention used to be enormous.
export async function prune(dir: string, limit: number) {
  const batch = 128;
  for (;;) {
    const oldest: ArchiveRange[] = [];
    let count = 0;
    for await (const archive of archiveRanges(dir)) {
      count++;
      oldest.push(archive);
      if (oldest.length === batch * 2) oldest.sort(newestFirst).splice(0, batch);
    }
    const excess = count - limit;
    if (excess <= 0) return;
    for (const archive of oldest.sort(newestFirst).slice(-Math.min(excess, batch))) {
      await rm(path.join(dir, archive.name));
    }
    if (excess <= batch) return;
  }
}
