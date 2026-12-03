/** Factorio's own map presets, as `factorio --preset` reports them (2.1). */
type Json = Record<string, unknown>;

/** The enemy, pollution and research settings a preset may change; null keeps the rest at the game's defaults. */
const KEYS: Record<string, Record<string, 'number' | 'boolean'>> = {
  difficulty_settings: { technology_price_multiplier: 'number' },
  pollution: { ageing: 'number', enemy_attack_pollution_consumption_modifier: 'number' },
  enemy_evolution: { time_factor: 'number', pollution_factor: 'number', destroy_factor: 'number' },
  enemy_expansion: { enabled: 'boolean', build_base_unit_dispatch_cooldown: 'number' },
};

/** Only the settings a preset may hold, so a whole copied file can't go out of date with the game. */
export function presetMapSettings(v: unknown): Json | null {
  if (typeof v !== 'object' || v === null) return null;
  const out: Json = {};
  for (const [section, keys] of Object.entries(KEYS)) {
    const from = (v as Json)[section];
    if (typeof from !== 'object' || from === null) continue;
    const kept = Object.entries(from as Json).filter(
      ([k, x]) => Object.hasOwn(keys, k) && typeof x === keys[k] && (typeof x !== 'number' || (Number.isFinite(x) && x >= 0)),
    );
    if (kept.length > 0) out[section] = Object.fromEntries(kept);
  }
  return Object.keys(out).length > 0 ? out : null;
}

const ORES = ['coal', 'stone', 'copper-ore', 'iron-ore', 'uranium-ore', 'crude-oil'];
const ores = (v: Json): Json => Object.fromEntries(ORES.map((o) => [o, v]));
const OLD_TERRAIN = {
  moisture: 'moisture_basic', aux: 'aux_basic', cliffiness: 'cliffiness_basic',
  cliff_elevation: 'cliff_elevation_from_elevation', trees_forest_path_cutout: '1',
};
const HARD_ENEMIES = { autoplace_controls: { 'enemy-base': { frequency: 2, size: 2 } }, starting_area: Math.SQRT1_2 };
const deadly = (time: number, pollution: number, attack: number): Json => ({
  enemy_evolution: { time_factor: time, pollution_factor: pollution },
  pollution: { ageing: 0.5, enemy_attack_pollution_consumption_modifier: attack },
  enemy_expansion: { build_base_unit_dispatch_cooldown: 600 },
});
const COSTLY = { difficulty_settings: { technology_price_multiplier: 4 } };

export interface GamePreset {
  name: string;
  description: string;
  /** Laid over the default world settings. */
  settings: Json;
  mapSettings?: Json;
}

export const GAME_PRESETS: GamePreset[] = [
  { name: 'Default', description: 'Normal settings. The recommended way to play Factorio.', settings: {} },
  { name: 'Rich resources', description: "Resource patches are richer, so you don't have to expand far.", settings: { autoplace_controls: ores({ richness: 2 }) } },
  { name: 'Marathon', description: 'Technologies are more expensive.', settings: {}, mapSettings: COSTLY },
  { name: 'Death world', description: 'Biters are more dangerous and evolve faster.', settings: HARD_ENEMIES, mapSettings: deadly(0.00002, 0.0000012, 0.5) },
  {
    name: 'Death world marathon',
    description: 'Technologies are more expensive, and biters are dangerous and plentiful. For Factorio veterans.',
    settings: HARD_ENEMIES, mapSettings: { ...deadly(0.000015, 0.000001, 0.8), ...COSTLY },
  },
  {
    name: 'Rail world',
    description: "Resource patches are large and far apart, which suits trains. Biters don't make new bases.",
    settings: { autoplace_controls: { ...ores({ frequency: 1 / 3, size: 3 }), water: { frequency: 0.5, size: 1.5 } } },
    mapSettings: { enemy_evolution: { time_factor: 0.000002 }, enemy_expansion: { enabled: false } },
  },
  {
    name: 'Ribbon world',
    description: 'The map is only 128 tiles high.',
    settings: {
      height: 128, starting_area: 3,
      property_expression_names: { elevation: 'elevation_lakes', trees_forest_path_cutout: '1' },
      autoplace_controls: {
        ...ores({ frequency: 3, size: 0.5, richness: 2 }),
        water: { frequency: 4, size: 0.25 }, nauvis_cliff: { frequency: 0.25, size: 0.75 },
      },
    },
  },
  {
    name: 'Lakes',
    description: 'Lakes of a steady size, with cliffs that follow the coast. The same elevation as Factorio 1.1.',
    settings: { property_expression_names: { ...OLD_TERRAIN, elevation: 'elevation_lakes' }, autoplace_controls: { trees: { size: 0.5 } } },
  },
  {
    name: 'Island',
    description: 'A large island in an endless ocean.',
    settings: { property_expression_names: { ...OLD_TERRAIN, elevation: 'elevation_island' }, autoplace_controls: { trees: { size: 0.5 } } },
  },
];
