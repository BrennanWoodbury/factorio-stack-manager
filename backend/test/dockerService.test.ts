import './env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import type DockerModem from 'docker-modem';
import type { AppConfig } from '../src/config.js';
import {
  DockerService,
  MANAGED_LABEL,
  SERVER_ID_LABEL,
  LEGACY_MANAGED_LABEL,
  LEGACY_SERVER_ID_LABEL,
  INSTANCE_LABEL,
} from '../src/services/dockerService.js';
import { getHostServersDir } from '../src/config.js';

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

/** Containers on a host shared with another FSM install: this one's, older ones of its servers, and the other's. */
const shared = () => [
  { Id: 'labelled', ImageID: 'img-1', Labels: { [MANAGED_LABEL]: 'true', [SERVER_ID_LABEL]: 'ours-new', [INSTANCE_LABEL]: getHostServersDir() } },
  { Id: 'older', ImageID: 'img-2', Labels: { [MANAGED_LABEL]: 'true', [SERVER_ID_LABEL]: 'ours-old' } },
  { Id: 'legacy', ImageID: 'img-2', Labels: { [LEGACY_MANAGED_LABEL]: 'true', [LEGACY_SERVER_ID_LABEL]: 'ours-legacy' } },
  { Id: 'theirs', ImageID: 'img-3', Labels: { [MANAGED_LABEL]: 'true', [SERVER_ID_LABEL]: 'their-server', [INSTANCE_LABEL]: '/elsewhere/servers' } },
  { Id: 'theirs-old', ImageID: 'img-3', Labels: { [MANAGED_LABEL]: 'true', [SERVER_ID_LABEL]: 'their-old-server' } },
  { Id: 'unmanaged', ImageID: 'img-4', Labels: {} },
];
const ours = (id: string) => id.startsWith('ours');

test("stopAllManaged stops this install's containers, under either label generation, and never another install's", async () => {
  const service = new DockerService(fakeConfig());
  const stopped: string[] = [];
  withFakeDocker(service, {
    // Docker's own filter would want both generations' labels at once.
    listContainers: async (opts?: { filters?: unknown }) => (opts?.filters ? [] : shared()),
    getContainer: (id: string) => ({ stop: async () => void stopped.push(id) }),
  });
  assert.equal(await service.stopAllManaged(ours), 3);
  assert.deepEqual(stopped.sort(), ['labelled', 'legacy', 'older']);
});

test("runningServerIds lists this install's servers, under either label generation, and not another install's", async () => {
  const service = new DockerService(fakeConfig());
  withFakeDocker(service, { listContainers: async (opts?: { filters?: unknown }) => (opts?.filters ? [] : shared()) });
  assert.deepEqual((await service.runningServerIds(ours)).sort(), ['ours-legacy', 'ours-new', 'ours-old']);
});

test("runningGames lists this install's servers that are up, with the game port Docker publishes", async () => {
  const service = new DockerService(fakeConfig());
  const udp = (port: number) => [{ Type: 'tcp', PrivatePort: 27015, PublicPort: 27016 }, { Type: 'udp', PrivatePort: port, PublicPort: port }];
  const [labelled, older, legacy, theirs] = shared();
  withFakeDocker(service, { listContainers: async () => [
    { ...labelled, State: 'running', Ports: udp(34197) },
    { ...older, State: 'restarting', Ports: udp(34198) }, // crash-looping
    { ...legacy, State: 'running', Ports: [] }, // nothing published, so nobody could join
    { ...theirs, State: 'running', Ports: udp(34199) },
  ] });
  assert.deepEqual(await service.runningGames(ours), [{ id: 'ours-new', port: 34197 }]);
});

test('another install on the same host is noticed, and the images of its containers are not counted as ours', async () => {
  const service = new DockerService(fakeConfig());
  withFakeDocker(service, { listContainers: async () => shared() });
  assert.equal(await service.otherInstallHere(ours), true);
  assert.deepEqual([...await service.imagesInOwnContainers(ours)].sort(), ['img-1', 'img-2']);
  withFakeDocker(service, { listContainers: async () => shared().filter((c) => !c.Id.startsWith('theirs')) });
  assert.equal(await service.otherInstallHere(ours), false, 'alone on the host');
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

test('an image is named by a version only when it holds that version', async () => {
  const service = new DockerService(fakeConfig());
  const tags: unknown[] = [];
  let holds = '2.1.26';
  withFakeDocker(service, {
    getImage: () => ({
      inspect: async () => ({ Config: { Labels: { 'factorio.version': holds } } }),
      tag: async (opts: unknown) => tags.push(opts),
    }),
  });
  // stable moved on since the test, so it must not be called 2.1.12.
  assert.equal(await service.nameImage('factoriotools/factorio:stable', '2.1.12'), false);
  assert.deepEqual(tags, []);
  holds = '2.1.12';
  assert.equal(await service.nameImage('factoriotools/factorio:stable', '2.1.12'), true);
  assert.deepEqual(tags, [{ repo: 'factoriotools/factorio', tag: '2.1.12' }]);
});

test("short-lived containers are removed with their anonymous volumes, and a server's container keeps the usual removal", async () => {
  const service = new DockerService(fakeConfig());
  const removals: { id: string; v: boolean }[] = [];
  const container = (id: string) => ({
    id,
    start: async () => {},
    wait: async () => ({ StatusCode: 0 }),
    logs: async () => Buffer.alloc(0),
    stop: async () => {},
    kill: async () => {},
    remove: async (opts: { v: boolean }) => void removals.push({ id, v: opts.v }),
  });
  withFakeDocker(service, {
    createContainer: async (opts: { name: string }) => container(opts.name),
    getContainer: (id: string) => container(id),
    listContainers: async () => [{ Id: 'left-from-last-run' }],
  });
  (service as unknown as { ensureImage: () => Promise<void> }).ensureImage = async () => {};
  const server = { id: 's1', name: 'Base', factorio_tag: 'stable' } as Parameters<DockerService['runOneShot']>[0];

  await service.runImageShell('factoriotools/factorio:stable', 'true');
  await service.runOneShot(server, '/srv/s1', ['--version']);
  await (await service.startIdle('factoriotools/factorio:stable', [])).remove();
  await service.removeLeftoverTemp();
  assert.equal(removals.length, 4);
  assert.ok(removals.every((r) => r.v), 'every short-lived container takes its volumes with it');

  removals.length = 0;
  await service.remove('s1');
  assert.deepEqual(removals.map((r) => r.v), [false], "a server's container is removed as before");
});

test('unused volumes say whether Docker made them for a container and how big they are, as the disk-usage API reports', async () => {
  const service = new DockerService(fakeConfig());
  const anon = { 'com.docker.volume.anonymous': '' };
  withFakeDocker(service, {
    listVolumes: async (opts: { filters: Record<string, string[]> }) => {
      assert.deepEqual(opts.filters, { dangling: ['true'] }, 'only volumes no container uses, running or stopped');
      return { Volumes: [{ Name: 'a', Labels: anon }, { Name: 'named', Labels: null }, { Name: 'unknown', Labels: anon }, { Name: 'not-in-df', Labels: anon }, { Name: 'taken', Labels: anon }] };
    },
    df: async () => ({
      Volumes: [
        { Name: 'a', Labels: anon, UsageData: { Size: 0, RefCount: 0 } },
        { Name: 'named', Labels: {}, UsageData: { Size: 0, RefCount: 0 } },
        { Name: 'unknown', Labels: anon, UsageData: { Size: -1, RefCount: -1 } },
        { Name: 'taken', Labels: anon, UsageData: { Size: 0, RefCount: 1 } },
        { Name: 'in-use', Labels: anon, UsageData: { Size: 0, RefCount: 2 } },
      ],
    }),
  });
  assert.deepEqual(await service.unusedVolumes(), [
    { name: 'a', anonymous: true, size: 0, inUse: false },
    { name: 'named', anonymous: false, size: 0, inUse: false },
    { name: 'unknown', anonymous: true, size: null, inUse: false },
    { name: 'not-in-df', anonymous: true, size: null, inUse: false },
    { name: 'taken', anonymous: true, size: 0, inUse: true },
  ]);
});

test('counting leftover volumes asks only the volume list, for anonymous ones no container uses', async () => {
  const service = new DockerService(fakeConfig());
  withFakeDocker(service, {
    listVolumes: async (opts: { filters: Record<string, string[]> }) => {
      assert.deepEqual(opts.filters, { dangling: ['true'], label: ['com.docker.volume.anonymous'] });
      return { Volumes: [{ Name: 'a' }, { Name: 'b' }] };
    },
    df: async () => assert.fail('no disk-usage call on a page load'),
  });
  assert.equal(await service.anonymousUnusedVolumeCount(), 2);
});
