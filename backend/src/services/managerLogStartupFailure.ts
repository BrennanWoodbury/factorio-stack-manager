import { constants } from 'node:fs';
import { mkdir, open, rename, rm, writeFile, type FileHandle } from 'node:fs/promises';
import path from 'node:path';

export const startupFailureName = 'startup-failure.log';
const recordLimit = 1024;

/** A database failure leaves the normal retention policy unknown. Replace just
 * the previous failure record until the normal writer can import it. */
export async function writeStartupFailure(dir: string, version: string, safeErrorDescription: string) {
  const build = /^[a-zA-Z0-9.+_-]{1,120}$/.test(version) ? version : 'unknown';
  const detail = safeErrorDescription.replace(/[\r\n]/g, ' ').slice(0, 180);
  const line = new Date().toISOString() + ' error: [startup] Factorio Stack Manager ' + build +
    ' failed during startup: ' + detail;
  await replaceStartupFailure(dir, line);
}

async function replaceStartupFailure(dir: string, line: string) {
  const file = path.join(dir, startupFailureName);
  const tmp = file + '.tmp';
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await rm(tmp, { force: true });
  await writeFile(tmp, line + '\n', { mode: 0o600, flag: 'wx' });
  await rename(tmp, file);
}

async function openMarker(dir: string, flags: number) {
  return open(path.join(dir, startupFailureName), flags | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
}

async function readRecord(handle: FileHandle) {
  const stat = await handle.stat();
  if (!stat.isFile() || stat.size > recordLimit) return null;
  const data = Buffer.alloc(stat.size);
  const { bytesRead } = await handle.read(data, 0, data.length, 0);
  const line = data.subarray(0, bytesRead).toString().trimEnd();
  return line && !/[\r\n]/.test(line) ? line : null;
}

export async function readStartupFailure(dir: string) {
  const handle = await openMarker(dir, constants.O_RDONLY);
  if (!handle) return null;
  try { return await readRecord(handle); }
  finally { await handle.close(); }
}

function permissionDenied(error: unknown) {
  return ['EACCES', 'EPERM', 'EROFS'].includes((error as NodeJS.ErrnoException).code ?? '');
}

// Keep a writable descriptor from before replay until acknowledgment. Unix
// directory permissions govern unlink, independent of writing this file.
export async function claimStartupFailure(dir: string) {
  let handle: FileHandle | null;
  try { handle = await openMarker(dir, constants.O_RDWR); }
  catch (error) {
    if (!permissionDenied(error)) throw error;
    const line = await readStartupFailure(dir);
    if (!line) return null;
    // A restored read-only marker can still be replaced in a writable directory.
    await replaceStartupFailure(dir, line);
    handle = await openMarker(dir, constants.O_RDWR);
  }
  if (!handle) return null;
  try {
    const line = await readRecord(handle);
    if (line) return { line, handle };
  } catch (error) {
    await handle.close();
    throw error;
  }
  await handle.close();
  return null;
}

export async function clearStartupFailure(dir: string, handle: FileHandle) {
  // The destination already synced the complete record. Persist a consumed
  // marker before unlinking, so denial of cleanup cannot replay it after rotation.
  const file = path.join(dir, startupFailureName);
  try {
    await handle.truncate(0);
    await handle.datasync();
  } catch {
    // The directory may still allow removal when the marker inode fails.
    await rm(file, { force: true });
    return;
  }
  try { await rm(file, { force: true }); }
  catch (error) { if (!permissionDenied(error)) throw error; }
}
