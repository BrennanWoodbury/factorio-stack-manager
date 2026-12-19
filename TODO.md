# To do

Small jobs left for a later session.

## Large projects

- Blueprint synchronization across servers, using blueprint storage
  (`blueprint-storage.dat`).

## From manual regression testing

Reproduced on a fresh install of `:scratch` (`3630392`) on 2026-12-18.

### Server tests

- **Having to click Looks good is confusing and not intuitive.** A test can't pass by itself: with no
  click within 10 minutes it stops without a result.
  - Idea: pass by itself after a short run with a clean log, and ask only when the log shows
    problems. To agree: how long to run, and whether warnings count.
  - Code: `services/draftTest.ts`, `components/DraftTestPanel.tsx`.
- **Easy to hit Test again by accident.** After Looks good the button stays clickable with no sign it
  worked, then Test again takes its place within about a second. A second click there starts a new
  test and loses the pass.
  - After the click, show "Finishing…", disabled, until the test has ended.
  - Put Test again somewhere else, away from where Looks good was.
  - May change with the item above, so do them together.
  - Code: `components/DraftTestPanel.tsx`.

### Everywhere

- **Make the feedback button bigger (maybe even a banner).** It's a small grey link in the footer.
  - Idea: a button with an icon in the top bar, going to the same GitHub page. To agree: button or
    banner.
  - Code: `components/Footer.tsx`, `App.tsx`.
