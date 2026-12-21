# Upgrading and rolling back

This is now on FSM's website. Older versions of FSM link to the sections here, so each one says where it went.

- [Image tags](https://factorio-stack-manager.com/reference/image-tags/): what `latest`, `edge`, `dev`, `scratch` and the version numbers
  mean, and how to change yours.
- [Upgrading and rolling back](https://factorio-stack-manager.com/reference/upgrading/)
- [Upgrading to 2.4](https://factorio-stack-manager.com/reference/upgrading-to-2-4/): what changes from 2.3.4 or older.
- [What counts as a breaking change](CONTRIBUTING.md#what-counts-as-a-breaking-change), for people working on FSM.

## LAN discovery (host networking)

See [Show up in Browse LAN games](https://factorio-stack-manager.com/get-started/connect/#show-up-in-browse-lan-games). To switch from a bridge,
see [Unraid keeps its network](https://factorio-stack-manager.com/reference/upgrading-to-2-4/#unraid-keeps-its-network) or, with Docker Compose,
the next section.

## Docker Compose now uses host networking

**The web UI moves from port 8080 to 34190** when you take the new `docker-compose.yml`, unless `WEB_PORT` is set in
`.env`. Read [Docker Compose now uses host networking](https://factorio-stack-manager.com/reference/upgrading-to-2-4/#docker-compose-now-uses-host-networking)
first. It also says how to stay on a bridge.

## Rolling back

See [Roll back](https://factorio-stack-manager.com/reference/upgrading/#roll-back).
