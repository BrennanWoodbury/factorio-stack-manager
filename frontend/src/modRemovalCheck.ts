import { api } from './api';
import type { ModpackMod } from './types';

/** Official mods ship with the game and have no portal entry to look up. */
const OFFICIAL = new Set(['base', 'space-age', 'quality', 'elevated-rails', 'recycler']);
const PARALLEL = 6;

export interface RemovalProblems {
  broken: { mod: string; needs: string[] }[];
  /** Mods whose requirements couldn't be looked up. */
  unchecked: string[];
}

/** Which mods staying enabled in the pack need one of the mods being removed. */
export async function checkRemovals(kept: ModpackMod[], removed: ReadonlySet<string>): Promise<RemovalProblems> {
  const out: RemovalProblems = { broken: [], unchecked: [] };
  if (removed.size === 0) return out;
  const names = kept.map((m) => m.name);
  const todo = kept.filter((m) => m.enabled && !OFFICIAL.has(m.name));
  const worker = async () => {
    for (let m = todo.shift(); m; m = todo.shift()) {
      try {
        const { required } = await api.resolveModDependencies(m.name, names);
        const needs = required.filter((d) => removed.has(d.name)).map((d) => d.name);
        if (needs.length > 0) out.broken.push({ mod: m.name, needs });
      } catch {
        out.unchecked.push(m.name);
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return out;
}
