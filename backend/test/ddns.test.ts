import test from 'node:test';
import assert from 'node:assert/strict';
import { startApi, type Api } from './http.js';
import { attachManagerLog } from '../src/lib/logger.js';

const IP_URL = 'https://api.ipify.org';
const DNS = { baseDomain: 'games.example.com', cloudflareZoneId: 'zone-123', cloudflareToken: 'token-123' };

/** The internet as the job sees it: the IP service, and a Cloudflare zone with its A record. */
function fakeInternet(t: { after(fn: () => void): void }) {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  const net = {
    ip: '203.0.113.42',
    offline: false,
    cloudflareDown: false,
    lookups: 0,
    cloudflareCalls: 0,
    record: undefined as string | undefined,
  };
  const ok = (result: unknown) => new Response(JSON.stringify({ success: true, errors: [], result }), { headers: { 'content-type': 'application/json' } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === '127.0.0.1') return real(input, init);
    if (net.offline) throw new TypeError('fetch failed');
    if (url.href.startsWith(IP_URL)) {
      net.lookups++;
      return new Response(net.ip);
    }
    assert.equal(url.hostname, 'api.cloudflare.com');
    net.cloudflareCalls++;
    if (net.cloudflareDown) throw new TypeError('cloudflare is down');
    if (init?.method === 'POST' || init?.method === 'PUT' || init?.method === 'PATCH') {
      net.record = JSON.parse(String(init.body)).content;
      return ok({ id: 'a-1', type: 'A', name: 'host', content: net.record });
    }
    if (url.pathname.endsWith('/dns_records')) {
      return ok(net.record && url.searchParams.get('type') === 'A' ? [{ id: 'a-1', type: 'A', name: 'host', content: net.record }] : []);
    }
    return ok({ id: 'zone-123', name: 'example.com', status: 'active' });
  }) as typeof fetch;
  return net;
}

const ddns = async (api: Api) => (await api.call('GET', '/system/status')).body.ddns;

/** Wait for the run that starting the job sets off. */
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(check(), 'it never happened');
}

async function start(t: { after(fn: () => unknown): void }) {
  const api = await startApi();
  t.after(() => {
    api.ctx.ddns.stop();
    return api.close();
  });
  return api;
}

test('without DNS the public IP is looked up and reported, and no record is touched', async (t) => {
  const net = fakeInternet(t);
  const api = await start(t);
  api.ctx.ddns.start();
  await until(() => api.ctx.ddns.status().lastIp !== undefined);
  const status = await ddns(api);
  assert.equal(status.lastIp, '203.0.113.42');
  assert.ok(status.lastCheck);
  assert.equal(status.lastError, undefined);
  assert.equal(status.running, true);
  assert.equal(status.enabled, false, 'DNS still says it is off');
  assert.equal(net.lookups, 1);
  assert.equal(net.cloudflareCalls, 0);
});

test('with DNS each run looks the IP up once and the record follows it', async (t) => {
  const net = fakeInternet(t);
  const api = await start(t);
  assert.equal((await api.call('PUT', '/global/dns', DNS)).status, 200);
  await until(() => api.ctx.ddns.status().lastIp !== undefined);
  assert.equal(net.record, '203.0.113.42');

  net.ip = '203.0.113.99';
  net.lookups = 0;
  await api.ctx.ddns.runOnce();
  assert.equal(net.lookups, 1);
  assert.equal(net.record, '203.0.113.99');
  assert.equal((await ddns(api)).lastIp, '203.0.113.99');
  assert.equal((await ddns(api)).enabled, true);
});

test('turning DNS off and on keeps the IP checked, and the record catches up', async (t) => {
  const net = fakeInternet(t);
  const api = await start(t);
  const lastIp = () => api.ctx.ddns.status().lastIp;
  assert.equal((await api.call('PUT', '/global/dns', DNS)).status, 200);
  await until(() => lastIp() === '203.0.113.42');

  net.ip = '203.0.113.50';
  assert.equal((await api.call('PUT', '/global/dns', { enabled: false })).status, 200);
  await until(() => lastIp() === '203.0.113.50');
  assert.equal((await ddns(api)).running, true);
  assert.equal((await ddns(api)).enabled, false);
  assert.equal(net.record, '203.0.113.42', 'the record is left alone while DNS is off');

  assert.equal((await api.call('PUT', '/global/dns', { enabled: true })).status, 200);
  await until(() => net.record === '203.0.113.50');
  assert.equal((await ddns(api)).running, true);

  // The job itself, not only saving the settings, updates the record from here.
  net.ip = '203.0.113.51';
  api.ctx.ddns.reschedule();
  await until(() => net.record === '203.0.113.51');
});

test('the check URL can be changed without DNS', async (t) => {
  const api = await start(t);
  const saved = await api.call('PUT', '/global/dns', { enabled: false, baseDomain: '', cloudflareZoneId: '', ipCheckUrl: 'https://ip.example.test' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.dns.ipCheckUrl, 'https://ip.example.test');
});

test('a check that keeps failing is logged once, keeps the last IP, and says when it recovers', async (t) => {
  const net = fakeInternet(t);
  const api = await start(t);
  const lines: string[] = [];
  t.after(attachManagerLog((line) => { if (line.includes('[ddns]')) lines.push(line); }));
  const { ddns: job } = api.ctx;
  await job.runOnce();
  net.offline = true;
  for (let i = 0; i < 3; i++) await job.runOnce();
  assert.equal(lines.filter((l) => /check failed/.test(l)).length, 1, lines.join('\n'));
  assert.equal(job.status().lastIp, '203.0.113.42');
  assert.match(job.status().lastError!, /fetch failed/);

  net.offline = false;
  for (let i = 0; i < 2; i++) await job.runOnce();
  assert.equal(lines.filter((l) => /works again/.test(l)).length, 1, lines.join('\n'));
  assert.equal(job.status().lastError, undefined);

  net.offline = true;
  await job.runOnce();
  assert.equal(lines.filter((l) => /check failed/.test(l)).length, 2, 'a new failure is logged again');
});

test('a record Cloudflare refuses to update is a separate problem, and the IP is still right', async (t) => {
  const net = fakeInternet(t);
  const api = await start(t);
  assert.equal((await api.call('PUT', '/global/dns', DNS)).status, 200);
  await until(() => api.ctx.ddns.status().lastIp !== undefined);
  net.ip = '203.0.113.99';
  net.cloudflareDown = true;
  await api.ctx.ddns.runOnce();
  assert.equal(api.ctx.ddns.status().lastIp, '203.0.113.99');
  assert.match(api.ctx.ddns.status().lastError!, /cloudflare is down/);
  net.cloudflareDown = false;
  await api.ctx.ddns.runOnce();
  assert.equal(net.record, '203.0.113.99');
  assert.equal(api.ctx.ddns.status().lastError, undefined);
});
