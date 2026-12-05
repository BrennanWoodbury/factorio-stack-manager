import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Server } from '../types';
import { ModsPanel } from './ModsPanel';
import { ConfirmHost } from './ConfirmHost';
import { Toaster } from '../ui';

const api = vi.hoisted(() => ({
  getMods: vi.fn(),
  getModProblems: vi.fn(),
  putMods: vi.fn(),
  deleteAllMods: vi.fn(),
  updateMods: vi.fn(),
  getModpack: vi.fn(),
  listModpacks: vi.fn(),
  modDetails: vi.fn(),
  searchMods: vi.fn(),
  exportModsUrl: () => '/export',
}));
vi.mock('../api', () => ({ api }));
// The search box and template picker have their own tests.
vi.mock('./ModSearchBox', () => ({ ModSearchBox: () => null }));
vi.mock('./ApplyModpack', () => ({ ApplyModpack: () => null, FollowTemplate: () => <button type="button">Follow this template again</button> }));

const server = (over: Partial<Server> = {}): Server => ({
  id: 's1', name: 'Nauvis', subdomain: '', description: '', maxPlayers: 0, gamePort: 1, rconPort: 2, saveName: 'w',
  generateNewSave: false, gameMode: 'vanilla', hasFactorioCredentials: true, containerId: null, status: 'stopped',
  createdAt: '', updatedAt: '', appliedModpackId: null, factorioTag: 'stable', factorioImage: 'img',
  autoRestart: false, autoRestartTemplates: false, autoRestartUpdates: false, dnsEnabled: false, backupKeepManual: 5,
  overrides: { maxPlayers: false, autoRestartTemplates: false, autoRestartUpdates: false, autoRestart: false, backupKeepManual: false },
  ...over,
} as Server);

beforeEach(() => {
  api.getMods.mockResolvedValue({ mods: [{ name: 'base', enabled: true }, { name: 'rail', enabled: true, version: '1.0.0' }, { name: 'belts', enabled: false }] });
  api.getModProblems.mockResolvedValue({ problems: [] });
  api.modDetails.mockResolvedValue({ mods: [] });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test('a server on its template shows the template\'s mods, read only, with a way to it', async () => {
  api.getModpack.mockResolvedValue({ pack: { name: 'Trains' } });
  render(<ModsPanel server={server({ modpackMounted: true, appliedModpackId: 't1' })} onChanged={() => {}} />);
  expect(await screen.findByText('Trains')).toBeTruthy();
  expect((screen.getByRole('link', { name: 'Open template' }) as HTMLAnchorElement).getAttribute('href')).toBe('/modpacks/t1');
  expect(screen.queryByRole('button', { name: 'Save & download' })).toBeNull();
  expect(screen.queryByLabelText('rail enabled')).toBeNull();
});

test('a server with its own mods turns them on and off, removes them, and saves the list', async () => {
  api.putMods.mockImplementation(async (_id: string, mods: unknown) => ({ mods, problems: [], errors: [], downloaded: [{ name: 'belts', version: '2.0.0' }] }));
  render(<><ModsPanel server={server()} onChanged={() => {}} /><ConfirmHost /><Toaster /></>);
  const belts = (await screen.findByLabelText('belts enabled')) as HTMLInputElement;
  expect(belts.checked).toBe(false);
  expect((screen.getByLabelText('base enabled') as HTMLInputElement).disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Remove base' })).toBeNull();
  fireEvent.click(belts);
  fireEvent.click(screen.getByRole('button', { name: 'Remove rail' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save & download' }));
  await waitFor(() => expect(api.putMods).toHaveBeenCalledWith('s1', [{ name: 'base', enabled: true }, { name: 'belts', enabled: true }]));
  expect(await screen.findByText('Saved. Downloaded: belts@2.0.0')).toBeTruthy();
});

test('Delete all asks first, and a mod set that won\'t load says why', async () => {
  api.getModProblems.mockResolvedValue({ problems: [{ mod: 'rail', detail: 'needs flib' }] });
  api.deleteAllMods.mockResolvedValue({ mods: [{ name: 'base', enabled: true }] });
  render(<><ModsPanel server={server({ hasFactorioCredentials: false })} onChanged={() => {}} /><ConfirmHost /></>);
  expect(await screen.findByText(/won.t load/)).toBeTruthy();
  expect(screen.getByText('needs flib', { exact: false })).toBeTruthy();
  expect(screen.getByText(/FSM Settings → Factorio.com account/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Delete all' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(api.deleteAllMods).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Delete all' }));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove all mods' }));
  await waitFor(() => expect(api.deleteAllMods).toHaveBeenCalledWith('s1'));
  await waitFor(() => expect(screen.queryByLabelText('rail enabled')).toBeNull());
});

test('a server with its own copy of an earlier template version is told, with a way back', async () => {
  render(<ModsPanel server={server({ appliedModpackId: 't1', templateName: 'Trains' })} onChanged={() => {}} />);
  expect(await screen.findByText(/isn.t following/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Follow this template again' })).toBeTruthy();
});
