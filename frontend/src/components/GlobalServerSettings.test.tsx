import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { GlobalServerSettings } from './GlobalServerSettings';

const apiMocks = vi.hoisted(() => ({
  getGlobalDefaults: vi.fn(),
  setGlobalDefaults: vi.fn(),
  getGlobalAdvancedSettings: vi.fn(),
  setGlobalAdvancedSettings: vi.fn(),
  getGlobalWhitelist: vi.fn(),
  setGlobalWhitelist: vi.fn(),
  getGlobalAdminlist: vi.fn(),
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
