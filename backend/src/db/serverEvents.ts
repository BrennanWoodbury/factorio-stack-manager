import type { DB } from './index.js';
import { currentActor } from '../lib/actor.js';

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
export function recordServerEvent(db: DB, serverId: string, kind: ServerEventKind, message: string, at = new Date()): void {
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
