# Factorio Stack Manager

Factorio Stack Manager (FSM) is a self-hosted web app that runs many Factorio servers on one machine, each
with its own world, mods, settings and Factorio version.

**Website and docs: [factorio-stack-manager.com](https://factorio-stack-manager.com)**

![The Servers page, with five servers grouped by template](https://raw.githubusercontent.com/OccamsChainsaw42/factorio-stack-manager-site/main/src/assets/dashboard.png)

- **[Server Templates](https://factorio-stack-manager.com/features/server-templates/):** servers share mods,
  settings and a Factorio version. Changes are tested before servers get them.
- **[Mods](https://factorio-stack-manager.com/features/mods/):** from the Mod Portal, your own files, or a save.
- **[Saves and timelines](https://factorio-stack-manager.com/features/saves/):** go back to any autosave FSM has
  kept, without losing the world you leave.
- **[Server names](https://factorio-stack-manager.com/features/networking/):** with a domain on Cloudflare,
  players join at a name such as `friends.example.com`, with no port to type.

[See every feature](https://factorio-stack-manager.com/features/server-dashboard/).

## Install

**On Unraid,** follow [Install on Unraid](https://factorio-stack-manager.com/get-started/unraid/).

**With Docker Compose,** you need a Linux machine with Docker, the Compose plugin and Git:

```bash
git clone https://github.com/BrennanWoodbury/factorio-stack-manager.git
cd factorio-stack-manager
cp .env.example .env
# edit .env: ADMIN_PASSWORD is the only thing you must set
docker compose pull
docker compose up -d
```

Open `http://<host>:34190` and sign in with that password. Then
[make your first server](https://factorio-stack-manager.com/get-started/first-server/) and
[let players connect](https://factorio-stack-manager.com/get-started/connect/).

**Already running it?** Read [Upgrading](https://factorio-stack-manager.com/reference/upgrading/) first. Coming
from 2.3.4 or older, also read
[Upgrading to 2.4](https://factorio-stack-manager.com/reference/upgrading-to-2-4/): the web UI may move to
another port.

## Security notes

- One password protects the web UI, and FSM has the Docker socket, which is as good as root on the machine.
  Keep the web UI on your own network.
- If you put it behind a TLS reverse proxy, set `FORCE_SECURE_COOKIE=true`.
- Don't forward the RCON ports. They're only open on the machine itself.

## Anonymous usage statistics

FSM sends a small anonymous message when it starts and once a night: its version, the kind of machine, and a few
counts. It never includes the names of servers, players, saves or mods, or your domain. See
[what it sends and how to turn it off](https://factorio-stack-manager.com/reference/usage-statistics/).

## Troubleshooting

[Troubleshooting](https://factorio-stack-manager.com/reference/troubleshooting/) has fixes for common problems.

### Can't connect by domain name from the same network as the host

Many home routers can't send your own traffic back in through your public address. There are
[three fixes](https://factorio-stack-manager.com/reference/troubleshooting/#a-name-works-for-friends-but-not-for-you).

## Get help

[Open an issue](https://github.com/BrennanWoodbury/factorio-stack-manager/issues/new/choose) to report a problem or
suggest an idea.

## Working on FSM

- [CONTRIBUTING.md](CONTRIBUTING.md): running from source, how FSM is built, translations, releases and CI.
- [MAINTAINERS.md](MAINTAINERS.md): who looks after the project and how changes are reviewed.
- [GitHub Releases](https://github.com/BrennanWoodbury/factorio-stack-manager/releases): what each release changed.
  [CHANGELOG.md](CHANGELOG.md) keeps older notes.

## License

[MIT](LICENSE).

Factorio, the Space Age expansion and the official expansion mods are Wube Software's, aren't covered by this
license, and need your own copy of the game. FSM runs them through the Factorio image repository you choose,
[factoriotools/factorio](https://hub.docker.com/r/factoriotools/factorio) by default. Nothing in this project
redistributes game files.
