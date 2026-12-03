import type { DB } from './index.js';

/** A template's history: what was published, as a note. Only ever added to. */
export class TemplateEvents {
  constructor(private readonly db: DB) {}

  add(templateId: string, note: string): void {
    this.db
      .prepare("INSERT INTO template_events (template_id, at, kind, actor, note, changes) VALUES (?, ?, 'published', '', ?, '[]')")
      .run(templateId, new Date().toISOString(), note.trim());
  }

  list(templateId: string): { id: number; at: string; note: string }[] {
    return this.db
      .prepare<{ id: number; at: string; note: string }>(
        "SELECT id, at, note FROM template_events WHERE template_id = ? AND kind = 'published' ORDER BY id DESC",
      )
      .all(templateId);
  }

  forget(templateId: string): void {
    this.db.prepare('DELETE FROM template_events WHERE template_id = ?').run(templateId);
  }
}
