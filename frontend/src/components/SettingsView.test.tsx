import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { GlobalConfigView } from './SettingsView';

const apiMocks = vi.hoisted(() => ({
  getGlobalDefaults: vi.fn(),
  setGlobalDefaults: vi.fn(),
  getGlobalAdvancedSettings: vi.fn(),
  setGlobalAdvancedSettings: vi.fn(),
  getGlobalWhitelist: vi.fn(),
  setGlobalWhitelist: vi.fn(),
  getGlobalAdminlist: vi.fn(),
  setGlobalAdminlist: vi.fn(),
  listModpacks: vi.fn(),
  listMapGenTemplates: vi.fn(),
}));

vi.mock('../api', () => ({ api: apiMocks }));

const defaults = {
  maxPlayers: 0, autoRestart: true, autoRestartTemplates: true, autoRestartUpdates: false,
  autoBackup: true, backupIntervalMinutes: 60, backupKeep: 10, backupKeepManual: 20, modpackId: null, mapTemplateId: null,
};

beforeEach(() => {
  apiMocks.getGlobalDefaults.mockResolvedValue({ defaults });
  apiMocks.setGlobalDefaults.mockResolvedValue({ defaults });
  apiMocks.getGlobalAdvancedSettings.mockResolvedValue({ settings: { game_password: 'secret', auto_pause: true, autosave_interval: 10 } });
  apiMocks.setGlobalAdvancedSettings.mockResolvedValue({ settings: {} });
  apiMocks.getGlobalWhitelist.mockResolvedValue({ whitelist: ['WhitelistUser'] });
  apiMocks.setGlobalWhitelist.mockResolvedValue({ whitelist: [] });
  apiMocks.getGlobalAdminlist.mockResolvedValue({ adminlist: ['AdminUser'] });
  apiMocks.setGlobalAdminlist.mockResolvedValue({ adminlist: [] });
  apiMocks.listModpacks.mockResolvedValue({ modpacks: [] });
  apiMocks.listMapGenTemplates.mockResolvedValue({ templates: [] });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const open = () =>
  render(
    <MemoryRouter initialEntries={['/config']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <GlobalConfigView />
    </MemoryRouter>,
  );

describe('Global Config', () => {
  test('shows the lists and a masked password, and saves only what changed', async () => {
    open();
    expect(await screen.findByDisplayValue('WhitelistUser')).toBeTruthy();
    expect(screen.getByDisplayValue('AdminUser')).toBeTruthy();
    const password = screen.getByLabelText('Game password') as HTMLInputElement;
    expect(password.type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(password.type).toBe('text');
    expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);

    const admins = within(screen.getByRole('region', { name: 'Server admins' }));
    fireEvent.change(admins.getByDisplayValue('AdminUser'), { target: { value: 'Other' } });
    fireEvent.change(password, { target: { value: 'new' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(apiMocks.setGlobalAdminlist).toHaveBeenCalledWith(['Other']));
    expect(apiMocks.setGlobalAdvancedSettings).toHaveBeenCalledWith({ game_password: 'new', auto_pause: true, autosave_interval: 10 });
    expect(apiMocks.setGlobalWhitelist).not.toHaveBeenCalled();
    expect(apiMocks.setGlobalDefaults).not.toHaveBeenCalled();
  });

  test('the JSON editor leaves the password out and keeps it', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit game settings as JSON…' }));
    const json = screen.getByLabelText('Game settings JSON') as HTMLTextAreaElement;
    expect(json.value).not.toContain('secret');
    fireEvent.change(json, { target: { value: '{"auto_pause": false}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply to form' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(apiMocks.setGlobalAdvancedSettings).toHaveBeenCalledWith({ auto_pause: false, game_password: 'secret' }));
  });
});
