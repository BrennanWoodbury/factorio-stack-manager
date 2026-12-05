import { randomUUID } from 'node:crypto';
import type { ModpackRow, ModpacksRepo } from '../db/modpacksRepo.js';
import { KNOWN_BUNDLED_MODS } from './imageProfile.js';
import type { MapGenTemplateService } from './mapGenTemplateService.js';
import type { TemplateDraftService } from './templateDrafts.js';

const STABLE = 'Follows the stable release.';
const EXPERIMENTAL = 'Follows the experimental release: new versions first, and their bugs.';
const SPACE_AGE = 'Space Age with no other mods. Players need the Space Age DLC.';

export const BUILTINS = [
  { key: 'base-stable', name: 'Base Game (Stable)', base: 'vanilla', tag: 'stable', was: 'Vanilla', description: `Factorio with no mods. ${STABLE}` },
  { key: 'base-experimental', name: 'Base Game (Experimental)', base: 'vanilla', tag: 'latest', was: null, description: `Factorio with no mods. ${EXPERIMENTAL}` },
  { key: 'space-age-stable', name: 'Space Age (Stable)', base: 'space_age', tag: 'stable', was: 'Space Age', description: `${SPACE_AGE} ${STABLE}` },
  { key: 'space-age-experimental', name: 'Space Age (Experimental)', base: 'space_age', tag: 'latest', was: null, description: `${SPACE_AGE} ${EXPERIMENTAL}` },
  {
    key: 'bookmarks', name: 'Bookmarked Mods', base: 'space_age', tag: 'stable', was: null,
    description: `Every mod you bookmarked on the mod portal (mods.factorio.com), and the mods they need. When your bookmarks change, a draft is made for you to test and publish. Players need the Space Age DLC. ${STABLE}`,
  },
] as const;

/** The built-in template whose mods are the account's mod portal bookmarks. */
export const BOOKMARKS = 'bookmarks';

/** Make sure the built-in templates exist. The old plain packs become the Stable ones. */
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
      const name = row.name;
      if (extra.length > 0 || changed) {
        // Not a plain pack any more, so it stays the user's and servers keep using it.
        packs.update(row.id, { name: free(`${name} (yours)`) });
        row = undefined;
      }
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
