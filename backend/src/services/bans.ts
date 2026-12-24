import type { DB } from '../db/index.js';
import { kvJson, setKvJson } from '../db/index.js';
import type { ModpacksRepo } from '../db/modpacksRepo.js';
import { inheritsList, type ServerRow } from '../db/models.js';
import type { ServersRepo } from '../db/serversRepo.js';
import { ConflictError, NotFoundError, ValidationError } from '../lib/errors.js';
import { msg, t, type Message } from '../lib/i18n.js';
import { getLogger } from '../lib/logger.js';
import type { RconService } from './rconService.js';
import { serverFiles, type Ban } from './serverFiles.js';

const log = getLogger('bans');
const KV_GLOBAL = 'global_banlist';

/** Where an inherited ban comes from. */
export type BanSource = { from: 'global' } | { from: 'template'; template: string };
type InheritedBan = Ban & { source: BanSource };

const key = (name: string) => name.toLowerCase();
/** Factorio takes a reason as the words of a command, so spacing can't tell two apart. */
const reasonKey = (reason: string | null) => (reason ?? '').replace(/\s+/g, ' ').trim();
const same = (a: Ban, b: Ban) => key(a.name) === key(b.name) && reasonKey(a.reason) === reasonKey(b.reason);
const find = <B extends Ban>(list: B[], name: string): B | undefined => list.find((b) => key(b.name) === key(name));

/** One entry a player, the first one. */
function dedupe<B extends Ban>(list: B[]): B[] {
  return [...new Map([...list].reverse().map((b) => [key(b.name), b])).values()].reverse();
}

/** A stored list of bans; anything damaged is left out. */
export function parseBans(json: string | null | undefined): Ban[] {
  if (!json) return [];
  try {
    const list: unknown = JSON.parse(json);
    if (!Array.isArray(list)) return [];
    return list.flatMap((b: Partial<Ban> | null) => (b && typeof b.name === 'string' ? [{ ...b, name: b.name, reason: typeof b.reason === 'string' ? b.reason : null }] : []));
  } catch {
    return [];
  }
}

export function storeBans(bans: Ban[]): string | null {
  return bans.length > 0 ? JSON.stringify(dedupe(bans)) : null;
}

/** A ban as one piece of text. */
export const banText = (b: Ban): string => (b.reason ? `${b.name} (${b.reason})` : b.name);

/**
 * Bans from Global Config and templates, and each server's own. Factorio keeps one ban list per
 * server (`server-banlist.json`) and admins add to it in the game, so FSM never writes the list
 * anew. It notes which entries it put there because of an inherited ban (`inherited_bans_json`);
 * every other entry is the server's own, and stays when an inherited ban on that player is lifted.
 *
 * `sync` brings one server's list in line: when an inherited ban changes, when the server starts,
 * and at every play time read, so a server that couldn't be told is tried again, and an inherited
 * ban lifted in the game comes back.
 */
export class BansService {
  constructor(
    private readonly db: DB,
    private readonly servers: Pick<ServersRepo, 'list' | 'getById' | 'setInheritedBans' | 'setInheritsList'>,
    private readonly packs: Pick<ModpacksRepo, 'getById'>,
    private readonly rcon: Pick<RconService, 'player'>,
    private readonly deps: {
      running: (id: string) => Promise<boolean>;
      /** Starting, stopping or restoring. */
      busy: (id: string) => boolean;
      event: (id: string, message: Message) => void;
    },
  ) {}

  /** One change to a server's list at a time. */
  private readonly queue = new Map<string, Promise<unknown>>();
  private inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
    const turn = (this.queue.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
    this.queue.set(id, turn);
    const done = () => {
      if (this.queue.get(id) === turn) this.queue.delete(id);
    };
    void turn.then(done, done);
    return turn;
  }

  private server(id: string): ServerRow {
    const row = this.servers.getById(id);
    if (!row) throw new NotFoundError(msg('things.server'));
    return row;
  }

  // ---- What there is ----

  global(): Ban[] {
    return kvJson<Ban[]>(this.db, KV_GLOBAL, []);
  }

  /** Whether a server gets the bans from Global Config and its template. */
  inherits(id: string): boolean {
    return inheritsList(this.server(id), 'banlist');
  }

  /** The bans a server should have from Global Config and its template, as last published. */
  inherited(id: string, templateId?: string): InheritedBan[] {
    return this.inherits(id) ? this.offered(id, templateId) : [];
  }

  /** The bans Global Config and its template have for it, whether or not it inherits them. */
  offered(id: string, templateId?: string): InheritedBan[] {
    const row = this.server(id);
    // A server with its own copy of a template's mods doesn't follow it.
    const follows = row.modpack_mounted === 1 || row.lifecycle !== 'active';
    const template = templateId ?? (follows ? row.applied_modpack_id : null);
    const pack = template ? this.packs.getById(template) : undefined;
    return dedupe([
      ...this.global().map((b) => ({ ...b, source: { from: 'global' as const } })),
      ...(pack ? parseBans(pack.bans_json).map((b) => ({ ...b, source: { from: 'template' as const, template: pack.name } })) : []),
    ]);
  }

  /** What FSM put in the server's list because of an inherited ban. */
  private placed(id: string): InheritedBan[] {
    return parseBans(this.server(id).inherited_bans_json) as InheritedBan[];
  }

  private setPlaced(id: string, name: string, ban: InheritedBan | null): void {
    const others = this.placed(id).filter((b) => key(b.name) !== key(name));
    this.servers.setInheritedBans(id, storeBans(ban ? [...others, ban] : others));
  }

  /** The bans made on the server itself: here, or in the game. */
  own(id: string): Ban[] {
    const placed = this.placed(id);
    return serverFiles.readBans(id).filter((b) => !placed.some((p) => same(p, b)));
  }

  /** Players who are banned now and wouldn't be with another template. */
  lostWith(id: string, templateId: string): string[] {
    const after = [...this.inherited(id, templateId), ...this.own(id)];
    return this.inherited(id).filter((b) => !find(after, b.name)).map((b) => b.name);
  }

  // ---- Changing it ----

  /** Set the bans every server has. `waiting`: servers that don't have the change yet. */
  async setGlobal(bans: Ban[]): Promise<{ banlist: Ban[]; waiting: string[] }> {
    setKvJson(this.db, KV_GLOBAL, dedupe(bans));
    return { banlist: this.global(), waiting: await this.syncAll() };
  }

  /** Sync every server; the names of those that couldn't be. */
  async syncAll(): Promise<string[]> {
    const servers = this.servers.list().filter((s) => s.lifecycle === 'active');
    const done = await Promise.all(servers.map((s) => this.sync(s.id)));
    return servers.filter((_, i) => !done[i]).map((s) => s.name);
  }

  /** Bring a server's list in line with its inherited bans. False when it couldn't be: a later sync does it. */
  sync(id: string): Promise<boolean> {
    return this.syncWith(id, async () => {
      if (await this.deps.running(id)) return true;
      // Factorio may have read the file already. Its start, or the first read after it, does this.
      return this.deps.busy(id) ? null : false;
    });
  }

  /** The same for a server about to start, which reads the file. Never stops the start. */
  async syncForStart(id: string): Promise<void> {
    await this.syncWith(id, async () => false);
  }

  /** `live`: whether to tell a running server rather than change the file; null for neither. */
  private syncWith(id: string, live: () => Promise<boolean | null>): Promise<boolean> {
    return this.inTurn(id, async () => {
      const row = this.servers.getById(id);
      if (!row || row.lifecycle !== 'active') return true;
      const running = await live();
      return running === null ? false : this.bringInLine(row, running);
    }).catch((err) => {
      log.warn(`could not bring the inherited bans of ${id} up to date`, { error: err });
      return false;
    });
  }

  private async bringInLine(row: ServerRow, running: boolean): Promise<boolean> {
    const id = row.id;
    const wanted = this.inherited(id);
    // A list that can't be read may only be half written: nothing can be told from it.
    if (!serverFiles.bansReadable(id)) return wanted.length === 0 && this.placed(id).length === 0;
    const banned: InheritedBan[] = [];
    const lifted: InheritedBan[] = [];
    try {
      for (const old of this.placed(id)) {
        const entry = find(serverFiles.readBans(id), old.name);
        const next = find(wanted, old.name);
        if (entry && !same(entry, old)) this.setPlaced(id, old.name, null); // banned again here: the server's own now
        else if (next && same(next, old)) {
          if (JSON.stringify(next.source) !== JSON.stringify(old.source)) this.setPlaced(id, old.name, next);
        } else {
          // Lifted first and forgotten after, so stopping in between leaves nothing behind.
          if (entry) await this.lift(row, running, entry.name);
          this.setPlaced(id, old.name, null);
          if (entry && !next) lifted.push(old);
        }
      }
      for (const ban of wanted) {
        if (find(serverFiles.readBans(id), ban.name)) continue; // there already, or the server's own
        // Noted first, so a ban that is in the list is never taken for the server's own.
        this.setPlaced(id, ban.name, ban);
        await this.place(row, running, ban);
        banned.push(ban);
      }
      return true;
    } finally {
      this.record(id, 'banned', banned);
      // Nobody was unbanned there when the server only stopped inheriting: History says that instead.
      if (this.inherits(id)) this.record(id, 'unbanned', lifted);
    }
  }

  private async place(row: ServerRow, running: boolean, ban: Ban): Promise<void> {
    if (running) await this.rcon.player(row, 'ban', ban.name, ban.reason ?? '');
    else serverFiles.setBan(row.id, ban.name, { name: ban.name, reason: ban.reason });
  }

  private async lift(row: ServerRow, running: boolean, name: string): Promise<void> {
    if (running) await this.rcon.player(row, 'unban', name);
    else serverFiles.setBan(row.id, name, null);
  }

  /** One line in History for each place the bans come from, however many there are. */
  private record(id: string, what: 'banned' | 'unbanned', bans: InheritedBan[]): void {
    for (const from of ['global', 'template'] as const) {
      const some = bans.filter((b) => b.source.from === from);
      if (some.length === 0) continue;
      const [first] = some;
      const template = first.source.from === 'template' ? first.source.template : '';
      this.deps.event(id, some.length === 1
        ? msg(`history.${what}_by_${from}`, { name: first.name, reason: first.reason ?? '', template })
        : msg(`history.${what}_by_${from}_n`, { count: some.length, template }));
    }
  }

  /** Ban someone on this server alone. */
  ban(id: string, name: string, reason: string): Promise<void> {
    return this.inTurn(id, async () => {
      const row = this.server(id);
      if (find([...serverFiles.readBans(id), ...this.inherited(id)], name)) throw new ConflictError(t('players.errors.already_banned', { name }));
      await this.place(row, await this.deps.running(id), { name, reason });
      this.deps.event(id, msg('history.banned', { name, reason }));
    });
  }

  unban(id: string, name: string): Promise<void> {
    return this.inTurn(id, async () => {
      const row = this.server(id);
      const inherited = find(this.inherited(id), name);
      if (inherited) {
        const { source } = inherited;
        throw new ConflictError(source.from === 'global'
          ? t('players.errors.banned_globally', { name: inherited.name })
          : t('players.errors.banned_by_template', { name: inherited.name, template: source.template }));
      }
      const ban = find(serverFiles.readBans(id), name);
      if (!ban) throw new ConflictError(t('players.errors.not_banned', { name }));
      await this.lift(row, await this.deps.running(id), ban.name);
      this.setPlaced(id, ban.name, null);
      this.deps.event(id, msg('history.unbanned', { name: ban.name }));
    });
  }

  /**
   * Set the server's own bans, as its Config does. `was` is the list the change was made to: only
   * what differs from it changes, so someone banned in the game meanwhile stays banned.
   * `inherit`: whether it also gets the bans from Global Config and its template. What is left out stays.
   */
  setOwn(id: string, bans?: Ban[], was?: Ban[], inherit?: boolean): Promise<Ban[]> {
    return this.inTurn(id, async () => {
      const row = this.server(id);
      const now = this.own(id);
      const from = was ?? now;
      const to = dedupe(bans ?? from);
      const put = to.filter((b) => !from.some((x) => same(x, b)) && !now.some((x) => same(x, b)));
      const off = from.filter((b) => !find(to, b.name)).flatMap((b) => find(now, b.name) ?? []);
      // Bans made in the game can have no reason, and stay as they are.
      const bare = put.find((b) => !reasonKey(b.reason));
      if (bare) throw new ValidationError(t('players.errors.needs_reason', { name: bare.name }));
      if (inherit !== undefined && inherit !== inheritsList(row, 'banlist')) {
        this.servers.setInheritsList(id, 'banlist', inherit);
        this.deps.event(id, msg(`history.banlist_${inherit ? 'inherits' : 'not_inherited'}`));
      }
      const running = await this.deps.running(id);
      const done = { put: [] as Ban[], off: [] as Ban[] };
      try {
        for (const b of off) {
          await this.lift(row, running, b.name);
          done.off.push(b);
        }
        for (const b of put) {
          // Factorio keeps the first reason of someone banned twice.
          const entry = find(serverFiles.readBans(id), b.name);
          if (entry && !same(entry, b)) await this.lift(row, running, entry.name);
          if (!entry || !same(entry, b)) await this.place(row, running, b);
          this.setPlaced(id, b.name, null);
          done.put.push(b);
        }
      } finally {
        const [on, gone] = [done.put.length, done.off.length];
        if (on === 1 && gone === 0) this.deps.event(id, msg('history.banned', { name: done.put[0].name, reason: done.put[0].reason ?? '' }));
        else if (gone === 1 && on === 0) this.deps.event(id, msg('history.unbanned', { name: done.off[0].name }));
        else if (on + gone > 0) this.deps.event(id, msg('history.changed_bans', { count: this.own(id).length }));
      }
    }).then(async () => {
      // Someone taken off here may still be banned by Global Config or the template.
      await this.sync(id);
      return this.own(id);
    });
  }
}
