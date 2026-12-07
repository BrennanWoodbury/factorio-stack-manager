# To do

Small jobs left for a later session.

## Server wizard

- A Built-in Mods tab in the new-server wizard, to review the template's built-in mod settings.
  The other Mods tab stays selected by default, unless the template has no mods.

## Development habits

- Write down the standards this project settled on, as a skill or an AGENTS.md/CLAUDE.md section
  future sessions read: UI consistency (shared building blocks, button styles, one copper action
  at a time, plain wording, dialogs over in-place edits), code reuse (extend a building block
  rather than copy it, one implementation per job), and the general approach (simple models over
  special cases, never decide by file times, keep what's uncertain, confirm before anything
  destructive, test with real Factorio where fakes can't tell).

## FSM Settings

- Date and time formatting preferences in FSM Settings (for example 24-hour clock, date order,
  relative times like "10 min ago"), applied everywhere through `format.ts`.

## Saves

- Restore points rework: built (see `docs/restore-points-plan.md`). Left: export/import of a
  timeline (below), and Brennan's review.

## Large projects

- Export and import a timeline: download it as one zip (its saves, plus a small file describing its
  branches, names, notes and Factorio versions) and import it on another server or FSM install as a
  timeline of its own. Phase 6 of `docs/restore-points-plan.md`.

- Blueprint synchronization across servers, using blueprint storage
  (`blueprint-storage.dat`).
