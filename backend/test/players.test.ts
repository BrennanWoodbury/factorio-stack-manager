import { startApi, type Api } from './http.ts';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { ServerPlayers } from '../src/services/players.js';

const { serverFiles } = await import('../src/services/serverFiles.js');
const { playerCommandWorked } = await import('../src/lib/factorioReplies.js');

/** A running Factorio's lists, answering as 2.1.28 does. */
class Game {
  players = new Map<string, boolean>();
  admins = new Set<string>();
  whitelist = new Set<string>();
  enforced = false;
  sent: string[] = [];
  down = false;

  constructor(private readonly id: string) {}

  reply(command: string): string {
    if (this.down) throw new Error('connection refused');
    this.sent.push(command);
    const [, verb, rest] = /^\/(whitelist \w+|\w+)(?: (.*))?$/.exec(command)!;
    const [name = '', ...reason] = (rest ?? '').split(' ');
    const bans = serverFiles.readBans(this.id);
    switch (verb) {
      case 'players': return `Players (${this.players.size}):\n${[...this.players].map(([n, on]) => `  ${n}${on ? ' (online)' : ''}\n`).join('')}`;
      case 'kick': return this.players.has(name) ? '' : `Player ${name} doesn't exist.\n`;
      case 'ban':
        // It saves names in lower case, and keeps the first reason.
        if (bans.some((b) => b.name.toLowerCase() === name.toLowerCase())) return `${name} is already banned.\n`;
        serverFiles.setBan(this.id, name, { name: name.toLowerCase(), reason: reason.join(' ') });
        return `Added ${name} to the banlist.\n`;
      case 'unban': serverFiles.setBan(this.id, name, null); return `Unbanned ${name}.\n`;
      case 'promote': this.admins.add(name); return '';
      case 'demote': return this.admins.delete(name) ? '' : `${name} is not in the admin list.\n`;
      case 'whitelist add': this.whitelist.add(name); return `Added ${name} to the whitelist.\n`;
      case 'whitelist remove': return this.whitelist.delete(name) ? `Removed ${name} from the whitelist.\n` : `${name} wasn't in the whitelist.\n`;
      case 'whitelist enable': this.enforced = true; return '';
      case 'whitelist disable': this.enforced = false; return '';
      default: return `Unknown command "${verb}".\n`;
    }
  }
}

async function setup(t: TestContext, { running = true } = {}) {
  const a = await startApi((ctx) => {
    ctx.packMods.sync = async () => {};
    ctx.packMods.ensure = async () => {};
    ctx.packMods.learnVersion = async () => {};
    ctx.docker.hostPortsInUse = async () => new Set<number>();
  });
  t.after(() => a.close());
  const template: string = (await a.call('POST', '/modpacks', { name: 'Trains' })).body.pack.id;
  a.ctx.modpacksRepo.update(template, { published: 1 });
  const made = await a.call('POST', '/servers', { name: 'Nauvis', templateId: template });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id: string = made.body.server.id;
  const game = new Game(id);
  a.ctx.rcon.send = async (_server, command) => game.reply(command);
  let up = running;
  a.ctx.docker.status = (async () => ({ exists: true, running: up, status: up ? 'running' : 'exited' })) as never;
  a.ctx.repo.setStatus(id, running ? 'running' : 'stopped');
  serverFiles.ensureDirs(id);
  const world = serverFiles.savePath(id, a.ctx.repo.getById(id)!.save_name);
  fs.writeFileSync(world, 'a world');
  const get = async () => (await a.call<ServerPlayers>('GET', `/servers/${id}/players`)).body;
  return {
    a, id, game, template, world, get,
    who: async (name: string) => (await get()).players.find((p) => p.name === name),
    stop: () => { up = false; a.ctx.repo.setStatus(id, 'stopped'); },
    post: (what: string, body: object) => a.call('POST', `/servers/${id}/players/${what}`, body),
    history: async () => ((await a.call('GET', `/servers/${id}/events`)).body.events as { message: string; by: string; kind: string }[]),
  };
}

/** As if the server had just started with everything FSM has now. */
function started(a: Api, id: string) {
  const manager = a.ctx.manager as unknown as { startParts(row: unknown, config: null): unknown };
  const parts = manager.startParts(a.ctx.repo.getById(id), null);
  a.ctx.repo.update(id, { applied_json: JSON.stringify({ at: 'then', template: null, folder: null, tag: '', config: null, parts }) } as never);
  a.ctx.manager.templates = { nextStart: () => ({ template: null, name: '', folder: null, tag: '', config: null }), publishNote: () => '' } as never;
}

test('players who joined the world are listed, with who is online and when the others last were', async (t) => {
  const { game, get, who, stop } = await setup(t);
  game.players.set('ann', true).set('bob', false);
  const first = await get();
  assert.equal(first.running, true);
  assert.deepEqual(first.players.map((p) => [p.name, p.online, p.lastOnline !== null]), [['ann', true, true], ['bob', false, false]], 'bob was never seen online');

  game.players.set('ann', false).set('cat', false);
  assert.deepEqual([(await who('ann'))!.online, typeof (await who('ann'))!.lastOnline], [false, 'string']);
  assert.ok((await who('cat'))!.lastOnline, 'cat came and went between two reads, so they were online then');

  stop();
  const stopped = await get();
  assert.equal(stopped.running, false);
  assert.ok(stopped.at, 'the last list and its date stay');
  assert.deepEqual(stopped.players.filter((p) => p.joined).map((p) => p.name), ['ann', 'bob', 'cat']);
  assert.ok(stopped.players.every((p) => !p.online));
});

test('a failed read keeps the last list and says why', async (t) => {
  const { a, id, game, get } = await setup(t);
  game.players.set('ann', true);
  const before = await get();
  game.down = true;
  const failed = await get();
  assert.match(failed.error!, /connection refused/);
  assert.equal(failed.at, before.at);
  assert.deepEqual(failed.players.map((p) => [p.name, p.online]), [['ann', false]], 'nobody is said to be online without knowing');
});

test('the list follows the world: after a restore the old one no longer shows, but when they were last online is kept', async (t) => {
  const { a, id, game, world, get, stop } = await setup(t);
  game.players.set('ann', true);
  await get();
  stop();
  assert.equal((await get()).players.length, 1);
  const later = new Date(Date.now() + 3_600_000);
  fs.utimesSync(world, later, later);
  const now = await get();
  assert.deepEqual([now.at, now.players], [null, []]);
  await a.call('PUT', `/servers/${id}/adminlist`, { adminlist: ['ann'] });
  assert.ok((await get()).players[0].lastOnline);
});

test('names from Global Config and the template say where they come from, whoever else lists them', async (t) => {
  const { a, id, template, who, stop } = await setup(t);
  stop();
  a.ctx.modpacksRepo.update(template, { config_json: JSON.stringify({ adminlist: ['tess'], whitelist: ['Tess'] }) });
  await a.call('PUT', '/global/whitelist', { whitelist: ['gus'] });
  await a.call('PUT', `/servers/${id}/whitelist`, { whitelist: ['own', 'GUS'] });
  assert.deepEqual((await who('gus'))!.whitelisted, { from: 'global' }, 'on both lists: removing it here would change nothing');
  assert.deepEqual((await who('own'))!.whitelisted, { from: 'server' });
  assert.deepEqual((await who('tess'))!.admin, { from: 'template', template: 'Trains' });
  // Adding here adds to the inherited names.
  assert.deepEqual(a.ctx.manager.effectiveWhitelist(id).map((n) => n.toLowerCase()).sort(), ['gus', 'own', 'tess']);
});

test('a list that does not inherit has only the names set on the server, and gets the others back when it inherits again', async (t) => {
  const { a, id, game, template, who, get, history } = await setup(t);
  a.ctx.modpacksRepo.update(template, { config_json: JSON.stringify({ adminlist: ['tess'], whitelist: ['tess'] }) });
  a.ctx.repo.update(id, { template_config_json: JSON.stringify({ adminlist: ['tess'], whitelist: ['tess'] }) } as never);
  await a.call('PUT', '/global/whitelist', { whitelist: ['gus'] });
  await a.call('PUT', '/global/adminlist', { adminlist: ['gus'] });
  started(a, id);
  const manager = a.ctx.manager;
  const list = async (name: string) => (await a.call('GET', `/servers/${id}/${name}`)).body;
  assert.deepEqual(await list('whitelist'), { whitelist: [], inherit: true, inherited: ['gus', 'tess'], ignored: [] }, 'on to begin with');

  // Switched off together with a name of its own: ann is on before the others go.
  assert.equal((await a.call('PUT', `/servers/${id}/whitelist`, { whitelist: ['ann'], inherit: false })).body.live, true);
  assert.deepEqual(game.sent, ['/whitelist add ann', '/whitelist remove gus', '/whitelist remove tess']);
  assert.deepEqual(await list('whitelist'), { whitelist: ['ann'], inherit: false, inherited: [], ignored: ['gus', 'tess'] });
  assert.deepEqual([manager.effectiveWhitelist(id), manager.effectiveAdminlist(id)], [['ann'], ['gus', 'tess']], 'each list has its own switch');
  assert.deepEqual([(await get()).whitelistCount, (await who('gus'))!.whitelisted, (await who('gus'))!.admin], [1, null, { from: 'global' }]);
  assert.ok((await history()).some((e) => e.message === 'The whitelist no longer inherits from Global Config or the template.'));

  // A change to the names alone keeps the switch, and one to the switch alone keeps the names.
  await a.call('PUT', `/servers/${id}/whitelist`, { whitelist: ['ann', 'bob'] });
  assert.equal((await list('whitelist')).inherit, false);
  await a.call('PUT', '/global/whitelist', { whitelist: ['gus', 'new'] });
  assert.deepEqual(manager.restartReasons(id), [], 'a change to a list it ignores needs no restart');
  await a.call('PUT', `/servers/${id}/whitelist`, { inherit: true });
  assert.deepEqual(manager.effectiveWhitelist(id), ['gus', 'new', 'tess', 'ann', 'bob']);

  // The last name going opens the server first.
  game.sent = [];
  await a.call('PUT', `/servers/${id}/whitelist`, { whitelist: [], inherit: false });
  assert.equal(game.sent[0], '/whitelist disable');
  assert.deepEqual(manager.restartReasons(id), []);
  assert.equal((await a.call('PUT', `/servers/${id}/whitelist`, {})).status, 400);
});

test('a running server gets whitelist and admin changes at once, with no restart waiting', async (t) => {
  const { a, id, game } = await setup(t);
  started(a, id);
  const put = async (list: string, names: string[]) => (await a.call('PUT', `/servers/${id}/${list}`, { [list]: names })).body;
  assert.deepEqual(await put('whitelist', ['ann']), { whitelist: ['ann'], live: true });
  assert.deepEqual(game.sent, ['/whitelist add ann', '/whitelist enable'], 'closed only once ann is on it');
  game.sent = [];
  await put('whitelist', ['ann', 'bob']);
  await put('whitelist', ['bob']);
  assert.deepEqual(game.sent, ['/whitelist add bob', '/whitelist remove ann']);
  await put('adminlist', ['ann']);
  assert.ok(game.admins.has('ann'));
  assert.deepEqual(a.ctx.manager.restartReasons(id), []);
  game.sent = [];
  fs.writeFileSync(serverFiles.whitelistPath(id), '[]');
  await put('whitelist', []);
  assert.deepEqual(game.sent, ['/whitelist disable', '/whitelist remove bob'], 'opened before the last name goes');
  assert.equal(fs.existsSync(serverFiles.whitelistPath(id)), false, 'an empty list left behind would shut everyone out');
  assert.deepEqual(a.ctx.manager.restartReasons(id), []);
});

test('the restart check never sees a change the running server is being told about', async (t) => {
  const { a, id, game } = await setup(t);
  started(a, id);
  const seen: number[] = [];
  const send = a.ctx.rcon.send;
  a.ctx.rcon.send = async (server, command) => {
    const reply = await send(server, command);
    await new Promise((r) => setTimeout(r, 5));
    seen.push(a.ctx.manager.restartReasons(id).length);
    return reply;
  };
  // Two at once: the second starts from the first's result.
  await Promise.all([a.ctx.manager.setServerWhitelist(id, ['ann', 'bob']), a.ctx.manager.setServerWhitelist(id, ['bob'])]);
  await a.ctx.manager.setServerWhitelist(id, []);
  assert.ok(seen.length >= 6);
  assert.deepEqual([...new Set(seen), a.ctx.manager.restartReasons(id).length], [0, 0]);
  assert.deepEqual([[...game.whitelist], game.enforced], [[], false]);
});

test('a change that cannot reach the running server waits for a restart, and one already waiting still does', async (t) => {
  const { a, id, game } = await setup(t);
  started(a, id);
  game.down = true;
  const changed = await a.call('PUT', `/servers/${id}/adminlist`, { adminlist: ['ann'] });
  assert.deepEqual(changed.body, { adminlist: ['ann'], live: false });
  assert.equal(a.ctx.manager.restartReasons(id).length, 1);
  game.down = false;
  assert.equal((await a.call('PUT', `/servers/${id}/adminlist`, { adminlist: ['ann', 'bob'] })).body.live, true);
  assert.equal(a.ctx.manager.restartReasons(id).length, 1, 'ann is still not an admin there');
});

test('kicking needs the player online and a reason', async (t) => {
  const { a, game, post, stop, history } = await setup(t);
  game.players.set('ann', true).set('bob', false);
  assert.equal((await post('kick', { name: 'ann', reason: '  ' })).status, 400);
  assert.equal((await post('kick', { name: 'ann' })).status, 400);
  const offline = await post('kick', { name: 'bob', reason: 'gone' });
  assert.deepEqual([offline.status, offline.body.error.message], [409, "bob isn't online, so they can't be kicked."]);
  assert.equal((await post('kick', { name: 'ANN', reason: 'blew up the train' })).status, 204);
  assert.equal(game.sent.at(-1), '/kick ann blew up the train');
  assert.deepEqual((({ message, by, kind }) => ({ message, by, kind }))((await history())[0]), { message: 'Kicked ann. Reason: blew up the train', by: 'Admin', kind: 'players' });
  stop();
  assert.equal((await post('kick', { name: 'ann', reason: 'x' })).status, 409);
  void a;
});

test('banning works for someone who never joined, running or stopped, and unbanning undoes it', async (t) => {
  const { id, game, post, who, stop, history } = await setup(t);
  assert.equal((await post('ban', { name: 'eve', reason: 'known griefer' })).status, 204);
  assert.equal(game.sent.at(-1), '/ban eve known griefer');
  assert.deepEqual((await who('eve'))!.banned, { reason: 'known griefer', source: { from: 'server' }, waiting: false });
  assert.equal((await who('eve'))!.joined, false);
  assert.equal((await post('ban', { name: 'Eve', reason: 'again' })).status, 409);

  stop();
  // Entries Factorio writes without a reason, and ones FSM doesn't know, stay as they are.
  const file = serverFiles.banlistPath(id);
  fs.writeFileSync(file, JSON.stringify([{ username: 'eve', reason: 'known griefer' }, 'mal', { address: '192.0.2.1' }]));
  const sent = game.sent.length;
  assert.equal((await post('ban', { name: 'zed', reason: 'spam' })).status, 204);
  assert.equal((await post('unban', { name: 'eve' })).status, 204);
  assert.equal(game.sent.length, sent, 'a stopped server is not asked');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), ['mal', { address: '192.0.2.1' }, { username: 'zed', reason: 'spam' }]);
  assert.equal((await who('mal'))!.banned!.reason, null);
  assert.equal((await post('unban', { name: 'eve' })).status, 409);
  assert.deepEqual((await history()).slice(0, 2).map((e) => e.message), ['Unbanned eve.', 'Banned zed. Reason: spam']);

  fs.writeFileSync(file, '[{"username": "ma');
  assert.equal((await post('ban', { name: 'new', reason: 'x' })).status, 400);
  assert.equal(fs.readFileSync(file, 'utf8'), '[{"username": "ma', 'a damaged list is left alone');
});

test('a refusal from Factorio is an error, and is not in History', async (t) => {
  const { a, game, post, history } = await setup(t);
  game.players.set('ann', true);
  const before = (await history()).length;
  const real = game.reply.bind(game);
  game.reply = (c) => (c.startsWith('/kick') ? "Player ann doesn't exist.\n" : real(c));
  const refused = await post('kick', { name: 'ann', reason: 'x' });
  assert.equal(refused.status, 502);
  assert.match(refused.body.error.message, /Player ann doesn't exist/);
  assert.equal((await history()).length, before);
  void a;
});

test('neither a name nor a reason can become more than it is', async (t) => {
  const { game, post, a } = await setup(t);
  for (const name of ['', 'two words', 'a\n/ban b', 'tab\tname']) assert.equal((await post('ban', { name, reason: 'x' })).status, 400, JSON.stringify(name));
  for (const reason of ['a\n/promote eve', 'a\r/x', 'a\u2028b', 'x'.repeat(201)]) assert.equal((await post('ban', { name: 'eve', reason })).status, 400, JSON.stringify(reason));
  assert.deepEqual(game.sent, []);
  await a.ctx.rcon.player({} as never, 'ban', 'eve', 'one\n/two  three');
  assert.deepEqual(game.sent, ['/ban eve one /two three']);
  await assert.rejects(a.ctx.rcon.player({} as never, 'promote', 'eve\n/x'), /one Factorio username/);
});

test('what Factorio answers is read as done or refused', () => {
  const worked = (c: Parameters<typeof playerCommandWorked>[0], r: string) => playerCommandWorked(c, r);
  for (const [c, r] of [['promote', '\n'], ['promote', 'x is already in the admin list and will be promoted upon joining the game.\n'], ['demote', 'x is not in the admin list.\n'],
    ['ban', 'Added x to the banlist.\n'], ['unban', 'Unbanned x.\n'], ['whitelist add', 'x is already whitelisted.\n'], ['whitelist remove', "x wasn't in the whitelist.\n"]] as const) assert.ok(worked(c, r), r);
  for (const [c, r] of [['kick', "Player x doesn't exist.\n"], ['ban', 'Unknown command "ban". Type /h or /help'], ['promote', 'Added x to the banlist.']] as const) assert.ok(!worked(c, r), r);
});

test('only someone signed in reaches the players: an API key cannot', async (t) => {
  const { a, id } = await setup(t);
  assert.equal((await a.call('GET', `/servers/${id}/banlist`, undefined, { auth: false })).status, 401);
  assert.equal((await a.call('GET', `/servers/${id}/players`, undefined, { auth: false })).status, 401);
  assert.equal((await a.call('POST', `/servers/${id}/players/ban`, { name: 'x', reason: 'y' }, { auth: false })).status, 401);
});

/** Bans as the ban list file has them, by name. */
const listed = (id: string) => Object.fromEntries(serverFiles.readBans(id).map((b) => [b.name.toLowerCase(), b.reason]));
type Bans = { name: string; reason: string | null }[];

/** The same server with helpers for its bans at each level. */
async function banSetup(t: TestContext, options = {}) {
  const s = await setup(t, options);
  const { a, id, template } = s;
  return {
    ...s,
    global: async (banlist: Bans) => (await a.call('PUT', '/global/banlist', { banlist })).body as { banlist: Bans; waiting: string[] },
    own: async () => (await a.call('GET', `/servers/${id}/banlist`)).body as { banlist: Bans; inherited: Bans },
    setOwn: (banlist: Bans, was?: Bans) => a.call('PUT', `/servers/${id}/banlist`, { banlist, was }),
    /** As publishing a draft with these does. */
    templateBans: async (bans: Bans, pack = template) => {
      a.ctx.modpacksRepo.update(pack, { bans_json: JSON.stringify(bans) });
      return a.ctx.bans.syncAll();
    },
    restart: () => a.ctx.manager.placeBans(id),
  };
}

test('a global ban reaches a running server at once and a stopped one in its file, and lifting it lifts it there', async (t) => {
  const { id, game, global, stop, history, who } = await banSetup(t);
  assert.deepEqual(await global([{ name: 'Eve', reason: 'griefing' }]), { banlist: [{ name: 'Eve', reason: 'griefing' }], waiting: [] });
  assert.deepEqual(game.sent, ['/ban Eve griefing']);
  assert.deepEqual((await who('Eve') ?? await who('eve'))!.banned, { reason: 'griefing', source: { from: 'global' }, waiting: false });
  assert.equal((await history())[0].message, 'Banned Eve through Global Config. Reason: griefing');
  await global([]);
  assert.deepEqual([game.sent.at(-1)?.toLowerCase(), listed(id)], ['/unban eve', {}]);
  assert.equal((await history())[0].message, 'Unbanned Eve, who was banned through Global Config.');

  stop();
  const sent = game.sent.length;
  await global([{ name: 'eve', reason: 'x' }, { name: 'mal', reason: 'y' }]);
  assert.deepEqual(listed(id), { eve: 'x', mal: 'y' });
  assert.equal((await history())[0].message, 'Banned 2 players through Global Config.');
  await global([{ name: 'mal', reason: 'y' }]);
  assert.deepEqual(listed(id), { mal: 'y' });
  assert.equal(game.sent.length, sent, 'a stopped server is not asked');
});

test("lifting a global ban leaves the server's own ban on that player, made here or in the game", async (t) => {
  const { id, game, global, post, own } = await banSetup(t);
  await post('ban', { name: 'eve', reason: 'ours' });
  game.reply('/ban ingame said so');
  const before = listed(id);
  await global([{ name: 'EVE', reason: 'theirs' }, { name: 'InGame', reason: 'theirs' }, { name: 'zed', reason: 'theirs' }]);
  assert.deepEqual(listed(id), { ...before, zed: 'theirs' }, 'the reasons here stay');
  await global([]);
  assert.deepEqual(listed(id), before);
  assert.deepEqual((await own()).banlist.map((b) => b.name), ['eve', 'ingame']);
});

test('someone unbanned in the game comes back at the next read, and banned again there with another reason is the server\'s own', async (t) => {
  const { a, id, game, global } = await banSetup(t);
  await global([{ name: 'eve', reason: 'x' }]);
  game.reply('/unban eve');
  await a.ctx.players.readQuietly(a.ctx.repo.getById(id)!);
  assert.deepEqual(listed(id), { eve: 'x' });
  game.reply('/unban eve');
  game.reply('/ban eve in game');
  await global([]);
  assert.deepEqual(listed(id), { eve: 'in game' });
});

test('a new reason for an inherited ban replaces the old one', async (t) => {
  const { id, game, global } = await banSetup(t);
  await global([{ name: 'eve', reason: 'one' }]);
  await global([{ name: 'eve', reason: 'two' }]);
  assert.deepEqual([listed(id), game.sent], [{ eve: 'two' }, ['/ban eve one', '/unban eve', '/ban eve two']]);
  await global([]);
  assert.deepEqual(listed(id), {});
});

test('a running server that cannot be told is named, says so on its Players tab, and is told later', async (t) => {
  const { a, id, game, global, who, history } = await banSetup(t);
  const lines = (await history()).length;
  game.down = true;
  assert.deepEqual((await global([{ name: 'eve', reason: 'x' }])).waiting, ['Nauvis']);
  assert.deepEqual([(await who('eve'))!.banned!.waiting, listed(id), (await history()).length], [true, {}, lines]);
  game.down = false;
  assert.equal(await a.ctx.bans.sync(id), true);
  assert.equal((await who('eve'))!.banned!.waiting, false);
  game.down = true;
  assert.deepEqual((await global([])).waiting, ['Nauvis']);
  game.down = false;
  await a.ctx.bans.sync(id);
  assert.deepEqual(listed(id), {}, 'a lift that failed is done later too');
});

test('a server that is starting is not said to have a ban it may not have read, and a start puts it there', async (t) => {
  const { a, id, global, stop, restart } = await banSetup(t);
  stop();
  a.ctx.manager.isBusy = () => true;
  assert.deepEqual((await global([{ name: 'eve', reason: 'x' }])).waiting, ['Nauvis']);
  assert.deepEqual(listed(id), {});
  await restart();
  assert.deepEqual(listed(id), { eve: 'x' });
});

test("a template's bans reach its servers when published, and moving to another template changes them", async (t) => {
  const { a, id, template, templateBans, who, stop, global } = await banSetup(t);
  stop();
  await global([{ name: 'both', reason: 'global' }]);
  const draft: string = (await a.call('POST', `/modpacks/${template}/draft`)).body.pack?.id ?? a.ctx.modpacksRepo.draftOf(template)!.id;
  const config = { banlist: [{ name: 'tess', reason: 'x' }, { name: 'both', reason: 'template' }] };
  assert.equal((await a.call('PUT', `/modpacks/${draft}/config`, { config })).status, 200);
  assert.deepEqual((await a.call('GET', `/modpacks/${draft}/config`)).body.config, config);
  assert.deepEqual(a.ctx.drafts.changes(draft).map((c) => c.to), ['tess (x), both (template)'], 'listed in its changes');
  await a.ctx.bans.syncAll();
  assert.deepEqual(listed(id), { both: 'global' }, 'a draft changes nothing');
  a.ctx.packMods.status = (async () => ({ ready: true, mods: [] })) as never;
  await a.ctx.drafts.publish(draft, 'Bans');
  await a.ctx.bans.sync(id);
  assert.deepEqual(listed(id), { both: 'global', tess: 'x' });
  assert.deepEqual((await who('tess'))!.banned!.source, { from: 'template', template: 'Trains' });

  const other: string = (await a.call('POST', '/modpacks', { name: 'Boats' })).body.pack.id;
  a.ctx.modpacksRepo.update(other, { published: 1 });
  await templateBans([{ name: 'bo', reason: 'y' }], other);
  assert.deepEqual(a.ctx.bans.lostWith(id, other), ['tess'], 'the change says who is unbanned');
  await a.ctx.modpacks.apply(other, id);
  await a.ctx.bans.sync(id);
  assert.deepEqual(listed(id), { both: 'global', bo: 'y' });
});

test('an exported template names nobody it bans', async (t) => {
  const { a, template, templateBans } = await banSetup(t);
  await templateBans([{ name: 'tess', reason: 'x' }]);
  assert.ok(!JSON.stringify(a.ctx.modpacks.exportManifest(template)).includes('tess'));
});

test('an inherited ban cannot be lifted on the server, and says where it comes from', async (t) => {
  const { global, templateBans, post } = await banSetup(t);
  await global([{ name: 'gus', reason: 'x' }]);
  await templateBans([{ name: 'tess', reason: 'x' }]);
  const [g, m] = [await post('unban', { name: 'gus' }), await post('unban', { name: 'tess' })];
  assert.deepEqual([g.status, m.status], [409, 409]);
  assert.match(g.body.error.message, /through Global Config/);
  assert.match(m.body.error.message, /through the template Trains/);
  assert.equal((await post('ban', { name: 'GUS', reason: 'y' })).status, 409);
});

test("a server's own bans are set from its Config: what someone banned in the game meanwhile stays, and a new ban needs a reason", async (t) => {
  const { id, game, own, setOwn, global } = await banSetup(t);
  game.reply('/ban quiet');
  const was = (await own()).banlist;
  assert.deepEqual(was, [{ name: 'quiet', reason: null }]);
  game.reply('/ban meanwhile in game');
  assert.equal((await setOwn([...was, { name: 'eve', reason: 'x' }], was)).status, 200, 'a ban from the game needs no reason');
  assert.deepEqual(listed(id), { quiet: null, meanwhile: 'in game', eve: 'x' });
  assert.equal((await setOwn([...was, { name: 'new', reason: null }], was)).status, 400);
  assert.equal((await setOwn([...was, { name: 'two words', reason: 'x' }], was)).status, 400);
  await setOwn([{ name: 'eve', reason: 'y' }], [...was, { name: 'eve', reason: 'x' }]);
  assert.deepEqual(listed(id), { meanwhile: 'in game', eve: 'y' });
  // One of its own on top of an inherited one outlives it.
  await global([{ name: 'gus', reason: 'g' }, { name: 'eve', reason: 'g' }]);
  await setOwn([...(await own()).banlist, { name: 'gus', reason: 'ours too' }]);
  assert.equal(listed(id).gus, 'ours too');
  await global([]);
  assert.deepEqual(listed(id), { meanwhile: 'in game', eve: 'y', gus: 'ours too' });
});

test('taking someone off here whom Global Config bans too leaves them banned', async (t) => {
  const { id, global, post, setOwn } = await banSetup(t);
  await post('ban', { name: 'eve', reason: 'ours' });
  await global([{ name: 'eve', reason: 'theirs' }]);
  await setOwn([]);
  assert.deepEqual(listed(id), { eve: 'theirs' });
});

test('a server that does not inherit bans has only its own, running or stopped, and gets the others back when it inherits again', async (t) => {
  for (const running of [true, false]) {
    const { a, id, global, own, setOwn, history } = await banSetup(t, { running });
    await setOwn([{ name: 'mal', reason: 'ours' }]);
    await global([{ name: 'eve', reason: 'griefing' }, { name: 'zed', reason: 'spam' }]);
    const put = (body: object) => a.call('PUT', `/servers/${id}/banlist`, body);
    // Keeping one of them as the server's own, with the same reason.
    assert.equal((await put({ banlist: [{ name: 'mal', reason: 'ours' }, { name: 'zed', reason: 'spam' }], inherit: false })).status, 200);
    assert.deepEqual(listed(id), { mal: 'ours', zed: 'spam' });
    assert.deepEqual((await own()).inherited, []);
    const lines = (await history()).map((e) => e.message);
    assert.ok(lines.includes('The ban list no longer inherits from Global Config or the template.'));
    assert.ok(!lines.some((l) => l.startsWith('Unbanned')), 'nobody was unbanned in Global Config');
    await global([{ name: 'eve', reason: 'griefing' }, { name: 'gus', reason: 'x' }]);
    await a.ctx.bans.sync(id);
    assert.deepEqual(listed(id), { mal: 'ours', zed: 'spam' }, 'a new global ban stays away');
    await put({ inherit: true });
    assert.deepEqual(listed(id), { mal: 'ours', zed: 'spam', eve: 'griefing', gus: 'x' });
    assert.equal((await put({ banlist: [{ name: 'bad', reason: null }], inherit: false })).status, 400);
    assert.equal(a.ctx.bans.inherits(id), true, 'a refused change switches nothing');
  }
});

test('a ban list that cannot be read is left alone, and nothing FSM noted about it is forgotten', async (t) => {
  const { id, a, global, stop } = await banSetup(t);
  stop();
  await global([{ name: 'eve', reason: 'x' }]);
  const file = serverFiles.banlistPath(id);
  const whole = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, whole.slice(0, 12));
  assert.deepEqual((await global([])).waiting, ['Nauvis']);
  assert.equal(fs.readFileSync(file, 'utf8'), whole.slice(0, 12));
  fs.writeFileSync(file, whole);
  await a.ctx.bans.sync(id);
  assert.deepEqual(listed(id), {});
});

test('whatever order bans come and go in, only bans made on the server outlive the inherited ones', async (t) => {
  const { a, id, game, global, templateBans, restart } = await banSetup(t);
  let seed = 7;
  const pick = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const names = ['ann', 'bob', 'cat'];
  const some = (reason: string): Bans => names.filter(() => pick(2)).map((name) => ({ name, reason }));
  const mine = new Map<string, string>();
  let wanted = new Set<string>();
  let [g, m]: Bans[] = [[], []];
  let inherit = true;
  for (let i = 0; i < 150; i++) {
    const name = names[pick(3)];
    const step = pick(7);
    game.down = step === 4;
    if (step === 0) await global((g = some(`g${pick(2)}`)));
    else if (step === 1) await templateBans((m = some('m')));
    else if (step === 2 && !(name in listed(id))) { game.reply(`/ban ${name} own${i}`); mine.set(name, `own${i}`); }
    else if (step === 3) { game.reply(`/unban ${name}`); mine.delete(name); }
    else if (step === 4) await global((g = some('late')));
    else if (step === 5) await a.ctx.bans.setOwn(id, undefined, undefined, (inherit = !inherit));
    else await restart();
    game.down = false;
    await a.ctx.bans.sync(id);
    wanted = new Set((inherit ? [...g, ...m] : []).map((b) => b.name));
    assert.deepEqual(Object.keys(listed(id)).sort(), names.filter((n) => wanted.has(n) || mine.has(n)), `step ${i}`);
    for (const [n, reason] of mine) assert.equal(listed(id)[n], reason, `step ${i}: ${n} was banned here`);
  }
});
