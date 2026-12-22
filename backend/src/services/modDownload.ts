import { createHash } from 'node:crypto';
import { advanced } from './advancedSettings.js';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { AppError, ValidationError } from '../lib/errors.js';
import { t } from '../lib/i18n.js';

const STALL_WARNING_MS = 15_000;
const STALL_FAIL_MS = 60_000;
const MAX_REDIRECTS = 5;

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
        if (attempt >= tries) throw new AppError(t('mods.errors.tried', { error: err.message, count: tries }), 502, 'MOD_PORTAL');
        await pause((opts.timing?.retryDelayMs ?? 2000) * attempt, opts.signal);
      }
    }
  } finally {
    fs.rmSync(part, { force: true });
  }
}

/** Where a redirect leads, or null for one not to follow: broken, not http(s), or from https down to http. */
export function redirectTarget(from: URL, location: string): URL | null {
  const to = URL.parse(location, from);
  if (!to) return null;
  return to.protocol === 'https:' || (to.protocol === 'http:' && from.protocol === 'http:') ? to : null;
}

/**
 * The answer to a GET, after any redirects (the mod portal sends downloads on to its CDN).
 *
 * Not `fetch`: it was measured at about 5 MB/s for a mod that `https` gets at 80 MB/s,
 * apparently because its HTTP/2 connections take little data at a time.
 */
async function get(url: string, headers: http.OutgoingHttpHeaders, signal: AbortSignal): Promise<http.IncomingMessage> {
  let at = new URL(url);
  for (let redirects = 0; ; redirects++) {
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = (at.protocol === 'http:' ? http : https).get(at, { signal, headers: { 'user-agent': 'node', ...headers } }, resolve);
      // Stays on: stopping a download part-way can emit another error after the answer came.
      req.on('error', reject);
    });
    // Reading the answer reports its errors; this covers one that comes before or after that.
    res.on('error', () => {});
    const { location } = res.headers;
    if (![301, 302, 303, 307, 308].includes(res.statusCode!) || !location) return res;
    res.destroy();
    const to = redirects < MAX_REDIRECTS ? redirectTarget(at, location) : null;
    if (!to) throw new AppError(t('mods.errors.bad_redirect'), 502, 'MOD_PORTAL');
    at = to;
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
    let res: http.IncomingMessage;
    try {
      res = await get(url, have > 0 ? { range: `bytes=${have}-` } : {}, stop.signal);
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw stalledOut
        ? new Retryable(t('mods.errors.no_answer', { count: Math.round(failAfter / 1000) }))
        : new Retryable(t('mods.errors.no_connect'));
    }
    const status = res.statusCode!;
    if (status === 401 || status === 403) {
      throw new ValidationError(t('mods.errors.login_refused'));
    }
    if (status === 404) throw new ValidationError(t('mods.errors.file_gone'));
    if (status === 416) throw new Retryable(t('mods.errors.no_resume'), true);
    if (status === 429 || status >= 500) throw new Retryable(t('mods.errors.portal_problem', { status }));
    if (status < 200 || status > 299) throw new AppError(t('mods.errors.portal_http', { status }), 502, 'MOD_PORTAL');
    // A refused login can also arrive as a normal page.
    if ((res.headers['content-type'] ?? '').includes('text/html')) {
      throw new ValidationError(t('mods.errors.web_page'));
    }
    if (status !== 206) have = 0; // the whole file again
    const length = Number(res.headers['content-length']);
    total = Number.isFinite(length) && length > 0 ? have + length : null;
    samples.length = 0;
    samples.push({ at: Date.now(), bytes: have });
    lastData = Date.now();

    out = await fs.promises.open(part, have > 0 ? 'a' : 'w');
    // Reads the next piece only once the last one is written, so memory stays flat.
    const reader: AsyncIterator<Buffer> = res[Symbol.asyncIterator]();
    for (;;) {
      let chunk: IteratorResult<Buffer>;
      try {
        chunk = await reader.next();
      } catch {
        throw new Retryable(
          stalledOut ? t('mods.errors.stalled', { count: Math.round(failAfter / 1000) }) : t('mods.errors.connection_lost'),
        );
      }
      if (chunk.done) break;
      await out.writeFile(chunk.value);
      have += chunk.value.length;
      lastData = Date.now();
    }
    await out.close();
    out = undefined;
    if (total !== null && have < total) throw new Retryable(t('mods.errors.connection_lost'));
    report();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOSPC') throw new ValidationError(t('errors.disk_full'));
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
    if (hash.digest('hex') !== opts.sha1) throw new Retryable(t('mods.errors.damaged'), true);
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
