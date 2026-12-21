import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { PackTemplates } from './PackTemplates';
import { PresetOptions } from './PresetOptions';

vi.mock('../api', () => ({ api: { exportMapGenTemplateUrl: () => '#' } }));
afterEach(cleanup);

const preset = (id: string, modpackId: string | null, builtin = false) =>
  ({ id, name: id, description: '', settings: {}, modpackId, modpackName: modpackId && `T ${modpackId}`, createdAt: '', updatedAt: '', builtin });

test("a template's presets are listed under the built-in ones, with its default marked", () => {
  const onDefault = vi.fn();
  const all = [preset('Mine', 'p'), preset('Other', 'q'), preset('Default', null, true), preset('Island', null, true)];
  render(<PackTemplates packId="p" templates={all} onDefault={onDefault} onOpen={() => {}} onOpenPreset={() => {}} onChanged={() => {}} />);
  const own = within(screen.getByRole('region', { name: 'Custom (1)' }));
  expect(own.getByText('Mine')).toBeTruthy();
  expect(screen.queryByText('Other')).toBeNull();
  expect(own.getByRole('button', { name: 'Delete' })).toBeTruthy();
  fireEvent.click(own.getByRole('button', { name: 'Make default' }));
  expect(onDefault).toHaveBeenCalledWith('Mine');
  const builtin = within(screen.getByRole('region', { name: 'Built-in (2)' }));
  expect(builtin.getByText('Island')).toBeTruthy();
  expect(builtin.queryByRole('button', { name: 'Delete' })).toBeNull();
  // With none set, the built-in Default is the default.
  expect(builtin.getByText(/Default for new servers/)).toBeTruthy();
});

test('a live template with no presets of its own says so, without edit buttons', () => {
  render(<PackTemplates packId="p" readOnly defaultPresetId="Island" templates={[preset('Default', null, true), preset('Island', null, true)]} onDefault={() => {}} onOpen={() => {}} onOpenPreset={() => {}} onChanged={() => {}} />);
  expect(screen.queryByRole('button', { name: 'Make default' })).toBeNull();
  expect(screen.queryByRole('button', { name: /New World Gen Preset/ })).toBeNull();
  expect(within(screen.getByText('Island').parentElement!).getByText(/Default for new servers/)).toBeTruthy();
  expect(within(screen.getByRole('region', { name: 'Custom (0)' })).getByText(/None of its own yet/)).toBeTruthy();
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
