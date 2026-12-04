import { randomUUID } from 'node:crypto';
import type { ModpackRow, ModpacksRepo } from '../db/modpacksRepo.js';
import { KNOWN_BUNDLED_MODS } from './imageProfile.js';
import type { MapGenTemplateService } from './mapGenTemplateService.js';
import type { TemplateDraftService } from './templateDrafts.js';

export const BUILTINS = [
  { key: 'base-stable', name: 'Base Game (Stable)', base: 'vanilla', tag: 'stable', was: 'Vanilla' },
  { key: 'base-experimental', name: 'Base Game (Experimental)', base: 'vanilla', tag: 'latest', was: null },
  { key: 'space-age-stable', name: 'Space Age (Stable)', base: 'space_age', tag: 'stable', was: 'Space Age' },
  { key: 'space-age-experimental', name: 'Space Age (Experimental)', base: 'space_age', tag: 'latest', was: null },
] as const;

/** Make sure the four built-in templates exist. The old plain packs become the Stable ones. */
export function ensureBuiltins(packs: ModpacksRepo, _presets: MapGenTemplateService, drafts: TemplateDraftService): void {
  for (const b of BUILTINS) {
    const free = (name: string) => {
      let wanted = name;
      for (let n = 2; packs.getByName(wanted); n++) wanted = `${name} (${n})`;
      return wanted;
    };
    const taken = packs.getByName(b.name);
    const existing = packs.getBuiltin(b.key);
    if (taken && taken.id !== existing?.id) packs.update(taken.id, { name: free(`${b.name} (yours)`) });
    if (existing) {
      // Built-in names can change between releases. A draft keeps the name too, or publishing it would undo this.
      if (existing.name !== b.name) packs.update(existing.id, { name: b.name });
      const draft = packs.draftOf(existing.id);
      if (draft && draft.name !== b.name) packs.update(draft.id, { name: b.name });
      continue;
    }
    let row: ModpackRow | undefined = b.was ? packs.getByName(b.was) : undefined;
    if (row) {
      const extra = packs.listMods(row.id).filter((m) => !KNOWN_BUNDLED_MODS.has(m.name));
      const changed = row.factorio_tag !== b.tag || row.base_game !== b.base;
      const name = row.name;
      if (extra.length > 0 || changed) {
        // Not a plain pack any more, so it stays the user's and servers keep using it.
        packs.update(row.id, { name: free(`${name} (yours)`) });
        row = undefined;
      }
    }
    if (row) {
      packs.update(row.id, { name: b.name, builtin: b.key });
    } else {
      const id = randomUUID().slice(0, 8);
      packs.insert({
        id, name: b.name, factorio_version: '', base_game: b.base, factorio_tag: b.tag,
        description: `Factorio ${b.base === 'vanilla' ? 'base game' : 'Space Age'} with no extra mods.`,
      });
      packs.update(id, { builtin: b.key });
      row = packs.getById(id)!;
    }
  }
}
