import { Rcon } from 'rcon-client';
import type { AppConfig } from '../config.js';
import type { ServerRow } from '../db/models.js';
import { RconError } from '../lib/errors.js';
import { parseFactorioTime, parsePlayers } from '../lib/factorioReplies.js';
import { RCON_PORT_INTERNAL } from './dockerService.js';
import { t } from '../lib/i18n.js';

interface Target {
  host: string;
  port: number;
  password: string;
}

/**
 * Maintains RCON connections to running servers. `send` is the one way to talk to a
 * server; the methods below it read one thing each (players, in-game time) by sending a
 * command and parsing the reply with lib/factorioReplies. Add a new read the same way.
 * Connections are lazy and pooled per server; a dropped connection is transparently
 * re-established on the next call.
 *
 * RCON is never reachable from outside the host: in 'network' mode we dial the
 * Factorio container directly over the shared Docker network; in 'loopback' mode
 * (local dev) we dial 127.0.0.1 on the published RCON port.
 */
export class RconService {
  private pool = new Map<string, Rcon>();

  constructor(private readonly config: AppConfig) {}

  private targetFor(server: ServerRow): Target {
    if (this.config.rconMode === 'loopback') {
      return { host: '127.0.0.1', port: server.rcon_port, password: server.rcon_password };
    }
    // 'network': reach the container by its network alias on the internal port.
    return {
      host: `ftm-${server.id}`,
      port: RCON_PORT_INTERNAL,
      password: server.rcon_password,
    };
  }

  private async connect(server: ServerRow): Promise<Rcon> {
    const existing = this.pool.get(server.id);
    if (existing) return existing;
    const target = this.targetFor(server);
    const rcon = new Rcon(target);
    // Docker may publish the port before Factorio is ready to authenticate.
    // Listen before connect() so an early socket reset cannot crash the manager.
    const forget = () => {
      if (this.pool.get(server.id) === rcon) this.pool.delete(server.id);
    };
    rcon.on('end', forget);
    rcon.on('error', forget);
    try {
      await rcon.connect();
    } catch (err) {
      throw new RconError(t('rcon.connect', { host: target.host, port: target.port, error: (err as Error).message }));
    }
    this.pool.set(server.id, rcon);
    return rcon;
  }

  /** Send a raw command string and return the server's textual response. */
  async send(server: ServerRow, command: string): Promise<string> {
    const rcon = await this.connect(server);
    try {
      return await rcon.send(command);
    } catch (err) {
      // Drop a possibly-broken connection so the next call reconnects.
      this.pool.delete(server.id);
      try {
        await rcon.end();
      } catch {
        /* ignore */
      }
      throw new RconError(t('rcon.command', { error: (err as Error).message }));
    }
  }

  /**
   * Query the online player list. Uses Factorio's `/players online` console
   * command and parses its output:
   *   "Online players (2):\n  alice (online)\n  bob (online)"
   */
  async players(server: ServerRow): Promise<{ count: number; names: string[] }> {
    const { declared, names } = parsePlayers(await this.send(server, '/players online'));
    return { count: declared ?? names.length, names };
  }

  /** Maintenance may disconnect players, so only an explicit game count is usable. */
  async onlineCount(server: ServerRow): Promise<number> {
    const { declared, names } = parsePlayers(await this.send(server, '/players online count'));
    if (declared !== null && Number.isSafeInteger(declared) && names.length <= declared) return declared;
    throw new RconError(t('rcon.player_count'));
  }

  /**
   * How long the map has been played, in seconds, from `/time` (which, unlike Lua
   * commands, doesn't disable achievements). Null when the reply isn't a time.
   */
  async gameTime(server: ServerRow): Promise<number | null> {
    return parseFactorioTime(await this.send(server, '/time'));
  }

  async announce(server: ServerRow, message: string): Promise<void> {
    const reply = await this.send(server, `/shout ${message}`);
    if (reply.trim()) throw new RconError(t('rcon.announce', { reply: reply.trim() }));
  }

  /** Close a server's connection (on stop/delete). Idempotent. */
  async disconnect(serverId: string): Promise<void> {
    const rcon = this.pool.get(serverId);
    if (!rcon) return;
    this.pool.delete(serverId);
    try {
      await rcon.end();
    } catch {
      /* ignore */
    }
  }

  async disconnectAll(): Promise<void> {
    await Promise.all([...this.pool.keys()].map((id) => this.disconnect(id)));
  }
}
