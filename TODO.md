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
- Some icons sit slightly above their text, such as New template, New preset,
  Refresh and the running flag. The `icon-text` class in styles.css lines them up.

## Pop-ups

- Two places still use the browser's plain text prompt: naming a manual save
  (SaveLibrary) and saving a preset while creating a server (MapGenEditor).

## Bigger work

- Rework global settings and configuration.
- Rework creating a new server so it uses the new systems better (Server
  Templates, presets and Config).
- Update the color scheme to be less monochrome.
- Make better use of the space at the edges of the screen.
- DNS: hide everything DNS-related while DNS isn't set up in FSM. Once it is,
  servers without a subdomain aren't registered with Cloudflare, and that
  never causes a failure.
- Make new-server drafts work like the other drafts (templates and presets),
  and stop them from expiring.
- Refactor how Factorio image updates are handled.
- Show each server's total in-game time on its card, read from its save.
