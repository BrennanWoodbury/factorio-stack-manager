import type { MapGenSettings } from './types';

/** Settings these planets ignore, found by drawing each one with and without the change. */
const IGNORED: Record<string, string[]> = {
  vulcanus: ['starting_area'],
  fulgora: ['starting_area'],
  aquilo: ['starting_area', 'cliff_settings'],
};

/** The part of the settings that can change one planet's picture. */
export function planetSettings(settings: MapGenSettings, planet: { key: string; controls: { key: string }[] }): MapGenSettings {
  const { autoplace_controls: all, peaceful_mode: _invisible, ...rest } = settings;
  for (const k of IGNORED[planet.key] ?? []) delete rest[k];
  const mine: MapGenSettings = {};
  for (const { key } of planet.controls) mine[key] = (all as MapGenSettings | undefined)?.[key];
  return { ...rest, autoplace_controls: mine };
}
