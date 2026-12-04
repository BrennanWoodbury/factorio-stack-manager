# To do

Small jobs left for a later session.

## Icons

- Some icons are typed symbols and some are MUI icons. Use MUI icons everywhere
  (see "Frontend icons" in README.md). Typed symbols to replace:
  - `←` back buttons: CreateServerForm, ServerDetail, ModpackDetail, TemplateDetail
  - `+ New server`: Dashboard
  - `✕` remove buttons: Dashboard, ModsPanel, WhitelistPanel, WizardMods
  - `×` close button: ui.tsx
  - `🔔` notifications: NotificationsCenter
  - `✓` results: CreateServerForm, ResultMessage, DnsSettingsPanel
  - `⚠` warnings: PackPreviews
  - `👥` players: Dashboard server cards, ServerDetail, the header counts
- Some icons sit slightly above their text, such as New template, New preset,
  Refresh and the running flag. The `icon-text` class in styles.css lines them up.

## Pop-ups

- Two places still use the browser's plain text prompt: naming a manual save
  (SaveLibrary) and saving a preset while creating a server (MapGenEditor).

## Bigger work

- Rework global settings and configuration.
- Update the color scheme to be less monochrome. The dashboard and server
  controls have tinted buttons; the rest of the app still uses the flat ones.
- Make better use of the space at the edges of the screen. The dashboard, new
  server, templates and presets are full width; the server page and Settings
  are still in the narrow column.
- Refactor how Factorio image updates are handled.
- Add a global Stop all servers button.
