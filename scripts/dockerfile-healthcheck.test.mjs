import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');

/** The script the image's HEALTHCHECK runs with `node -e`. */
const script = JSON.parse(/HEALTHCHECK[\s\S]*?CMD (\[.*\])/.exec(dockerfile)[1]).at(-1);

function runCheck(env) {
  return new Promise((resolve) => {
    execFile(process.execPath, ['-e', script], { env: { ...process.env, ...env }, timeout: 10_000 }, (err) => resolve(err ? err.code ?? 1 : 0));
  });
}

test('the health check asks the port FSM listens on, set by PORT for a host-network install', async () => {
  fs.rmSync('/tmp/fsm-web-port', { force: true });
  const server = http.createServer((_req, res) => res.writeHead(401).end());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  assert.equal(await runCheck({ PORT: String(port) }), 0, 'healthy when the app answers on PORT');

  server.close();
  await new Promise((r) => server.once('close', r));
  assert.notEqual(await runCheck({ PORT: String(port) }), 0, 'unhealthy when nothing answers on PORT');
});

test('the health check asks the port FSM wrote at startup before PORT', async () => {
  const file = '/tmp/fsm-web-port';
  const server = http.createServer((_req, res) => res.writeHead(401).end());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  fs.writeFileSync(file, String(port));
  try {
    // PORT unset on the host's network: FSM listens on 34190 and says so in the file.
    assert.equal(await runCheck({ PORT: '' }), 0, 'healthy on the port in the file');
    assert.equal(await runCheck({ PORT: '1' }), 0, 'the file wins over PORT');
  } finally {
    fs.rmSync(file, { force: true });
    server.close();
  }
});
