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
  /** Its name, which is also how FSM finds it: it stays as it is in every language. */
  name: string;
  /** Its description's key in src/i18n: presets.builtin.<key>. */
  key: string;
  /** Laid over the default world settings. */
  settings: Json;
  mapSettings?: Json;
}

export const GAME_PRESETS: GamePreset[] = [
  { name: 'Default', key: 'default', settings: {} },
  { name: 'Rich resources', key: 'rich', settings: { autoplace_controls: ores({ richness: 2 }) } },
  { name: 'Marathon', key: 'marathon', settings: {}, mapSettings: COSTLY },
  { name: 'Death world', key: 'death_world', settings: HARD_ENEMIES, mapSettings: deadly(0.00002, 0.0000012, 0.5) },
  {
    name: 'Death world marathon', key: 'death_world_marathon',
    settings: HARD_ENEMIES, mapSettings: { ...deadly(0.000015, 0.000001, 0.8), ...COSTLY },
  },
  {
    name: 'Rail world', key: 'rail_world',
    settings: { autoplace_controls: { ...ores({ frequency: 1 / 3, size: 3 }), water: { frequency: 0.5, size: 1.5 } } },
    mapSettings: { enemy_evolution: { time_factor: 0.000002 }, enemy_expansion: { enabled: false } },
  },
  {
    name: 'Ribbon world', key: 'ribbon_world',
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
    name: 'Lakes', key: 'lakes',
    settings: { property_expression_names: { ...OLD_TERRAIN, elevation: 'elevation_lakes' }, autoplace_controls: { trees: { size: 0.5 } } },
  },
  {
    name: 'Island', key: 'island',
    settings: { property_expression_names: { ...OLD_TERRAIN, elevation: 'elevation_island' }, autoplace_controls: { trees: { size: 0.5 } } },
  },
];
