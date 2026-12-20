import './env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type os from 'node:os';
import { LanAnnouncer, findLans, openSender, type RunningGame } from '../src/services/lanAnnouncer.js';
import { serverFiles } from '../src/services/serverFiles.js';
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
  assert.deepEqual(findLans(UNRAID, flags), [{ name: 'eno1', address: '10.0.0.5', broadcast: '10.0.0.255' }, { name: 'br0', address: '192.168.1.10', broadcast: '192.168.1.255' }]);
});

test('never announces on Docker bridges, container ends, VM NAT, loopback or WireGuard', () => {
  const names = findLans(UNRAID, flags).map((l) => l.name);
  for (const skipped of ['lo', 'wg0', 'virbr0', 'docker0', 'br-0123456789ab', 'veth1a2b3c']) assert.ok(!names.includes(skipped), skipped);
});

test('a tunnel is skipped by its point-to-point flag even with a broadcast-sized netmask and an unknown name', () => {
  assert.deepEqual(findLans({ tailnet0: [v4('100.64.0.2', '255.255.255.0')] }, () => 0x10 | 0x1), []);
  // Where flags can't be read, a /32 address is still never a LAN.
  assert.deepEqual(findLans({ wgx: [v4('10.9.0.1', '255.255.255.255')] }, () => null), []);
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

/** Stands in for the sending socket: records what's sent. */
class FakeSocket extends EventEmitter {
  sent: { bytes: string; port: number; address: string }[] = [];
  closed = false;
  close() { this.closed = true; }
  send(msg: Buffer, port: number, address: string) { this.sent.push({ bytes: msg.toString('hex'), port, address }); }
  take() { return this.sent.splice(0).map((s) => `${s.bytes} ${s.address}:${s.port}`); }
}

/** An announcer on UNRAID's LANs, started, with its first announcement cleared away. */
async function announcer(t: { after: (fn: () => void) => void }, running: () => Promise<RunningGame[]>, visible: (id: string) => boolean = () => true) {
  const sockets: FakeSocket[] = [];
  const lan = new LanAnnouncer({
    running, lanVisible: visible, gamePorts: [34197, 34296], interfaces: () => UNRAID, flags,
    openSocket: async () => { const s = new FakeSocket(); sockets.push(s); return s as unknown as dgram.Socket; },
  });
  t.after(() => lan.stop());
  lan.start();
  await new Promise((r) => setImmediate(r));
  for (const s of sockets) s.take();
  return { lan, sockets };
}

test('a running server is announced on each LAN with the bytes Factorio itself sends', async (t) => {
  const { lan, sockets } = await announcer(t, async () => [{ id: 'a', port: 34198 }]);
  await lan.announce();
  // Captured from a real 2.1.25 server on port 34198: 0f9685.
  assert.deepEqual(sockets[0].take(), ['0f9685 10.0.0.255:34196', '0f9685 192.168.1.255:34196']);
});

test('only servers started with LAN visibility on are announced', async (t) => {
  const { lan, sockets } = await announcer(t, async () => [{ id: 'shown', port: 34197 }, { id: 'hidden', port: 34198 }], (id) => id === 'shown');
  await lan.announce();
  assert.deepEqual(sockets[0].take(), ['0f9585 10.0.0.255:34196', '0f9585 192.168.1.255:34196']);
});

test('a server that starts is announced the next time round, and one that stops no longer is', async (t) => {
  let games: RunningGame[] = [{ id: 'a', port: 34197 }];
  const { lan, sockets } = await announcer(t, async () => games);
  games = [{ id: 'b', port: 34198 }];
  await lan.announce();
  assert.deepEqual(sockets[0].take(), ['0f9685 10.0.0.255:34196', '0f9685 192.168.1.255:34196']);
  games = [];
  await lan.announce();
  assert.deepEqual(sockets[0].take(), []);
});

test('while Docker cannot be asked, the servers last seen running are still announced', async (t) => {
  let down = false;
  const { lan, sockets } = await announcer(t, async () => {
    if (down) throw new Error('docker is restarting');
    return [{ id: 'a', port: 34197 }];
  });
  down = true;
  await lan.announce();
  assert.equal(sockets[0].take().length, 2);
});

test('a failed socket is replaced at the next announcement', async (t) => {
  const { lan, sockets } = await announcer(t, async () => [{ id: 'a', port: 34197 }]);
  sockets[0].emit('error', new Error('network went away'));
  await lan.announce();
  assert.equal(sockets[0].closed, true);
  assert.equal(sockets[1].take().length, 2);
});

test('nothing is announced until it is started, as on a bridge network, or after it is stopped', async (t) => {
  let asked = 0;
  const running = async () => (asked++, [{ id: 'a', port: 34197 }]);
  const idle = new LanAnnouncer({ running, lanVisible: () => true, gamePorts: [34197, 34296] });
  await idle.announce();
  assert.equal(asked, 0);
  assert.deepEqual(idle.status(), { hostNetwork: false, addresses: [] });

  const { lan, sockets } = await announcer(t, running);
  assert.equal(lan.status().hostNetwork, true);
  lan.stop();
  await lan.announce();
  assert.deepEqual(sockets[0].take(), []);
});

test('the sending socket gives up a port a Factorio game or server may need', async () => {
  const offered: number[] = [];
  // Refuse the first port the system picks, as if it were 34196.
  const socket = await openSender((port) => offered.push(port) === 1);
  const { port } = socket.address();
  assert.equal(offered.length, 2);
  assert.equal(port, offered[1]);
  // The refused one is free again, for a game that binds it without sharing.
  const game = dgram.createSocket({ type: 'udp4', reuseAddr: false });
  await new Promise<void>((resolve, reject) => game.once('error', reject).bind(offered[0], resolve));
  await new Promise<void>((r) => game.close(() => r()));
  await new Promise<void>((r) => socket.close(() => r()));
});

test('LAN visibility is what the server started with: the settings file written at its last start', (t) => {
  const id = 'lan-visible-test';
  const file = path.join(serverFiles.configDir(id), 'server-settings.json');
  t.after(() => fs.rmSync(path.dirname(serverFiles.configDir(id)), { recursive: true, force: true }));
  assert.equal(serverFiles.startedLanVisible(id), false, 'never started');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const [text, shown] of [['{"visibility":{"public":false,"lan":true}}', true], ['{"visibility":{"public":true,"lan":false}}', false], ['{}', false], ['{"visib', false]] as const) {
    fs.writeFileSync(file, text);
    assert.equal(serverFiles.startedLanVisible(id), shown, text);
  }
});

test('the web UI is on 8080 on a bridge and 34190 on the host network unless PORT is set', () => {
  assert.equal(webPort({ port: 8080, portExplicit: false }, false), 8080);
  assert.equal(webPort({ port: 8080, portExplicit: false }, true), HOST_NETWORK_PORT);
  assert.equal(HOST_NETWORK_PORT, 34190);
  assert.equal(webPort({ port: 9081, portExplicit: true }, true), 9081);
  assert.equal(webPort({ port: 9081, portExplicit: true }, false), 9081);
});

test('the status gives this computer\'s own address on each LAN, and none on a Docker network', async (t) => {
  const { lan } = await announcer(t, async () => []);
  const own = findLans(UNRAID, flags).map((l) => l.address);
  assert.equal(own.length, 2);
  assert.deepEqual(lan.status(), { hostNetwork: true, addresses: own });
  lan.stop();
  assert.deepEqual(lan.status(), { hostNetwork: false, addresses: [] });
});
