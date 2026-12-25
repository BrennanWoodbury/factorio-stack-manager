#!/usr/bin/env node

// Prints a release's notes: GitHub's generated ones, without the pull requests that only move
// changes from one branch to the next.
//
//   GITHUB_REPOSITORY=owner/repo node scripts/release-notes.mjs v2.6.0 v2.5.0
//
// Uses the gh command, and changes nothing.

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** The branches changes pass through on their way to main. */
const PASSING_BRANCHES = new Set(['scratch-pad', 'development']);

// "* Title by @someone in https://github.com/owner/repo/pull/12". A line under "New Contributors"
// has no "by @", so it never matches.
const PULL_LINE = /^\* .* by @\S+ in https:\/\/\S+\/pull\/(\d+)$/;

/** Whether a pull request only passes changes along. A fork's branch can have the same name, but has its own changes. */
export const passesAlong = (pull) => !pull.isCrossRepository && PASSING_BRANCHES.has(pull.headRefName);

/** The numbers of the pull requests listed in generated notes. */
export const listedPulls = (notes) => notes.split(/\r?\n/).flatMap((line) => PULL_LINE.exec(line)?.[1] ?? []).map(Number);

/** The notes without these pull requests, or unchanged if that would leave none. */
export function withoutPulls(notes, numbers) {
  const drop = new Set(numbers);
  if (listedPulls(notes).every((n) => drop.has(n))) return notes;
  return notes.split('\n').filter((line) => !drop.has(Number(PULL_LINE.exec(line.trimEnd())?.[1]))).join('\n');
}

const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' });

function main([tag, previousTag]) {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!tag || !repo) throw new Error('usage: GITHUB_REPOSITORY=owner/repo release-notes.mjs <tag> [previous tag]');
  const { body } = JSON.parse(gh(
    'api', `repos/${repo}/releases/generate-notes`, '-f', `tag_name=${tag}`,
    ...(previousTag ? ['-f', `previous_tag_name=${previousTag}`] : []),
  ));
  const passing = listedPulls(body).filter((n) =>
    passesAlong(JSON.parse(gh('pr', 'view', String(n), '--repo', repo, '--json', 'headRefName,isCrossRepository'))));
  process.stdout.write(withoutPulls(body, passing));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
