# Factorio Stack Manager

Run and manage **multiple Factorio dedicated servers** on one Docker host from a
single web interface. Each game server runs as its own sibling container, so it
can keep running while the manager is restarted or upgraded.

The manager includes:

- Server Templates: mods, Factorio version, World Gen Presets and settings shared by a group of
  servers, changed in a draft, tested on a temporary server, then published
- Built-in templates for the base game and Space Age, and one that follows your mod portal bookmarks
- New servers by quick start, from a save brought from elsewhere, or step by step
- Start, stop, restart, delete, live container logs, RCON console, and player lists
- A History of what happened to each server and who did it
- Save upload/download, autosave history, manual saves, restore, and retention policies
- Mod Portal integration, uploaded mods, and template updates to new Factorio and mod releases
- Map-generation controls, per-planet previews, and map exchange strings
- Global, per-template and per-server settings, whitelists, and administrator lists
- Restart warnings in chat, and optional automatic restarts
- Optional Cloudflare DNS SRV records and DDNS for per-server hostnames
- Automatic database snapshots before migrations

[Website and docs](https://factorio-stack-manager.com) ·
[Upgrading and rolling back](https://factorio-stack-manager.com/reference/upgrading/) ·
[Source](https://github.com/BrennanWoodbury/factorio-stack-manager) ·
[Releases](https://github.com/BrennanWoodbury/factorio-stack-manager/releases) ·
[Issues and support](https://github.com/BrennanWoodbury/factorio-stack-manager/issues)

## Quick start with Docker Compose

Create `compose.yml`:

```yaml
services:
  manager:
    image: brennanwoodbury/factorio-stack-manager:latest
    container_name: factorio-stack-manager
    restart: unless-stopped
    network_mode: host
    environment:
      PORT: 34190
      ADMIN_PASSWORD: change-this-password
      DATA_DIR: /data
      GAME_PORT_RANGE: 34197-34297
      RCON_PORT_RANGE: 27015-27115
      FACTORIO_IMAGE: factoriotools/factorio:stable
      FACTORIO_NETWORK: factorio-net
      RCON_MODE: network
      PUID: 845
      PGID: 845
      RESUME_SERVERS_ON_STARTUP: "true"
      STOP_SERVERS_ON_SHUTDOWN: "false"
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - /opt/factorio-tools-manager:/data
```

Then start it:

```console
docker compose up -d
```

Open `http://<docker-host>:34190` and sign in with `ADMIN_PASSWORD`.

**Already running the manager with Compose?** This example used to run on a bridge with
the web UI on port 8080. Your own file keeps working as it is. If you switch to this one,
the web UI moves to port 34190; set `PORT: 8080` to keep the old address. See the
[upgrade notes](https://factorio-stack-manager.com/reference/upgrading-to-2-4/#docker-compose-now-uses-host-networking).

The manager creates Factorio servers through the mounted Docker socket. Those
servers are not declared in this Compose file and will appear as separate
containers on the host.

One manager runs many servers. To run a second manager on the same host, see
[Running more than one FSM](https://factorio-stack-manager.com/reference/multiple-fsms/).

## Before creating an internet-accessible server

Forward one contiguous **UDP** range from your router to the Docker host, using
the same external and internal ports. The default is `34197-34297`, matching
`GAME_PORT_RANGE` above. Do not remap the ports and do not forward the RCON range.

The manager allocates one game port per server from this pool. RCON uses its own
range, is published only on host loopback, and is used internally by the manager.

Cloudflare DNS is optional. Without it, players connect using `IP:port`. With it,
configure the zone and API token from the manager's Settings page; the manager
creates DNS SRV records so players can use names such as
`factory1.example.com` without typing a port.

## Unraid

Install **Factorio Stack Manager** from **Apps**, and set **Admin Password**. See
[Install on Unraid](https://factorio-stack-manager.com/get-started/unraid/). For help, open the
[Unraid support form](https://github.com/BrennanWoodbury/factorio-stack-manager/issues/new?template=unraid-support.yml).

## LAN discovery

With host networking, as in the Compose file above, servers can show up in Factorio's **Browse LAN
games** on your network. See [Show up in Browse LAN games](https://factorio-stack-manager.com/get-started/connect/#show-up-in-browse-lan-games).

## Image tags

| Tag | Meaning |
| --- | --- |
| `latest` | The newest release; used by the Unraid template |
| `2`, `2.4` | The newest release in that line |
| `2.4.0` | One exact release |
| `edge`, `dev`, `scratch`, `main-<commit>` | Test builds: not for servers you care about |

[Image tags](https://factorio-stack-manager.com/reference/image-tags/) explains each one. Read
[Upgrading and rolling back](https://factorio-stack-manager.com/reference/upgrading/) before changing to a new major version or an older one.

## Configuration

`ADMIN_PASSWORD` is the only required setting. [Environment variables](https://factorio-stack-manager.com/reference/environment-variables/)
lists every one. DNS, the Factorio.com account, server defaults and other settings are in the web UI.

## Persistent data

Back up the host directory mounted at `DATA_DIR`. It contains the SQLite database
and each server's saves, mods, configuration, and backups. The manager takes a
database snapshot before applying migrations unless `SKIP_DB_BACKUP=true`.

The example maps `/opt/factorio-tools-manager` on the host to `/data` in the
container. The manager inspects its own mount information to give sibling
Factorio containers the correct host path.

## Security

Mounting `/var/run/docker.sock` gives the manager effective control of the Docker
host. Treat access to the manager web interface as host-level access:

- Always set a strong `ADMIN_PASSWORD`.
- Do not publish the interface directly to the internet.
- Use a trusted TLS reverse proxy if remote browser access is required.
- Keep RCON ports private; never forward `RCON_PORT_RANGE` on your router.
- Back up `DATA_DIR` before manual recovery or downgrade work.

## License

[MIT](https://github.com/BrennanWoodbury/factorio-stack-manager/blob/main/LICENSE)
