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
  getBanlist: vi.fn(),
  setBanlist: vi.fn(),
  setAdminlist: vi.fn(),
  updateServer: vi.fn(),
  resetServerSetting: vi.fn(),
}));
vi.mock('../api', () => ({ api: apiMocks }));

const overrides = {
  maxPlayers: true, autoRestart: false, autoRestartTemplates: false, autoRestartUpdates: false,
  backupKeepManual: false,
};
const server = {
  id: 's1', maxPlayers: 8, autoRestart: true, autoRestartTemplates: true, autoRestartUpdates: false,
  overrides,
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
      autoRestartUpdates: inherited(0, 'global'), backupKeepManual: inherited(20, 'global'),
    },
  });
  apiMocks.getWhitelist.mockResolvedValue({ whitelist: [], inherit: true, inherited: ['FromGlobal'], ignored: [] });
  apiMocks.getAdminlist.mockResolvedValue({ adminlist: ['Mine'], inherit: true, inherited: [], ignored: [] });
  apiMocks.getBanlist.mockResolvedValue({ banlist: [], inherit: true, inherited: [], ignored: [] });
  for (const k of ['updateSettings', 'setWhitelist', 'setAdminlist', 'updateServer', 'resetServerSetting'] as const) apiMocks[k].mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const row = (label: string) => screen.getByText(label, { selector: 'label' }).closest('.setting-row') as HTMLElement;

test('shows where each setting comes from, and saves only what changed', async () => {
  render(<ServerConfigTab server={server} onChanged={vi.fn()} />);
  await screen.findByText(/Added to its template's and the global lists: FromGlobal/);
  expect(within(row('Game password')).getByText('From its template')).toBeTruthy();
  expect(within(row('Auto-restart on settings change')).getByText('Global default')).toBeTruthy();
  // Its own, with the way back.
  fireEvent.click(within(row('Max players (0 = unlimited)')).getByRole('button', { name: 'Revert Max players (0 = unlimited)' }));
  const revert = within(row('Autosave interval (min, 0=off)')).getByRole('button', { name: 'Revert Autosave interval (min, 0=off)' });
  expect(revert.textContent).toBe('Revert to global (10)');
  fireEvent.click(revert);
  fireEvent.click(screen.getByLabelText('Auto-pause when empty'));
  fireEvent.click(screen.getByLabelText('Auto-restart for game updates'));
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

  await waitFor(() => expect(apiMocks.updateSettings).toHaveBeenCalledWith('s1', { auto_pause: false }, ['autosave_interval', 'auto_pause']));
  expect(apiMocks.resetServerSetting).toHaveBeenCalledWith('s1', 'maxPlayers');
  expect(apiMocks.updateServer).toHaveBeenCalledWith('s1', { autoRestartUpdates: true });
  expect(apiMocks.setWhitelist).not.toHaveBeenCalled();
  expect(apiMocks.setAdminlist).not.toHaveBeenCalled();
});

test('saving sends only the game settings changed here, so a password saved in another tab stays', async () => {
  render(<ServerConfigTab server={server} onChanged={vi.fn()} />);
  fireEvent.click(await screen.findByLabelText('Auto-pause when empty'));
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(apiMocks.updateSettings).toHaveBeenCalledWith('s1', { autosave_interval: 5, auto_pause: false }, ['auto_pause']));
});

test('a stored autosave interval of 0 (autosaves off) doesn\'t stop other settings saving', async () => {
  apiMocks.getSettings.mockResolvedValueOnce({
    settings: { autosave_interval: 0, auto_pause: true }, overridden: ['autosave_interval'],
    globalDefaults: { autosave_interval: 10, auto_pause: true }, fromTemplate: [],
    inherited: {
      maxPlayers: inherited(0, 'global'), autoRestart: inherited(1, 'global'), autoRestartTemplates: inherited(1, 'global'),
      autoRestartUpdates: inherited(0, 'global'), backupKeepManual: inherited(20, 'global'),
    },
  });
  render(<ServerConfigTab server={server} onChanged={vi.fn()} />);
  fireEvent.click(await screen.findByLabelText('Auto-pause when empty'));
  expect(screen.queryByText(/must be 1 or more/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(apiMocks.updateSettings).toHaveBeenCalledWith('s1', { autosave_interval: 0, auto_pause: false }, ['auto_pause']));
});

test('a new server saves as you go, without a save bar', async () => {
  render(<ServerConfigTab server={server} autoSave onChanged={vi.fn()} />);
  fireEvent.click(await screen.findByLabelText('Non-blocking saving'));
  expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
  await waitFor(() => expect(apiMocks.updateSettings).toHaveBeenCalledWith('s1', { autosave_interval: 5, non_blocking_saving: true }, ['non_blocking_saving']),
    { timeout: 4000 }); // it saves a moment after the last change
});

test('a link to a section opens at it', async () => {
  render(<ServerConfigTab focus="restarts" server={server} onChanged={vi.fn()} />);
  const first = await screen.findByLabelText('Auto-restart on settings change');
  await waitFor(() => expect(document.activeElement).toBe(first));
  expect(screen.getByText('Game password'), 'with everything else there too').toBeTruthy();
});

test('a player name longer than the server takes is flagged, and Save stays off', async () => {
  render(<ServerConfigTab server={server} onChanged={vi.fn()} />);
  const name = await screen.findByDisplayValue('Mine');
  fireEvent.change(name, { target: { value: 'x'.repeat(101) } });
  expect(screen.getByRole('alert').textContent).toBe('A name in Server admins is longer than 100 characters.');
  expect(name.getAttribute('aria-invalid')).toBe('true');
  expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(name, { target: { value: 'x'.repeat(100) } });
  expect(screen.queryByRole('alert')).toBeNull();
  expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(false);
});

test('a save that fails part-way shows what was kept, so Undo goes back to what is really saved', async () => {
  render(<ServerConfigTab server={server} onChanged={vi.fn()} />);
  const max = await screen.findByLabelText('Max players (0 = unlimited)');
  fireEvent.change(max, { target: { value: '27' } });
  fireEvent.change(screen.getByDisplayValue('Mine'), { target: { value: 'Other' } });
  // The max players write goes through; the admin list's is refused.
  apiMocks.getServer.mockResolvedValue({ server: { ...server, maxPlayers: 27 } });
  apiMocks.setAdminlist.mockRejectedValue(new Error('refused'));
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(apiMocks.getServer).toHaveBeenCalledTimes(2));
  expect(screen.getByDisplayValue('Other'), 'what was typed stays').toBeTruthy();
  await waitFor(() => expect((screen.getByRole('button', { name: 'Undo unsaved changes' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Undo unsaved changes' }));
  expect((screen.getByLabelText('Max players (0 = unlimited)') as HTMLInputElement).value).toBe('27');
  expect(screen.getByDisplayValue('Mine')).toBeTruthy();
});

test("the server's own bans are here, with the inherited ones named, and one made in the game without a reason can stay so", async () => {
  const quiet = { name: 'quiet', reason: null };
  apiMocks.getBanlist.mockResolvedValue({ banlist: [quiet], inherit: true, inherited: [{ name: 'gus', reason: 'x' }], ignored: [] });
  render(<ServerConfigTab server={server} onChanged={vi.fn()} />);
  const bans = within(await screen.findByRole('region', { name: 'Ban list' }));
  expect(bans.getByText(/Added to its template's and the global lists: gus/)).toBeTruthy();
  fireEvent.click(bans.getByRole('button', { name: 'Ban a player' }));
  fireEvent.change(bans.getAllByLabelText('Factorio username')[1], { target: { value: 'eve' } });
  fireEvent.change(bans.getByLabelText('Reason for banning eve'), { target: { value: 'spam' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  // With the list it started from, so a ban made in the game meanwhile isn't lost.
  await waitFor(() => expect(apiMocks.setBanlist).toHaveBeenCalledWith('s1', { banlist: [quiet, { name: 'eve', reason: 'spam' }], was: [quiet] }));
});

test('each player list has an Inherit switch, on by default, that says who is left out and saves with the names', async () => {
  render(<ServerConfigTab server={server} onChanged={vi.fn()} />);
  const whitelist = within(await screen.findByRole('region', { name: 'Player whitelist' }));
  const inherit = whitelist.getByRole('switch', { name: 'Inherit' }) as HTMLInputElement;
  expect(inherit.checked).toBe(true);
  expect(screen.getAllByRole('switch', { name: 'Inherit' })).toHaveLength(3);
  fireEvent.click(inherit);
  expect(whitelist.getByText(/Not used: FromGlobal/)).toBeTruthy();
  expect(whitelist.getByText(/anyone can join/)).toBeTruthy();
  // Back on is no change.
  fireEvent.click(inherit);
  expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(inherit);
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(apiMocks.setWhitelist).toHaveBeenCalledWith('s1', { inherit: false }));
  expect(apiMocks.setAdminlist).not.toHaveBeenCalled();
  expect(apiMocks.setBanlist).not.toHaveBeenCalled();
});

test('a list that is saved as not inheriting shows it, and can inherit again', async () => {
  apiMocks.getAdminlist.mockResolvedValue({ adminlist: ['Mine'], inherit: false, inherited: [], ignored: ['Gus'] });
  render(<ServerConfigTab server={server} onChanged={vi.fn()} />);
  const admins = within(await screen.findByRole('region', { name: 'Server admins' }));
  expect(admins.getByText(/Not used: Gus/)).toBeTruthy();
  fireEvent.click(admins.getByRole('switch', { name: 'Inherit' }));
  expect(admins.getByText(/Added to its template's and the global lists: Gus/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(apiMocks.setAdminlist).toHaveBeenCalledWith('s1', { inherit: true }));
});
