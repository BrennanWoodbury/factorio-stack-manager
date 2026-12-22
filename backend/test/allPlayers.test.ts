import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAllPlayers } from '../src/lib/factorioReplies.js';
import type { AppConfig } from '../src/config.js';
import type { ServerRow } from '../src/db/models.js';

process.env.ADMIN_PASSWORD ??= 'test-only';
const { RconService } = await import('../src/services/rconService.js');

test('everyone who has joined the world is listed, with who is online now', () => {
  assert.deepEqual(parseAllPlayers('Players (3):\n  alice (online)\n  bob\n  some-one_2.0'), [
    { name: 'alice', online: true },
    { name: 'bob', online: false },
    { name: 'some-one_2.0', online: false },
  ]);
});

test('a world nobody has joined has no players', () => {
  // As Factorio 2.1.28 answers it.
  assert.deepEqual(parseAllPlayers('Players (0):\n'), []);
});

test('a reply that is not the whole list is refused, so it never passes for one', () => {
  assert.equal(parseAllPlayers(''), null);
  assert.equal(parseAllPlayers('Unknown command "players".'), null);
  assert.equal(parseAllPlayers('Online players (1):\n  alice (online)'), null);
  assert.equal(parseAllPlayers('Players (3):\n  alice\n  bob'), null, 'cut short');
});

test('the server is asked with /players, and a bad reply is an error rather than an empty list', async () => {
  const rcon = new RconService({} as AppConfig);
  const sent: string[] = [];
  let reply = 'Players (1):\n  bob\n';
  rcon.send = async (_server, command) => {
    sent.push(command);
    return reply;
  };
  assert.deepEqual(await rcon.allPlayers({} as ServerRow), [{ name: 'bob', online: false }]);
  assert.deepEqual(sent, ['/players']);
  reply = '';
  await assert.rejects(rcon.allPlayers({} as ServerRow), /Could not read the list of players/);
});
