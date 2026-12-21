# To do

Small jobs left for a later session.

## Large projects

- Blueprint synchronization across servers, using blueprint storage
  (`blueprint-storage.dat`).

## From manual regression testing

Reproduced on a fresh install of `:scratch` (`3630392`) on 2026-12-18.

### Translations

- **Review all labels in the system for integration into the translation system.**

### Server Templates

- **Notification counter on the Server Templates button** (in copper) when updates are pending,
  such as mod updates.

## From the scratch-pad regression audit

Brennan's audit of `:scratch` (`3630392`, 2026-12-19). All its findings are fixed on local-dev
as of 2026-12-20 (one commit each, full regression and the saves smoke test passing); 4 and 24
were fixed earlier by the old-backups work. Left to check or follow up:

- **Check on a real server:** a Pyanodons template (31) starts from Quick start, and a server
  joins from a separate client on the LAN.
- **Template Config saves the whole config**, so a stale tab can still overwrite a template
  draft (3 fixed this for Global and server Config only).
- **Delete branch and Delete timeline** work out their list again on confirm; they could check
  it like Keep only this branch now does (1).
- **A server's own Nauvis preview** still runs without the server's mods (6/31).
