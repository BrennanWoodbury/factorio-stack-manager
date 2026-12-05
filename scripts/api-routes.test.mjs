import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

/*
 * Every request the frontend makes (frontend/src/api.ts) has a backend route to answer it,
 * so removing or renaming a route can't leave a button that only ever gets a 404.
 */

const root = new URL('../', import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root), 'utf8');

/** Where each router is mounted (backend/src/app.ts). */
function mounts() {
  const app = read('backend/src/app.ts');
  const out = [];
  for (const m of app.matchAll(/app\.use\('([^']+)',\s*(\w+)Router\(/g)) {
    out.push({ base: m[1].replace(/^\/api/, ''), file: `backend/src/routes/${m[2]}.ts` });
  }
  return out;
}

function backendRoutes() {
  const routes = [];
  for (const { base, file } of mounts()) {
    const src = read(file);
    for (const m of src.matchAll(/\b(?:r|router)\.(get|post|put|patch|delete|head)\(\s*'([^']*)'/g)) {
      routes.push({ method: m[1].toUpperCase(), path: base + (m[2] === '/' ? '' : m[2]) });
    }
    // Test-server routes (backend/src/routes/testRoutes.ts).
    for (const m of src.matchAll(/mountTestRoutes\(r,\s*'([^']*)'/g)) {
      for (const [method, sub] of [['GET', ''], ['POST', ''], ['POST', '/approve'], ['DELETE', ''], ['GET', '/stream']]) {
        routes.push({ method, path: base + m[1] + sub });
      }
    }
  }
  return routes;
}

function frontendCalls() {
  const api = read('frontend/src/api.ts');
  const calls = [];
  const clean = (path) => path.replace(/\$\{[^}]*\}/g, ':x').split('?')[0];
  for (const m of api.matchAll(/req(?:<[^()]*?>)?\(\s*'(GET|POST|PUT|PATCH|DELETE|HEAD)',\s*[`'](\/[^`']*)[`']/gs)) {
    calls.push({ method: m[1], path: clean(m[2]) });
  }
  for (const m of api.matchAll(/fetch\(\s*`\/api(\/[^`]*)`(?:,\s*\{\s*method:\s*'(\w+)')?/g)) {
    calls.push({ method: m[2] ?? 'GET', path: clean(m[1]) });
  }
  for (const m of api.matchAll(/postForImage\(\s*`\/api(\/[^`]*)`/g)) {
    calls.push({ method: 'POST', path: clean(m[1]) });
  }
  for (const m of api.matchAll(/`\/api(\/[^`]*)`/g)) {
    // Links (downloads, exports) are fetched by the browser with GET.
    if (!/(fetch|postForImage)\(\s*$/.test(api.slice(0, m.index))) calls.push({ method: 'GET', path: clean(m[1]) });
  }
  return calls;
}

const matches = (path, pattern) => {
  const a = path.split('/').filter(Boolean);
  const b = pattern.split('/').filter(Boolean);
  return a.length === b.length && a.every((part, i) => b[i].startsWith(':') || part === b[i]);
};

test('every API call the frontend makes has a backend route', () => {
  const routes = backendRoutes();
  assert.ok(routes.length > 100, `found only ${routes.length} routes`);
  const calls = frontendCalls();
  assert.ok(calls.length > 100, `found only ${calls.length} calls`);
  const missing = calls.filter(
    (c) => !routes.some((r) => (r.method === c.method || (c.method === 'HEAD' && r.method === 'GET')) && matches(c.path, r.path)),
  );
  assert.deepEqual(missing.map((c) => `${c.method} ${c.path}`), []);
});
