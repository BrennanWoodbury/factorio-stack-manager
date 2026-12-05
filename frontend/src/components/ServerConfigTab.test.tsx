import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Server } from '../types';
import { ServerConfigTab } from './ServerConfigTab';

const apiMocks = vi.hoisted(() => ({
  getServer: vi.fn(),
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
  getWhitelist: vi.fn(),
  setWhitelist: vi.fn(),
  getAdminlist: vi.fn(),
  setAdminlist: vi.fn(),
  updateServer: vi.fn(),
  resetServerSetting: vi.fn(),
}));
vi.mock('../api', () => ({ api: apiMocks }));

const overrides = {
  maxPlayers: true, autoRestart: false, autoRestartTemplates: false, autoRestartUpdates: false,
  autoBackup: false, backupIntervalMinutes: false, backupKeep: false, backupKeepManual: false,
};
const server = {
  id: 's1', maxPlayers: 8, autoRestart: true, autoRestartTemplates: true, autoRestartUpdates: false,
  autoBackup: true, backupIntervalMinutes: 30, backupKeep: 5, overrides,
} as unknown as Server;
const inherited = (value: number, from: 'template' | 'global') => ({ value, from });

beforeEach(() => {
  apiMocks.getServer.mockResolvedValue({ server });
  apiMocks.getSettings.mockResolvedValue({
    settings: { game_password: 'pw', autosave_interval: 5, auto_pause: true },
    overridden: ['autosave_interval'],
    globalDefaults: { game_password: 'pw', autosave_interval: 10, auto_pause: true },
    fromTemplate: ['game_password'],
    inherited: {
      maxPlayers: inherited(0, 'global'), autoRestart: inherited(1, 'global'), autoRestartTemplates: inherited(1, 'global'),
      autoRestartUpdates: inherited(0, 'global'), autoBackup: inherited(1, 'template'), backupIntervalMinutes: inherited(30, 'template'),
      backupKeep: inherited(5, 'global'), backupKeepManual: inherited(20, 'global'),
    },
  });
  apiMocks.getWhitelist.mockResolvedValue({ whitelist: [], inherited: ['FromGlobal'] });
  apiMocks.getAdminlist.mockResolvedValue({ adminlist: ['Mine'], inherited: [] });
  for (const k of ['updateSettings', 'setWhitelist', 'setAdminlist', 'updateServer', 'resetServerSetting'] as const) apiMocks[k].mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const row = (label: string) => screen.getByText(label, { selector: 'label' }).closest('.config-row') as HTMLElement;

test('shows where each setting comes from, and saves only what changed', async () => {
  render(<ServerConfigTab server={server} onChanged={vi.fn()} />);
  await screen.findByText(/Added to its template's and the global lists: FromGlobal/);
  expect(within(row('Game password')).getByText('From its template')).toBeTruthy();
  expect(within(row('Scheduled backups')).getByText('From its template')).toBeTruthy();
  expect(within(row('Scheduled backups to keep')).getByText('Global default')).toBeTruthy();
  // Its own, with the way back.
  fireEvent.click(within(row('Max players (0 = unlimited)')).getByRole('button', { name: 'Revert Max players (0 = unlimited)' }));
  const revert = within(row('Autosave interval (min)')).getByRole('button', { name: 'Revert Autosave interval (min)' });
  expect(revert.textContent).toBe('Revert to global (10)');
  fireEvent.click(revert);
  fireEvent.click(screen.getByLabelText('Auto-pause when empty'));
  fireEvent.change(screen.getByLabelText('Backup every (minutes)'), { target: { value: '45' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

  await waitFor(() => expect(apiMocks.updateSettings).toHaveBeenCalledWith('s1', { auto_pause: false }));
  expect(apiMocks.resetServerSetting).toHaveBeenCalledWith('s1', 'maxPlayers');
  expect(apiMocks.updateServer).toHaveBeenCalledWith('s1', { backupIntervalMinutes: 45 });
  expect(apiMocks.setWhitelist).not.toHaveBeenCalled();
  expect(apiMocks.setAdminlist).not.toHaveBeenCalled();
});

test('a new server saves as you go, without a save bar', async () => {
  render(<ServerConfigTab server={server} autoSave onChanged={vi.fn()} />);
  fireEvent.click(await screen.findByLabelText('Non-blocking saving'));
  expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
  await waitFor(() => expect(apiMocks.updateSettings).toHaveBeenCalledWith('s1', { autosave_interval: 5, non_blocking_saving: true }));
});

test('on the server page it has Factorio and FSM tabs, and a link to a group opens its tab', async () => {
  const { unmount } = render(<ServerConfigTab tabs server={server} onChanged={vi.fn()} />);
  await screen.findByText('Game password');
  expect(screen.queryByText('Scheduled backups')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'FSM settings' }));
  expect(await screen.findByText('Scheduled backups')).toBeTruthy();
  expect(screen.queryByText('Game password')).toBeNull();
  unmount();
  render(<ServerConfigTab tabs focus="backups" server={server} onChanged={vi.fn()} />);
  expect((await screen.findByRole('button', { name: 'FSM settings', current: 'page' }))).toBeTruthy();
});
