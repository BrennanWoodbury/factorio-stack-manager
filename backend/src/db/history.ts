import type { DB } from './index.js';
import { currentActor } from '../lib/actor.js';
import { hasKey, say, t, type Message } from '../lib/i18n.js';

export type { Message };

/*
 * Every history entry FSM keeps is added here, so each one records when and who
 * (lib/actor: Admin, an API key, or FSM) the same way:
 *   - addServerHistory: a server's History tab (ServerManager.event wraps it).
 *   - addRestartEvent: restart countdowns; also shown in the server's History and as notifications.
 *   - addTemplateHistory: a Server Template's published versions.
 * Saves and restore points are a different thing, kept by services/saveHistory.
 *
 * A line is a message key from src/i18n and its values, never finished text, so History reads in
 * FSM's language whenever it's shown. The text in the language of the moment is kept beside them,
 * for lines written before keys and for an older build.
 */

/** The text of a stored line: from its key when it has one this build knows, else as written. */
export function historyText(row: { message: string; message_key?: string | null; message_params?: string | null }): string {
  if (!row.message_key || !hasKey(row.message_key)) return row.message;
  try {
    return t(row.message_key, row.message_params ? JSON.parse(row.message_params) : {});
  } catch {
    return row.message;
  }
}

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
export function addServerHistory(db: DB, serverId: string, kind: ServerEventKind, message: Message, at = new Date()): void {
  db.prepare('INSERT INTO server_events (server_id, at, kind, message, message_key, message_params, actor) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(serverId, at.toISOString(), kind, say(message), message.key, JSON.stringify(message.params ?? {}), currentActor());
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
    .prepare<ServerEvent & { message_key: string | null; message_params: string | null }>(
      `SELECT * FROM (
         SELECT 'e' || id AS id, at, kind, message, message_key, message_params, actor AS by FROM server_events WHERE server_id = ?
         UNION ALL
         SELECT 'r' || id AS id, at, kind, message, message_key, message_params, actor AS by FROM restart_events
           WHERE server_id = ? AND kind IN ('countdown', 'delayed', 'canceled', 'warning')
       ) ORDER BY at DESC, id DESC LIMIT ?`,
    )
    .all(serverId, serverId, limit)
    .map(({ message_key, message_params, ...row }) => ({ ...row, message: historyText({ message: row.message, message_key, message_params }) }));
}

/** What the restart countdowns write. */
export type RestartEventKind = 'countdown' | 'delayed' | 'canceled' | 'restarted' | 'failed' | 'warning';

/** Write down something about a server's restart, as whoever is acting now. Keeps the newest 200. */
export function addRestartEvent(db: DB, serverId: string, kind: RestartEventKind, message: Message, at = new Date()): void {
  db.prepare('INSERT INTO restart_events (server_id, at, kind, message, message_key, message_params, actor) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(serverId, at.toISOString(), kind, say(message), message.key, JSON.stringify(message.params ?? {}), currentActor());
  db.prepare('DELETE FROM restart_events WHERE id <= (SELECT MAX(id) FROM restart_events) - ?').run(200);
}

/** Write down a published version of a Server Template, with its note, as whoever is acting now. */
export function addTemplateHistory(db: DB, templateId: string, note: string, kind: 'published' | 'reset' = 'published'): void {
  db.prepare("INSERT INTO template_events (template_id, at, kind, actor, note, changes) VALUES (?, ?, ?, ?, ?, '[]')")
    .run(templateId, new Date().toISOString(), kind, currentActor(), note.trim());
}
