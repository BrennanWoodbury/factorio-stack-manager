import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workflow = fs.readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8');
const ci = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
const governance = fs.readFileSync(path.join(root, '.github/workflows/governance.yml'), 'utf8');

test('the release coordinator is main-merge driven, serialized, and manually reconcilable', () => {
  assert.match(workflow, /push:\s*\n\s*branches: \[main\]/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /group: main-release-coordinator/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.doesNotMatch(workflow, /release\/v/);
});

test('validation finishes before the first tag or publication mutation', () => {
  const policy = workflow.indexOf('name: Recalculate version policy');
  const approval = workflow.indexOf('name: Require approval or authorized merge bypass');
  const backend = workflow.indexOf('name: Backend regression tests');
  const frontend = workflow.indexOf('name: Frontend regression tests');
  const template = workflow.indexOf('name: Validate Unraid template');
  const tag = workflow.indexOf('name: Create the calculated annotated tag if needed');
  const docker = workflow.indexOf('name: Publish Docker aliases');
  const release = workflow.indexOf('name: Create generated GitHub release notes if needed');
  assert.ok(policy < approval && approval < backend && backend < frontend && frontend < template && template < tag);
  assert.ok(tag < docker && docker < release);
});

test('release approval permits only an authenticated CODEOWNER or admin merge bypass', () => {
  assert.match(workflow, /github\.rest\.pulls\.get/);
  assert.match(workflow, /core\.setOutput\('merged_by', pull\?\.merged_by\?\.login \|\| ''\)/);
  assert.match(workflow, /getCollaboratorPermissionLevel/);
  assert.match(workflow, /authorizedReleaseBypass/);
  assert.match(workflow, /current non-author maintainer approval or a merge by a CODEOWNER\/repository admin/);
});

test('non-release and invalid-policy paths precede every artifact action', () => {
  assert.match(workflow, /if: steps\.policy\.outputs\.release == 'false'/);
  assert.match(workflow, /if: steps\.policy\.outcome == 'failure'/);
  assert.ok(workflow.indexOf('name: Report invalid main state') < workflow.indexOf('name: Create the calculated annotated tag if needed'));
});

test('stale reconciliation publishes only the immutable version alias', () => {
  assert.match(workflow, /stale_reconciliation == 'true'[\s\S]*?tags: type=raw,value=\$\{\{ steps\.policy\.outputs\.version \}\}/);
  assert.match(workflow, /stale_reconciliation != 'true'[\s\S]*?type=raw,value=latest/);
});

test('the named PR checks cover version, regression, template, impact, and governance policy', () => {
  for (const name of ['Version policy', 'Backend — typecheck & tests', 'Frontend — typecheck, tests & build', 'Unraid template — validate', 'User-facing impact']) {
    assert.ok(ci.includes(`name: ${name}`), name);
  }
  assert.match(governance, /name: Current maintainer approval/);
});

test('deployment links follow successful publication of latest and identify the released commit', () => {
  const report = workflow.indexOf('name: Record distribution deployments');
  assert.ok(report > workflow.indexOf('name: Create generated GitHub release notes if needed'));
  const step = workflow.slice(report);
  assert.match(step, /if: steps\.meta\.outcome == 'success'/);
  assert.ok(step.includes('needs.validate.outputs.commit_sha'));
  assert.ok(step.includes('https://hub.docker.com/r/'));
  assert.ok(step.includes('https://ca.unraid.net/apps/factorio-stack-manager-1hsrhtm1yyirfi'));
});

test('preview PRs run CI and only tested pushes export a credential-free image artifact', () => {
  for (const event of ['push', 'pull_request']) {
    assert.ok(ci.includes(event + ':\n    branches: [main, development, scratch-pad]'));
  }
  const [edge, preview] = ci.slice(ci.indexOf('\n  image:')).split('\n  preview-image:');
  assert.match(edge, /github\.ref == 'refs\/heads\/main'/);
  assert.ok(preview.includes("github.event_name == 'push' && (github.ref_name == 'development' || github.ref_name == 'scratch-pad')"));
  assert.match(preview, /needs: \[governance-tests, backend, frontend, template\]/);
  assert.ok(preview.includes("CHANNEL: ${{ github.ref_name == 'development' && 'dev' || 'scratch' }}"));
  assert.ok(preview.includes('APP_VERSION=${{ env.CHANNEL }}-${{ github.sha }}'));
  assert.ok(preview.includes('name: Build preview artifact'));
  assert.ok(preview.includes('type=oci,dest=${{ runner.temp }}/image.tar'));
  assert.ok(preview.includes('name: preview-image-${{ github.run_id }}-${{ github.run_attempt }}'));
  assert.match(preview, /retention-days: 7/);
  assert.match(preview, /compression-level: 0/);
  assert.doesNotMatch(preview, /secrets\.|docker\/login-action|environment:|push: true|push=true|:latest|:edge/);
  assert.match(edge, /environment: dockerhub-publish/);
  assert.doesNotMatch(edge, /secrets\.DOCKERHUB_/);
});

test('development approval uses its own status for both pending and final decisions', () => {
  assert.ok(governance.includes("STATUS_CONTEXT: ${{ github.event.pull_request.base.ref == 'development' && 'governance/development-maintainer-approval' || 'governance/maintainer-approval' }}"));
  assert.equal(governance.match(/context: process\.env\.STATUS_CONTEXT/g)?.length, 2);
  assert.ok(governance.includes("github.event.pull_request.base.ref == 'main' || github.event.pull_request.base.ref == 'development'"));
  assert.match(governance, /pull_request_target:\s+branches: \[main, development\]\s+types: \[[^\]]*edited/);
  assert.ok(governance.includes('ref: ${{ github.event.pull_request.base.sha }}'));
});
