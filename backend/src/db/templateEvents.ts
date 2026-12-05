import type { DB } from './index.js';
import { addTemplateHistory } from './history.js';

/** A template's history: what was published, as a note. Only ever added to. */
export class TemplateEvents {
  constructor(private readonly db: DB) {}

  add(templateId: string, note: string): void {
    addTemplateHistory(this.db, templateId, note);
  }

  /** Newest first. `by` is who published it; empty for versions from before that was kept. */
  list(templateId: string): { id: number; at: string; note: string; by: string }[] {
    return this.db
      .prepare<{ id: number; at: string; note: string; by: string }>(
        "SELECT id, at, note, actor AS by FROM template_events WHERE template_id = ? AND kind = 'published' ORDER BY id DESC",
      )
      .all(templateId);
  }

  forget(templateId: string): void {
    this.db.prepare('DELETE FROM template_events WHERE template_id = ?').run(templateId);
  }
}
