import './env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { DockerService, imageTagOf } from '../src/services/dockerService.js';
import type { AppConfig } from '../src/config.js';

const ID = 'a'.repeat(64);

function dockerWith(inspect: () => Record<string, unknown>, fromImage = true) {
  const service = new DockerService({ fromImage } as unknown as AppConfig);
  (service as unknown as { docker: unknown }).docker = { getContainer: () => ({ inspect: async () => inspect() }) };
  return service;
}

test('the tag is read from the image name a container was started with', () => {
  assert.equal(imageTagOf('brennanwoodbury/factorio-stack-manager:scratch'), 'scratch');
  assert.equal(imageTagOf('registry.example.com:5000/fsm:2.3.4'), '2.3.4');
  assert.equal(imageTagOf(`fsm:2.3.4@sha256:${ID}`), '2.3.4');
});

test('an image name without a tag means latest', () => {
  assert.equal(imageTagOf('brennanwoodbury/factorio-stack-manager'), 'latest');
  assert.equal(imageTagOf('registry.example.com:5000/fsm'), 'latest');
});

test('an image ID or a digest has no tag', () => {
  for (const image of [`sha256:${ID}`, ID, ID.slice(0, 12), `fsm@sha256:${ID}`, '', undefined]) assert.equal(imageTagOf(image), null, String(image));
});

test('FSM reads its own tag once and remembers it', async (t) => {
  t.mock.method(os, 'hostname', () => ID.slice(0, 12));
  let asked = 0;
  const docker = dockerWith(() => {
    asked++;
    return { Id: ID, Config: { Image: 'fsm:scratch' } };
  });
  assert.equal(await docker.imageTag(), 'scratch');
  const first = asked;
  assert.equal(await docker.imageTag(), 'scratch');
  assert.equal(asked, first);
});

test('a failed read gives no tag and is tried again next time', async (t) => {
  t.mock.method(os, 'hostname', () => ID.slice(0, 12));
  let asked = 0;
  const docker = dockerWith(() => {
    // The first answer finds the container, the second is the failed read.
    if (++asked === 2) throw new Error('timed out');
    return { Id: ID, Config: { Image: 'fsm:scratch' } };
  });
  assert.equal(await docker.imageTag(), null);
  assert.equal(await docker.imageTag(), 'scratch');
});

test('there is no tag outside a container, or when running from source in a Node container', async () => {
  assert.equal(await dockerWith(() => { throw new Error('no such container'); }).imageTag(), null);
  assert.equal(await dockerWith(() => ({ Id: ID, Config: { Image: 'node:26-bookworm-slim' } }), false).imageTag(), null);
});
