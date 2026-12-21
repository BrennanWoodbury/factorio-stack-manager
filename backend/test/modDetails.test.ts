import test from 'node:test';
import assert from 'node:assert/strict';

process.env.ADMIN_PASSWORD ??= 'test-only';
const { ModService } = await import('../src/services/modService.js');

const entry = (name: string) => ({
  name, title: 'T', owner: 'o', summary: 's', description: 'd', downloads_count: 5, thumbnail: '/assets/a.thumb.png',
  homepage: 'javascript:alert(1)', source_url: 'https://example.com/x',
  releases: [
    { version: '1.0.0', info_json: { factorio_version: '2.0', dependencies: ['base', 'old >= 1'] } },
    { version: '1.1.0', info_json: { factorio_version: '2.1', dependencies: ['? flib'] } },
    { version: '2.0.0', info_json: { factorio_version: '2.2', dependencies: [] } },
  ],
});

test('details: newest for the series, dependencies of the asked version, safe links', async () => {
  const real = globalThis.fetch;
  let asked = 0;
  let atOnce = 0;
  let most = 0;
  globalThis.fetch = (async (url: string) => {
    asked++;
    most = Math.max(most, ++atOnce);
    await new Promise((r) => setTimeout(r, 5));
    atOnce--;
    const name = /mods\/([^/]+)\/full/.exec(String(url))![1];
    return name === 'gone' ? new Response('', { status: 404 }) : Response.json(entry(name));
  }) as typeof fetch;
  try {
    const mods = new ModService({} as never, {} as never);
    const [d] = await Promise.all([mods.details('m', { series: '2.1' }), mods.details('m', { series: '2.1' })]);
    assert.equal(asked, 1);
    assert.equal(d.newest?.version, '1.1.0');
    assert.equal(d.dependencies[0].name, 'flib');
    assert.equal(d.homepage, null);
    assert.equal(d.source, 'https://example.com/x');
    assert.equal(d.thumbnail, 'https://assets-mod.factorio.com/assets/a.thumb.png');
    const old = await mods.details('m', { series: '2.1', version: '1.0.0' });
    assert.ok(old.dependencies.some((x) => x.name === 'old' && x.constraint === '>= 1'));
    assert.equal((await mods.details('m', { series: '9.9' })).newest, null);
    await assert.rejects(mods.details('gone'), /not found/i);
    most = 0;
    await Promise.all(Array.from({ length: 30 }, (_, i) => mods.details(`n${i}`)));
    assert.ok(most <= 6, `${most} at once`);
  } finally {
    globalThis.fetch = real;
  }
});
