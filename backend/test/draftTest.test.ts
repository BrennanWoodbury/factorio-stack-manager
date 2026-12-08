import test from 'node:test';
import assert from 'node:assert/strict';

process.env.ADMIN_PASSWORD ??= 'test-only';
const { readProblems, removeScratch } = await import('../src/services/draftTest.js');

test('a crash names its mod and keeps the details', () => {
  const [p] = readProblems(`   0.300 Script @__x__/a.lua:1: hi
   0.314 Error ServerMultiplayerManager.cpp:85: MultiplayerManager failed: "The mod Even Distribution (2.1.0) caused a non-recoverable error.
Please report this error to the mod author.

Error while running event even-distribution::on_init()
LuaItemPrototype doesn't contain key fuel_category.
   0.314 Info later`);
  assert.equal(p.mod, 'Even Distribution');
  assert.equal(p.serious, true);
  assert.match(p.text, /fuel_category/);
  assert.doesNotMatch(p.text, /later/);
});

test('warnings are separate and network noise is left out', () => {
  const found = readProblems(`   0.1 Warning ModLoader.cpp:1: __foo__ is old
   0.2 Error UDPSocket.cpp:10: no network
   0.25 Error Console.cpp:1: Got EOF on stdin; closing
   0.3 Info fine`);
  assert.deepEqual(found, [{ mod: 'foo', text: '__foo__ is old', serious: false }]);
});

test('a scratch folder that won\'t delete yet never fails the test, and is tried again', () => {
  const tries: string[] = [];
  const later: (() => void)[] = [];
  let fail = true;
  const rm = (dir: string) => {
    tries.push(dir);
    if (fail) throw Object.assign(new Error('Directory not empty'), { code: 'ENOTEMPTY' });
  };
  assert.doesNotThrow(() => removeScratch('/data/servers/preview-x-test-1', rm, (fn) => later.push(fn)));
  assert.equal(later.length, 1, 'tried again later');
  fail = false;
  later[0]();
  assert.equal(tries.length, 2);
  fail = true;
  assert.doesNotThrow(() => later[0](), 'a second failure is only logged');
});
