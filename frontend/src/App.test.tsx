import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from './App';

const apiMocks = vi.hoisted(() => ({
  me: vi.fn(),
  logout: vi.fn(),
  listServers: vi.fn(),
  status: vi.fn(),
  systemStatus: vi.fn(),
  listDrafts: vi.fn(),
  listModpacks: vi.fn(),
  listMapGenTemplates: vi.fn(),
  getMapGenTemplate: vi.fn(),
  exportMapGenTemplateUrl: (id: string) => `/api/map-gen-templates/${id}/export`,
  getFactorioAccount: async () => ({ factorio: { username: '', configured: false } }),
  getGlobalDefaults: async () => ({ defaults: {} }),
  getGlobalAdvancedSettings: async () => ({ settings: {} }),
  getGlobalWhitelist: async () => ({ whitelist: [] }),
  getGlobalAdminlist: async () => ({ adminlist: [] }),
  getDns: async () => ({
    dns: { enabled: false, baseDomain: '', cloudflareZoneId: '', cloudflareZoneName: '', ipCheckUrl: '' },
  }),
}));

vi.mock('./api', () => ({ api: apiMocks, ApiError: class ApiError extends Error {} }));

beforeEach(() => {
  window.history.pushState(null, '', '/');
  const template = { id: 'rich', name: 'Rich resources', description: '', settings: {} };
  apiMocks.listMapGenTemplates.mockResolvedValue({ templates: [template] });
  apiMocks.getMapGenTemplate.mockResolvedValue(template);
  apiMocks.me.mockResolvedValue({ authenticated: true });
  apiMocks.listServers.mockResolvedValue({ servers: [] });
  apiMocks.systemStatus.mockResolvedValue(null);
  apiMocks.listDrafts.mockResolvedValue({ drafts: [] });
  apiMocks.listModpacks.mockResolvedValue({ modpacks: [] });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('App navigation', () => {
  test('each tab switch is a real history entry, so Back steps through in-app pages', async () => {
    render(<App />);

    await screen.findByRole('button', { name: 'Modpacks' });
    expect(window.location.pathname).toBe('/servers');

    fireEvent.click(screen.getByRole('button', { name: 'Modpacks' }));
    await waitFor(() => expect(window.location.pathname).toBe('/modpacks'));

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(window.location.pathname).toBe('/settings'));

    // Back should undo the most recent in-app navigation (Settings -> Modpacks),
    // not fall through to whatever was in history before the SPA loaded.
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe('/modpacks'));

    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe('/servers'));
  });

  const libraryUrl = '/settings#settings/world-generation-templates';

  async function expectTemplateLibrary() {
    await screen.findByRole('heading', { name: 'World Generation Templates' });
    await screen.findByText('Rich resources', { selector: 'strong' });
    expect(window.location.pathname + window.location.hash).toBe(libraryUrl);
    expect(screen.getByRole('button', { name: 'Settings' }).classList.contains('primary')).toBe(true);
    expect(screen.getByRole('button', { name: 'World generation templates' }).classList.contains('active')).toBe(true);
    expect(screen.queryByRole('button', { name: 'World Generation' })).toBeNull();
  }

  test('selects the library in Settings and restores it on a fresh app mount', async () => {
    window.history.replaceState(null, '', '/settings');
    const app = render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'World generation templates' }));
    await expectTemplateLibrary();

    app.unmount();
    render(<App />);
    await expectTemplateLibrary();

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(await screen.findByDisplayValue('Rich resources')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save template' })).toBeTruthy();

    for (const [label, heading] of [
      ['Factorio.com account', 'Factorio.com account Not set'],
      ['Server defaults', 'Server defaults'],
      ['Advanced defaults', 'Default advanced server settings'],
      ['Global whitelist', 'Global whitelist'],
      ['Global admin list', 'Global admins'],
      ['DNS / Cloudflare', 'DNS / Cloudflare Off'],
    ]) {
      const tab = screen.getByRole('button', { name: label });
      fireEvent.click(tab);
      await screen.findByRole('heading', { name: heading });
      expect(tab.classList.contains('active')).toBe(true);
    }
  });

  test.each([libraryUrl, '/templates'])('opens the template library from %s', async (url) => {
    window.history.replaceState(null, '', url);
    render(<App />);
    await expectTemplateLibrary();
  });
});
