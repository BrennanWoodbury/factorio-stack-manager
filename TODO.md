# To do

Small jobs left for a later session.

## Large projects

- Blueprint synchronization across servers, using blueprint storage
  (`blueprint-storage.dat`).
- **FSM-wide offsite backups**, with their own tab in FSM Settings. Still to decide: where the
  backups go. Probably some sort of cloud storage, but without building and keeping up a separate
  integration for every provider.

## Server cards

- **Show an icon when a server is not whitelisted,** different from the whitelisted one, so one or the
  other always shows. A server anyone can join is easy to miss: it happens whenever its whitelists are
  left empty.

## Links to the website

- **Link to the website** (`factorio-stack-manager.com`) at the bottom of every page, near the license.
- **Link the FSM Settings pages to the website's docs**, each to the page that explains it.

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

- **Template Config saves the whole config**, so a stale tab can still overwrite a template
  draft (3 fixed this for Global and server Config only).
- **Delete branch and Delete timeline** work out their list again on confirm; they could check
  it like Keep only this branch now does (1).
- **A server's own Nauvis preview** still runs without the server's mods (6/31).
