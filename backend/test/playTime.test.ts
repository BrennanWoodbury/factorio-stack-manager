import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getPlayTime, playTimeFits, PlayTimeJob } from '../src/jobs/playTime.js';
import { parseFactorioTime, parsePlayers } from '../src/lib/factorioReplies.js';
import type { ServerRow } from '../src/db/models.js';

test('Factorio\'s /time reply becomes seconds', () => {
  assert.equal(parseFactorioTime('7 seconds\n'), 7);
  assert.equal(parseFactorioTime('1 minute and 1 second'), 61);
  assert.equal(parseFactorioTime('2 days, 3 hours, 15 minutes and 42 seconds'), 2 * 86_400 + 3 * 3_600 + 15 * 60 + 42);
  assert.equal(parseFactorioTime('1 hour'), 3_600);
  assert.equal(parseFactorioTime('Unknown command'), null);
});

test('the player list reply gives the declared count and the names', () => {
  assert.deepEqual(parsePlayers('Online players (2):\n  alice (online)\n  bob (online)'), { declared: 2, names: ['alice', 'bob'] });
  assert.deepEqual(parsePlayers('Online players (0):'), { declared: 0, names: [] });
  assert.deepEqual(parsePlayers('Unknown command'), { declared: null, names: ['Unknown command'] });
});

test('the job keeps each running server\'s play time, and a stopped one keeps its last', async () => {
  const db = openDb(':memory:');
  const servers = [{ id: 'a' }, { id: 'b' }] as ServerRow[];
  let running = new Set(['a', 'b']);
  const replies: Record<string, string> = { a: '1 hour, 2 minutes and 3 seconds', b: 'nonsense' };
  const job = new PlayTimeJob(db, {
    servers: () => servers,
    running: async (id) => running.has(id),
    time: async (s) => parseFactorioTime(replies[s.id]),
    world: () => ({ name: 'world', file: '/nowhere' }),
  });
  await job.run();
  assert.equal(getPlayTime(db, 'a')?.seconds, 3_723);
  assert.equal(getPlayTime(db, 'a')?.save, 'world', 'it remembers which save it was playing');
  assert.equal(getPlayTime(db, 'b'), null, 'a reply it can\'t read is skipped');
  running = new Set();
  replies.a = '9 hours';
  await job.run();
  assert.equal(getPlayTime(db, 'a')?.seconds, 3_723, 'a stopped server keeps its last time');
  db.close();
});

test('a reading stops counting once the server\'s save is another one, or was written well after it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playtime-'));
  const file = path.join(dir, 'world.zip');
  fs.writeFileSync(file, 'x');
  const at = Date.parse('2026-12-04T12:00:00Z');
  const written = (minutesAfter: number) => {
    const t = new Date(at + minutesAfter * 60_000);
    fs.utimesSync(file, t, t);
  };
  const time = { seconds: 100, at: new Date(at).toISOString(), save: 'world' };
  const world = { name: 'world', file };
  written(-30);
  assert.equal(playTimeFits(time, world), true, 'saved before the reading');
  written(9);
  assert.equal(playTimeFits(time, world), true, 'saved when it stopped, before the next reading');
  written(60);
  assert.equal(playTimeFits(time, world), false, 'restored or uploaded later');
  written(0);
  assert.equal(playTimeFits(time, { name: 'other', file }), false, 'another save');
  assert.equal(playTimeFits(time, null), false, 'no save');
  assert.equal(playTimeFits({ ...time, save: undefined }, null), true, 'a reading from before saves were noted');
  fs.rmSync(dir, { recursive: true, force: true });
});
