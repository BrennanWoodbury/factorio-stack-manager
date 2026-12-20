import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { GlobalConfigView, SettingsView } from './SettingsView';
import { NewServersPanel } from './NewServersPanel';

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
  getFactorioAccount: vi.fn(),
  getDns: vi.fn(),
}));

vi.mock('../api', () => ({ api: apiMocks }));

const defaults = {
  maxPlayers: 0, autoRestart: true, autoRestartTemplates: true, autoRestartUpdates: false,
  backupKeepManual: 20, modpackId: null, mapTemplateId: null,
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
  apiMocks.getFactorioAccount.mockResolvedValue({ factorio: { username: 'me', hasToken: true, configured: true } });
  apiMocks.getDns.mockResolvedValue({ dns: { ddnsSchedule: '*/5 * * * *', ipCheckUrl: 'https://api.ipify.org' } });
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

test('FSM Settings warns at the top without a Factorio.com account, and its button opens that tab', async () => {
  const page = () => render(
    <MemoryRouter initialEntries={['/settings#settings/defaults']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <SettingsView />
    </MemoryRouter>,
  );
  page();
  await waitFor(() => expect(apiMocks.getFactorioAccount).toHaveBeenCalled());
  expect(screen.queryByText(/can't download mods until you add/)).toBeNull();
  cleanup();
  apiMocks.getFactorioAccount.mockResolvedValue({ factorio: { username: '', hasToken: false, configured: false } });
  page();
  fireEvent.click(await screen.findByRole('button', { name: 'Set up account' }));
  expect(await screen.findByRole('button', { name: 'Factorio.com account', current: 'page' })).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByText(/can't download mods until you add/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Set up account' }), 'already there').toBeNull();
});

describe('Global Config', () => {
  test('warns that servers can\'t be public without a Factorio.com account, with a button to add one', async () => {
    apiMocks.getFactorioAccount.mockResolvedValue({ factorio: { username: '', hasToken: false, configured: false } });
    open();
    expect(await screen.findByText(/can't be listed in the public server browser until/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Set up account' })).toBeTruthy();
  });

  test('shows the lists and a masked password, and saves only what changed', async () => {
    open();
    expect(await screen.findByDisplayValue('WhitelistUser')).toBeTruthy();
    expect(screen.getByDisplayValue('AdminUser')).toBeTruthy();
    expect(screen.getByText(/What every server starts from/)).toBeTruthy();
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
  test('saves the default template', async () => {
    apiMocks.listModpacks.mockResolvedValue({ modpacks: [{ id: 'sa', name: 'Space Age (Stable)', published: true }] });
    render(<NewServersPanel />);
    const template = (await screen.findByLabelText('Default Server Template')) as HTMLSelectElement;
    fireEvent.change(template, { target: { value: 'sa' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(apiMocks.setGlobalDefaults).toHaveBeenCalledWith({ modpackId: 'sa' }));
  });

  test('shows the template new servers start with, and has no None to pick', async () => {
    apiMocks.getGlobalDefaults.mockResolvedValue({ defaults: { ...defaults, modpackId: 'sa' } });
    apiMocks.listModpacks.mockResolvedValue({ modpacks: [
      { id: 'be', name: 'Base Game (Experimental)', published: true }, { id: 'sa', name: 'Space Age (Stable)', published: true },
    ] });
    render(<NewServersPanel />);
    const template = (await screen.findByLabelText('Default Server Template')) as HTMLSelectElement;
    expect(template.value).toBe('sa');
    expect([...template.options].map((o) => o.text)).toEqual(['Base Game (Experimental)', 'Space Age (Stable)']);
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
    expect(screen.queryByRole('region', { name: 'Restarts' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Autosave slots'), { target: { value: '30' } });

    fireEvent.click(tabs.getByRole('button', { name: 'FSM settings' }));
    expect(await screen.findByRole('region', { name: 'Restarts' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Players' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Unsaved changes');
  });

  test('a link to a group opens its tab', async () => {
    render(
      <MemoryRouter initialEntries={['/config#restarts']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <GlobalConfigView />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('button', { name: 'FSM settings', current: 'page' })).toBeTruthy();
  });
});

describe('Advanced', () => {
  test('shows each setting with what it does, saves only changes, and resets to the default', async () => {
    const settings = {
      restartCountdownMinutes: 5, restartDelayMinutes: 15,
      testRunMinutes: 10, previewIdleMinutes: 10, previewsAtOnce: 3, autoPreviews: 1, modDownloadsAtOnce: 3, modDownloadAttempts: 3, autosavesKeptPerTree: 48,
    };
    const limits = Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, { default: v, min: 1, max: 60 }]));
    const scheduleDefaults = { updateCheckSchedule: '*/30 * * * *', templateUpdateSchedule: '*/30 * * * *', playTimeSchedule: '*/10 * * * *', bookmarksSchedule: '15 * * * *' };
    const all = { ...settings, ...scheduleDefaults };
    Object.assign(apiMocks, {
      getAdvanced: vi.fn().mockResolvedValue({ settings: all, limits, scheduleDefaults }),
      setAdvanced: vi.fn().mockResolvedValue({ settings: { ...all, restartCountdownMinutes: 2, playTimeSchedule: '0 4 * * *' }, limits, scheduleDefaults }),
      getUnusedImages: vi.fn().mockResolvedValue({ unused: [] }),
    });
    render(
      <MemoryRouter initialEntries={['/settings#settings/advanced']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <SettingsView />
      </MemoryRouter>,
    );
    const countdown = (await screen.findByLabelText('Countdown before a restart')) as HTMLInputElement;
    expect(screen.getByText(/warned in chat this long before/)).toBeTruthy();
    fireEvent.change(countdown, { target: { value: '99' } });
    expect(screen.getByText('From 1 to 60')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(countdown, { target: { value: '2' } });
    expect(screen.getByRole('button', { name: 'Reset Countdown before a restart to 5' })).toBeTruthy();
    // A schedule: a preset, or every day at a time.
    expect((screen.getByLabelText('Read in-game time') as HTMLSelectElement).selectedOptions[0].textContent).toBe('Every 10 minutes');
    fireEvent.change(screen.getByLabelText('Read in-game time'), { target: { value: 'daily' } });
    fireEvent.change(screen.getByLabelText('Read in-game time: time of day'), { target: { value: '04:00' } });
    expect(screen.getAllByText(/^Next run: /).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect((apiMocks as unknown as { setAdvanced: ReturnType<typeof vi.fn> }).setAdvanced).toHaveBeenCalledWith({ restartCountdownMinutes: 2, playTimeSchedule: '0 4 * * *' }));
  });

  test('automatic world previews are a checkbox, saved as 0 when turned off', async () => {
    const settings = {
      restartCountdownMinutes: 5, restartDelayMinutes: 15,
      testRunMinutes: 10, previewIdleMinutes: 10, previewsAtOnce: 3, autoPreviews: 1, modDownloadsAtOnce: 3, modDownloadAttempts: 3, autosavesKeptPerTree: 48,
    };
    const limits = Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, { default: v, min: k === 'autoPreviews' ? 0 : 1, max: 60 }]));
    const scheduleDefaults = { updateCheckSchedule: '*/30 * * * *', templateUpdateSchedule: '*/30 * * * *', playTimeSchedule: '*/10 * * * *', bookmarksSchedule: '15 * * * *' };
    const setAdvanced = vi.fn().mockResolvedValue({ settings: { ...settings, ...scheduleDefaults, autoPreviews: 0 }, limits, scheduleDefaults });
    Object.assign(apiMocks, {
      getAdvanced: vi.fn().mockResolvedValue({ settings: { ...settings, ...scheduleDefaults }, limits, scheduleDefaults }),
      setAdvanced,
      getUnusedImages: vi.fn().mockResolvedValue({ unused: [] }),
    });
    render(
      <MemoryRouter initialEntries={['/settings#settings/advanced']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <SettingsView />
      </MemoryRouter>,
    );
    const box = (await screen.findByLabelText('Refresh world previews automatically')) as HTMLInputElement;
    expect(box.type).toBe('checkbox');
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(screen.getByRole('button', { name: 'Reset Refresh world previews automatically to on' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(setAdvanced).toHaveBeenCalledWith({ autoPreviews: 0 }));
  });
});
