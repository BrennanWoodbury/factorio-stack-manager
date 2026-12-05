import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const release = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
const overview = readFileSync(new URL('../.github/workflows/dockerhub-description.yml', import.meta.url), 'utf8');
const [preflight, coordinator] = release.split('\n  coordinate:');

test('only main can enter the privileged release and overview jobs', () => {
  assert.match(preflight, /permissions:\n  contents: read/);
  assert.doesNotMatch(preflight, /: write|environment:|secrets\./);
  assert.match(preflight, /\n  validate:\n[\s\S]*?if: github\.ref == 'refs\/heads\/main'/);
  assert.match(preflight, /ref: \$\{\{ github\.sha \}\}/);
  assert.doesNotMatch(preflight, /ref: \$\{\{ inputs\./);
  assert.match(preflight, /commit_sha: \$\{\{ steps\.commit\.outputs\.commit_sha \}\}/);
  assert.match(coordinator, /needs: validate/);
  assert.match(coordinator, /ref: \$\{\{ needs\.validate\.outputs\.commit_sha \}\}/);
  assert.doesNotMatch(coordinator, /inputs\.commit_sha|payload\.inputs/);
  // The login action is the only release step that receives registry credentials.
  for (const name of ['PUBLISH_DOCKERHUB_USERNAME', 'PUBLISH_DOCKERHUB_TOKEN']) {
    assert.equal(coordinator.split('${{ secrets.' + name + ' }}').length - 1, 1);
  }
  assert.match(overview, /if: github\.ref == 'refs\/heads\/main'/);
  for (const job of [coordinator, overview]) {
    assert.match(job, /environment: dockerhub-publish/);
    assert.doesNotMatch(job, /secrets\.DOCKERHUB_/);
    assert.match(job, /secrets\.PUBLISH_DOCKERHUB_USERNAME/);
    assert.match(job, /secrets\.PUBLISH_DOCKERHUB_TOKEN/);
  }
});

test('release preflight accepts only full commit SHAs on the first-parent history of main', t => {
  const validator = preflight.match(/- id: commit\n[\s\S]*?run: \|\n((?: {10}[^\n]*\n?)+)/)?.[1];
  assert.ok(validator, 'missing read-only commit validation step');
  const cwd = mkdtempSync(path.join(tmpdir(), 'release-preflight-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Release test');
  git('config', 'user.email', 'release@example.org');
  git('commit', '-q', '--allow-empty', '-m', 'Historical main release');
  const historical = git('rev-parse', 'HEAD');
  git('switch', '-q', '-c', 'feature');
  git('commit', '-q', '--allow-empty', '-m', 'PR head');
  const feature = git('rev-parse', 'HEAD');
  git('switch', '-q', 'main');
  git('merge', '-q', '--no-ff', 'feature', '-m', 'Merge feature');
  const tip = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', tip);
  git('tag', '-a', 'v1.0.0', '-m', 'Tag object', tip);
  const output = path.join(cwd, 'output');
  for (const [sha, valid] of [
    [historical, true], [tip, true], [feature, false], [tip.slice(0, 7), false],
    ['refs/heads/main', false], ['HEAD^', false], [git('rev-parse', 'v1.0.0'), false],
    ['0'.repeat(40), false], [`${tip}\n`, false],
  ]) {
    writeFileSync(output, '');
    const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', validator], {
      cwd, env: { ...process.env, REQUESTED_SHA: sha, GITHUB_OUTPUT: output }, encoding: 'utf8',
    });
    assert.equal(result.status === 0, valid, `${JSON.stringify(sha)}: ${result.stderr}`);
    assert.equal(readFileSync(output, 'utf8'), valid ? `commit_sha=${sha}\n` : '');
  }
});
