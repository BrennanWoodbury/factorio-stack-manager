# Working on FSM

How to run FSM from source, how it's built, how to translate it, and how releases work.
[AGENTS.md](AGENTS.md) lists the shared building blocks and the standards the project settled
on; read it before writing code. Review rules are in [MAINTAINERS.md](MAINTAINERS.md).

- Backend: Node.js and TypeScript (Express, `dockerode`, `node:sqlite`, `rcon-client`)
- Frontend: React and TypeScript (Vite)
- DNS: the Cloudflare API
- One container, which runs the Factorio servers as sibling containers through the Docker socket.

## Local development

Running Node on the host (option 2) needs the version in [`.nvmrc`](.nvmrc): run `nvm use` or
`fnm use` in the repo first.

### Option 1: the dev stack in containers

Nothing to install on the host. From the repo root:

```bash
docker compose -f docker-compose.dev.yml up
```

Both sides run from your checkout and reload as you edit (the backend under `tsx watch`, the
frontend with Vite). The first `up` runs `npm install` into named volumes, which is slow once. The
backend drives the host's Docker and joins `factorio-net`, so RCON works as in production. Open
**http://localhost:5173** (`WEB_PORT`) and sign in with `dev`. The backend is on `API_PORT`
(8080). Run it from the repo root so the data folder resolves.

### Option 2: on the host

[`scripts/init.sh`](scripts/init.sh) runs `npm install` in `backend/` and `frontend/`:

```bash
./scripts/init.sh
```

```bash
# Backend (API on :8080). It doesn't read .env: pass variables inline.
# RCON_MODE=loopback reaches the servers' RCON on 127.0.0.1.
cd backend
ADMIN_PASSWORD=dev RCON_MODE=loopback DATA_DIR=$PWD/data npm run dev

# Frontend (Vite on :5173, sends /api to :8080)
cd frontend
npm run dev
```

> **Running on the host stops working once a Factorio container has written to the data folder.**
> The Factorio image runs as `PUID`/`PGID` 845 and owns the files it makes (config, saves, mods),
> so a backend running as you gets `EACCES`. Use option 1, or `sudo chown -R $USER` the data
> folder between runs.

### A History and Saves preview

To look at the History and Saves tabs with data in them, seed a new data folder from a playable
save. From `backend/`:

```bash
node --import tsx scripts/seed-history.ts /path/to/world.zip /path/to/preview-data
```

Start FSM with `DATA_DIR` set to that folder (and `LISTEN_HOST=127.0.0.1` to keep it to this
machine), then open the server address the script prints. It uses the one world for 17 autosaves
across four branches. Add `--saves` to also seed an upload, a save made by hand, and two old
backups (one made by hand, one scheduled) in the server's `backups` folder, which FSM moves into its
saves as releases with backups left them. The world it plays starts as autosave #17. It's an ordinary
server: the same page, API and files.

### Checks

```bash
cd backend  && npm run typecheck && npm test                     # node:test
cd frontend && npm run typecheck && npm test && npm run build    # Vitest and jsdom
```

[`scripts/typecheck.sh`](scripts/typecheck.sh) and [`scripts/run-tests.sh`](scripts/run-tests.sh)
run typecheck and tests on both sides in one step (not the frontend build). `node --test
scripts/*.test.mjs` runs the repo's own checks, including one that every request in
`frontend/src/api.ts` has a backend route and one that every language has English's strings.

Frontend tests run components under jsdom, which has no `EventSource`, so the log viewer's tests
stub it and send `ended` and `error` by hand. That makes reconnecting (and its backoff) testable
without a network or a container.

## Frontend icons

Use Material UI icons from `@mui/icons-material` for new icons, imported one module each, as in the
Settings field help:

```tsx
import InfoOutlined from '@mui/icons-material/InfoOutlined';
```

Pass one to `Button` with `icon={<InfoOutlined fontSize="inherit" />}`. For a button that's only an
icon, add `iconOnly` and an `aria-label` that says what it does (for example,
`aria-label="Help for autosave slots"`). [AGENTS.md](AGENTS.md) lists the other shared building
blocks.

## Translations

Every word FSM shows is in a strings file, so FSM can be translated without touching its code:

- `frontend/src/i18n/en.json`: pages, buttons, messages and help.
- `backend/src/i18n/en.json`: errors, History lines, the restart countdown players see in chat, and
  the descriptions of the built-in Server Templates and World Gen Presets.

To add a language, copy both files to `<code>.json` (such as `de.json`), translate the values and
keep the keys, then add the code to `LANGUAGES` in `frontend/src/i18n.ts` and
`backend/src/lib/i18n.ts`. It then shows in FSM Settings → Language and dates. Keep each
`{{placeholder}}` and `<c1>…</c1>` tag: they're the values and the bold or code parts of a
sentence. A key ending in `_one` or `_other` is the singular or plural; a language with more forms
adds its own (`_few`, `_many`), as [i18next](https://www.i18next.com/translation-function/plurals)
describes. `node --test scripts/i18n-keys.test.mjs` checks that every language has English's keys,
placeholders and tags.

History lines are stored as a key and values, so they show in the language chosen now. Lines from
before FSM had translations, and template History notes, stay as written. A new language reaches
the built-in templates' names and descriptions at FSM's next start. Logs stay in English.

## Architecture

```
frontend/  React app (served by the backend in production; Vitest + jsdom tests)
backend/
  src/
    config.ts            settings from environment variables
    app.ts               the HTTP API (routes/)
    db/                  node:sqlite: schema, numbered migrations, repositories
    services/
      portAllocator.ts   game and RCON ports, never handed out twice
      dockerService.ts   Factorio containers and short-lived ones (previews, tests)
      dnsService.ts      Cloudflare SRV records and the shared host record
      rconService.ts     RCON connections
      serverFiles.ts     each server's folder: saves, settings, mod list
      saveFile.ts        reads a save's version, mods and world straight from the zip
      saveHistory.ts     timelines, branches and archived autosaves
      savePoints.ts      saves and what each one is
      timelineBundle.ts  a timeline as one zip
      worldVersion.ts    which Factorio can open a save
      imageRepo.ts       the Factorio image repository setting
      imagePulls.ts      image downloads and their progress
      imageProfile.ts    the built-in mods and what each needs, read from the image
      imageCleanup.ts    removing images and volumes nothing uses
      modService.ts      the Mod Portal: search, details, downloads
      modpackService.ts  Server Templates (called modpacks in the code)
      templateDrafts.ts  template drafts: changes, publish, reset
      packMods.ts        a template's mods folder: downloads, uploads, updates
      draftTest.ts       test servers for template drafts and new servers
      builtinTemplates.ts the built-in templates (Base Game, Space Age, Bookmarked Mods)
      mapGenTemplateService.ts  World Gen Presets
      globalDefaults.ts  settings each server inherits: its own, its template's, Global Config's
      lanAnnouncer.ts    LAN discovery
      serverManager.ts   servers from draft to delete; starts, stops and restores
    jobs/                each on a cron schedule (lib/schedule.ts)
      ddns.ts            public IP, and the host record with DNS on
      templateUpdates.ts templates to new Factorio releases; mod updates flagged
      bookmarks.ts       Bookmarked Mods
      restarts.ts        pending and automatic restarts, with countdowns in chat
      playTime.ts        each running server's in-game time
      updateCheck.ts     a newer FSM on GitHub
      telemetry.ts       the anonymous usage ping
  test/                  node:test
```

The main SQLite tables: `servers` (each server and new-server draft), `port_allocations` (one row
per port in use; its key makes taking a port twice impossible), `dns_records` (records FSM made, to
repair and remove them), `modpacks` / `modpack_mods` (Server Templates and their drafts),
`map_gen_templates` (World Gen Presets), `save_trees` / `save_runs` / `save_checkpoints` (timelines,
branches and archived autosaves), `server_events` / `restart_events` / `template_events` (History),
`notifications`, `api_keys`, and `kv` for single values such as the last public IP. Schema changes
are numbered migrations, run at startup after a copy of the database is made.

### New-server drafts

Each server row has a `lifecycle` of `draft` or `active`. The new-server wizard makes the row at
once as a `draft`, with its ports reserved and a placeholder subdomain (`__draft_<id>`), and keeps
its progress in `draft_state_json`. The repository's `list()` returns only `active` rows, which keeps
drafts off the dashboard and out of DNS. Finishing sets the row `active` with its real subdomain;
discarding deletes the row and frees its ports. Drafts don't expire.

### Mods come from the Mod Portal API

FSM downloads mods itself through the [Mod Portal API](https://wiki.factorio.com/Mod_portal_API)
rather than the image's `UPDATE_MODS_ON_START`, which it turns off. That way a bad mod name or a
failed download shows in the UI before a container starts, rather than as a crash loop, and FSM
decides each mod's version. The cost is more code, and handling the portal's sign-in itself.

## Releases

A reviewed change releases from its merge commit when it changes what ships. A runtime change makes
a patch release, an additive database migration a minor one, and a breaking change needs a reviewed
one-step MAJOR increase. Changes only to documentation, tests, CI or maintainer tools publish
nothing.

```bash
# Read-only preview for a committed branch:
git fetch origin main --tags
node scripts/version-policy.mjs --base origin/main
```

`.github/workflows/release.yml` runs releases from `main` one at a time. Holding a lock across the
repository, it fetches tags again, works out the version, checks that the merged pull request still
has a current approval from a maintainer who isn't its author, and reruns the backend tests, the
frontend tests and build, and the Unraid template check. Only then does it tag the exact merge
commit and publish `1.2.3` / `1.2` / `1` / `latest`, with `1.2.3` stamped into the image. GitHub
writes the release notes from the pull requests merged since the last tag, and
`scripts/release-notes.mjs` leaves out the ones from `scratch-pad` and `development`, which only
repeat changes already listed.

To finish an interrupted release, run the release workflow from `main` with the full SHA of the
original commit on `main`. The workflow checks the commit is in `main`'s first-parent history first.
If a newer release exists already, it publishes only the older version's own tag and GitHub
Release; it never moves `latest`, major or minor tags backwards. If a policy violation reaches
`main` anyway, the workflow says so in its summary and stops before making a tag, an image or a
release.

Every push to `main` may still publish `edge` and `main-<short-sha>` for testing. `latest`, which
the Unraid template follows, moves only after a release passes.

To test a development build on Unraid, set the manager's **Repository** to
`brennanwoodbury/factorio-stack-manager:dev`, or `…:scratch` for the `scratch-pad` branch, then
update the container as usual for later builds. With Compose, set `FSM_TAG=dev` or `FSM_TAG=scratch`
in `.env` and run `docker compose up -d --pull always manager`. FSM reports `dev-<commit>` or
`scratch-<commit>`; **FSM Settings** shows the commit shortened (all of it on hover) with the tag
beside it.

### Where the version number comes from

`.version` holds only the major, set by hand:

```
MAJOR=2
```

It may stay the same or go up by exactly one; going down or skipping fails CI. A bump is reviewed
in the pull request that needs it, so the new major and its upgrade notes land in the same diff.

Minor and patch come from the newest reachable `vMAJOR.MINOR.PATCH` tag and the kind of change. A
runtime change after `v2.0.0` makes `v2.0.1`; an additive migration after `v2.0.7` makes `v2.1.0`;
the next runtime change `v2.1.1`; and `MAJOR=3` makes `v3.0.0`. Malformed tags are ignored, and
versions compare as numbers.

Tags are the record of what shipped, so CI never commits a version back to `main`. The package
manifests stay at `0.0.0`; the tag and the image's build version are what FSM reports.

### The version policy check

On every pull request, `scripts/version-policy.mjs` reports the release class it found, the files
and rules behind it, the version it predicts, and any violation:

| Change | Release class |
| --- | --- |
| MAJOR raised by one, by hand | major, minor and patch back to zero |
| One-way migration (`backwardCompatible: false`) | major; refused without the MAJOR increase |
| Removed environment variable or Unraid `Config` target | major; refused without the MAJOR increase |
| Changed default game or RCON port range, or moved data mount | major; refused without the MAJOR increase |
| New additive migration (`backwardCompatible: true`) | minor, patch back to zero |
| Runtime source, production assets, dependencies, `Dockerfile`, `docker-compose.yml` or the Unraid template | patch |
| Documentation, tests, workflows, the dev Compose file or `scripts/` alone | no release |

A schema change must add the next numbered migration and say whether it's `backwardCompatible`.
Editing an existing migration, changing the schema without a migration, or a one-way migration
without the next MAJOR fails the check. Package version fields and the Unraid template's release
date and notes are ignored, so keeping them current doesn't make a patch release.

### What counts as a breaking change

These are treated as a public contract. Changing any of them incompatibly requires a
**major** version, and upgrade steps in the release notes and on the website:

- **Environment variable names and meanings** — the Unraid template and everyone's
  compose file are written against them. Renamed variables keep the old name working
  for at least one major, with a startup warning.
- **The Unraid template's `Config` targets** — an existing install's settings are keyed
  by these; changing one silently drops a user's value.
- **The data directory layout** — `manager.db`, `servers/<id>/{saves,mods,config}`.
- **Default ports and port-range behaviour** — people have forwarded these on a router.
- **Anything requiring manual action after an update.**

Most of that list is checked mechanically on every pull request rather than left to
memory. The Version policy check reports the responsible files and rules, the release
class, and the predicted version. A breaking change cannot merge until `MAJOR` in
`.version` is increased exactly once.

Of the HTTP API, only the routes an API key can use are covered, since people's scripts call them:
the [website](https://factorio-stack-manager.com/reference/api/) lists them. The rest serve the web UI,
which ships in the same image.

Migrations are additive wherever possible, append the next numeric migration, and each
one declares whether an older build can still read the database afterwards
(`backwardCompatible`). Additive ones are a minor release — they cost a user nothing,
including the ability to roll back. A migration that renames, removes or rewrites what
an older build reads is a major on its own, is flagged by the version policy, and the
release notes say so explicitly.

## Continuous integration

`.github/workflows/ci.yml` runs the backend (typecheck and `node:test`), the frontend (typecheck,
Vitest and the Vite build), the Unraid template check, the version policy, the user-facing impact
check, and the policy scripts' own tests. On `scratch-pad`, all six must pass on the proposed merge;
BrennanWoodbury and OccamsChainsaw42 can then merge their own pull requests. Pull requests into
`development` follow the same review and CI rules as `main`, including code-owner review and a
current approval from a maintainer who isn't the author. Community Applications reads
`templates/*.xml` and `ca_profile.xml` straight from `main`, so a broken template is live the moment
it merges. On pushes to `main`, CI also builds and publishes `edge` and `main-<short-sha>`.

After a passing push build, each preview branch uploads the image as a CI artifact kept for seven
days. The **Publish preview image** workflow on `main` checks the source run, the image's commit and
the branch's current tip, then publishes `:scratch` from `scratch-pad` or `:dev` from
`development`. For a passing error, rerun the publisher while the artifact is there and the commit
is still the tip. If the artifact expired, rerun all jobs in the branch's current CI run.

Set the repository variable `DOCKERHUB_IMAGE` to the image repository. Give the `dockerhub-publish`
GitHub environment access from the `main` branch only, with `PUBLISH_DOCKERHUB_USERNAME` and
`PUBLISH_DOCKERHUB_TOKEN` as its secrets. The token needs to publish images and update the Docker
Hub overview. Preview builds use GitHub's artifact storage. A fork can leave the variable unset to
skip the image jobs.

When `DOCKERHUB.md` changes on `main`, `.github/workflows/dockerhub-description.yml` publishes it as
the Docker Hub overview, with the same variable and secrets. It stays under Docker Hub's 25 KB limit
and links to the website. The action is pinned to a commit, so a changed upstream tag
can't change what runs with the token. CI checks the size and refuses relative links, which Docker
Hub can't follow.
