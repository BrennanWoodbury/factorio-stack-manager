import test from 'node:test';
import assert from 'node:assert/strict';
import { listedPulls, passesAlong, withoutPulls } from './release-notes.mjs';

const line = (title, n) => `* ${title} by @someone in https://github.com/owner/repo/pull/${n}`;
const notes = (...lines) => ["## What's Changed", ...lines, '', '', '**Full Changelog**: https://github.com/owner/repo/compare/v2.5.0...v2.6.0'].join('\n');

test('each change is listed once, however many branches it passed through', () => {
  const generated = notes(line('World page', 223), line('World page', 224), line('Mod Settings', 225), line('World maps and more', 229));
  assert.equal(withoutPulls(generated, [224, 229]), notes(line('World page', 223), line('Mod Settings', 225)));
});

test('only pull requests from scratch-pad and development in this repo pass changes along', () => {
  assert.equal(passesAlong({ headRefName: 'scratch-pad', isCrossRepository: false }), true);
  assert.equal(passesAlong({ headRefName: 'development', isCrossRepository: false }), true);
  assert.equal(passesAlong({ headRefName: 'fix/hotfix', isCrossRepository: false }), false);
  assert.equal(passesAlong({ headRefName: 'development', isCrossRepository: true }), false, "a fork's own development branch");
});

test('notes are left alone when nothing else would be listed', () => {
  const generated = notes(line('World maps', 229));
  assert.equal(withoutPulls(generated, [229]), generated);
});

test('a new contributor is still thanked, and a title with a link in it is read by its own number', () => {
  const thanks = '* @new made their first contribution in https://github.com/owner/repo/pull/224';
  const generated = notes(line('Undo #12 by @old in https://github.com/owner/repo/pull/12', 223), line('World page', 224), '', '## New Contributors', thanks);
  assert.deepEqual(listedPulls(generated), [223, 224]);
  assert.ok(withoutPulls(generated, [12, 224]).includes(thanks));
  assert.deepEqual(listedPulls(withoutPulls(generated, [12, 224])), [223]);
});
