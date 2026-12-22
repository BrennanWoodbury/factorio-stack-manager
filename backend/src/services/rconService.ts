import { Rcon } from 'rcon-client';
import type { AppConfig } from '../config.js';
import type { ServerRow } from '../db/models.js';
import { RconError } from '../lib/errors.js';
import { parseAllPlayers, parseFactorioTime, parsePlayers, playerCommandWorked, type PlayerCommand, type WorldPlayer } from '../lib/factorioReplies.js';
import { isOnePlayer } from '../lib/schemas.js';
import { RCON_PORT_INTERNAL } from './dockerService.js';
import { t } from '../lib/i18n.js';

interface Target {
  host: string;
  port: number;
  password: string;
}

/**
 * Where to dial a server's RCON. Every game container publishes RCON on the host's
 * 127.0.0.1:<rcon_port>, so a manager on the host's network (or a dev backend run on
 * the host, RCON_MODE=loopback) dials that. A manager on a bridge can't reach the
 * host's loopback and instead dials the container by name over the Factorio network.
 */
export function rconTarget(
  server: Pick<ServerRow, 'id' | 'rcon_port' | 'rcon_password'>,
  mode: AppConfig['rconMode'],
  hostNetwork: boolean,
): Target {
  if (hostNetwork || mode === 'loopback') {
    return { host: '127.0.0.1', port: server.rcon_port, password: server.rcon_password };
  }
  return { host: `ftm-${server.id}`, port: RCON_PORT_INTERNAL, password: server.rcon_password };
}

/**
 * Maintains RCON connections to running servers. `send` is the one way to talk to a
 * server; the methods below it read one thing each (who is online, everyone who has joined,
 * in-game time) by sending a command and parsing the reply with lib/factorioReplies. Add a new
 * read the same way.
 * Connections are lazy and pooled per server; a dropped connection is transparently
 * re-established on the next call.
 *
 * RCON is never reachable from outside the host; see rconTarget for how it's dialled.
 */
export class RconService {
  private pool = new Map<string, Rcon>();
  /** Set at startup when the manager runs on the host's network. */
  hostNetwork = false;

  constructor(private readonly config: AppConfig) {}

  private targetFor(server: ServerRow): Target {
    return rconTarget(server, this.config.rconMode, this.hostNetwork);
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

  /**
   * Everyone who has ever joined the world the server is playing, and who of them is online,
   * from `/players` (which, unlike Lua commands, doesn't disable achievements). The list is part
   * of the save, so going back to an earlier save drops whoever joined after it. Factorio gives
   * names only: no join or last-seen times. Throws when the reply isn't the whole list.
   */
  async allPlayers(server: ServerRow): Promise<WorldPlayer[]> {
    const players = parseAllPlayers(await this.send(server, '/players'));
    if (!players) throw new RconError(t('rcon.player_list'));
    return players;
  }

  /**
   * Kick, ban, promote or whitelist a player, or undo it. Factorio saves each at once in the
   * server's own list files. Throws with Factorio's words when it refuses.
   */
  async player(server: ServerRow, command: PlayerCommand, name: string, reason = ''): Promise<void> {
    if (!isOnePlayer(name)) throw new RconError(t('players.errors.one_name'));
    // One line, so a reason can never hold anything but words.
    const words = reason.replace(/[\p{Cc}\s]+/gu, ' ').trim();
    const reply = await this.send(server, `/${command} ${name}${words ? ` ${words}` : ''}`);
    if (!playerCommandWorked(command, reply)) throw new RconError(t('players.errors.refused', { reply: reply.trim() }));
  }

  /** Let only whitelisted players join from now on, or anyone again. Factorio answers with a blank line. */
  async useWhitelist(server: ServerRow, on: boolean): Promise<void> {
    const reply = (await this.send(server, `/whitelist ${on ? 'enable' : 'disable'}`)).trim();
    if (reply) throw new RconError(t('players.errors.refused', { reply }));
  }

  /** Maintenance may disconnect players, so only an explicit game count is usable. */
  async onlineCount(server: ServerRow): Promise<number> {
    const { declared, names } = parsePlayers(await this.send(server, '/players online count'));
    if (declared !== null && Number.isSafeInteger(declared) && names.length <= declared) return declared;
    throw new RconError(t('rcon.player_count'));
  }

  /**
   * How long the map has been played, in seconds, from `/time` (which, unlike Lua
   * commands, doesn't disable achievements). 0 in a world nobody has played yet; null when
   * the reply isn't a time.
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
