import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { GlobalConfigView, SettingsView } from './SettingsView';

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

describe('Defaults', () => {
  test('saves the default template on the first FSM Settings tab', async () => {
    apiMocks.listModpacks.mockResolvedValue({ modpacks: [{ id: 'sa', name: 'Space Age (Stable)', published: true }] });
    render(
      <MemoryRouter initialEntries={['/settings#settings/defaults']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <SettingsView />
      </MemoryRouter>,
    );
    const template = (await screen.findByLabelText('Default Server Template')) as HTMLSelectElement;
    fireEvent.change(template, { target: { value: 'sa' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(apiMocks.setGlobalDefaults).toHaveBeenCalledWith({ modpackId: 'sa', mapTemplateId: null }));
  });

  test('is not on Global Config', async () => {
    open();
    await screen.findByDisplayValue('WhitelistUser');
    expect(screen.queryByLabelText('Default Server Template')).toBeNull();
  });
});

describe('Global Config tabs', () => {
  test('Factorio settings and FSM settings are separate tabs that share one save', async () => {
    render(
      <MemoryRouter initialEntries={['/config']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <GlobalConfigView />
      </MemoryRouter>,
    );
    const tabs = within(screen.getByRole('navigation', { name: 'Global Config sections' }));
    expect(tabs.getByRole('button', { name: 'Factorio settings', current: 'page' })).toBeTruthy();
    expect(await screen.findByRole('region', { name: 'Players' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Backups' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Autosave slots'), { target: { value: '30' } });

    fireEvent.click(tabs.getByRole('button', { name: 'FSM settings' }));
    expect(await screen.findByRole('region', { name: 'Backups' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Players' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Unsaved changes');
  });

  test('a link to a group opens its tab', async () => {
    render(
      <MemoryRouter initialEntries={['/config#backups']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <GlobalConfigView />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('button', { name: 'FSM settings', current: 'page' })).toBeTruthy();
  });
});
