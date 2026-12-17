import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, linkSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const placeholders = new Set(['dev', 'change-me', 'change-this-password', 'dev-secret-change-me']);

export function validateCredential(name: string, value: string): string {
  if (!value.trim() || placeholders.has(value.trim())) {
    throw new Error(`Set ${name} to a private value. Empty and example credentials are rejected.`);
  }
  return value;
}

function readSeed(file: string): Buffer {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size !== 32 || (stat.mode & 0o077) !== 0) {
      throw new Error(`Expected a private 32-byte session key at ${file} (mode 0600).`);
    }
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function sessionSigningKey(dataDir: string, password: string, explicitKey?: string): string {
  if (explicitKey) return validateCredential('JWT_SECRET', explicitKey);
  const file = path.join(dataDir, 'session.key');
  let seed: Buffer;
  try {
    seed = readSeed(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    // Publish a complete key exactly once, even when two starting processes share DATA_DIR.
    const tmp = path.join(dataDir, '.session-key-' + randomUUID());
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      try {
        writeFileSync(fd, randomBytes(32), { flush: true });
      } finally {
        closeSync(fd);
      }
      try {
        linkSync(tmp, file);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
    } finally {
      unlinkSync(tmp);
    }
    seed = readSeed(file);
  }
  // Preserve session revocation on password rotation without relying on password entropy.
  return createHmac('sha256', seed).update(password).digest('hex');
}
