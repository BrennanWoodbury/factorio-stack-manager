# FSM's HTTP API

Everything the web UI does goes through this API, under `/api` on FSM's web port. Scripts and
agents use it with an API key. How FSM is built is in [CONTRIBUTING.md](../CONTRIBUTING.md#architecture).

## API keys

In **FSM Settings → API keys**, choose a name and access level. Copy the secret when it appears:
FSM stores only its hash, and lists the key's name, access, ID and creation time. A key works on
every server in this FSM.

| Access | What it can do |
| --- | --- |
| Read only | List servers, read a server's details and status, and read FSM's and the containers' logs, including live streams and FSM's older log archives. |
| Read and write | Everything read only can, plus start, stop or restart a server, turn FSM's debug logging on or off, and change `name`, `description`, `maxPlayers` or `autoRestart` with `PATCH /api/servers/:id`. |

Everything else needs a person signed in to the web UI, including managing keys, the Factorio.com
account and DNS, RCON commands, log settings, and deleting servers or saves. FSM's log records the
key's name and ID for every change a key asks for, and History shows the key by name. Revoking a key
refuses its next request and closes its live log streams.

Send the secret in the `Authorization: Bearer` header. With `FSM_URL` set to FSM's address and
`FSM_API_KEY` to the secret, a read-only key can list servers and read a server's whole container
log:

```sh
curl --fail-with-body -H "Authorization: Bearer $FSM_API_KEY" "$FSM_URL/api/servers"
curl --fail-with-body -H "Authorization: Bearer $FSM_API_KEY" "$FSM_URL/api/servers/$SERVER_ID/logs/active"
```

With a write key, this turns on FSM's debug logging for ten minutes:

```sh
curl --fail-with-body -X PUT -H "Authorization: Bearer $FSM_API_KEY" \
  -H 'Content-Type: application/json' -d '{"mode":"timed","duration":10,"unit":"minutes"}' \
  "$FSM_URL/api/system/manager-logs/debug"
```

A wrong or revoked key gets `401`. A key used for something its access doesn't allow gets `403`.

`GET /api/servers/:id/logs/active` and `GET /api/system/manager-logs/active` return a snapshot as
plain text; ask again for newer lines. `HEAD` on either checks that it's there without reading it.

## Routes

Paths are relative to `/api`. The web UI signs in with a session cookie; API keys can use only
the routes listed above. **SSE** marks a live stream (server-sent events).

### Signing in, keys and FSM itself

| Method | Path | |
| --- | --- | --- |
| POST | `/auth/login` · `/auth/logout` | sign in and out |
| GET | `/auth/me` | whether this session is signed in |
| GET/POST | `/system/api-keys` | list keys / make one |
| DELETE | `/system/api-keys/:id` | revoke a key |
| GET | `/system/status` | FSM's version and image tag, a newer release, whether Docker works, DNS and public IP, LAN discovery, free ports |
| GET | `/system/next-run?cron=` | when a cron schedule runs next, by FSM's clock: `{ next, problem }`, `next` null and `problem` saying why when it can't be used |
| GET/POST | `/system/notifications` | Notification History, newest first / add one: `{ kind: error\|success\|info, message }` |
| GET | `/system/factorio-versions` | Factorio versions in the image repository |
| GET | `/system/builtin-mods` | the mods that come with a Factorio version, and what each needs |
| GET | `/system/factorio-image?tag=` | what an image holds: version, built-in mods, game modes it can't run; while it's downloading, how far it is and why the last try failed |
| POST | `/system/factorio-image/download` | `{ tag }`: start downloading an image that isn't here; answers right away |
| GET | `/system/temp-containers` | short-lived containers (previews, tests, new worlds), never game servers |
| POST | `/system/temp-containers/stop-idle` · `/system/temp-containers/:id/stop` | stop idle ones / one |
| GET | `/system/manager-logs` | FSM's log settings and older log files |
| GET | `/system/manager-logs/stream` | **SSE**: FSM's log as it's written |
| GET/HEAD | `/system/manager-logs/active` | the whole current log file as plain text |
| GET | `/system/manager-logs/download/:name` | download the current file or an older ZIP |
| PUT | `/system/manager-logs/debug` · `/system/manager-logs/retention` | debug logging on, off or for a while / how long logs are kept |

### Global settings

| Method | Path | |
| --- | --- | --- |
| GET/PUT | `/global/defaults` | the default Server Template for new servers, and the max players and Auto-restart switches every server inherits |
| GET/PUT/PATCH | `/global/advanced-settings` | Global Config's game settings (`server-settings.json` fields every server starts from): read, replace, or change some fields |
| GET/PUT | `/global/whitelist` · `/global/adminlist` | Global Config's whitelist and admin list |
| GET/PUT | `/global/advanced` | FSM Settings → Advanced: schedules, timings, limits, the Factorio image repository and the usage statistics switch |
| GET/PUT | `/global/display` | how dates and times show: `{ clock: auto\|12\|24, date: auto\|iso\|dmy\|mdy\|long, relative }` |
| GET/PUT | `/global/factorio` | the Factorio.com account |
| POST | `/global/factorio/test` | check the account |
| GET/PUT | `/global/dns` | DNS / Cloudflare settings |
| POST | `/global/dns/test` · `/global/dns/reconcile` | check unsaved settings without changing DNS / Sync DNS now |
| GET | `/global/images` | Factorio images and empty volumes nothing uses |
| POST | `/global/images/clean-up` | remove them now; says how many and the space freed |

### New servers

A new server starts as a draft, with its ports already reserved. Drafts don't expire.

| Method | Path | |
| --- | --- | --- |
| POST | `/servers` | make a server in one step on a published template (its default World Gen Preset unless given) |
| GET/POST | `/servers/draft` | list drafts / start one |
| GET/PATCH/DELETE | `/servers/draft/:id` | read a draft / change it / discard it |
| PUT | `/servers/draft/:id/template` | `{ templateId }`: the Server Template it will use |
| POST | `/servers/draft/:id/save` | upload a save (multipart `file`); answers with its Factorio version and mods |
| POST | `/servers/draft/:id/import` | `{ name }`: Bring a save: make a published template from the uploaded save |
| POST | `/servers/draft/:id/exchange-from-save` | read a save's map exchange string (multipart `file`); the save isn't kept |
| GET/POST/DELETE | `/servers/draft/:id/test` | the test server: its state / start it / stop it |
| POST | `/servers/draft/:id/test/approve` | call a running test good |
| POST | `/servers/draft/:id/finalize` | `{ start? }`: make the server, with the tested world if there is one, and its DNS record |
| GET | `/servers/draft/:id/test-create` | answers `410`: use the test routes above, then finalize |

### Servers

| Method | Path | |
| --- | --- | --- |
| GET | `/servers` | every server (drafts left out) |
| GET/PATCH/DELETE | `/servers/:id` | details / change / delete (container, DNS record, ports and data folder) |
| POST | `/servers/:id/start` · `/stop` · `/restart` | start, stop, restart |
| GET | `/servers/:id/status` | state and players now |
| GET | `/servers/:id/events` | the server's History, newest first, with who did each |
| GET | `/servers/:id/template-change?templateId=` | what moving to another template would change |
| DELETE | `/servers/:id/world-warning` | close the warning from its last start (missing mods, or a world from a newer Factorio) |
| GET | `/servers/:id/logs?tail=` | the container log's last lines (200 unless `tail` says, at most 2000) |
| GET/HEAD | `/servers/:id/logs/active` | the current container's whole log as plain text |
| GET | `/servers/:id/logs/download` | the same, as a file |
| GET | `/servers/:id/logs/stream` | **SSE**: the container log, recent lines then new ones |
| GET/PUT/PATCH | `/servers/:id/settings` | game settings with what they inherit / replace its own / change some fields |
| POST | `/servers/:id/settings/reset` | go back to inheriting a setting |
| GET/PUT | `/servers/:id/whitelist` · `/servers/:id/adminlist` | its whitelist and admin list |
| GET/PUT | `/servers/:id/mapgen` | its map settings for a new world |
| POST | `/servers/:id/mapgen/{import,export,baseline,preview}` | map exchange string to settings / settings to a string / sliders the mods define / a preview picture |
| GET | `/servers/:id/mods` | its mods (they come from its template) |
| GET | `/servers/:id/mods/problems` | problems with its mods that would stop it starting, such as a missing dependency |
| POST | `/servers/:id/rcon` | run an RCON command |

### Saves and timelines

| Method | Path | |
| --- | --- | --- |
| GET | `/servers/:id/restore-points` | the Saves tab: current world, timelines, branches, autosaves, saves, Undo, space used |
| POST | `/servers/:id/restore` · `/servers/:id/restore/undo` | restore `{ point: {serial}\|{save}, expected? }` / undo the last restore |
| POST | `/servers/:id/saves/capture` | Save now |
| POST | `/servers/:id/restore-points/upload` | upload a save as a timeline of its own (`switch` plays it now) |
| POST | `/servers/:id/restore-points/new-world` | make a new world and play it |
| PUT | `/servers/:id/history/:serial/pinned` | `{ pinned }`: pin an autosave so it never ages out, or unpin it |
| PATCH | `/servers/:id/restore-points/:name` · `/runs/:runId` · `/trees/:treeId` | notes on saves and branches; a timeline's name and note |
| GET | `/servers/:id/{runs/:runId,trees/:treeId}/delete-summary` | what deleting a branch or timeline removes, and the space it frees |
| DELETE | `/servers/:id/runs/:runId` · `/trees/:treeId` | delete a branch / a timeline |
| POST | `/servers/:id/keep-only-this-branch` | `{ plan? }`: delete everything in the current timeline that isn't on the way to the branch being played. `plan` is `prune.plan` from `restore-points`; if the saves changed since, nothing is deleted and it answers 409. Without `plan` it deletes what is there now |
| GET | `/servers/:id/trees/:treeId/export` | a timeline as one zip (`timeline.json`, `saves/`, `autosaves/`) |
| POST | `/servers/:id/trees/import` | add a timeline from an export (multipart `file`) |
| GET/POST | `/servers/:id/saves` | list saves / upload one, kept as a timeline of its own |
| POST | `/servers/:id/saves/create` · `/servers/:id/saves/new-world` | `{ name }`: save the world under a name / make a new world (`start` starts on it) |
| GET/DELETE | `/servers/:id/saves/:name[/download]` | download a save / delete it |
| GET | `/servers/:id/history` · `/history/:serial/download` | archived autosaves / download one |

Older routes kept for scripts:

| Method | Path | |
| --- | --- | --- |
| POST | `/servers/:id/saves/:name/restore` · `/history/:serial/restore` | still work, and restore the new way; `reason` becomes the new branch's note |
| DELETE | `/servers/:id/history/:serial/holds/:runId` · `/history/runs/:runId/holds` | answer `410`: delete the branch instead |
| POST | `/servers/:id/backups` | Save now, as `/saves/capture`; `{ saveName? }` names the save (default `saved-<time>`) |
| GET/POST/DELETE | `/servers/:id/backups[/:name[/download\|/restore]]` | answer `410`: old backups are ordinary saves now, each a timeline of its own; use the saves routes |
| POST | `/servers/:id/image-update/{check,apply}` · GET/PUT `/servers/:id/image-update/schedule` | answer `410`: servers update through their Server Template |

### Restarts

| Method | Path | |
| --- | --- | --- |
| GET | `/restarts` | servers waiting for a restart, and recent restart events (`after`, `server` narrow them) |
| POST | `/restarts/all` | restart every server that's waiting |
| POST | `/restarts/:id/{now,countdown,delay,cancel}` | restart now / start a countdown / delay it / cancel it |

### Server Templates

Templates are called modpacks in the API.

| Method | Path | |
| --- | --- | --- |
| GET/POST | `/modpacks` | list templates / make one |
| POST | `/modpacks/import` · `/modpacks/from-server` | import a template's JSON / make one from a server |
| GET/PATCH/DELETE | `/modpacks/:id` | details / change / delete |
| GET | `/modpacks/:id/export` | the template as JSON (without player lists or the game password) |
| GET/PUT | `/modpacks/:id/config` | the settings its servers inherit |
| PUT | `/modpacks/:id/mods` | its mod list |
| POST | `/modpacks/:id/mods/upload` | upload a mod `.zip` |
| GET | `/modpacks/:id/mods/:name/file` | download one of its mods |
| POST | `/modpacks/save-mods` | the mods a save lists (multipart `file`) |
| GET/POST | `/modpacks/:id/downloads` | mod download progress / download what's missing (`update` also takes newer releases) |
| GET | `/modpacks/:id/downloads/history` | download history |
| POST | `/modpacks/:id/downloads/:mod/cancel` | cancel a download |
| POST/DELETE | `/modpacks/:id/draft` | open the template's draft / discard it |
| GET | `/modpacks/:id/draft/changes` | what the draft changes |
| GET/POST/DELETE | `/modpacks/:id/test` | the draft's test server: its state / start it / stop it |
| POST | `/modpacks/:id/test/approve` | call a running test good |
| POST | `/modpacks/:id/publish` | `{ note }`: publish the draft |
| POST | `/modpacks/:id/{reset,clone}` | reset a built-in template / clone one |
| GET | `/modpacks/:id/history` | published versions |
| GET | `/modpacks/:id/mod-updates` | newer releases of its mods |
| POST | `/modpacks/:id/mod-updates/draft` | a draft with those updates |
| GET | `/modpacks/:id/bookmarks` · POST `/modpacks/:id/bookmarks/check` | Bookmarked Mods: the last check / check now |
| POST | `/modpacks/:id/apply` · `/modpacks/:id/apply-all` | put a server on the template / bring all its servers up to date |
| GET | `/modpacks/:id/worldgen` | the planets and map sliders its mods define |
| POST | `/modpacks/:id/preview` | a map preview with its mods |
| POST | `/modpacks/:id/preview-session[/close]` | keep its preview container ready while its page is open / let it close |

### World Gen Presets and mods

| Method | Path | |
| --- | --- | --- |
| GET/POST | `/mapgen-templates` | list presets / make one |
| GET | `/mapgen-templates/defaults` | Factorio's default map settings |
| GET/PATCH/DELETE | `/mapgen-templates/:id` | read / change / delete a preset |
| POST | `/mapgen-templates/import` · `/from-server` · `/:id/clone` | import one / make one from a server / clone one into a template (its draft) |
| GET | `/mapgen-templates/:id/export` | a preset as JSON |
| GET | `/mods/search?q=` | search the Mod Portal; with `tag`, mods with no release for that Factorio version are left out unless `all=1` |
| POST | `/mods/dependencies` | `{ name, installed? }`: the mods a mod needs |
| GET | `/mods/:name/details` | a mod's details and releases |

## Errors

An error answers with JSON: `{ "error": { "code": "…", "message": "…" } }`. The message is in FSM's
language; scripts should go by the code.

| Status and code | When |
| --- | --- |
| `400 VALIDATION` | A bad request: a field out of range, a bad subdomain or save name, a game mode the Factorio version can't run |
| `401 UNAUTHENTICATED` | Not signed in, or a wrong or revoked API key |
| `403 FORBIDDEN` | An API key used outside its access, or a change sent from another site |
| `404 NOT_FOUND` | No such server, template, save or route |
| `409 PORT_POOL_EXHAUSTED` | No free game or RCON port left in the ranges |
| `409 DUPLICATE_SUBDOMAIN` | Another server already uses that subdomain |
| `409 CONFLICT` and other `409`s | The request clashes with the current state: a name already taken (`DUPLICATE_MODPACK`), a restore based on an old view of the Saves tab (`HISTORY_CHANGED`) |
| `410 GONE` | A retired route; the message says what to use |
| `502 DOCKER_ERROR` | Docker can't be reached or refused |
| `502 CLOUDFLARE_ERROR` | Cloudflare refused; making a server is undone, so no ports stay taken |
| `502 RCON_ERROR` | The server's RCON didn't answer |

A server that won't start (a bad mod, map settings Factorio refuses, the wrong game version) shows
in **Test and create** before the server exists, and afterwards in its container log. Factorio
doesn't complain about a save's missing mods (it drops them and hosts the world anyway), so a new
server's draft lists the mods its save needs that the template lacks (`missing` in the answer to
`PUT /servers/draft/:id/template`).
