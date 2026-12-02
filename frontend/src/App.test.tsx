import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from './App';

const apiMocks = vi.hoisted(() => ({
  me: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  listServers: vi.fn(),
  status: vi.fn(),
  systemStatus: vi.fn(),
  listDrafts: vi.fn(),
  listModpacks: vi.fn(),
  getModpack: async () => ({ pack: { name: 'Base pack', description: '' }, mods: [], usedBy: [] }),
  exportModpackUrl: (id: string) => `/api/modpacks/${id}/export`,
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

describe('feedback link', () => {
  const chooser = 'https://github.com/BrennanWoodbury/factorio-stack-manager/issues/new/choose';
  const name = 'Report a problem or suggest an idea';

  test.each([
    ['1.2.3+edge', '?app-version=1.2.3%2Bedge'],
    [undefined, ''],
  ])('opens the chooser from Settings with Manager version %s', async (version, query) => {
    window.history.replaceState(null, '', '/settings');
    apiMocks.me.mockResolvedValue({ authenticated: true, version });
    render(<App />);
    const link = await screen.findByRole('link', { name });
    expect(link.getAttribute('href')).toBe(chooser + query);
    expect(link.getAttribute('target')).toBe('_blank');
  });

  test('uses the version from a fresh sign-in', async () => {
    apiMocks.me.mockResolvedValue({ authenticated: false });
    apiMocks.login.mockResolvedValue({ ok: true, version: '2.0.1' });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    const link = await screen.findByRole('link', { name });
    expect(link.getAttribute('href')).toBe(chooser + '?app-version=2.0.1');
  });
});

describe('App navigation', () => {
  test('each tab switch is a real history entry, so Back steps through in-app pages', async () => {
    render(<App />);

    await screen.findByRole('button', { name: 'Settings' });
    expect(window.location.pathname).toBe('/servers');

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await screen.findByRole('heading', { name: 'Server defaults' });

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
    const presets = within(await screen.findByRole('group', { name: 'Server presets' }));
    expect(presets.getByRole('button', { name: 'Modpacks' })).toBeTruthy();
    const manager = within(screen.getByRole('group', { name: 'Manager config' }));
    expect(manager.getByRole('button', { name: 'Factorio.com account' })).toBeTruthy();
    fireEvent.click(presets.getByRole('button', { name: 'World generation templates' }));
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
      ['Modpacks', 'Modpacks'],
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

  test('advanced defaults start collapsed and the old bookmark opens the drawer', async () => {
    window.history.replaceState(null, '', '/settings#settings/defaults');
    const app = render(<App />);
    const summary = (await screen.findByText('Advanced defaults')).closest('summary')!;
    const drawer = summary.closest('details')!;
    expect(drawer.open).toBe(false);
    fireEvent.click(summary);
    expect(drawer.open).toBe(true);
    await screen.findByRole('heading', { name: 'Default advanced server settings' });

    app.unmount();
    window.history.replaceState(null, '', '/settings#settings/advanced');
    render(<App />);
    expect((await screen.findByText('Advanced defaults')).closest('details')!.open).toBe(true);
    expect(screen.getByRole('button', { name: 'Server defaults', current: 'page' })).toBeTruthy();
  });

  test('the old modpack library bookmark opens its Settings tab and preserves editor URLs', async () => {
    apiMocks.listModpacks.mockResolvedValue({ modpacks: [{ id: 'base', name: 'Base pack', modCount: 0 }] });
    window.history.replaceState(null, '', '/modpacks');
    render(<App />);
    fireEvent.click(await screen.findByText('Base pack'));
    await screen.findByRole('heading', { name: 'Modpack' });
    expect(window.location.pathname).toBe('/modpacks/base');
    expect(screen.getByRole('button', { name: 'Modpacks', current: 'page' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Back to modpacks/ }));
    await screen.findByRole('heading', { name: 'Modpacks' });
    expect(window.location.hash).toBe('#settings/modpacks');
  });

  test.each([libraryUrl, '/templates'])('opens the template library from %s', async (url) => {
    window.history.replaceState(null, '', url);
    render(<App />);
    await expectTemplateLibrary();
  });
});
