# Agent notes

Repo-specific guidance for AI coding agents working here, regardless of which tool
you are.

## Frontend icons

Use MUI icons for new UI icons. Follow the [frontend icon convention](CONTRIBUTING.md#frontend-icons)
for direct imports and accessible button labels.

## Building blocks: reuse these, don't rebuild them

Before writing new UI or backend plumbing, use the module that already does it. If one
doesn't quite fit, extend it (a prop, an option) rather than copying it. Each file's
header comment says more.

### Frontend (`frontend/src`)

| Need | Use | Notes |
| --- | --- | --- |
| Words people read | `t('area.key', { values })` from `i18n.ts`, with the English in `src/i18n/en.json` | Every label, message, tooltip and toast. A sentence with markup or a value inside is one `<Trans i18nKey="…" values={…} components={{ c1: <strong /> }} />` (react-i18next), never pieces around the markup. A count picks the form: `t('x', { count })` with `x_one` and `x_other`. A table at module level uses getters (`get label() { return t('…'); }`) so it follows the language. Never write a sentence in a component; `node --test scripts/i18n-keys.test.mjs` checks the keys. |
| Any button | `Button` (`components/Button.tsx`) | `variant`: `primary` (one main action per place), `default`, `ghost` (Cancel, Close, Back, quiet row actions), `danger`, `danger-ghost` (Delete in a row), `tint-*` (server controls). `size="small"` in rows, tables and panel headers. `icon={<MuiIcon />}` puts an icon before the text; add `iconOnly` plus an `aria-label` for an icon button. Never write a raw `<button>` or hand-type button classes. |
| A way back out of a page or step | `BackButton` (same file) | `<BackButton onClick={…}>Back to Servers</BackButton>`: the arrow icon and ghost style. |
| A message across a page or panel | `Banner` (`components/Banner.tsx`) | `kind`: `info`, `warning`, `error` or `success` picks the icon and colour. A large icon in its own strip, then an optional `title`, the message, and buttons in `actions`. Never hand-build a coloured box. A short problem beside a field stays an `ErrorLine` or a small line of text. Several at once go most urgent first: error, warning, info, success. |
| A number on a button or tab for what waits for you | `CountBadge` (`components/CountBadge.tsx`) | Copper, nothing at zero, "99+" above 99. Put it straight inside the button (or in its `icon`); in the top bar it sits on the corner. Say the count in the button's `title` or `aria-label` too. A count that is only information goes in the text, as "Mods (12)". |
| A tick or cross before a result | `OkMark` (`components/OkMark.tsx`) | `<OkMark ok={passed} />` next to the text that says what happened. Never type ✓ or ✗. |
| A link that looks like a button | `ButtonLink` (same file) | Downloads, exports, going to another page. Never wrap a `Button` in an `<a>`. |
| More about a setting or section, on demand | `HelpTip` (`components/FieldHelp.tsx`) | A help icon beside the name; hover, focus or click to read. `FieldHelp` is the same for a shared topic, such as a game setting's. |
| A yes/no question | `askConfirm(...)` / `askText(...)` (`components/ConfirmHost.tsx`) | Promise-based; no state needed. `body` can be a few lines (paragraphs, a short list). `askText`'s `validate` decides alone, so it can allow an empty answer. `ConfirmDialog` when the question needs its own state or an `extra` third button. |
| Any other popup | `Modal` (`components/Modal.tsx`) | Backdrop, panel, title, `actions` (bottom) or `headerActions`, Escape/backdrop to close, `closeDisabled` while busy, `size` small/medium/large, `bare` for an enlarged picture. Never draw a `position: fixed` overlay yourself. |
| Load data for a component | `useLoad(() => api.x(id), [id])` (`useLoad.ts`) | Gives `{ data, error, reload }`; ignores stale answers; `every` to poll, `onError` keep/toast/silent. Never hand-write a fetch in `useEffect` with a "stopped" flag. Show `<Loading />` (`components/Loading.tsx`) until it arrives and `<ErrorLine message={error} />` if it fails. |
| Something to redo every few seconds | `usePoll(fn, ms, deps)` (`usePoll.ts`) | For loads that fill several pieces of state; a single value is simpler with `useLoad({ every })`. Both pause while the browser tab is hidden. Never write `setInterval` in a component. |
| A tip to read once, then hide | `Notice` (`components/Notice.tsx`) | An info `Banner` with **Got it**, remembered per browser in `acknowledged.ts`, never in the database. Put what can change in `about` (ports, an address) and it comes back when that no longer matches; `stillFits` for a looser comparison. FSM Settings → Advanced → Notices brings them all back, with nothing to register. Something that needs fixing is a warning `Banner`, which can't be closed. |
| A boxed section | `Panel` / `PanelHead` (`components/Panel.tsx`) | Title, a note under it, buttons on the right. Never hand-build a `spread` row with an `<h2>`. |
| A part of a panel with its own heading | `PanelSection` (same file) | A line above it and a bold heading. What the section covers goes in `note`, behind a help icon; `actions` for a button beside the heading. |
| A setting in a form | `SettingRow` (same file) | Name, what it does (always visible), control, and `side` (Revert to default, where the value comes from). Config and Advanced are made of these. |
| A few ways to do one thing | `ChoiceCards` (`components/ChoiceCards.tsx`) | Cards side by side: icon, title, a line each. The new-server wizard's first step and Add timeline; `current` marks the picked one, as on its World step. `href` makes a choice a link that opens in a new tab, as in the Feedback popup. Use it rather than a row of buttons that won't fit. |
| A checkbox with a label | `Checkbox` (`components/Checkbox.tsx`) | `onChange` gets the new value. In a form table where the label is elsewhere, a plain `<input type="checkbox">` is fine. |
| A setting that is on or off and changes what's below it | `Switch` (`components/Switch.tsx`) | A small slider right of its name, with On or Off. A plain option is a `Checkbox`. |
| A text box that suggests | `SuggestField` (`components/SuggestField.tsx`) | Lists what fits as you type; mouse or keyboard. For long lists, such as Factorio versions. |
| A schedule setting | `ScheduleField` (`components/ScheduleField.tsx`) | Presets, every day at a time, or custom cron, with the next run and validation (`schedule.ts`). |
| Sizes, dates, durations, counts | `format.ts` | Dates and times follow FSM Settings → Language and dates. `formatBytes`, `formatTime`, `formatShortTime`, `formatDate`, `formatClock`, `formatDuration`, `formatCount`, `uptime`, `playTime`, `minutes`. Never call `toLocaleString()` on a date or write a size formatter inline. |
| Colours | The variables in `:root` at the top of `styles.css` (Steel and copper palette) | `--accent` copper: actions, the main button, the active tab. `--warn` brass: warnings, drafts, things needing attention. `--accent-2` steel blue: information and hover. `--green` / `--red`: running / failed. `--accent-text` on an accent or brass fill. A tint is `color-mix(in srgb, var(--x) 15%, transparent)`. Native controls (checkboxes, radios, sliders) take `--accent-2` through `accent-color`, never the system's colour. Never write a hex or rgba colour anywhere else; keep text at 4.5:1 or better. |
| Spacing, alignment, red/green text | Utility classes at the end of `styles.css` | `mt-4/8/12/16`, `mb-…`, `m-0`, `gap-8/12`, `items-center`, `wrap`, `pre-wrap`, `text-red`, `text-green`, `w-auto`. Use `style={{}}` only for one-off values. |
| A link to the website's docs | `docs="saves"` on a `TabBar`, else `<DocsLink page="saves" />`; `<DocsText page="…" />` inside a sentence (`components/DocsLink.tsx`) | Every address is listed in `website.ts`; add new ones there. Give each new tab its page. Never write the website's address in a component. |
| A page's main tabs | `TabBar` (`components/PageHeader.tsx`) | Under the page's title. A tab can be `{ disabled, title }`. |
| Tabs inside a tab | `SubTabs` (same file) | The same props, drawn smaller and plainer: the main tabs are bold, with a tint behind the open one. Only for big, separate jobs done one at a time, as on a template's Mods tab. Short or related lists are sections of one panel (`PanelSection`), and picking one of a few ways is `ChoiceCards`. Its styles (`.sub-tabs`, `.sub-tab`) are separate from the main tabs' (`.tabs`, `.tab`): change one without the other. |
| Description and buttons above a tab's panel | `TabHead` (same file) | `PageHeader` for a page's title row. |
| A list of mods | `ModList` + `ModItem` (`components/ModItem.tsx`) | Every mod row: picture, title, version, details on open. `before`/`after` for checkboxes and buttons, `included` for mods that ship with Factorio. |
| A server at a glance | `ServerSummary` (`components/ServerSummary.tsx`) | The dashboard card and the top of a server's page: name, status, players, port, times, warnings, Start/Stop. `page` for the server's own page; `onOpen` on the dashboard. |
| A history list | `HistoryList` (`components/HistoryList.tsx`) | Time, tag (`label` + `tone`), message, who (`by`). Used by server History, template History and download history. |
| A test server | `DraftTestPanel` with `TEMPLATE_TEST` or `newServerTest(...)` (`components/DraftTestPanel.tsx`) | The same panel for template drafts and new servers. Each stage says what is going on and what to do next (`says`), and one main button goes from starting the test to finishing (`finish`: Create server, Publish). |
| Settings editor | `ConfigEditor` (`components/ConfigEditor.tsx`) | Global Config, a template's Config and a server's Config: one panel with a section per group. |
| Run an API call with a toast | `run(fn, 'Done message')` (`ui.tsx`) | `toastError` / `toastSuccess` for the rest. |
| Icons | MUI icons, one import per icon | See CONTRIBUTING.md "Frontend icons". Never type a symbol (←, ✕, 🔔, ⚠) as an icon; in a line of text wrap the icon in `inline-icon`. Check the module exists first: some are named `…Outlined` (`CheckCircleOutlined`, `ErrorOutlineOutlined`). |

### Backend (`backend/src`)

| Need | Use | Notes |
| --- | --- | --- |
| Words people read | `t('area.key', { values })` from `lib/i18n.ts`, with the English in `src/i18n/en.json` | Errors, History lines, in-game chat, built-in descriptions. Something stored or built from parts is a `msg(key, values)`, worded when shown; a value can be another message, and `joined(list, key)` joins a list. Logs stay in English. Never compare a message's text in code: give the thing a kind or code. |
| Add a history entry | `ServerManager.event(id, kind, msg('history.x', { … }))`, or `addServerHistory` / `addRestartEvent` / `addTemplateHistory` (`db/history.ts`) | A line is a message key and values, so History reads in FSM's language. Records who did it automatically (`lib/actor.ts`: Admin, an API key, or FSM). Never `INSERT` into a history table directly. Save restore points are separate (`services/saveHistory.ts`). |
| Ask a running server something over RCON | `RconService.send` for the raw command; `players` (online now), `allPlayers` (everyone who has joined the world), `onlineCount`, `gameTime` for reads | A new read: a method on `RconService` that calls `send` and parses the reply with a parser in `lib/factorioReplies.ts`. |
| A test server | `BootTests` (`services/draftTest.ts`) and `mountTestRoutes` (`routes/testRoutes.ts`) | `DraftTestService` (template drafts) and `NewServerTestService` (new servers) share both. |
| Who is acting | `currentActor()` (`lib/actor.ts`) | Set per request by the auth middleware. |
| A background job | `Scheduled` (`lib/schedule.ts`) | Runs on a cron schedule: `new Scheduled(name, () => cronFromSettings, run, { fallback, runNow, firstAfterMs })`. Runs never overlap, errors are logged, `reschedule()` after the setting changes. Store the schedule as a cron string with a default (`SCHEDULES` in `services/advancedSettings.ts`) and edit it with `ScheduleField` on the frontend. Never write `setInterval`/`setTimeout` loops for a job. |
| Something that ticks every second | `Every` (`lib/every.ts`) | Only for loops, such as the restart countdowns; scheduled work uses `Scheduled`. |
| Validating a name, description, player or save name | `nameSchema`, `descriptionSchema`, `playerNameSchema`, `saveNameSchema` (`lib/schemas.ts`) | Same limits everywhere. |
| Checking a request body | `parse(schema, body, message?)` (`lib/schemas.ts`) | A 400 naming each bad field, or `message` when the route has a plainer way to say it. Never call `safeParse` and build the error yourself. |
| A JSON value in the kv table | `kvJson(db, key, fallback, schema?)` / `setKvJson` (`db/index.ts`) | Falls back when missing or damaged. Never `JSON.parse(kvGet(...))`. |
| Parsing what Factorio prints | `lib/factorioReplies.ts` | Keep every parser of a console reply there. |
| A database change | A new entry at the end of `MIGRATIONS` (`db/migrations.ts`) | Set `backwardCompatible` honestly; add a test in `test/migrations.test.ts`. |
| Template settings | `templateConfigSchema`, `parseConfig`, `storeConfig` (`services/templateConfig.ts`) | Removed keys go in `REMOVED` so old templates still parse. |
| Global or server game settings | `serverSettingsSchema` / `settingsProblem` (same file) | Checks the fields FSM knows and lets any other `server-settings.json` field through. |
| Reading a save | `openSave(file)` / `openSaveBuffer(buf)` (`services/saveFile.ts`) | Version, mods, scenario, in-game ticks, whether the zip is whole and holds a world. Reads only what it needs, at offsets; cached by path, size and time. Unknown fields are null; `requireSave` / `requireHeader` throw for callers that need them. Never `readFileSync` a save or parse its zip yourself. |
| Going back to a save | `ServerManager.restorePoint` / `savePoints.ts` (labels by name) / `SaveHistory` (trees, runs, autosaves) | Every restore goes through `restorePoint`: it keeps the world left and copies the point into place. Never decide what belongs to which branch by file times: use a point's recorded tree, run and `after` serial. Never play a restore point directly. |
| A timeline as a file | `timelineBundle.ts` (`writeBundle`, `unpackBundle`), `ServerManager.timelineExport` / `importTimeline` | One zip of stored entries and a `timeline.json`. Copy entries out with `storedEntries` (`saveFile.ts`), never by loading the zip. Bump the manifest `version` for a change older FSMs can't read. |
| Which Factorio a save needs | `savedIn`, `tooNew`, `newestFitting` (`services/worldVersion.ts`) | Every start checks its world against the version it runs, and every restore its save. Factorio can't open a save from any newer version, patch releases included. |
| Testing a route | `startApi()` (`test/http.ts`) | The real API (`src/app.ts`) on a free port with an in-memory database: `call`, `upload`, `download`. Docker's async methods and the internet are fenced off; give a test an answer with `ctx.docker.x = async () => …`. Import it before anything from `src`. |

## How we build FSM

Standards this project settled on. They hold unless the person you're working with says
otherwise for a particular case.

### UI

- **One way to look at one thing.** The same concept gets the same component everywhere: the
  server card is one component on the dashboard and atop a server's page, a template's tabs
  match a server's. If two places show the same thing differently, make them share it.
- **Buttons say how much they matter.**
  - Copper `primary`: the one main action in a place (Save now). When something more urgent
    appears (Undo restore), it takes the copper and the other steps down.
  - Copper tint (`tint-accent`): the main action on a row, such as Restore.
  - Grey default: other row actions, so they stand off the background.
  - `ghost`: quiet header actions and Cancel.
  - Red `danger` / `danger-ghost`: anything that deletes.
  - Green and red tints mean start and stop; don't reuse them for other things.
- **Dense lists don't carry buttons.** A row shows what something is, and clicking it opens a
  dialog with its details and actions. Destructive actions sit apart (Delete on the far left),
  so nothing is lost by a stray click.
- **Change things in a dialog, not in place.** Names and notes are edited in a dialog with Save
  and Cancel, not as text boxes that save as you type.
- **Confirm anything destructive, and say exactly what goes.** List it one kind per line
  (branches, autosaves, saves by name), then the space freed and "This can't be undone." Short
  lines and a list, never a wall of text. Before an action that rearranges things (a restore),
  say what it will do. Offer Undo where it can be done safely.
- **Rows stay one line high.** Cut long text with an ellipsis and put the rest in a tooltip.
  Prefer an MUI icon with a tooltip (the pin) to a sentence. Keep every row of a table in the
  same columns; never make a `<td>` itself a flex box (put a `.row` inside it).
- **Plain words, one vocabulary.** Say what happens in everyday terms ("deleted", not "go";
  "unsaved", not "updates"). Pick one word per idea and use it everywhere, from labels to
  History lines to errors to the website. For saves: a server plays its *world*; its history is
  *timelines* of *branches*; *saves* stay, *autosaves* age out unless *pinned*.
- **Labels and tabs.** Title Case for tab labels, with counts where they help ("Mods (12)",
  "Built-in Mods (3)"). A page's open tab lives in the address (`?tab=`), so refresh, Back and
  links keep it.
- **Fewer kinds of thing.** Before adding a new kind (another tag, another list, another
  section), see whether an existing one can hold it. Three tags beat seven.
- **Every word comes from a strings file** (`src/i18n/en.json` on each side, through `t()`), so FSM can
  be translated. Whole sentences, not pieces: a value or bold part inside a sentence is a
  placeholder or a `<Trans>` tag. Code never decides anything by a message's wording.
- **Dates, sizes and times** go through `format.ts`, which follows FSM Settings → Language and
  dates. **Lists that change by themselves** reload with `useLoad({ every })` or `usePoll`, which
  pause while the tab is hidden, rather than asking for a Refresh button.
- **Link to the website's docs for more.** Where a setting or feature has a page on
  `factorio-stack-manager.com`, link to it for the details. The link is an extra: the description and
  tooltips in place must still be enough to use it.
- **Built-in before custom, in the same order everywhere** (presets, templates, mods), with the
  default first.
- **Things stay where they are.** A control doesn't move when the state changes (Start and Stop
  share the bottom-right spot). Text side by side lines up: a status message and a description
  sit in separate columns at the same height. Sub-tabs sit in the same place on every page.
- **Forms run top to bottom in the order you fill them in.** Steps that depend on an earlier one
  stay locked until it's done. Pick from known values rather than typing them (a DNS zone).
  Passwords are masked, with an eye icon to show them.
- **A page's title is the item's name**, shown large once it has one.
- **Say why something is slow, and follow progress.** A short note explains a wait (the preview
  container starting); test logs open and scroll to the bottom on their own.

### Code

- **Reuse before writing.** Use the building blocks above. If one doesn't quite fit, extend it
  (a prop, an option) rather than copying it. Two copies of a helper become one shared helper.
- **One implementation per job.** Every restore goes through `restorePoint`; every start through
  `startServer`. A new way in calls the existing path; it doesn't add a second one.
- **Replace, then delete.** When new code takes over, remove the old code, its routes, its API
  calls and types, and its tests, in the same change or the next. Dead code is where bugs hide.
- **Keep documented APIs working.** API keys let scripts and agents use the HTTP API, so a
  documented route isn't simply removed: make it a thin alias onto the new code, or answer 410
  with what to use instead. Removing one is a breaking change (a MAJOR version).
- **Migrations are additive** where at all possible (`backwardCompatible: true`): add columns and
  tables, keep old ones so a rollback still runs, and test the migration from an old-shaped
  database. Don't move user files in a migration.
- **The model is in the code, not in file metadata.** Never decide what a save is, or where it
  belongs, from file times or inodes; record it (tree, run, autosave serial) when FSM makes it.
  Match files by name, or by size and whole seconds, which survive copying the data folder.

### Product

- **Simple models over special cases.** When the screen needs many explanations, the model is
  too complicated; simplify the model rather than adding words.
- **Design out edge cases.** Before handling an awkward case, ask whether the UI needs to allow
  it at all. Remove the path into it: set a value in one place only (map generation in the
  new-server wizard, the version on the template), lock steps until earlier ones are done, make
  the risky action do the safe thing first (Keep only this branch saves before it prunes). A
  state the UI can't reach needs no code, warning or test. Only when a case can't be designed
  away, check for it when it actually happens; never add warnings, confirmations or blocking
  checks in advance for something unlikely.
- **Never lose the player's world silently.** Before anything replaces or deletes a world, keep
  a copy (Left off here, Before update, kept-<date>). Keep anything uncertain; saves are small.
- **Don't play what you keep.** The server plays its world file; saves are copied into place,
  never played directly, so playing never changes a save.
- **Factorio's behaviour is the ground truth.** A graceful stop writes the world back to the
  file it loaded; a kill or crash doesn't; autosaves rotate through a few slots. Design around
  what Factorio does, and check it on a real server when it matters.
- **Show what will happen, then do exactly that.** The UI describes an action's effect using the
  same rules the server applies.
- **Getting going stays simple.** Wizards default sensibly and skip what can be skipped (New
  server inside a template goes straight to that template). Extra choices are optional, never
  in the way.
- **FSM's settings are separate from Factorio's.** Schedules, restarts and retention are FSM's;
  `server-settings.json` is Factorio's. A time or limit that was hardcoded becomes a setting under
  FSM Settings → Advanced. Background jobs run inside the app on cron schedules (`Scheduled`),
  never as host cron jobs.
- **Legacy cases get a fix button, not ongoing support.** Something older versions left behind
  (a server's own copy of its mods) gets one button that brings it up to date, not code paths
  that keep it working.

### Documentation

- **The website is the main home for user docs.** Guides, settings, upgrade notes, troubleshooting and
  the API are written and organized in the
  [website's repo](https://github.com/OccamsChainsaw42/factorio-stack-manager-site) and read at
  `factorio-stack-manager.com`. This repo links to them instead of keeping its own copy.
- **Don't add user docs here.** When a change needs docs, write them on the website and link to them.
  The website describes the released version, so publish them when the change is released.
- **A change to FSM updates the website too.** When a change adds, removes or alters something a user
  sees or sets, work out which website pages it affects and write their update as part of the same work:
  the feature's page, the guide, the reference page and any screenshot that no longer matches. The
  website's `AGENTS.md` ("Structure") says what goes on which page. Name the pages in the PR, or say that
  none are affected.
- **Every release ends with the website.** Text for unreleased changes waits in a draft PR on the website's repo,
  since merging there publishes it. Once the FSM release is out, check that text against it, retake the pictures
  it changes, show the result, and merge the PR after a clear yes. The release isn't finished until that's done.
- **What stays here:** a short `README.md` that says what FSM is and links to the website, and docs for
  people working on the code (`AGENTS.md`, `CONTRIBUTING.md`, `TODO.md`, the skills). The Docker Hub
  page and the Unraid template keep the short text they need, and link to the website for the rest.
- **Pointer pages stay.** `UPGRADING.md`, `docs/API.md` and `docs/multiple-fsms.md` only link to the website.
  Older versions of FSM and people's compose files link to them, and to `README.md`'s usage statistics and
  "Can't connect by domain name" headings, so keep those files and headings, and don't add docs to them.

### Testing and checking

- **Test the behaviour, in words.** Name tests for what they show ("a pinned autosave never ages
  out"). Cover each rule, and add a random-sequence test with invariants for anything stateful
  (see `restorePoints.test.ts`).
- **Fakes where they suffice, real Factorio where they don't.** Script a probe against the real
  image for anything the fakes can't tell (save header contents, shutdown saves, tick counts).
- **Run every suite, and read the result, not just the count.** A run can pass every test and
  still fail on an unhandled error: check the exit code (`echo exit=$?`) and look for
  "Unhandled". CI fails on those.
- **Check the dev site picked up the change** (`docker logs --since 1m fsm-dev-backend-1`), and
  restart the backend if `tsx watch` missed it.
- **Check UI with tests, not screenshots,** unless a screenshot is asked for.

### Working together

- **Discuss, then build.** Answer "why" and "what does X do" questions before changing anything.
  When there's a real choice, give numbered options with a recommendation, and discuss a name
  before using it. Changes to a plan aren't approval: build after a clear "do it" or "do option
  2".
- **Commit only when asked**, grouped sensibly or split as asked. Never commit `data/` or
  `.claude/worktrees/`.
- **"Review todo" means show `TODO.md`**, with no analysis. "Add to todo: …" means add that item
  and nothing more.
- **"Make that a rule" means write it in this file.** When someone asks for something to be a rule,
  add it here in the section it fits, in plain words, and say where it went. Agreeing to it in chat
  isn't enough. Commit it straight away, without asking and without pushing.
- **Changes to working docs get their own commit.** A change to this file, a skill,
  `CONTRIBUTING.md` or another doc about how we work is committed by itself, one commit per change,
  never mixed in with code.
- **Review for consistency before committing a large change.** Look across the app for places
  that now look or behave differently from the new work.
- **When another session has worked on the repo**, check `TODO.md` against the code and report
  what's done before starting.
- **Merge in a git worktree**, never in the dev tree the containers mount (a merge there crashes
  the dev backend). PRs follow the sign-off below unless told not to wait.

## Running checks

There is no Node on the host. Run checks in the dev containers:

```bash
docker exec fsm-dev-backend-1 sh -c 'npm run typecheck; npm test'      # tests take 2+ minutes
docker exec fsm-dev-frontend-1 sh -c 'npm run typecheck; npx vitest run; npm run build'
```

After a change to saves, restores or timelines, also run the real-Factorio smoke test (about five
minutes; it makes and deletes two throwaway servers):
`docker exec -w /app fsm-dev-backend-1 node scripts/smoke-saves.mjs` (for another FSM, set `SMOKE_API`
and `DATA_DIR`; see the script's header).

`node --test scripts/*.test.mjs` (in a `node:26` container) includes a check that every request
in `frontend/src/api.ts` has a backend route.

The dev backend runs under `tsx watch`, which can miss a change (especially after a file is
deleted). Check `docker logs --since 1m fsm-dev-backend-1` for a restart, and
`docker restart fsm-dev-backend-1` if it didn't.

## Agent workflows

Reusable, repo-specific workflows for AI coding agents live under `.claude/skills/`
(one directory per workflow, each with a `SKILL.md` describing when and how to use
it). Currently:

- `generate-pr` — drafts a PR from the real diff using this repo's PR template.
- `preflight` — runs the full local CI-equivalent check suite against the current
  branch before opening or updating a PR.

## Human sign-off before opening a PR

A request like “open a PR” starts the `generate-pr` workflow. Show the exact title
and full body, ask “Should I open this PR as shown?”, and end your turn. Push the
branch for the PR and create it only after the user replies approving that preview.
If the title or body changes, show the revised preview and wait for approval again.
This applies to draft and ready-for-review PRs through any tool.

## Commit and PR authorship

Commits and PRs in this repo should read as the human contributor's own. When an AI
coding assistant (Claude, Codex, Copilot, or any other tool) does the work, do not add
a `Co-Authored-By: <assistant>` trailer, a "Generated by ..." notice, or any other
attribution to the assistant — in commit messages, PR titles, or PR descriptions.
