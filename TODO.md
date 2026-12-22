# To do

Small jobs left for a later session.

## Large projects

- Blueprint synchronization across servers, using blueprint storage
  (`blueprint-storage.dat`).
  - First step: browse a save's blueprints. List the game blueprints with their names, books and
    what they contain, and copy each one's string. FSM would read them by opening a copy of the
    save in Factorio with a helper mod, as it does for map exchange strings. Not tried yet: test
    it on a throwaway world first, including what comes out of a player's own "My blueprints".
  - Draw blueprints as a plan view (coloured boxes at the right size, arrows for direction), using
    building sizes from the server's own data. No game graphics needed.
  - Icons: Factorio's terms don't allow distributing them, and the server has none. Build without
    them, then ask Wube (support@factorio.com) once there's a screen to show. Check with Brennan
    before asking.
- **FSM-wide offsite backups**, with their own tab in FSM Settings. Still to decide: where the
  backups go. Probably some sort of cloud storage, but without building and keeping up a separate
  integration for every provider.
- **Live map generator from save file module.**

## Servers

- **Players tab on a server's page,** with a link to it on the server's card. It shows the players
  online now, and those who have joined the game before (from the save).

## From manual regression testing

Reproduced on a fresh install of `:scratch` (`3630392`) on 2026-12-18.

### Translations

- **Review all labels in the system for integration into the translation system.**
