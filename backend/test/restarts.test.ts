import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { RestartJob } from '../src/jobs/restarts.js';
import { AppError } from '../src/lib/errors.js';
import { setAdvanced } from '../src/services/advancedSettings.js';

type Reason = { kind: 'template' | 'settings' | 'update'; text: string };
/** The manager gives reasons as messages. A key i18next doesn't have reads as itself, so the text stands in. */
const asMessages = (reasons: Reason[]) => reasons.map((r) => ({ kind: r.kind, message: { key: r.text } }));

function harness(on: Partial<Record<'auto_restart' | 'auto_restart_templates' | 'auto_restart_updates', number>> = {}) {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO servers (id, name, subdomain, game_port, rcon_port, rcon_password) VALUES ('s', 'Srv', 's', 1, 2, 'p')").run();
  const h = {
    db, now: 1_000_000, players: 2 as number | null, reasons: [{ kind: 'settings', text: 'Settings changed' }] as Reason[],
    key: 'a', said: [] as string[], restarts: 0, fail: null as Error | null, running: ['s'], on,
    make: () => new RestartJob(db, {
      get: () => ({ id: 's', lifecycle: 'active', auto_restart: 0, auto_restart_templates: 0, auto_restart_updates: 0, ...h.on }) as never,
      runningIds: async () => h.running,
      restartReasons: () => asMessages(h.reasons),
      nextStartKey: () => h.key,
      restart: async () => {
        if (h.fail) throw h.fail;
        h.restarts++;
        h.reasons = [];
      },
    }, {
      players: async () => {
        if (h.players === null) throw new Error('no answer');
        return h.players;
      },
      announce: async (_id, m) => void h.said.push(m),
    }, () => h.now),
  };
  const job = h.make();
  const run = async (seconds: number, j = job) => {
    for (let i = 0; i < seconds; i++) {
      h.now += 1000;
      await j.countDown();
    }
  };
  return { h, job, run };
}

test('with every switch off, a restart is only pending', async () => {
  const { h, job } = harness();
  await job.check();
  assert.deepEqual(job.pending().s, { reasons: ['Settings changed'], state: 'pending', at: null, error: null });
  assert.equal(h.restarts, 0);
  h.reasons = [];
  assert.deepEqual(job.pending(), {});
});

test('each switch covers its own kind of change', async () => {
  for (const [kind, column] of [['template', 'auto_restart_templates'], ['settings', 'auto_restart'], ['update', 'auto_restart_updates']] as const) {
    for (const on of ['auto_restart_templates', 'auto_restart', 'auto_restart_updates'] as const) {
      const { h, job } = harness({ [on]: 1 });
      h.players = 0;
      h.reasons = [{ kind, text: 'x' }];
      await job.check();
      assert.equal(h.restarts, on === column ? 1 : 0, `${kind} ${on}`);
    }
  }
});

test('players get a countdown with the reason, then the server restarts', async () => {
  const { h, job, run } = harness({ auto_restart: 1 });
  h.reasons[0].text = 'New version: line one\nline [two]';
  await job.check();
  assert.equal(job.pending().s.state, 'counting');
  await run(299);
  assert.equal(h.restarts, 0);
  assert.deepEqual(h.said, ['5 minutes', '1 minute', '10 seconds'].map((t) => `Server restarts in ${t}. New version: line one line two`));
  await run(2);
  assert.equal(h.restarts, 1);
  assert.deepEqual(job.events().map((e) => e.kind), ['restarted', 'countdown']);
});

test('the countdown and delay follow the advanced settings', async () => {
  const { h, job, run } = harness({ auto_restart: 1 });
  setAdvanced(h.db, { restartCountdownMinutes: 2, restartDelayMinutes: 3 });
  await job.check();
  assert.deepEqual(job.events().map((e) => e.message), ['Restarts in 2 minutes. Settings changed']);
  await run(30);
  assert.deepEqual(h.said, ['Server restarts in 2 minutes. Settings changed']);
  await job.delay('s');
  assert.match(job.events()[0].message, /delayed by 3 minutes/);
  await run(120);
  assert.equal(h.restarts, 0, 'still waiting out the delay');
  await run(200);
  assert.equal(h.restarts, 1);
});

test('an unanswered player count counts as someone online', async () => {
  const { h, job } = harness({ auto_restart: 1 });
  h.players = null;
  await job.check();
  assert.equal(h.restarts, 0);
  assert.equal(job.pending().s.state, 'counting');
});

test('it restarts early when everyone leaves, but not after a delay', async () => {
  const a = harness({ auto_restart: 1 });
  await a.job.check();
  a.h.players = 0;
  await a.run(11);
  assert.equal(a.h.restarts, 1);
  const b = harness({ auto_restart: 1 });
  await b.job.check();
  await b.job.delay('s');
  b.h.players = 0;
  await b.run(600);
  assert.equal(b.h.restarts, 0);
  await b.run(620);
  assert.equal(b.h.restarts, 1);
});

test('cancel holds until something else changes', async () => {
  const { h, job } = harness({ auto_restart: 1 });
  await job.check();
  await job.cancel('s');
  await job.check();
  assert.equal(job.pending().s.state, 'canceled');
  await assert.rejects(() => job.cancel('s'), /no restart counting/);
  h.key = 'b';
  await job.check();
  assert.equal(job.pending().s.state, 'counting');
});

test('undoing the change or turning the switch off stops the countdown', async () => {
  const a = harness({ auto_restart: 1 });
  await a.job.check();
  a.h.reasons = [];
  await a.job.check();
  await a.run(400);
  assert.equal(a.h.restarts, 0);
  const b = harness({ auto_restart: 1 });
  await b.job.check();
  b.h.on = {};
  await b.job.check();
  assert.equal(b.job.pending().s.state, 'pending');
});

test('a countdown goes on after the manager restarts, and players are told again if it missed the time', async () => {
  const { h, job, run } = harness({ auto_restart: 1 });
  await job.check();
  await run(100);
  const second = h.make();
  await second.check();
  h.said = [];
  h.now += 10 * 60_000;
  await run(1, second);
  assert.equal(h.restarts, 0);
  assert.deepEqual(h.said, ['Server restarts in 1 minute. Settings changed']);
  await run(62, second);
  assert.equal(h.restarts, 1);
});

test('a failed restart says why, is not repeated, and can be tried again', async () => {
  const { h, job } = harness({ auto_restart: 1 });
  h.players = 0;
  h.fail = new Error('mods are broken');
  await job.check();
  h.running = [];
  await job.check();
  assert.deepEqual([job.pending().s.state, job.pending().s.error], ['failed', 'mods are broken']);
  await assert.rejects(() => job.restartNow('s'), /mods are broken/);
  h.fail = null;
  await job.restartNow('s');
  assert.equal(h.restarts, 1);
  assert.deepEqual(job.pending(), {});
});

test('a busy server is tried again instead of failing', async () => {
  const { h, job, run } = harness({ auto_restart: 1 });
  await job.check();
  await run(298);
  h.fail = new AppError('busy', 409, 'SERVER_BUSY');
  await run(3);
  assert.equal(job.pending().s.state, 'counting');
  h.fail = null;
  await run(31);
  assert.equal(h.restarts, 1);
});

test('restart all takes every server that is waiting', async () => {
  const { h, job } = harness();
  await job.check();
  assert.equal(job.restartAll(), 1);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.restarts, 1);
  assert.ok(h.said[0].startsWith('Server restarts now.'));
});

test('a countdown started by hand runs to the end, with nothing changed and every switch off', async () => {
  const { h, job, run } = harness();
  h.reasons = [];
  h.players = 0;
  await job.startCountdown('s');
  assert.deepEqual([job.pending().s.state, job.pending().s.reasons], ['counting', ['Started from the server page']]);
  await assert.rejects(() => job.startCountdown('s'), /already on its way/);
  await job.check();
  await run(250);
  assert.equal(h.restarts, 0, 'an empty server waits too');
  await job.delay('s');
  await job.cancel('s');
  assert.equal(job.pending().s, undefined);
  await job.startCountdown('s');
  await run(301);
  assert.equal(h.restarts, 1);
  assert.equal(h.said[0], 'Server restarts in 5 minutes. Started from the server page.');
  h.running = [];
  await assert.rejects(() => job.startCountdown('s'), /not running/);
});
