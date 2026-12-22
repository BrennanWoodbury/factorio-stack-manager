import type { DB } from '../db/index.js';
import { kvJson, setKvJson } from '../db/index.js';
import type { ServerRow } from '../db/models.js';
import { playTimeFits } from '../jobs/playTime.js';
import { ConflictError } from '../lib/errors.js';
import type { WorldPlayer } from '../lib/factorioReplies.js';
import { msg, t } from '../lib/i18n.js';
import { getLogger } from '../lib/logger.js';
import type { RconService } from './rconService.js';
import { serverFiles, type Ban } from './serverFiles.js';
import type { ServerManager } from './serverManager.js';

const log = getLogger('players');

/** Everyone in a server's world as last read, when, and the save it was playing. */
interface PlayerList {
  at: string;
  save?: string;
  players: WorldPlayer[];
  /** When FSM last saw each player online, by name in lower case. Kept when the world changes. */
  seen: Record<string, string>;
}

/** Where a name on a server's whitelist or admin list comes from. Only the server's own can be removed on the server. */
export type NameSource = { from: 'server' | 'global' } | { from: 'template'; template: string };

export interface PlayerEntry {
  name: string;
  /** Has joined the world being played. */
  joined: boolean;
  online: boolean;
  /** When FSM last saw them online; null when it never has. */
  lastOnline: string | null;
  admin: NameSource | null;
  whitelisted: NameSource | null;
  banned: { reason: string | null } | null;
}

export interface ServerPlayers {
  running: boolean;
  /** When the world's players were read; null when FSM doesn't know them, as after a restore. */
  at: string | null;
  /** Why a running server's players couldn't be read now. The list is then the last one read. */
  error: string | null;
  /** Everyone who has joined the world, or is an admin, whitelisted or banned, by name. */
  players: PlayerEntry[];
  /** Players on the whitelist; 0 lets anyone join. */
  whitelistCount: number;
  hasPassword: boolean;
}

/** The tab asks every few seconds: write no more than this often when nothing changed. */
const WRITE_EVERY_MS = 60_000;

const kvKey = (id: string) => `players:${id}`;
const key = (name: string) => name.toLowerCase();

/**
 * Who has joined each server's world, who is on its lists, and kicking and banning. Factorio keeps
 * the players in the save and gives names only, so FSM notes when it last saw each one online: at
 * every play time read (jobs/playTime) and whenever someone looks at the Players tab.
 *
 * The whitelist and admin list are changed through ServerManager, like in Config. Bans are
 * Factorio's own (`server-banlist.json`), per server.
 */
export class PlayersService {
  constructor(
    private readonly db: DB,
    private readonly manager: Pick<ServerManager, 'get' | 'currentWorld' | 'namesBySource' | 'getServerWhitelist' | 'getServerAdminlist' | 'access' | 'event'>,
    private readonly rcon: Pick<RconService, 'allPlayers' | 'player'>,
    private readonly deps: {
      running: (id: string) => Promise<boolean>;
      templateName: (server: ServerRow) => string | null;
    },
  ) {}

  /** Read a running server's players and keep the answer. A failed read leaves the last one. */
  async read(server: ServerRow, now = new Date()): Promise<PlayerList> {
    const players = await this.rcon.allPlayers(server);
    const world = this.manager.currentWorld(server.id);
    const before = this.stored(server.id);
    const known = before && playTimeFits(before, world) ? new Set(before.players.map((p) => key(p.name))) : null;
    const at = now.toISOString();
    const seen = { ...before?.seen };
    // Someone new since the last read was online in between, even if they left again.
    for (const p of players) if (p.online || (known && !known.has(key(p.name)))) seen[key(p.name)] = at;
    const list: PlayerList = { at, save: world?.name, players, seen };
    const same = before && before.save === list.save && JSON.stringify(before.players) === JSON.stringify(players);
    if (!same || now.getTime() - Date.parse(before.at) >= WRITE_EVERY_MS) setKvJson(this.db, kvKey(server.id), list);
    return list;
  }

  private stored(id: string): PlayerList | null {
    return kvJson<PlayerList | null>(this.db, kvKey(id), null);
  }

  /** The last players read, unless the server's world has changed since. */
  private last(id: string): PlayerList | null {
    const list = this.stored(id);
    return list && playTimeFits(list, this.manager.currentWorld(id)) ? list : null;
  }

  /** How many have joined the world, as last read; null when FSM doesn't know. */
  joinedCount(id: string): number | null {
    return this.last(id)?.players.length ?? null;
  }

  async get(id: string): Promise<ServerPlayers> {
    const row = this.manager.get(id);
    const running = await this.deps.running(id).catch(() => false);
    let error: string | null = null;
    let live: PlayerList | null = null;
    if (running) {
      try {
        live = await this.read(row);
      } catch (err) {
        error = (err as Error).message;
      }
    }
    const list = live ?? this.last(id);
    const seen = list?.seen ?? this.stored(id)?.seen ?? {};
    const admins = this.sources(row, 'adminlist');
    const whitelist = this.sources(row, 'whitelist');
    const bans = new Map(serverFiles.readBans(id).map((b) => [key(b.name), b]));
    const joined = new Map((list?.players ?? []).map((p) => [key(p.name), p]));

    // The world's own spelling of a name first.
    const names = new Map<string, string>();
    const spellings = [
      ...[...joined.values()].map((p) => p.name),
      ...[...admins.values(), ...whitelist.values()].map((x) => x.name),
      ...[...bans.values()].map((b) => b.name),
    ];
    for (const name of spellings) if (!names.has(key(name))) names.set(key(name), name);
    const access = this.manager.access(id);
    return {
      running,
      at: list?.at ?? null,
      error,
      players: [...names].map(([k, name]) => ({
        name,
        joined: joined.has(k),
        online: !!live && !!joined.get(k)?.online,
        lastOnline: seen[k] ?? null,
        admin: admins.get(k)?.source ?? null,
        whitelisted: whitelist.get(k)?.source ?? null,
        banned: bans.has(k) ? { reason: bans.get(k)!.reason } : null,
      })).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })),
      whitelistCount: access.whitelistCount,
      hasPassword: access.hasPassword,
    };
  }

  /** Everyone on the effective list, and where each comes from: one also in Global Config or the template can't be removed here. */
  private sources(row: ServerRow, list: 'whitelist' | 'adminlist'): Map<string, { name: string; source: NameSource }> {
    const { global, template } = this.manager.namesBySource(row.id, list);
    const own = list === 'whitelist' ? this.manager.getServerWhitelist(row.id) : this.manager.getServerAdminlist(row.id);
    const out = new Map<string, { name: string; source: NameSource }>();
    const add = (names: string[], source: NameSource) => {
      for (const name of names.map((n) => n.trim())) if (name && !out.has(key(name))) out.set(key(name), { name, source });
    };
    add(global, { from: 'global' });
    add(template, { from: 'template', template: this.deps.templateName(row) ?? '' });
    add(own, { from: 'server' });
    return out;
  }

  async kick(id: string, name: string, reason: string): Promise<void> {
    const row = this.manager.get(id);
    if (!(await this.deps.running(id))) throw new ConflictError(t('players.errors.not_running'));
    const player = (await this.read(row)).players.find((p) => key(p.name) === key(name));
    if (!player?.online) throw new ConflictError(t('players.errors.not_online', { name }));
    await this.rcon.player(row, 'kick', player.name, reason);
    this.manager.event(id, 'players', msg('history.kicked', { name: player.name, reason }));
  }

  /** Ban someone, whether or not they ever joined. A stopped server's ban goes in its file, which its next start reads. */
  async ban(id: string, name: string, reason: string): Promise<void> {
    const row = this.manager.get(id);
    if (this.banOf(id, name)) throw new ConflictError(t('players.errors.already_banned', { name }));
    if (await this.deps.running(id)) await this.rcon.player(row, 'ban', name, reason);
    else serverFiles.setBan(id, name, { name, reason });
    this.manager.event(id, 'players', msg('history.banned', { name, reason }));
  }

  async unban(id: string, name: string): Promise<void> {
    const row = this.manager.get(id);
    const ban = this.banOf(id, name);
    if (!ban) throw new ConflictError(t('players.errors.not_banned', { name }));
    if (await this.deps.running(id)) await this.rcon.player(row, 'unban', ban.name);
    else serverFiles.setBan(id, ban.name, null);
    this.manager.event(id, 'players', msg('history.unbanned', { name: ban.name }));
  }

  private banOf(id: string, name: string): Ban | undefined {
    return serverFiles.readBans(id).find((b) => key(b.name) === key(name));
  }

  /** For the play time job: read the players too, without failing it. */
  async readQuietly(server: ServerRow): Promise<void> {
    await this.read(server).catch((err) => log.debug(`could not read the players of ${server.id}`, { error: err }));
  }
}
