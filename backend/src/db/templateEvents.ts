import type { DB } from './index.js';
import { addTemplateHistory } from './history.js';

/** A template's history: what was published, as a note. Only ever added to. */
export class TemplateEvents {
  constructor(private readonly db: DB) {}

  /** `reset`: put back to the built-in version, rather than published. */
  add(templateId: string, note: string, kind: 'published' | 'reset' = 'published'): void {
    addTemplateHistory(this.db, templateId, note, kind);
  }

  /** Newest first. `by` is who published it; empty for versions from before that was kept. */
  list(templateId: string): { id: number; at: string; kind: 'published' | 'reset'; note: string; by: string }[] {
    return this.db
      .prepare<{ id: number; at: string; kind: 'published' | 'reset'; note: string; by: string }>(
        "SELECT id, at, kind, note, actor AS by FROM template_events WHERE template_id = ? AND kind IN ('published', 'reset') ORDER BY id DESC",
      )
      .all(templateId);
  }

  forget(templateId: string): void {
    this.db.prepare('DELETE FROM template_events WHERE template_id = ?').run(templateId);
  }
}
