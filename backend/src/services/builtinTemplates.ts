import { randomUUID } from 'node:crypto';
import type { ModpackRow, ModpacksRepo } from '../db/modpacksRepo.js';
import { KNOWN_BUNDLED_MODS } from './imageProfile.js';
import type { MapGenTemplateService } from './mapGenTemplateService.js';
import type { TemplateDraftService } from './templateDrafts.js';
import { t } from '../lib/i18n.js';

export const BUILTINS = [
  { key: 'base-stable', base: 'vanilla', tag: 'stable', was: 'Vanilla' },
  { key: 'base-experimental', base: 'vanilla', tag: 'latest', was: null },
  { key: 'space-age-stable', base: 'space_age', tag: 'stable', was: 'Space Age' },
  { key: 'space-age-experimental', base: 'space_age', tag: 'latest', was: null },
  {
    key: 'bookmarks', base: 'space_age', tag: 'stable', was: null,
  },
] as const;

/** The built-in template whose mods are the account's mod portal bookmarks. */
export const BOOKMARKS = 'bookmarks';

/** The built-in template new servers start with until someone picks another default. */
export const DEFAULT_BUILTIN: (typeof BUILTINS)[number]['key'] = 'space-age-stable';

/** Make sure the built-in templates exist. The old plain packs become the Stable ones. */
export function ensureBuiltins(packs: ModpacksRepo, _presets: MapGenTemplateService, drafts: TemplateDraftService): void {
  for (const builtin of BUILTINS) {
    // Its name and description in FSM's language; a change of language takes effect at the next start.
    const b = { ...builtin, name: t(`templates.builtin.${builtin.key}.name`), description: t(`templates.builtin.${builtin.key}.description`) };
    const free = (name: string) => {
      let wanted = name;
      for (let n = 2; packs.getByName(wanted); n++) wanted = `${name} (${n})`;
      return wanted;
    };
    const taken = packs.getByName(b.name);
    const existing = packs.getBuiltin(b.key);
    if (taken && taken.id !== existing?.id) packs.update(taken.id, { name: free(`${b.name} (yours)`) });
    if (existing) {
      // Built-in names and descriptions can change between releases. A draft keeps them too, or publishing it would undo this.
      const own = { name: b.name, description: b.description };
      if (existing.name !== b.name || existing.description !== b.description) packs.update(existing.id, own);
      const draft = packs.draftOf(existing.id);
      if (draft && (draft.name !== b.name || draft.description !== b.description)) packs.update(draft.id, own);
      continue;
    }
    let row: ModpackRow | undefined = b.was ? packs.getByName(b.was) : undefined;
    if (row) {
      const extra = packs.listMods(row.id).filter((m) => !KNOWN_BUNDLED_MODS.has(m.name));
      const changed = row.factorio_tag !== b.tag || row.base_game !== b.base;
      // Not a plain pack any more, so it stays the user's, with its name, and servers keep
      // using it. Its old name ("Vanilla") is no built-in's now, so nothing needs renaming.
      if (extra.length > 0 || changed) row = undefined;
    }
    if (row) {
      packs.update(row.id, { name: b.name, description: b.description, builtin: b.key });
    } else {
      const id = randomUUID().slice(0, 8);
      packs.insert({
        id, name: b.name, factorio_version: '', base_game: b.base, factorio_tag: b.tag,
        description: b.description,
      });
      packs.update(id, { builtin: b.key });
      row = packs.getById(id)!;
    }
  }
}
