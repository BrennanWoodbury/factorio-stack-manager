## What changed

<!-- Every PR that produces a major, minor, or patch release needs release notes here.
If it has no user-visible effect, say so and describe what changed. Use as much
detail as the change warrants. GitHub publishes the PR title in the release notes
and links back here. PRs that produce no release are exempt.
Lead with the user/developer outcome. Link an issue if one exists.
Describe any action operators need to take when upgrading or rolling back. -->

## Why do?

<!-- Why is this change needed? Describe the problem, constraint, or opportunity. -->

## What do?

<!-- What does this change do to address it? Call out the approach and important boundaries. -->

## Database

<!-- Check one. For a new migration, name it and confirm its declared
backwardCompatible value. -->

- [ ] No migration
- [ ] Additive/backward-readable migration (`backwardCompatible: true`)
- [ ] One-way migration (`backwardCompatible: false`)

## Verification

<!-- List automated commands and focused manual scenarios. Include negative tests
when changing validation, compatibility, or version-policy behavior. -->

- Automated:
- Manual:

## Readiness

- [ ] Tests cover the changed behavior, or the reason they do not is explained above
- [ ] `.version` is unchanged, or MAJOR is increased exactly once for a breaking change
- [ ] The [website](https://factorio-stack-manager.com) pages and screenshots this changes are listed here, or marked N/A:
- [ ] The Unraid template and `DOCKERHUB.md` are updated where their documented contract changed
- [ ] Manual upgrade or rollback steps are described above and ready for the website's upgrade page, or marked N/A
