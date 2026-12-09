import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { addAbortSignal, PassThrough, Readable } from 'node:stream';
import cookieParser from 'cookie-parser';
import express from 'express';
import type DockerModem from 'docker-modem';
import type { AppConfig } from '../src/config.js';
import { NotFoundError } from '../src/lib/errors.js';
import { cookieName, issueToken, requireAuth } from '../src/middleware/auth.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { DockerService } from '../src/services/dockerService.js';

process.env.ADMIN_PASSWORD ??= 'container-log-test';
const { serversRouter } = await import('../src/routes/servers.js');

test('container log snapshots share retained text, check access and support a zero-line HEAD', async (t) => {
  const config = { jwtSecret: 'container-log-test', dockerSocket: '/var/run/docker.sock' } as AppConfig;
  const docker = new DockerService(config);
  const payload = Buffer.from('  oldest 🔧\n<script>logged text</script>\n');
  const header = Buffer.alloc(8);
  header[0] = 1;
  header.writeUInt32BE(payload.length, 4);
  let tail: string | undefined;
  const modem: Pick<DockerModem, 'dial'> = {
    dial(options, cb) {
      if (options.path.includes('ftm-gone')) {
        cb!(Object.assign(new Error('missing container'), { statusCode: 404 }), null);
        return;
      }
      tail = String(options.options?.tail);
      cb!(null, Readable.from(tail === '0' ? [] : [header, payload]));
    },
  };
  Object.assign(docker, { docker: { modem } });
  const manager = { get(id: string) {
    if (id === 'unknown') throw new NotFoundError('Server');
    return { id };
  } };
  const app = express();
  app.use('/api/servers', cookieParser(), requireAuth(config), serversRouter({ manager, docker } as never));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = 'http://127.0.0.1:' + address.port + '/api/servers';
  const headers = { cookie: cookieName + '=' + issueToken(config) };

  const preview = await fetch(base + '/abc/logs?tail=-1', { headers });
  assert.deepEqual(await preview.json(), { logs: payload.toString() });
  assert.equal(tail, '200');
  const previewHead = await fetch(base + '/abc/logs', { method: 'HEAD', headers });
  assert.equal(previewHead.status, 200);
  assert.equal(tail, '0');

  for (const endpoint of ['active', 'download']) {
    const url = base + '/abc/logs/' + endpoint;
    assert.equal((await fetch(url)).status, 401);
    const get = await fetch(url, { headers });
    assert.equal(get.status, 200);
    assert.equal(await get.text(), payload.toString());
    assert.equal(tail, 'all');
    if (endpoint === 'active') {
      assert.match(get.headers.get('content-type') ?? '', /^text\/plain; charset=utf-8$/i);
      assert.match(get.headers.get('content-disposition') ?? '', /^inline\b/);
      assert.equal(get.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(get.headers.get('cache-control'), 'private, no-store');
    } else {
      assert.equal(get.headers.get('content-disposition'), 'attachment; filename="factorio-abc-logs.txt"');
    }
    const head = await fetch(url, { method: 'HEAD', headers });
    assert.equal(head.status, 200);
    assert.equal(tail, '0');
    assert.equal(head.headers.get('content-length'), null);
    for (const method of ['GET', 'HEAD']) {
      assert.equal((await fetch(base + '/gone/logs/' + endpoint, { method, headers })).status, 404);
      assert.equal((await fetch(base + '/unknown/logs/' + endpoint, { method, headers })).status, 404);
    }
  }
});

test('closing a log preview or a pending live connection cancels Docker and a completed stream ends the response',
  { timeout: 8000 }, async t => {
    const docker = new DockerService({ dockerSocket: '/var/run/docker.sock' } as AppConfig);
    let opened = Promise.withResolvers<AbortSignal>();
    const serverLogs = (signal: AbortSignal): Promise<never> => {
      opened.resolve(signal);
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('closed')), { once: true }));
    };
    const payload = Buffer.from('first\nsecond\n');
    const header = Buffer.from([1, 0, 0, 0, 0, 0, 0, payload.length]);
    Object.assign(docker, { docker: {
      modem: { dial(options, cb) {
        const source = addAbortSignal(options.abortSignal!, new PassThrough());
        cb!(null, source);
        opened.resolve(options.abortSignal!);
      } } satisfies Pick<DockerModem, 'dial'>,
      getContainer: (id: string) => ({
        logs: ({ abortSignal }: { abortSignal: AbortSignal }) => id === 'ftm-stopped'
          ? Promise.resolve(Readable.from([header, payload]))
          : serverLogs(abortSignal),
      }),
    } });
    const manager = { get: (id: string) => ({ id }) };
    const app = express();
    const paused = Promise.withResolvers<() => void>();
    let secondWritten = false;
    // Hold one HTTP drain event so this small fixture can model a slow reader.
    app.use((req, res, next) => {
      if (req.path === '/servers/stopped/logs/stream') {
        const write = res.write.bind(res);
        res.write = (frame: string) => {
          const ok = write(frame);
          if (frame.includes('first')) {
            paused.resolve(() => res.emit('drain'));
            return false;
          }
          if (frame.includes('second')) secondWritten = true;
          return ok;
        };
      }
      next();
    });
    app.use('/servers', serversRouter({ manager, docker } as never));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => { server.closeAllConnections(); server.close(); });
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = 'http://127.0.0.1:' + address.port + '/servers';

    for (const endpoint of ['/logs', '/logs/stream']) {
      opened = Promise.withResolvers<AbortSignal>();
      const controller = new AbortController();
      const request = fetch(base + '/running' + endpoint, { signal: controller.signal })
        .then(response => response.text()).catch(() => {});
      const signal = await opened.promise;
      const cancelled = once(signal, 'abort');
      controller.abort();
      await cancelled;
      await request;
    }

    const body = fetch(base + '/stopped/logs/stream').then(response => response.text());
    const resume = await paused.promise;
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(secondWritten, false);
    resume();
    assert.equal(await body, 'event: log\ndata: {"line":"first"}\n\nevent: log\ndata: {"line":"second"}\n\nevent: ended\ndata: {}\n\n');
  });
