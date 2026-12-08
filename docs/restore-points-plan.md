# Restore points rework: implementation plan

Status: **phases 1-6 and the cleanup built on branch `feat/restore-points` (2026-12-07)**, with History
links (decision 17). Left: Brennan's review. Since this plan was written
the UI calls trees *timelines* and runs *branches*, holds are *pinned* autosaves or the autosaves of
branches left, and the old restore routes remain as thin aliases (see README). Items marked *done* are built.

The goal is a Saves area that is simple to understand and hard to lose a world with. Every server
has one **current world** and a **tree** of points it can go back to. Uploads and new worlds start
their own trees. Nothing relies on file timestamps or inodes to decide what belongs where.

---

## 1. Why

A regression pass on 2026-12-05 (about 128 findings, many reproduced by probe or on real
Factorio 2.1.25) found that most save bugs come from three habits of the current code:

- **File timestamps stand in for history.** The fork cutoff and the older-world pick compare
  file mtimes, so an uploaded save (mtime = upload time) breaks both.
- **The world being played is a hidden working copy.** Restores and uploads play a copy named like
  `world-1a2b3c4d`, hidden from the list, which New world or the next restore deletes.
- **Identity by inode.** Save labels and the autosave archive key on `dev:ino:size:mtime`, which
  changes when the data folder is moved or restored from a backup.

The screen grew complicated around those habits: runs, serials, forks, holds, release dialogs, a
fork question on every restore, "Save before restore", raw slots.

### Findings this plan closes

| # | What happens today |
| --- | --- |
| 32 | Restoring a just-uploaded save keeps none of the current run's autosaves as a fork (cutoff = file mtime). |
| 39 | Going back a Factorio version starts the server on the newest compatible file by mtime, which can be an unrelated upload. |
| 42 | The starting-world copy is taken by a 10 s scan and can capture a restored or uploaded world instead. |
| 54 | The restore API accepts any `retain` set; only the UI keeps it to all-or-none. |
| 60 | The fork count in the dialog is worked out before the old server stops. |
| 61/99 | The live world can be deleted from Manual saves; the Current world card says a new map will be generated when it won't. (Delete is fixed: *done*, commit 3b09bc3.) |
| 94 | After a restore the live world is a hidden working copy; New world or the next restore deletes it with its progress. |
| 95/128 | Archive retention equals `autosave_slots` (about 4 h by default); lowering it deletes archived autosaves at once. |
| 116 | The "started without mods" backup is made again on every start. |
| 127 | Moving or restoring the data folder strips save labels and duplicates the autosave archive. |
| 35/36/37/64/75 | Save reading: over 500 mods unreadable, no ZIP64, inconsistent version reads, whole files read into memory. |
| 90 (second half) | A crash restarts the container on the world file from the last Stop. |
| 111 | `non_blocking_saving` defaults on, though Factorio calls it experimental with a risk of losing saves. |

Already done on branch `fix/graceful-restart` (not part of this plan's work):
- Restarts stop Factorio gracefully before replacing the container (56cf3a2). Before, a restart
  killed Factorio and came back on the world as of the last Stop.
- The world a server plays is marked **Current world** and can't be deleted (3b09bc3).
- Files with names FSM can't use are renamed automatically; the scan runs every 30 s on running
  servers only, and on every start (committed with this plan).

---

## 2. Agreed decisions

1. **Current world.** One per server, always shown, never deletable. The server plays it
   directly: no working copies. A graceful stop updates it. Its file name is `servers.save_name`
   and never changes during the rework (no renaming of existing saves).
2. **Restore points.** Save now, uploads, the starting world, old backups and the automatic
   "Before restore" / "Before new world" copies are all restore points, kept until deleted.
3. **Autosaves** are archived and age out. **"Make restore point"** on an autosave keeps it (this
   replaces holds / retained saves as a user action).
4. **Forks are kept** and shown as a **hierarchical table**: runs nested under the autosave they
   were restored from, to any depth. Release becomes **Delete branch**.
5. **Trees.** Uploads and New world each start a separate tree. Every lookup (fork cutoff,
   older-world start, starting world) stays inside the current tree.
6. **Provenance, not timestamps.** Every point FSM makes records the tree and run it came from and
   the autosave serial it followed. Fork cutoffs use that, never mtimes.
7. **Retention per tree**, with a floor (always keep the last few autosaves of each tree,
   whatever their age). Disk use counts everything. Saves are small: keep anything uncertain.
8. **Labels in the database**, in the kv table, **keyed by file name**. No inode or revision.
9. **Names:** FSM's allowed set is letters, numbers, space, `.`, `-`, `_` (no `..`, not
   `_autosaveN`, at most 100). Files added by hand that break it are renamed automatically
   (*done*). Hand-replacing the current world while running is documented, not prevented.
10. **Scan** every 30 s, running servers only; sync and name-fix on every start (*done*).

Agreed additions:

11. Show the **Factorio version and mods** on every point; disable Restore with the reason when
    the current template can't load it.
12. **Notes** on points and runs; **names** on trees.
13. **Crash safety:** if the newest autosave of the current run is newer than the world file, a
    start loads that autosave.
14. **Delete branch / delete tree** confirms show counts and the space freed.
15. **Atomic restores:** copy to a temp file, rename into place, record the restore first.
16. **Keep the random-sequence fuzz tests** (invariant checks) as permanent tests.
17. **History lines link** to the tree point they mention.
18. **`non_blocking_saving` defaults off.**
19. **Undo** right after a restore (toast and Current world card), using the Before restore point.
20. **Upload asks:** keep it as a new tree, or switch the server to it now.
21. **In-game time** on each point, if the save header carries the tick count (verify first).
22. **Export/import** a tree or a single point between servers or FSM installs (later phase).

Explicitly **not** wanted: a countdown/chat warning before restores; thinning retention
(hourly/daily tiers); a button to fix names (it's automatic).

Open questions (decide before building phase 3):
- Retention numbers: autosaves kept per tree (count or hours) and the floor. Proposal: keep 48
  per tree, never fewer than 5; a separate setting from Factorio's `autosave_slots`.
- Skip the "Before restore" point when the world is unchanged since the last restore (proposed: yes).
- Does Brennan want anything from the original graph idea beyond the nested table?

---

## 3. Current state (what exists where)

`origin/main` is released as v2.3.2 (schema 22 migrations). `scratch-pad` is at schema 36.

### On main (released: needs migrating)
- Tables (migration 16, 17): `save_runs (id, server_id, started_at, source, source_serial,
  previous_serial, pre_restore_save_name, pre_restore_save_revision)`, `save_checkpoints
  (server_id, serial, run_id, created_at, slot, revision, available)`, `save_holds (server_id,
  serial, run_id)`, `history_boot_intents`, `pending_history_restores`, `history_working_saves`.
- kv: `save-origins:<id>` (`{name: {origin, revision}}`), `active-save:<id>`,
  `replaced-active:<id>`.
- Files: `servers/<id>/saves/*.zip` (world file, named saves, working copies, `_autosaveN`),
  `servers/<id>/checkpoints/<serial>.zip` (archive), `servers/<id>/backups/<src>__<kind>-<ts>.zip`
  (manual and **scheduled** backups: scheduled backups still exist on main).
- UI: Save library, autosave restore with "retained saves", Save before restore.

### Scratch-pad only (replace freely, no migration needed beyond what main has)
Forks on save/backup restores (`keepFork`, `forkOf`, Forks tab, fork chip, ForkChoice), the
starting world (`starting-world:<id>` kv), New world, the older-world start
(`startFromOlderWorld`), Saves sub-tabs, removal of scheduled backups, the Current world marking,
the name fixer, the 30 s running-only scan.

### Code that this plan touches
- Backend: `services/saveInspect.ts`, `services/worldVersion.ts`, `services/liveCapture.ts`
  (`isCompleteZip`), `services/saveHistory.ts`, `services/saveOrigins.ts`,
  `services/serverFiles.ts` (save/backup paths, `listSaves`, `listBackups`, `backupSave`),
  `services/serverManager.ts` (restore paths, `startServer`, `bootServer`,
  `startWithFreePorts`, `copyWorkingSave`, `cleanWorkingSaves`, `newWorld`, `uploadSave`,
  `captureLibrarySave`, `withCurrentWorld`, `keepStartingWorld`, `startFromOlderWorld`,
  `backupBeforeMissingMods`, `backupBeforeGameUpdate`, `scanHistory`, `recoverHistoryBoot`),
  `routes/servers.ts`, `db/migrations.ts`, `services/importFromSave.ts`, `services/packMods.ts`,
  `services/modpackService.ts`.
- Routes today: `/:id/history`, `/:id/history/:serial/{download,restore}`,
  `/:id/history/:serial/holds/:runId`, `/:id/history/runs/:runId/holds`, `/:id/saves`,
  `/:id/saves/{create,capture,new-world}`, `/:id/saves/:name{,/download,/restore}`,
  `/:id/backups`, `/:id/backups/:name{,/download,/restore}`.
- Frontend: `ServerHistoryPanel.tsx`, `SaveLibrary.tsx`, `CheckpointDialog.tsx`,
  `CurrentWorld.tsx`, `NewWorldDialog.tsx`, `ServerWorld.tsx`, `Dashboard.tsx` (fork chip),
  `api.ts`, `types.ts`, `manualSaveName.ts`, and their tests (`ServerHistory.test.tsx`,
  `NewWorldDialog.test.tsx`).

---

## 4. Phases

Each phase is its own PR to scratch-pad, green on all suites, with the version-policy check.

### Phase 1: one save reader (`SaveFile`) (*done*)

New module `backend/src/services/saveFile.ts` replacing the header and zip code in
`saveInspect.ts` and `liveCapture.isCompleteZip`.

- `openSave(file): SaveFile` with lazy, cached getters:
  `version`, `mods`, `scenario`, `ticks` (if present), `complete` (zip end records valid),
  `isFactorioSave`.
- Reads only what it needs: the tail (EOCD and ZIP64 EOCD) and the one entry
  (`level.dat0`, falling back to `level-init.dat`), with positioned reads (`fs.read` at
  offsets), never `readFileSync` of the whole save.
- ZIP64 support (fixes #36). Inflate with `maxOutputLength` (fixes #38).
- Mod-list parse without the 500 cap; keep the name regex and the `base` check (fixes #35).
- Version falls back to `level-init.dat` when `level.dat0` won't inflate (fixes #37).
- Cache keyed by `path + size + mtimeNs` (a cache key only, not identity), bounded (LRU of a few
  hundred entries).
- One error policy: unknown fields are `null`; only `isFactorioSave` and an explicit
  `require…` helper throw. Callers decide whether unknown blocks.
- Callers move over: `worldVersion.savedIn`, `requireFactorioSave`, `templateChange` (#64: use
  version only), `importFromSave`, `packMods.modsFromSave`, `modpackService.createFromSave`,
  `serverManager` exchange-string path, `missingMods`, `liveCapture`.
- **Verified on real saves** (*done*): the header carries the map tick, three times over as u64s
  after the scenario's victory/defeat messages (2.1.25 freeplay saves at 60 s, 120 s and 139 s
  read 3601, 7201 and 8350). `ticks` finds it by pattern and is null when it can't.
- Downloads stream (`res.download`) instead of `readSave` + `res.send` (fixes the rest of #75).
- Tests: port `saveInspect.test.ts` and `saveReader.test.ts`; add ZIP64, more than 500 mods,
  truncated files, a zip bomb, and a real 2.1 save fixture.
- AGENTS.md building-blocks row: "Reading a save: `openSave` (`services/saveFile.ts`)".

### Phase 2: data model and migration (*done*: migration v37)

**Trees.** New table:
```sql
CREATE TABLE save_trees (
  id         INTEGER PRIMARY KEY,
  server_id  TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,          -- "Original world", "Uploaded friends-base", "New world fresh"
  origin     TEXT NOT NULL,          -- 'created' | 'uploaded' | 'new-world' | 'imported'
  created_at TEXT NOT NULL,
  UNIQUE (server_id, id)
);
ALTER TABLE save_runs ADD COLUMN tree_id INTEGER;   -- every run belongs to one tree
ALTER TABLE save_runs ADD COLUMN note TEXT;
```
- `servers` gets `current_tree_id` (or a kv `current-tree:<id>`; prefer the column).
- The current run is the newest run of the current tree.

**Point labels (kv, keyed by name)**, replacing `save-origins:<id>`:
```json
// kv key: save-points:<serverId>
{
  "before-rails": { "kind": "saved", "tree": 3, "run": 12, "after": 47, "note": "", "at": "2026-12-07T…Z" },
  "friends-base": { "kind": "uploaded", "tree": 4, "run": null, "after": null }
}
```
- `kind`: `saved` (Save now), `uploaded`, `starting`, `before-restore`, `before-new-world`,
  `before-update`, `too-new`, `missing-mods`, `backup`, `old-scheduled`, `autosave-kept`,
  `added-by-hand`.
- `after` = the autosave serial in `run` the point follows (the provenance used by fork cutoffs).
- Files without an entry are `added-by-hand` (or `current` for the world file).
- Archived autosaves stay in `save_checkpoints`, plus `tree_id` via their run.
- **"Make restore point"** on an autosave: copy the archive file to a named save with kind
  `autosave-kept` and its provenance. (Holds stay as the mechanism that keeps a branch's
  autosaves; this is a separate, simpler action for one autosave.)
- `save_checkpoints.revision` and the inode-based slot identity are replaced by a slot key of
  `slot name + size + mtimeNs`, with no `dev`/`ino` (fixes #127 for the archive).

As built (phase 2):
- Slot keys are `size:mtime-seconds`, not `size + mtimeNs`: copying or restoring the data folder
  can drop sub-second times, which would archive every slot again.
- Labels are in `savePoints.ts`; `saveOrigins.ts` keeps its old functions on top of them (and
  still writes `save-origins:<id>` for older builds). A label carries a `stamp` (size and
  seconds) used only by the "upload over the current world" check, which phase 3 removes.
- `SaveHistory` has `currentTree`, `startTree`, `switchTree`, `trees`, and notes/names on trees
  and runs; its view adds `currentTree` and `trees`, and runs carry `treeId` and `note`.
- Steps 3-6 of the migration (working copies, starting-world and active-save keys) are left to
  phase 3, which removes the code that reads them; they need the files, which a migration
  shouldn't touch.

**Backups folder.** Keep `backups/` readable as points (`backup` / `old-scheduled`, parsed from
the `__kind-ts` name). New points FSM makes go to `saves/` as named saves with labels. No files
move.

**Migration** (one entry at the end of `MIGRATIONS`, `backwardCompatible: true`: additive only,
old tables untouched so a rollback keeps working):
1. For each server, create tree 1 "Original world" (`origin = 'created'`); set every existing
   run's `tree_id` to it; set `current_tree_id`.
2. Convert `save-origins:<id>` to `save-points:<id>` by name (`uploaded` → `uploaded`, `manual` →
   `saved`, `generated` → `starting`). Origins whose revision no longer matches are still taken
   (by name).
3. A server whose `save_name` is a working copy: keep `save_name` as is (no rename); it becomes the
   current world. Delete its `history_working_saves` row so it is never cleaned up.
4. Other rows in `history_working_saves` whose files still exist become points
   `kind: 'saved'`, note "Recovered from an earlier restore" (never delete unknown files).
5. `starting-world:<id>` kv entries: an existing `starting-world*` save becomes `kind: 'starting'`;
   drop the pending flags.
6. `replaced-active:<id>` and `active-save:<id>`: drop once `save_name` is authoritative.
7. Holds stay; they now mean "this branch's autosaves are kept".
8. Tests in `test/migrations.test.ts`: a main-shaped DB (schema 22 data) and a scratch-shaped DB
   both migrate; rollback to the previous build still starts.

### Phase 3: behaviour (*done*, alongside the old paths)

**Restore** (any point, autosave or named), all on `withLifecycle`:
1. Check the point: `openSave` version vs the version the server runs (refuse "Saved in X, this
   server runs Y"), and mods vs the template (warn).
2. Stop gracefully (already the restart path).
3. Keep the leaving world: copy the world file to `before-restore-<ts>` with provenance (its tree,
   run and last serial). Skip if unchanged since the last restore point (same size and mtime).
4. Atomic replace: copy the chosen point to `<save_name>.restoring.zip`, record
   `restore-intent:<id>` (point, tree, run), rename over `<save_name>.zip`, clear the intent.
   On startup, an intent with a finished rename is completed; with no rename it is dropped.
5. Runs and forks:
   - The point is an autosave or point of the **current run**: new run in the same tree with
     `source_serial` = that point's serial; hold the leaving run's autosaves after it.
   - The point is in **another run of the current tree**: new run under that point; hold the
     whole leaving run.
   - The point is in **another tree** (upload, new world, other tree): switch `current_tree_id`;
     the leaving tree keeps its whole current run (held) and its Before restore point; the new tree
     gets a new run under the point.
   - No fork question and no `retain` list: the rule above decides. Delete branch frees them.
6. Start. Wait for `to(InGame)` (not "Hosting game", which Factorio prints before auth can still
   fail, #120), with the existing timeout. Then History: "Restored X" with a link (decision 17).
7. Undo (decision 19): the toast and the Current world card offer **Undo** while the Before restore
   point exists and nothing has been played since; Undo is a restore of that point.

**New world:** always switches. Stop gracefully; keep "Before new world"; generate; create a new
tree (`origin = 'new-world'`, named after the save); the generated file becomes the tree's
`starting` point; copy it over the world file atomically; start. Works while running (stops
first).

**Upload:** stores the file as a point with `kind: 'uploaded'` in a **new tree**
(`origin = 'uploaded'`). The dialog asks: keep it, or switch to it now (= restore it). Uploads
never write over the world file directly; `requireStoppedToReplace` can then go.

**Save now:** live `/save` capture as today (or a copy when stopped) into a named point with
provenance from the current run.

**Older-world start** (`startFromOlderWorld`): candidates are autosaves and points of the
**current tree's** current run and its ancestors, newest first by serial/provenance (not mtime);
uploads in other trees are never candidates (fixes #39). Keep the too-new world as a `too-new`
point.

**Starting world:** created explicitly when a tree is created (server finalize, upload, new
world). No scan-time guessing (fixes #42). Drop `keepStartingWorld`.

**Missing-mods backup** (`backupBeforeMissingMods`): keep one `missing-mods` point per
(world, missing set); skip when `world_warning_json` already names the same mods (fixes #116).

**Crash safety** (decision 13): in `startServer`, if the newest available autosave of the
current run is newer (by serial order and file time) than the world file, copy it over the world
file first and write History "Started from autosave #N: the server stopped without saving".
Only when the world file wasn't replaced by FSM since that autosave (check the restore intent and
provenance).

**Retention per tree:** prune each tree's unheld, un-pinned autosaves beyond the kept count, never
below the floor. Retention is its own setting (Advanced or server config), not `autosave_slots`.
Lowering it shows "This deletes N older autosaves now" (fixes #128).

**Delete branch / delete tree:** branch = release a run's holds and delete its own points
(confirm lists counts and bytes). Tree = everything in it; refused for the current tree.

**Defaults:** `non_blocking_saving: false` in `serverFiles.defaultAdvancedSettings` (servers that
override it keep their value; note it in UPGRADING).

**Remove:** `copyWorkingSave`, `cleanWorkingSaves`, `history_working_saves` use, `replaced-active`,
`requireStoppedToReplace`, `keepFork`/`forkOf`/fork question, "Save before restore", the
`retain`/`expected*` review parameters (replace with one optimistic `expectedTreeRun` check),
`keepStartingWorld`, `pending_history_restores` if unused. Keep `history_boot_intents` only if the
new restore intent doesn't cover it.

### Phase 4: API (*done*: new routes; the old ones go in the cleanup PR)

- `GET /servers/:id/saves` → `{ current, trees: [{ id, name, origin, current, runs: [{ id, note,
  source, parent: { run, serial } | null, startedAt, autosaves: [...], points: [...] }] }],
  diskBytes }`, each point and autosave carrying `name|serial, kind, at, size, version, mods,
  ticks, restorable, reason`.
- `POST /servers/:id/restore` `{ point: { name } | { serial }, expected: { tree, run } }`
- `POST /servers/:id/saves/:name/keep` (autosave → restore point) and `PATCH` notes on points,
  runs and trees.
- `DELETE /servers/:id/runs/:runId` (delete branch) and `DELETE /servers/:id/trees/:treeId`.
- `POST /servers/:id/saves` (upload) `{ switch: boolean }`; `POST /servers/:id/saves/new-world`.
- Keep downloads; drop the holds routes and the per-kind restore routes once the UI moves.
- Update `scripts/api-routes.test.mjs` expectations and the README API table (#108).

### As built (phases 3 and 4)

- New operations sit beside the old ones (`restoreCheckpoint`, `restoreFromSave`,
  `restoreBackup`, `newWorld`, holds review), which keep working until the UI moves; the cleanup
  PR removes them with their tests. `ServerManager`: `restorePoint`, `undoRestore`/`undoInfo`,
  `uploadPoint`, `newWorldTree`, `keepAutosave`, `branchSummary`/`deleteBranch`,
  `treeSummary`/`deleteTree`, notes, `restorePointsView`, `recoverRestores` (called at startup).
- A restore no longer uses working copies or boot intents: it stops gracefully, keeps the world
  left, renames the point into place, records the run, then starts the server normally and waits
  for it to host. A failed load says Undo puts the old world back.
- "Nothing played since the restore" is judged by the map tick in the save header (a hash of the
  file when the tick can't be read): Factorio rewrites the world on every stop, so file times
  can't tell. This decides both skipping a second Before restore copy and offering Undo.
- A label on the world file (a save picked as the world by hand, or played directly before
  restore points) moves to a `<name>-point` copy before a restore replaces the world.
- Retention: `autosavesKeptPerTree` in FSM Settings → Advanced, default 48, minimum 5 (the
  floor). Factorio's `autosave_slots` no longer affects it.
- Deleting a branch deletes its runs, all their autosaves (the holds on them were only its
  forks), and the points made in it; it's refused if the branch holds the run being played.
- Crash safety acts only when Docker says the last run exited non-zero or was OOM-killed.
- Routes: `GET /:id/restore-points`, `POST /:id/restore` (`{ point: {serial}|{save}|{backup},
  expected? }`), `POST /:id/restore/undo`, `POST /:id/restore-points/upload` (`switch`),
  `POST /:id/restore-points/new-world`, `POST /:id/history/:serial/keep`,
  `PATCH /:id/restore-points/:name`, `PATCH /:id/runs/:runId`, `GET|DELETE /:id/runs/:runId`
  (`/delete-summary`), `PATCH|DELETE /:id/trees/:treeId` (`/delete-summary`).
- Open questions settled: 48 per tree with a floor of 5; the Before restore copy is skipped when
  nothing was played.

### Phase 5: UI (*done*: `RestorePointsPanel.tsx`; History links not yet)

Saves tab:
```
┌ Current world ───────────────────────────────────────────────┐
│ my-base · saved 2 min ago · 2.1.25 · 41 h played · 340 MB    │
│ [Save now] [Download] [New world…]   (Undo restore, if fresh) │
└──────────────────────────────────────────────────────────────┘
 Trees                                          [Upload]  Disk: 2.1 GB
 ▾ Original world (made Dec 1)
    ▾ Original run                          Dec 1 → Dec 3
       Autosave #1  Dec 1 20:00  2.1.25  12 h   Restore  Make restore point  ⋯
       ▾ Restored from #2  "after biters"   Dec 2
           Autosave #5 …
           Before restore (kept) …
       Before restore (kept) …
    ▾ Restored from #3   ← current          Dec 3 → now
 ▸ Uploaded "friends-base" (Dec 4)
```
- Nested rows to any depth; indentation capped after about 4 levels with "↳ restored from #N in
  run M"; linear chains compressed. The path to the current run is expanded; other branches start
  collapsed.
- Each row: time, kind, version, in-game time, size, actions. Restore is disabled with a reason
  when the version or mods don't fit.
- Notes editable inline on points, runs and trees.
- Group rows: Delete branch / Delete tree with a confirm listing counts and bytes.
- Remove: Forks tab and fork chip, `ForkChoice`, `CheckpointDialog` review flow, Save before
  restore, raw slots toggle, Autosaves/Manual saves/Forks sub-tabs.
- Upload dialog with "Keep it" / "Switch to it now". New world dialog without the start checkbox
  and fork question; it works while running.
- History (`ServerEventsPanel`): restore, save and delete lines link to their row.
- Follow AGENTS.md building blocks (Panel, Button, Modal, useLoad, format.ts).

### Phase 6: export and import (after the core) *done*

- Download a tree as a zip: the save files plus a small manifest (tree, runs, provenance, notes,
  versions, mods). One point needs nothing new: a save's Download already does it.
- Import on another server or FSM: creates a new tree from the manifest; files are checked with
  `openSave`. Built in `services/timelineBundle.ts`.

---

## 5. Tests

- Keep the existing restore and history tests that still describe behaviour; rewrite the fork
  and retained-save ones for the new rules.
- **Permanent fuzz tests** (decision 16): random sequences of autosaves, uploads, Save now,
  restores (all point kinds), new worlds, deletes, retention changes and simulated crashes, with
  invariants checked after each sequence:
  - the world file always exists and is never a deleted point;
  - every available autosave has its file, and every file in the archive has a row;
  - held and pinned autosaves are never pruned; retention never drops below the floor per tree;
  - every point has a tree; every run's parent is in the same tree;
  - no restore path deletes a file that isn't a known autosave or point.
  Seeded, fast (about 1 s per 500 steps), run in CI with a few fixed seeds.
- Migration tests from main-shaped and scratch-shaped databases.
- `SaveFile` tests with real saves (2.0 and 2.1), ZIP64, many mods, truncated files.
- Frontend: tree rendering at depth, collapse, disabled Restore reasons, Undo, upload choice.
- A real-Factorio smoke script (optional, not CI): restore, restart, kill, start, check the world.

## 6. Docs

- README Saves section rewritten for current world, trees and restore points; API table updated.
- AGENTS.md: `openSave` building block; "never decide by file time" rule for saves.
- UPGRADING: the migration, the `non_blocking_saving` default, the retention setting.
- TODO.md: remove "review how restoring a manual save works" once phase 3 lands.

## 7. Order and size

| PR | Contents | Rough size |
| --- | --- | --- |
| 1 | Phase 1 `SaveFile` + streaming downloads | medium |
| 2 | Phase 2 schema, labels by name, migration | medium |
| 3 | Phase 3 behaviour + phase 4 API, fuzz tests | large |
| 4 | Phase 5 UI | large |
| 5 | Docs, cleanup of removed code | small |
| 6 | Phase 6 export/import | medium |

PR 1 and the name-based labels in PR 2 are worth shipping even if the rest changes after review.
