import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.ADMIN_PASSWORD ??= 'image-update-test';
const { serversRouter } = await import('../src/routes/servers.js');
const { RconService } = await import('../src/services/rconService.js');

test('maintenance treats a missing or malformed player count as unknown', async () => {
  const rcon = new RconService({} as never);
  for (const text of ['', 'Permission denied', 'Online players (0):\nAlice (online)']) {
    rcon.send = async () => text;
    await assert.rejects(() => rcon.onlineCount({} as never), /player count/i);
  }
  for (const [reply, expected] of [['Online players (0):', 0], ['Online players (2):\nAlice\nBob', 2]] as const) {
    rcon.send = async () => reply;
    assert.equal(await rcon.onlineCount({} as never), expected);
  }
});

test('the apply route requires a checked image ID and rejects a moving tag', async () => {
  const router = serversRouter({ manager: {} } as never);
  const request = { method: 'POST', url: '/server/image-update/apply', body: { targetId: 'stable' } };
  await assert.rejects(new Promise((resolve, reject) => {
    router(request as never, { json: resolve } as never, reject);
  }), { status: 400 });
});
