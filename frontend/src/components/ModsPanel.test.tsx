import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Server } from '../types';
import { ModsPanel } from './ModsPanel';

const api = vi.hoisted(() => ({ getMods: vi.fn(), getModProblems: vi.fn(), modDetails: vi.fn() }));
vi.mock('../api', () => ({ api }));

const server = (over: Partial<Server> = {}): Server => ({
  id: 's1', name: 'Nauvis', factorioTag: '2.1.24', appliedModpackId: 't1', templateName: 'Trains', modpackMounted: true, ...over,
} as Server);

beforeEach(() => {
  api.getMods.mockResolvedValue({ mods: [
    { name: 'base', enabled: true }, { name: 'space-age', enabled: true }, { name: 'quality', enabled: false },
    { name: 'rail', enabled: true, version: '1.0.0' }, { name: 'belts', enabled: false },
  ] });
  api.getModProblems.mockResolvedValue({ problems: [] });
  api.modDetails.mockResolvedValue({ mods: [] });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test('a server\'s mods are read only, in Built-in and Mods, set by its template', async () => {
  render(<ModsPanel server={server()} />);
  expect(await screen.findByText('Trains')).toBeTruthy();
  expect(screen.getByText(/change them in the template/)).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Mods' })).toBeTruthy();
  expect(screen.getByText(/from the Factorio mod portal/)).toBeTruthy();
  expect((screen.getByRole('link', { name: 'Open template' }) as HTMLAnchorElement).getAttribute('href')).toBe('/modpacks/t1');
  const tabs = within(screen.getByRole('navigation', { name: 'Mod sections' }));
  expect(await tabs.findByRole('button', { name: 'Mods (2)', current: 'page' })).toBeTruthy();
  const mods = within(screen.getByRole('list', { name: 'Mods' }));
  expect(mods.getByText('rail')).toBeTruthy();
  expect(mods.queryByText('base')).toBeNull();
  fireEvent.click(tabs.getByRole('button', { name: 'Built-in Mods (2)' }));
  expect(within(screen.getByRole('list', { name: 'Built-in mods' })).getByText('Space Age')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Built-in Mods' })).toBeTruthy();
  expect(screen.getByText(/official mods that ship with Factorio/)).toBeTruthy();
  for (const role of ['checkbox', 'textbox'] as const) expect(screen.queryByRole(role)).toBeNull();
  expect(screen.queryByRole('button', { name: /Save|Upload|Delete all|Update all/ })).toBeNull();
});

test('a server on its own copy, or with no template, is pointed at General', async () => {
  render(<ModsPanel server={server({ modpackMounted: false })} />);
  expect(await screen.findByText(/own copy from an earlier version/)).toBeTruthy();
  expect(screen.getByText('Follow this template again')).toBeTruthy();
  cleanup();
  render(<ModsPanel server={server({ modpackMounted: false, appliedModpackId: null, templateName: null })} />);
  expect(await screen.findByText(/no Server Template. Choose one on General/)).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Open template' })).toBeNull();
});

test('a mod set that won\'t load says why', async () => {
  api.getModProblems.mockResolvedValue({ problems: [{ mod: 'rail', detail: 'needs flib' }] });
  render(<ModsPanel server={server()} />);
  expect(await screen.findByText(/won.t load/)).toBeTruthy();
  expect(screen.getByText(/needs flib/)).toBeTruthy();
});
