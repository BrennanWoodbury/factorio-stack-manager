import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TempContainers } from '../src/services/tempContainers.js';

process.env.ADMIN_PASSWORD ??= 'test-only';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ftm-boot-'));
const { serversDir } = await import('../src/config.js');
const { BootTests } = await import('../src/services/draftTest.js');

const ERROR = '   1.000 Error Main.cpp:1: it broke\n   1.100 Info fine\n';

/** A test of 'x' on a Docker that only plays the part: `world` writes the test's files, `end` ends its script. */
function harness() {
  const kept: (string | null)[] = [];
  const worlds: string[] = [];
  let revision = 'r1';
  let dir = '';
  let end = (_code: number) => {};
  const docker = {
    temp: new TempContainers(),
    imageFor: () => 'factorio:stable',
    startIdle: async (_image: string, binds: string[]) => {
      dir = path.join(serversDir, path.basename(binds[1].split(':')[0]));
      return { id: 'c', remove: async () => end(137) };
    },
    execIn: () => new Promise((resolve) => { end = (exitCode) => resolve({ exitCode, logs: '' }); }),
  };
  const profile = { gameVersion: '2.1.25', derived: true, mods: new Map([['base', { name: 'base', version: '2.1.25', requires: [] }]]) };
  const packMods = { status: async () => ({ ready: true }), ensure: async () => {}, storageId: () => 'p', profile: async () => profile };
  class Subject extends BootTests {
    protected subject() { return { template: { id: 'p', factorio_tag: 'stable' } as never, what: '', why: '', saved: kept.at(-1) ?? null }; }
    protected exists() { return true; }
    protected keep(_id: string, result: string | null) { kept.push(result); }
    protected revision() { return revision; }
    protected override passedWith(_id: string, from: string) { worlds.push(fs.readFileSync(path.join(from, 'made.zip'), 'utf8')); }
  }
  const tests = new Subject({} as never, packMods as never, { installedMods: () => [] } as never, docker as never);
  const until = async (is: () => boolean) => {
    for (let i = 0; i < 400 && !is(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(is());
  };
  return {
    tests, worlds, until,
    change: () => void (revision = 'r2'),
    end: (code: number) => end(code),
    /** Start it, and let its server run with this log. */
    async running(log = '') {
      await tests.start('x');
      await until(() => dir !== '' && fs.existsSync(dir));
      fs.writeFileSync(path.join(dir, 'made.zip'), 'the world');
      fs.writeFileSync(path.join(dir, 'log'), log);
      fs.writeFileSync(path.join(dir, 'ready'), '');
      await until(() => tests.get('x')!.ready);
    },
  };
}

test('calling a test good answers only once its result and world are kept', async () => {
  const h = harness();
  await h.running();
  await h.tests.approve('x');
  assert.deepEqual(h.worlds, ['the world']);
  assert.equal(h.tests.passed('x'), true);
  await h.tests.approve('x'); // again, as when it ended just before the click
});

test('a test can\'t be called good before its server has run a while', async () => {
  const h = harness();
  await h.tests.start('x');
  await assert.rejects(h.tests.approve('x'), /long enough/);
  h.tests.stop('x');
  await h.until(() => h.tests.get('x')!.state === 'stopped');
});

test('something changed during the test, so it doesn\'t count and its world isn\'t kept', async () => {
  const h = harness();
  await h.running();
  h.change();
  await assert.rejects(h.tests.approve('x'), /changed during the test/);
  assert.deepEqual(h.worlds, []);
});

test('errors show while the server is still running', async () => {
  const h = harness();
  await h.running(ERROR);
  const now = h.tests.get('x')!;
  assert.equal(now.state, 'running');
  assert.deepEqual(now.problems.map((p) => [p.text, p.serious]), [['it broke', true]]);
  await h.tests.approve('x');
  assert.equal(h.tests.passed('x'), true, 'someone saw them and went on anyway');
});

test('a test nobody answers passes with a clean log, and has no result with errors in it', async () => {
  const clean = harness();
  await clean.running('   1.000 Warning Main.cpp:1: an old icon\n');
  clean.end(20);
  await clean.until(() => clean.tests.get('x')!.state !== 'running');
  assert.equal(clean.tests.passed('x'), true);
  assert.deepEqual(clean.worlds, ['the world']);

  const broken = harness();
  await broken.running(ERROR);
  broken.end(20);
  await broken.until(() => broken.tests.get('x')!.state !== 'running');
  assert.equal(broken.tests.get('x')!.state, 'stopped');
  assert.deepEqual(broken.worlds, []);
});

test('a stopped or crashed test never passes', async () => {
  const stopped = harness();
  await stopped.running();
  stopped.tests.stop('x');
  await stopped.until(() => stopped.tests.get('x')!.state !== 'running');
  assert.equal(stopped.tests.get('x')!.state, 'stopped');

  const crashed = harness();
  await crashed.running();
  crashed.end(13);
  await crashed.until(() => crashed.tests.get('x')!.state !== 'running');
  assert.equal(crashed.tests.get('x')!.state, 'failed');
  assert.deepEqual([...stopped.worlds, ...crashed.worlds], []);
});
