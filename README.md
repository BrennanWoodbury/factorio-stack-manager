# Factorio Stack Manager

Self-hosted web app to run **many Factorio dedicated servers on one home host** behind a
consumer NAT router. Each server is reachable by players at its own subdomain
(`factory1.mydomain.com`) with **no port number to type** and **no reverse proxy** — the
routing is done entirely by DNS **SRV records**.

- Backend: Node.js + TypeScript (Express, `dockerode`, `node:sqlite`, `rcon-client`)
- Frontend: React + TypeScript (Vite)
- DNS/DDNS: Cloudflare REST API
- Runs as a single container that manages sibling Factorio containers via the Docker socket.

Already running it? [UPGRADING.md](UPGRADING.md) covers which image tag to track, how to roll
back, and what will and won't change under you. Published changes are listed in
[GitHub Releases](https://github.com/BrennanWoodbury/factorio-stack-manager/releases), with
[CHANGELOG.md](CHANGELOG.md) retained for optional curated history.
Project stewardship and review requirements are documented in [MAINTAINERS.md](MAINTAINERS.md).

---

## How the networking works

Factorio's client (v1.1.67+) resolves connections via DNS SRV records. When a player enters
`factory1.mydomain.com`, the client looks up:

```
_factorio._udp.factory1.mydomain.com   SRV   0 0 <gamePort>   host.mydomain.com
```

and connects to `host.mydomain.com:<gamePort>` over UDP. So:

1. **One SRV record per server**, created/updated/removed automatically by this app. Its
   `target` is always the single stable hostname `host.mydomain.com` (SRV targets must be a
   hostname, never an IP or CNAME), and its `port` is that server's unique game port.
2. **One shared A record** `host.mydomain.com` points at your current public IP. Because your
   home IP is dynamic, a background **DDNS job** keeps that one A record in sync. Every server's
   SRV points at it, so a single update follows the WAN IP for all servers at once.
3. **Ports are 1:1, never translated — all the way to the container.** You forward a contiguous
   UDP range **once, by hand** on your router to this host. The app only ever allocates game ports
   from inside that range, advertises exactly that port in the SRV record, publishes it on the same
   host port, and binds Factorio *inside* the container to that same port (via the image's `PORT`
   → `--port`). So `external port == host port == container port == SRV port`, with no rewriting at
   any hop. That end-to-end match is what keeps Factorio's public server listing / NAT
   punch-through pointed at the port players can actually reach.

**RCON** (server admin protocol) is treated completely separately: allocated from its own range,
published only on host loopback (`127.0.0.1`) and reached by the backend over the internal Docker
network (or on `127.0.0.1` when the manager runs on host networking). It is **never forwarded and
never appears in DNS**.

### LAN discovery (Browse LAN games)

A server with **LAN** ticked under Config → Visibility announces itself on UDP port 34196
every couple of seconds, and Factorio's **Browse LAN games** lists what it hears. A game on a
Docker bridge only announces inside the bridge, so other machines never hear it. When the
manager runs on the host's network, it announces those servers on your LAN in the same way, and
other machines list them and join at `<host's LAN IP>:<game port>`. A change to the LAN checkbox
counts from the server's next start, as it does for Factorio.

- **Unraid:** Network Type **Host** (the template's default for new installs). The web UI listens
  on **Web UI Port (Host network)** (`PORT`), 34190 when it's empty.
- **Docker Compose:** `docker-compose.yml` uses host networking. The web UI listens on `WEB_PORT`,
  34190 when it's empty. An install made from the older file stays on its bridge, without LAN
  discovery, until you take the new one: see
  [UPGRADING.md](UPGRADING.md#docker-compose-now-uses-host-networking).

Only real LAN interfaces get the announcements: not Docker's (`docker*`, `br-*`, `veth*`), VM NAT
bridges (`virbr*`) or point-to-point tunnels such as WireGuard. Unraid's `br0` counts, and
`shim-br0` on the same subnet isn't announced on twice. The Visibility row in Config says whether
it's on. Nothing changes for the games themselves: they stay on `factorio-net` with their ports
published as before.

The manager only sends to port 34196 and never listens on it, so a Factorio game on the same
machine can still browse LAN games.

> Players on Factorio clients older than 1.1.67 don't do SRV lookups and would have to enter
> `host.mydomain.com:<port>` manually. That's an inherent limitation of the SRV approach.

---

## One-time setup

### 1. Forward a UDP port range on your router

In your router's NAT / port-forwarding settings, forward a **contiguous UDP range** to this
host's LAN IP, using the **same** external and internal ports:

| Setting        | Value                                            |
| -------------- | ------------------------------------------------ |
| Protocol       | **UDP**                                           |
| External ports | `34197-34297` (or whatever you set `GAME_PORT_RANGE` to) |
| Internal IP    | your host's LAN IP (e.g. `192.168.1.50`)         |
| Internal ports | `34197-34297` (same range — do **not** remap)    |

Do **not** forward the RCON range. The app never allocates a game port outside this range, so any
server it creates is guaranteed reachable. The dashboard shows the ports and the IP to forward them
to until you click **Got it**, and again if either changes. **FSM Settings → Advanced → Notices**
brings back notices you've closed.

### 2. Cloudflare DNS (optional)

Skip this to run without DNS: players connect by `IP:port`, which each running server's card and
every server's page show as its **Address**, with a copy button. Players type it into **Connect to
address** in Factorio; on your own network they may need the host's LAN IP instead
([why](#cant-connect-by-domain-name-from-the-same-network-as-the-host)).

To enable automatic SRV + DDNS, open the dashboard → **DNS / Cloudflare settings** and enter your server domain, Zone ID and API
token. The server domain may be the selected zone (`example.com`) or a namespace beneath it
(`games.example.com`). The shared DDNS target is generated as
`factorio-stack-manager.<server-domain>`; each instance remains reachable at
`<instance>.<server-domain>`. **Test configuration** validates the unsaved values, resolves the
read-only zone name from the Zone ID, and checks for a conflicting CNAME without changing DNS;
once it passes, **Manage DNS with Cloudflare** turns on, and **Save changes** stores everything in
the app database and takes effect immediately — no restart, nothing in `.env`. To get the values:

1. Your domain's DNS must be managed by Cloudflare.
2. Create an API token at **Cloudflare → My Profile → API Tokens → Create Token → Custom token**
   with **Permissions:** `Zone` → `DNS` → `Edit`, **Zone Resources:** `Include` → `Specific zone`
   → *your domain*.
3. Find your **Zone ID** in the API section of the domain's Cloudflare overview page; do not use the
   Account ID. See [Cloudflare's current instructions](https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/).

The app creates DNS-only (unproxied) records — it never enables the orange-cloud proxy, which
can't carry Factorio's UDP protocol. Enabling or changing DNS reconciles the shared A record and
every active server's SRV record before the new settings become authoritative. Reconciliation also
runs at startup, and **Sync DNS now** in the settings page reports each repaired record or error.

**FSM looks up your public IP with or without DNS**, to show it in the top bar and in the
address of a server without a DNS name. It asks
`https://api.ipify.org` when it starts and every 5 minutes, so that service sees your IP address;
FSM sends it nothing else about your install. To use another service or check less often, change them
under **FSM Settings → Advanced → Public IP**.

### 3. Configure and launch

```bash
git clone https://github.com/BrennanWoodbury/factorio-stack-manager.git
cd factorio-stack-manager
cp .env.example .env
# edit .env — at minimum set ADMIN_PASSWORD (that's the only required var)
docker compose pull
docker compose up -d
```

Open `http://<host>:34190` (or your `WEB_PORT`) and log in with `ADMIN_PASSWORD`.

> **Already running FSM with Compose?** `docker-compose.yml` now uses host networking, so the next
> `git pull` and `docker compose up -d` moves the web UI from port 8080 to **34190**, unless
> `WEB_PORT` is set in your `.env`. Read
> [Docker Compose now uses host networking](UPGRADING.md#docker-compose-now-uses-host-networking)
> first, above all if you use a reverse proxy.

To update a Portainer stack that tracks `latest`, redeploy the stack with **Re-pull image**
enabled. Pulling an image alone leaves the existing container running. To check the release
label on the exact manager image in use, run this on the Docker host:

```bash
docker image inspect "$(docker inspect --format '{{.Image}}' factorio-stack-manager)" \
  --format '{{index .Config.Labels "org.opencontainers.image.version"}}'
```

### 4. Or on Unraid

The published image is a **single container** — API and web UI in one — so it installs
like any other Unraid app. A template lives at
[`templates/factorio-stack-manager.xml`](templates/factorio-stack-manager.xml).

Until it's listed in Community Applications, install it by hand: **Docker → Add Container →
Template → paste the raw template URL**, or drop the XML into
`/boot/config/plugins/dockerMan/templates-user/` and pick it from the template dropdown.

Only two things need setting: **Admin Password**, and the **Game Port Range** if you didn't
use the default — it has to match the UDP range you forwarded in step 1. Everything else has
a working default.

New installs use Network Type **Host**, so servers with LAN ticked show up in Browse LAN games
(see [LAN discovery](#lan-discovery-browse-lan-games)). The web UI is then on port **34190**, or
on **Web UI Port (Host network)** if you set it; pick a port nothing else on the server uses. An install on
**Bridge** keeps working as before, without LAN discovery.

Two things make this work without any manual wiring on Unraid, and are worth knowing about
because they're what a plain install would otherwise get wrong:

- **On Bridge, the manager attaches itself to `factorio-net` at startup.** It has to be on that
  network to reach each server's RCON, but the network doesn't exist until the manager first runs,
  so it can't be selected at install time. Getting this wrong fails *quietly* — servers run and
  play fine while the console and player list report `ENOTFOUND`. On Host it reaches RCON on
  `127.0.0.1` instead.
- **The host path behind the data mount is detected from the manager's own mount table.** The
  Factorio containers are siblings on the host daemon, so their bind mounts have to be host
  paths. That means the appdata mount can be an ordinary `/mnt/user/appdata/… → /data`, with no
  identity mount and no `HOST_SERVERS_DIR` to keep in sync.

The Factorio servers it creates appear in Unraid's Docker tab without templates of their own —
that's expected; manage them from this app. They also survive a manager update, and are left
running if you remove the manager (`STOP_SERVERS_ON_SHUTDOWN` changes that).

For Unraid-specific installation or runtime help, use the
[Unraid support form](https://github.com/BrennanWoodbury/factorio-stack-manager/issues/new?template=unraid-support.yml).
It applies the `unraid` label automatically so reports remain searchable in this repository.

> **Data location.** Persistent data (SQLite DB + per-server saves/mods/config) is stored at
> `/opt/factorio-tools-manager`. Override with `FSM_DATA_DIR` (e.g.
> `FSM_DATA_DIR=$HOME/.factorio-stack-manager`). `FTM_DATA_DIR`, its pre-rebrand name, is still
> honored if `FSM_DATA_DIR` is unset — an existing install's `.env` needs no changes.
>
> The compose file bind-mounts it at the *same* path inside and outside the container. That's
> tidy but no longer required: the manager reads its own mount table at startup to learn the
> host path behind its data dir, so any mapping works and `HOST_SERVERS_DIR` only exists as an
> override. That matters because the Factorio containers are siblings on the host daemon — their
> bind mounts must be expressed in host paths, and guessing wrong yields a server that starts
> with none of its saves.

### Running more than one FSM

One FSM runs many Factorio servers, so most people need only one. A second one on the same machine
is useful to try a test build beside your release, or to keep two people's servers apart. Each FSM
handles only its own servers, as long as these differ:

| What | First FSM (defaults) | Second FSM (example) | Set with |
| --- | --- | --- | --- |
| Folder with `docker-compose.yml` | `factorio-stack-manager` | `factorio-stack-manager-2` | the folder's name |
| Container name | `factorio-stack-manager` | `factorio-stack-manager-2` | `FSM_CONTAINER_NAME` |
| Web UI port | `34190` | `34191` | `WEB_PORT` |
| Data folder | `/opt/factorio-tools-manager` | `/opt/factorio-stack-manager-2` | `FSM_DATA_DIR` |
| Game ports (UDP) | `34197-34297` | `34300-34399` | `GAME_PORT_RANGE` |
| RCON ports (TCP) | `27015-27115` | `27200-27299` | `RCON_PORT_RANGE` |
| Server domain, if both use Cloudflare DNS | `games.example.com` | `test.example.com` | **DNS / Cloudflare settings** |

If you changed the first FSM's ports or folders, pick values for the second that don't overlap them.
Both need a version newer than 2.3.4: older ones don't mark which servers are theirs.

1. Get a second copy of the files, in a folder with a **different name**. Compose names its project
   after the folder, so with the same name it would replace the first FSM:

   ```bash
   git clone https://github.com/BrennanWoodbury/factorio-stack-manager.git factorio-stack-manager-2
   cd factorio-stack-manager-2
   cp .env.example .env
   ```

2. In the new `.env`, set these. Each line is already there; remove the `#` from the ones that start with one:

   ```bash
   ADMIN_PASSWORD=your-password
   FSM_CONTAINER_NAME=factorio-stack-manager-2
   WEB_PORT=34191
   FSM_DATA_DIR=/opt/factorio-stack-manager-2
   GAME_PORT_RANGE=34300-34399
   RCON_PORT_RANGE=27200-27299
   ```

3. Start it from that folder, then open `http://<host>:34191`:

   ```bash
   docker compose pull
   docker compose up -d
   ```

4. Forward the second game range on your router too, as in [step 1](#1-forward-a-udp-port-range-on-your-router).
   If the host has a firewall, allow the new web UI port.

Update, stop or remove each FSM from its own folder.

**On Unraid,** add a second container from the same template and change its **Name**, **Appdata**,
**Web UI Port (Host network)** (on Bridge, **WebUI Port**), **Game Port Range** and **RCON Port
Range**. Leave **Data Dir** as it is.

Good to know:

- **Start with an empty data folder, not a copy of the first one.** Copied servers keep their IDs, and
  so their container names, and the two FSMs would stop and replace each other's. To bring a world
  over, download its save or export its timeline.
- **Keep the port ranges apart.** FSM skips ports that running containers use, but can't see the ports
  of the other FSM's stopped servers. If a server's port is taken when it starts, FSM moves it to
  another, and players have to use the new address.
- **Signing in to one may sign you out of the other.** Browsers share cookies between ports at the
  same address, so `http://<host>:34190` and `http://<host>:34191` share one sign-in. Open one by IP
  and the other by host name, or use two browsers. Or let them share a sign-in: put the same
  `JWT_SECRET` in both, or leave `JWT_SECRET` unset in both with the same `ADMIN_PASSWORD`, since FSM
  then makes its secret from the password. When they share a sign-in, signing in to one signs you in
  to both, and signing out of one signs you out of both.
- **Give each its own server domain.** Both can use the same Cloudflare zone and token. With the same
  server domain they'd share the `factorio-stack-manager.<server-domain>` record, and one could
  delete or take over records the other uses.
- **Nothing else needs changing.** Both use the `factorio-net` network, and both announce their servers
  for [LAN discovery](#lan-discovery-browse-lan-games). `STOP_SERVERS_ON_SHUTDOWN` and
  `RESUME_SERVERS_ON_STARTUP` affect only an FSM's own servers. Image cleanup never removes a Factorio
  image that a container uses, even a stopped one, whichever FSM it belongs to. One that no container
  uses may be removed, and is downloaded again when it's needed. Volume cleanup removes only empty, unnamed
  volumes that no container uses.

---

## Environment variables

| Variable                | Required | Default                        | Meaning |
| ----------------------- | -------- | ------------------------------ | ------- |
| `ADMIN_PASSWORD`        | ✅       | —                              | Web UI login password |
| `FSM_TAG`               |          | `latest`                       | FSM image tag the prod compose file runs: `latest`, an exact release (`X.Y.Z`), or a test build (`scratch`, `dev`) |
| `FSM_CONTAINER_NAME`    |          | `factorio-stack-manager`       | Name of the manager's container (prod compose); change it for a [second FSM](#running-more-than-one-fsm) |
| `WEB_PORT`              |          | `34190` (prod) / `5173` (dev)  | Host port for the web UI (the prod compose file passes it as `PORT`); `API_PORT` (dev only) for the backend |
| `PORT`                  |          | `8080` (bridge) / `34190` (host network) | Port the manager listens on inside its container; on host networking, the web UI's port on the host |
| `JWT_SECRET`            |          | derived                        | Signs session cookies; set your own (`openssl rand -hex 32`) |
| `FSM_DATA_DIR`          |          | `/opt/factorio-tools-manager`  | Data location; identity-mounted host↔container (prod compose) |
| `FTM_DATA_DIR`          |          | `FSM_DATA_DIR`                 | Pre-rebrand name for the same variable; still honored if `FSM_DATA_DIR` is unset |
| `DATA_DIR`              |          | `FSM_DATA_DIR`                 | In-container data path (host-mode dev defaults to `../data`) |
| `HOST_SERVERS_DIR`      |          | autodetected                   | Host bind-mount source; detected from the manager's own mounts, only set it to override |
| `GAME_PORT_RANGE`       |          | `34197-34297`                  | Pre-forwarded UDP game-port pool |
| `RCON_PORT_RANGE`       |          | `27015-27115`                  | Loopback-only RCON port pool |
| `FACTORIO_IMAGE`        |          | `factoriotools/factorio:stable`| Used once, on first start, as the default for FSM Settings → Advanced → Factorio image repository; ignored after that |
| `FACTORIO_NETWORK`      |          | `factorio-net`                 | Shared Docker network for manager↔RCON |
| `RCON_MODE`             |          | `network`                      | `network` (containerized) or `loopback` (local dev); on host networking the manager always uses `127.0.0.1` |
| `PUID` / `PGID`         |          | `845`                          | UID/GID the Factorio image runs as |
| `STOP_SERVERS_ON_SHUTDOWN` |       | `false`                        | Stop this manager's Factorio containers when it shuts down |
| `RESUME_SERVERS_ON_STARTUP` |      | `true`                         | On startup, resume servers that were running |
| `SKIP_DB_BACKUP`        |          | `false`                        | Migrate without snapshotting the DB first (makes the upgrade one-way) |
| `APP_VERSION`           |          | `dev`                          | Version override for source runs. Docker images report their embedded build version. |
| `UPDATE_CHECK_ENABLED`  |          | `true`                         | Check GitHub for a newer release on startup and on its schedule (FSM Settings → Advanced → Schedules); set `false` for an offline install |
| `UPDATE_CHECK_REPO`     |          | `BrennanWoodbury/factorio-stack-manager` | Repo the update check queries |
| `TELEMETRY_ENABLED`     |          | `true`                         | Set `false` to turn usage statistics off and lock the switch on FSM Settings → Advanced; otherwise the switch decides (on by default) |
| `APTABASE_HOST`         |          | —                               | Self-hosted [telemetry collector](https://github.com/BrennanWoodbury/telemetry-collector-aptabase) URL |
| `APTABASE_APP_KEY`      |          | —                               | This app's key on that collector |
| `LOG_LEVEL`             |          | `info`                         | Winston level for manager console output (e.g. `error`, `warn`, `info`, `debug`). Settings control the retained manager log. |

> **DNS / Cloudflare is not configured via env** — set the server domain, Zone ID and API token in
> the dashboard (**DNS / Cloudflare settings**), and how your public IP is checked under
> **FSM Settings → Advanced → Public IP**. The host record is
> derived automatically; settings are stored in the database.

### Anonymous usage statistics

Once at startup and nightly, the manager sends one small ping to a self-hosted, privacy-first
[Aptabase](https://github.com/aptabase/aptabase) instance I run — so I have a rough sense of how many
installs exist and how they're set up, and can prioritize fixes for real deployments. Nothing about
server names, domains, players, saves, or mods is sent. The ping holds exactly this:

| Field | What it is |
| --- | --- |
| `instance_id` | A random id generated once for this install and stored locally, never derived from your IP, MAC address, hostname, or anything else identifying |
| app version, OS | FSM's version and the OS platform and kernel version it runs on |
| `arch` | The processor type, such as `x64` or `arm64` |
| `host` | `unraid` on Unraid, otherwise `other` |
| `network` | How FSM's own container is networked: `host`, `bridge`, or `unknown` (not in Docker, or it couldn't be read) |
| `server_count` | How many servers you manage |
| `servers_running` | How many of them FSM last saw running |
| `server_drafts` | Unfinished New Server drafts |
| `templates_custom` | Server Templates you made (not built-in) |
| `dns_enabled` | Whether Cloudflare DNS is turned on and set up (`true` or `false`) |

The collector sees the address the ping comes from, as any website does; it isn't stored as an id
(Aptabase keeps only a hash of it mixed with a value that changes every day). See
[jobs/telemetry.ts](backend/src/jobs/telemetry.ts) for the exact payload and
[telemetry-collector-aptabase](https://github.com/BrennanWoodbury/telemetry-collector-aptabase) for how it's
received and stored.

To stop it, turn off **Send anonymous usage statistics** under **FSM Settings → Advanced**: no more pings
are sent, and it stays off after a restart. Turning it back on resumes the nightly ping. Set
`TELEMETRY_ENABLED=false` to turn it off for good: the switch then shows off and is greyed out.

---

## Using it

- **New server:** pick one of three ways in. **Quick start** is one page using the default
  Server Template (Space Age (Stable) unless you pick another in FSM Settings) and its default
  World Gen Preset. **Bring a server from elsewhere** uploads a
  save, makes a published Server Template from it, downloads the mods it can find and says which it
  couldn't. **Custom** goes step by step: Template, World, Details and settings, then Test and
  create, with a summary beside it. A custom server's world can be new, a map exchange string, or
  taken from a save (only the save's map exchange string is used). **New server** on a template's
  dashboard group opens a custom server on that template. Progress is kept server-side as a
  **draft**: a real server row in `lifecycle='draft'` with its ports already reserved, so a
  half-finished server can never collide with a real one. Drafts show in their template's
  dashboard group with **Resume** and **Discard**, survive a restart and don't expire. Only
  **finalize** promotes the row to `lifecycle='active'`, creating its DNS record if it has a
  subdomain. The template decides the server's mods, Factorio version and inherited settings.
- **Test and create:** before finalizing, a new server can be booted once in a throwaway
  container, with the world it will have, and the result streamed live (SSE). It reports the
  actual failure (bad mod, unloadable map-gen settings, wrong game version) instead of leaving you
  to read a crash loop afterwards. A passed test's world becomes the server's. It's the same test
  Server Template drafts use, and a test can be run, fixed and run again before you create anything.
- **Load from save:** upload a `.zip` and the manager reads the save's own header (`level.dat0`, the
  world as last saved — not the map-creation snapshot in `level-init.dat`, which goes stale as mods
  change) directly — no container boot — to report the exact **Factorio version**, scenario and **full mod
  list with pinned versions**, shown as chips the moment the upload finishes. That header is then
  what decides the server's mod set, **on every path that creates it** — testing first is optional,
  not how the mods get installed. Bundled expansion mods are switched on (and off) to match it
  exactly; mod-portal mods are downloaded **at the versions the world was last saved with**. If a
  required mod can't be fetched, creation fails loudly — which matters because Factorio itself does
  *not* error on a save with missing mods, it silently drops them and hosts a gutted world. The
  draft also adopts its **game mode from the save** (see below), so an uploaded world is never given
  an expansion it was never built with.
- **Container logs:** a live viewer for the container's stdout/stderr (separate from the RCON
  console), streamed over SSE with scrollback, follow-tail, error/warning highlighting,
  and automatic re-attach when the server restarts. Works on a stopped server too — you still see
  the last container's output. **Copy** copies the viewer's buffer. **View full log** opens all
  stdout and stderr Docker still retains for the current container as plain text in a new tab.
  **Download** saves the same snapshot, even after you clear the viewer. Scripts can read it with
  `GET /api/servers/:id/logs/active` with an API key or FSM session cookie. Refresh for newer
  entries. `HEAD` checks availability without reading log lines or reporting a byte count.
- **FSM's logs:** Open **FSM Settings → Logs** to follow the last 500
  lines or download the active file or an older ZIP. **View full log** opens the entire active
  file as plain text in a new tab. For troubleshooting scripts, send
  `GET /api/system/manager-logs/active` with an API key or FSM session cookie.
  Each request returns a snapshot. Refresh for newer entries, or use `HEAD` to check the
  size without reading the file. Each startup records the FSM build version.
  To investigate an upgrade, turn debug **On** before updating, or
  choose **On for…** and set a duration that covers both builds. The setting survives a restart.
  FSM keeps the files under `DATA_DIR/logs`. By default it rotates after 7 days or 10 MB,
  whichever comes first, and keeps three ZIP archives. **Log settings** lets you change
  the rotation age, file size, and archive count. Sizes over 100 MB display a warning and
  can still be saved. Set saved archives to zero to keep only the active file.
- **Factorio.com account:** one global account (username + token), set under **FSM Settings**,
  used by **every** server for mod-portal downloads and the public server listing. There are no
  per-server credentials.
- **Top bar:** **Servers**, **Server Templates**, **Global Config**, a gear for **FSM Settings**,
  and a speech bubble for **Feedback**, which opens a popup to report a problem, suggest an idea or
  get help with Unraid. Each opens a short form on GitHub in a new tab, with FSM's version filled in where the form asks for it.
  On the left it shows whether Docker is reachable (red, with the reason on hover, when it isn't),
  the public IP once FSM knows it (with or without DNS), and how many servers are running, stopped and crash looping.
  **FSM Settings** shows the running FSM version, with a link when a newer one is out, and the image
  tag FSM's container was started with, such as `latest`. Run from source, the version reads
  **Development build**. Only a release says a newer one is out, never a test build such as `scratch` or `edge`.
  **Server Templates** (`/modpacks`) has tabs for the built-in and custom templates.
  **World Gen Presets** belong to a template, so they're made with its mods' planets and
  settings: a template's **World Gen Presets** tab lists its own (empty when it has none, and
  changed in its draft) and Factorio's built-in ones to view or clone into it. One of them is
  the template's default, which a new server on it starts with (the built-in Default unless you
  pick another with **Make default**). **Global Config**
  (`/config`) holds what every server starts from, in the same Config editor that Server
  Templates and servers use (`/config#<section>`, such as `#whitelist` or `#restarts`, opens at
  that section). **FSM Settings** holds the default Server
  Template for new servers, the Factorio.com account, DNS / Cloudflare,
  API keys, logs, notification history and advanced timings, each with a direct link:
  `/settings#settings/<defaults|account|dns|api-keys|logs|history|dates|advanced>`.
- **Notification History:** FSM Settings → Notification History keeps the newest 500 notifications from
  the bell, with when each happened and who did it. They're the same in every browser and stay after you clear the
  bell. **See more** under the bell opens it.
- **Language and dates:** FSM Settings → Language and dates sets FSM's language (Browser default,
  the default, follows each browser; English is the only translation so far, see
  [Translations](#translations)) and how every date and time in FSM is shown, for
  everyone: a 12- or 24-hour clock, the date order (2026-12-07, day first, month first, or
  "Dec 7, 2026"), and recent times as "10 min ago" (on by default). Browser default follows each browser's language.
- **Advanced:** FSM Settings → Advanced holds FSM's timings and limits, each with what it does,
  its limits and a reset to its default. **Schedules** sets when the background jobs run, as cron
  schedules in the server's time: checking templates for updates, checking for a new FSM
  version, reading in-game time, and checking your bookmarked mods. Pick a preset (every 5 minutes to every 6 hours), **Every
  day at…** a time, or **Custom (cron)**; each shows when it runs next. Each job also runs once
  when FSM starts. **Public IP** sets how often FSM checks your public IP and which address it
  asks. The rest: the restart countdown and how much **Delay restart** adds, how long a test server
  keeps running while you read its log, when an unused world preview closes and how many run at once, and
  how many mods download at once and how often a download is retried, and whether world
  previews refresh by themselves as settings change (turn it off on a low-resource host; a
  preview is then only made on **Refresh**). That one is off by default on arm64, such as a Raspberry
  Pi, where Factorio runs through x86 emulation and previews are slow. **Factorio images** sets the
  **Factorio image repository** servers run, such as `factoriotools/factorio` (no tag: each Factorio
  version is a tag of it), and cleans up images nothing uses. Changes apply without restarting FSM.
  - **Why change the image repository:** factoriotools/factorio no longer builds every Factorio
    release, so a new version can be missing there. Any image built like factoriotools/factorio
    works: the same `/factorio` layout, environment variables and RCON. Make sure it has the versions
    your templates use. Versions are listed only for Docker Hub repositories; for another registry,
    type a version under **Custom**. Servers move to the new repository at
    their next start, which counts as a game update for **Auto-restart for game updates**, and the
    old repository's images are cleaned up once nothing uses them.
- **Config (cascade):** Global Config, a Server Template's **Config** tab and a server's
  **Config** tab show the same editor: players (including the game password), gameplay,
  autosaves, the whitelist and admin lists, and restarts. **Restarts** are FSM's: when servers
  restart by themselves. The rest goes to the game. A template's restart switches reach
  its servers as soon as it's published; its other settings at their next start. A server uses its own
  value, then its template's, then the global one. Grey rows are inherited, and a row you set has a
  **Revert** button. Saving Global Config pushes each value to every server that hasn't set
  its own. Exported templates leave out the player lists and the game password. New servers start
  out inheriting everything.
- **Server cards:** on the dashboard and at the top of a server's page, small icons after the name
  say who can get in: a globe when the server is **public** (in Factorio's server list), a lock when
  it has a **password**, and a person with a tick when it is **whitelisted**, with the number of
  players in the tooltip. They follow the server's Config, with what it inherits from its template
  and Global Config. No icons means it's private, with no password and no whitelist.
- **Lifecycle:** start / stop / restart / delete. Delete removes the container, DNS record,
  releases the ports and deletes the data dir.
- **Console:** live RCON console + player list (over loopback / Docker network only).
- **History:** each server's **History** tab lists what happened to it, newest first, and who did it
  (Admin, an API key by name, or FSM itself): starts, stops, restarts, updates, failed starts,
  changes to its settings, whitelist, admins, mods and Server Template, new saves,
  restores and restart countdowns. It keeps the last 500 entries per server, and a filter shows one kind.
- **Saves:** a server plays one world file, shown in the **Current world** card with its Factorio
  version, in-game time and size, and **Save now** and **Download**. Everything it can go back to
  is a **restore point**, shown as **timelines**:
  - A timeline is one world's history. The server's own world is its first timeline; every **Upload**
    and **New world** starts a timeline of its own. Each **restore** starts a **branch**, nested under the
    autosave it was restored from, so the table shows where every branch left off.
  - **Autosaves:** FSM archives each numbered Factorio autosave it sees (every 30 seconds on a
    running server, and on every start and stop) and keeps the newest 48 of each timeline (FSM
    Settings → Advanced, at least 5). **Keep** turns one into a restore point.
  - **Restore points** stay until you delete them: Save now, uploads, the world a server started
    with (**Starting world**), a new world as it was made, kept autosaves, and the copies FSM makes
    before a restore, a new world, a Factorio version change or starting without mods the world
    uses. Points, branches and timelines take notes; timelines take names.
  - **Restore** works the same on any of them: the server stops (Factorio saves its world), the
    world it was playing is kept as a **Before restore** point, the point is copied into place,
    and the server starts on it. Nothing ever plays a point directly, so playing never changes
    one. **Undo restore** puts the old world back while nothing has been played since. A point
    from a newer Factorio than the server runs can't be restored, and says so.
  - Leaving a branch keeps its autosaves; **Delete branch** (a branch and everything restored from
    it) or **Delete timeline** removes them, after saying how many and the space they free.
    **Keep only this branch**, on the Current world card, deletes everything in the current
    timeline that isn't on the path to the branch being played.
  - An **upload** can wait as a timeline of its own or be switched to straight away. Saves dropped
    into the server's `saves` folder by hand are renamed if FSM can't use their names, and each
    becomes a timeline of its own, shown as **Added by hand**.
  - **Old backups**, from releases with scheduled backups, move from the server's `backups` folder
    into `saves` the first time you open its Saves tab or start it, each as a timeline of its own,
    shown as **Old scheduled backup** (or **Backup** for one made by hand).
  - **Export timeline** (in a timeline's settings) downloads it as one zip: its saves, its kept
    autosaves, and a `timeline.json` with its branches, names, notes, pins, and each save's
    Factorio version and mods. **Import** adds one, here or on another FSM, as a timeline of its
    own beside the others; every file is checked first, and nothing is added if one is damaged.
    Mods aren't in the zip: the server's template has them, and a restore says if any are missing.
    While the server runs its world stays out of the export (its newest autosave stands in);
    stopped, the world goes in as Left off here.
  - If a server crashed, its next start picks up the newest autosave instead of the world as of
    the last stop, and History says so.
- **Older Factorio:** Factorio can't open a world saved in a newer version, not even a newer
  patch release. If a server's world was saved in a newer Factorio than it's about to run (its
  template went back a version), FSM keeps that world as a save and starts from the newest of
  the server's own saves and archived autosaves that can be opened, and says so on the
  server. Without one, the server isn't started. Restoring a save that's too new is refused.
- **Map generation:** the in-game map-generation sliders — resource frequency/size/richness (iron,
  copper, coal, stone, uranium, oil), water, trees, enemy bases, cliffs, starting-area size,
  peaceful mode and map seed — set when creating a server (from its template's World Gen Preset or
  by hand); a server's page has no map settings, since they only matter for its first world. Written to `config/map-gen-settings.json` only when you customize it, and applied to the
  **next new map generated** (for example, on first start with no save); doesn't
  alter an existing world. `map-settings.json` (pollution/evolution/expansion) is left to the image's
  version-matched example — Factorio validates it strictly against the exact binary version, so a
  hand-written one isn't safe.
- **Game modes:** each server is **Vanilla**, **Space Age**, **Space Age — without Quality**,
  **Vanilla + modded** or **Space Age + modded** (chosen when creating a server). The mode drives which map-gen sliders show — Vanilla is Nauvis-only; the Space Age
  modes show curated **per-planet** resource sliders (Nauvis, Vulcanus, Gleba, Fulgora, Aquilo) —
  and sets which bundled expansion mods are enabled on next start. The two **+ modded** modes name
  which base a custom mod set sits on while leaving the mod list itself to whatever owns it (a
  Server Template, or an uploaded save's header); servers created before those existed show as **Modded**
  and keep working. For a modded server, a **Detect resources from mods** button
  runs the mod set once (`get_map_exchange_string` → parsed to JSON) to populate **dynamic sliders**
  for that mod set's actual resource controls.
- **Bundled mods are read from the image, not hardcoded:** which expansion mods a mode enables is
  derived from the **dependency graph in the image's own `info.json` files**, read once per image
  and cached. This is not incidental — it's the difference between working across Factorio releases
  and breaking on each one:

  | | `space-age` requires |
  | --- | --- |
  | **2.0.x** | `base`, `elevated-rails`, **`quality`** (hard) |
  | **2.1.x** | `base`, `elevated-rails`, **`recycler`**, and `+ quality` (optional) |

  So on 2.1 the new `recycler` mod is enabled automatically — nothing in this repo names it — while
  on 2.0 the manager knows "Space Age without Quality" is impossible (`quality` comes back through
  the closure) and **refuses it with an explanation** at start / Test & Create, rather than letting
  the container die on `Missing required dependency quality >= 2.0.0`. The mode picker greys the mode out
  when the selected Factorio version can't run it. A future release that splits out another mod
  needs no code change here.
- **Map preview:** when creating a server, and on a World Gen Preset, a **Preview map** button renders a PNG of
  your current (unsaved) settings via a throwaway Factorio one-shot (`--generate-map-preview`, using
  the server's mods) — click the thumbnail to expand it full-res, or reroll the seed. On Space Age
  modes you get a preview **per planet**, each rendered with that planet's own surface settings.

  > The modded map-gen paths (dynamic sliders, modded previews) are marked **Experimental** in the
  > UI: they depend on each mod set exposing sane map-gen controls, and are not guaranteed to work
  > with every mod set.
- **Map exchange strings:** when creating a server, paste a `>>>…<<<` string from Factorio's in-game
  map generator to **import** it — decoded to JSON by Factorio's own parser in a one-shot (needs the
  same version + mods), which populates the sliders and attaches version-correct map settings — or
  pull one from a save.
- **World Gen Presets:** each Server Template has its own named, reusable world settings (e.g.
  "all ores at 300%") on its **World Gen Presets** tab, next to Factorio's built-in presets, which
  are locked and can be cloned. The editor asks Factorio which planets and sliders the template's
  mods define, including planets added by mods, and previews load those mods without needing a
  server. All planets preview at once on a large screen; a change redraws only the planets it
  affects. A preset can **lock a seed**, so every server made from it starts with that seed; it
  notes when mods, version or settings changed since. Presets are **exportable/importable** as JSON.
- **Server settings:** the Config tab's form covers the common `server-settings.json` fields, and
  **Advanced → Edit game settings as JSON** covers the rest (the password stays out of the JSON).
  Only the fields a server sets are stored, so the rest keep tracking its template and the global
  settings. A server's name, description, DNS and delete are on its **General** tab.
- **Restarts:** a running server that needs a restart to pick up a change shows **Restart
  pending** with the reason; restart it, or every server that's waiting. Three switches, on by
  default, restart a server by itself: **Auto-restart on settings change**, **for
  new template versions** and **for game updates**. They're set on Global Config, a Server Template
  or a server, like other config. An empty server restarts at once; otherwise players get a
  countdown in chat (5 minutes by default) that can be delayed or canceled and survives a manager
  restart. **Restart in 5 minutes** on a server's page, or on a template's dashboard group, starts
  one by hand. Each restart is recorded in the server's History and in the notifications.
- **Whitelist & admin list:** global, per-template and per-server player whitelists and admin
  lists. Each effective list is written to `server-whitelist.json` / `server-adminlist.json`
  on start; an empty whitelist leaves the server open. Applies on next start/restart.
- **Factorio version:** each Server Template picks its version on its **General** tab: with **Automatic
  updates** on it follows **Stable** or **Experimental**, and with it off it stays on one version
  (e.g. `2.0.55`), as a tag of the **Factorio image repository** (FSM Settings → Advanced). Its
  servers run the exact version recorded on the template, so a start or a crash can't bring in an
  untested release. Servers don't pick their own version.
- **Updates:** on their schedules (every 30 minutes by default; FSM Settings → Advanced → Schedules) FSM checks each published Server Template, and GitHub for a new FSM release.
  - **Factorio:** a template that follows **Stable** or **Experimental** moves to a new release once
    its mods load in it, and its servers restart according to their **Auto-restart for game
    updates** setting. A release its mods don't support is held, with the reason on the template.
    A template without mods moves straight away.
    To keep a template on one version, turn **Automatic updates** off.
  - **Mods:** newer releases of a template's mods that fit its Factorio version are flagged on the
    template. **Make an update draft** opens a draft with them, its note filled in as "Updating
    mods", ready to test and publish. While the template already has a draft, the button is greyed
    out. **Ignore mod updates**, next to the template's name and description, stops the flag. Like
    the rest of the template, it's changed in a draft and takes effect when the draft is published.
  - **Factorio images:** each version is a Docker image of about 400 MB, and each new Stable or
    Experimental release leaves the old one behind (one that loses its last name shows as orphaned
    on the host). FSM downloads the default Server Template's image when it starts, if it isn't
    here yet, so the first new server doesn't wait for it, and keeps it. Any other image is unused
    once no server or template draft names it and no container runs from it, so a Server Template
    nobody uses (such as a built-in Experimental one) doesn't
    keep its image; it downloads again when a server is made from it or it's tested. FSM removes unused images on each update check, and **Clean up old
    images** (FSM Settings → Advanced → **Factorio images**) removes them right away and shows
    the space it frees. Each clean-up also removes empty Docker volumes left behind by short-lived
    containers: only ones Docker made for a container (not named ones), that no container uses
    and that hold nothing, so another program's data on the same host is never touched. The
    Factorio images section counts the leftover volumes, and **Clean up old images** works when
    there are only those. FSM now removes these volumes with their containers. Before naming an image after an exact Factorio
    version, FSM checks the version stored in it, so a pinned template never runs another one.
- **Server Templates** (`/modpacks`): named, reusable setups that servers follow: mods, Factorio
  version, base game, World Gen Presets and config. Every server on a template mounts its mods
  folder (`ModPacks/<folder>/mods` in the data directory), so they share its mods and mod settings.
  - **Drafts:** a template is changed in a draft and published with a note. Publishing needs every
    mod downloaded and, when the mods, mod settings or Factorio version changed, a passed test on a
    temporary server. Servers pick up a published version at their next start; its restart
    switches apply at once. Each template's **History** lists its published versions.
  - **Mods:** search the Mod Portal and add mods with one click; the mods they need are offered.
    Mods download a few at a time with progress, retry, resume, cancel and a download history.
    Upload unpublished mod `.zip`s (never looked up or updated from the portal), import a mod list
    from a save, or **import/export** a template as a JSON manifest (without player lists or the
    game password). A clone or draft copies the mod files, so nothing downloads again.
  - **Built-in templates:** Base Game and Space Age, each Stable or Experimental. Their official
    expansion mods ship with the game data (Space Age needs the DLC) and are only enabled in
    `mod-list.json`, never downloaded. Built-ins keep their name, mods and version; you can give
    them presets and config, **Reset** them, or **Clone** one to change the rest.
  - **Bookmarked Mods:** a built-in template holding every mod bookmarked on the Factorio.com
    account's [mod portal](https://mods.factorio.com) and the mods they need. On its schedule
    (FSM Settings → Advanced → Schedules, hourly by default), a minute after FSM starts and after
    the account is saved, FSM reads the bookmarks; when they differ, it puts them into the
    template's draft with a note of what was added and removed. Test and publish the draft to use
    them. Mods the portal doesn't have are left out and listed; **Check bookmarks now** on the
    template runs it straight away.
  - A server's **General** tab shows its template, its Factorio version and **Change template…**.
    Its **Mods** tab lists its mods read-only, in **Built-in** and **Mods**, with **Open
    template**. A server left with its own copy of an earlier version's mods (or none, from an
    older FSM) says so, and **Follow this template again** on General links it back.
  - A template can't be deleted while a server runs on it.

### Mods: why the Mod Portal API (not `UPDATE_MODS_ON_START`)

The manager downloads mods directly via the [Factorio Mod Portal API] instead of relying on the
image's `UPDATE_MODS_ON_START`. This lets it **validate a mod name and surface download failures
in the UI before the container starts**, rather than discovering a bad mod from a crash loop in
container logs, and gives deterministic control over versions. Tradeoff: more code, and we handle
mod-portal auth ourselves. Adding a mod offers the mods it needs; a mod with no pinned version
downloads its latest release for the template's Factorio version.

[Factorio Mod Portal API]: https://wiki.factorio.com/Mod_portal_API

---

## Translations

Every word FSM shows is in a strings file, so FSM can be translated without touching its code:

- `frontend/src/i18n/en.json`: the pages, buttons, messages and help text.
- `backend/src/i18n/en.json`: errors, History lines, the restart countdown players see in chat,
  and the descriptions of the built-in Server Templates and World Gen Presets.

To add a language, copy both files to `<code>.json` (for example `de.json`), translate the values
and keep the keys, then add the code to `LANGUAGES` in `frontend/src/i18n.ts` and
`backend/src/lib/i18n.ts`. It then shows in FSM Settings → Language and dates. Keep each
`{{placeholder}}` and `<c1>…</c1>` tag: they're the values and the bold or code parts of a
sentence. A key ending in `_one` or `_other` is the singular or plural form; a language with more
forms adds its own (`_few`, `_many`), as [i18next](https://www.i18next.com/translation-function/plurals)
describes. `node --test scripts/i18n-keys.test.mjs` checks that every language has English's keys,
placeholders and tags.

History lines are stored as a key and values, so they're shown in the language chosen now; lines
from before FSM had translations, and template History notes, stay as they were written. A change
of language reaches the built-in templates' names and descriptions at FSM's next start. Logs stay in
English.

## Local development

Host-mode development (both options below that run Node directly) expects the Node version
pinned in [`.nvmrc`](.nvmrc) — run `nvm use` / `fnm use` from the repo root first.

### Option 1 — Dev stack in containers (hot reload)

The easiest path — nothing to install on the host:

```bash
docker compose -f docker-compose.dev.yml up   # run from the repo root
```

Both services run from bind-mounted source with live reload (backend via `tsx watch`,
frontend via Vite HMR). The first `up` runs `npm install` into named volumes (slow once,
fast after). The backend drives the host Docker daemon and joins `factorio-net`, so RCON
works over the Docker network — same wiring as production. Open **http://localhost:5173**
(default login `dev`). Run it from the repo root so the data dir resolves correctly.

### Option 2 — On the host (no containers)

[`scripts/init.sh`](scripts/init.sh) runs `npm install` in both `backend/` and `frontend/` in one
step (requires Node to already be on `PATH` — see `.nvmrc` above):

```bash
./scripts/init.sh
```

```bash
# Backend (API on :8080). RCON_MODE=loopback so it reaches the published RCON ports.
# NB: the backend reads env vars directly — it does NOT load .env; pass them inline.
cd backend
ADMIN_PASSWORD=dev RCON_MODE=loopback DATA_DIR=$PWD/data npm run dev

# Frontend (Vite dev server on :5173, proxies /api → :8080)
cd frontend
npm run dev
```

> ⚠️ **Host mode breaks once a Factorio container has written to the data dir.** The Factorio image
> runs as `PUID`/`PGID` `845` and chowns the files it creates (config, saves, mods) to that uid. A
> backend running on the host as *you* then gets `EACCES` on those paths. This only affects Option 2
> — in the dev stack and in production the backend runs as root inside a container. Either use
> Option 1, or `sudo chown -R $USER` the data dir between runs.

To seed an isolated History preview, use a playable Factorio save ZIP and a new data directory.
From `backend/`, run `node --import tsx scripts/seed-history.ts /path/to/world.zip /path/to/preview-data`.
Start the manager with `DATA_DIR` pointing to that directory, `LISTEN_HOST=127.0.0.1` for a
loopback-only preview, and open the server URL printed by
the seed script. The fixture uses one world for all 17 checkpoints across four runs.
Append `--saves` to seed the Saves tab with an upload, a manually created save, and both kinds of
backup. The selected file initially matches autosave #17. This fixture uses the same server page,
API and on-disk save files as a regular server.

Typecheck, test and build:

```bash
cd backend  && npm run typecheck && npm test   # node:test
cd frontend && npm run typecheck && npm test && npm run build   # vitest + jsdom
```

[`scripts/typecheck.sh`](scripts/typecheck.sh) and [`scripts/run-tests.sh`](scripts/run-tests.sh)
run `npm run typecheck` / `npm test` in both `backend/` and `frontend/` in one step (neither runs
the frontend build):

```bash
./scripts/typecheck.sh
./scripts/run-tests.sh
```

Frontend tests run components for real under jsdom — which has no `EventSource`, so the log
viewer's tests stub it and drive `ended` / `error` by hand. That makes reconnect behaviour
(including its backoff) deterministic and assertable without a network or a container.

### Frontend icons

Use Material UI icons from `@mui/icons-material` for new UI icons. Import each
component from its own module, as in the Settings field help:

```tsx
import InfoOutlined from '@mui/icons-material/InfoOutlined';
```

Pass an icon to `Button` with `icon={<InfoOutlined fontSize="inherit" />}`. For an
icon-only button, add `iconOnly` and give it an accessible name that describes its action
(for example, `aria-label="Help for autosave slots"`). AGENTS.md lists the other shared
building blocks.

### Releases

Reviewed changes release directly from their merge commit when they alter a shipped runtime
surface. Runtime changes create patch releases, additive database migrations create minor
releases, and breaking contracts require a manually reviewed one-step MAJOR increase. Changes
limited to documentation, tests, CI, and maintainer tooling publish no release.

```bash
# Read-only local preview of a committed branch:
git fetch origin main --tags
node scripts/version-policy.mjs --base origin/main
```

`.github/workflows/release.yml` is the serialized main-merge coordinator. After acquiring its
repository-wide lock it re-fetches tags, recalculates the version, verifies the merged pull
request still has a current non-author maintainer approval, and reruns backend tests, frontend
tests/build, and Unraid template validation. Only then does it create an annotated tag on the
exact merge SHA and publish `1.2.3` / `1.2` / `1` / `latest`, stamping version `1.2.3` into
the image. GitHub generates the Release notes from pull requests merged since the prior tag.

To reconcile an interrupted release, run the release workflow from `main` and enter the full
SHA of the original main commit. The workflow verifies the commit against main's first-parent
history before running the coordinator. If a newer release already exists, reconciliation publishes
only the older immutable version alias and GitHub Release; it never moves `latest`, major, or minor aliases backward. If
invalid policy somehow reaches `main`, the workflow emits a prominent summary and stops before
creating a tag, Docker image, or GitHub Release.

Every push to `main` may still publish `edge` and `main-<short-sha>` for testing. `latest` — which
the Unraid template tracks — moves only after a calculated release passes the coordinator.

For development builds on Unraid, set the manager's **Repository** to
`brennanwoodbury/factorio-stack-manager:dev`. To test changes on `scratch-pad`, use
`brennanwoodbury/factorio-stack-manager:scratch`. Apply once, then use the normal container
update action for subsequent builds. In Compose, set `FSM_TAG` in `.env` to `dev` or `scratch`
and run `docker compose up -d --pull always manager`. The manager reports
`dev-<commit SHA>` or `scratch-<commit SHA>` for the build you pulled. **FSM Settings** shortens the
commit, with all of it on hover, and shows the tag beside it.

#### Where the version number comes from

`.version` holds only the manually controlled major:

```
MAJOR=1
```

The MAJOR may remain unchanged or increase by exactly one. Decreases and skipped values fail CI.
A bump is reviewed in the pull request that made it necessary, so `MAJOR=2` and its documented
upgrade path land in the same diff where a reviewer sees them together.

Minor and patch are derived from the latest reachable valid `vMAJOR.MINOR.PATCH` tag and the
detected change. A runtime change after `v1.0.0` becomes `v1.0.1`; an additive migration after
`v1.0.7` becomes `v1.1.0`; the next runtime change becomes `v1.1.1`; and a manual `MAJOR=2`
becomes `v2.0.0`. Malformed tags are ignored and versions compare numerically.

Tags are the authoritative shipping record, so CI never commits version changes back to `main`.
The private package manifests remain at neutral `0.0.0`; the tag and Docker build's
`APP_VERSION` are what the application reports at runtime.

#### The version policy check

On every pull request, `scripts/version-policy.mjs` reports the detected release class, the files
and rules responsible, the predicted version, and any policy violation:

| Detected change | Release class |
| --- | --- |
| Manual one-step MAJOR increase | major, resetting minor and patch to zero |
| One-way migration (`backwardCompatible: false`) | major; rejected without the manual increase |
| Removed environment variable or Unraid `Config` target | major; rejected without the manual increase |
| Changed default game/RCON port range or moved data mount | major; rejected without the manual increase |
| Appended additive migration (`backwardCompatible: true`) | minor, resetting patch to zero |
| Runtime source, production assets, dependencies, Docker/Compose, or Unraid runtime config | patch |
| Documentation, tests, workflows, development Compose, or `scripts/` tooling alone | no release |

Schema changes must append the next numbered migration and explicitly declare
`backwardCompatible`. Editing an existing migration, changing schema without a migration, or
adding a one-way migration without the next MAJOR fails the check. Release-only package version
fields and the Unraid release-history link are normalized away so maintaining that metadata does
not create a false patch release.

See [UPGRADING.md](UPGRADING.md) for the tag policy, rollback procedure, and what counts
as a breaking change.

### Continuous integration

`.github/workflows/ci.yml` runs the backend (typecheck + `node:test`), frontend (typecheck +
Vitest + Vite build), Unraid/template validation, version policy, impact validation, and policy
unit tests. On `scratch-pad`, all six checks must pass on the proposed merge. BrennanWoodbury
and OccamsChainsaw42 can then merge their own PRs. Pull requests into `development` follow the
same review and CI policy as `main`, including code-owner review and a current non-author
maintainer approval. Community Applications serves
`templates/*.xml` and `ca_profile.xml` straight from `main`'s raw URLs, so a malformed template
is live the moment it merges. On pushes to `main`, CI additionally builds and publishes `edge` and
`main-<short-sha>`.

After a passing push build, each preview branch uploads the manager image as a seven-day CI
artifact. The **Publish preview image** workflow on `main` checks the source run, image revision
and current branch tip, then publishes `:scratch` from `scratch-pad` or `:dev` from `development`.
For a transient publishing error, rerun the publisher while the artifact is available and the
source commit is current. If the artifact expired, rerun all jobs in the current branch's CI run.

Set the repository variable `DOCKERHUB_IMAGE` to the image repository. For registry access,
configure the `dockerhub-publish` GitHub environment to allow only the branch named `main`.
Store `PUBLISH_DOCKERHUB_USERNAME` and `PUBLISH_DOCKERHUB_TOKEN` as environment secrets.
The token needs access to publish images and update the Hub overview. The preview builds use
GitHub artifact storage. Forks can omit the image variable to skip the optional image jobs.

When `DOCKERHUB.md` changes on `main`, `.github/workflows/dockerhub-description.yml` publishes its
installation-focused documentation as the Docker Hub repository overview using that same image
variable and credentials. It stays below Docker Hub's 25 KB limit while linking back to this full
README. The action is pinned to an immutable commit so an upstream tag cannot silently change what
runs with the token. CI checks the size and rejects relative links that Docker Hub cannot resolve.

---

## Architecture / data model

```
frontend/  React SPA (built and served by the backend in production; vitest + jsdom tests)
backend/
  src/
    config.ts            env-driven config
    db/                  node:sqlite + schema + migrations + repos
    services/
      portAllocator.ts   atomic game/RCON port allocation (unit-tested)
      dockerService.ts   create/start/stop/remove Factorio containers + one-shot probes (dockerode)
      dnsService.ts      Cloudflare SRV records + shared host A record
      dnsSettings.ts     DNS config persisted in the DB (not env)
      rconService.ts     pooled RCON connections (loopback / docker network)
      serverFiles.ts     per-server data dir, saves, server-settings.json, mod-list.json
      saveInspect.ts     read a save's version + mod list straight from its header (no boot)
      imagePulls.ts      Factorio image downloads: one at a time per image, with their progress
      imageProfile.ts    bundled mods + dependency graph read from the Factorio image (cached)
      modService.ts      Mod Portal API downloads
      modpackService.ts  Server Template registry (stored as modpacks)
      templateDrafts.ts  template drafts: changes, publish, reset
      packMods.ts        a template's mod folder: downloads, uploads, mod updates
      draftTest.ts       test servers for template drafts and new servers
      builtinTemplates.ts built-in templates (base game, Space Age, Bookmarked Mods)
      mapGenTemplateService.ts  World Gen Presets
      globalDefaults.ts  cascading config: server, then template, then global
      factorioAccount.ts the single global Factorio.com account
      serverManager.ts   lifecycle + wizard/draft orchestration (ties it all together)
    jobs/                each on a cron schedule (lib/schedule.ts)
      ddns.ts            public-IP lookup, and A-record sync with DNS on
      templateUpdates.ts move templates to new Factorio releases, flag mod updates
      bookmarks.ts       Bookmarked Mods: bookmarks → the template's draft
      restarts.ts        pending and automatic restarts with in-game countdowns
      playTime.ts        read each running server's in-game time
      updateCheck.ts     check GitHub for a newer FSM
      telemetry.ts       anonymous usage ping
    routes/              REST API (auth, servers, global, mods, modpacks, mapgen-templates, system)
  test/                  node:test — port allocator, drafts, save headers, image profiles
```

**SQLite tables:** `servers` (identity/config, including the `lifecycle` draft/active column and
`draft_state_json`), `port_allocations` (atomic port registry, PK `(kind, port)` makes
double-allocation impossible), `dns_records` (Cloudflare record bookkeeping for reconcile/cleanup),
`modpacks` / `modpack_mods` (Server Templates and their drafts), `map_gen_templates` (World Gen
Presets), `server_events` / `restart_events` / `template_events` (History), `kv` (singletons like last public IP / host
A-record id). Schema changes ship as numbered migrations applied on boot.

### Draft lifecycle

Every server row carries a `lifecycle` of `draft` or `active`. A wizard run creates the row up
front as a `draft` — with real ports reserved and a placeholder subdomain (`__draft_<id>`) — and
stores wizard progress in `draft_state_json`. The repository's `list()` filters on
`lifecycle='active'`, which is the single choke-point keeping drafts off the dashboard and out of
DNS. Finalizing flips the row to `active` and assigns the real subdomain; discarding it deletes
the row and releases its ports. Drafts don't expire.

### API keys for agents

In **FSM Settings → API keys**, choose a name and access level. Copy the
secret when it appears. FSM stores its hash and lists only the key’s name, access,
ID, and creation time. Each key applies to every active server in this manager.

| Access | Allowed operations |
| --- | --- |
| Read only | List servers, read server details and status, and read manager and container logs, including live streams and retained manager archives. |
| Read and write | All read operations, plus start, stop, or restart a server, set manager debug capture, and edit `name`, `description`, `maxPlayers`, or `autoRestart` with `PATCH /api/servers/:id`. |

Other operations require a human session, including key management, credentials, RCON commands,
log retention, and deleting servers or saves. FSM records the key’s name and ID on write requests.
Revoking a key rejects future requests and disconnects its live log viewers.

Send the secret in the `Authorization: Bearer` header. With `FSM_URL` set to your manager’s
base URL and `FSM_API_KEY` set to the issued secret, a read-only client can discover servers
and fetch the full container log for a returned `SERVER_ID`.

```sh
curl --fail-with-body -H "Authorization: Bearer $FSM_API_KEY" "$FSM_URL/api/servers"
curl --fail-with-body -H "Authorization: Bearer $FSM_API_KEY" "$FSM_URL/api/servers/$SERVER_ID/logs/active"
```

This request enables ten minutes of manager debug capture with a write key.

```sh
curl --fail-with-body -X PUT -H "Authorization: Bearer $FSM_API_KEY" \
  -H 'Content-Type: application/json' -d '{"mode":"timed","duration":10,"unit":"minutes"}' \
  "$FSM_URL/api/system/manager-logs/debug"
```

An invalid or revoked key returns `401`. A valid key used outside its permissions returns `403`.

### REST API

Paths below are relative to `/api`. The web UI uses a session cookie. API keys can access the
operations listed above.

| Method | Path | |
| --- | --- | --- |
| POST | `/auth/login` `/auth/logout` · GET `/auth/me` | auth |
| GET/POST | `/system/api-keys` | list keys or create a key (human session) |
| DELETE | `/system/api-keys/:id` | revoke a key (human session) |
| GET | `/system/status` | FSM version and image tag, docker/dns/ddns health + port capacity |
| GET/POST | `/system/notifications` | Notification History, newest first / add a notification: `{ kind: error\|success\|info, message }` (human session) |
| GET | `/system/factorio-image?tag=` | what an image supports: version, bundled mods, unavailable game modes; while it isn't here, how far its download is and why the last one failed |
| POST | `/system/factorio-image/download` | `{tag}`: start downloading an image that isn't here; answers right away |
| GET/POST | `/servers` | list (active only) / create directly |
| GET/POST | `/servers/draft` | list in-progress drafts / start a new one |
| GET/PATCH/DELETE | `/servers/draft/:id` | draft state (resume) / patch wizard state / abandon |
| POST | `/servers/draft/:id/save` | upload a save; returns its version + mods from the header |
| GET | `/servers/draft/:id/test-create` | **SSE** — boot once and stream the result (Test & Create; `create=0` tests only) |
| POST | `/servers/draft/:id/finalize` | promote draft → active (allocates subdomain + SRV) |
| GET/PATCH/DELETE | `/servers/:id` | detail / update / delete |
| POST | `/servers/:id/{start,stop,restart}` | lifecycle |
| GET | `/servers/:id/status` | live state + players |
| GET | `/servers/:id/events` | the server's History: what happened, when, and who did it |
| GET | `/servers/:id/logs` | container logs (one shot) |
| GET/HEAD | `/servers/:id/logs/active` | inline plain-text snapshot of all retained current-container logs |
| GET | `/servers/:id/logs/download` | text file of all available logs from the current container |
| GET | `/servers/:id/logs/stream` | **SSE** — live container log stream (scrollback + follow) |
| GET/PUT/PATCH | `/servers/:id/settings` | read effective settings, replace overrides, or update selected fields |
| POST | `/servers/:id/settings/reset` | reset a cascading server setting to its global default |
| GET/PUT | `/servers/:id/mapgen` | this server's map-gen-settings (new-map generation) |
| POST | `/servers/:id/mapgen/{import,export,baseline,preview}` | exchange-string import/export · mod-detected sliders · render a preview PNG |
| GET/POST/PATCH/DELETE | `/mapgen-templates[...]` | map-gen template registry (list/create/edit/delete) |
| POST/GET | `/mapgen-templates/{import,from-server}` · `/:id/export` | import / snapshot / export a template |
| GET/PUT | `/servers/:id/{whitelist,adminlist}` · `/global/{whitelist,adminlist}` | per-server / global whitelist + admin list |
| GET/PUT | `/global/factorio` | the global Factorio.com account (mods + public listing) |
| GET/PUT | `/global/defaults` | read or update cascading server defaults |
| GET/PUT | `/global/display` | how dates and times are shown: `{ clock: auto\|12\|24, date: auto\|iso\|dmy\|mdy\|long, relative }` |
| GET/PUT/PATCH | `/global/advanced-settings` | read global Factorio settings, replace overrides, or update selected fields |
| GET | `/global/images` | Factorio images nothing uses |
| POST | `/global/images/clean-up` | remove every unused Factorio image now; returns how many and the space freed |
| GET/PUT | `/global/dns` · POST `/global/dns/test` | Cloudflare settings / test connection |
| GET | `/servers/:id/restore-points` | the Saves tab: current world, timelines (trees), runs, autosaves, points, Undo, disk use |
| POST | `/servers/:id/restore` · `/restore/undo` | restore `{ point: {serial}\|{save}, expected? }`; undo the last restore |
| POST | `/servers/:id/restore-points/{upload,new-world}` | upload a save as a tree (`switch` plays it now); make and play a new world |
| PUT | `/servers/:id/history/:serial/pinned` | pin an archived autosave so it never ages out (`{ pinned: true }`), or unpin it |
| PATCH | `/servers/:id/{restore-points/:name,runs/:runId,trees/:treeId}` | notes on points and runs; tree name and note |
| GET/DELETE | `/servers/:id/{runs/:runId,trees/:treeId}[/delete-summary]` | what deleting a branch or tree frees; delete it |
| GET | `/servers/:id/trees/:treeId/export` | a timeline as one zip (`timeline.json`, `saves/`, `autosaves/`) |
| POST | `/servers/:id/trees/import` | add a timeline from an export (multipart `file`); the server keeps playing what it plays |
| POST | `/servers/:id/keep-only-this-branch` | delete everything in the current timeline off the path to the branch being played |
| GET/POST/DELETE | `/servers/:id/saves[...]` | list / upload / create / download / delete saves. The older restore routes (`/saves/:name/restore`, `/history/:serial/restore`) still work and restore the new way, taking an optional `reason`; the hold-release routes answer 410 (delete the branch instead) |
| POST | `/servers/:id/saves/capture` | Save now: capture the current world as a restore point |
| GET | `/servers/:id/events` | the server's History, newest first, with who did each |
| POST | `/servers/:id/backups` | Save now, as `/saves/capture`: `{ saveName? }` names the save (default `saved-<time>`) |
| GET/POST/DELETE | `/servers/:id/backups[/:name[/download\|/restore]]` | answer 410: old backups are ordinary saves now, each a timeline of its own; use the saves routes |
| GET/PUT | `/servers/:id/mods` | get / apply mod list |
| POST | `/servers/:id/mods/{upload,update,deleteAll}` · GET `/mods/export` | mod ops |
| GET | `/mods/search?q=` | search the mod portal catalog |
| GET/POST | `/modpacks` · `/modpacks/import` · `/modpacks/from-server` | list / create / import / snapshot |
| GET/PATCH/DELETE | `/modpacks/:id` | detail / update / delete |
| GET/POST | `/modpacks/:id/worldgen` · `/modpacks/:id/preview` | planets and map sliders the pack defines / preview with its mods |
| PUT/POST/GET | `/modpacks/:id/{mods,apply,apply-all,export}` | edit / apply / re-apply / export |
| POST/DELETE | `/modpacks/:id/draft` | open the template's draft / discard it |
| GET/POST/DELETE | `/modpacks/:id/test` | the draft's test server: status / start / stop |
| POST | `/modpacks/:id/{publish,reset,clone}` | publish a draft with a note / reset a built-in / clone |
| GET | `/modpacks/:id/history` | published versions |
| POST | `/modpacks/:id/mod-updates/draft` | a draft with the mod updates found |
| GET/POST | `/modpacks/:id/bookmarks` · `/modpacks/:id/bookmarks/check` | Bookmarked Mods: last check / check now |
| POST | `/servers/:id/rcon` | run an RCON command |

---

## Error handling

Realistic failure modes return structured JSON errors (`{ error: { code, message } }`):

- **Port pool exhausted** → `409 PORT_POOL_EXHAUSTED`
- **Duplicate subdomain** → `409 DUPLICATE_SUBDOMAIN`
- **Cloudflare API failure** → `502 CLOUDFLARE_ERROR` (server creation is rolled back so no ports
  are left claimed for an unreachable server)
- **Docker daemon unreachable** → `502 DOCKER_ERROR`
- **Container fails to start / bad mod** → surfaced live by **Test and create** when making a server, and via
  the container **logs** endpoint / live log stream afterwards; mod download errors are reported
  per-mod when applying a mod list
- **Game mode impossible on the chosen Factorio version** → `400 VALIDATION` naming the conflict,
  raised before any container starts (see bundled mods above)
- **Save needs a mod we can't fetch** → creation fails with the mod named, *before* any container
  starts. This is deliberate: Factorio does not error on a save whose mods are missing — it drops
  them and hosts the world anyway — so the check has to happen from the save header, not the log
- **Validation** (bad subdomain label, save name, etc.) → `400 VALIDATION`

---

## Troubleshooting

### Can't connect by domain name from the same network as the host

Symptom: `factory1.mydomain.com` connects fine for players **outside** your network, but times
out for anyone on the **same LAN** as the host — including the host itself — while
`<lan-ip>:<port>` still works for them.

This is **NAT hairpinning** (also called NAT loopback/reflection), not a misconfiguration in
this app. The SRV lookup resolves to the single shared host record (see "How the networking
works" above), which is your router's *public* IP. Many consumer routers refuse to route a LAN
client's own traffic back in through their own WAN-facing NAT, so the packets vanish. There's no
DNS trick this app can apply automatically — from the outside, that name should keep resolving
to your public IP for everyone who isn't behind the same router.

Two fixes, in order of preference:

1. **Turn on NAT loopback / NAT reflection in your router**, if it has the option (common on
   pfSense/OPNsense, UniFi, and many ASUS/Merlin routers). Nothing else changes.
2. **Add one local DNS override for the shared host record.** Because every server's SRV target
   is that same record (shown as *Generated host record* on the DNS settings page, e.g.
   `factorio-stack-manager.mydomain.com`), a single override fixes every server at once — you
   don't need one per subdomain. Point it at the host's LAN IP in whatever resolves DNS for your
   network: a Pi-hole/AdGuard Home local entry, a dnsmasq/Unbound override, or your router's own
   DNS server. Depending on what that resolver supports, this might be a plain A-record override,
   a CNAME, or a DNAME redirect — any of them work as long as only the shared host record is
   affected, not the public zone.
3. **No local DNS server? Edit the hosts file on each device that needs it.** This only fixes
   *that one machine* (not every device on the LAN like option 2), and doesn't track a changing
   LAN IP automatically, but it's the fastest fix for a single admin or player machine.
   [`scripts/add-host-entry.sh`](scripts/add-host-entry.sh) (Linux/macOS, run with `sudo`) and
   [`scripts/add-host-entry.ps1`](scripts/add-host-entry.ps1) (Windows, run from an elevated
   PowerShell prompt) add/update the entry idempotently — safe to re-run if the LAN IP changes:

   ```bash
   sudo ./scripts/add-host-entry.sh factorio-stack-manager.mydomain.com 192.168.1.50
   ```

   ```powershell
   .\scripts\add-host-entry.ps1 -HostRecord factorio-stack-manager.mydomain.com -LanIp 192.168.1.50
   ```

   Both take the *generated host record* (not the per-server subdomain) and the host's LAN IP.
   Review a script before running it with elevated privileges, as with any script that edits
   system files.

---

## Security notes

- The UI can start/stop/delete infrastructure — it's gated by a single admin login. Put it behind
  TLS (reverse proxy) and set `FORCE_SECURE_COOKIE=true` for production.
- RCON is never exposed off-host.
- The Docker socket is mounted into the manager (root-equivalent on the host) — treat access to
  the UI accordingly.

---

## License

[MIT](LICENSE).

Factorio itself, the Space Age expansion and the official expansion mods are not covered by
this licence — they're Wube Software's, require your own copy of the game, and are used here
through the [factoriotools](https://hub.docker.com/r/factoriotools/factorio) image. Nothing in
this project redistributes game assets.
