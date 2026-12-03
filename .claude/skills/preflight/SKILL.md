---
name: preflight
description: Run this repo's full CI-equivalent check suite locally against the current branch, before opening or updating a PR. Reports pass/fail per check and flags release-policy violations, so a round-trip through CI isn't the first time a problem surfaces.
---

Use this skill when the user asks to check whether the current branch is ready for a
PR, will pass CI, or just wants a preflight/sanity check before pushing. Run every
check below in order; don't stop at the first failure — collect all results and
report them together, since a reviewer benefits from seeing everything that's wrong
at once rather than one failure per round-trip.

## Steps

1. **Governance and release-policy unit tests**
   - `node --test scripts/*.test.mjs` from the repo root.
   - `python3 -B -m unittest discover -s scripts -p 'test_preview_archive.py'` checks the OCI archive handoff.
   - These cover `version-policy.mjs`'s and `governance-check.mjs`'s own logic — if
     these fail, the version-policy result in step 5 can't be trusted either.

2. **Unraid template and Docker Hub overview validation**
   - `node scripts/validate-template.mjs`
   - `node scripts/validate-dockerhub-readme.mjs`
   - Cheap and side-effect-free; run them even if `templates/*.xml`, `ca_profile.xml`,
     or `DOCKERHUB.md` didn't change in this branch, since a change elsewhere (e.g. the
     repo/template path constants) can silently break what these check.

3. **Backend**
   - `cd backend && npm ci && npm run typecheck && npm test`

4. **Frontend**
   - `cd frontend && npm ci && npm run typecheck && npm test && npm run build`
   - The build is part of CI too (`frontend` job) — a typecheck pass alone isn't
     sufficient signal.

5. **Version-policy check**
   - Fetch the base ref and all release tags before running the check, as CI does:
     `git fetch --force --tags origin main:refs/remotes/origin/main`.
     For another base branch, substitute its name on both sides of the refspec and
     in the command below. If the fetch fails, report the failure.
   - `node scripts/version-policy.mjs --base origin/main`
   - Report pass/fail and quote any violations verbatim. Leave the release class and
     predicted version out of the PR body. Another merge can change the eventual tag.
   - **"MAJOR decreased" can be a false alarm from staleness, not a real problem.** If
     the branch was created before a MAJOR bump landed on the base branch, this check
     compares the branch's old `.version` against the base's new one and reports a
     decrease — but a real merge takes the base branch's `.version`, not the branch's,
     so nothing actually regresses. Confirm by checking whether `.version` differs
     between the branch and the base at all: if the branch never touched `.version`,
     rebasing (or just merging normally) resolves it with no edit needed. Only treat
     it as real if the branch itself intentionally changed `.version`.

6. **Report back** — list the result of each check and include the actual error
   output for failures, including any version-policy violations.
