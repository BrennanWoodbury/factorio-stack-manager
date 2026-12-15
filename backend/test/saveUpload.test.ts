import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import { SaveUploads } from '../src/services/saveUpload.js';
import { asyncHandler, errorHandler } from '../src/middleware/errorHandler.js';

async function endpoint(t: TestContext, consume: (file: string, name: string) => Promise<void> | void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fsm-save-upload-'));
  const uploads = new SaveUploads(16, 1);
  const app = express();
  app.post('/', asyncHandler(async (req, res) => {
    await uploads.withFile(req, dir, consume);
    res.sendStatus(201);
  }));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/`;
  const send = (body: FormData) => fetch(url, { method: 'POST', body });
  return { dir, url, send };
}

function form(data = 'world') {
  const body = new FormData();
  body.append('file', new Blob([data]), 'original.zip');
  body.append('name', 'my save');
  return body;
}

test('stages a completed file and later name field, limiting concurrent imports through publication', async t => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { dir, send } = await endpoint(t, async (file, name) => {
    assert.equal(name, 'my save');
    assert.equal(fs.readFileSync(file, 'utf8'), 'world');
    started.resolve();
    await release.promise;
    fs.renameSync(file, path.join(dir, 'published.zip'));
  });
  const pending = send(form());
  try {
    await started.promise;
    assert.equal((await send(form())).status, 429);
  } finally {
    release.resolve();
  }
  assert.equal((await pending).status, 201);
  assert.deepEqual(fs.readdirSync(dir), ['published.zip']);
});

test('oversize files and extra fields leave no staged data and release the upload slot', async t => {
  let consumed = 0;
  const { dir, send } = await endpoint(t, () => { consumed++; });
  assert.equal((await send(form('a'.repeat(17)))).status, 413);
  const tooMany = form();
  tooMany.append('extra', 'value');
  assert.equal((await send(tooMany)).status, 400);
  assert.equal(consumed, 0);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal((await send(form('a'.repeat(16)))).status, 201);
  assert.equal(consumed, 1);
});

test('rejects incomplete multipart data without publishing or retaining it', async t => {
  const { dir, url } = await endpoint(t, () => { assert.fail('incomplete upload was consumed'); });
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'multipart/form-data; boundary=sample' },
    body: '--sample\r\nContent-Disposition: form-data; name="file"; filename="test.zip"\r\n\r\npartial',
  });
  assert.equal(response.status, 400);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('cancelling a transfer cleans partial data and releases the upload slot', async t => {
  const { dir, url, send } = await endpoint(t, () => {});
  const req = http.request(url, { method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=sample' } });
  req.on('error', () => {});
  req.write('--sample\r\nContent-Disposition: form-data; name="file"; filename="world.zip"\r\n\r\npartial');
  try {
    for (let i = 0; i < 200 && !fs.readdirSync(dir).length; i++) await delay(5);
    assert.equal(fs.readdirSync(dir).length, 1);
  } finally {
    req.destroy();
  }
  for (let i = 0; i < 200 && fs.readdirSync(dir).length; i++) await delay(5);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal((await send(form())).status, 201);
});
