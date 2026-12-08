import { KNOWN_BUNDLED_MODS } from './imageProfile.js';

/**
 * What a save's header says, and what FSM makes of its mods. Reading a save is openSave
 * (`saveFile.ts`); this is about the mods it names.
 *
 * Why read the header at all:
 * This exists because the boot log can't tell us: a headless server handed a save
 * whose mods are missing does NOT error. It silently drops them, hosts the game and
 * reports success, so there is nothing to parse and the world comes up gutted. The
 * save's own header is authoritative, available before any container starts, and
 * carries the exact mod versions the world was built with.
 */

export interface SaveMod {
  name: string;
  version: string;
}

export interface SaveHeader {
  /** Factorio version that wrote the save, e.g. "2.0.77". */
  gameVersion: string;
  /** Scenario/level name, e.g. "freeplay". */
  scenario: string;
  /** Every mod recorded in the save, including `base` and the bundled expansions. */
  mods: SaveMod[];
}

/**
 * The mods a save needs that must come from the mod portal — everything except
 * `base` and the expansion mods bundled in the image (those are enabled through
 * mod-list.json instead).
 *
 * `bundled` defaults to the cross-version superset. Callers holding an
 * `ImageProfile` should pass its mod names, so a save from a newer Factorio isn't
 * sent to the portal for a mod that release started shipping (2.1's `recycler`).
 */
export function portalModsFor(
  header: SaveHeader,
  bundled: ReadonlySet<string> = KNOWN_BUNDLED_MODS,
): SaveMod[] {
  return header.mods.filter((m) => !bundled.has(m.name));
}

/** The bundled expansion mods a save uses, e.g. ["space-age","quality"]. */
export function bundledModsFor(
  header: SaveHeader,
  bundled: ReadonlySet<string> = KNOWN_BUNDLED_MODS,
): string[] {
  return header.mods.filter((m) => m.name !== 'base' && bundled.has(m.name)).map((m) => m.name);
}

/**
 * The game mode a server built from this save should run as.
 *
 * Always one of the "+ mods" modes: the save's own header dictates its mod set, so
 * the mode must not enforce a bundled set of its own. Which one it is says whether
 * the world sits on Space Age or plain Nauvis — that's what the map-gen sliders and
 * the planet list read, and what the user sees named in the UI.
 */
export function gameModeForSave(header: SaveHeader): 'modded_vanilla' | 'modded_space_age' {
  return header.mods.some((m) => m.name === 'space-age') ? 'modded_space_age' : 'modded_vanilla';
}
