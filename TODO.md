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

Brennan's audit of `:scratch` (`3630392`, 2026-12-19), checked against `cb7ae07` on
2026-12-20. Already fixed: 4, 24, most of 25 and the smoke-script message check. Numbers are
the audit's.

### Release blockers

- **1. Keep only this branch deletes saves it never listed.** The dialog sends only the
  server ID and the server works out a fresh list on confirm. Send what was shown and answer
  409 when it no longer matches, like a stale restore.
- **2. Replacing the save in Bring a save keeps the first save's template.** Uploading a new
  save should clear `importTemplateId`/`importDone` so the template is made again from it.
- **3. A second tab erases the game password.** Global and server Config send the whole
  `settings` object; send only the edited fields (`updateSettings`/`setGlobalAdvancedSettings`
  take `fields`). Same root cause: the raw JSON editor applies over an old snapshot of the form.
- **5. Retention deletes the autosave a branch started from.** A restore holds only later
  autosaves; hold the source too, or change the Advanced help's promise.
- **6 and 31. Worlds fail to boot with unknown autoplace controls.** `getMapGenSettings`
  merges vanilla controls (`coal`, `crude-oil`) back in, and a map from a Base Game save carries
  Space Age planets' controls. Breaks Quick start for Pyanodons.

### New-server wizard

- **7.** A map string that was never decoded shows as Decoded after a reload.
- **8.** On resume, a saved map counts as edited, so a later template pick skips its default
  preset (Peaceful, locked seed).
- **9.** Draft saves swallow errors: quick edits before Back are lost, and a 101-character
  name blocks every later save while "Saved as you go" still shows.
- **10.** Browser Back after creating a server sticks on Loading.

### Config and settings

- **11.** A failed Global Config save is partly kept: check every field first, then write.
- **12.** An existing autosave interval of 0 blocks saving unrelated settings.
- **13.** A slow display-preferences reply remounts the app and erases typing.
- **14.** A schedule's next run is worked out in the browser's time zone, not the server's.
- **29.** An unknown `#fragment` on Config throws a selector error and blanks the page.
- **30.** The read-only API key hint ends in "read logs.false".

### Server Templates and presets

- **15.** Setting the default preset (or leaving to view one) drops unsaved draft edits.
- **16.** A locked preset matching a built-in disappears on reimport.
- **17.** Export/import doesn't keep the default preset.
- **18.** Reset leaves a changed default preset in place.
- **19.** A custom default with a built-in's name can't be published ("nothing changed").
- **20.** Editing only the Description makes the mods need testing again.
- **21.** Importing a template with a duplicate mod gives a raw 500 and leaves an empty
  template.
- **22.** A custom mod whose ZIP is missing still offers Download, which opens a raw 404.
- **23.** "Not downloaded yet" still names a mod after it's removed.

### Layout, accessibility and API

- **25.** The retired `test-create` and per-server image update routes answer 404; answer 410
  with what to use instead.
- **26.** Controls overlap at 375 px (Advanced labels, Global Config, the bell menu): re-measure
  after the tab and panel changes.
- **27.** A long name on a running server's card widens the dashboard.
- **28.** A stopped server's row can't be opened from the keyboard, and Tab escapes dialogs.
- **32.** Creating a server ignores `dnsEnabled: false`: the insert leaves out `dns_enabled`.
- The preview-archive validator needs tarfile's `filter`, missing in Python 3.11.
