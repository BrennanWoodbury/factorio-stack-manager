# To do

Small jobs left for a later session.

## FSM Settings

- Label the version on FSM Settings "Factorio Stack Manager version: …". On a source run it
  just says "dev", which doesn't say what it's the version of.

## Saves

- Review how restoring a manual save works: which file the server loads and plays on (the save
  itself or a working copy), what happens to it afterwards, how its fork is cut off by date, and
  whether the Manual saves tab explains it well enough.

## Disk space

- Show FSM's total disk use in the top bar, linking to a disk summary page.
- The summary shows where the space goes: each server's saves, archived autosaves, retained
  autosaves and backups; template mod folders; Factorio images. Each part links to where it's
  managed, such as a server's Autosave slots setting, its Retained saves, or the Save library.

## Large projects

- Blueprint synchronization across servers, using blueprint storage
  (`blueprint-storage.dat`).
