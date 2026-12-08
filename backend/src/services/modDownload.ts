import { createHash } from 'node:crypto';
import { advanced } from './advancedSettings.js';
import fs from 'node:fs';
import { AppError, ValidationError } from '../lib/errors.js';

const STALL_WARNING_MS = 15_000;
const STALL_FAIL_MS = 60_000;

export interface DownloadProgress {
  received: number;
  /** Unknown until the server says, and sometimes it doesn't. */
  total: number | null;
  bytesPerSecond: number;
  /** No data for a while; it may still recover. */
  stalled: boolean;
  /** 1 for the first try. */
  attempt: number;
}

export interface DownloadOptions {
  sha1?: string;
  signal?: AbortSignal;
  onProgress?: (p: DownloadProgress) => void;
  /** For tests. */
  timing?: { stallWarningMs?: number; stallFailMs?: number; retryDelayMs?: number };
}

export class DownloadCancelledError extends AppError {
  constructor() {
    super('Canceled', 409, 'DOWNLOAD_CANCELLED');
  }
}

/** Worth another try: the connection, not the request, went wrong. */
class Retryable extends Error {
  constructor(message: string, readonly startOver = false) {
    super(message);
  }
}

/**
 * Download to a file on disk, without holding it in memory. Gives up only when no data
 * arrives, retries connection problems from where they stopped, and checks the result.
 * The file appears under its real name only once it is complete.
 *
 * `url` can carry credentials, so it must never end up in an error message.
 */
export async function downloadFile(url: string, file: string, opts: DownloadOptions = {}): Promise<{ bytes: number; attempts: number }> {
  const part = `${file}.part`;
  fs.rmSync(part, { force: true });
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        const bytes = await once(url, part, attempt, opts);
        fs.renameSync(part, file);
        return { bytes, attempts: attempt };
      } catch (err) {
        if (opts.signal?.aborted) throw new DownloadCancelledError();
        if (!(err instanceof Retryable)) throw err;
        if (err.startOver) fs.rmSync(part, { force: true });
        const tries = advanced().modDownloadAttempts;
        if (attempt >= tries) throw new AppError(`${err.message} Tried ${tries} time${tries === 1 ? '' : 's'}.`, 502, 'MOD_PORTAL');
        await pause((opts.timing?.retryDelayMs ?? 2000) * attempt, opts.signal);
      }
    }
  } finally {
    fs.rmSync(part, { force: true });
  }
}

async function once(url: string, part: string, attempt: number, opts: DownloadOptions): Promise<number> {
  const warnAfter = opts.timing?.stallWarningMs ?? STALL_WARNING_MS;
  const failAfter = opts.timing?.stallFailMs ?? STALL_FAIL_MS;
  const stop = new AbortController();
  const cancel = () => stop.abort();
  opts.signal?.addEventListener('abort', cancel, { once: true });
  if (opts.signal?.aborted) stop.abort();

  let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
  let total: number | null = null;
  let lastData = Date.now();
  let stalledOut = false;
  // Speed over the last few seconds, so it follows what is happening now.
  const samples: { at: number; bytes: number }[] = [{ at: Date.now(), bytes: have }];
  const report = () => {
    const now = Date.now();
    while (samples.length > 2 && now - samples[0].at > 5000) samples.shift();
    const span = now - samples[0].at;
    opts.onProgress?.({
      received: have,
      total,
      bytesPerSecond: span > 0 ? Math.round(((have - samples[0].bytes) * 1000) / span) : 0,
      stalled: now - lastData >= warnAfter,
      attempt,
    });
  };
  const watch = setInterval(() => {
    samples.push({ at: Date.now(), bytes: have });
    report();
    if (Date.now() - lastData >= failAfter) {
      stalledOut = true;
      stop.abort();
    }
  }, Math.min(500, failAfter / 2));

  let out: fs.promises.FileHandle | undefined;
  try {
    let res: Response;
    try {
      res = await fetch(url, { signal: stop.signal, headers: have > 0 ? { Range: `bytes=${have}-` } : {} });
    } catch {
      throw stalledOut
        ? new Retryable(`No answer from the mod store for ${Math.round(failAfter / 1000)} seconds.`)
        : new Retryable("Couldn't connect to the mod store.");
    }
    if (res.status === 401 || res.status === 403) {
      throw new ValidationError('The mod portal refused your Factorio.com login. Check it in FSM Settings → Factorio.com account.');
    }
    if (res.status === 404) throw new ValidationError('The mod portal no longer has this file.');
    if (res.status === 416) throw new Retryable("The download couldn't be continued.", true);
    if (res.status === 429 || res.status >= 500) throw new Retryable(`The mod store had a problem (HTTP ${res.status}).`);
    if (!res.ok) throw new AppError(`The mod portal answered HTTP ${res.status}.`, 502, 'MOD_PORTAL');
    // A refused login can also arrive as a normal page.
    if ((res.headers.get('content-type') ?? '').includes('text/html')) {
      throw new ValidationError('The mod portal sent a web page instead of the mod. Check FSM Settings → Factorio.com account.');
    }
    if (res.status !== 206) have = 0; // the whole file again
    const length = Number(res.headers.get('content-length'));
    total = Number.isFinite(length) && length > 0 ? have + length : null;
    samples.length = 0;
    samples.push({ at: Date.now(), bytes: have });
    lastData = Date.now();

    out = await fs.promises.open(part, have > 0 ? 'a' : 'w');
    const reader = res.body!.getReader();
    for (;;) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch {
        throw new Retryable(
          stalledOut ? `The download stopped: no data for ${Math.round(failAfter / 1000)} seconds.` : 'The connection was lost.',
        );
      }
      if (chunk.done) break;
      await out.writeFile(chunk.value);
      have += chunk.value.length;
      lastData = Date.now();
    }
    await out.close();
    out = undefined;
    if (total !== null && have < total) throw new Retryable('The connection was lost.');
    report();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOSPC') throw new ValidationError('The disk is full.');
    throw err;
  } finally {
    clearInterval(watch);
    opts.signal?.removeEventListener('abort', cancel);
    await out?.close().catch(() => {});
    stop.abort(); // let go of a half-read response
  }

  if (opts.sha1) {
    const hash = createHash('sha1');
    for await (const chunk of fs.createReadStream(part)) hash.update(chunk as Buffer);
    if (hash.digest('hex') !== opts.sha1) throw new Retryable('The downloaded file was damaged.', true);
  }
  return have;
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms);
    function done() {
      signal?.removeEventListener('abort', stop);
      resolve();
    }
    function stop() {
      clearTimeout(timer);
      reject(new DownloadCancelledError());
    }
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });
}
