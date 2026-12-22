import { FieldHelp, type HelpTopic } from './FieldHelp';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type { MapGenSettings, MapGenTemplate } from '../types';
import { EnemySettings } from './EnemySettings';
import { PresetOptions } from './PresetOptions';
import { toastError, run } from '../ui';
import { Collapsible } from './Collapsible';
import { Button } from './Button';
import { Checkbox } from './Checkbox';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

/* eslint-disable @typescript-eslint/no-explicit-any */

// ---- tiny immutable path helpers over the raw settings object ----

export function getPath(obj: any, path: (string | number)[]): any {
  return path.reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

export function setPath(obj: any, path: (string | number)[], value: any): any {
  const [k, ...rest] = path;
  const clone: any = Array.isArray(obj) ? [...obj] : { ...(obj ?? {}) };
  clone[k] = rest.length ? setPath(clone[k], rest, value) : value;
  return clone;
}

/** Qualitative label for a frequency/size/richness multiplier (matches the game's feel). */
export function levelLabel(v: number): string {
  if (v <= 0) return t('map_gen_editor.none');
  if (v < 0.5) return t('map_gen_editor.very_low');
  if (v < 0.95) return t('map_gen_editor.low');
  if (v <= 1.05) return t('map_gen_editor.normal');
  if (v <= 2.5) return t('map_gen_editor.high');
  return t('map_gen_editor.very_high');
}

export function Slider({
  label,
  value,
  onChange,
  min = 0,
  max = 6,
  step = 0.05,
  percent = false,
  disabled = false,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  percent?: boolean;
  disabled?: boolean;
}) {
  const display = percent ? Math.round(value * 100) + '%' : `×${value.toFixed(2)} · ${levelLabel(value)}`;
  return (
    <div style={{ marginBottom: 10, opacity: disabled ? 0.45 : 1 }}>
      <div className="mapgen-slider-caption">
        <span className="small">{label}</span>
        <span className="small muted mono">{display}</span>
        <Button type="button" variant="ghost" size="small" aria-label={t('map_gen_editor.reset_label', { label })}
          disabled={disabled || value === 1} onClick={() => onChange(1)}>{t('map_gen_editor.reset')}</Button>
      </div>
      <input
        type="range"
        aria-label={label}
        aria-valuetext={display}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ width: '100%' }}
      />
    </div>
  );
}

/** A titled, bordered, tinted box grouping one thing's sliders (e.g. one ore). */
export function Group({ title, help, children }: { title: string; help?: HelpTopic; children: React.ReactNode }) {
  return (
    <fieldset className="mapgen-card" aria-label={title}>
      <legend>{title} {help && <FieldHelp topic={help} />}</legend>
      {children}
    </fieldset>
  );
}

function Section({ title, customized, onReset, children }: {
  title: string;
  customized: boolean;
  onReset: () => void;
  children: React.ReactNode;
}) {
  const [initiallyOpen] = useState(customized);
  return (
    <Collapsible defaultOpen={initiallyOpen} title={<>
      {title}{customized && <span className="badge mapgen-customized">{t('map_gen_editor.customized')}</span>}
    </>}>
      <div className="mapgen-actions">
        <Button type="button" size="small" disabled={!customized} onClick={onReset}><Trans i18nKey="map_gen_editor.reset_2" values={{ title }} /></Button>
      </div>
      <div className="mapgen-cards">{children}</div>
    </Collapsible>
  );
}

type Setting = { path: string[]; baseline: number | boolean };
const globalSettings: Setting[] = [
  { path: ['cliff_settings', 'cliff_elevation_interval'], baseline: 40 },
  { path: ['cliff_settings', 'richness'], baseline: 1 },
  { path: ['starting_area'], baseline: 1 },
  { path: ['peaceful_mode'], baseline: false },
];

type Ctrl = { key: string; label: string; richness?: boolean };
export type Planet = { key: string; label: string; controls: Ctrl[] };

/** Turn an autoplace-control name into a readable label (e.g. tungsten_ore → Tungsten ore). */
export function prettify(key: string): string {
  const s = key.replace(/[-_]/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Controlled editor for a map-gen-settings object, presented as the in-game
 * map-generation sliders, grouped per planet. The parent
 * owns persistence — this only reads `value` and emits `onChange`.
 */
/**
 * Whether two settings objects mean the same thing. Compared through a
 * key-sorted serialisation rather than `JSON.stringify` alone, because the same
 * settings arrive with different key order depending on where they came from —
 * the template endpoint, a resumed draft, or the editor's own writes.
 */
export function sameSettings(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

/** The same preset, whatever seed is being tried. A preset's own locked seed still counts. */
function samePreset(a: MapGenSettings, b: MapGenSettings): boolean {
  const plain = ({ seed: _seed, ...rest }: MapGenSettings) => rest;
  const own = [a.seed, b.seed].every((s) => typeof s === 'number');
  return sameSettings(plain(a), plain(b)) && (!own || a.seed === b.seed);
}

function canonical(v: unknown): string {
  // Distinct tokens: JSON.stringify renders undefined as undefined, which would
  // otherwise make it indistinguishable from null.
  if (v === undefined) return '?';
  if (v === null) return 'null';
  if (typeof v !== 'object') return JSON.stringify(v) as string;
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const entries = Object.entries(v as Record<string, unknown>)
    .filter(([, val]) => val !== undefined)
    .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
  return `{${entries.map(([k, val]) => `${JSON.stringify(k)}:${canonical(val)}`).join(',')}}`;
}

// The seed is deliberately absent here: it is not one of the sliders. <PackPreviews> owns
// the seed box, and can lock it.
export function MapGenEditor({
  value,
  onChange,
  showTemplates = true,
  presetsOf,
  planets,
  mapSettings,
  onMapSettings,
  editMapSettings = false,
}: {
  value: MapGenSettings;
  onChange: (v: MapGenSettings) => void;
  showTemplates?: boolean;
  /** The template whose own presets are offered, with the global ones; every template's when left out. */
  presetsOf?: string;
  /** The planets and sliders the template's mods define. */
  planets: Planet[];
  /** Enemy and research settings loaded along with a preset. */
  mapSettings?: MapGenSettings | null;
  onMapSettings?: (v: MapGenSettings | null) => void;
  /** Show those settings here. Only for presets: a server may hold a whole file of them. */
  editMapSettings?: boolean;
}) {
  const [templates, setTemplates] = useState<MapGenTemplate[]>([]);
  const [bulk, setBulk] = useState(false);
  // Which template is currently loaded, and what it looked like when it was — so
  // the picker can name it, and say when the sliders have since moved away from it.
  const [loaded, setLoaded] = useState<{ id: string; snapshot: string } | null>(null);
  // Settings often arrive with no record of where they came from: a resumed wizard
  // draft, or the global default template applied at creation. Recognising them
  // means the picker names the template instead of claiming none is loaded.
  const derived = useMemo(() => {
    if (loaded) return null;
    const match = templates.find(
      (preset) => (!presetsOf || preset.modpackId === presetsOf || preset.modpackId === null) && samePreset(preset.settings, value) && (!onMapSettings || sameSettings(preset.mapSettings ?? null, mapSettings ?? null)),
    );
    return match ? { id: match.id, snapshot: JSON.stringify(match.settings) } : null;
  }, [loaded, templates, value, mapSettings, onMapSettings, presetsOf]);
  const current = loaded ?? derived;

  const loadTemplates = useCallback(async () => {
    if (!showTemplates) return;
    await run(async () => {
      setTemplates((await api.listMapGenTemplates()).templates);
    });
  }, [showTemplates]);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  const groups = planets.map((planet) => {
    const settings = planet.controls.flatMap((c) =>
      (c.richness ? ['frequency', 'size', 'richness'] : ['frequency', 'size']).map((field) => ({
        path: ['autoplace_controls', c.key, field], baseline: 1,
      })),
    );
    return { ...planet, settings };
  });
  const allSettings = [...globalSettings, ...groups.flatMap((p) => p.settings)];
  const resourceKeys = planets.flatMap((p) => p.controls.filter((c) => c.richness).map((c) => c.key));
  const changed = ({ path, baseline }: Setting) => {
    const stored = getPath(value, path);
    return stored != null && stored !== baseline;
  };
  const reset = (settings: Setting[]) => {
    let next = value;
    for (const setting of settings.filter(changed)) next = setPath(next, setting.path, setting.baseline);
    setBulk(false);
    onChange(next);
  };

  const enemiesChanged = editMapSettings && !!mapSettings;
  const resetEnemies = () => enemiesChanged && onMapSettings?.(null);

  const g = (path: (string | number)[], dflt = 1): number => {
    const v = getPath(value, path);
    return typeof v === 'number' ? v : dflt;
  };
  const sg = (path: (string | number)[], v: number | boolean | null) => onChange(setPath(value, path, v));
  const control = (key: string, field: 'frequency' | 'size' | 'richness') =>
    g(['autoplace_controls', key, field]);
  const setControl = (key: string, field: 'frequency' | 'size' | 'richness', v: number) =>
    sg(['autoplace_controls', key, field], v);

  const setAllResources = (field: 'frequency' | 'size' | 'richness', v: number) => {
    let next = value;
    for (const k of resourceKeys) next = setPath(next, ['autoplace_controls', k, field], v);
    onChange(next);
  };
  const toggleBulk = (on: boolean) => {
    setBulk(on);
    if (!on || resourceKeys.length === 0) return;
    let next = value;
    for (const field of ['frequency', 'size', 'richness'] as const) {
      const v = control(resourceKeys[0], field);
      for (const k of resourceKeys) next = setPath(next, ['autoplace_controls', k, field], v);
    }
    onChange(next);
  };

  const cliffInterval = g(['cliff_settings', 'cliff_elevation_interval'], 40);
  const cliffFreq = cliffInterval > 0 ? 40 / cliffInterval : 0;
  const cliffRichness = g(['cliff_settings', 'richness']);
  const [previousContinuity, setPreviousContinuity] = useState(1);
  const toggleCliffs = (enabled: boolean) => {
    if (!enabled) setPreviousContinuity(cliffRichness);
    sg(['cliff_settings', 'richness'], enabled ? previousContinuity : 0);
  };
  const setCliffFreq = (freq: number) =>
    onChange(setPath(value, ['cliff_settings', 'cliff_elevation_interval'], 40 / freq));

  const peaceful = getPath(value, ['peaceful_mode']) === true;

  const applyTemplate = async (id: string) => {
    if (!id) {
      setLoaded(null);
      return;
    }
    try {
      const preset = await api.getMapGenTemplate(id);
      // A preset without a seed keeps the one being looked at.
      onChange(preset.settings.seed === undefined && value.seed !== undefined ? { ...preset.settings, seed: value.seed } : preset.settings);
      onMapSettings?.(preset.mapSettings ?? null);
      setLoaded({ id, snapshot: JSON.stringify(preset.settings) });
    } catch (err) {
      // Leave the picker showing whatever is really loaded, not the failed pick.
      toastError((err as Error).message);
    }
  };
  // Settings have been edited since the template was loaded. Compared by value
  // because every edit path rebuilds the object rather than mutating it.
  const drifted = current !== null && !samePreset(value, JSON.parse(current.snapshot));

  const controlSliders = (c: Ctrl) => (
    <Group key={c.key} title={c.label} help={
      c.richness ? 'Resources' : c.key.includes('water') ? 'Water coverage' : /enemy[-_]base/.test(c.key) ? 'Enemy bases' : undefined
    }>
      <Slider
        label={t('map_gen_editor.frequency')}
        disabled={bulk && !!c.richness}
        value={control(c.key, 'frequency')}
        onChange={(v) => setControl(c.key, 'frequency', v)}
      />
      <Slider
        label={c.key.includes('water') ? t('map_gen_editor.coverage') : t('map_gen_editor.size')}
        disabled={bulk && !!c.richness}
        value={control(c.key, 'size')}
        onChange={(v) => setControl(c.key, 'size', v)}
      />
      {c.richness && (
        <Slider
          label={t('map_gen_editor.richness')}
          disabled={bulk}
          value={control(c.key, 'richness')}
          onChange={(v) => setControl(c.key, 'richness', v)}
        />
      )}
    </Group>
  );

  return (
    <div>
      {showTemplates && (
        <div className="row mb-16 wrap items-center gap-8">
          <select
            aria-label={t('map_gen_editor.world_gen_preset')}
            value={current?.id ?? ''}
            onChange={(e) => void applyTemplate(e.target.value)}
            style={{ maxWidth: 220 }}
          >
            <option value="">{t('map_gen_editor.load_a_world_gen_preset')}</option>
            <PresetOptions presets={templates} templateId={presetsOf} />
          </select>
          {/* Re-selecting the same option fires no change event, so an explicit
              reload is the only way back to the template once sliders have moved. */}
          {current && drifted && (
            <>
              <span className="small muted">{t('map_gen_editor.modified')}</span>
              <Button type="button" variant="ghost" size="small" onClick={() => void applyTemplate(current.id)}>
                {t('map_gen_editor.reload')}
              </Button>
            </>
          )}
        </div>
      )}

      <div className="mapgen-sections">
        <div className="mapgen-actions">
          <Button type="button" disabled={!allSettings.some(changed) && !enemiesChanged} onClick={() => { reset(allSettings); resetEnemies(); }}>
            {t('map_gen_editor.reset_all_settings')}
          </Button>
        </div>
        <Section title={t('map_gen_editor.global')} customized={globalSettings.some(changed) || enemiesChanged} onReset={() => { reset(globalSettings); resetEnemies(); }}>
          <Group title={t('map_gen_editor.cliffs')} help="Cliffs">
            <Checkbox className="mapgen-check" checked={cliffRichness > 0} onChange={toggleCliffs} label={t('map_gen_editor.enable_cliffs')} />
            <Slider label={t('map_gen_editor.frequency')} percent min={0.05} value={cliffFreq} disabled={!cliffRichness} onChange={setCliffFreq} />
            <Slider label={t('map_gen_editor.continuity')} percent min={0.05} max={10} value={cliffRichness || previousContinuity}
              disabled={!cliffRichness} onChange={(v) => sg(['cliff_settings', 'richness'], v)} />
          </Group>
          <Group title={t('map_gen_editor.starting_area')} help="Starting area">
            <Slider label={t('map_gen_editor.size')} value={g(['starting_area'])} onChange={(v) => sg(['starting_area'], v)} />
          </Group>
          <Group title={t('map_gen_editor.world_options')}>
            <Checkbox className="mapgen-check" checked={peaceful} onChange={(v) => sg(['peaceful_mode'], v)} label={t('map_gen_editor.peaceful_mode_enemies_dont_attack_unless')} />
          </Group>
          {editMapSettings && onMapSettings && <EnemySettings value={mapSettings ?? null} onChange={onMapSettings} />}
          {/* Master control: when checked, every resource inherits these values. */}
          <Group title={t('map_gen_editor.all_resources')} help="Resources">
            <Checkbox className={bulk ? 'mb-12' : undefined} checked={bulk} onChange={toggleBulk} label={t('map_gen_editor.set_values_for_every_resource_at')} />
            <p className="small muted">{t('map_gen_editor.turning_this_on_copies_the_first')}</p>
            {resourceKeys.length > 0 && (
              <>
                <Slider label={t('map_gen_editor.frequency')} disabled={!bulk} value={control(resourceKeys[0], 'frequency')} onChange={(v) => setAllResources('frequency', v)} />
                <Slider label={t('map_gen_editor.size')} disabled={!bulk} value={control(resourceKeys[0], 'size')} onChange={(v) => setAllResources('size', v)} />
                <Slider label={t('map_gen_editor.richness')} disabled={!bulk} value={control(resourceKeys[0], 'richness')} onChange={(v) => setAllResources('richness', v)} />
              </>
            )}
          </Group>
        </Section>
        {groups.map((p) => (
          <Section key={p.key} title={p.label} customized={p.settings.some(changed)} onReset={() => reset(p.settings)}>
            {p.controls.map(controlSliders)}
          </Section>
        ))}
      </div>
    </div>
  );
}
