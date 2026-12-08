import type { BuiltinMod, Modpack, ModpackMod } from './types';
import { t } from './i18n';

const NAMES = new Set(['base', 'space-age', 'quality', 'elevated-rails', 'recycler']);
export const isBuiltin = (name: string): boolean => NAMES.has(name);

const TITLES: Record<string, string> = {
  get base() { return t('builtin_mods.base'); }, get 'space-age'() { return t('builtin_mods.space_age'); }, get quality() { return t('builtin_mods.quality'); }, get 'elevated-rails'() { return t('builtin_mods.elevated_rails'); }, get recycler() { return t('builtin_mods.recycler'); },
};
export const builtinTitle = (name: string): string => TITLES[name] ?? name;

type Base = Modpack['baseGame'];

/** Switches as set, plus whatever the ones that are on need. */
function withNeeds(all: BuiltinMod[], on: Map<string, boolean>): Map<string, boolean> {
  const out = new Map(on);
  const turnOn = (name: string) => {
    for (const r of all.find((m) => m.name === name)?.requires ?? []) {
      out.set(r, true);
      turnOn(r);
    }
  };
  for (const m of all) if (out.get(m.name)) turnOn(m.name);
  return out;
}

/** Which built-in mods are on. `base` is whether Space Age is; a template lists only what differs from its usual set. */
export function builtinStates(all: BuiltinMod[], base: Base, mods: ModpackMod[]): Map<string, boolean> {
  const own = new Map(mods.filter((m) => isBuiltin(m.name)).map((m) => [m.name, m.enabled]));
  const fixed = (name: string) => name === 'base' || name === 'space-age';
  return withNeeds(all, new Map(all.map((m) => [m.name, fixed(m.name) ? m[base] : (own.get(m.name) ?? m[base])])));
}

/** Built-in mods switched, and what the ones turned on need. Nothing else changes. */
export function setBuiltin(
  all: BuiltinMod[], base: Base, mods: ModpackMod[], saved: ModpackMod[], changes: Iterable<[string, boolean]>,
): { mods: ModpackMod[]; baseGame: Base } {
  const after = withNeeds(all, new Map([...builtinStates(all, base, mods), ...changes]));
  const baseGame: Base = after.get('space-age') ? 'space_age' : 'vanilla';
  const out = [...mods];
  for (const m of all) {
    const now = !!after.get(m.name);
    const i = out.findIndex((x) => x.name === m.name);
    // The usual choice needs no entry, unless one is saved already.
    if (now === m[baseGame] && !saved.some((x) => x.name === m.name)) {
      if (i >= 0) out.splice(i, 1);
    } else if (i >= 0) out[i] = { ...out[i], enabled: now };
    else out.push({ name: m.name, enabled: now, version: null });
  }
  return { mods: out, baseGame };
}

/** Every mod that is on and can't run without `name`, however indirectly. */
export function dependents(name: string, on: Iterable<string>, needs: Map<string, string[]>): string[] {
  const left = [...on].filter((m) => m !== name);
  const gone = new Set([name]);
  for (let more = true; more; ) {
    more = false;
    for (const m of left) {
      if (!gone.has(m) && needs.get(m)?.some((n) => gone.has(n))) {
        gone.add(m);
        more = true;
      }
    }
  }
  return left.filter((m) => gone.has(m));
}

/** How many built-in mods are on or off differently from what is saved. */
export function builtinChanges(
  all: BuiltinMod[] | null, base: Base, mods: ModpackMod[], savedBase: Base, saved: ModpackMod[],
): number {
  if (!all) return 0;
  const [now, was] = [builtinStates(all, base, mods), builtinStates(all, savedBase, saved)];
  return all.filter((m) => now.get(m.name) !== was.get(m.name)).length;
}
