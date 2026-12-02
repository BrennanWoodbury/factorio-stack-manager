# Save before restore implementation plan

Implement the approved [design](../specs/2026-12-01-save-before-restore-design.md) in the local Saves prototype. Use the existing React dialogs, TypeScript server lifecycle lock, live capture, and SQLite history.

- [x] Test and implement the optional `preRestoreSaveName` on checkpoint, named save and immediate backup restores in the server routes and manager. Validate the target and capture a running world under the same lock before replacing it. A failed capture leaves the server running. Preserve a successful capture if a later step fails.
- [x] Test and persist an optional capture reference through restore finalization and History, including across restarts, deletion, and reuse of the name. Existing runs have no capture reference.
- [x] Test and implement the opt-in restore field, duplicate and invalid name feedback, unchecked and stopped behavior, and the link from the completed run to its library entry. Preserve normal retention controls and support both Saves and History.
- [x] Run both complete test suites, type checks, and builds. Exercise a running Factorio restore locally, including an edited name, and serve the built preview.
