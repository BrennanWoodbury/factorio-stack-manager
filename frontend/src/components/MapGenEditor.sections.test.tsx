import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import type { MapGenSettings } from '../types';
import { MapGenEditor, type Planet } from './MapGenEditor';

afterEach(cleanup);

/** What a template reports: its planets, and the controls its mods define. */
const PLANETS: Planet[] = [
  { key: 'nauvis', label: 'Nauvis', controls: [{ key: 'iron-ore', label: 'Iron ore', richness: true }] },
  { key: 'fulgora', label: 'Fulgora', controls: [{ key: 'scrap', label: 'Scrap', richness: true }] },
];

function Harness({ initial, planets = PLANETS }: { initial: MapGenSettings; planets?: Planet[] }) {
  const [value, setValue] = useState(initial);
  return <>
    <MapGenEditor value={value} onChange={setValue} planets={planets} showTemplates={false} />
    <output data-testid="settings">{JSON.stringify(value)}</output>
  </>;
}

const saved = () => JSON.parse(screen.getByTestId('settings').textContent!);
const section = (name: string) => screen.getByText(name, { selector: '.drawer-title' }).closest('details')!;

test('opens customized groups and resets only the selected controls', () => {
  const initial = {
    seed: 42, width: 512, peaceful_mode: true,
    autoplace_controls: { scrap: { richness: 3, frequency: 2 }, 'unknown-ore': { size: 4 } },
  };
  render(<Harness initial={initial} />);
  expect(screen.getAllByText(/.+/, { selector: '.drawer-title' }).slice(0, 2).map(el => el.firstChild?.textContent))
    .toEqual(['Global', 'Nauvis']);
  expect(section('Nauvis').open).toBe(false);
  expect(section('Fulgora').open).toBe(true);
  const scrap = within(section('Fulgora')).getByRole('group', { name: 'Scrap' });
  fireEvent.click(within(scrap).getByRole('button', { name: 'Reset Richness' }));
  expect(saved().autoplace_controls.scrap).toEqual({ richness: 1, frequency: 2 });
  fireEvent.click(within(section('Fulgora')).getByText('Reset Fulgora'));
  expect(saved().peaceful_mode).toBe(true);
  expect(section('Fulgora').querySelector('.badge')).toBeNull();
  fireEvent.click(screen.getByText('Reset all settings'));
  expect(saved()).toEqual({ ...initial, peaceful_mode: false,
    autoplace_controls: { scrap: { richness: 1, frequency: 1 }, 'unknown-ore': { size: 4 } } });
});

test('cliff percentages round-trip through game settings and the toggle restores continuity', () => {
  render(<Harness initial={{ cliff_settings: { cliff_elevation_0: 12, richness: 2 } }} />);
  const cliffs = within(screen.getByRole('group', { name: 'Cliffs' }));
  fireEvent.change(cliffs.getByLabelText('Frequency'), { target: { value: '0.5' } });
  expect(cliffs.getByLabelText('Frequency').getAttribute('aria-valuetext')).toBe('50%');
  expect(saved().cliff_settings.cliff_elevation_interval).toBe(80);
  fireEvent.click(cliffs.getByLabelText('Enable cliffs'));
  expect(saved().cliff_settings.richness).toBe(0);
  expect((cliffs.getByLabelText('Frequency') as HTMLInputElement).disabled).toBe(true);
  fireEvent.click(cliffs.getByLabelText('Enable cliffs'));
  expect(saved().cliff_settings.richness).toBe(2);
  fireEvent.click(screen.getByText('Reset Global'));
  expect(saved().cliff_settings).toEqual({ richness: 1, cliff_elevation_interval: 40, cliff_elevation_0: 12 });
});

test('controls from mods have the same group reset and preserve extra fields', () => {
  const modded: Planet[] = [{ key: 'crystalia', label: 'Crystalia', controls: [{ key: 'crystal', label: 'Crystal' }] }];
  render(<Harness planets={modded} initial={{ autoplace_controls: { crystal: { size: 2, mod_option: true } } }} />);
  expect(section('Crystalia').open).toBe(true);
  fireEvent.click(screen.getByText('Reset Crystalia'));
  expect(saved().autoplace_controls.crystal).toEqual({ size: 1, mod_option: true });
});
