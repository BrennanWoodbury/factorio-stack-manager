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
  getGlobalBanlist: vi.fn(),
  setGlobalBanlist: vi.fn(),
  setGlobalAdminlist: vi.fn(),
  listModpacks: vi.fn(),
  listMapGenTemplates: vi.fn(),
  getFactorioAccount: vi.fn(),
  getDns: vi.fn(),
  nextRun: vi.fn(),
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
  apiMocks.getGlobalBanlist.mockResolvedValue({ banlist: [] });
  apiMocks.setGlobalBanlist.mockResolvedValue({ banlist: [], waiting: [] });
  apiMocks.setGlobalAdminlist.mockResolvedValue({ adminlist: [] });
  apiMocks.listModpacks.mockResolvedValue({ modpacks: [] });
  apiMocks.listMapGenTemplates.mockResolvedValue({ templates: [] });
  apiMocks.getFactorioAccount.mockResolvedValue({ factorio: { username: 'me', hasToken: true, configured: true } });
  apiMocks.nextRun.mockResolvedValue({ next: '2026-12-21T04:00:00.000Z', problem: null });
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

test.each([
  ['defaults', '/features/creating-servers/'],
  ['account', '/features/managing-fsm/#factoriocom-account'],
  ['dates', '/features/managing-fsm/#language-and-dates'],
])('the %s tab of FSM Settings links to its own page on the website', (tab, page) => {
  render(
    <MemoryRouter initialEntries={[`/settings#settings/${tab}`]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <SettingsView />
    </MemoryRouter>,
  );
  expect(screen.getByRole('link', { name: 'Docs' }).getAttribute('href')).toBe(`https://factorio-stack-manager.com${page}`);
});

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
    // Only the password, so what another tab saved meanwhile stays.
    expect(apiMocks.setGlobalAdvancedSettings).toHaveBeenCalledWith({ game_password: 'new', auto_pause: true, autosave_interval: 10 }, ['game_password']);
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
    // A setting taken out of the JSON is saved as taken out.
    await waitFor(() => expect(apiMocks.setGlobalAdvancedSettings).toHaveBeenCalledWith({ auto_pause: false, game_password: 'secret' }, ['auto_pause', 'autosave_interval']));
  });

  test('applying the JSON keeps a change made in the form after the JSON opened', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit game settings as JSON…' }));
    fireEvent.change(screen.getByLabelText('Autosave interval (min, 0=off)'), { target: { value: '29' } });
    const json = screen.getByLabelText('Game settings JSON') as HTMLTextAreaElement;
    fireEvent.change(json, { target: { value: json.value.replace('"autosave_interval": 10', '"autosave_interval": 10, "autosave_slots": 8') } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply to form' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(apiMocks.setGlobalAdvancedSettings).toHaveBeenCalledWith(
      { game_password: 'secret', auto_pause: true, autosave_interval: 29, autosave_slots: 8 },
      ['autosave_interval', 'autosave_slots'],
    ));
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

describe('Global Config sections', () => {
  const at = (path: string) => render(
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <GlobalConfigView />
    </MemoryRouter>,
  );

  test('everything is in one panel, with Restarts as a section and no tabs', async () => {
    at('/config');
    await screen.findByRole('region', { name: 'Players' });
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label')))
      .toEqual(['Players', 'Gameplay', 'Autosaves', 'Player whitelist', 'Server admins', 'Ban list', 'Restarts', 'Advanced']);
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Save changes' })).toHaveLength(1);
  });

  test('a link to a section opens at it, and so does the old one to the FSM settings tab', async () => {
    for (const path of ['/config#restarts', '/config#fsm']) {
      at(path);
      const first = await screen.findByLabelText('Auto-restart on settings change');
      await waitFor(() => expect(document.activeElement, path).toBe(first));
      cleanup();
    }
  });

  test('an unknown or odd section link is ignored and Config shows as usual', async () => {
    for (const path of ['/config#foo:bar', '/config#nope', '/config#a[b]"c', '/config#%20x']) {
      at(path);
      await screen.findByRole('region', { name: 'Players' });
      expect(screen.getAllByRole('region'), path).toHaveLength(8);
      cleanup();
    }
  });
});

describe('Advanced', () => {
  test('shows each setting with what it does, saves only changes, and resets to the default', async () => {
    const settings = {
      restartCountdownMinutes: 5, restartDelayMinutes: 15,
      testRunMinutes: 10, previewIdleMinutes: 10, previewsAtOnce: 3, autoPreviews: 1, modDownloadsAtOnce: 3, modDownloadAttempts: 3, autosavesKeptPerTree: 48, telemetry: 1,
    };
    const limits = Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, { default: v, min: 1, max: 60 }]));
    const scheduleDefaults = { updateCheckSchedule: '*/30 * * * *', templateUpdateSchedule: '*/30 * * * *', playTimeSchedule: '*/10 * * * *', bookmarksSchedule: '15 * * * *' };
    const all = { ...settings, ...scheduleDefaults, factorioImageRepo: 'factoriotools/factorio' };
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
    expect(screen.getByRole('button', { name: 'Revert Countdown before a restart to 5' }).textContent).toBe('Revert to default (5)');
    // A schedule: a preset, or every day at a time.
    expect((screen.getByLabelText('Read in-game time') as HTMLSelectElement).selectedOptions[0].textContent).toBe('Every 10 minutes');
    fireEvent.change(screen.getByLabelText('Read in-game time'), { target: { value: 'daily' } });
    fireEvent.change(screen.getByLabelText('Read in-game time: time of day'), { target: { value: '04:00' } });
    expect((await screen.findAllByText(/^Next run: /)).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect((apiMocks as unknown as { setAdvanced: ReturnType<typeof vi.fn> }).setAdvanced).toHaveBeenCalledWith({ restartCountdownMinutes: 2, playTimeSchedule: '0 4 * * *' }));
  });

  test('automatic world previews are a checkbox, saved as 0 when turned off', async () => {
    const settings = {
      restartCountdownMinutes: 5, restartDelayMinutes: 15,
      testRunMinutes: 10, previewIdleMinutes: 10, previewsAtOnce: 3, autoPreviews: 1, modDownloadsAtOnce: 3, modDownloadAttempts: 3, autosavesKeptPerTree: 48, telemetry: 1,
    };
    const limits = Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, { default: v, min: k === 'autoPreviews' ? 0 : 1, max: 60 }]));
    const scheduleDefaults = { updateCheckSchedule: '*/30 * * * *', templateUpdateSchedule: '*/30 * * * *', playTimeSchedule: '*/10 * * * *', bookmarksSchedule: '15 * * * *' };
    const setAdvanced = vi.fn().mockResolvedValue({ settings: { ...settings, ...scheduleDefaults, factorioImageRepo: 'factoriotools/factorio', autoPreviews: 0 }, limits, scheduleDefaults });
    Object.assign(apiMocks, {
      getAdvanced: vi.fn().mockResolvedValue({ settings: { ...settings, ...scheduleDefaults, factorioImageRepo: 'factoriotools/factorio' }, limits, scheduleDefaults }),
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
    expect(screen.getByRole('button', { name: 'Revert Refresh world previews automatically to on' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(setAdvanced).toHaveBeenCalledWith({ autoPreviews: 0 }));
  });
});
