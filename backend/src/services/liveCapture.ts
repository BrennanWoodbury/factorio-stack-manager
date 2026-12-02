import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ServerRow } from '../db/models.js';
import { RconError } from '../lib/errors.js';
import type { RconService } from './rconService.js';
import { serverFiles } from './serverFiles.js';

// Factorio writes its central directory last. Inspect the end records without
// loading or inflating the world, including ZIP64 worlds over 4 GB.
export function isCompleteZip(file: string): boolean {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size < 22) return false;
  const fd = fs.openSync(file, 'r');
  try {
    const tail = Buffer.alloc(Math.min(stat.size, 65_535 + 22 + 20));
    const start = stat.size - tail.length;
    if (fs.readSync(fd, tail, 0, tail.length, start) !== tail.length) return false;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) !== 0x06054b50 || i + 22 + tail.readUInt16LE(i + 20) !== tail.length) continue;
      if (!tail.readUInt16LE(i + 10)) return false;
      let offset = tail.readUInt32LE(i + 16);
      let length = tail.readUInt32LE(i + 12);
      let directoryEnd = start + i;
      if (i >= 20 && tail.readUInt32LE(i - 20) === 0x07064b50) {
        directoryEnd = Number(tail.readBigUInt64LE(i - 12));
        const record = Buffer.alloc(56);
        if (!Number.isSafeInteger(directoryEnd) || directoryEnd < 0 || directoryEnd >= start + i ||
            fs.readSync(fd, record, 0, 56, directoryEnd) !== 56 || record.readUInt32LE(0) !== 0x06064b50) return false;
        offset = Number(record.readBigUInt64LE(48));
        length = Number(record.readBigUInt64LE(40));
      }
      if (length < 46 || offset + length !== directoryEnd) return false;
      const signature = Buffer.alloc(4);
      return fs.readSync(fd, signature, 0, 4, offset) === 4 && signature.readUInt32LE(0) === 0x02014b50;
    }
    return false;
  } finally {
    fs.closeSync(fd);
  }
}

export async function withLiveSave<T>(row: ServerRow, rcon: RconService, consume: (file: string) => T): Promise<T> {
  const saves = serverFiles.savesDir(row.id);
  const dir = fs.mkdtempSync(path.join(saves, 'fsm-capture-'));
  try {
    // Factorio enumerates the directory before writing, even when the manager owns it.
    fs.chmodSync(dir, 0o777);
    const name = path.basename(dir) + '/world';
    const file = path.join(dir, 'world.zip');
    const response = await rcon.send(row, '/save ' + name);
    if (response.trim() && !response.includes(name)) {
      throw new RconError('Factorio declined the save: ' + response.trim());
    }
    const deadline = Date.now() + 180_000;
    while (!isCompleteZip(file)) {
      if (Date.now() >= deadline) throw new RconError('Timed out waiting for Factorio to finish the save.');
      await delay(200);
    }
    return consume(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
