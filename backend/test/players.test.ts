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
        if (bans.some((b) => b.name === name)) return `${name} is already banned.\n`;
        serverFiles.setBan(this.id, name, { name, reason: reason.join(' ') });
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
  assert.equal(a.ctx.players.joinedCount(id), 1);
});

test('the list follows the world: after a restore the old one no longer shows, but when they were last online is kept', async (t) => {
  const { a, id, game, world, get, stop } = await setup(t);
  game.players.set('ann', true);
  await get();
  stop();
  const server = async () => (await a.call('GET', '/servers')).body.servers.find((s: { id: string }) => s.id === id);
  assert.equal((await server()).playersJoined, 1);
  const later = new Date(Date.now() + 3_600_000);
  fs.utimesSync(world, later, later);
  const now = await get();
  assert.deepEqual([now.at, now.players], [null, []]);
  assert.equal((await server()).playersJoined, null);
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
  assert.deepEqual((await who('eve'))!.banned, { reason: 'known griefer' });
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
  assert.deepEqual((await who('mal'))!.banned, { reason: null });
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
  assert.equal((await a.call('GET', `/servers/${id}/players`, undefined, { auth: false })).status, 401);
  assert.equal((await a.call('POST', `/servers/${id}/players/ban`, { name: 'x', reason: 'y' }, { auth: false })).status, 401);
});
