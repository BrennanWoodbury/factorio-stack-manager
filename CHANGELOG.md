# Changelog

See [GitHub Releases](https://github.com/BrennanWoodbury/factorio-stack-manager/releases)
for the full changelog, including the latest release. Selected release highlights appear below.

Versioning is [semantic](https://semver.org/): the **major** covers anything a user has
to act on — a renamed environment variable, a changed data-dir layout, a template field
they must re-enter, or a migration that can't be undone. Those get a documented upgrade
path in the release notes and are never shipped in a minor or patch.

## [2.1.0] - 2026-12-02

### Added

- **History** shows which autosaves belong to each run. Restoring #10 after #14
  starts a new run, and the next autosave is #15. You can retain selected autosaves
  during a restore and release them later from History.
- **Save before restore** lets you capture a running world under a name you choose
  before switching worlds. Each capture stays in the Save library until you delete it.

### Changed

- The **Save library** brings manual saves, uploaded saves, and scheduled backups
  together. **Back up now** creates a named manual save. Only scheduled backups
  rotate out of the library automatically.
- **Restore** replaces **Load next**. Restoring starts a stopped server or restarts
  a running one with the chosen save.

## [2.0.15] - 2026-11-29

### Fixed

- History keeps recording autosaves for healthy servers while other servers recover
  interrupted restores. The manager can serve requests between servers during a large autosave scan.

- **Load from save** reads the header of the world as last saved (`level.dat0`)
  instead of the map-creation snapshot (`level-init.dat`), so mods added or removed
  after the map was created, and the current Factorio version, are no longer reported
  wrong.

## [1.0.1] - 2026-07-25

### Release process

- Reviewed runtime changes now produce patch releases on merge, additive migrations
  produce minor releases, and manual one-step MAJOR changes produce major releases.
  Documentation, tests, CI, and maintainer tooling alone produce no release.

## [1.0.0] - 2026-07-24

First tagged release. Everything before this shipped continuously from `main`; from
here on, `latest` only moves when a version is tagged.

### Added

- Create-server wizard with drafts that survive a restart, a pre-flight **Test &
  Create** boot probe, and three sources: generate a map, import an exchange string,
  or load an existing save.
- **Load from save** reads the save's own header, so the exact Factorio version and
  mod list (pinned to the versions the world was built with) are known before any
  container starts.
- Live container log viewer and RCON console, saves, scheduled and manual backups,
  mods, shared modpacks, map-gen templates, whitelists and admin lists.
- Map generation with per-planet previews for Space Age.
- Optional per-subdomain routing via Cloudflare DNS SRV records with a DDNS job.
- Unraid support: single container, Community Applications template, and automatic
  Docker network and host-path setup.
- The running version is shown on the dashboard and returned by
  `GET /api/system/status`.
- Unraid support reports use a structured GitHub issue form and an `unraid` label,
  keeping installation help and application development in one repository.

### Changed

- Bundled expansion mods and game-mode enablement are derived from the Factorio
  image's own dependency graph rather than a hardcoded list, so Factorio 2.1's
  `recycler` is handled without a code change and impossible mode/version
  combinations are refused with an explanation.

### Release process

- Versions come from `.version` (the human-controlled MAJOR.MINOR line) plus the
  existing git tags (the derived patch), and a CI impact check refuses a change that
  moves a user-facing surface without a matching version bump.
- Release files are prepared on a branch and reviewed through the normal pull-request
  protections before the merged `main` commit is tagged; releases need no admin bypass.
- Changes to the curated `DOCKERHUB.md` on `main` automatically update the Docker Hub overview.

### Safety

- The database is snapshotted to `db-backups/` before any migration runs.
- Migrations declare whether an older build can still read the database afterwards, so
  rolling back across the additive ones — nearly all of them — just works. The manager
  refuses to start only when a release made a genuinely one-way change.

[2.1.0]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.1.0
[2.0.15]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.15
[1.0.1]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.0.1
[1.0.0]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.0.0
