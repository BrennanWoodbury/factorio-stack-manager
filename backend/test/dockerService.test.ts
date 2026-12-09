import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Docker from 'dockerode';
import type DockerModem from 'docker-modem';
import type { AppConfig } from '../src/config.js';
import {
  DockerService,
  MANAGED_LABEL,
  SERVER_ID_LABEL,
  LEGACY_MANAGED_LABEL,
  LEGACY_SERVER_ID_LABEL,
} from '../src/services/dockerService.js';

/**
 * Docker container labels are immutable once a container exists, so containers
 * created before the "Factorio Stack Manager" rebrand still carry the old label
 * keys and can never be relabelled without recreating (and killing) a live game.
 * Discovery must therefore recognize either generation; only newly-created
 * containers get stamped with just the new one.
 */

function fakeConfig(): AppConfig {
  return {
    dockerSocket: '/var/run/docker.sock',
    factorioImage: 'factoriotools/factorio:stable',
    factorioNetwork: 'factorio-net',
  } as unknown as AppConfig;
}

/** Swaps in a minimal stand-in for the dockerode client the service normally owns. */
function withFakeDocker(service: DockerService, fake: Record<string, unknown>): void {
  (service as unknown as { docker: unknown }).docker = fake;
}

test('host games use their allocated ports and a matching loopback-only launcher', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fsm-host-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const service = new DockerService({ ...fakeConfig(), dataDir, hostNetworking: true });
  const launcher = t.mock.method(service, 'runImageShell', async () =>
    '#!/bin/bash\nexec game --rcon-port "$RCON_PORT" "$@"\n');
  const created: Docker.ContainerCreateOptions[] = [];
  withFakeDocker(service, {
    getImage: () => ({ inspect: async () => ({ Id: 'sha256:abc' }) }),
    createContainer: async (options: Docker.ContainerCreateOptions) => {
      created.push(options);
      return { id: 'test-container' };
    },
  });
  await service.ensureNetwork();
  await service.ensureSelfOnNetwork();
  for (const n of [0, 1]) {
    const id = 'server-' + n;
    await service.createContainer({ id, game_port: 34197 + n, rcon_port: 27015 + n } as never, '/host/servers/' + id, 'sha256:abc');
    const opts = created[n];
    assert.equal(opts.HostConfig?.NetworkMode, 'host');
    assert.equal(opts.NetworkingConfig, undefined);
    assert.equal(opts.HostConfig?.PortBindings, undefined);
    assert.ok(opts.Env?.includes('PORT=' + (34197 + n)));
    assert.ok(opts.Env?.includes('RCON_PORT=' + (27015 + n)));
    assert.ok(opts.HostConfig?.Binds?.includes('/host/servers/.host-network/abc.sh:/docker-entrypoint.sh:ro'));
  }
  const script = fs.readFileSync(path.join(dataDir, 'servers/.host-network/abc.sh'), 'utf8');
  assert.ok(script.includes('--rcon-bind "127.0.0.1:$RCON_PORT"'));
  assert.ok(!script.includes('--rcon-port'));
  assert.equal(launcher.mock.callCount(), 1);
});

test('bridge games use the configured network and publish RCON only on host loopback', async () => {
  const service = new DockerService({ ...fakeConfig(), hostNetworking: false });
  const row = { id: 'bridge-game', game_port: 34198, rcon_port: 27016 } as never;
  withFakeDocker(service, {
    createContainer: async (options: Docker.ContainerCreateOptions) => {
      assert.ok(options.NetworkingConfig?.EndpointsConfig?.['factorio-net']);
      assert.equal(options.HostConfig?.NetworkMode, undefined);
      assert.deepEqual(options.HostConfig?.PortBindings?.['27015/tcp'], [{ HostIp: '127.0.0.1', HostPort: '27016' }]);
      assert.ok(options.Env?.includes('RCON_PORT=27015'));
      return { id: 'test-container' };
    },
  });
  await service.createContainer(row, '/host/servers/bridge-game', 'sha256:abc');
});

test('log download streams all retained stdout and stderr as a finite text file', async () => {
  const service = new DockerService(fakeConfig());
  const older = 'older line\n'.repeat(6500);
  const frame = (stream: number, line: string) => {
    const payload = Buffer.from(line);
    const header = Buffer.alloc(8);
    header[0] = stream;
    header.writeUInt32BE(payload.length, 4);
    return Buffer.concat([header, payload]);
  };
  const bytes = Buffer.concat([frame(1, older), frame(2, '  warning 🔧\n\n'), frame(1, 'ready')]);
  const modem: Pick<DockerModem, 'dial'> = {
    dial(options, callback) {
      assert.equal(options.path, '/containers/ftm-abc/logs?');
      assert.equal(options.options?.follow, false);
      assert.ok(options.options?.tail === undefined || options.options.tail === 'all');
      assert.equal(options.options?.stdout, true);
      assert.equal(options.options?.stderr, true);
      assert.equal(options.isStream, true);
      // Split headers and payloads across reads, including the final partial line.
      callback!(null, Readable.from([
        bytes.subarray(0, 3),
        bytes.subarray(3, 42),
        bytes.subarray(42, -2),
        bytes.subarray(-2),
      ]));
    },
  };
  withFakeDocker(service, { modem });
  const logs = await service.openLogDownload('abc', new AbortController().signal);
  assert.equal(await text(logs), older + '  warning 🔧\n\nready');
});

test('stopAllManaged filters containers by either the new or legacy managed label', async () => {
  const service = new DockerService(fakeConfig());
  let capturedFilters: unknown;
  withFakeDocker(service, {
    listContainers: async (opts: { filters?: unknown }) => {
      capturedFilters = opts?.filters;
      return [];
    },
  });

  await service.stopAllManaged();

  assert.deepEqual(capturedFilters, {
    label: [`${MANAGED_LABEL}=true`, `${LEGACY_MANAGED_LABEL}=true`],
  });
});

test('runningServerIds reads the server id from either label generation', async () => {
  const service = new DockerService(fakeConfig());
  withFakeDocker(service, {
    listContainers: async () => [
      { Labels: { [SERVER_ID_LABEL]: 'new-server' } },
      { Labels: { [LEGACY_SERVER_ID_LABEL]: 'legacy-server' } },
      { Labels: {} },
    ],
  });

  const ids = await service.runningServerIds();

  assert.deepEqual(ids.sort(), ['legacy-server', 'new-server']);
});

test("hostPortsInUse excludes the caller's own container under either label generation", async () => {
  const service = new DockerService(fakeConfig());
  withFakeDocker(service, {
    listContainers: async () => [
      { Labels: { [LEGACY_SERVER_ID_LABEL]: 'srv1' }, Ports: [{ PublicPort: 34197 }] },
      { Labels: { [SERVER_ID_LABEL]: 'srv2' }, Ports: [{ PublicPort: 34198 }] },
      { Labels: {}, Ports: [{ PublicPort: 9999 }] },
    ],
  });

  const ports = await service.hostPortsInUse('srv1');

  assert.deepEqual([...ports].sort((a, b) => a - b), [9999, 34198]);
});

test('newly created containers are stamped with only the new label generation', () => {
  assert.equal(MANAGED_LABEL, 'factorio-stack-manager.managed');
  assert.equal(SERVER_ID_LABEL, 'factorio-stack-manager.server-id');
  assert.equal(LEGACY_MANAGED_LABEL, 'factorio-manager.managed');
  assert.equal(LEGACY_SERVER_ID_LABEL, 'factorio-manager.server-id');
});

test('status reports the running container image Factorio version and caches the image lookup', async () => {
  const service = new DockerService(fakeConfig());
  let imageInspects = 0;
  withFakeDocker(service, {
    getContainer: () => ({
      inspect: async () => ({
        Image: 'sha256:running-image',
        State: { Running: true, StartedAt: '2026-08-05T00:00:00Z', Status: 'running', ExitCode: 0 },
        RestartCount: 0,
      }),
    }),
    getImage: () => ({
      inspect: async () => {
        imageInspects += 1;
        return { Config: { Labels: { 'factorio.version': '2.0.99' } } };
      },
    }),
  });

  assert.equal((await service.status('server-1')).factorioVersion, '2.0.99');
  assert.equal((await service.status('server-1')).factorioVersion, '2.0.99');
  assert.equal(imageInspects, 1);
});

test('status does not claim a running Factorio version for a stopped container', async () => {
  const service = new DockerService(fakeConfig());
  let imageInspects = 0;
  withFakeDocker(service, {
    getContainer: () => ({
      inspect: async () => ({
        Image: 'sha256:stopped-image',
        State: { Running: false, StartedAt: '', Status: 'exited', ExitCode: 0 },
        RestartCount: 0,
      }),
    }),
    getImage: () => ({ inspect: async () => (imageInspects += 1) }),
  });

  assert.equal((await service.status('server-1')).factorioVersion, undefined);
  assert.equal(imageInspects, 0);
});

test('envFor sets DLC_SPACE_AGE to match each game mode', () => {
  const service = new DockerService(fakeConfig());

  const envFor = (mode: string) =>
    (service as unknown as {
      envFor: (server: {
        game_mode: string;
        save_name: string;
        generate_new_save: number;
        game_port: number;
        rcon_password: string;
      }) => string[];
    }).envFor({
      game_mode: mode,
      save_name: 'save.zip',
      generate_new_save: 0,
      game_port: 34197,
      rcon_password: 'pw',
    });

  for (const mode of ['space_age', 'modded_space_age']) {
    assert.ok(envFor(mode).includes('DLC_SPACE_AGE=true'), mode);
  }

  // The image entrypoint force-enables the whole DLC bundle unless told otherwise,
  // so non-Space-Age modes must say so explicitly (a modded_vanilla pack like
  // nullius is incompatible with space-age and fails to load otherwise).
  for (const mode of ['vanilla', 'modded', 'modded_vanilla']) {
    assert.ok(envFor(mode).includes('DLC_SPACE_AGE=false'), mode);
  }

  // "without Quality" uses the entrypoint's mod-list form rather than true, which
  // would re-enable quality on every start and defeat the mode.
  assert.ok(
    envFor('space_age_no_quality').includes('DLC_SPACE_AGE=space-age elevated-rails'),
  );
});

test('checking an image reports registry failures even when the tag exists locally', async () => {
  const service = new DockerService(fakeConfig());
  withFakeDocker(service, {
    pull: (_image: string, _options: unknown, cb: (err: Error) => void) => cb(new Error('offline')),
    getImage: () => ({ inspect: async () => ({ Id: 'cached' }) }),
  });
  await assert.rejects(() => service.pullImage('factorio:stable'), /offline/);
});

test('pinned creation uses the reviewed image even after the tag moves', async () => {
  const service = new DockerService(fakeConfig());
  let image: string | undefined;
  withFakeDocker(service, {
    createContainer: async (options: { Image: string }) => {
      image = options.Image;
      return { id: 'new-container' };
    },
  });
  await service.createContainer({ game_port: 1, rcon_port: 2 } as never, '/data', 'sha256:reviewed');
  assert.equal(image, 'sha256:reviewed');
});

test('updates stop by immutable container ID and cannot force-remove a running world', async () => {
  const service = new DockerService(fakeConfig());
  const operations: unknown[] = [];
  withFakeDocker(service, {
    getContainer: (id: string) => ({
      stop: async (options: { t: number; abortSignal?: AbortSignal }) => {
        assert.ok(options.abortSignal instanceof AbortSignal, 'bound the wait for a daemon response');
        operations.push([id, 'stop', { t: options.t }]);
      },
      remove: async (options: unknown) => operations.push([id, 'remove', options]),
    }),
  });
  await service.stopForImageUpdate('outgoing-container');
  await service.removeStopped('outgoing-container');
  assert.deepEqual(operations, [
    ['outgoing-container', 'stop', { t: -1 }],
    ['outgoing-container', 'remove', { force: false, v: false }],
  ]);
});

test('canceling a scheduled registry pull aborts the Docker request', async () => {
  const service = new DockerService(fakeConfig());
  const controller = new AbortController();
  withFakeDocker(service, {
    pull: (_image: string, options: { abortSignal: AbortSignal }, cb: (err: Error) => void) => {
      options.abortSignal.addEventListener('abort', () => cb(new Error('request canceled')));
    },
  });
  const pull = service.pullImage('factorio:stable', controller.signal);
  controller.abort();
  await assert.rejects(pull, /request canceled/);
});

test('reading a specific boot uses its immutable container ID and Docker numeric Unix timestamp', async () => {
  const service = new DockerService(fakeConfig());
  withFakeDocker(service, {
    getContainer: (id: string) => {
      assert.equal(id, 'immutable-container');
      return { logs: async (options: { since: number }) => {
        assert.equal(options.since, 1_713_916_800.125);
        return Buffer.alloc(0);
      } };
    },
  });
  await service.logs('server', 200, { containerId: 'immutable-container', startedAt: '2024-04-24T00:00:00.125123456Z' });
});
