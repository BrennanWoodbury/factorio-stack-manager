import type { DB } from './index.js';
import { currentActor } from '../lib/actor.js';

/*
 * Every history entry FSM keeps is added here, so each one records when and who
 * (lib/actor: Admin, an API key, or FSM) the same way:
 *   - addServerHistory: a server's History tab (ServerManager.event wraps it).
 *   - addRestartEvent: restart countdowns; also shown in the server's History and as notifications.
 *   - addTemplateHistory: a Server Template's published versions.
 * Saves and restore points are a different thing, kept by services/saveHistory.
 */

/** What a server's History shows. */
export type ServerEventKind =
  | 'created' | 'start' | 'stop' | 'restart' | 'update' | 'failed'
  | 'settings' | 'mods' | 'template' | 'restore' | 'save' | 'backup'
  // From the restart countdowns.
  | 'countdown' | 'delayed' | 'canceled' | 'warning';

export interface ServerEvent {
  id: string;
  at: string;
  kind: ServerEventKind;
  message: string;
  /** Who did it: Admin, an API key, or FSM. */
  by: string;
}

/** Each server keeps this many. */
const KEEP = 500;

/** Write down something that happened to a server, as whoever is acting now. */
export function addServerHistory(db: DB, serverId: string, kind: ServerEventKind, message: string, at = new Date()): void {
  db.prepare('INSERT INTO server_events (server_id, at, kind, message, actor) VALUES (?, ?, ?, ?, ?)')
    .run(serverId, at.toISOString(), kind, message, currentActor());
  db.prepare(
    `DELETE FROM server_events WHERE server_id = ? AND id NOT IN
       (SELECT id FROM server_events WHERE server_id = ? ORDER BY id DESC LIMIT ?)`,
  ).run(serverId, serverId, KEEP);
}

/**
 * A server's history, newest first: its own events and the restart countdowns. A restart
 * itself is recorded when the server starts, so the countdown's own "restarted" and
 * "failed" lines are left out.
 */
export function serverEvents(db: DB, serverId: string, limit = KEEP): ServerEvent[] {
  return db
    .prepare<ServerEvent>(
      `SELECT * FROM (
         SELECT 'e' || id AS id, at, kind, message, actor AS by FROM server_events WHERE server_id = ?
         UNION ALL
         SELECT 'r' || id AS id, at, kind, message, actor AS by FROM restart_events
           WHERE server_id = ? AND kind IN ('countdown', 'delayed', 'canceled', 'warning')
       ) ORDER BY at DESC, id DESC LIMIT ?`,
    )
    .all(serverId, serverId, limit);
}

/** What the restart countdowns write. */
export type RestartEventKind = 'countdown' | 'delayed' | 'canceled' | 'restarted' | 'failed' | 'warning';

/** Write down something about a server's restart, as whoever is acting now. Keeps the newest 200. */
export function addRestartEvent(db: DB, serverId: string, kind: RestartEventKind, message: string, at = new Date()): void {
  db.prepare('INSERT INTO restart_events (server_id, at, kind, message, actor) VALUES (?, ?, ?, ?, ?)')
    .run(serverId, at.toISOString(), kind, message, currentActor());
  db.prepare('DELETE FROM restart_events WHERE id <= (SELECT MAX(id) FROM restart_events) - ?').run(200);
}

/** Write down a published version of a Server Template, with its note, as whoever is acting now. */
export function addTemplateHistory(db: DB, templateId: string, note: string): void {
  db.prepare("INSERT INTO template_events (template_id, at, kind, actor, note, changes) VALUES (?, ?, 'published', ?, ?, '[]')")
    .run(templateId, new Date().toISOString(), currentActor(), note.trim());
}
