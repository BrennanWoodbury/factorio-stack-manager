import assert from 'node:assert/strict';
import test from 'node:test';
import * as publisher from './preview-publish.mjs';

const sha = '4ff37983723e5cc14ae06399be40faf407d9db45';
const next = '1'.repeat(40);
const zipDigest = `sha256:${'a'.repeat(64)}`;
const manifestDigest = `sha256:${'b'.repeat(64)}`;
const repo = { id: 1306316160, full_name: 'BrennanWoodbury/factorio-stack-manager' };
const workflow = { id: 319220930, path: '.github/workflows/ci.yml' };
const run = {
  id: 47224537474, run_attempt: 2, event: 'push', status: 'completed', conclusion: 'success',
  repository: repo, head_repository: repo, head_branch: 'scratch-pad', head_sha: sha,
  workflow_id: workflow.id, path: workflow.path,
};
const jobNames = [
  'Governance policy — tests', 'Backend — typecheck & tests', 'Frontend — typecheck, tests & build',
  'Unraid template — validate', 'Build preview artifact',
];

function inputs(branch = 'scratch-pad') {
  const record = structuredClone({ ...run, head_branch: branch });
  return {
    repository: repo.full_name, event: structuredClone(record), run: record, workflow: { ...workflow },
    jobs: jobNames.map(name => ({
      name, run_id: run.id, run_attempt: 2, head_sha: sha, status: 'completed', conclusion: 'success',
      started_at: '2026-12-03T23:10:00Z', completed_at: '2026-12-03T23:11:00Z',
    })),
    artifacts: [{ id: 15784236478, name: 'preview-image-47224537474-2', expired: false, size_in_bytes: 12345678,
      digest: zipDigest, created_at: '2026-12-03T23:10:50Z', workflow_run: {
        id: run.id, repository_id: repo.id, head_repository_id: repo.id, head_branch: branch, head_sha: sha,
      } }],
  };
}

for (const [branch, channel] of [['scratch-pad', 'scratch'], ['development', 'dev']]) {
  test(`the current ${branch} build selects only ${channel} and its own artifact`, () => {
    const data = inputs(branch);
    // A partial rerun may reuse a successful prerequisite from a previous attempt.
    data.jobs[0].run_attempt = 1;
    data.artifacts.unshift({ name: 'preview-image-47224537474-1' });
    assert.deepEqual(publisher.selectPreview(data), { channel, branch, sha, artifactId: 15784236478, artifactDigest: zipDigest });
  });
}

for (const [name, change] of Object.entries({
  'other branch': data => { data.event.head_branch = data.run.head_branch = 'main'; },
  'same-repo PR': data => { data.event.event = data.run.event = 'pull_request'; },
  'foreign repo': data => { data.run.repository = { ...repo, full_name: 'other/repo' }; },
  'foreign head': data => { data.run.head_repository = { ...repo, id: 31 }; },
  'workflow ID': data => { data.run.workflow_id = 42; },
  'workflow path': data => { data.event.path = data.run.path = '.github/workflows/copy.yml'; },
  'unexpected workflow registration': data => { data.workflow.path = '.github/workflows/else.yml'; },
  'wrong run': data => { data.run.id++; },
  'mismatched attempt': data => { data.run.run_attempt++; },
  'wrong revision': data => { data.event.head_sha = next; },
  'non-SHA head': data => { data.event.head_sha = data.run.head_sha = 'scratch-pad'; },
  'failed run': data => { data.run.conclusion = 'failure'; },
  'cancelled event': data => { data.event.conclusion = 'cancelled'; },
  'failed producer': data => { data.jobs.at(-1).conclusion = 'failure'; },
  'incomplete producer': data => { data.jobs.at(-1).status = 'in_progress'; },
  'previous producer': data => { data.jobs.at(-1).run_attempt = 1; },
  'missing test': data => { data.jobs.splice(0, 1); },
  'skipped test': data => { data.jobs[0].conclusion = 'skipped'; },
  'previously successful test failed on rerun': data => { data.jobs.push({ ...data.jobs[0], conclusion: 'failure' }); data.jobs[0].run_attempt = 1; },
  'future attempt success': data => { data.jobs[0].run_attempt = 3; },
  'job wrong SHA': data => { data.jobs[0].head_sha = next; },
  'job wrong run': data => { data.jobs[0].run_id++; },
  'ambiguous jobs': data => { data.jobs.push({ ...data.jobs[0] }); },
  'wrong attempt artifact': data => { data.artifacts[0].name = 'preview-image-47224537474-1'; },
  'missing artifact': data => { data.artifacts = []; },
  'duplicate artifact': data => { data.artifacts.push(data.artifacts[0]); },
  'oversized artifact': data => { data.artifacts[0].size_in_bytes = 2 * 1024**3 + 1; },
  'unknown artifact size': data => { delete data.artifacts[0].size_in_bytes; },
  'expired artifact': data => { data.artifacts[0].expired = true; },
  'artifact predates producer': data => { data.artifacts[0].created_at = '2026-12-02T18:00:00Z'; },
  'artifact wrong revision': data => { data.artifacts[0].workflow_run.head_sha = next; },
  'artifact from another run': data => { data.artifacts[0].workflow_run.id++; },
  'artifact lacks GitHub digest': data => { delete data.artifacts[0].digest; },
})) {
  test(`refuses ${name}`, () => {
    const data = inputs();
    change(data);
    assert.throws(() => publisher.selectPreview(data), /preview|workflow|artifact|job|run/i);
  });
}

function publication(tips, currentDigest) {
  const calls = [];
  return { calls, options: {
    sha, digest: manifestDigest,
    readTip() { calls.push('tip'); const tip = tips.shift(); if (tip instanceof Error) throw tip; return tip; },
    upload() { calls.push('upload'); },
    currentDigest() { calls.push('inspect'); return currentDigest; },
    tag() { calls.push('tag'); },
  } };
}

for (const [name, tips, current, outcome, calls] of [
  ['stale before upload', [next], null, 'stale', ['tip']],
  ['stale after upload', [sha, next], null, 'stale', ['tip', 'upload', 'inspect', 'tip']],
  ['first promotion', [sha, sha], null, 'published', ['tip', 'upload', 'inspect', 'tip', 'tag']],
  ['idempotent retry', [sha, sha], manifestDigest, 'already published', ['tip', 'upload', 'inspect', 'tip']],
]) {
  test(name, () => {
    const publicationRun = publication(tips, current);
    assert.equal(publisher.promote(publicationRun.options), outcome);
    assert.deepEqual(publicationRun.calls, calls);
  });
}

for (const badTip of [new Error('API unavailable'), '', 'short']) {
  test(`tip lookup failure stops the tag write (${String(badTip)})`, () => {
    const p = publication([sha, badTip], null);
    assert.throws(() => publisher.promote(p.options), /API unavailable|tip/);
    assert.ok(!p.calls.includes('tag'));
  });
}

for (const [name, result, expected] of [
  ['existing tag', { status: 0, stdout: Buffer.from('{"schemaVersion":2}') }, 'sha256:bafebd36189ad3688b7b3915ea55d461e0bfcfbdde11e54b0a123999fb6be50f'],
  ['missing manifest', { status: 2, stderr: 'Error: parsing image name "docker://localhost:5000/test/manager:scratch": reading manifest scratch in localhost:5000/test/manager: manifest unknown' }, null],
  ['unknown tag', { status: 1, stderr: 'time="now" level=fatal msg="reading manifest scratch in docker.io/example/app: manifest unknown: manifest unknown"' }, null],
  ['repository with no tags', { status: 1, stderr: 'reading manifest dev in docker.io/example/app: name unknown: repository name not known to registry' }, null],
]) {
  test(`single-tag inspection handles ${name}`, () => assert.equal(publisher.digestFromInspection(result), expected));
}

for (const detail of ['unauthorized: authentication required', 'TLS handshake timeout', 'unexpected status code 503']) {
  test(`single-tag inspection fails closed for ${detail}`, () => {
    assert.throws(() => publisher.digestFromInspection({ status: 1, stderr: detail }), /inspect/);
  });
}
