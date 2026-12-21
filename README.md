# Factorio Stack Manager

Factorio Stack Manager (FSM) is a self-hosted web app that runs **many Factorio dedicated servers
on one home machine** behind an ordinary home router. Players reach each server at its own name,
such as `factory1.mydomain.com`, with **no port number to type** and **no reverse proxy**: DNS
**SRV records** do the routing. DNS is optional; without it players connect by `IP:port`.

FSM runs as one container and starts each Factorio server as a container of its own, through the
Docker socket.

Already running it? [UPGRADING.md](UPGRADING.md) covers which image tag to follow, how to roll
back, and what changes under you. More documents are listed under [More docs](#more-docs).

## How the networking works

Factorio (1.1.67 and newer) looks up a DNS SRV record when a player enters a name. For
`factory1.mydomain.com` it asks for:

```
_factorio._udp.factory1.mydomain.com   SRV   0 0 <gamePort>   factorio-stack-manager.mydomain.com
```

and connects to `factorio-stack-manager.mydomain.com:<gamePort>` over UDP. So:

1. **One SRV record per server**, which FSM makes, updates and removes. Its target is always the
   same host name (an SRV target must be a name, not an IP or a CNAME), and its port is that
   server's own game port.
2. **One shared host record** points at your public IP. A home IP changes, so FSM keeps that one
   record up to date (DDNS), and every server follows it.
3. **Ports are never translated.** You forward one range of UDP ports on your router once, by hand.
   FSM gives each server a port from that range and uses the same number everywhere: on the router,
   on the host, inside the container and in the SRV record. That's what keeps Factorio's public
   server list and NAT punch-through pointed at a port players can reach.

**RCON** (Factorio's admin console) is separate: it has its own port range, is published only on
the host's `127.0.0.1`, and FSM reaches it over Docker's network (or `127.0.0.1` on host
networking). It's never forwarded and never in DNS.

> Factorio older than 1.1.67 doesn't look up SRV records. Players on it have to type
> `<host record>:<port>`.

### LAN discovery (Browse LAN games)

A server with **LAN** ticked under Config → Visibility announces itself on UDP port 34196 every
couple of seconds, and Factorio's **Browse LAN games** lists what it hears. A game on a Docker
bridge only announces inside the bridge, so when FSM runs on the host's network it announces those
servers on your LAN for them. Other machines list them and join at `<host's LAN IP>:<game port>`. A
change to the LAN box counts from the server's next start, as in Factorio.

- **Unraid:** Network Type **Host** (the template's default for new installs). The web UI is on
  **Web UI Port (Host network)**, 34190 when it's empty.
- **Docker Compose:** `docker-compose.yml` uses host networking. The web UI is on `WEB_PORT`, 34190
  when it's empty.

Only real LAN interfaces get the announcements: not Docker's (`docker*`, `br-*`, `veth*`), VM NAT
bridges (`virbr*`) or tunnels such as WireGuard. Unraid's `br0` counts, and `shim-br0` on the same
subnet isn't announced on twice. The Visibility row in Config says whether it's on. FSM only sends
to port 34196 and never listens on it, so a Factorio game on the same machine can still browse LAN
games. The game servers themselves stay on `factorio-net` with their ports published as before.

## One-time setup

### 1. Forward a UDP port range on your router

In your router's port forwarding, forward one **unbroken range of UDP ports** to this host's LAN IP,
with the **same** external and internal ports:

| Setting        | Value                                            |
| -------------- | ------------------------------------------------ |
| Protocol       | **UDP**                                          |
| External ports | `34197-34297` (or your `GAME_PORT_RANGE`)        |
| Internal IP    | the host's LAN IP (such as `192.168.1.50`)       |
| Internal ports | `34197-34297` (the same range: don't remap)      |

Don't forward the RCON range. FSM never gives a server a port outside this range, so every server it
makes can be reached. The dashboard shows the ports and the IP to forward them to until you click
**Got it**, and again if either changes. **FSM Settings → Advanced → Notices** brings back notices
you've closed.

### 2. Cloudflare DNS (optional)

Without DNS, players connect by `IP:port`, which each server shows as its **Address**, with a copy
button. They type it into **Connect to address** in Factorio; on your own network they may need
the host's LAN IP instead ([why](#cant-connect-by-domain-name-from-the-same-network-as-the-host)).

To turn on SRV records and DDNS, open **FSM Settings → DNS / Cloudflare** and enter your server
domain, Zone ID and API token. The server domain can be the zone itself (`example.com`) or a name
under it (`games.example.com`). The shared host record is `factorio-stack-manager.<server-domain>`,
and each server is `<server>.<server-domain>`. **Test configuration** checks the unsaved values,
finds the zone's name from its ID and looks for a CNAME in the way, without changing DNS. Once it
passes, turn on **Manage DNS with Cloudflare** and **Save changes**: it works at once, with no
restart and nothing in `.env`. To get the values:

1. Your domain's DNS must be on Cloudflare.
2. Make an API token at **Cloudflare → My Profile → API Tokens → Create Token → Custom token** with
   **Permissions:** `Zone` → `DNS` → `Edit` and **Zone Resources:** `Include` → `Specific zone` →
   *your domain*.
3. The **Zone ID** is in the API section of the domain's Cloudflare overview page (not the Account
   ID). See [Cloudflare's instructions](https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/).

FSM makes DNS-only records and never turns on Cloudflare's proxy (the orange cloud), which can't
carry Factorio's UDP. Saving DNS settings, and every start of FSM, repairs the host record and every
server's SRV record; **Sync DNS now** does it on demand and lists what it fixed.

**FSM looks up your public IP with or without DNS**, to show it in the top bar and in the address
of a server without a DNS name. It asks `https://api.ipify.org` at startup and every 5 minutes, so
that service sees your IP address; FSM sends it nothing else. Change the service or how often under
**FSM Settings → Advanced → Public IP**.

### 3. Install with Docker Compose

```bash
git clone https://github.com/BrennanWoodbury/factorio-stack-manager.git
cd factorio-stack-manager
cp .env.example .env
# edit .env: ADMIN_PASSWORD is the only thing you must set
docker compose pull
docker compose up -d
```

Open `http://<host>:34190` (or your `WEB_PORT`) and sign in with `ADMIN_PASSWORD`.

> **Upgrading an older Compose install?** `docker-compose.yml` now uses host networking, which
> moves the web UI from port 8080 to 34190 unless `WEB_PORT` is set. Read
> [Docker Compose now uses host networking](UPGRADING.md#docker-compose-now-uses-host-networking)
> first, above all if you use a reverse proxy.

To update a Portainer stack that follows `latest`, redeploy it with **Re-pull image** on; pulling
the image alone leaves the old container running. To see the release of the image FSM runs, run
this on the Docker host:

```bash
docker image inspect "$(docker inspect --format '{{.Image}}' factorio-stack-manager)" \
  --format '{{index .Config.Labels "org.opencontainers.image.version"}}'
```

### 4. Or install on Unraid

The image holds the whole app, so it installs like any other Unraid app, from
[`templates/factorio-stack-manager.xml`](templates/factorio-stack-manager.xml). Until it's listed
in Community Applications, add it by hand: **Docker → Add Container → Template → paste the raw
template URL**, or put the XML in `/boot/config/plugins/dockerMan/templates-user/` and pick it from
the template list.

Set **Admin Password**, and **Game Port Range** if you forwarded a different range in step 1.
Everything else has a working default. New installs use Network Type **Host**, so the web UI is on
port **34190** (or **Web UI Port (Host network)**; pick a port nothing else uses) and servers with
LAN ticked show up in Browse LAN games. An install on **Bridge** keeps working, without LAN
discovery: there FSM joins `factorio-net` by itself when it starts, which it needs to reach RCON.
Without that, servers play fine but the console and player list fail with `ENOTFOUND`.

The Factorio servers show in Unraid's Docker tab without templates of their own; manage them from
FSM. They keep running through an FSM update, and if you remove FSM (`STOP_SERVERS_ON_SHUTDOWN`
changes that).

For help with Unraid, use the
[Unraid support form](https://github.com/BrennanWoodbury/factorio-stack-manager/issues/new?template=unraid-support.yml),
which labels the issue `unraid`.

### The data folder

FSM keeps its database and each server's saves, mods and settings in one folder:
`/opt/factorio-tools-manager` with Compose (set `FSM_DATA_DIR` to move it, such as
`$HOME/.factorio-stack-manager`; the old name `FTM_DATA_DIR` still works when `FSM_DATA_DIR`
isn't set), and the **Appdata** path on Unraid.

The Factorio containers run on the host's Docker, so their folders must be given as host paths.
FSM reads its own mounts at startup to find the host path behind its data folder, so any mapping
works, such as Unraid's `/mnt/user/appdata/… → /data`. Compose mounts the folder at the same path
inside and outside anyway. `HOST_SERVERS_DIR` is there only to override what FSM finds.

### Running more than one FSM

Most people need only one FSM. To run a second on the same machine, see
[docs/multiple-fsms.md](docs/multiple-fsms.md).

## Environment variables

FSM reads these when it starts. The **Compose** column says whether `docker-compose.yml` passes a
variable from your `.env` to FSM. For one marked "add it", put it under `environment:` in
`docker-compose.yml` (or a `docker-compose.override.yml`), as `NAME: value`; setting it in `.env`
alone does nothing. On Unraid, add it to the container as a Variable.

| Variable | Default | Meaning | Compose |
| --- | --- | --- | --- |
| `ADMIN_PASSWORD` | required | The web UI's password | passed |
| `JWT_SECRET` | made from `ADMIN_PASSWORD` | Signs sign-in cookies. Set your own (`openssl rand -hex 32`); changing it signs everyone out | passed |
| `FSM_TAG` | `latest` | The FSM image Compose runs: `latest`, a release (`X.Y.Z`), or a test build (`scratch`, `dev`) | Compose itself |
| `FSM_CONTAINER_NAME` | `factorio-stack-manager` | FSM's container name; change it for a [second FSM](docs/multiple-fsms.md) | Compose itself |
| `WEB_PORT` | `34190` | The web UI's port; Compose passes it to FSM as `PORT` | Compose itself |
| `PORT` | `8080` on a bridge, `34190` on host networking | The port FSM listens on. With Compose set `WEB_PORT` instead | from `WEB_PORT` |
| `LISTEN_HOST` | every address | The address FSM listens on, such as `127.0.0.1` to keep the web UI to this machine | add it |
| `FSM_DATA_DIR` | `/opt/factorio-tools-manager` | The [data folder](#the-data-folder), mounted at the same path inside and outside; sets `DATA_DIR` | Compose itself |
| `FTM_DATA_DIR` | — | The old name for `FSM_DATA_DIR`, used when that isn't set | Compose itself |
| `DATA_DIR` | `../data` from source | The data folder as FSM sees it. Compose sets it from `FSM_DATA_DIR`; the Unraid template sets `/data` | from `FSM_DATA_DIR` |
| `DB_PATH` | `DATA_DIR/manager.db` | FSM's database file | add it |
| `HOST_SERVERS_DIR` | found by FSM | The host path of `DATA_DIR/servers`; set it only to override what FSM finds | add it |
| `GAME_PORT_RANGE` | `34197-34297` | The UDP game ports you forwarded | passed |
| `RCON_PORT_RANGE` | `27015-27115` | RCON ports, on `127.0.0.1` only | passed |
| `FACTORIO_IMAGE` | `factoriotools/factorio:stable` | Read once, on first start, as FSM Settings → Advanced → **Factorio image repository** (the tag is dropped); ignored after that | passed |
| `FACTORIO_NETWORK` | `factorio-net` | The Docker network FSM and the servers share | set to `factorio-net` |
| `RCON_MODE` | `network` | How FSM reaches RCON: `network` (in a container) or `loopback` (run from source). On host networking FSM always uses `127.0.0.1` | set to `network` |
| `DOCKER_SOCKET` | `/var/run/docker.sock` | The Docker socket inside FSM's container | add it |
| `PUID` / `PGID` | the image's own (845) | User and group the Factorio containers run as, which own the server files. Compose and Unraid set 845 | passed |
| `STOP_SERVERS_ON_SHUTDOWN` | `false` | Stop this FSM's Factorio servers when FSM stops | passed |
| `SHUTDOWN_STOP_TIMEOUT_SECONDS` | `30` | With the one above on, how long each server gets to save and stop before Docker kills it | add it |
| `RESUME_SERVERS_ON_STARTUP` | `true` | At startup, start servers that were running and whose container isn't | passed |
| `SKIP_DB_BACKUP` | `false` | Update the database without copying it first, which makes the upgrade one-way | add it |
| `UPDATE_CHECK_ENABLED` | `true` | Check GitHub for a newer FSM on its schedule (FSM Settings → Advanced → Schedules); `false` for an offline install | add it |
| `UPDATE_CHECK_REPO` | `BrennanWoodbury/factorio-stack-manager` | The repository the update check asks | add it |
| `TELEMETRY_ENABLED` | `true` | `false` turns [usage statistics](#anonymous-usage-statistics) off and locks the switch; otherwise the switch on FSM Settings → Advanced decides | passed |
| `APTABASE_HOST` | `https://metrics.bwoody.net` | The [collector](https://github.com/BrennanWoodbury/telemetry-collector-aptabase) usage statistics go to | add it |
| `APTABASE_APP_KEY` | `A-SH-8471241288` | FSM's key on that collector (not a secret) | add it |
| `LOG_LEVEL` | `info` | How much FSM prints to its console (`error`, `warn`, `info`, `debug`). FSM Settings → Logs sets what it keeps | passed |
| `FORCE_SECURE_COOKIE` | `false` | `true` sends the sign-in cookie over HTTPS only; set it once FSM is behind TLS | add it |
| `APP_VERSION` | `dev` | The version FSM reports when run from source; images report their own | — |
| `FACTORIO_INSTALL_DIR`, `ICON_DOWNLOAD` | empty, `true` | Read, but not used by this version (meant for blueprint icons) | — |

DNS / Cloudflare isn't set with variables: it's in **FSM Settings → DNS / Cloudflare**, and how your
public IP is checked is in **FSM Settings → Advanced → Public IP**. Both are kept in the database.

### Anonymous usage statistics

Once at startup and nightly, FSM sends one small ping to a self-hosted, privacy-first
[Aptabase](https://github.com/aptabase/aptabase) instance I run, so I have a rough sense of how many
installs exist and how they're set up, and can prioritize fixes for real deployments. Nothing about
server names, domains, players, saves or mods is sent. The ping holds exactly this:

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
| time, session, event name | When it was sent, a new random id for each ping, and the name `heartbeat`, which Aptabase needs |

The collector sees the address the ping comes from, as any website does; it isn't stored as an id
(Aptabase keeps only a hash of it mixed with a value that changes every day). See
[jobs/telemetry.ts](backend/src/jobs/telemetry.ts) for the exact payload and
[telemetry-collector-aptabase](https://github.com/BrennanWoodbury/telemetry-collector-aptabase) for how it's
received and stored.

To stop it, turn off **Send anonymous usage statistics** under **FSM Settings → Advanced**: no more pings
are sent, and it stays off after a restart. Turning it back on resumes the nightly ping. Set
`TELEMETRY_ENABLED=false` to turn it off for good: the switch then shows off and is greyed out.

## What you can do

The top bar has **Servers**, **Server Templates**, **Global Config**, a gear for **FSM Settings**,
and **Feedback**, to report a problem or suggest an idea through a short form on GitHub. It also shows whether Docker can be reached,
your public IP, and how many servers are running, stopped or crash looping.

**New servers.** **New server** offers three ways in. **Quick start** is one page, on the default
Server Template (Space Age (Stable) unless you choose another in FSM Settings → Defaults) and its
default World Gen Preset. **Bring a save** uploads a save from another host: its mods become a new
template, FSM downloads the ones it can find and says which it couldn't, and the save becomes the
world. Going back and uploading a different save starts over: the template made from the first one
is deleted (unless a server uses it by now) and a new one is made from the new save. **Custom** goes step by step: template, world (new, a map exchange string, or one read from
a save), details and settings, then **Test and create**, which boots the server once in a throwaway
container and shows what went wrong (a bad mod, map settings Factorio refuses) before the server
exists. A half-done server waits as a draft on its template's dashboard group, with **Resume** and
**Discard**. Factorio doesn't complain when a save's mods are missing (it drops them and hosts the
world anyway), so FSM reads the mods from the save itself and lists any the template lacks before
you create the server. A server that starts without mods its world uses gets a copy of that world
kept first, and says so.

**Server Templates** hold what servers share: mods, Factorio version, base game, World Gen Presets
and settings. Every server on a template uses its mods folder. A template is changed in a draft and
published with a note; when its mods or version changed, publishing needs a passed test on a
temporary server. Servers pick up a new version at their next start, and each template keeps a
History of its versions. Mods come from the Mod Portal (search, one click, the mods they need
offered) or as uploaded `.zip`s; templates import and export as JSON, without player lists, the
game password or the files of uploaded mods (an imported template says which are missing; upload
each with **Replace file**). The built-ins are Base Game and Space Age (each Stable or Experimental) and
**Bookmarked Mods**, which puts the mods bookmarked on your Factorio.com account into its draft.

**The base game is set on the template.** Its **Built-in Mods** switch Space Age, Quality,
Elevated Rails and Recycler on or off; they come with Factorio (Space Age needs the DLC) and are never
downloaded. Turning one on turns on what it needs, which FSM reads from the Factorio image itself,
so it stays right across releases: on 2.0 Space Age needs Quality, on 2.1 it doesn't. Whether Space
Age is on decides which planets and map sliders a new world offers.

**Worlds and map settings.** A new world's settings come from a World Gen Preset (the template's
own, or Factorio's built-in ones to clone), from sliders, or from a map exchange string. **Preview
map** draws it, one picture per planet; with mods it asks Factorio which planets and sliders they
add (marked **Experimental**). A server's map settings only matter for its first world, so they're
set when you make it. A world is made with only the map sliders its template's mods define: a slider
for something the mods remove (coal under Pyanodons, Aquilo's oil without Space Age) is left out
rather than stopping Factorio.

**Saves and timelines.** A server plays one world, shown on the Saves tab's **Current world** card
with **Save now** and **Download**. Its history is **timelines** of **branches**: each **Upload** and
**New world** starts a timeline, and each **Restore** starts a branch. FSM archives Factorio's
**autosaves** as they're written and keeps the newest 48 per timeline (FSM Settings → Advanced);
**pin** one to keep it. The autosave a branch starts from stays as long as the branch. **Saves** stay until you delete them. A restore stops the server, keeps the
world it was playing as **Before restore**, copies the point into place and starts again; **Undo
restore** puts it back while nothing has been played since. FSM never plays a save directly, so
playing never changes one. **Export timeline** downloads a timeline as one zip that **Import** adds
here or on another FSM. Saves dropped into a server's `saves` folder by hand become timelines of
their own, and backups from releases that had scheduled backups move into saves the first time the
server's Saves tab opens or it starts. Factorio can't open a world saved in a newer version, patch
releases included: when a template goes back a version, FSM keeps the newer world as a save and
starts from the newest one that version can open, and says so; it won't restore a save that's too
new.

**Config and restarts.** Global Config, a template's **Config** tab and a server's **Config** tab
are the same editor: players and the game password, gameplay, autosaves, the whitelist and admin
list, and restarts. A server uses its own value, then its template's, then Global Config's; grey rows
are inherited and **Revert** goes back. **Edit game settings as JSON** covers the rest of
`server-settings.json`. A server that needs a restart to take a change shows **Restart pending**.
Three switches, on by default, restart servers by themselves: on settings changes, on new template
versions and on game updates. An empty server restarts at once; with players on, they get a
countdown in chat (5 minutes by default) that can be delayed or canceled.

**Updates and Factorio images.** A template follows **Stable** or **Experimental**, or stays on one
version with **Automatic updates** off; its servers run exactly the version recorded on it. On a
schedule (every 30 minutes by default), FSM moves templates to a new Factorio release once their
mods load in it, flags newer releases of their mods (**Make an update draft**), and checks GitHub
for a new FSM. Each Factorio version is a Docker image of about 400 MB from the **Factorio image
repository** in FSM Settings → Advanced (`factoriotools/factorio` by default). factoriotools no
longer builds every release, so you can point FSM at another repository built the same way; servers
move to it at their next start. FSM removes images nothing uses after each update check, and
**Clean up old images** does it now.

**History, notifications and logs.** Each server's **History** tab lists what happened to it and who
did it (Admin, an API key by name, or FSM). **FSM Settings → Notification History** keeps the bell's
notifications. A server's **Console** tab has an RCON console and its **Container logs**, followed
live and kept after it stops, with **View full log** and **Download**. **FSM Settings → Logs** does the same for FSM itself, with
debug logging you can turn on for a while to catch a problem.

**FSM Settings** also holds the Factorio.com account every server uses for mod downloads and the
public server list, **Language and dates**, API keys, and **Advanced** for schedules, timings and
limits. Scripts and agents can use FSM with an API key: see [docs/API.md](docs/API.md).

## Troubleshooting

### Can't connect by domain name from the same network as the host

Symptom: `factory1.mydomain.com` works for players **outside** your network but times out for
anyone on the **same LAN** as the host, the host included, while `<lan-ip>:<port>` still works.

This is **NAT hairpinning** (NAT loopback or reflection), not a fault in FSM. The SRV record points
at the shared host record, which is your router's *public* IP, and many home routers won't send a
LAN machine's traffic back in through their own public address. FSM can't fix this in DNS: from
outside, that name must keep pointing at your public IP.

Three fixes, best first:

1. **Turn on NAT loopback (NAT reflection) in your router**, if it has it (common on
   pfSense/OPNsense, UniFi and many ASUS/Merlin routers). Nothing else changes.
2. **Add one local DNS override for the shared host record.** Every server's SRV record points at
   that one record (shown as *Generated host record* on the DNS settings page, such as
   `factorio-stack-manager.mydomain.com`), so one override fixes every server. Point it at the
   host's LAN IP in whatever answers DNS on your network: a Pi-hole or AdGuard Home local entry, a
   dnsmasq or Unbound override, or your router's own DNS. An A record, CNAME or DNAME all work, as
   long as only the shared host record changes, not the public zone.
3. **No local DNS server? Edit the hosts file on each machine that needs it.** This fixes only that
   machine and doesn't follow a changing LAN IP, but it's quickest for one admin or player.
   [`scripts/add-host-entry.sh`](scripts/add-host-entry.sh) (Linux and macOS, with `sudo`) and
   [`scripts/add-host-entry.ps1`](scripts/add-host-entry.ps1) (Windows, from an elevated
   PowerShell) add or update the entry, and are safe to run again when the LAN IP changes:

   ```bash
   sudo ./scripts/add-host-entry.sh factorio-stack-manager.mydomain.com 192.168.1.50
   ```

   ```powershell
   .\scripts\add-host-entry.ps1 -HostRecord factorio-stack-manager.mydomain.com -LanIp 192.168.1.50
   ```

   Both take the *generated host record* (not a server's own name) and the host's LAN IP. Read a
   script before running it with admin rights, as with any script that edits system files.

## Security notes

- The web UI can start, stop and delete servers behind a single admin password. Put it behind TLS
  (a reverse proxy) and set `FORCE_SECURE_COOKIE=true`.
- RCON is never reachable from outside the host.
- FSM has the Docker socket, which is as good as root on the host: treat access to the web UI
  that way.

## More docs

- [UPGRADING.md](UPGRADING.md): image tags, rolling back, and what counts as a breaking change.
- [GitHub Releases](https://github.com/BrennanWoodbury/factorio-stack-manager/releases): what each
  release changed; [CHANGELOG.md](CHANGELOG.md) keeps older notes.
- [docs/API.md](docs/API.md): API keys, every route, and errors.
- [docs/multiple-fsms.md](docs/multiple-fsms.md): a second FSM on the same machine.
- [CONTRIBUTING.md](CONTRIBUTING.md): running from source, how FSM is built, translations,
  releases and CI.
- [MAINTAINERS.md](MAINTAINERS.md): who looks after the project and how changes are reviewed.

## License

[MIT](LICENSE).

Factorio, the Space Age expansion and the official expansion mods are Wube Software's, aren't
covered by this license, and need your own copy of the game. FSM runs them through the Factorio
image repository you choose (FSM Settings → Advanced), [factoriotools/factorio](https://hub.docker.com/r/factoriotools/factorio)
by default. Nothing in this project redistributes game files.
