# To do

Small jobs left for a later session.

## Icons

- Some icons are typed symbols and some are MUI icons. Use MUI icons everywhere
  (see "Frontend icons" in README.md). Typed symbols to replace:
  - `←` back buttons: CreateServerForm, ServerDetail, ModpackDetail, TemplateDetail
  - `+ New server`: Dashboard
  - `✕` remove buttons: Dashboard, ModsPanel, NameRows, WizardMods
  - `×` close button: ui.tsx
  - `🔔` notifications: NotificationsCenter
  - `✓` results: CreateServerForm, ResultMessage, DnsSettingsPanel
  - `⚠` warnings: PackPreviews
  - `👥` players: Dashboard server cards, ServerDetail, the header counts
- Some icons sit slightly above their text, such as New template, New preset,
  Refresh and the running flag. The `icon-text` class in styles.css lines them up.

## Bigger work

- Update the color scheme to be less monochrome. The dashboard and server
  controls have tinted buttons; the rest of the app still uses the flat ones.
- Review for reusability: pop-ups, buttons, tabs, test servers and the like should
  each be one reusable module, used everywhere they appear.
- Remove the leftover per-server image update recovery code in serverManager.ts
  (pending_image_updates, prepareFinalImage and friends) once no install can still be
  mid-update from an older build.
- Review the code for hard-coded times and other settings, and move them to a new
  FSM Settings → Advanced tab.
