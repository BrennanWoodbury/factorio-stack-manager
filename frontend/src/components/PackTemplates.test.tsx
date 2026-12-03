import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PackTemplates } from './PackTemplates';

vi.mock('../api', () => ({ api: { exportMapGenTemplateUrl: () => '#' } }));
afterEach(cleanup);

const preset = (id: string, builtin: boolean) =>
  ({ id, name: id, description: '', settings: {}, modpackId: 'p', createdAt: '', updatedAt: '', builtin });
const open = (templates: ReturnType<typeof preset>[]) =>
  render(<PackTemplates packId="p" templates={templates} onOpen={() => {}} onOpenPreset={() => {}} onChanged={() => {}} />);

test('built-in and custom presets have their own tabs', () => {
  open([preset('Default', true), preset('Mine', false)]);
  expect(screen.getByRole('button', { name: 'Custom (1)' }).getAttribute('aria-current')).toBe('page');
  expect(screen.getByText('Mine')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();
  expect(screen.queryByText('Default')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Built-in (1)' }));
  expect(screen.getByText('Default')).toBeTruthy();
  expect(screen.queryByText('Mine')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Clone' })).toBeTruthy();
});

test('opens on built-in when there are no custom ones', () => {
  open([preset('Default', true)]);
  expect(screen.getByText('Default')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Custom (0)' }));
  expect(screen.getByText(/No custom presets yet/)).toBeTruthy();
});
