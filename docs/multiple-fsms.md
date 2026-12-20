# Running more than one FSM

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

4. Forward the second game range on your router too, as in
   [step 1 of the setup](../README.md#1-forward-a-udp-port-range-on-your-router). If the host has a
   firewall, allow the new web UI port.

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
  for [LAN discovery](../README.md#lan-discovery-browse-lan-games). `STOP_SERVERS_ON_SHUTDOWN` and
  `RESUME_SERVERS_ON_STARTUP` affect only an FSM's own servers. Image cleanup never removes a Factorio
  image that a container uses, even a stopped one, whichever FSM it belongs to. One that no container
  uses may be removed, and is downloaded again when it's needed. Volume cleanup removes only empty,
  unnamed volumes that no container uses.
