import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getPlayTime, playTimeFits, PlayTimeJob } from '../src/jobs/playTime.js';
import { parseFactorioTime, parsePlayers } from '../src/lib/factorioReplies.js';
import { setAdvanced } from '../src/services/advancedSettings.js';
import type { ServerRow } from '../src/db/models.js';

test('Factorio\'s /time reply becomes seconds', () => {
  assert.equal(parseFactorioTime('7 seconds\n'), 7);
  assert.equal(parseFactorioTime('1 minute and 1 second'), 61);
  assert.equal(parseFactorioTime('2 days, 3 hours, 15 minutes and 42 seconds'), 2 * 86_400 + 3 * 3_600 + 15 * 60 + 42);
  assert.equal(parseFactorioTime('1 hour'), 3_600);
  assert.equal(parseFactorioTime('Unknown command'), null);
});

test('a blank /time reply is a world nobody has played yet, 0 seconds', () => {
  assert.equal(parseFactorioTime('\n'), 0);
  assert.equal(parseFactorioTime(' \r\n'), 0);
  assert.equal(parseFactorioTime('0'), null, 'text that isn\'t a time is still not one');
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

test('a new world\'s reading shows, whenever its file is written', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playtime-'));
  const file = path.join(dir, 'world.zip');
  const at = new Date();
  // Read before the world had a file, so without its name.
  assert.equal(playTimeFits({ seconds: 0, at: at.toISOString() }, null), true);
  fs.writeFileSync(file, 'x');
  const after = new Date(at.getTime() + 60_000);
  fs.utimesSync(file, after, after);
  assert.equal(playTimeFits({ seconds: 0, at: at.toISOString() }, { name: 'world', file }), true);
  assert.equal(playTimeFits({ seconds: 0, at: at.toISOString(), save: 'world' }, { name: 'world', file }), true);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A job watching one server, with the clock in the test's hands. `reply` is what /time answers. */
function justStarted(t: test.TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-04T12:01:00Z') });
  const db = openDb(':memory:');
  setAdvanced(db, { playTimeSchedule: '0 0 1 1 *' }); // out of the way
  const h = {
    db, running: true, asked: 0,
    reply: async (): Promise<string> => { throw new Error('connection refused'); },
    /** Let this many seconds pass, answering as they go. */
    async wait(seconds: number) {
      for (let i = 0; i < seconds; i++) {
        t.mock.timers.tick(1000);
        await new Promise((r) => setImmediate(r));
      }
    },
    seconds: () => getPlayTime(db, 'a')?.seconds,
  };
  const job = new PlayTimeJob(db, {
    servers: () => [{ id: 'a' }] as ServerRow[],
    running: async () => h.running,
    time: async () => {
      h.asked++;
      return parseFactorioTime(await h.reply());
    },
    world: () => ({ name: 'world', file: '/nowhere' }),
  });
  job.start();
  t.after(() => {
    job.stop();
    db.close();
  });
  return { h, job };
}

test('a fresh server has a play time as soon as it answers after starting, and is asked once', async (t) => {
  const { h, job } = justStarted(t);
  job.readSoon('a');
  await h.wait(9);
  assert.equal(h.seconds(), undefined, 'still loading');
  assert.ok(h.asked > 1, 'it keeps asking');
  h.reply = async () => '\n';
  await h.wait(3);
  assert.equal(h.seconds(), 0);
  const asked = h.asked;
  await h.wait(30);
  assert.equal(h.asked, asked, 'the schedule does the rest');
});

test('a server that stops before it is read stores nothing', async (t) => {
  const { h, job } = justStarted(t);
  job.readSoon('a');
  await h.wait(6);
  h.running = false;
  await h.wait(3);
  h.running = true;
  h.reply = async () => '5 seconds';
  await h.wait(30);
  assert.equal(h.seconds(), undefined, 'the read was dropped, not put off');
});

test('a server started again is read for the new start, not the old one', async (t) => {
  const { h, job } = justStarted(t);
  let answer = (_: string) => {};
  h.reply = () => new Promise((r) => { answer = r; });
  job.readSoon('a');
  await h.wait(3);
  job.readSoon('a');
  answer('9 hours');
  await h.wait(1);
  assert.equal(h.seconds(), undefined, 'the old start\'s answer is dropped');
  h.reply = async () => '2 minutes';
  await h.wait(3);
  assert.equal(h.seconds(), 120);
});

test('a server that never answers is left to the schedule after ten minutes, and to nothing once FSM stops', async (t) => {
  const { h, job } = justStarted(t);
  job.readSoon('a');
  await h.wait(606);
  const asked = h.asked;
  await h.wait(30);
  assert.equal(h.asked, asked);
  job.readSoon('a');
  job.stop();
  job.readSoon('a');
  await h.wait(30);
  assert.equal(h.asked, asked);
});
