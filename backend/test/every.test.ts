import test from 'node:test';
import assert from 'node:assert/strict';
import { Every } from '../src/lib/every.js';

test('runs now, then on each wait, reads the wait each time, and stops', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let runs = 0;
  let wait = 1000;
  const every = new Every('test', () => wait, () => {
    runs++;
  });
  every.start();
  every.start();
  assert.equal(runs, 1, 'once on start, and starting twice does nothing');
  t.mock.timers.tick(1000);
  assert.equal(runs, 2);
  wait = 5000;
  t.mock.timers.tick(1000);
  assert.equal(runs, 3, 'the old wait was already running');
  t.mock.timers.tick(4999);
  assert.equal(runs, 3, 'now it waits the new time');
  t.mock.timers.tick(1);
  assert.equal(runs, 4);
  every.stop();
  t.mock.timers.tick(10_000);
  assert.equal(runs, 4);
});

test('a failing run is logged, not thrown, and it keeps going', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let runs = 0;
  const every = new Every('test', () => 10, () => {
    runs++;
    throw new Error('boom');
  }, { firstAfterMs: 50 });
  every.start();
  assert.equal(runs, 0);
  t.mock.timers.tick(10);
  assert.equal(runs, 1);
  for (let i = 0; i < 4; i++) t.mock.timers.tick(10);
  assert.equal(runs, 6, 'the first-after run joins the regular ones');
  every.stop();
});

test('a cron schedule is checked, its next run found, and an old interval turned into one', async () => {
  const { scheduleProblem, nextRun, scheduleFromSeconds } = await import('../src/lib/schedule.js');
  assert.equal(scheduleProblem('*/30 * * * *'), null);
  assert.match(scheduleProblem('nope') ?? '', /five, six, or seven/);
  assert.equal(nextRun('0 4 * * *', new Date(2026, 0, 1, 3, 0))?.getHours(), 4);
  assert.equal(scheduleFromSeconds(30), '*/30 * * * * *');
  assert.equal(scheduleFromSeconds(300), '*/5 * * * *');
  assert.equal(scheduleFromSeconds(60 * 60), '0 * * * *');
  assert.equal(scheduleFromSeconds(6 * 3600), '0 */6 * * *');
  assert.equal(scheduleFromSeconds(86400), '0 0 * * *');
});
