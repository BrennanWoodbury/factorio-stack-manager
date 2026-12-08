import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/*
 * Every word FSM shows comes from a strings file: frontend/src/i18n/<language>.json and
 * backend/src/i18n/<language>.json. These checks keep them honest: every key the code names is in
 * the English file, nothing in it is left over, every other language has the same keys as English,
 * and their {{placeholders}} and <c1> tags match, so a translation can't drop a value.
 */

const root = new URL('../', import.meta.url);
const SIDES = [
  { name: 'frontend', src: 'frontend/src', calls: ['t'] },
  { name: 'backend', src: 'backend/src', calls: ['t', 'msg', 'hasKey', 'translate'] },
];

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? files(p) : /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
  });
}

function flat(obj, prefix = '') {
  return Object.entries(obj).flatMap(([k, v]) => (v && typeof v === 'object' ? flat(v, `${prefix}${k}.`) : [[`${prefix}${k}`, v]]));
}

const PLURAL = /_(zero|one|two|few|many|other)$/;
const base = (k) => k.replace(PLURAL, '');

function strings(side, lang = 'en') {
  const file = new URL(`${side.src}/i18n/${lang}.json`, root);
  return new Map(flat(JSON.parse(fs.readFileSync(file, 'utf8'))));
}

function used(side) {
  const code = files(new URL(side.src, root).pathname).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const named = new Set();
  const call = new RegExp(String.raw`\b(?:${side.calls.join('|')})\(\s*['"]([\w.-]+)['"]`, 'g');
  for (const m of code.matchAll(call)) named.add(m[1]);
  for (const m of code.matchAll(/i18nKey="([\w.-]+)"/g)) named.add(m[1]);
  // A list joined by a message names it as the second argument.
  for (const m of code.matchAll(/joined\([^;]*?,\s*'([\w.-]+)'\)/g)) named.add(m[1]);
  // Keys built at run time (`saves.kind.${kind}`) keep everything under their prefix.
  const prefixes = [...code.matchAll(/\b(?:t|msg|hasKey)\(\s*`([\w.-]*)\$\{/g)].map((m) => m[1]);
  // Tables that hold keys and pass them to t() later.
  const quoted = new Set([...code.matchAll(/['"]([a-z_]+\.[\w.-]+)['"]/g)].map((m) => m[1]));
  return { named, prefixes, quoted };
}

for (const side of SIDES) {
  test(`${side.name}: every key the code names is in en.json`, () => {
    const have = new Set([...strings(side).keys()].flatMap((k) => [k, base(k)]));
    const missing = [...used(side).named].filter((k) => !have.has(k));
    assert.deepEqual(missing, [], `missing from ${side.src}/i18n/en.json`);
  });

  test(`${side.name}: nothing in en.json is left over`, () => {
    const { named, prefixes, quoted } = used(side);
    const extra = [...strings(side).keys()].filter((k) =>
      !named.has(k) && !named.has(base(k)) && !quoted.has(k) && !quoted.has(base(k))
      && !prefixes.some((p) => p && k.startsWith(p)) && k !== 'common.list_separator');
    assert.deepEqual(extra, [], `in ${side.src}/i18n/en.json but not used`);
  });

  test(`${side.name}: every language has English's keys, placeholders and tags`, () => {
    const dir = new URL(`${side.src}/i18n/`, root);
    const en = strings(side);
    const marks = (s) => [...String(s).matchAll(/\{\{\s*(\w+)\s*\}\}|<\/?(c\d*)>/g)].map((m) => m[1] ?? m[2]).sort().join(',');
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'en.json')) {
      const other = strings(side, file.replace('.json', ''));
      const lacking = [...en.keys()].filter((k) => !other.has(k) && !(PLURAL.test(k) && [...other.keys()].some((o) => base(o) === base(k))));
      assert.deepEqual(lacking, [], `${file} is missing keys`);
      for (const [k, v] of other) {
        const english = en.get(k) ?? en.get(`${base(k)}_other`);
        if (english !== undefined) assert.equal(marks(v), marks(english), `${file} ${k}: placeholders and tags differ from English`);
      }
    }
  });
}
