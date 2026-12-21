import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import { Every } from '../lib/every.js';
import { getLogger } from '../lib/logger.js';

const log = getLogger('lan');

/**
 * Announces running servers on the LAN, so those with LAN visibility on show up in
 * Factorio's Browse LAN games on other machines.
 *
 * A Factorio server with `visibility.lan` broadcasts 3 bytes to UDP 34196 every 2
 * seconds; a client hearing one asks the sender's address, at the game port it names,
 * for the details. A game on a Docker bridge only reaches the bridge, so the LAN never
 * hears it. FSM sends the same 3 bytes for it, from the host's LAN address, where Docker
 * publishes the game port.
 *
 * This runs only when FSM is on the host's network: a bridge's broadcasts stay inside it.
 * It only sends, and never listens on 34196: a Factorio game on the same machine needs
 * that port to itself to browse LAN games.
 */

export const LAN_PORT = 34196;
/** How often a Factorio server announces itself. */
const EVERY_MS = 2_000;
/**
 * The announcement's type. Factorio sets bit 0x20 on about half of them, at random;
 * clients take either.
 */
const ANNOUNCE = 0x0f;

/** Never real LANs: Docker, container ends, VM NAT bridges and tunnels such as WireGuard. */
const NOT_LAN = /^(docker|br-|veth|virbr|wg|tun|tap)/;
const IFF_BROADCAST = 0x2;
const IFF_POINTOPOINT = 0x10;

type Interfaces = NodeJS.Dict<os.NetworkInterfaceInfo[]>;

export interface Lan {
  name: string;
  /** This computer's own address on it. */
  address: string;
  broadcast: string;
}

/** A running server's game port, as Docker publishes it. */
export interface RunningGame {
  id: string;
  port: number;
}

function toInt(ip: string): number {
  return ip.split('.').reduce((n, b) => ((n << 8) | Number(b)) >>> 0, 0);
}

function toIp(n: number): string {
  return [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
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
 * The LANs to announce on, one per broadcast address. A LAN is any IPv4 interface that can
 * broadcast and isn't Docker's, a VM's or a tunnel's; Unraid's `br0` is a LAN (a Linux
 * bridge, not Docker's), and its `shim-br0` on the same subnet shares its broadcast
 * address, which is announced on once.
 */
export function findLans(interfaces: Interfaces, flags: (name: string) => number | null = interfaceFlags): Lan[] {
  const lans: Lan[] = [];
  for (const [name, addrs] of Object.entries(interfaces)) {
    if (NOT_LAN.test(name)) continue;
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const mask = toInt(a.netmask);
      if (mask >= toInt('255.255.255.254')) continue;
      const f = flags(name);
      if (f !== null && (!(f & IFF_BROADCAST) || f & IFF_POINTOPOINT)) continue;
      const broadcast = toIp((toInt(a.address) | ~mask) >>> 0);
      if (!lans.some((l) => l.broadcast === broadcast)) lans.push({ name, address: a.address, broadcast });
    }
  }
  return lans;
}

/** What a Factorio server broadcasts: the type, then its game port, little-endian. */
export function announcement(gamePort: number): Buffer {
  const msg = Buffer.alloc(3);
  msg.writeUInt8(ANNOUNCE, 0);
  msg.writeUInt16LE(gamePort, 1);
  return msg;
}

export interface LanStatus {
  /** FSM is on the host's network, so it announces servers on the LAN. */
  hostNetwork: boolean;
  /** The computer's own addresses, one per LAN; empty on a Docker network, where FSM can't see them. */
  addresses: string[];
}

export class LanAnnouncer {
  private socket?: dgram.Socket;
  private on = false;
  private busy = false;
  private lansKey = '';
  /** Servers announced last time, and their ports. */
  private announced = new Map<string, number>();
  /** The last list Docker gave; kept while Docker can't be asked, since games run on without it. */
  private games: RunningGame[] = [];
  private dockerFailing = false;
  private readonly every = new Every('LAN announcements', () => EVERY_MS, () => this.announce());

  constructor(
    private readonly deps: {
      /** This install's running servers. */
      running: () => Promise<RunningGame[]>;
      /** Whether the server was started with LAN visibility on. */
      lanVisible: (id: string) => boolean;
      /** Ports the sending socket must not take: the game ports servers may need. */
      gamePorts: readonly [number, number];
      interfaces?: () => Interfaces;
      flags?: (name: string) => number | null;
      openSocket?: () => Promise<dgram.Socket>;
    },
  ) {}

  start(): void {
    this.on = true;
    this.every.start();
  }

  stop(): void {
    this.on = false;
    this.every.stop();
    this.socket?.close();
    this.socket = undefined;
  }

  status(): LanStatus {
    return { hostNetwork: this.on, addresses: this.on ? this.lans().map((l) => l.address) : [] };
  }

  /** Announce every running server with LAN visibility on, on every LAN, once. */
  async announce(): Promise<void> {
    if (!this.on || this.busy) return;
    this.busy = true;
    try {
      const games = (await this.runningGames()).filter((g) => this.deps.lanVisible(g.id));
      this.logChanges(games);
      if (games.length === 0) return;
      // Read each time: a cable or Wi-Fi may come and go.
      const lans = this.lans();
      const socket = await this.open();
      if (!socket) return;
      for (const g of games) {
        for (const lan of lans) {
          socket.send(announcement(g.port), LAN_PORT, lan.broadcast, (err) => {
            if (err) log.debug(`could not announce on ${lan.name}`, { error: err });
          });
        }
      }
    } finally {
      this.busy = false;
    }
  }

  private async runningGames(): Promise<RunningGame[]> {
    try {
      this.games = await this.deps.running();
      this.dockerFailing = false;
    } catch (err) {
      if (!this.dockerFailing) log.warn('could not list running servers; announcing the last known ones', { error: err });
      this.dockerFailing = true;
    }
    return this.games;
  }

  private logChanges(games: RunningGame[]): void {
    const now = new Map(games.map((g) => [g.id, g.port]));
    for (const [id, port] of now) if (this.announced.get(id) !== port) log.info(`announcing ${id} on the LAN (game port ${port})`);
    for (const id of this.announced.keys()) if (!now.has(id)) log.info(`no longer announcing ${id} on the LAN`);
    this.announced = now;
  }

  private lans(): Lan[] {
    const lans = findLans((this.deps.interfaces ?? os.networkInterfaces)(), this.deps.flags);
    const key = lans.map((l) => `${l.name} ${l.broadcast}`).join(', ');
    if (key !== this.lansKey) {
      this.lansKey = key;
      log.info(key ? `LAN announcements go to ${key}` : 'no LAN interface found to announce games on');
    }
    return lans;
  }

  private async open(): Promise<dgram.Socket | undefined> {
    if (this.socket) return this.socket;
    const [low, high] = this.deps.gamePorts;
    const socket = await (this.deps.openSocket ?? (() => openSender((port) => port === LAN_PORT || (port >= low && port <= high))))();
    if (!this.on) {
      socket.close(); // stopped while it was opening
      return undefined;
    }
    socket.on('error', (err) => {
      log.warn('LAN announcement socket failed; opening another', { error: err });
      socket.close();
      if (this.socket === socket) this.socket = undefined;
    });
    this.socket = socket;
    return socket;
  }
}

/**
 * A socket that can broadcast, on a port the system picks. The system may pick 34196 or a
 * game port, which a Factorio game or server would then find taken, so try again for those.
 */
export async function openSender(avoid: (port: number) => boolean): Promise<dgram.Socket> {
  for (;;) {
    const socket = dgram.createSocket('udp4');
    await new Promise<void>((resolve, reject) => {
      socket.once('error', (err) => {
        socket.close();
        reject(err);
      });
      socket.bind(0, () => {
        socket.removeAllListeners('error');
        resolve();
      });
    });
    if (avoid(socket.address().port)) {
      socket.close();
      continue;
    }
    socket.setBroadcast(true);
    return socket;
  }
}
