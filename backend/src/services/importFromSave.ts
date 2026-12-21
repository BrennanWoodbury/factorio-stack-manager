import type { ModpacksRepo } from '../db/modpacksRepo.js';
import type { DraftState } from '../db/models.js';
import { getLogger } from '../lib/logger.js';
import type { ModpackService } from './modpackService.js';
import { compareVersions } from './modCompat.js';
import type { PackModsService } from './packMods.js';
import { openSave } from './saveFile.js';

const log = getLogger('draft');

export interface ImportDeps {
  modpacks: ModpackService;
  packs: ModpacksRepo;
  packMods: Pick<PackModsService, 'sync' | 'status'>;
  updateDraft: (id: string, patch: Partial<DraftState>) => Promise<unknown>;
  /** The template the draft is importing now; another save may have replaced this one's. */
  importOf: (id: string) => string | undefined;
}

/**
 * Bring a server from elsewhere: a published template made from a new-server draft's save.
 * Stable, unless the save is newer than Stable can open. Its mods download in the background
 * (`done`); any the portal doesn't have are left out, and the draft says which.
 */
export async function importTemplateFromSave(deps: ImportDeps, draftId: string, savePath: string, name: string): Promise<{ templateId: string; done: Promise<void> }> {
  const stable = deps.packs.getBuiltin('base-stable')?.resolved_tag ?? null;
  // An unreadable save is refused by createFromSave, which says what's wrong with it.
  const saved = openSave(savePath).version;
  const tag = saved && stable && compareVersions(saved, stable) > 0 ? 'latest' : 'stable';
  const pack = deps.modpacks.createFromSave(savePath, name, tag);
  deps.packs.update(pack.id, { published: 1 });
  // Recorded before answering, so the page watches the downloads from its first look.
  await deps.updateDraft(draftId, { importTemplateId: pack.id, importDone: false, importMissing: [], importError: undefined });

  // A save uploaded in the meantime starts over, so this template no longer belongs to the draft.
  const current = () => {
    try {
      return deps.importOf(draftId) === pack.id;
    } catch {
      return false;
    }
  };
  const done = (async () => {
    try {
      await deps.packMods.sync(pack.id).catch(() => {});
      const status = await deps.packMods.status(pack.id);
      const missing = status.mods.filter((m) => ['failed', 'missing', 'canceled'].includes(m.state)).map((m) => m.name);
      if (missing.length > 0) {
        const gone = new Set(missing);
        deps.packs.replaceMods(pack.id, deps.packs.listMods(pack.id)
          .filter((m) => !gone.has(m.name))
          .map((m) => ({ name: m.name, enabled: m.enabled === 1, version: m.version })));
      }
      if (!current()) return;
      await deps.modpacks.useForDraft(pack.id, draftId);
      await deps.updateDraft(draftId, { templateId: pack.id, importDone: true, importMissing: missing });
    } catch (err) {
      log.warn(`import for draft ${draftId} failed`, { error: err });
      if (current()) await deps.updateDraft(draftId, { importDone: true, importError: (err as Error).message }).catch(() => {});
    }
  })();
  return { templateId: pack.id, done };
}
