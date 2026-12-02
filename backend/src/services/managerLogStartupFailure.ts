import { constants } from 'node:fs';
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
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
  const file = path.join(dir, startupFailureName);
  const tmp = file + '.tmp';
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await rm(tmp, { force: true });
  await writeFile(tmp, line + '\n', { mode: 0o600, flag: 'wx' });
  await rename(tmp, file);
}

export async function readStartupFailure(dir: string): Promise<string | null> {
  const handle = await open(path.join(dir, startupFailureName), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
  if (!handle) return null;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > recordLimit) return null;
    const data = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read(data, 0, data.length, 0);
    const line = data.subarray(0, bytesRead).toString().trimEnd();
    return line && !/[\r\n]/.test(line) ? line : null;
  } finally {
    await handle.close();
  }
}

export function clearStartupFailure(dir: string) {
  return rm(path.join(dir, startupFailureName), { force: true });
}
