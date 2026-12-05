# To do

Small jobs left for a later session.

## Icons

- Some icons are typed symbols and some are MUI icons. Use MUI icons everywhere
  (see "Frontend icons" in README.md). Typed symbols to replace:
  - `←` back buttons: CreateServerForm, NewServerStart, ServerDetail, ModpackDetail, TemplateDetail
  - `+ New server`: Dashboard
  - `✕` remove buttons: ModsPanel, NameRows
  - `×` close button: ui.tsx
  - `🔔` notifications: NotificationsCenter
  - `✓` / `✗` results: CreateServerForm, ResultMessage, DnsSettingsPanel
  - `⚠` warnings: PackPreviews
  - `👥` players: Dashboard server cards, ServerDetail
  - `▸` drawer chevron: Collapsible
  (`→` in text such as "1.0 → 1.1" stays as text.)
- Some icons sit slightly above their text, such as New template, New World Gen Preset,
  Refresh and the running flag. The `icon-text` class in styles.css lines them up.

## Templates

- Add a built-in Server Template with every mod the user has bookmarked on factorio.com,
  with a fitting name and description.
- A server that isn't following its template, because it has its own copy of an earlier
  version's mods, shows "Template: … (own copy of an earlier version)". Reword it so it's
  clear, and add a **Follow this template again** button on the server page that links it
  back to the template's shared mods.

## Navigation

- Show FSM Settings in the top bar as a gear icon only (with an accessible label).
- Move Defaults from Server Configuration back to FSM Settings.
- Undo the Server Configuration button: put Server Templates (with its World Gen Presets
  sub-tab) and Global Config back in the top bar as their own buttons.

## Servers

- Give the two sections of a server's Console tab (the console and the container logs
  below it) headers.
- In the new server wizard, the back button should return to its first screen, the one
  with the three ways to start, not leave the wizard.
- Rename the new server wizard's "Bring a server from elsewhere" option to "Bring a save"
  (CreateServerForm.tsx, in its label and the two messages that mention it).
- In the new server wizard's custom option ("New server"), show more about each Server Template's mods
  on its template step, such as the mod list with names and versions, not just a count,
  so it's clear what a server will get.
- In the new server wizard, start a world preview container as soon as a Server Template is
  chosen and keep it ready, so the first preview on the world step is quick. It closes like
  any unused preview (FSM Settings → Advanced → Close an unused preview after).
- On the new server wizard's world step, drop the **From a save** tab and make it a section
  of the **Map string** tab, below the map string box. It reads a save's map exchange string,
  so it's another way to fill in the map string.

## FSM Settings

- Add a setting under FSM Settings → Advanced (Tests and previews) to turn off refreshing
  world previews automatically as settings change, for low-resource hosts. When off, a
  preview is only made when you click to refresh it.

## Bigger work

- Update the color scheme to be less monochrome. The dashboard and server
  controls have tinted buttons; the rest of the app still uses the flat ones.
- Review for reusability: pop-ups, buttons, tabs, test servers and the like should
  each be one reusable module, used everywhere they appear.

## Large projects

- Blueprint synchronization across servers, using blueprint storage
  (`blueprint-storage.dat`).
