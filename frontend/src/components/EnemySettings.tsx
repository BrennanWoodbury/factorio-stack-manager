import type { MapGenSettings } from '../types';
import { getPath, setPath, Group, Slider } from './MapGenEditor';
import { Checkbox } from './Checkbox';
import { t } from '../i18n';

/** Shown as a multiple of the game's normal value. */
const FIELDS: { title: string; items: { label: string; path: [string, string]; normal: number }[] }[] = [
  { get title() { return t('enemy_settings.research'); }, items: [{ get label() { return t('enemy_settings.research_cost'); }, path: ['difficulty_settings', 'technology_price_multiplier'], normal: 1 }] },
  {
    get title() { return t('enemy_settings.enemy_evolution'); },
    items: [
      { get label() { return t('enemy_settings.speed_over_time'); }, path: ['enemy_evolution', 'time_factor'], normal: 0.000004 },
      { get label() { return t('enemy_settings.speed_from_pollution'); }, path: ['enemy_evolution', 'pollution_factor'], normal: 0.0000009 },
      { get label() { return t('enemy_settings.speed_from_destroyed_nests'); }, path: ['enemy_evolution', 'destroy_factor'], normal: 0.002 },
    ],
  },
  {
    get title() { return t('enemy_settings.pollution'); },
    items: [
      { get label() { return t('enemy_settings.absorbed_by_the_ground'); }, path: ['pollution', 'ageing'], normal: 1 },
      { get label() { return t('enemy_settings.needed_for_each_attack'); }, path: ['pollution', 'enemy_attack_pollution_consumption_modifier'], normal: 1 },
    ],
  },
];
const EXPANSION = ['enemy_expansion', 'enabled'];
const COOLDOWN = { get label() { return t('enemy_settings.time_between_new_bases'); }, path: ['enemy_expansion', 'build_base_unit_dispatch_cooldown'], normal: 1800 };

/** Enemy, pollution and research settings of a preset, as groups for the Global section. Only what differs from the game is kept. */
export function EnemySettings({ value, onChange }: {
  value: MapGenSettings | null;
  onChange: (v: MapGenSettings | null) => void;
}) {
  const now = value ?? {};
  const set = (path: string[], v: unknown, normal: unknown) => {
    const [section, key] = path;
    if (v !== normal) return onChange(setPath(now, path, v as number | boolean));
    const { [key]: _gone, ...rest } = (now[section] ?? {}) as MapGenSettings;
    const { [section]: _old, ...others } = now;
    const next = Object.keys(rest).length > 0 ? { ...others, [section]: rest } : others;
    onChange(Object.keys(next).length > 0 ? next : null);
  };
  const slider = ({ label, path, normal }: { label: string; path: string[]; normal: number }) => {
    const stored = getPath(now, path);
    return (
      <Slider
        key={label}
        label={label}
        max={10}
        value={typeof stored === 'number' ? stored / normal : 1}
        onChange={(v) => set(path, v === 1 ? normal : v * normal, normal)}
      />
    );
  };
  const expands = getPath(now, EXPANSION) !== false;
  return (
    <>
      {FIELDS.map((f) => (
        <Group key={f.title} title={f.title}>{f.items.map(slider)}</Group>
      ))}
      <Group title={t('enemy_settings.enemy_expansion')}>
        <Checkbox className="mapgen-check" checked={expands} onChange={(v) => set(EXPANSION, v, true)} label={t('enemy_settings.enemies_build_new_bases')} />
        {slider(COOLDOWN)}
      </Group>
    </>
  );
}
