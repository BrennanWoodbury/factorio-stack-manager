import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { downloadFile, DownloadCancelledError, redirectTarget, type DownloadProgress } from '../src/services/modDownload.js';

const body = Buffer.alloc(300_000, 'factorio');
const sha1 = createHash('sha1').update(body).digest('hex');
const timing = { stallWarningMs: 200, stallFailMs: 1000, retryDelayMs: 5 };

// A server left open by a failed test would keep the whole run from ending.
const open = new Set<http.Server>();
afterEach(() => {
  for (const server of open) {
    server.closeAllConnections();
    server.close();
  }
  open.clear();
});

async function serve(handler: (req: http.IncomingMessage, res: http.ServerResponse, n: number) => void) {
  let n = 0;
  const server = http.createServer((req, res) => handler(req, res, ++n));
  open.add(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ftm-dl-')), 'mod_1.0.0.zip');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x?token=secret`;
  return { url, file, count: () => n };
}
const left = (file: string) => fs.readdirSync(path.dirname(file));

test('downloads, reports progress, and checks the result', async () => {
  const s = await serve((_q, res) => void res.writeHead(200, { 'content-length': body.length }).end(body));
  const seen: DownloadProgress[] = [];
  const r = await downloadFile(s.url, s.file, { sha1, timing, onProgress: (p) => seen.push(p) });
  assert.deepEqual(r, { bytes: body.length, attempts: 1 });
  assert.equal(seen.at(-1)?.total, body.length);
  assert.deepEqual(left(s.file), ['mod_1.0.0.zip']);
});

test('a lost connection continues where it stopped', async () => {
  const s = await serve((req, res, n) => {
    if (n === 1) {
      res.writeHead(200, { 'content-length': body.length });
      res.write(body.subarray(0, 100_000), () => setTimeout(() => res.destroy(), 200));
      return;
    }
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1]);
    assert.ok(from > 0, 'asked to continue');
    res.writeHead(206, { 'content-length': body.length - from }).end(body.subarray(from));
  });
  const r = await downloadFile(s.url, s.file, { sha1, timing });
  assert.equal(r.attempts, 2);
  assert.ok(fs.readFileSync(s.file).equals(body));
});

test('a redirect is followed to the file', async () => {
  const s = await serve((req, res) =>
    req.url === '/cdn' ? void res.writeHead(200, { 'content-length': body.length }).end(body) : void res.writeHead(302, { location: '/cdn' }).end(),
  );
  assert.deepEqual(await downloadFile(s.url, s.file, { sha1, timing }), { bytes: body.length, attempts: 1 });
  assert.ok(fs.readFileSync(s.file).equals(body));
});

test('a lost connection behind a redirect continues where it stopped', async () => {
  let sent = false;
  const s = await serve((req, res) => {
    if (req.url !== '/cdn') return void res.writeHead(302, { location: '/cdn' }).end();
    if (!sent) {
      sent = true;
      res.writeHead(200, { 'content-length': body.length });
      res.write(body.subarray(0, 100_000), () => setTimeout(() => res.destroy(), 200));
      return;
    }
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1]);
    assert.ok(from > 0, 'asked the redirected address to continue');
    res.writeHead(206, { 'content-length': body.length - from }).end(body.subarray(from));
  });
  assert.equal((await downloadFile(s.url, s.file, { sha1, timing })).attempts, 2);
  assert.ok(fs.readFileSync(s.file).equals(body));
});

test('endless redirects give up without retrying or leaking the token', async () => {
  const s = await serve((_q, res) => void res.writeHead(302, { location: '/again?token=secret' }).end());
  await assert.rejects(
    () => downloadFile(s.url, s.file, { timing }),
    (err: Error) => /address FSM can't use/.test(err.message) && !/secret/.test(err.message),
  );
  assert.equal(s.count(), 6, 'the first request and five redirects');
  assert.deepEqual(left(s.file), []);
});

test('a redirect never leaves https, or goes to anything but the web', () => {
  const from = new URL('https://mods.example.com/download/x');
  assert.equal(redirectTarget(from, 'https://cdn.example.com/x')?.href, 'https://cdn.example.com/x');
  assert.equal(redirectTarget(from, '/y')?.href, 'https://mods.example.com/y');
  for (const bad of ['http://cdn.example.com/x', 'file:///etc/passwd', 'https://']) assert.equal(redirectTarget(from, bad), null, bad);
});

test('a stall warns, then fails after three tries without leaking the token', async () => {
  const s = await serve((_q, res) => {
    res.writeHead(200, { 'content-length': body.length });
    res.write(body.subarray(0, 1000));
  });
  let warned = false;
  await assert.rejects(
    () => downloadFile(s.url, s.file, { timing, onProgress: (p) => (warned ||= p.stalled) }),
    (err: Error) => /no data/.test(err.message) && /Tried 3 times/.test(err.message) && !/secret/.test(err.message),
  );
  assert.equal(warned, true);
  assert.equal(s.count(), 3);
  assert.deepEqual(left(s.file), []);
});

test('a slow download that keeps moving is never cut off', async () => {
  const s = await serve((_q, res) => {
    res.writeHead(200, { 'content-length': 8 });
    let i = 0;
    const t = setInterval(() => (i++ < 8 ? void res.write('x') : (clearInterval(t), res.end())), 400);
  });
  assert.equal((await downloadFile(s.url, s.file, { timing })).attempts, 1, 'took over 3x the stall limit');
});

test('a damaged file is fetched again from the start', async () => {
  const s = await serve((req, res, n) => {
    assert.equal(req.headers.range, undefined);
    res.writeHead(200, { 'content-length': body.length }).end(n === 1 ? Buffer.alloc(body.length) : body);
  });
  assert.equal((await downloadFile(s.url, s.file, { sha1, timing })).attempts, 2);
});

test('a refused login says so and is not retried', async () => {
  const s = await serve((_q, res) => void res.writeHead(403).end());
  await assert.rejects(() => downloadFile(s.url, s.file, { timing }), /refused your Factorio.com login/);
  assert.equal(s.count(), 1);
});

test('canceling stops at once and leaves nothing behind', async () => {
  const s = await serve((_q, res) => {
    res.writeHead(200, { 'content-length': body.length });
    res.write(body.subarray(0, 1000));
  });
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 60);
  await assert.rejects(() => downloadFile(s.url, s.file, { timing, signal: stop.signal }), DownloadCancelledError);
  assert.deepEqual(left(s.file), []);
});
