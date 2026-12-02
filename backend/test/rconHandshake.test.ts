import test from 'node:test';
import assert from 'node:assert/strict';
import { Rcon } from 'rcon-client';
import type { AppConfig } from '../src/config.js';
import type { ServerRow } from '../src/db/models.js';

process.env.ADMIN_PASSWORD ??= 'test-only';
const { RconService } = await import('../src/services/rconService.js');

test('handles a socket reset while a restored world is starting its RCON listener', async t => {
  let unhandled: unknown;
  t.mock.method(Rcon.prototype, 'connect', async function (this: Rcon) {
    // A Docker port can accept TCP before the game can complete authentication.
    try {
      this.emitter.emit('error', new Error('read ECONNRESET'));
    } catch (err) {
      unhandled = err;
    }
    throw new Error('Connection closed');
  });
  const service = new RconService({ rconMode: 'loopback' } as AppConfig);
  const server = { id: 'demo', rcon_port: 27570, rcon_password: 'test' } as ServerRow;
  await assert.rejects(() => service.send(server, '/time'), /Connection closed/);
  assert.equal(unhandled, undefined);
});
