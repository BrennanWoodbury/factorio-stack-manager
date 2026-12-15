import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import { getLogger } from '../lib/logger.js';
import { Scheduled } from '../lib/schedule.js';

const log = getLogger('lan');

/**
 * Relays Factorio's LAN announcements from games on Docker bridges to the real LAN, so
 * servers with LAN visibility on show up in Browse LAN games on other machines.
 *
 * A Factorio server with `visibility.lan` broadcasts a few bytes (a type byte, then its
 * game port, little-endian) to UDP 34196 every 2 seconds, on every network it's on. A
 * client hearing one asks the sender's address, at that game port, for the details. A
 * game on a Docker bridge only reaches the bridge, so the LAN never hears it.
 *
 * This runs only when FSM itself is on the host's network: there it hears the bridges
 * (the host has an address on each) and sends each announcement unchanged to the LAN's
 * broadcast address. The copy comes from the host's LAN address, where Docker publishes
 * the game port, so the client's question reaches the game. Factorio only announces with
 * LAN on, so that checkbox is the switch; nothing here reads a server's config.
 */

export const LAN_PORT = 34196;
/** How often to re-read the interfaces and, while the port is busy, try it again. */
const CHECK = '*/30 * * * * *';
/** How soon an announcement from an unknown network may re-read the interfaces. */
const REFRESH_MIN_MS = 5_000;
/** Forget a game's announcements after this long without one, so its return is logged. */
const FORGET_MS = 5 * 60_000;

/** Docker's own bridges: the default one and user-defined ones such as factorio-net. */
const DOCKER_BRIDGE = /^(docker|br-)/;
/** Never real LANs: Docker, container ends, VM NAT bridges and tunnels such as WireGuard. */
const NOT_LAN = /^(docker|br-|veth|virbr|wg|tun|tap)/;
const IFF_BROADCAST = 0x2;
const IFF_POINTOPOINT = 0x10;

type Interfaces = NodeJS.Dict<os.NetworkInterfaceInfo[]>;

export interface Subnet {
  name: string;
  network: number;
  mask: number;
  broadcast: string;
}

export interface RelayPlan {
  /** Every IPv4 address the host has; packets from these are the host's own. */
  own: Set<string>;
  /** Docker bridges: announcements from games here are relayed. */
  sources: Subnet[];
  /** The LANs to announce on, one per broadcast address. */
  targets: Subnet[];
}

function toInt(ip: string): number {
  return ip.split('.').reduce((n, b) => ((n << 8) | Number(b)) >>> 0, 0);
}

function toIp(n: number): string {
  return [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
}

function subnet(name: string, address: string, netmask: string): Subnet {
  const mask = toInt(netmask);
  const network = (toInt(address) & mask) >>> 0;
  return { name, network, mask, broadcast: toIp((network | ~mask) >>> 0) };
}

/** An interface's kernel flags, or null when they can't be read (not Linux). */
export function interfaceFlags(name: string): number | null {
  try {
    return Number.parseInt(fs.readFileSync(`/sys/class/net/${name}/flags`, 'utf8').trim(), 16);
  } catch {
    return null;
  }
}

/**
 * Which interfaces to listen for and announce on. A LAN is any IPv4 interface that can
 * broadcast and isn't Docker's, a VM's or a tunnel's; Unraid's `br0` is a LAN (a Linux
 * bridge, not Docker's), and its `shim-br0` on the same subnet shares its broadcast
 * address, which is announced on once.
 */
export function planRelay(interfaces: Interfaces, flags: (name: string) => number | null = interfaceFlags): RelayPlan {
  const own = new Set<string>();
  const sources: Subnet[] = [];
  const targets: Subnet[] = [];
  for (const [name, addrs] of Object.entries(interfaces)) {
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4') continue;
      own.add(a.address);
      if (a.internal) continue;
      const net = subnet(name, a.address, a.netmask);
      if (DOCKER_BRIDGE.test(name)) sources.push(net);
      if (NOT_LAN.test(name) || net.mask >>> 0 >= toInt('255.255.255.254')) continue;
      const f = flags(name);
      if (f !== null && (!(f & IFF_BROADCAST) || f & IFF_POINTOPOINT)) continue;
      if (targets.some((t) => t.broadcast === net.broadcast)) continue;
      targets.push(net);
    }
  }
  return { own, sources, targets };
}

/**
 * Whether an announcement from this address is relayed: only from a game on a Docker
 * bridge. The host's own addresses are dropped: they're its own copies coming back, a
 * second FSM's relay, or games already on the host's network (which reach the LAN by
 * themselves). Announcements from the LAN itself are already there.
 */
export function shouldRelay(plan: RelayPlan, from: string): boolean {
  if (plan.own.has(from)) return false;
  const ip = toInt(from);
  return plan.sources.some((s) => ((ip & s.mask) >>> 0) === s.network);
}

export interface LanRelayStatus {
  /** FSM is on the host's network, so it relays. */
  hostNetwork: boolean;
  /** Listening for announcements now. */
  relaying: boolean;
  /** Something else on the host holds the port, such as a Factorio game client. */
  portBusy: boolean;
}

export class LanRelay {
  private socket?: dgram.Socket;
  private plan: RelayPlan = { own: new Set(), sources: [], targets: [] };
  private planKey = '';
  private on = false;
  private busy = false;
  private seen = new Map<string, number>();
  private opening?: Promise<void>;
  /** When an unknown sender last made the relay re-read the interfaces. */
  private lookedAt = 0;
  private readonly job = new Scheduled('LAN relay', () => CHECK, () => this.check(), { fallback: CHECK });

  constructor(
    private readonly deps: {
      port?: number;
      interfaces?: () => Interfaces;
      flags?: (name: string) => number | null;
      createSocket?: () => dgram.Socket;
    } = {},
  ) {}

  private get port(): number {
    return this.deps.port ?? LAN_PORT;
  }

  /** Start relaying, retrying the port every so often while something else holds it. */
  start(): void {
    this.on = true;
    this.job.start();
  }

  stop(): void {
    this.on = false;
    this.job.stop();
    this.socket?.close();
    this.socket = undefined;
  }

  status(): LanRelayStatus {
    return { hostNetwork: this.on, relaying: this.socket !== undefined, portBusy: this.busy };
  }

  /** Re-read the interfaces, then listen if not already. */
  async check(): Promise<void> {
    if (!this.on) return;
    this.refresh();
    const now = Date.now();
    for (const [key, at] of this.seen) if (now - at > FORGET_MS) this.seen.delete(key);
    if (this.socket) return;
    this.opening ??= this.listen().finally(() => (this.opening = undefined));
    await this.opening;
  }

  private refresh(): void {
    this.plan = planRelay((this.deps.interfaces ?? os.networkInterfaces)(), this.deps.flags);
    const key = this.plan.targets.map((t) => `${t.name} ${t.broadcast}`).join(', ');
    if (key !== this.planKey) {
      this.planKey = key;
      log.info(key ? `LAN announcements go to ${key}` : 'no LAN interface found to announce games on');
    }
  }

  private listen(): Promise<void> {
    return new Promise((resolve) => {
      // reuseAddr lets a second FSM on the same host listen too; its copies come from
      // the host's own address, so neither relays the other's.
      const socket = this.deps.createSocket?.() ?? dgram.createSocket({ type: 'udp4', reuseAddr: true });
      socket.once('error', (err: NodeJS.ErrnoException) => {
        socket.close();
        if (err.code === 'EADDRINUSE') {
          if (!this.busy) {
            log.warn(`UDP ${this.port} is in use by another program (a Factorio game on this machine?); ` +
              'LAN announcements are not relayed until it is free. That program hears the games itself.');
          }
          this.busy = true;
        } else {
          log.warn(`could not listen on UDP ${this.port} for LAN announcements`, { error: err });
        }
        resolve();
      });
      socket.bind(this.port, () => {
        socket.removeAllListeners('error');
        if (!this.on) {
          socket.close();
          return resolve();
        }
        socket.setBroadcast(true);
        socket.on('error', (err) => {
          log.warn('LAN relay socket failed; listening again shortly', { error: err });
          socket.close();
          if (this.socket === socket) this.socket = undefined;
        });
        socket.on('message', (msg, from) => this.relay(socket, msg, from.address));
        this.socket = socket;
        if (this.busy) log.info(`UDP ${this.port} is free again`);
        this.busy = false;
        log.info(`relaying LAN announcements from Docker bridges (UDP ${this.port})`);
        resolve();
      });
    });
  }

  private relay(socket: dgram.Socket, msg: Buffer, from: string): void {
    if (msg.length === 0) return;
    if (!shouldRelay(this.plan, from)) {
      // Docker creates a network's bridge when its first container starts, so a game on a
      // new network can announce before the next check has seen the bridge. Look again
      // now, at most every few seconds (the LAN's own games land here too).
      if (this.plan.own.has(from) || Date.now() - this.lookedAt < REFRESH_MIN_MS) return;
      this.lookedAt = Date.now();
      this.refresh();
      if (!shouldRelay(this.plan, from)) return;
    }
    const key = `${from} ${msg.length >= 3 ? msg.readUInt16LE(1) : '?'}`;
    if (!this.seen.has(key)) log.info(`relaying LAN announcements from ${from} (game port ${key.split(' ')[1]})`);
    this.seen.set(key, Date.now());
    for (const t of this.plan.targets) {
      socket.send(msg, this.port, t.broadcast, (err) => {
        if (err) log.debug(`could not announce on ${t.name}`, { error: err });
      });
    }
  }
}
