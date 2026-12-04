import type { DB, SqlValue } from './index.js';

export interface MapGenTemplateRow {
  id: string;
  name: string;
  description: string;
  settings_json: string; // the map-gen-settings.json object as JSON
  /** The template it belongs to; null for the global list every template can use. */
  modpack_id: string | null;
  /** Changed enemy, pollution and research settings (JSON), if any. */
  map_settings_json?: string | null;
  /** 1 for a pre-made preset, which can't be edited. */
  builtin?: number;
  /** What a locked seed's world depended on when it was locked (JSON). */
  seed_context: string | null;
  /** In a draft: the live preset this one will replace. */
  origin_id?: string | null;
  created_at: string;
  updated_at: string;
}

/** Data access for the shared map-generation template registry. */
export class MapGenTemplatesRepo {
  constructor(private readonly db: DB) {}

  insert(row: Pick<MapGenTemplateRow, 'id' | 'name' | 'description' | 'settings_json' | 'modpack_id'> & { seed_context?: string | null; origin_id?: string | null; map_settings_json?: string | null; builtin?: number }): void {
    this.db
      .prepare(
        `INSERT INTO map_gen_templates (id, name, description, settings_json, modpack_id, seed_context, origin_id, map_settings_json, builtin)
         VALUES (@id, @name, @description, @settings_json, @modpack_id, @seed_context, @origin_id, @map_settings_json, @builtin)`,
      )
      .run({ seed_context: null, origin_id: null, map_settings_json: null, builtin: 0, ...row } as unknown as Record<string, SqlValue>);
  }

  getById(id: string): MapGenTemplateRow | undefined {
    return this.db.prepare<MapGenTemplateRow>('SELECT * FROM map_gen_templates WHERE id = ?').get(id);
  }

  /** A name only has to be unique within one template. */
  getByName(name: string, modpackId: string | null): MapGenTemplateRow | undefined {
    return this.db
      .prepare<MapGenTemplateRow>('SELECT * FROM map_gen_templates WHERE name = ? AND modpack_id IS ?')
      .get(name, modpackId);
  }

  list(): MapGenTemplateRow[] {
    return this.db
      .prepare<MapGenTemplateRow>(
        `SELECT * FROM map_gen_templates WHERE modpack_id IS NULL
           OR modpack_id NOT IN (SELECT id FROM modpacks WHERE draft_of IS NOT NULL OR published = 0) ORDER BY (builtin = 1 AND name = 'Default') DESC, name ASC`,
      )
      .all();
  }

  update(
    id: string,
    fields: Partial<Pick<MapGenTemplateRow, 'name' | 'description' | 'settings_json' | 'seed_context' | 'map_settings_json' | 'builtin'>>,
  ): void {
    const keys = Object.keys(fields);
    if (keys.length === 0) return;
    const setClause = keys.map((k) => `${k} = @${k}`).join(', ');
    this.db
      .prepare(`UPDATE map_gen_templates SET ${setClause}, updated_at = datetime('now') WHERE id = @id`)
      .run({ ...fields, id } as unknown as Record<string, SqlValue>);
  }

  listByModpack(modpackId: string): MapGenTemplateRow[] {
    return this.db
      .prepare<MapGenTemplateRow>(`SELECT * FROM map_gen_templates WHERE modpack_id = ? ORDER BY (builtin = 1 AND name = 'Default') DESC, name ASC`)
      .all(modpackId);
  }

  deleteByModpack(modpackId: string): void {
    this.db.prepare('DELETE FROM map_gen_templates WHERE modpack_id = ?').run(modpackId);
  }

  /** Presets whose template an older build deleted. */
  hasOrphans(): boolean {
    return !!this.db
      .prepare('SELECT 1 FROM map_gen_templates WHERE modpack_id IS NOT NULL AND modpack_id NOT IN (SELECT id FROM modpacks) LIMIT 1')
      .get();
  }

  adoptOrphans(modpackId: string): void {
    this.db
      .prepare('UPDATE map_gen_templates SET modpack_id = ? WHERE modpack_id IS NOT NULL AND modpack_id NOT IN (SELECT id FROM modpacks)')
      .run(modpackId);
  }

  /** Built-in presets that are still copied into templates, from before the global list. */
  builtinCopies(): MapGenTemplateRow[] {
    return this.db.prepare<MapGenTemplateRow>('SELECT * FROM map_gen_templates WHERE builtin = 1 AND modpack_id IS NOT NULL').all();
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM map_gen_templates WHERE id = ?').run(id);
  }
}
