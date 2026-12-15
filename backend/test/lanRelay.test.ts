import './env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import type os from 'node:os';
import { LanRelay, planRelay, shouldRelay } from '../src/services/lanRelay.js';
import { rconTarget } from '../src/services/rconService.js';
import { DockerService, containerIdCandidates, isHostNetwork } from '../src/services/dockerService.js';
import { HOST_NETWORK_PORT, webPort, type AppConfig } from '../src/config.js';

const v4 = (address: string, netmask: string, internal = false): os.NetworkInterfaceInfo => ({
  address, netmask, internal, family: 'IPv4', mac: '00:00:00:00:00:00', cidr: null,
});

/** What an Unraid box with Docker, a VM and WireGuard looks like. */
const UNRAID = {
  lo: [v4('127.0.0.1', '255.0.0.0', true)],
  eno1: [v4('10.0.0.5', '255.255.255.0')],
  br0: [v4('192.168.1.10', '255.255.255.0')],
  'shim-br0': [v4('192.168.1.11', '255.255.255.0')],
  wg0: [v4('10.253.0.1', '255.255.255.255')],
  virbr0: [v4('192.168.122.1', '255.255.255.0')],
  docker0: [v4('172.17.0.1', '255.255.0.0')],
  'br-0123456789ab': [v4('172.18.0.1', '255.255.0.0')],
  veth1a2b3c: [],
};
/** Kernel flags: a LAN can broadcast, a WireGuard tunnel is point-to-point. */
const flags = (name: string) => (name.startsWith('wg') ? 0x10 | 0x1 : 0x2 | 0x1);

test('announces on each real LAN once: Unraid br0 counts, shim-br0 on the same subnet does not add a second', () => {
  const plan = planRelay(UNRAID, flags);
  assert.deepEqual(plan.targets.map((t) => [t.name, t.broadcast]), [['eno1', '10.0.0.255'], ['br0', '192.168.1.255']]);
});

test('never announces on Docker bridges, container ends, VM NAT, loopback or WireGuard', () => {
  const names = planRelay(UNRAID, flags).targets.map((t) => t.name);
  for (const skipped of ['lo', 'wg0', 'virbr0', 'docker0', 'br-0123456789ab', 'veth1a2b3c']) assert.ok(!names.includes(skipped), skipped);
});

test('a tunnel is skipped by its point-to-point flag even with a broadcast-sized netmask and an unknown name', () => {
  const plan = planRelay({ tailnet0: [v4('100.64.0.2', '255.255.255.0')] }, () => 0x10 | 0x1);
  assert.deepEqual(plan.targets, []);
  // Where flags can't be read, a /32 address is still never a LAN.
  assert.deepEqual(planRelay({ wgx: [v4('10.9.0.1', '255.255.255.255')] }, () => null).targets, []);
});

test('relays games on Docker bridges only', () => {
  const plan = planRelay(UNRAID, flags);
  assert.equal(shouldRelay(plan, '172.18.0.3'), true, 'a game on factorio-net');
  assert.equal(shouldRelay(plan, '172.17.0.9'), true, 'a game on the default bridge');
  assert.equal(shouldRelay(plan, '192.168.1.50'), false, 'a game elsewhere on the LAN is already there');
  assert.equal(shouldRelay(plan, '192.168.122.40'), false, 'a VM behind NAT');
});

test("drops the host's own addresses: its relayed copies, a second FSM's, and games on the host network", () => {
  const plan = planRelay(UNRAID, flags);
  for (const own of ['192.168.1.10', '192.168.1.11', '10.0.0.5', '172.18.0.1', '172.17.0.1', '127.0.0.1']) {
    assert.equal(shouldRelay(plan, own), false, own);
  }
});

/** A free UDP port, for a relay that mustn't touch the real 34196. */
async function freePort(): Promise<number> {
  const s = dgram.createSocket('udp4');
  await new Promise<void>((r) => s.bind(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

test('while another program holds the port the relay waits, and listens once it is free', async (t) => {
  const port = await freePort();
  // A Factorio game client binds without SO_REUSEADDR, which keeps everyone else off.
  const client = dgram.createSocket({ type: 'udp4', reuseAddr: false });
  await new Promise<void>((r) => client.bind(port, r));
  const relay = new LanRelay({ port, interfaces: () => UNRAID, flags });
  t.after(() => relay.stop());
  relay.start();
  await relay.check();
  assert.deepEqual(relay.status(), { hostNetwork: true, relaying: false, portBusy: true });

  await new Promise<void>((r) => client.close(() => r()));
  await relay.check(); // what the scheduled retry does
  assert.deepEqual(relay.status(), { hostNetwork: true, relaying: true, portBusy: false });
});

test('the relay is off until started, as on a bridge network', () => {
  assert.deepEqual(new LanRelay().status(), { hostNetwork: false, relaying: false, portBusy: false });
});

test('FSM is on the host network only when its container says NetworkMode host', () => {
  assert.equal(isHostNetwork('host'), true);
  for (const mode of ['bridge', 'default', 'factorio-net', 'container:abc', undefined, null]) assert.equal(isHostNetwork(mode), false, String(mode));
});

const ID = 'a'.repeat(64);
const LAYER = 'b'.repeat(64);

function dockerWith(inspect: (id: string) => Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const service = new DockerService({ factorioNetwork: 'factorio-net' } as unknown as AppConfig);
  (service as unknown as { docker: unknown }).docker = {
    getContainer: (id: string) => ({ inspect: async () => inspect(id) }),
    ...extra,
  };
  return service;
}

test('a host-network container finds itself from the containers/<id> mounts even when a layer hash comes first', () => {
  const mountinfo = [
    `1 0 0:1 / / rw - overlay overlay rw,lowerdir=/var/lib/docker/overlay2/${LAYER}/diff`,
    `2 1 8:1 /var/lib/docker/containers/${ID}/resolv.conf /etc/resolv.conf rw - ext4 /dev/sda1 rw`,
  ].join('\n');
  assert.deepEqual(containerIdCandidates(mountinfo), [ID, LAYER]);
});

test('detects host networking from its own container, and treats an uncontainerised FSM as not', async (t) => {
  const os = await import('node:os');
  t.mock.method(os.default, 'hostname', () => ID.slice(0, 12));
  const host = dockerWith((id) => {
    if (!ID.startsWith(id)) throw new Error('no such container');
    return { Id: ID, HostConfig: { NetworkMode: 'host' } };
  });
  assert.equal(await host.onHostNetwork(), true);
  const bridge = dockerWith(() => ({ Id: ID, HostConfig: { NetworkMode: 'bridge' } }));
  assert.equal(await bridge.onHostNetwork(), false);
  const none = dockerWith(() => {
    throw new Error('no such container');
  });
  assert.equal(await none.onHostNetwork(), false);
});

test('on host networking FSM does not try to join factorio-net', async (t) => {
  const os = await import('node:os');
  t.mock.method(os.default, 'hostname', () => ID.slice(0, 12));
  let joined = 0;
  const network = { inspect: async () => ({ Containers: {} }), connect: async () => void joined++ };
  const host = dockerWith(() => ({ Id: ID, HostConfig: { NetworkMode: 'host' } }), { getNetwork: () => network });
  await host.ensureSelfOnNetwork();
  assert.equal(joined, 0);
  const bridge = dockerWith(() => ({ Id: ID, HostConfig: { NetworkMode: 'bridge' } }), { getNetwork: () => network });
  await bridge.ensureSelfOnNetwork();
  assert.equal(joined, 1);
});

test('on host networking RCON goes to the published loopback port, whatever RCON_MODE says', () => {
  const server = { id: 'abc', rcon_port: 27020, rcon_password: 'pw' };
  assert.deepEqual(rconTarget(server, 'network', true), { host: '127.0.0.1', port: 27020, password: 'pw' });
  assert.deepEqual(rconTarget(server, 'loopback', true), { host: '127.0.0.1', port: 27020, password: 'pw' });
  assert.deepEqual(rconTarget(server, 'network', false), { host: 'ftm-abc', port: 27015, password: 'pw' });
  assert.deepEqual(rconTarget(server, 'loopback', false), { host: '127.0.0.1', port: 27020, password: 'pw' });
});

/** Stands in for the relay's UDP socket: delivers a packet, records what's sent. */
class FakeSocket extends EventEmitter {
  sent: { bytes: string; port: number; address: string }[] = [];
  bind(_port: number, done: () => void) { queueMicrotask(done); }
  setBroadcast() {}
  close() {}
  send(msg: Buffer, port: number, address: string) { this.sent.push({ bytes: msg.toString('hex'), port, address }); }
  hear(bytes: number[], address: string) { this.emit('message', Buffer.from(bytes), { address, port: 40000 }); }
}

test('an announcement from a bridged game goes out unchanged to each LAN broadcast address', async (t) => {
  const socket = new FakeSocket();
  const relay = new LanRelay({ interfaces: () => UNRAID, flags, createSocket: () => socket as unknown as dgram.Socket });
  t.after(() => relay.stop());
  relay.start();
  await relay.check();
  assert.equal(relay.status().relaying, true);

  socket.hear([0x0f, 0x95, 0x85], '172.18.0.3'); // a game on factorio-net, port 34197
  socket.hear([0x0f, 0x95, 0x85], '192.168.1.10'); // the relay's own copy coming back
  socket.hear([0x2f, 0x96, 0x85], '192.168.1.50'); // a game elsewhere on the LAN
  assert.deepEqual(socket.sent, [
    { bytes: '0f9585', port: 34196, address: '10.0.0.255' },
    { bytes: '0f9585', port: 34196, address: '192.168.1.255' },
  ]);
});

test("a game on a network Docker created since the last check is relayed straight away", async (t) => {
  const socket = new FakeSocket();
  let interfaces: Record<string, os.NetworkInterfaceInfo[]> = { eno1: UNRAID.eno1 };
  const relay = new LanRelay({ interfaces: () => interfaces, flags, createSocket: () => socket as unknown as dgram.Socket });
  t.after(() => relay.stop());
  relay.start();
  await relay.check();
  interfaces = { ...interfaces, 'br-0123456789ab': UNRAID['br-0123456789ab'] }; // the first game starts
  socket.hear([0x0f, 0x95, 0x85], '172.18.0.2');
  assert.deepEqual(socket.sent.map((s) => s.address), ['10.0.0.255']);
});

test('starting and checking at once listens on one socket, not two', async (t) => {
  let opened = 0;
  const relay = new LanRelay({ interfaces: () => UNRAID, flags, createSocket: () => (opened++, new FakeSocket() as unknown as dgram.Socket) });
  t.after(() => relay.stop());
  relay.start(); // checks straight away
  await Promise.all([relay.check(), relay.check()]);
  assert.equal(opened, 1);
});

test('the web UI is on 8080 on a bridge and 34190 on the host network unless PORT is set', () => {
  assert.equal(webPort({ port: 8080, portExplicit: false }, false), 8080);
  assert.equal(webPort({ port: 8080, portExplicit: false }, true), HOST_NETWORK_PORT);
  assert.equal(HOST_NETWORK_PORT, 34190);
  assert.equal(webPort({ port: 9081, portExplicit: true }, true), 9081);
  assert.equal(webPort({ port: 9081, portExplicit: true }, false), 9081);
});
