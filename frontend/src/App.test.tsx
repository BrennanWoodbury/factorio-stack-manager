/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from './App';
import { clearHistory, toastSuccess } from './ui';
import { DISPLAY_DEFAULTS, setDisplayPrefs, type DisplayPrefs } from './format';

const apiMocks = vi.hoisted(() => ({
  me: vi.fn(),
  displayPrefs: vi.fn(),
  addNotification: vi.fn(async () => undefined),
  login: vi.fn(),
  logout: vi.fn(),
  listServers: vi.fn(),
  status: vi.fn(),
  systemStatus: vi.fn(),
  listDrafts: vi.fn(),
  listModpacks: vi.fn(),
  createModpack: vi.fn(),
  updateMapGenTemplate: vi.fn(),
  mapGenDefaults: async () => ({ settings: {} }),
  factorioImageInfo: async () => ({ known: false }),
  getModpack: async () => ({
    pack: { id: 'base', name: 'Base pack', description: '', baseGame: 'space_age', factorioTag: 'stable' },
    mods: [],
    usedBy: [],
    templates: [{ id: 'rich', name: 'Rich resources', description: '', settings: {}, modpackId: 'base' }],
  }),
  draftTest: vi.fn(async (): Promise<unknown> => ({ test: null })),
  startDraftTest: vi.fn(async (): Promise<unknown> => ({})),
  stopDraftTest: vi.fn(),
  builtinMods: async () => ({ gameVersion: '2.1.25', mods: [
    { name: 'base', requires: [], vanilla: true, space_age: true },
    { name: 'elevated-rails', requires: [], vanilla: false, space_age: true },
    { name: 'quality', requires: ['recycler'], vanilla: false, space_age: true },
    { name: 'recycler', requires: [], vanilla: false, space_age: true },
    { name: 'space-age', requires: ['elevated-rails', 'recycler'], vanilla: false, space_age: true },
  ] }),
  factorioVersions: async () => ({ versions: ['2.1.26', '2.1.25'] }),
  modUpdates: vi.fn(),
  draftChanges: async () => ({ changes: [] }),
  packWorldGen: async () => ({
    planets: [
      { key: 'nauvis', controls: [{ key: 'iron-ore', richness: true, category: 'resource' }] },
      { key: 'test_moon', controls: [{ key: 'moon-dust', richness: true, category: 'resource' }] },
    ],
  }),
  packDownloads: async () => ({ ready: true, working: false, done: 0, total: 0, error: null, mods: [], revision: 'r' }),
  openPreviewSession: async () => undefined,
  closePreviewSession: () => undefined,
  previewPack: async () => new Blob(),
  tempContainers: async () => ({ containers: [] }),
  exportModpackUrl: (id: string) => `/api/modpacks/${id}/export`,
  listMapGenTemplates: vi.fn(),
  getMapGenTemplate: vi.fn(),
  exportMapGenTemplateUrl: (id: string) => `/api/map-gen-templates/${id}/export`,
  getFactorioAccount: async () => ({ factorio: { username: '', configured: false } }),
  getGlobalDefaults: async () => ({ defaults: {} }),
  getGlobalAdvancedSettings: async () => ({ settings: {} }),
  getGlobalWhitelist: async () => ({ whitelist: [] }),
  getGlobalAdminlist: async () => ({ adminlist: [] }),
  getGlobalBanlist: async () => ({ banlist: [] }),
  getDns: async () => ({
    dns: { enabled: false, baseDomain: '', cloudflareZoneId: '', cloudflareZoneName: '', ipCheckUrl: '' },
  }),
}));

vi.mock('./api', () => ({ api: apiMocks, ApiError: class ApiError extends Error {} }));

beforeEach(() => {
  window.history.pushState(null, '', '/');
  const template = { id: 'rich', name: 'Rich resources', description: '', settings: {}, modpackId: 'base' };
  apiMocks.listMapGenTemplates.mockResolvedValue({ templates: [template] });
  apiMocks.getMapGenTemplate.mockResolvedValue(template);
  apiMocks.me.mockResolvedValue({ authenticated: true });
  apiMocks.displayPrefs.mockResolvedValue({ prefs: DISPLAY_DEFAULTS, languages: { en: 'English' } });
  apiMocks.listServers.mockResolvedValue({ servers: [] });
  apiMocks.systemStatus.mockResolvedValue(null);
  apiMocks.listDrafts.mockResolvedValue({ drafts: [] });
  apiMocks.listModpacks.mockResolvedValue({ modpacks: [] });
});

afterEach(() => {
  cleanup();
  setDisplayPrefs(DISPLAY_DEFAULTS);
  vi.clearAllMocks();
});

describe('Feedback in the top bar', () => {
  const form = 'https://github.com/BrennanWoodbury/factorio-stack-manager/issues/new?template=';
  const openPopup = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Feedback' }));
    return screen.getByRole('dialog', { name: "We'd love your feedback" });
  };
  const addresses = (popup: HTMLElement) => within(popup).getAllByRole('link').map((a) => [a.querySelector('strong')?.textContent, a.getAttribute('href')]);

  test.each([
    ['1.2.3+edge', '&app-version=1.2.3%2Bedge'],
    [undefined, ''],
  ])('opens a popup with a link to each form, with version %s where the form asks for it', async (version, query) => {
    apiMocks.me.mockResolvedValue({ authenticated: true, version });
    render(<App />);
    const popup = await openPopup();
    expect(addresses(popup)).toEqual([
      ['Report a problem', `${form}bug-report.yml${query}`],
      ['Suggest an idea', `${form}feature-request.yml`],
      ['Get help with Unraid', `${form}unraid-support.yml${query}`],
    ]);
    for (const link of within(popup).getAllByRole('link')) {
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noreferrer');
    }
  });

  test('uses the version from a fresh sign-in', async () => {
    apiMocks.me.mockResolvedValue({ authenticated: false });
    apiMocks.login.mockResolvedValue({ ok: true, version: '2.0.1' });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    expect(addresses(await openPopup())[0][1]).toBe(`${form}bug-report.yml&app-version=2.0.1`);
  });

  test.each([['link', /Report a problem/], ['link', /Suggest an idea/], ['link', /Get help with Unraid/], ['button', 'Close']])('the popup closes on the %s %s', async (role, name) => {
    render(<App />);
    fireEvent.click(within(await openPopup()).getByRole(role, { name }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('is an icon with no label that looks like the gear and the bell', async () => {
    render(<App />);
    const button = await screen.findByRole('button', { name: 'Feedback' });
    expect(button.textContent).toBe('');
    expect(button.querySelector('svg')).toBeTruthy();
    expect(button.title).toBe('Feedback: report a problem or suggest an improvement');
    for (const name of ['Feedback', 'FSM Settings', 'Notifications']) {
      expect(screen.getByRole('button', { name }).className).toBe('ghost icon-only');
    }
    const footer = within(screen.getByRole('contentinfo')).getAllByRole('link');
    expect(footer.map((a) => a.textContent)).toEqual(['Website', 'GitHub', 'Releases', 'MIT License']);
    expect(footer[0].getAttribute('href')).toBe('https://factorio-stack-manager.com');
  });

  // The dev container has only the frontend folder, so there are no forms to check there.
  const forms = import.meta.glob<string>('../../.github/ISSUE_TEMPLATE/*.yml', { query: '?raw', import: 'default', eager: true });
  test.skipIf(Object.keys(forms).length === 0)('every form it links to exists, and has a version field if it is given one', async () => {
    apiMocks.me.mockResolvedValue({ authenticated: true, version: '1.2.3' });
    render(<App />);
    for (const [, href] of addresses(await openPopup())) {
      const asked = new URL(href!).searchParams;
      const text = forms[`../../.github/ISSUE_TEMPLATE/${asked.get('template')}`];
      expect(text, `${asked.get('template')} is missing`).toBeTruthy();
      expect(/^ +id: app-version$/m.test(text)).toBe(asked.has('app-version'));
    }
  });
});

describe('The Server Templates counter in the top bar', () => {
  const templates = async () => screen.findByRole('button', { name: 'Server Templates' });

  test.each([
    [1, '1 template has a draft or updates waiting'],
    [2, '2 templates have a draft or updates waiting'],
  ])('shows %i on the button and says why, without changing its name', async (count, why) => {
    apiMocks.systemStatus.mockResolvedValue({ docker: { ok: true }, templatesWaiting: count });
    render(<App />);
    await screen.findByText('Docker');
    const button = await templates();
    expect(button.querySelector('.count-badge')?.textContent).toBe(String(count));
    // The tooltip is also what a screen reader says after the name.
    expect(button.title).toBe(why);
    expect(document.querySelectorAll('.app-header .count-badge')).toHaveLength(1);
    fireEvent.click(button);
    await screen.findByRole('heading', { name: 'Server Templates' });
    expect((await templates()).classList.contains('primary')).toBe(true);
    expect((await templates()).querySelector('.count-badge')).toBeTruthy();
  });

  test('looks the same as the number on the bell', async () => {
    apiMocks.systemStatus.mockResolvedValue({ docker: { ok: true }, templatesWaiting: 1 });
    render(<App />);
    await screen.findByText('Docker');
    await new Promise((r) => setTimeout(r, 5));
    act(() => toastSuccess('Saved'));
    const bell = await screen.findByRole('button', { name: 'Notifications, 1 new' });
    const numbers = [(await templates()), bell].map((b) => b.querySelector('.count-badge')!);
    expect(numbers[0].outerHTML).toBe(numbers[1].outerHTML);
    // Straight inside its button, which is what puts it on the corner.
    expect(numbers.map((n) => n.parentElement?.tagName)).toEqual(['BUTTON', 'BUTTON']);
    act(() => clearHistory());
  });

  test('is not there when nothing is waiting', async () => {
    apiMocks.systemStatus.mockResolvedValue({ docker: { ok: true }, templatesWaiting: 0 });
    render(<App />);
    await screen.findByText('Docker');
    expect((await templates()).textContent).toBe('Server Templates');
    expect((await templates()).title).toBe('');
  });

  test('is not there before the status loads', async () => {
    apiMocks.systemStatus.mockReturnValue(new Promise(() => {}));
    render(<App />);
    expect((await templates()).textContent).toBe('Server Templates');
  });

  test('shares one status request with the Docker chip', async () => {
    window.history.pushState(null, '', '/modpacks');
    apiMocks.systemStatus.mockResolvedValue({ docker: { ok: true }, templatesWaiting: 1 });
    render(<App />);
    await screen.findByText('Docker');
    expect(apiMocks.systemStatus).toHaveBeenCalledTimes(1);
  });
});

describe('App navigation', () => {
  test('each tab switch is a real history entry, so Back steps through in-app pages', async () => {
    render(<App />);

    const settings = await screen.findByRole('button', { name: 'FSM Settings' });
    // A gear, with no text of its own.
    expect(settings.textContent).toBe('');
    expect(window.location.pathname).toBe('/servers');

    fireEvent.click(screen.getByRole('button', { name: 'Global Config' }));
    await screen.findByRole('heading', { name: 'Global Config' });

    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe('/servers'));
  });

  test('Server Templates and Global Config are pages of their own; FSM Settings starts with Defaults', async () => {
    window.history.replaceState(null, '', '/servers');
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Servers' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Server Configuration' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Server Templates' }));
    await screen.findByRole('heading', { name: 'Server Templates' });
    expect(window.location.pathname).toBe('/modpacks');
    const sections = screen.getByRole('navigation', { name: 'Server Template sections' });
    expect(sections.classList.contains('sub-tabs')).toBe(false);
    // World Gen Presets are on each template, not a list of their own.
    expect(within(sections).queryByRole('button', { name: 'World Gen Presets' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Server Templates' }).classList.contains('primary')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Global Config' }));
    await screen.findByRole('heading', { name: 'Global Config' });
    expect(window.location.pathname).toBe('/config');
    expect(screen.getByRole('button', { name: 'Global Config' }).classList.contains('primary')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'FSM Settings' }));
    const tabs = within(await screen.findByRole('navigation', { name: 'FSM Settings sections' }));
    expect(window.location.pathname).toBe('/settings');
    expect(tabs.getByRole('button', { name: 'Defaults', current: 'page' })).toBeTruthy();
    await screen.findByLabelText('Default Server Template');
    fireEvent.click(tabs.getByRole('button', { name: 'Factorio.com account' }));
    await screen.findByRole('heading', { name: 'Factorio.com account Not set' });
    fireEvent.click(tabs.getByRole('button', { name: 'DNS / Cloudflare' }));
    await screen.findByRole('heading', { name: 'DNS / Cloudflare Off' });
    expect(tabs.getByRole('button', { name: 'DNS / Cloudflare', current: 'page' })).toBeTruthy();
  });

  test('the /defaults address opens Defaults in FSM Settings', async () => {
    window.history.replaceState(null, '', '/defaults');
    render(<App />);
    await screen.findByLabelText('Default Server Template');
    expect(window.location.pathname + window.location.hash).toBe('/settings#settings/defaults');
  });

  test("a pack's template shows the planets and sliders its mods define, and saves", async () => {
    apiMocks.updateMapGenTemplate.mockResolvedValue({});
    window.history.replaceState(null, '', '/modpacks/base');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'World Gen Presets' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(await screen.findByDisplayValue('Rich resources')).toBeTruthy();
    expect((await screen.findAllByText('Test moon')).length).toBeGreaterThan(0);
    expect(screen.getByRole('group', { name: 'Moon dust' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Vulcanus' })).toBeNull();
    fireEvent.change(screen.getByDisplayValue('Rich resources'), { target: { value: 'Richer' } });
    fireEvent.click(screen.getByLabelText('Use a specific seed'));
    fireEvent.change(screen.getByLabelText('Map seed'), { target: { value: '42' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save World Gen Preset' }));
    await waitFor(() =>
      expect(apiMocks.updateMapGenTemplate).toHaveBeenCalledWith(
        'rich',
        expect.objectContaining({ name: 'Richer', lockSeed: true, settings: expect.objectContaining({ seed: 42 }) }),
      ),
    );
    await waitFor(() => expect(window.location.pathname).toBe('/modpacks/base'));
  });

  test('a new modpack is created with its name and description', async () => {
    apiMocks.createModpack.mockResolvedValue({ pack: { id: 'base' } });
    window.history.replaceState(null, '', '/modpacks');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'New template' }));
    fireEvent.change(await screen.findByLabelText('Name *'), { target: { value: ' Trains ' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Rail mods' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create draft' }));
    await waitFor(() =>
      expect(apiMocks.createModpack).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Trains', description: 'Rail mods', mods: [] }),
      ),
    );
    await waitFor(() => expect(window.location.pathname).toBe('/modpacks/base'));
  });

  test.each([
    ['#settings/defaults', '/settings', 'FSM Settings'],
    ['#settings/advanced', '/settings', 'FSM Settings'],
    ['#settings/whitelist', '/config', 'Global Config'],
    ['#settings/dns', '/settings', 'FSM Settings'],
    ['#settings/account', '/settings', 'FSM Settings'],
  ])('the old Settings bookmark %s opens %s', async (hash, path, heading) => {
    window.history.replaceState(null, '', `/settings${hash}`);
    render(<App />);
    await screen.findByRole('heading', { name: heading });
    expect(window.location.pathname).toBe(path);
  });

  test('opens a modpack from its tab and returns to the list', async () => {
    apiMocks.listModpacks.mockResolvedValue({ modpacks: [{ id: 'base', name: 'Base pack', modCount: 0 }] });
    window.history.replaceState(null, '', '/settings#settings/modpacks');
    render(<App />);
    fireEvent.click(await screen.findByText('Base pack'));
    await screen.findByRole('heading', { level: 1, name: 'Base pack' });
    expect(window.location.pathname).toBe('/modpacks/base');
    expect(screen.getByRole('button', { name: 'Server Templates' }).classList.contains('primary')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Back to Server Templates/ }));
    await screen.findByRole('heading', { name: 'Server Templates' });
    expect(window.location.pathname).toBe('/modpacks');
  });

  test('the old /presets address opens Server Templates', async () => {
    window.history.replaceState(null, '', '/presets');
    render(<App />);
    await screen.findByRole('heading', { name: 'Server Templates' });
    expect(window.location.pathname).toBe('/modpacks');
  });

  test.each(['/settings#settings/world-generation-templates', '/templates'])(
    'the old address %s opens modpacks and templates',
    async (url) => {
      window.history.replaceState(null, '', url);
      render(<App />);
      await screen.findByRole('heading', { name: 'Server Templates' });
      expect(window.location.pathname).toBe('/modpacks');
    },
  );

  test('a new template has no title until it is saved', async () => {
    window.history.replaceState(null, '', '/modpacks/new');
    render(<App />);
    await screen.findByRole('heading', { name: 'New Server Template' });
    expect(screen.queryAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Factorio Stack Manager']);
  });

  test('a built-in preset in a draft is locked and can be cloned', async () => {
    const before = apiMocks.getMapGenTemplate.getMockImplementation();
    const live = apiMocks.getModpack;
    apiMocks.getModpack = (async () => ({
      pack: { id: 'draft', name: 'Base pack', description: '', baseGame: 'space_age', factorioTag: 'stable', published: false, draftOf: 'base' },
      mods: [], usedBy: [], templates: [],
    })) as never;
    apiMocks.getMapGenTemplate.mockImplementation((async (id: string) => ({
      id, name: id === 'rich' ? 'Rich resources' : 'Mine', description: '', settings: {}, modpackId: 'draft', builtin: id === 'rich',
    })) as never);
    const clone = vi.fn().mockResolvedValue({ id: 'mine', modpackId: 'draft' });
    (apiMocks as Record<string, unknown>).cloneMapGenTemplate = clone;
    window.history.replaceState(null, '', '/modpacks/draft/templates/rich');
    render(<App />);
    await screen.findByText(/Built-in World Gen Preset/);
    expect(screen.getByRole('heading', { level: 1, name: 'Rich resources' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save World Gen Preset' })).toBeNull();
    expect((document.querySelector('#template-name') as HTMLInputElement).matches(':disabled')).toBe(true);
    fireEvent.click(screen.getAllByRole('button', { name: 'Clone' }).pop()!);
    fireEvent.change(screen.getByLabelText('Name of the copy'), { target: { value: 'Mine' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Clone' }).pop()!);
    await waitFor(() => expect(window.location.pathname).toBe('/modpacks/draft/templates/mine'));
    expect(clone).toHaveBeenCalledWith('rich', 'Mine', 'draft');
    await screen.findByRole('button', { name: 'Save World Gen Preset' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Mine' })).toBeTruthy();
    expect((document.querySelector('#template-name') as HTMLInputElement).matches(':disabled')).toBe(false);
    apiMocks.getMapGenTemplate.mockImplementation(before!);
    apiMocks.getModpack = live;
  });

  test('a live preset is view-only and opens the same preset in the draft', async () => {
    const live = apiMocks.getModpack;
    const at = (id: string) => ({
      pack: { id, name: 'Base pack', description: '', baseGame: 'space_age', factorioTag: 'stable', published: id === 'base', draftOf: id === 'base' ? null : 'base' },
      mods: [], usedBy: [],
      templates: [{ id: id === 'base' ? 'rich' : 'rich-draft', name: 'Rich resources', description: '', settings: {}, modpackId: id }],
    });
    apiMocks.getModpack = (async (id: string) => at(id)) as never;
    (apiMocks as Record<string, unknown>).openDraft = async () => at('draft');
    window.history.replaceState(null, '', '/modpacks/base/templates/rich');
    render(<App />);
    expect((await screen.findAllByText('Live: view only')).length).toBeGreaterThan(0);
    await screen.findByRole('group', { name: 'Moon dust' });
    expect(screen.queryByRole('button', { name: 'Save World Gen Preset' })).toBeNull();
    expect((document.querySelector('#template-name') as HTMLInputElement).matches(':disabled')).toBe(true);
    for (const el of document.querySelectorAll('.mapgen-sections input')) expect(el.matches(':disabled')).toBe(true);
    const edit = screen.getAllByRole('button', { name: 'Edit in a draft' }).pop()!;
    fireEvent.click(edit);
    await waitFor(() => expect(window.location.pathname).toBe('/modpacks/draft/templates/rich-draft'));
    await waitFor(() => expect((document.querySelector('#template-name') as HTMLInputElement).matches(':disabled')).toBe(false));
    apiMocks.getModpack = live;
  });
});

describe('Display preferences', () => {
  /** Display preferences that arrive only when `arrive` is called. */
  const late = () => {
    let arrive!: (prefs: Partial<DisplayPrefs>) => void;
    let fail!: () => void;
    apiMocks.displayPrefs.mockReturnValue(new Promise((resolve, reject) => {
      arrive = (prefs) => resolve({ prefs: { ...DISPLAY_DEFAULTS, ...prefs }, languages: { en: 'English' } });
      fail = () => reject(new Error('Not now'));
    }));
    return { arrive: (prefs: Partial<DisplayPrefs> = {}) => arrive(prefs), fail: () => fail() };
  };

  test('the app shows Loading until the display preferences arrive', async () => {
    const prefs = late();
    render(<App />);
    await waitFor(() => expect(apiMocks.displayPrefs).toHaveBeenCalled());
    expect(screen.getByText('Loading…')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Feedback' })).toBeNull();
    await act(async () => prefs.arrive({ clock: '24' }));
    expect(await screen.findByRole('button', { name: 'Feedback' })).toBeTruthy();
  });

  test("the app still opens, in the browser's formats, when the display preferences can't load", async () => {
    const prefs = late();
    render(<App />);
    await waitFor(() => expect(apiMocks.displayPrefs).toHaveBeenCalled());
    await act(async () => prefs.fail());
    expect(await screen.findByRole('button', { name: 'Feedback' })).toBeTruthy();
  });

  test('typing survives the display preferences arriving late', async () => {
    const prefs = late();
    window.history.replaceState(null, '', '/modpacks');
    render(<App />);
    await waitFor(() => expect(apiMocks.displayPrefs).toHaveBeenCalled());
    // Nothing to type into until they are in.
    expect(screen.queryByRole('button', { name: 'New template' })).toBeNull();
    await act(async () => prefs.arrive({ clock: '24', date: 'iso' }));
    fireEvent.click(await screen.findByRole('button', { name: 'New template' }));
    fireEvent.change(await screen.findByLabelText('Name *'), { target: { value: 'Trains' } });
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    expect((screen.getByLabelText('Name *') as HTMLInputElement).value).toBe('Trains');
  });

  test('saving new display preferences draws the app again in them', async () => {
    window.history.replaceState(null, '', '/modpacks');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'New template' }));
    const name = await screen.findByLabelText('Name *');
    fireEvent.change(name, { target: { value: 'Trains' } });
    act(() => setDisplayPrefs({ clock: '24', date: 'iso', relative: false }));
    // A fresh page: the same field, drawn again.
    await waitFor(() => expect(screen.getByLabelText('Name *')).not.toBe(name));
    expect((screen.getByLabelText('Name *') as HTMLInputElement).value).toBe('');
  });

  test('the sign-in screen shows without them, and they load once signed in', async () => {
    apiMocks.me.mockResolvedValue({ authenticated: false });
    apiMocks.login.mockResolvedValue({ ok: true });
    render(<App />);
    const signIn = await screen.findByRole('button', { name: 'Sign in' });
    expect(apiMocks.displayPrefs).not.toHaveBeenCalled();
    fireEvent.click(signIn);
    expect(await screen.findByRole('button', { name: 'Feedback' })).toBeTruthy();
    expect(apiMocks.displayPrefs).toHaveBeenCalledTimes(1);
  });
});
