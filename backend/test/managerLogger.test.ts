import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

process.env.LOG_LEVEL = 'debug';
const logger = await import('../src/lib/logger.js');

test('existing subsystem loggers follow the runtime level and write zoned, single-line events', t => {
  const log = logger.getLogger('startup');
  assert.equal(log.isDebugEnabled(), false, 'a legacy LOG_LEVEL must not override the saved default');
  const events: Array<{ line: string; level: string }> = [];
  const detach = logger.attachManagerLog((line, level) => events.push({ line, level }));
  t.after(() => { detach(); logger.setManagerDebug(false); });
  log.debug('hidden');
  logger.setManagerDebug(true);
  assert.equal(log.isDebugEnabled(), true);
  log.debug('operation\nfinished');
  logger.setManagerDebug(false);
  log.debug('hidden again');
  log.info('manager ready');
  assert.deepEqual(events.map(event => event.level), ['debug', 'info']);
  assert.match(events[0].line, /^\d{4}-\d\d-\d\dT\S+(?:Z|[+-]\d\d:\d\d) debug: \[startup\] operation\\nfinished$/);
});

test('unhandled request errors preserve diagnostic codes without persisting raw dependency details', async t => {
  const { errorHandler } = await import('../src/middleware/errorHandler.js');
  const events: string[] = [];
  const detach = logger.attachManagerLog(line => events.push(line));
  t.after(detach);
  const stderr: string[] = [];
  t.mock.method(process.stderr, 'write', (line: string) => { stderr.push(line); return true; });
  const err = Object.assign(new TypeError('https://account:secret@host/?token=secret /command secret'), { code: 'ENOSPC' });
  const response = { status: () => response, json: () => {} };
  errorHandler(err, {} as never, response as never, () => {});
  assert.match(stderr.join('\n'), /TypeError: .*secret[\s\S]*at /);
  assert.match(events.join('\n'), /TypeError.*ENOSPC/);
  assert.doesNotMatch(events.join('\n'), /secret|command/);
});

test('an unreadable database reports the startup failure to the console and preserves operator archives', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fsm-log-db-failure-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const logs = path.join(dir, 'logs');
  await mkdir(logs);
  const names = Array.from({ length: 5 }, (_, i) => `manager-1000-200${i}-${randomUUID()}.zip`);
  for (const name of names) await writeFile(path.join(logs, name), 'retained fixture');
  const dbPath = path.join(dir, 'manager.db');
  await writeFile(dbPath, 'deliberately invalid sqlite database');
  const stderrPath = path.join(dir, 'stderr.txt');
  const stderr = await open(stderrPath, 'w');
  t.after(() => stderr.close());
  const boot = (version: string) => spawnSync(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: new URL('../', import.meta.url),
    env: { ...process.env, ADMIN_PASSWORD: 'private-password', DATA_DIR: dir, DB_PATH: dbPath, APP_VERSION: version,
      DOCKER_SOCKET: path.join(dir, 'offline.sock'), PORT: '-1', UPDATE_CHECK_ENABLED: 'false', TELEMETRY_ENABLED: 'false' },
    stdio: ['ignore', 'ignore', stderr.fd], timeout: 10_000,
  });
  const start = boot('broken-build');
  assert.ifError(start.error);
  assert.equal(start.status, 1);
  assert.match(await readFile(stderrPath, 'utf8'), /fatal: .*not a database/i);
  assert.deepEqual((await readdir(logs)).sort(), [...names, 'startup-failure.log'].sort());
  const marker = path.join(logs, 'startup-failure.log');
  assert.equal((await stat(marker)).mode & 0o777, 0o600);
  const retry = boot('retry-build');
  assert.ifError(retry.error);
  assert.equal(retry.status, 1);
  const record = await readFile(marker, 'utf8');
  assert.match(record, /retry-build failed during startup: .*SQLITE/);
  assert.doesNotMatch(record, /broken-build|private-password/);
  for (const name of names) assert.equal(await readFile(path.join(logs, name), 'utf8'), 'retained fixture');

  // A healthy DB lets the new process initialize and drain file logging. The
  // invalid port ends this run after initialization without needing a socket.
  await rm(dbPath);
  const recovery = boot('recovery-build');
  assert.ifError(recovery.error);
  const files = await readdir(logs);
  assert.equal(files.includes('startup-failure.log'), false);
  const active = files.find(name => name.startsWith('active-'));
  assert.ok(active);
  const contents = await readFile(path.join(logs, active), 'utf8');
  assert.ok(contents.includes(record));
  assert.match(contents, /recovery-build starting/);
});

test('turning debug off during a stage skips exception diagnostics', async () => {
  logger.setManagerDebug(true);
  let readStack = false;
  const failure = new Error('stage failed');
  Object.defineProperty(failure, 'stack', { get() { readStack = true; return ''; } });
  await assert.rejects(() => logger.logStage(logger.getLogger('manager'), 'test', 'start', async () => {
    logger.setManagerDebug(false);
    throw failure;
  }), err => err === failure);
  assert.equal(readStack, false);
});
