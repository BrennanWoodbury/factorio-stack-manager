import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { ipCheckEndpoint, publicIPv4, readPublicIp } from '../src/services/publicIp.js';

test('IP checks accept direct public HTTPS and exclude private and special-use addresses', () => {
  assert.equal(ipCheckEndpoint('https://ip.example.org/current').hostname, 'ip.example.org');
  for (const url of ['http://ip.example.org', 'https://ip.example.org:8443', 'https://user@ip.example.org', 'https://127.0.0.1', 'https://[::1]']) {
    assert.throws(() => ipCheckEndpoint(url), /public HTTPS/);
  }
  for (const address of ['10.1.2.3', '169.254.1.1', '100.64.0.1', '192.0.2.1', '::1']) {
    assert.equal(publicIPv4(address), false);
  }
  assert.equal(publicIPv4('1.1.1.1'), true);
});

test('the response reader bounds bytes and reports errors without including provider content', async () => {
  const body = (...chunks: string[]) => Readable.from(chunks.map(chunk => Buffer.from(chunk)));
  assert.equal(await readPublicIp(body('1.1.', '1.1\n')), '1.1.1.1');
  await assert.rejects(readPublicIp(body('provider message')), { message: 'IP check did not return a public IPv4 address' });
  await assert.rejects(readPublicIp(body(' '.repeat(50), ' '.repeat(16))), /too large/);
});

test('the HTTPS socket connects only to the checked address, with its original TLS hostname', async t => {
  const { default: https } = await import('node:https');
  const { default: dns } = await import('node:dns');
  const { EventEmitter } = await import('node:events');
  const { detectPublicIp } = await import('../src/services/publicIp.js');
  let address = '1.1.1.1';
  let status = 200;
  let connected = '';
  t.mock.method(dns, 'lookup', (name, options, done) => {
    assert.equal(name, 'ip.example.test');
    assert.deepEqual(options, { family: 4 });
    done(null, address, 4);
  });
  const request = t.mock.method(https, 'get', (url, options, respond) => {
    assert.equal(url.hostname, 'ip.example.test');
    assert.equal(options.rejectUnauthorized, true);
    assert.equal(options.agent, false);
    const handle = new EventEmitter();
    queueMicrotask(() => options.lookup(url.hostname, {}, (err: Error | null, resolved: string) => {
      if (err) return handle.emit('error', err);
      connected = resolved;
      respond(Object.assign(Readable.from([Buffer.from('1.1.1.1')]), {
        statusCode: status, headers: { location: 'https://redirect.example.test' },
      }));
    }));
    return handle;
  });
  assert.equal(await detectPublicIp('https://ip.example.test'), '1.1.1.1');
  assert.equal(connected, address);
  connected = '';
  address = '192.168.1.1';
  await assert.rejects(detectPublicIp('https://ip.example.test'), { message: 'Could not reach the public IPv4 check endpoint over HTTPS' });
  assert.equal(connected, '');
  address = '1.1.1.1';
  status = 302;
  await assert.rejects(detectPublicIp('https://ip.example.test'), /HTTP 200 directly/);
  assert.equal(request.mock.callCount(), 3);
});
