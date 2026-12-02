import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { once } from 'node:events';
import express from 'express';
import cookieParser from 'cookie-parser';
import { cookieName, issueToken, requireAuth } from '../src/middleware/auth.js';
import type { AppConfig } from '../src/config.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { openDb } from '../src/db/index.js';
import { ManagerLogSettings } from '../src/services/managerLogSettings.js';
import { managerLogsRouter } from '../src/routes/managerLogs.js';

test('manager log endpoints require a session and serve settings, tail, full text and downloads', async (t) => {
  const db = openDb(':memory:');
  const settings = new ManagerLogSettings(db, () => {});
  let detached = false;
  let retention = settings.retention;
  let active: string | null = Array.from({ length: 700 }, (_, i) => `record ${i} – ✓\n`).join('');
  let bodyReads = 0;
  let lastStream: Readable | undefined;
  const store = {
    error: null,
    list: async () => [],
    setRetention: async (value: typeof retention) => { retention = value; },
    follow: async (listener: (lines: string[]) => void) => {
      listener(['tail']);
      return () => { detached = true; };
    },
    openDownload: async (name: string) => {
      if (name !== 'active' || active === null) return null;
      const snapshot = active;
      lastStream = Readable.from((function* () {
        bodyReads++;
        yield snapshot;
      })());
      return { stream: lastStream, bytes: Buffer.byteLength(snapshot) };
    },
  };
  const config = { jwtSecret: 'manager-log-route-test' } as AppConfig;
  const app = express();
  app.use(cookieParser(), express.json(), requireAuth(config), managerLogsRouter(settings, store), errorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); settings.close(); db.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = 'http://127.0.0.1:' + address.port;
  const headers = { cookie: cookieName + '=' + issueToken(config), 'content-type': 'application/json' };
  for (const path of ['/', '/stream', '/active', '/download/active']) assert.equal((await fetch(url + path)).status, 401);

  const update = (path: string, body: object) => fetch(url + path, { method: 'PUT', headers, body: JSON.stringify(body) });
  assert.equal((await (await update('/debug', { mode: 'on' })).json()).debug.mode, 'on');
  const high = { days: 90, archives: 40, maxMB: 1000000 };
  assert.deepEqual((await (await update('/retention', high)).json()).retention, high);
  assert.equal((await update('/retention', { ...high, days: -1 })).status, 400);
  assert.deepEqual(retention, high);
  assert.equal((await (await fetch(url + '/', { headers })).json()).debug.mode, 'on');

  const download = await fetch(url + '/download/active', { headers });
  assert.match(download.headers.get('content-disposition') ?? '', /attachment/);
  assert.equal(await download.text(), active);
  const view = await fetch(url + '/active', { headers });
  assert.equal(view.status, 200);
  assert.match(view.headers.get('content-type') ?? '', /^text\/plain; charset=utf-8$/i);
  assert.match(view.headers.get('content-disposition') ?? '', /^inline\b/);
  assert.equal(view.headers.get('content-length'), String(Buffer.byteLength(active)));
  assert.equal(view.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(view.headers.get('cache-control'), 'private, no-store');
  assert.equal(await view.text(), active);
  const readsBeforeHead = bodyReads;
  const head = await fetch(url + '/active', { method: 'HEAD', headers });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(active)));
  assert.equal(bodyReads, readsBeforeHead);
  assert.ok(lastStream?.destroyed);
  active = '';
  const empty = await fetch(url + '/active', { headers });
  assert.equal(empty.status, 200);
  assert.equal(await empty.text(), '');
  active = null;
  assert.equal((await fetch(url + '/active', { headers })).status, 404);
  assert.equal((await fetch(url + '/download/missing', { headers })).status, 404);
  const controller = new AbortController();
  const follow = await fetch(url + '/stream', { headers, signal: controller.signal });
  assert.match(follow.headers.get('content-type') ?? '', /event-stream/);
  let received = '';
  const reader = follow.body!.getReader();
  while (!received.includes('["tail"]')) received += new TextDecoder().decode((await reader.read()).value);
  assert.match(received, /event: lines/);
  controller.abort();
  await t.waitFor(() => assert.equal(detached, true));
});
