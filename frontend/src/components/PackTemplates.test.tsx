import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
  expect(screen.getByText(/Built-in and custom presets are on the Presets page/)).toBeTruthy();
});

test('the Presets page has Built-in and Custom tabs, and only custom ones can be deleted', () => {
  render(<PackTemplates packId={null} templates={[preset('Default', null, true), preset('Mine', null)]} onOpen={() => {}} onOpenPreset={() => {}} onChanged={() => {}} />);
  expect(screen.getByText('Default')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Custom (1)' }));
  expect(screen.getByText('Mine')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();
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
