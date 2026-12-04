import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import { SettingsView } from './SettingsView';

const apiMocks = vi.hoisted(() => ({
  getGlobalDefaults: vi.fn(),
  setGlobalDefaults: vi.fn(),
  getGlobalAdvancedSettings: vi.fn(),
  setGlobalAdvancedSettings: vi.fn(),
  getRunningCount: vi.fn(),
  listModpacks: vi.fn(),
  listMapGenTemplates: vi.fn(),
  getGlobalWhitelist: vi.fn(),
  setGlobalWhitelist: vi.fn(),
  getGlobalAdminlist: vi.fn(),
  setGlobalAdminlist: vi.fn(),
}));

vi.mock('../api', () => ({ api: apiMocks }));

beforeEach(() => {
  window.location.hash = '#settings/whitelist';
  apiMocks.getGlobalWhitelist.mockResolvedValue({ whitelist: ['WhitelistUser'] });
  apiMocks.setGlobalWhitelist.mockResolvedValue({ whitelist: ['WhitelistUser'] });
  apiMocks.getGlobalAdminlist.mockResolvedValue({ adminlist: ['AdminUser'] });
  apiMocks.setGlobalAdminlist.mockResolvedValue({ adminlist: ['AdminUser'] });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.location.hash = '';
});

describe('SettingsView user lists', () => {
  test('keeps the global whitelist and admin list isolated when switching sections', async () => {
    render(
      <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <SettingsView />
      </BrowserRouter>,
    );

    expect(await screen.findByDisplayValue('WhitelistUser')).toBeTruthy();
    expect(screen.getByText('Add user to whitelist')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Global admin list' }));

    expect(await screen.findByDisplayValue('AdminUser')).toBeTruthy();
    expect(screen.queryByDisplayValue('WhitelistUser')).toBeNull();
    expect(screen.getByText('Add user to admin list')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save admin list' })).toBeTruthy();
    expect(apiMocks.getGlobalAdminlist).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: 'Save admin list' }));
    await waitFor(() => expect(apiMocks.setGlobalAdminlist).toHaveBeenCalledWith(['AdminUser']));
    expect(apiMocks.setGlobalWhitelist).not.toHaveBeenCalled();
  });
});

test('saves autosave defaults beside scheduled backups and offers a restart', async () => {
  window.location.hash = '#settings/defaults';
  const settings = { autosave_interval: 0, autosave_slots: 5, auto_pause: true };
  const defaults = { autoBackup: false, autoRestart: true, backupIntervalMinutes: 10, backupKeep: 50 };
  apiMocks.getGlobalDefaults.mockResolvedValue({ defaults });
  apiMocks.setGlobalDefaults.mockResolvedValue({ defaults });
  apiMocks.listModpacks.mockResolvedValue({ modpacks: [] });
  apiMocks.listMapGenTemplates.mockResolvedValue({ templates: [] });
  apiMocks.getGlobalAdvancedSettings.mockResolvedValue({ settings });
  apiMocks.setGlobalAdvancedSettings.mockResolvedValue({ settings: { ...settings, autosave_slots: 0 } });
  apiMocks.getRunningCount.mockResolvedValue({ count: 1 });
  render(<BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><SettingsView /></BrowserRouter>);

  const backup = await screen.findByRole('checkbox', { name: 'Scheduled backups' });
  const slots = await screen.findByRole('spinbutton', { name: 'Autosave slots' });
  expect(backup.closest('.panel')).toBe(slots.closest('.panel'));
  expect((slots as HTMLInputElement).value).toBe('5');
  fireEvent.click(screen.getByText('Advanced defaults'));
  fireEvent.click(screen.getByRole('button', { name: 'Edit as raw JSON…' }));
  const raw = screen.getByRole('textbox');
  fireEvent.change(raw, { target: { value: JSON.stringify({ ...settings, auto_pause: false }) } });
  fireEvent.change(slots, { target: { value: '0' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save defaults' }));
  await screen.findByRole('heading', { name: 'Restart running servers?' });
  expect(apiMocks.setGlobalAdvancedSettings).toHaveBeenCalledWith({ autosave_slots: 0 }, ['autosave_slots']);
  expect(apiMocks.setGlobalDefaults).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply to form' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('heading', { name: 'Restart running servers?' });
  expect(apiMocks.setGlobalAdvancedSettings).toHaveBeenLastCalledWith({ auto_pause: false }, ['auto_pause']);
});

test('a failed preset catalog does not hide the advanced defaults bookmark', async () => {
  window.location.hash = '#settings/advanced';
  apiMocks.getGlobalDefaults.mockResolvedValue({ defaults: { autoBackup: false, autoRestart: true } });
  apiMocks.listModpacks.mockRejectedValueOnce(new Error('Cannot load modpacks'));
  apiMocks.listMapGenTemplates.mockResolvedValue({ templates: [] });
  apiMocks.getGlobalAdvancedSettings.mockResolvedValue({ settings: { autosave_slots: 0, autosave_interval: 10 } });
  render(<BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><SettingsView /></BrowserRouter>);

  expect(await screen.findByRole('heading', { name: 'Default advanced server settings' })).toBeTruthy();
  expect(await screen.findByRole('checkbox', { name: 'Scheduled backups' })).toBeTruthy();
});
