import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, opendir, rename, rm, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { getLogger } from '../lib/logger.js';
import { activeName, archiveName, cleanTemporaryArchives, compressLog, download, endsWithRecord, inventory, maxLineBytes, pendingName, prune, readTail, restoreSize } from './managerLogFiles.js';
import { claimStartupFailure, clearStartupFailure } from './managerLogStartupFailure.js';
import { ManagerLogQueue } from './managerLogQueue.js';
import type { ManagerLogRetention } from './managerLogSettings.js';

const storageLog = getLogger('manager logs');
const day = 86_400_000;
const retryMs = 1000;
const maxTimerMs = 2_147_483_647;
type Operation = 'write' | 'compression' | 'archive cleanup' | 'startup recovery';
type Listener = (lines: string[]) => void;

export class ManagerLogStore {
  private readonly queue = new ManagerLogQueue();
  private readonly listeners = new Set<Listener>();
  private active?: FileHandle;
  private startedAt = 0;
  private bytes = 0;
  private batch?: { lines: string[]; data: Buffer };
  private pending?: string;
  private compression?: AbortController;
  private compressAfter = 0;
  private nextWrite = 0;
  private readonly errors: Partial<Record<Operation, string>> = {};
  private pruneAfter = 0;
  private startupMarker?: { line: string; handle: FileHandle };
  private startupRecovery: 'read' | 'staged' | 'clear' | 'done' = 'read';
  private startupAfter = 0;
  private lastWarning = -Infinity;
  private serial = Promise.resolve();
  private running = false;
  private shutdown?: Promise<void>;
  private scheduled = false;
  private timer?: NodeJS.Timeout;
  private idle?: () => void;
  private needsPrune = true;
  private cleanTemps = true;

  constructor(private readonly dir: string, private retention: ManagerLogRetention) {}

  get error() { return this.errors.write ?? this.errors.compression ?? this.errors['archive cleanup'] ?? this.errors['startup recovery'] ?? null; }

  // Serialize file transitions, inventory changes and snapshot attachment.
  // Compression streams run independently and rejoin here only to publish.
  private exclusive<T>(fn: () => Promise<T>) {
    const result = this.serial.then(fn);
    this.serial = result.then(() => {}, () => {});
    return result;
  }

  private report(error: unknown, operation: Operation = 'write') {
    const code = (error as NodeJS.ErrnoException)?.code;
    const message = 'Manager log ' + operation + ' failed' +
      (typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? ' (' + code + ')' : '');
    this.errors[operation] = message;
    if (Date.now() - this.lastWarning >= 60_000) {
      this.lastWarning = Date.now();
      storageLog.warn(message + '. Retrying.', { consoleOnly: true });
    }
  }

  async start(retention = this.retention) {
    this.retention = { ...retention };
    this.running = true;
    await this.exclusive(() => this.tick());
  }

  append(line: string, level: string) {
    if (this.shutdown) return;
    this.queue.append(line, level);
    this.wake();
  }

  async setRetention(retention: ManagerLogRetention) {
    await this.exclusive(async () => {
      this.retention = { ...retention };
      if (!retention.archives) this.compression?.abort();
      this.needsPrune = true;
      this.pruneAfter = 0;
      await this.tick();
    });
  }

  list() {
    return this.exclusive(async () => {
      try { return await inventory(this.dir); }
      catch (error) { if (this.error) return []; throw error; }
    });
  }

  openDownload(name: string) {
    return this.exclusive(async () => {
      if (name !== 'active' && !archiveName.test(name)) return null;
      if (name === 'active' && !this.active) return null;
      const file = name === 'active' ? this.activePath() : path.join(this.dir, name);
      try { return await download(file, name === 'active' ? this.bytes : undefined); }
      catch (error) {
        if (['ENOENT', 'ELOOP', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
        throw error;
      }
    });
  }

  follow(onLines: Listener) {
    return this.exclusive(async () => {
      onLines(this.active ? await readTail(this.active, this.bytes) : []);
      this.listeners.add(onLines);
      return () => { this.listeners.delete(onLines); };
    });
  }

  private activePath(startedAt = this.startedAt) { return path.join(this.dir, 'active-' + startedAt + '.log'); }
  private async initialize() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    let existing: number | undefined;
    for await (const file of await opendir(this.dir)) {
      if (!file.isFile()) continue;
      const active = activeName.exec(file.name);
      if (active) existing = Number(active[1]);
      if (pendingName.test(file.name)) this.pending = file.name;
    }
    this.startedAt = existing ?? Date.now();
    const handle = await open(this.activePath(), constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
    try {
      this.bytes = await restoreSize(handle);
      this.active = handle;
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  private async recoverStartupFailure() {
    if (Date.now() < this.startupAfter) return;
    try {
      if (this.startupRecovery === 'read') {
        if (this.batch) return;
        this.startupMarker ??= await claimStartupFailure(this.dir) ?? undefined;
        if (!this.startupMarker) {
          this.startupRecovery = 'done';
        } else {
          const { line } = this.startupMarker;
          const data = Buffer.from(line + '\n');
          if (await endsWithRecord(this.active!, this.bytes, data)) {
            await this.active!.datasync();
            this.startupRecovery = 'clear';
          } else {
            // The first batch follows the same size, rotation and retry rules
            // as an ordinary write. Earlier boot messages are queued behind it.
            this.batch = { lines: [line], data };
            this.startupRecovery = 'staged';
          }
        }
      }
      if (this.startupRecovery === 'clear') {
        await clearStartupFailure(this.dir, this.startupMarker!.handle);
        this.startupRecovery = 'done';
        await this.startupMarker!.handle.close();
        this.startupMarker = undefined;
      }
      this.startupAfter = 0;
      delete this.errors['startup recovery'];
    } catch (error) {
      this.report(error, 'startup recovery');
      this.startupAfter = Date.now() + retryMs;
    }
  }

  private get remainingBytes() { return this.retention.maxMB * 1_000_000 - this.bytes; }

  private prepareBatch() {
    if (this.batch) return; // Preserve the exact bytes of a partial write for retry.
    const lines = this.queue.take(Math.min(maxLineBytes, this.remainingBytes));
    if (lines.length) this.batch = { lines, data: Buffer.from(lines.join('\n') + '\n') };
  }

  // After prepareBatch(), a nonempty queue with no batch means its next record
  // (possibly an omission notice) needs more space than remains in this file.
  private eligible() {
    const nextDoesNotFit = this.batch ? this.batch.data.length > this.remainingBytes : !this.queue.empty;
    return this.bytes > 0 && (this.remainingBytes <= 0 || nextDoesNotFit ||
      Date.now() - this.startedAt >= this.retention.days * day);
  }

  private async pruneIfDue() {
    if (!this.needsPrune || Date.now() < this.pruneAfter) return;
    try {
      if (this.cleanTemps) {
        await cleanTemporaryArchives(this.dir, this.pending);
        this.cleanTemps = false;
      }
      await prune(this.dir, this.retention.archives);
      this.needsPrune = false;
      this.pruneAfter = 0;
      delete this.errors['archive cleanup'];
    } catch (error) {
      this.report(error, 'archive cleanup');
      this.pruneAfter = Date.now() + retryMs;
    }
  }

  private canRotate() {
    return !this.retention.archives || (!this.pending && !this.errors['archive cleanup']);
  }

  private async rotate() {
    const source = this.activePath();
    // A failed append can leave an uncommitted fragment past this offset.
    if (this.batch) await this.active!.truncate(this.bytes);
    await this.active!.close();
    this.active = undefined;
    const end = Math.max(this.startedAt, Date.now());
    if (this.retention.archives) {
      const name = 'manager-' + this.startedAt + '-' + end + '-' + randomUUID() + '.pending';
      await rename(source, path.join(this.dir, name));
      this.pending = name;
    } else {
      await rm(source);
    }
    this.startedAt = end;
    this.bytes = 0;
    this.active = await open(this.activePath(), constants.O_CREAT | constants.O_EXCL | constants.O_RDWR, 0o600);
  }

  private compress() {
    if (!this.pending || this.compression || Date.now() < this.compressAfter) return;
    const name = this.pending;
    const file = path.join(this.dir, name);
    const published = file.slice(0, -'.pending'.length) + '.zip';
    const tmp = published + '.tmp';
    const controller = new AbortController();
    this.compression = controller;
    void (async () => {
      let failure: unknown;
      let alreadyPublished = false;
      try {
        // Recovery may resume between publishing the ZIP and deleting its
        // source. Keep that ZIP and retry only the unfinished cleanup.
        alreadyPublished = await lstat(published).then(s => s.isFile(), (err: NodeJS.ErrnoException) => {
          if (err.code === 'ENOENT') return false;
          throw err;
        });
        await rm(tmp, { force: true });
        if (this.retention.archives && !alreadyPublished) await compressLog(file, tmp, controller.signal);
      } catch (error) { failure = error; }
      await this.exclusive(async () => {
        try {
          if (this.retention.archives && !controller.signal.aborted) {
            if (failure) throw failure;
            if (!alreadyPublished) await rename(tmp, published);
          } else {
            await rm(tmp, { force: true });
          }
          if (!controller.signal.aborted || !this.retention.archives) {
            await rm(file, { force: true });
            this.pending = undefined;
            this.needsPrune = true;
          }
          delete this.errors.compression;
          this.compressAfter = 0;
        } catch (error) {
          this.report(error, 'compression');
          this.compressAfter = Date.now() + retryMs;
        } finally {
          this.compression = undefined;
          this.wake();
        }
      });
    })();
  }

  private async flush() {
    if (!this.batch) return;
    const { data, lines } = this.batch;
    const now = Date.now();
    if (this.bytes === 0 && now - this.startedAt >= this.retention.days * day) {
      // A quiet manager can leave an empty file idle for an entire rotation.
      // Give its first new record a fresh retention period across restarts.
      await rename(this.activePath(), this.activePath(now));
      this.startedAt = now;
    }
    // Explicit offset makes a retry overwrite any partial write.
    let done = 0;
    while (done < data.length) {
      const { bytesWritten } = await this.active!.write(data, done, data.length - done, this.bytes + done);
      if (!bytesWritten) throw new Error('Incomplete log write');
      done += bytesWritten;
    }
    if (this.startupRecovery === 'staged') {
      await this.active!.datasync();
      this.startupRecovery = 'clear';
    }
    this.bytes += done;
    this.batch = undefined;
    for (const listener of this.listeners) {
      try { listener(lines); } catch { this.listeners.delete(listener); }
    }
  }

  private async tick() {
    if (!this.running) return;
    let wait = maxTimerMs;
    try {
      if (!this.active) await this.initialize();
      await this.pruneIfDue();
      if (this.startupRecovery !== 'done') await this.recoverStartupFailure();
      this.prepareBatch();
      this.compress();
      if (this.eligible() && this.canRotate()) {
        await this.rotate();
        this.prepareBatch();
        this.compress();
      }
      // A slow compressor leaves just one closed file. Once the next file
      // reaches its threshold, the bounded priority queue absorbs backpressure.
      if (!this.eligible()) await this.flush();
      if (this.startupRecovery !== 'done') await this.recoverStartupFailure();
      this.prepareBatch();
      delete this.errors.write;
      this.nextWrite = 0;
      if (this.eligible()) {
        if (this.canRotate()) wait = 0;
      } else if (!this.queue.empty || this.batch) {
        wait = 0;
      } else if (this.bytes) {
        wait = this.startedAt + this.retention.days * day - Date.now();
      }
      if (this.pending && !this.compression) wait = Math.min(wait, this.compressAfter - Date.now());
      if (this.needsPrune) wait = Math.min(wait, this.pruneAfter - Date.now());
      if (this.startupAfter > Date.now()) wait = Math.min(wait, this.startupAfter - Date.now());
      if (this.queue.empty && !this.batch && !this.eligible() && !this.pending) this.idle?.();
    } catch (error) {
      this.report(error);
      wait = retryMs;
      this.nextWrite = Date.now() + wait;
    }
    this.schedule(wait);
  }

  private schedule(ms: number) {
    clearTimeout(this.timer);
    if (!this.running) return;
    this.timer = setTimeout(() => {
      const remaining = this.nextWrite - Date.now();
      if (remaining > 0) this.schedule(remaining);
      else this.wake();
    }, Math.max(0, Math.min(ms, maxTimerMs)));
    this.timer.unref();
  }

  private wake() {
    if (this.scheduled || !this.running || Date.now() < this.nextWrite) return;
    this.scheduled = true;
    void this.exclusive(async () => {
      this.scheduled = false;
      await this.tick();
    });
  }

  close() {
    return this.shutdown ??= this.drainAndClose();
  }

  private async drainAndClose() {
    if (!this.running) return;
    let timeout: NodeJS.Timeout | undefined;
    const deadline = new Promise<void>(resolve => { timeout = setTimeout(resolve, 3000); });
    const drained = new Promise<void>(resolve => { this.idle = resolve; });
    this.wake();
    await Promise.race([drained, deadline]);
    clearTimeout(this.timer);
    this.running = false;
    this.idle = undefined;
    this.listeners.clear();
    this.compression?.abort();
    // If an OS write is still stalled at the deadline, its handle will close
    // when it returns, without keeping graceful shutdown waiting.
    const closed = this.exclusive(async () => {
      await this.active?.close();
      await this.startupMarker?.handle.close();
      this.active = undefined;
      this.startupMarker = undefined;
    });
    try { await Promise.race([closed, deadline]); }
    finally { clearTimeout(timeout); }
  }
}
