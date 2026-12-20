import './env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, type DB } from '../src/db/index.js';
import {
  getOrCreateInstanceId,
  buildPingEvent,
  hostKind,
  templateVersionKind,
  telemetryLock,
  TelemetryJob,
  type PingFacts,
  type TelemetrySources,
} from '../src/jobs/telemetry.js';
import { setAdvanced } from '../src/services/advancedSettings.js';
import { DockerService, networkKindOf } from '../src/services/dockerService.js';
import type { AppConfig } from '../src/config.js';
import type { ServerRow } from '../src/db/models.js';

const fakeConfig = { appVersion: '1.2.3', telemetryEnabled: true, aptabaseHost: 'https://collector.invalid', aptabaseAppKey: 'A-test' } as AppConfig;

const facts: PingFacts = {
  serverCount: 4, serversRunning: 2, serverDrafts: 1, templatesCustom: 3, templatesStable: 4,
  templatesExperimental: 2, templatesPinned: 1, dnsEnabled: true, network: 'bridge', host: 'other', arch: 'x64',
};

/** Every request the job tries to make; nothing ever leaves the test. */
function stubFetch(t: { after: (fn: () => void) => void }): { url: string; body: any }[] {
  const sent: { url: string; body: any }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return new Response(null, { status: 200 });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = real;
  });
  return sent;
}

const sources: TelemetrySources = {
  templates: () => [],
  network: async () => 'unknown',
  dnsEnabled: () => false,
};
const noServers = { list: () => [] as ServerRow[], listDrafts: () => [] as ServerRow[] };

const job = (db: DB, config: AppConfig = fakeConfig, repo = noServers, src = sources) => new TelemetryJob(config, db, repo, src);

test('getOrCreateInstanceId', async (t) => {
  await t.test('creates a random id and persists it across calls', () => {
    const db = openDb(':memory:');
    const first = getOrCreateInstanceId(db);
    const second = getOrCreateInstanceId(db);
    assert.equal(first, second);
    // Full RFC 4122 v4 shape (hyphen positions, version nibble, variant nibble)
    // — not just length/charset, so a malformed id would actually fail this.
    assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });

  await t.test('two fresh installs get different ids', () => {
    const a = getOrCreateInstanceId(openDb(':memory:'));
    const b = getOrCreateInstanceId(openDb(':memory:'));
    assert.notEqual(a, b);
  });
});

test('buildPingEvent', async (t) => {
  await t.test('the payload has exactly the documented fields, nothing identifying', () => {
    const event = buildPingEvent(fakeConfig, 'abc-123', facts);
    assert.deepEqual(Object.keys(event).sort(), ['eventName', 'props', 'sessionId', 'systemProps', 'timestamp']);
    assert.equal(event.eventName, 'heartbeat');
    assert.deepEqual(Object.keys(event.systemProps).sort(), ['appVersion', 'osName', 'osVersion', 'sdkVersion']);
    assert.equal(event.systemProps.appVersion, '1.2.3');
    assert.deepEqual(event.props, {
      instance_id: 'abc-123',
      server_count: 4,
      servers_running: 2,
      server_drafts: 1,
      templates_custom: 3,
      templates_stable: 4,
      templates_experimental: 2,
      templates_pinned: 1,
      dns_enabled: true,
      network: 'bridge',
      host: 'other',
      arch: 'x64',
    });
  });

  await t.test('every prop is a string, number or boolean, as Aptabase takes them', () => {
    for (const v of Object.values(buildPingEvent(fakeConfig, 'abc-123', facts).props)) {
      assert.ok(['string', 'number', 'boolean'].includes(typeof v));
    }
  });

  await t.test('sessionId is well under Aptabase\'s 36-char limit for non-numeric ids', () => {
    const event = buildPingEvent(fakeConfig, 'abc-123', facts);
    assert.ok(event.sessionId.length <= 36);
  });
});

test('the host is unraid only when the kernel says so, and other otherwise', () => {
  assert.equal(hostKind('6.1.106-Unraid'), 'unraid');
  assert.equal(hostKind('6.12.24-unraid'), 'unraid');
  assert.equal(hostKind('6.8.0-45-generic'), 'other');
  assert.equal(hostKind(''), 'other');
});

test('the network is host, bridge, or unknown when it can\'t be told', async (t) => {
  assert.equal(networkKindOf('host'), 'host');
  assert.equal(networkKindOf('bridge'), 'bridge');
  assert.equal(networkKindOf('default'), 'bridge');
  assert.equal(networkKindOf('factorio-net'), 'bridge');
  assert.equal(networkKindOf(undefined), 'unknown');
  assert.equal(networkKindOf(''), 'unknown');
  assert.equal(networkKindOf('none'), 'unknown');
  assert.equal(networkKindOf('container:abc'), 'unknown');

  await t.test('not in a container gives unknown', async () => {
    const d = new DockerService(fakeConfig);
    (d as any).selfContainerId = async () => null;
    assert.equal(await d.networkKind(), 'unknown');
  });
  await t.test('a failed look at its own container gives unknown, never an error', async () => {
    const d = new DockerService(fakeConfig);
    (d as any).selfContainerId = async () => {
      throw new Error('no socket');
    };
    assert.equal(await d.networkKind(), 'unknown');
    const e = new DockerService(fakeConfig);
    (e as any).selfContainerId = async () => 'abc';
    (e as any).docker = { getContainer: () => ({ inspect: async () => { throw new Error('gone'); } }) };
    assert.equal(await e.networkKind(), 'unknown');
  });
  await t.test('its own container on the host network gives host', async () => {
    const d = new DockerService(fakeConfig);
    (d as any).selfContainerId = async () => 'abc';
    (d as any).docker = { getContainer: () => ({ inspect: async () => ({ HostConfig: { NetworkMode: 'host' } }) }) };
    assert.equal(await d.networkKind(), 'host');
  });
});

test('templates follow Stable, follow Experimental, or are pinned to a version', () => {
  assert.equal(templateVersionKind('stable'), 'stable');
  assert.equal(templateVersionKind('latest'), 'experimental');
  assert.equal(templateVersionKind('2.0.28'), 'pinned');
});

test('the ping counts servers, drafts and published templates from what FSM already knows', async () => {
  const servers = [{ status: 'running' }, { status: 'stopped' }, { status: 'running' }] as ServerRow[];
  const repo = { list: () => servers, listDrafts: () => [{}] as ServerRow[] };
  const templates = [
    { builtin: 'space-age-stable', published: 1, factorio_tag: 'stable' },
    { builtin: 'base-experimental', published: 1, factorio_tag: 'latest' },
    { builtin: null, published: 1, factorio_tag: '2.0.28' },
    { builtin: null, published: 1, factorio_tag: 'stable' },
    { builtin: null, published: 0, factorio_tag: 'latest' },
  ];
  const got = await job(openDb(':memory:'), fakeConfig, repo, {
    templates: () => templates,
    network: async () => { throw new Error('docker down'); },
    dnsEnabled: () => true,
  }).facts();
  assert.deepEqual({ ...got, host: undefined, arch: undefined }, {
    serverCount: 3, serversRunning: 2, serverDrafts: 1, templatesCustom: 3,
    templatesStable: 2, templatesExperimental: 1, templatesPinned: 1,
    dnsEnabled: true, network: 'unknown', host: undefined, arch: undefined,
  });
  assert.equal(got.arch, process.arch);
});

test('TELEMETRY_ENABLED=false locks usage statistics off, whatever is saved', async (t) => {
  const sent = stubFetch(t);
  const db = openDb(':memory:');
  setAdvanced(db, { telemetry: 1 });
  const off = job(db, { ...fakeConfig, telemetryEnabled: false });
  assert.equal(off.lock(), 'env');
  assert.equal(off.enabled(), false);
  assert.equal(off.status().enabled, false);
  await off.runOnce();
  assert.equal(sent.length, 0);
});

test('without a collector usage statistics stay off', () => {
  assert.equal(telemetryLock({ telemetryEnabled: true, aptabaseHost: '', aptabaseAppKey: 'k' }), 'collector');
  assert.equal(telemetryLock({ telemetryEnabled: true, aptabaseHost: 'https://x.invalid', aptabaseAppKey: '' }), 'collector');
  assert.equal(telemetryLock(fakeConfig), null);
});

test('turning usage statistics off stops the pings, and turning them on waits for the next one', async (t) => {
  const sent = stubFetch(t);
  const db = openDb(':memory:');
  const j = job(db);
  await j.runOnce();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://collector.invalid/api/v0/event');
  setAdvanced(db, { telemetry: 0 });
  assert.equal(j.status().enabled, false);
  await j.runOnce();
  assert.equal(sent.length, 1, 'no ping once it is off');
  setAdvanced(db, { telemetry: 1 });
  assert.equal(sent.length, 1, 'turning it on sends nothing by itself');
  await j.runOnce();
  assert.equal(sent.length, 2);
});

test('usage statistics turned off stay off after a restart', async (t) => {
  const sent = stubFetch(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fsm-telemetry-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'manager.db');
  const first = openDb(file);
  setAdvanced(first, { telemetry: 0 });
  first.close();
  const again = openDb(file);
  t.after(() => again.close());
  const j = job(again);
  assert.equal(j.enabled(), false);
  await j.runOnce();
  assert.equal(sent.length, 0);
});
