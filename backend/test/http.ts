/**
 * The whole API on a free port, for tests that go through HTTP like the browser does.
 * Import it before anything from src: it points DATA_DIR at a temporary folder first.
 *
 * Docker and the internet are never reached. Every DockerService method rejects unless a test gives it an
 * answer with `docker.<method> = ...`, so a test can't create or stop a real container.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fsm-http-'));
// Every API in this process shares it, so it goes when the process does.
process.on('exit', () => fs.rmSync(dataDir, { recursive: true, force: true }));
process.env.DATA_DIR = dataDir;
process.env.HOST_SERVERS_DIR = path.join(dataDir, 'servers');
process.env.ADMIN_PASSWORD = 'http-test';
delete process.env.DB_PATH;

const { config } = await import('../src/config.js');
const { buildContext } = await import('../src/context.js');
const { createApiApp } = await import('../src/app.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');
const { cookieName, issueToken } = await import('../src/middleware/auth.js');
const { ManagerLogSettings } = await import('../src/services/managerLogSettings.js');
const { ManagerLogStore } = await import('../src/services/managerLogStore.js');
const { defaultManagerLogRetention } = await import('../src/services/managerLogSettings.js');

export type Ctx = ReturnType<typeof buildContext>;

export interface Api {
  ctx: Ctx;
  /** The API's address, such as http://127.0.0.1:41234/api, for requests made by hand. */
  base: string;
  /** The session cookie a logged-in browser sends. */
  cookie: string;
  /** JSON in, the status and the parsed body out. */
  call<T = any>(method: string, url: string, body?: unknown, opts?: { auth?: boolean }): Promise<{ status: number; body: T }>;
  /** A multipart upload, as the browser sends a file. */
  upload<T = any>(url: string, file: Buffer, filename: string, fields?: Record<string, string>): Promise<{ status: number; body: T }>;
  /** The raw bytes of a download. */
  download(url: string): Promise<{ status: number; bytes: Buffer; headers: Headers }>;
  close(): Promise<void>;
}

/** Make every async method of an object reject, so nothing reaches the outside by accident. */
function fence(obj: object, what: string): void {
  const seen = new Set<string>();
  for (let p = Object.getPrototypeOf(obj); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    for (const name of Object.getOwnPropertyNames(p)) {
      if (name === 'constructor' || seen.has(name)) continue;
      const d = Object.getOwnPropertyDescriptor(p, name);
      // Plain helpers such as imageFor stay; anything that waits on Docker fails.
      if (!d || typeof d.value !== 'function' || d.value.constructor.name !== 'AsyncFunction') continue;
      seen.add(name);
      (obj as Record<string, unknown>)[name] = () => Promise.reject(new Error(`${what}.${name} is not available in tests`));
    }
  }
}

// Only this test's own API is reachable: the mod portal, GitHub, Cloudflare and the rest are not.
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname === '127.0.0.1') return realFetch(input, init);
  return Promise.reject(new TypeError(`fetch ${url.hostname} is not available in tests`));
}) as typeof fetch;

export async function startApi(setup?: (ctx: Ctx) => void): Promise<Api> {
  const ctx = buildContext({ ...config, dbPath: ':memory:' });
  fence(ctx.docker, 'docker');
  // Anything that goes around the methods to dockerode itself fails too.
  (ctx.docker as unknown as { docker: unknown }).docker = new Proxy({}, {
    get: (_t, name) => () => Promise.reject(new Error(`dockerode.${String(name)} is not available in tests`)),
  });
  setup?.(ctx);
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fsm-http-logs-'));
  const app = createApiApp(ctx, {
    settings: new ManagerLogSettings(ctx.db, () => {}),
    store: new ManagerLogStore(logDir, defaultManagerLogRetention),
  });
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const cookie = `${cookieName}=${issueToken(config)}`;
  return {
    ctx,
    base,
    cookie,
    async call(method, url, body, opts = {}) {
      const headers: Record<string, string> = {};
      if (opts.auth !== false) headers.cookie = cookie;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await res.text();
      let parsed: unknown = text;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        // not JSON
      }
      return { status: res.status, body: parsed as never };
    },
    async upload(url, file, filename, fields = {}) {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.append(k, v);
      form.append('file', new Blob([new Uint8Array(file)]), filename);
      const res = await fetch(base + url, { method: 'POST', headers: { cookie }, body: form });
      const text = await res.text();
      let parsed: unknown = text;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        // not JSON
      }
      return { status: res.status, body: parsed as never };
    },
    async download(url) {
      const res = await fetch(base + url, { headers: { cookie } });
      return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()), headers: res.headers };
    },
    async close() {
      server.closeAllConnections();
      server.close();
      ctx.db.close();
      fs.rmSync(logDir, { recursive: true, force: true });
    },
  };
}
