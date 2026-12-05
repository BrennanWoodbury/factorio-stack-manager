import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { PackTemplates } from './PackTemplates';
import { PresetOptions } from './PresetOptions';

vi.mock('../api', () => ({ api: { exportMapGenTemplateUrl: () => '#' } }));
afterEach(cleanup);

const preset = (id: string, modpackId: string | null, builtin = false) =>
  ({ id, name: id, description: '', settings: {}, modpackId, modpackName: modpackId && `T ${modpackId}`, createdAt: '', updatedAt: '', builtin });

test("a template's tab lists only its own presets, without sub-tabs", () => {
  render(<PackTemplates packId="p" templates={[preset('Mine', 'p'), preset('Other', 'q')]} onOpen={() => {}} onOpenPreset={() => {}} onChanged={() => {}} />);
  expect(screen.getByText('Mine')).toBeTruthy();
  expect(screen.queryByText('Other')).toBeNull();
  expect(screen.queryByRole('navigation', { name: 'Preset sections' })).toBeNull();
  expect(screen.getByText(/Built-in and custom World Gen Presets are under Server Templates → World Gen Presets/)).toBeTruthy();
});

test('the list every template can use shows Custom, then Built-in, and only custom ones can be deleted', () => {
  render(<PackTemplates packId={null} templates={[preset('Default', null, true), preset('Mine', null)]} onOpen={() => {}} onOpenPreset={() => {}} onChanged={() => {}} />);
  expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual(['Custom (1)', 'Built-in (1)']);
  expect(within(screen.getByRole('region', { name: 'Custom World Gen Presets' })).getByRole('button', { name: 'Delete' })).toBeTruthy();
  const builtin = within(screen.getByRole('region', { name: 'Built-in World Gen Presets' }));
  expect(builtin.getByText('Default')).toBeTruthy();
  expect(builtin.queryByRole('button', { name: 'Delete' })).toBeNull();
  cleanup();
  render(<PackTemplates packId={null} templates={[preset('Default', null, true)]} onOpen={() => {}} onOpenPreset={() => {}} onChanged={() => {}} />);
  expect(screen.getByText(/No custom World Gen Presets yet/)).toBeTruthy();
});

test('presets are offered as Built-in, Custom, then the template\'s own under its name', () => {
  const all = [preset('Default', null, true), preset('Mine', null), preset('Own', 'p'), preset('Theirs', 'q')];
  const groups = (templateId?: string) => {
    const { container } = render(<select><PresetOptions presets={all} templateId={templateId} /></select>);
    const out = [...container.querySelectorAll('optgroup')].map((g) => [g.label, [...g.children].map((o) => o.textContent)]);
    cleanup();
    return out;
  };
  expect(groups('p')).toEqual([['Built-in', ['Default']], ['Custom', ['Mine']], ['T p', ['Own']]]);
  expect(groups('z')).toEqual([['Built-in', ['Default']], ['Custom', ['Mine']]]);
  expect(groups()).toEqual([['Built-in', ['Default']], ['Custom', ['Mine']], ['T p', ['Own']], ['T q', ['Theirs']]]);
});
