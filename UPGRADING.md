# Upgrading, rolling back, and what counts as a breaking change

## How releases reach you

A tag picks which FSM image you run. Use `latest` unless you have a reason not to.

| Tag | Moves when | Use it if |
| --- | --- | --- |
| `latest` | a version is released | you want releases as they land (the Unraid template tracks this) |
| `1`, `1.4` | a release in that line | you want fixes but not the next major/minor |
| `1.4.2` | never | you want an exact, reproducible build |

The rest are test builds:

| Tag | Moves when | What's in it |
| --- | --- | --- |
| `edge` | every push to `main` | work that is merged for the next release, or already in the newest one |
| `dev` | every push to `development` that passes its checks | changes gathered and tested together before they go to `main` |
| `scratch` | every push to `scratch-pad` that passes its checks | the newest work, which changes most and breaks most |
| `main-<commit>` | never | the `edge` build of one commit |

Test builds are not supported for real servers. They have had no release testing and may contain
migrations that are still being iterated on, so going back to a release can mean restoring an older
database: see [Rolling back](#rolling-back).

To choose a tag with Docker Compose, set `FSM_TAG` in `.env` and run
`docker compose up -d --pull always`. On Unraid, change the end of the container's **Repository**,
such as `brennanwoodbury/factorio-stack-manager:1.4`, and apply. **FSM Settings** shows the version and
tag you're running.

Runtime and schema changes release automatically after their reviewed pull request merges to `main`.
Documentation, tests, CI and maintainer tooling don't make a release.

## Upgrading

Pull the new image and recreate the container — on Unraid, that's the normal update
button. Your Factorio servers keep running while the manager restarts; they aren't
touched unless `STOP_SERVERS_ON_SHUTDOWN=true`.

**The database migrates itself on first start, and snapshots itself first.** Before
applying any migration, the manager writes a consistent copy to
`<data>/db-backups/manager-v<schema>-<timestamp>.db` and keeps the five most recent. If
the snapshot can't be written it refuses to migrate rather than proceeding unprotected
(override with `SKIP_DB_BACKUP=true`, accepting that the upgrade won't be reversible).

Read the [GitHub release notes](https://github.com/BrennanWoodbury/factorio-stack-manager/releases)
before a **major** version. Those are the only releases allowed to require anything
of you, and the steps will be written there.

Manager log history begins with the first build that writes to `DATA_DIR/logs`. Reuse the
same data volume when replacing the manager container to keep the active log and archives.
Each build writes its version at startup. Existing `LOG_LEVEL` settings continue to control
manager console output. Debug capture for the retained log starts off. You can enable it in
**FSM Settings → Logs**. Later upgrades preserve the saved mode and
expiry time. If SQLite cannot open or migrate, the container console shows the full startup
error. FSM saves a short record of the latest failed startup, including
its build version, in `DATA_DIR/logs/startup-failure.log` when that directory is writable.
The next startup that reads the database imports this record into the manager log. Existing
archives keep their saved retention policy throughout recovery.

If you used **Load next** before upgrading, the manager clears any recorded queue and
keeps the last known active world as the startup save. When an older build recorded
only the startup filename, the manager keeps that filename. To switch worlds, choose
**Restore** in Saves when you’re ready to start or restart the server.

Per-server image update schedules and the **Check for update** button are gone.
Servers update through their Server Template instead: a template on **Stable** or
**Experimental** moves to new Factorio releases on its own, and its servers restart
according to their **Auto-restart for game updates** setting. Saved schedules are
ignored, and nothing needs doing. To keep a server on one version, give its template
an exact version. A server with no template stays on its current version until you
apply one. If the manager stopped partway through an image update, FSM no longer
finishes it: that server is left as it was, kept stopped on the next start, and shows a
warning. Check it runs the world you expect (a copy from before the update is in Saves),
then start it.

The three auto-restart switches (for settings changes, new template versions and game
updates) are now on by default. An install that never saved one of them in Global Config
gets the new default, and so do servers that don't set their own. An empty server restarts
at once; with players online they get a countdown in chat. To keep restarting servers
yourself, turn them off in Global Config, under **Restarts**.

**Non-blocking saving** is on by default: the game keeps running while it autosaves. Release
2.3.4 already had it on, so upgrading from a release changes nothing and restarts nothing for it.
Recent `edge` builds had it off. An install that never saved its Factorio settings in Global Config gets
it on. That counts as a settings change, so once FSM is updated it restarts each running server
with auto-restart on: empty ones at once, others after a countdown in chat. The rest use it from
their next start. Saving any Factorio setting there stores them
all, so an install that saved them while it was off keeps it off: tick it in Global Config,
under **Autosaves**. Servers and templates that set it keep their value. Factorio calls it
experimental, with a risk of losing saves; untick it there to have the game pause for each autosave.

World Gen Presets now belong to a Server Template, on its **World Gen Presets** tab, next
to Factorio's built-in ones. **Custom presets shared by every template are deleted on
upgrade**; to keep one, export it before upgrading and import it into a template's draft
afterwards. The default World Gen Preset for new servers moved from FSM Settings to each
template (**Make default**); a template keeps the old default if it was a built-in preset or
one of its own, and otherwise starts with the built-in Default. The old `/presets` address
opens Server Templates. After the upgrade, FSM removes Factorio images nothing
uses on each update check; **FSM Settings → Advanced → Factorio images** lists them and can
remove them right away. A template's **Ignore mod updates** keeps
its value, and is now changed in a draft like the rest of the template.

Earlier versions left an empty Docker volume behind for each short-lived container (version
checks, update tests, previews). The first image clean-up after updating (the update check,
which also runs when FSM starts) removes them, and new ones go with their containers. Only
empty, unnamed volumes no container uses are removed.

**Scheduled backups are removed**: autosaves and their History on the Saves tab already keep
the world over time. Their settings are dropped from Global Config, templates and servers.
A template's Config tab now holds the restart switches, which templates can set too.
Backups FSM already made move from each server's `backups/` folder into `saves/` the first
time you open its Saves tab or start it (a running server's soon after the upgrade), each as a
timeline of its own, shown as **Old scheduled backup** (**Backup** for one made by hand). Nothing
prunes them. After rolling back, 2.3.4 lists them as ordinary saves, not Backups. **Back up now**, renamed **Save now** (it makes a manual save), and the copies FSM makes before a Factorio version change are
unchanged. Rolling back brings scheduled backups back with each server's old settings; the global defaults go back to the built-in ones.

**Background jobs run on cron schedules** (FSM Settings → Advanced → Schedules, and Public IP
below it). Your intervals carry over as the nearest schedule: every 30
minutes becomes `*/30 * * * *`, which runs at :00 and :30 on the clock rather than 30 minutes
after FSM started. An interval that doesn't divide the hour, such as 7 minutes, runs at :00,
:07 … :56 and then :00 again. The template update check and the FSM version check, which shared
one interval, now have a schedule each. The old intervals stay stored, so rolling back keeps
them.

**Several managers on one Docker host leave each other alone.** Each labels the containers it
makes with its servers folder, and stops (with `STOP_SERVERS_ON_SHUTDOWN`), lists and cleans up
only its own; containers made before this count as its own when they run one of its servers.
While another manager is on the host, an unused Factorio image is removed only if this one used
it. A modpack that isn't taken over by a built-in template keeps its own name (it used to gain
"(yours)"). Nothing to do on upgrade.

**Messages come from strings files, ready for translation.** A database migration (additive: an
older build still runs) lets History lines keep a message key and values beside their text, so they
follow FSM's language; lines already written keep their text. FSM Settings → Dates and times is now
**Language and dates**, with English the only language so far. Nothing to do on upgrade.

**Saves become restore points in timelines.** A database migration (additive: an older build still
runs) puts each server's history so far in one timeline named after the server and keeps every save's
label by name, so moving or restoring the data folder no longer drops labels or archives the
same autosaves twice. Saves that are neither labelled nor the current world, such as each old
backup, become timelines of their own. Nothing else on disk moves. After the upgrade:
- Archived autosaves follow a new setting, **FSM Settings → Advanced → Saves → Autosaves kept for
  each world** (48 per tree, at least 5), instead of each server's `autosave_slots`. A server
  that kept fewer keeps more from now on; one that kept more than 48 drops the oldest at its
  next check. Raise the setting first if you want them.
- A restore copies the point over the world file instead of playing a hidden working copy. A
  server whose world is one of its labelled saves keeps that save as `<name>-point` the first
  time a restore replaces its world.
- Rolling back keeps working: the older build still reads its old tables and labels, but
  restores, uploads and new worlds made since are plain saves to it.

**The public IP is looked up without DNS too**, so the top bar can show it. An install that doesn't
use Cloudflare DNS now contacts `https://api.ipify.org` when FSM starts and every 5 minutes, and that
service sees your IP address. To use another service or check less often, change them
under **FSM Settings → Advanced → Public IP**, where the check URL and schedule moved from the
DNS / Cloudflare settings. Nothing to do on upgrade.

**World previews no longer refresh by themselves on arm64**, such as a Raspberry Pi, where Factorio
runs through x86 emulation and drawing them is slow. Click **Refresh** to draw one, or turn
**Refresh world previews automatically** back on under **FSM Settings → Advanced**. Older versions stored
every Advanced setting when you saved any of them, so an arm64 install that saved one before keeps
previews as they were: turn them off there if you like. Other machines are unaffected.

**Notifications are kept in FSM Settings → Notification History.** A database migration (additive: an
older build still runs) adds a table for them. It starts empty and fills from the first notification after the
upgrade. Nothing to do on upgrade.

**Usage statistics have a switch**, **Send anonymous usage statistics** under **FSM Settings → Advanced**,
and the ping carries a few more anonymous counts (listed in the README's
[Anonymous usage statistics](README.md#anonymous-usage-statistics)). Nothing changes by itself: an install
with `TELEMETRY_ENABLED=false` stays off, with the switch greyed out, and any other keeps sending until you
turn the switch off.

**The Factorio image repository is a setting**, **Factorio image repository** under **FSM Settings → Advanced →
Factorio images**. `FACTORIO_IMAGE` is read once, on the first start of this version, and its repository
(without the tag) becomes the setting, so an existing install keeps the image it had. After that FSM ignores
`FACTORIO_IMAGE` and says so in its log if it names another repository. A server with no version of its own
now runs `stable` from that repository rather than `FACTORIO_IMAGE`'s tag. Nothing to do on upgrade.

**`RESUME_SERVERS_ON_STARTUP` in `.env` now reaches FSM under Docker Compose**, once you take the new
`docker-compose.yml`. Before, Compose didn't pass it, so FSM always resumed servers; if your `.env` sets it
to `false`, FSM no longer restarts, when it starts, servers whose container stopped while it was down.

### LAN discovery (host networking)

Servers with **LAN** ticked under Config → Visibility can show up in Factorio's **Browse LAN
games** on other machines, when the manager runs on the host's network. Nothing changes on upgrade:
an install on a bridge keeps working as before, and the Visibility row in Config says how to turn
it on. No server is recreated and running games keep going; the manager reaches their RCON on
`127.0.0.1` once it's on the host's network.

**Unraid:** edit the container, set Network Type to **Host**, and apply. The web UI moves to port
**34190** on the same address. To keep the port you had mapped on Bridge (or use any other), set
**Web UI Port (Host network)** (`PORT`) to it. An older template may not show that field: add a
Variable with key `PORT`.

**Docker Compose:** take the new `docker-compose.yml`; see the next section.

**Rolling back:** there are no data changes. FSM 2.3.4 and older can't reach its servers' consoles on
host networking, so going back to one of those means going back to Bridge too.

### Docker Compose now uses host networking

**If you run FSM from this repository's `docker-compose.yml`, this will happen to you** the first
time you take the new file (a `git pull`, or copying it) and run `docker compose up -d`. Updating
only the image changes nothing: your current file keeps running on its bridge.

What changes:
- **The web UI moves from port 8080 to 34190.** If `WEB_PORT` is set in your `.env`, as it is when
  you copied `.env.example`, it stays on that port.
- **A reverse proxy or another container that reaches FSM as `factorio-stack-manager:8080` stops
  working.** Point it at the host's IP and the web UI's port.
- **A host firewall may now block the web UI.** Docker opened the published port by itself; on host
  networking you allow it yourself, for example `sudo ufw allow 34190/tcp`.
- **A port you had limited to one address**, such as `127.0.0.1:8080:8080`, now listens on every
  address. Set `LISTEN_HOST: 127.0.0.1` under `environment:` to limit it again.
- Servers with **LAN** ticked show up in Browse LAN games on your LAN.

Your servers, saves, settings and game ports stay the same, and running games keep going.

**Before you update:** to keep the old address, put `WEB_PORT=8080` in `.env`. If you edited
`docker-compose.yml`, `git pull` may stop on a conflict; keep your edits, with `network_mode: host`
in place of `ports:` and `networks:`.

**To stay on a bridge**, without LAN discovery, keep your old file, or create
`docker-compose.override.yml` beside the new one:

```yaml
services:
  manager:
    network_mode: !reset null
    ports: !override
      - "8080:8080"
    environment:
      PORT: 8080
```

FSM joins `factorio-net` by itself when it starts. `!reset` and `!override` need Docker Compose
2.24.4 or newer.

**Docker Desktop** (Windows, macOS) needs **Enable host networking** turned on in its settings. LAN
announcements may not leave its virtual machine, so staying on a bridge is simpler there.

## Rolling back

If you roll back to a manager with per-server image updates and one is under way when
you upgrade again, FSM handles it as above: the server stays stopped with a warning.

Set the image tag to the version you want — on Unraid, edit the container's Repository
field to e.g. `brennanwoodbury/factorio-stack-manager:1.4.2` and apply. With Docker Compose, set
`FSM_TAG` to that version in `.env` and run `docker compose up -d`. Version 2.3.4 and older also need
the older `docker-compose.yml`, which runs on a bridge and has the tag on its `image:` line: see
[Docker Compose now uses host networking](#docker-compose-now-uses-host-networking).

**Most rollbacks need nothing extra.** Migrations record whether they can be read
backwards. Almost all of them are additive — they add a column an older build simply
ignores — so an older image starts normally on a newer database and says so:

```
database is at schema v18, newer than this build's v14, but every change since is
backward compatible — continuing.
```

**Only a one-way migration blocks it**, and then the manager refuses to start rather
than operating on a schema it can't read:

```
This database is at schema v18 and requires a build that understands at least v17;
this one only understands up to v14. A release newer than this one made a change that
cannot be read backwards.
```

Releases containing one are called out in the notes, because they're the ones where
rolling back costs you something. To go back from one:

1. Stop the manager.
2. In `<data>/db-backups/`, find the newest snapshot whose `v<number>` is one the older
   build understands, and copy it over `<data>/manager.db`.
3. Remove the stale `manager.db-wal` and `manager.db-shm` files if present.
4. Start the older image.

Anything recorded after the upgrade is not in that snapshot. Servers, saves, mods and
backups all live on disk rather than in the database, so they survive regardless — it's
the manager's own records (server list, settings, modpacks, templates) that revert.

## What counts as a breaking change

These are treated as a public contract. Changing any of them incompatibly requires a
**major** version and a documented path in the release notes:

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

Deliberately *not* covered: the HTTP API. The SPA ships in the same image as the backend
it talks to, so the two are always in step and the API is internal.

Migrations are additive wherever possible, append the next numeric migration, and each
one declares whether an older build can still read the database afterwards
(`backwardCompatible`). Additive ones are a minor release — they cost a user nothing,
including the ability to roll back. A migration that renames, removes or rewrites what
an older build reads is a major on its own, is flagged by the version policy, and the
release notes say so explicitly.
