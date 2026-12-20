import test from 'node:test';
import assert from 'node:assert/strict';
import { isUpdateAvailable } from '../src/jobs/updateCheck.js';

test('isUpdateAvailable', async (t) => {
  await t.test('flags a newer patch/minor/major release', () => {
    assert.equal(isUpdateAvailable('1.0.0', '1.0.1'), true);
    assert.equal(isUpdateAvailable('1.0.0', '1.1.0'), true);
    assert.equal(isUpdateAvailable('1.0.0', '2.0.0'), true);
  });

  await t.test('does not flag an equal or older release', () => {
    assert.equal(isUpdateAvailable('1.2.3', '1.2.3'), false);
    assert.equal(isUpdateAvailable('1.2.3', '1.2.2'), false);
  });

  await t.test('an unstripped leading "v" fails to parse as a number, not as newer', () => {
    // The job always strips "v" from the GitHub tag before storing latestVersion;
    // this just documents what happens if it didn't.
    assert.equal(isUpdateAvailable('1.0.0', 'v1.0.1'), false);
  });

  await t.test('a running version with a leading "v" is still a release', () => {
    assert.equal(isUpdateAvailable('v1.4.2', '1.5.0'), true);
    assert.equal(isUpdateAvailable('v1.4.2', '1.4.2'), false);
  });

  await t.test('never flags an update for a build that is not a release', () => {
    const sha = '1a2b3c4d5e'.repeat(4);
    // A sha on its own can start with a digit, and still isn't a version.
    for (const build of ['dev', `dev-${sha}`, `scratch-${sha}`, `edge-${sha}`, 'arm64-smoke', '1.4.2-rc.1', '1.4.2+edge', sha, '']) {
      assert.equal(isUpdateAvailable(build, '99.0.0'), false, build);
    }
  });

  await t.test('has nothing to compare when no release has been fetched yet', () => {
    assert.equal(isUpdateAvailable('1.0.0', undefined), false);
  });
});
