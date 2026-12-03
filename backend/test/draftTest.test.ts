import test from 'node:test';
import assert from 'node:assert/strict';

process.env.ADMIN_PASSWORD ??= 'test-only';
const { readProblems } = await import('../src/services/draftTest.js');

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
