# Changelog

See [GitHub Releases](https://github.com/BrennanWoodbury/factorio-stack-manager/releases)
for the full changelog, including the latest release. Selected release highlights appear below.

Versioning is [semantic](https://semver.org/): the **major** covers anything a user has
to act on — a renamed environment variable, a changed data-dir layout, a template field
they must re-enter, or a migration that can't be undone. Those get a documented upgrade
path in the release notes and are never shipped in a minor or patch.

## [2.2.3] - 2026-12-02

- Server image updates can now verify a completed shutdown save when Factorio finishes saving
  and disconnects multiplayer before the container records the final `Goodbye` message.

## [2.2.2] - 2026-12-02

- The manager footer links directly to the feedback forms for reporting a problem or
  suggesting an idea. The forms ask for fewer details up front.

## [2.2.1] - 2026-12-02

- Live saves work when Factorio and the manager run as different users. Factorio can now list
  the staging directory used to capture the running world.

## [2.2.0] - 2026-12-02

- Check for and apply Factorio server image updates from the dashboard or server page.
  Applying an update saves the running world and verifies it after the container is replaced.
  Stopped servers stay stopped.
- Each server can check daily in its own time zone. For occupied servers, choose whether to
  wait for players to leave or skip the update until the next day.

## [2.1.4] - 2026-12-02

- The default number of autosave slots increased from 5 to 25. Servers with an explicit slot
  count keep their setting.

## [2.1.3] - 2026-12-02

### Fixed

- History keeps recording autosaves for healthy servers while other servers recover
  interrupted restores. The manager can serve requests between servers during a large autosave scan.

## [2.1.2] - 2026-12-02

- Text links throughout the manager now use the same styling as links in the footer.

## [2.1.1] - 2026-12-02

- The dashboard uses the same info icon as Settings for help with the displayed manager
  version.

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

## [2.0.22] - 2026-12-02

- Documented MUI as the standard for new frontend icons. This release has no user-visible
  change.

## [2.0.21] - 2026-12-02

- Settings fields and server presets now have contextual help, including an explanation of
  non-blocking saving.

## [2.0.20] - 2026-12-01

- Find world generation templates under **Server presets** in Settings, and advanced settings
  under server defaults.

## [2.0.19] - 2026-12-01

- Map generation settings can be collapsed by group. Reset an individual control, a group, or
  all settings to their defaults.

## [2.0.18] - 2026-12-01

- The dashboard reports the manager version built into the running Docker image and explains
  the version in a tooltip.

## [2.0.17] - 2026-11-29

- Use **Test** in Settings to check whether Factorio.com accepts the configured credentials.

## [2.0.16] - 2026-11-29

- Copying a map seed works when you access the manager over plain HTTP on your LAN.

## [2.0.15] - 2026-11-29

### Fixed

- **Load from save** reads the header of the world as last saved (`level.dat0`)
  instead of the map-creation snapshot (`level-init.dat`), so mods added or removed
  after the map was created, and the current Factorio version, are no longer reported
  wrong.

## [2.0.14] - 2026-09-02

- Starting a server in **Space Age without Quality** mode keeps the Quality mod disabled
  across container starts.

## [2.0.13] - 2026-08-06

- The server overview shows the container ID and the running Factorio version.

## [2.0.12] - 2026-08-05

- The production Compose configuration pulls the published manager image. Contributors can use
  the new setup, test and typecheck scripts for local development.

## [2.0.11] - 2026-08-01

- The seed field beside the map preview shows the seed used to render it. Enter a seed to
  preview that map, or reroll to see the new seed. Reusable world generation templates omit
  the server-specific seed.

## [2.0.10] - 2026-07-31

- The header, login screen and browser title now display **Factorio Stack Manager**.

## [2.0.9] - 2026-07-31

- If the recorded startup save is missing, the server loads the newest save on disk. If there
  are no saves, startup reports the problem.

## [2.0.8] - 2026-07-31

- Added anonymous usage reporting on startup and nightly when an Aptabase collector is
  configured. Set `TELEMETRY_ENABLED=false` to opt out.

## [2.0.7] - 2026-07-26

- The create-server wizard has its own full-screen page at `/servers/new`, with a direct link
  for resuming a draft.

## [2.0.6] - 2026-07-26

- The dashboard checks for new manager releases at startup and nightly and links to an
  available update. Offline installations can disable the check with
  `UPDATE_CHECK_ENABLED=false`.

## [2.0.5] - 2026-07-26

- Browser Back steps through manager pages and server tabs. Server and modpack detail pages
  have shareable URLs.

## [2.0.4] - 2026-07-26

- On short pages, the footer stays at the bottom of the viewport.

## [2.0.3] - 2026-07-26

- Managed servers receive their configured Factorio.com credentials in `server-settings.json`
  so they can register for public server listing.

## [2.0.2] - 2026-07-25

- Added a footer with links to the project on GitHub, releases and the license.

## [2.0.1] - 2026-07-25

- The backend uses Winston for logging. Set `LOG_LEVEL` to choose how much detail appears in
  the logs.

## [2.0.0] - 2026-07-25

- The GitHub repository, Docker Hub image and Unraid template moved to
  **factorio-stack-manager**. Update pinned image references to
  `brennanwoodbury/factorio-stack-manager`, along with any manually configured template URL,
  Git remote or reference to the old Compose container name. Existing installs keep their
  appdata path.

## [1.1.16] - 2026-07-25

- Updated the product name to **Factorio Stack Manager** in documentation, logs and the
  default in-game server tag.

## [1.1.15] - 2026-07-25

- The manager migrates its shared DNS host record to `factorio-stack-manager` and repoints
  server SRV records. It recognizes existing Docker container labels and accepts both
  `FSM_DATA_DIR` and the earlier `FTM_DATA_DIR`.

## [1.1.14] - 2026-07-25

- DNS settings explain how to connect from the LAN when the router lacks NAT loopback. The
  release includes shell and PowerShell helpers for a local hosts-file override.

## [1.1.13] - 2026-07-25

- Creating a server from an uploaded save installs the mods named by that save across all
  creation paths.

## [1.1.12] - 2026-07-25

- Restarting a server preserves its game and RCON ports when its own container holds them.
  Genuine conflicts with other processes still trigger port reassignment.

## [1.1.11] - 2026-07-25

- The create-server wizard prompts you to apply pending mod changes before creating the
  server.

## [1.1.10] - 2026-07-25

- After saving global advanced server settings, you can restart running servers to apply the
  changes immediately or let them take effect at the next restart.

## [1.1.9] - 2026-07-25

- A copy button beside the map seed copies it to the clipboard.

## [1.1.8] - 2026-07-25

- The wizard can test a draft server configuration without creating the server.

## [1.1.7] - 2026-07-25

- Applying a modpack prompts before downloading missing mods. At startup the manager fetches
  missing enabled mods and identifies any mod whose download fails.

## [1.1.6] - 2026-07-25

- The world generation template picker recognizes settings that match a saved template,
  including when you resume a draft or start from a global default.

## [1.1.5] - 2026-07-25

- The dashboard counts game and RCON ports published by other containers as used and shows how
  many are held outside the manager.

## [1.1.4] - 2026-07-25

- The dashboard shows RCON ports as used out of total capacity, matching the game port
  display.

## [1.1.3] - 2026-07-25

- The world generation template picker shows the loaded template, marks edited settings and
  lets you reload the original.

## [1.1.2] - 2026-07-25

- Port allocation skips ports published by other containers. If a host port still conflicts at
  startup, the manager retries with a replacement and updates the game server’s SRV record
  when its game port changes.

## [1.1.1] - 2026-07-25

- Apply a saved modpack in the create-server wizard before the test boot. Map templates are
  labeled **World Generation Templates** in the UI.

## [1.1.0] - 2026-07-25

- Cloudflare SRV updates now send the required record name. DNS can be switched off globally
  while preserving credentials, or disabled for an individual server.

## [1.0.7] - 2026-07-25

- The pre-start mod check reports unsatisfied dependency version constraints and names the
  installed version.

## [1.0.6] - 2026-07-25

- Mod downloads select releases compatible with the server’s Factorio series. Before starting,
  the manager reports missing dependencies and conflicts. Crash-looping containers appear as
  crashed in the dashboard.

## [1.0.5] - 2026-07-25

- Adding a mod shows its required dependencies, optional dependencies and conflicts before you
  confirm the selection.

## [1.0.4] - 2026-07-25

- Library and asset mods such as `flib` are searchable in the mod portal from the manager.

## [1.0.3] - 2026-07-25

- DNS settings detect when another admin has saved changes and reload the current settings to
  prevent a stale form from overwriting them.

## [1.0.2] - 2026-07-25

- Cloudflare setup derives the shared host record from the server domain, displays the zone
  name and checks for a conflicting CNAME when you test the configuration.

## [1.0.1] - 2026-07-25

### Changed

- The Unraid template requests privileged mode.
- Switching between the global admin list and whitelist now shows the entries for the selected list.
- Test Cloudflare settings before enabling DNS. The manager reconciles DNS records on startup
  and on demand with **Sync DNS now**.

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

[2.2.3]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.2.3
[2.2.2]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.2.2
[2.2.1]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.2.1
[2.2.0]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.2.0
[2.1.4]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.1.4
[2.1.3]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.1.3
[2.1.2]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.1.2
[2.1.1]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.1.1
[2.1.0]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.1.0
[2.0.22]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.22
[2.0.21]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.21
[2.0.20]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.20
[2.0.19]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.19
[2.0.18]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.18
[2.0.17]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.17
[2.0.16]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.16
[2.0.15]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.15
[2.0.14]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.14
[2.0.13]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.13
[2.0.12]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.12
[2.0.11]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.11
[2.0.10]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.10
[2.0.9]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.9
[2.0.8]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.8
[2.0.7]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.7
[2.0.6]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.6
[2.0.5]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.5
[2.0.4]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.4
[2.0.3]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.3
[2.0.2]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.2
[2.0.1]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.1
[2.0.0]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v2.0.0
[1.1.16]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.1.16
[1.1.15]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.1.15
[1.1.14]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.1.14
[1.1.13]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.1.13
[1.1.12]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.1.12
[1.1.11]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.1.11
[1.1.10]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.1.10
[1.1.9]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.1.9
[1.1.8]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.1.8
[1.1.7]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.1.7
[1.1.6]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.1.6
[1.1.5]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.1.5
[1.1.4]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.1.4
[1.1.3]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.1.3
[1.1.2]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.1.2
[1.1.1]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.1.1
[1.1.0]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.1.0
[1.0.7]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.0.7
[1.0.6]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.0.6
[1.0.5]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.0.5
[1.0.4]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.0.4
[1.0.3]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.0.3
[1.0.2]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.0.2
[1.0.1]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.0.1
[1.0.0]: https://github.com/BrennanWoodbury/factorio-stack-manager/releases/tag/v1.0.0
