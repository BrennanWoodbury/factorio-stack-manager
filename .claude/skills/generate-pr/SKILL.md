---
name: generate-pr
description: Compose and open a pull request for the current branch, filling in this repo's PR template from the actual diff and commit range instead of a generic summary. Opens as a draft and shows you the body before submitting.
---

Use this skill when the user asks to open, create, or generate a PR for the current
branch. It produces a PR body grounded in the real diff — never invent verification
steps, upgrade instructions, or checklist ticks that the diff doesn't support.

## Steps

1. **Preflight**
   - Get the current branch (`git branch --show-current`). Refuse if it's `main` or
     `master` — there's nothing to open a PR from.
   - Run `git status`. If there are uncommitted changes, stop and ask the user whether
     to commit them first — don't fold them into the PR silently.
   - Run `gh pr list --head <branch> --state open`. If a PR already exists for this
     branch, stop and tell the user instead of creating a duplicate — ask if they want
     the existing PR updated instead.

2. **Gather the full changeset**
   - Determine the base branch — default to `main`.
   - `git log main..HEAD --oneline` for every commit in range, not just the latest one.
   - `git diff main...HEAD` for the full diff. Read all of it before drafting the body;
     don't draft from the log alone.

3. **Fill in `.github/pull_request_template.md`** section by section, grounded in what
   you actually read in step 2:
   - **What changed** — every PR that produces a major, minor, or patch release
     must include release notes here, including simple changes and no-ops. If
     operators will see no difference, say so and identify what changed internally.
     The operator decides how much detail to include. Write the PR title as a
     release-note summary. GitHub publishes the title and links to the full PR.
     PRs that produce no release (e.g. docs-only or tests-only changes) are exempt.
     Keep dated headings in `CHANGELOG.md` for published tags.
     Lead with the user/developer-visible outcome when there is one. Describe any
     action operators must take to upgrade or roll back, including changes to
     environment variables, Unraid Config targets, data paths, or port defaults.
     Omit the release class and predicted version from the PR body. CI checks the
     release policy and the release workflow calculates the version after merge.
   - **Why do? / What do?** — the problem/constraint and the approach taken, from the
     actual commits.
   - **Database** — check whether `backend/src/db/migrations.ts` changed. If so, find
     the new migration entry and read its `backwardCompatible` field to check the
     right box. If no migration file changed, check "No migration."
   - **Verification** — list only commands you actually ran this session (e.g. test
     suites) under Automated, and concrete manual scenarios under Manual. Leave a note
     rather than fabricating either.
   - **Readiness checklist** — check each box only if the diff supports it:
     - Tests cover the changed behavior — verify test files actually changed alongside
       the behavior, don't assume.
     - `.version` unchanged, or MAJOR bumped exactly once for a breaking change. Flag a missing
       required MAJOR bump and leave this item unchecked.
     - Website — list the pages and screenshots on factorio-stack-manager.com that this
       change makes out of date (AGENTS.md, "A change to FSM updates the website too"). N/A if none.
     - Unraid template / `DOCKERHUB.md` — only if a documented contract changed.
     - Upgrade steps — verify that manual upgrade or rollback steps from **What changed**
       are written for the website's upgrade page. Mark the checklist item N/A if neither
       requires action.
     Leave unaddressed items unchecked with a short inline note explaining why, instead
     of ticking them to look complete.

4. **Authorship** — never add a `Co-Authored-By: Claude` trailer or mention Claude
   generating the work, in either the commit history or the PR body. The PR should
   read as the user's own.

5. **Get sign-off on the preview** — follow the human sign-off rule in
   [AGENTS.md](../../../AGENTS.md#human-sign-off-before-opening-a-pr). Show the exact
   title and full body, ask for approval, and end your turn here. Continue to step 6
   only when the user's next reply approves the preview. If they request edits,
   repeat this step with the revised text.

6. **Push and create**
   - If the branch isn't pushed or is behind its remote, push it (`-u` if it has no
     upstream yet).
   - `gh pr create --draft --title "<title>" --body "$(cat <<'EOF' ... EOF)"` using the
     confirmed body, so formatting survives intact.
   - Opens as **draft** by default — only skip `--draft` if the user explicitly asks
     for it to be ready for review immediately.

7. **Report back** — return the PR URL, and call out any readiness-checklist items you
   left unchecked so the user can address them before marking it ready for review.
