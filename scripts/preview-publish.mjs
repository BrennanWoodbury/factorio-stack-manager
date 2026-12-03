import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ciPath = '.github/workflows/ci.yml';
const producer = 'Build preview artifact';
const requiredJobs = [
  'Governance policy — tests', 'Backend — typecheck & tests', 'Frontend — typecheck, tests & build',
  'Unraid template — validate', producer,
];
const channels = new Map([['scratch-pad', 'scratch'], ['development', 'dev']]);
const shaPattern = /^[0-9a-f]{40}$/;
const digestPattern = /^sha256:[0-9a-f]{64}$/;
const maxArtifactBytes = 2 * 1024**3; // Same limit as validate-preview-archive.py.
const positiveId = value => Number.isSafeInteger(value) && value > 0;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function successfulJob(name, jobs, run) {
  // An upstream retry can reuse successful prerequisites. Consider only the latest
  // execution of each prerequisite at or before the triggering attempt.
  const applicable = jobs.filter(job => job.name === name && positiveId(job.run_attempt) && job.run_attempt <= run.run_attempt);
  const attempt = Math.max(...applicable.map(job => job.run_attempt));
  const matches = applicable.filter(job => job.run_attempt === attempt);
  const [job] = matches;
  check(matches.length === 1 && job.run_id === run.id && job.head_sha === run.head_sha &&
    job.status === 'completed' && job.conclusion === 'success', `Missing or unsuccessful CI job: ${name}`);
  check(name !== producer || attempt === run.run_attempt, 'Preview producer must succeed in the triggering attempt');
  return job;
}

export function selectPreview({ repository, event, workflow, run, jobs, artifacts }) {
  check(positiveId(workflow.id) && workflow.path === ciPath, 'Unexpected registered workflow');
  const channel = channels.get(run.head_branch);
  check(channel && shaPattern.test(run.head_sha) && positiveId(run.id) && positiveId(run.run_attempt), 'Invalid preview run identity');
  for (const record of [event, run]) {
    check(record.event === 'push' && record.status === 'completed' && record.conclusion === 'success' &&
      record.id === run.id && record.run_attempt === run.run_attempt && record.head_sha === run.head_sha &&
      record.head_branch === run.head_branch && record.path === ciPath && record.workflow_id === workflow.id,
    'Expected a successful push from the registered CI workflow and triggering run attempt');
    for (const origin of [record.repository, record.head_repository]) {
      check(origin?.full_name === repository && positiveId(origin.id) && origin.id === run.repository.id,
        'Unexpected workflow run repository');
    }
  }
  const required = requiredJobs.map(name => successfulJob(name, jobs, run));
  const build = required.find(job => job.name === producer);
  const name = `preview-image-${run.id}-${run.run_attempt}`;
  const matches = artifacts.filter(artifact => artifact.name === name);
  check(matches.length === 1, `Expected exactly one ${name} artifact`);
  const [artifact] = matches;
  const origin = artifact.workflow_run;
  const created = Date.parse(artifact.created_at);
  check(positiveId(artifact.id) && positiveId(artifact.size_in_bytes) && artifact.size_in_bytes <= maxArtifactBytes &&
    artifact.expired === false && digestPattern.test(artifact.digest) &&
    origin?.id === run.id && origin.head_sha === run.head_sha && origin.head_branch === run.head_branch &&
    origin.repository_id === run.repository.id && origin.head_repository_id === run.head_repository.id &&
    Date.parse(build.started_at) <= created && created <= Date.parse(build.completed_at),
  'Invalid, expired or unrelated preview artifact');
  return { channel, branch: run.head_branch, sha: run.head_sha, artifactId: artifact.id, artifactDigest: artifact.digest };
}

export function promote({ sha, digest, readTip, upload, currentDigest, tag }) {
  check(shaPattern.test(sha) && digestPattern.test(digest), 'Invalid preview revision or manifest digest');
  function stillCurrent() {
    const tip = readTip();
    check(shaPattern.test(tip), 'Invalid live branch tip');
    return tip === sha;
  }
  if (!stillCurrent()) return 'stale';
  upload();
  const published = currentDigest();
  if (!stillCurrent()) return 'stale';
  if (published === digest) return 'already published';
  tag();
  return 'published';
}

function gh(endpoint, ...flags) {
  return JSON.parse(execFileSync('gh', ['api', endpoint, ...flags], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
}

function select() {
  const { workflow_run: event } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  check(positiveId(event.id) && positiveId(event.run_attempt), 'Invalid triggering workflow run');
  const repository = process.env.GITHUB_REPOSITORY;
  const actions = `repos/${repository}/actions`;
  const base = `${actions}/runs/${event.id}`;
  const workflow = gh(`${actions}/workflows/ci.yml`);
  const run = gh(`${base}/attempts/${event.run_attempt}`);
  const jobs = gh(`${base}/jobs?filter=all&per_page=100`, '--paginate', '--slurp').flatMap(page => page.jobs);
  const name = `preview-image-${event.id}-${event.run_attempt}`;
  const artifacts = gh(`${base}/artifacts?name=${name}&per_page=100`, '--paginate', '--slurp').flatMap(page => page.artifacts);
  const selected = selectPreview({ repository, event, run, workflow, jobs, artifacts });
  for (const [key, value] of Object.entries(selected)) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
  console.log(`Selected CI run ${run.id}, attempt ${run.run_attempt}, ${selected.sha} for :${selected.channel}`);
}

export function digestFromInspection({ status, stdout, stderr, error }) {
  if (error) throw error;
  if (status === 0) return `sha256:${createHash('sha256').update(stdout).digest('hex')}`;
  // A new channel has no manifest. Skopeo versions differ in their exit status
  // and may wrap the registry error in a quoted log message.
  const message = String(stderr).trim();
  if ((status === 1 || status === 2) && /: (?:manifest unknown|name unknown)(?:: [^\n]+)?"?$/i.test(message)) return null;
  throw new Error(`Unable to inspect current preview tag: ${message}`);
}

function publish() {
  const { BRANCH, REVISION, DIGEST, IMAGE, PREVIEW_DIR, GITHUB_REPOSITORY } = process.env;
  const channel = channels.get(BRANCH);
  check(channel, 'Unexpected preview branch');
  // Qualify the registry here so a configuration error cannot redirect Hub credentials.
  check(/^[a-z0-9]+(?:[._-][a-z0-9]+)*\/[a-z0-9]+(?:[._-]+[a-z0-9]+)*$/.test(IMAGE), 'Expected a Docker Hub namespace/repository');
  const repository = `docker://docker.io/${IMAGE}`;
  const immutable = `${repository}@${DIGEST}`;
  const rolling = `${repository}:${channel}`;
  const copy = (...args) => execFileSync('skopeo', ['copy', '--preserve-digests', ...args], { stdio: 'inherit' });
  const result = promote({
    sha: REVISION, digest: DIGEST,
    readTip() {
      const ref = gh(`repos/${GITHUB_REPOSITORY}/git/ref/heads/${BRANCH}`);
      check(ref.ref === `refs/heads/${BRANCH}` && ref.object?.type === 'commit', 'Unexpected branch tip response');
      return ref.object.sha;
    },
    upload() { copy('--all', `oci-archive:${join(PREVIEW_DIR, 'image.tar')}`, immutable); },
    currentDigest() {
      return digestFromInspection(spawnSync('skopeo', ['inspect', '--raw', rolling], { maxBuffer: 4 * 1024**2 }));
    },
    // All child manifests already exist. Assign only the validated root manifest.
    tag() { copy('--multi-arch=index-only', immutable, rolling); },
  });
  console.log(`CI run ${process.env.RUN_ID}, attempt ${process.env.RUN_ATTEMPT}, ${REVISION}: ${IMAGE}:${channel} ${result} (${DIGEST})`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv[2] === 'select') select();
  else if (process.argv[2] === 'publish') publish();
  else throw new Error('Expected select or publish');
}
