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
- Some icons sit slightly above their text, such as New template, New preset,
  Refresh and the running flag. The `icon-text` class in styles.css lines them up.

## Templates

- Make **Ignore mod updates** part of the template, changed in a draft and published
  like the rest. Put it in the name / description section.
- Add a built-in Server Template with every mod the user has bookmarked on factorio.com,
  with a fitting name and description.
- Find out what "an earlier version of this template" means on a server and what causes
  it, then make it clear or fix it.

## Navigation

- Call presets "World Gen Presets" everywhere, including the tab on a template's page
  (some places say Presets, others World Gen Presets).
- Replace the Server Templates, Presets and Global Config buttons in the top bar with
  one **Server Configuration** button. Its page has three tabs: Server Templates,
  World Gen Presets and Global Config.
- Move FSM Settings → Defaults (the default Server Template and World Gen Preset for new
  servers) to the Server Configuration page.

## Servers

- Make the "Edit game settings as JSON" text area bigger.
- Give the server's Config tab sub-tabs, Factorio settings and FSM settings, to match
  Global Config.
- On the dashboard, the template group's title and its **Open template** button both
  open the template. Keep the button and make the title plain text.
- Find out whether scheduled backups run only while the server is running, or only with
  players on, and say so where backups are set.

## Cleanup

- Check that test servers and previews always remove their containers and images.
  Orphaned images show up in Unraid.

## Bigger work

- Update the color scheme to be less monochrome. The dashboard and server
  controls have tinted buttons; the rest of the app still uses the flat ones.
- Review for reusability: pop-ups, buttons, tabs, test servers and the like should
  each be one reusable module, used everywhere they appear.

## Large projects

- Blueprint synchronization across servers, using blueprint storage
  (`blueprint-storage.dat`).
