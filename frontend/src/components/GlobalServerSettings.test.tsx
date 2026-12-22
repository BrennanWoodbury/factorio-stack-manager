import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { GlobalServerSettings } from './GlobalServerSettings';
import { Toaster } from '../ui';

const apiMocks = vi.hoisted(() => ({
  getGlobalDefaults: vi.fn(),
  setGlobalDefaults: vi.fn(),
  getGlobalAdvancedSettings: vi.fn(),
  setGlobalAdvancedSettings: vi.fn(),
  getGlobalWhitelist: vi.fn(),
  setGlobalWhitelist: vi.fn(),
  getGlobalAdminlist: vi.fn(),
  getGlobalBanlist: vi.fn(),
  setGlobalBanlist: vi.fn(),
  setGlobalAdminlist: vi.fn(),
  systemStatus: vi.fn(),
}));
vi.mock('../api', () => ({ api: apiMocks }));

const defaults = (maxPlayers: number) => ({ defaults: { maxPlayers, autoRestart: true, autoRestartTemplates: true, autoRestartUpdates: false } });

beforeEach(() => {
  apiMocks.getGlobalDefaults.mockResolvedValue(defaults(0));
  apiMocks.getGlobalAdvancedSettings.mockResolvedValue({ settings: { autosave_interval: 10 } });
  apiMocks.getGlobalWhitelist.mockResolvedValue({ whitelist: [] });
  apiMocks.getGlobalAdminlist.mockResolvedValue({ adminlist: ['Mine'] });
  apiMocks.getGlobalBanlist.mockResolvedValue({ banlist: [] });
  apiMocks.setGlobalBanlist.mockResolvedValue({ banlist: [], waiting: [] });
  apiMocks.systemStatus.mockResolvedValue({});
  for (const k of ['setGlobalDefaults', 'setGlobalAdvancedSettings', 'setGlobalWhitelist', 'setGlobalAdminlist'] as const) apiMocks[k].mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const saveButton = () => screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement;

test('an admin name longer than the server takes keeps Save off, so nothing is half saved', async () => {
  render(<GlobalServerSettings />);
  fireEvent.change(await screen.findByLabelText('Max players (0 = unlimited)'), { target: { value: '27' } });
  fireEvent.change(screen.getByDisplayValue('Mine'), { target: { value: 'x'.repeat(101) } });
  expect(screen.getByRole('alert').textContent).toBe('A name in Server admins is longer than 100 characters.');
  expect(saveButton().disabled).toBe(true);
  fireEvent.click(saveButton());
  expect(apiMocks.setGlobalDefaults).not.toHaveBeenCalled();
});

test('a save that fails part-way shows what was kept, so Undo goes back to what is really saved', async () => {
  render(<GlobalServerSettings />);
  fireEvent.change(await screen.findByLabelText('Max players (0 = unlimited)'), { target: { value: '27' } });
  fireEvent.change(screen.getByDisplayValue('Mine'), { target: { value: 'Other' } });
  // Max players is written; the admin list is refused.
  apiMocks.getGlobalDefaults.mockResolvedValue(defaults(27));
  apiMocks.setGlobalAdminlist.mockRejectedValue(new Error('refused'));
  fireEvent.click(saveButton());
  await waitFor(() => expect(apiMocks.getGlobalDefaults).toHaveBeenCalledTimes(2));
  expect(apiMocks.setGlobalDefaults).toHaveBeenCalledWith({ maxPlayers: 27 });
  expect(screen.getByDisplayValue('Other'), 'what was typed stays').toBeTruthy();
  const undo = screen.getByRole('button', { name: 'Undo unsaved changes' }) as HTMLButtonElement;
  await waitFor(() => expect(undo.disabled).toBe(false));
  fireEvent.click(undo);
  expect((screen.getByLabelText('Max players (0 = unlimited)') as HTMLInputElement).value).toBe('27');
  expect(screen.getByDisplayValue('Mine')).toBeTruthy();
});

const banRow = () => ({ name: screen.getAllByLabelText('Factorio username').slice(-1)[0], reason: screen.getAllByLabelText(/^Reason/).slice(-1)[0] });

test('someone banned here needs a reason, and is then banned on every server', async () => {
  render(<GlobalServerSettings />);
  await screen.findByRole('region', { name: 'Ban list' });
  fireEvent.change(banRow().name, { target: { value: 'eve' } });
  expect(screen.getByRole('alert').textContent).toBe('Enter a reason for banning eve.');
  expect(saveButton().disabled).toBe(true);
  fireEvent.change(banRow().reason, { target: { value: ' griefing ' } });
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(saveButton());
  await waitFor(() => expect(apiMocks.setGlobalBanlist).toHaveBeenCalledWith([{ name: 'eve', reason: 'griefing' }]));
  expect(apiMocks.setGlobalAdminlist).not.toHaveBeenCalled();
});

test('a server that could not be told about a ban is named after saving', async () => {
  apiMocks.setGlobalBanlist.mockResolvedValue({ banlist: [], waiting: ['Nauvis'] });
  render(<><GlobalServerSettings /><Toaster /></>);
  await screen.findByRole('region', { name: 'Ban list' });
  fireEvent.change(banRow().name, { target: { value: 'eve' } });
  fireEvent.change(banRow().reason, { target: { value: 'x' } });
  fireEvent.click(saveButton());
  expect(await screen.findByText(/hasn't reached Nauvis yet/)).toBeTruthy();
});

test('names Factorio would not take, and one player banned twice, keep Save off', async () => {
  apiMocks.getGlobalBanlist.mockResolvedValue({ banlist: [{ name: 'eve', reason: 'x' }] });
  render(<GlobalServerSettings />);
  await screen.findByDisplayValue('eve');
  fireEvent.click(screen.getByRole('button', { name: 'Ban a player' }));
  fireEvent.change(banRow().reason, { target: { value: 'y' } });
  for (const [name, problem] of [['', /name of the player/], ['two words', /can't have spaces/], ['EVE', /twice/]] as const) {
    fireEvent.change(banRow().name, { target: { value: name } });
    expect(screen.getByRole('alert').textContent).toMatch(problem);
    expect(saveButton().disabled).toBe(true);
  }
});
