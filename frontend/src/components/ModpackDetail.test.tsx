import { ModProgress } from './PackDownloads';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ModpackDetail } from './ModpackDetail';

const api = vi.hoisted(() => ({
  getModpack: vi.fn(),
  discardTemplateDraft: vi.fn(),
  resetTemplate: vi.fn(),
  updateModpack: vi.fn(),
  setModpackMods: vi.fn(),
  searchModsFor: vi.fn(),
  modDetails: vi.fn(),
  packDownloads: vi.fn(),
  packDownloadHistory: vi.fn(),
  startPackDownloads: vi.fn(),
  draftTest: vi.fn(async (): Promise<unknown> => ({ test: null })),
  startDraftTest: vi.fn(async (): Promise<unknown> => ({})),
  stopDraftTest: vi.fn(),
  approveDraftTest: vi.fn(async () => {}),
  getFactorioAccount: vi.fn(async () => ({ factorio: { username: 'me', hasToken: true, configured: true } })),
  builtinMods: async () => ({ gameVersion: '2.1.25', mods: [
    { name: 'base', requires: [], vanilla: true, space_age: true },
    { name: 'elevated-rails', requires: [], vanilla: false, space_age: true },
    { name: 'quality', requires: ['recycler'], vanilla: false, space_age: true },
    { name: 'recycler', requires: [], vanilla: false, space_age: true },
    { name: 'space-age', requires: ['elevated-rails', 'recycler'], vanilla: false, space_age: true },
  ] }),
  factorioVersions: async () => ({ versions: ['2.1.26', '2.1.25'] }),
  modUpdates: vi.fn(),
  draftChanges: vi.fn(),
  publishTemplate: vi.fn(),
  openDraft: vi.fn(),
  openModUpdateDraft: vi.fn(),
  setIgnoreModUpdates: vi.fn(),
  resolveModDependencies: vi.fn(),
  templateConfig: vi.fn(),
  setTemplateConfig: vi.fn(),
  uploadTemplateMod: vi.fn(),
  modsFromSave: vi.fn(),
  uploadedModUrl: () => '/file',
  exportModpackUrl: () => '/export',
  exportMapGenTemplateUrl: () => '/export',
  bookmarksCheck: vi.fn(),
  checkBookmarks: vi.fn(),
}));
vi.mock('../api', () => ({ api }));

const nothing = { required: [], optional: [], incompatible: [], satisfied: [], missing: [], truncated: false };
const dep = (name: string, via: string) => ({ name, title: name, summary: '', downloadsCount: 0, via });

const globals = {
  settings: { autosave_interval: 10, auto_pause: true, visibility: { public: false, lan: true } },
  maxPlayers: 0, whitelist: ['gus'], adminlist: [], banlist: [],
};

beforeEach(() => {
  api.templateConfig.mockResolvedValue({ config: {}, globals });
  api.setTemplateConfig.mockResolvedValue({});
  api.getModpack.mockResolvedValue({
    pack: { id: 'p', name: 'Pack', description: '', baseGame: 'vanilla', factorioTag: 'stable' },
    mods: ['alpha', 'beta', 'gamma'].map((name) => ({ name, enabled: true, version: name === 'alpha' ? '1.0.0' : null })),
    usedBy: [],
    templates: [],
  });
  api.draftChanges.mockResolvedValue({ changed: true, suggestedNote: '', warning: null });
  api.updateModpack.mockResolvedValue({});
  api.setModpackMods.mockResolvedValue({});
  api.packDownloads.mockResolvedValue({
    ready: false, working: false, done: 1, total: 2, error: null, revision: 'r',
    mods: [
      { name: 'alpha', state: 'downloaded', version: '1.0.0', size: 1_500_000 },
      { name: 'beta', state: 'failed', version: null, error: 'no account' },
    ],
  });
  api.searchModsFor.mockResolvedValue({
    series: '2.1', hidden: 3, checked: true,
    results: [
      { name: 'rail', title: 'Rail Tools', owner: 'o', summary: '', downloadsCount: 1 },
      { name: 'alpha', title: 'Alpha', owner: 'o', summary: '', downloadsCount: 1 },
    ],
  });
  api.resolveModDependencies.mockImplementation(async (name: string) => ({ ...nothing, name, title: name }));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  api.draftTest.mockImplementation(async () => ({ test: null }));
});

const open = async () => {
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
  await screen.findByDisplayValue('Pack');
};
const modTab = (name: RegExp) => fireEvent.click(within(screen.getByRole('navigation', { name: 'Mod sections' })).getByRole('button', { name }));
const queueRail = async () => {
  modTab(/^Add Mods/);
  fireEvent.change(screen.getByLabelText('Search the mod portal'), { target: { value: 'rail' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Queue Rail Tools' }));
};
const queue = () => within(screen.getByRole('region', { name: 'Queued to add' }));
const topBar = () => within(document.querySelector<HTMLElement>('.save-bar')!);
const save = () => fireEvent.click(topBar().getByRole('button', { name: 'Save draft' }));

test('a queued mod survives a new search, can be sent back, and is not saved early', async () => {
  await open();
  await queueRail();
  await queue().findByText('Rail Tools');
  expect(screen.getByText('In template')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Search the mod portal'), { target: { value: 'x' } });
  expect(queue().getByText('Rail Tools')).toBeTruthy();
  expect(queue().getByText(/Not downloaded yet/)).toBeTruthy();
  expect(topBar().getByRole('button', { name: 'Save draft' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Add Mods (1 unsaved)' })).toBeTruthy();
  fireEvent.click(queue().getByRole('button', { name: /Take Rail Tools/ }));
  expect(queue().queryByText('Rail Tools')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull();
  expect(api.setModpackMods).not.toHaveBeenCalled();
});

test('needed mods join the queue after approval', async () => {
  api.resolveModDependencies.mockResolvedValue({
    ...nothing, name: 'rail', title: 'Rail Tools', required: [dep('corelib', 'rail')],
  });
  await open();
  await queueRail();
  fireEvent.click(await screen.findByRole('button', { name: 'Add 2 mods' }));
  expect(queue().getByText('needed by rail')).toBeTruthy();
});

test('several removals and an add are saved together; undo keeps a mod and its version', async () => {
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Remove all' }));
  fireEvent.click(screen.getByRole('button', { name: 'Undo removing alpha' }));
  await queueRail();
  await queue().findByText('Rail Tools');
  expect(screen.getByRole('status').textContent).toBe('1 to add, 2 to remove');
  save();
  await waitFor(() => expect(api.setModpackMods).toHaveBeenCalledOnce());
  expect(api.setModpackMods).toHaveBeenCalledWith('p', [
    { name: 'alpha', enabled: true, version: '1.0.0' },
    { name: 'rail', enabled: true, version: null },
  ]);
});

test('discard drops every queued change', async () => {
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Remove beta' }));
  fireEvent.click(screen.getByRole('button', { name: 'Undo unsaved changes' }));
  expect(document.querySelector('.is-removed')).toBeNull();
  expect(screen.getByRole('button', { name: 'Mods (3)' })).toBeTruthy();
  expect(screen.getByRole('status').textContent).toBe('');
});

test('removing a mod another needs warns first, and can be saved anyway', async () => {
  api.resolveModDependencies.mockImplementation(async (name: string) => ({
    ...nothing, name, title: name, required: name === 'gamma' ? [dep('beta', 'gamma')] : [],
  }));
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Remove beta' }));
  save();
  await screen.findByText(/needs beta/);
  expect(api.setModpackMods).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Update anyway' }));
  await waitFor(() => expect(api.setModpackMods).toHaveBeenCalledOnce());
});

test('a failed check says so and never blocks saving', async () => {
  api.resolveModDependencies.mockRejectedValue(new Error('offline'));
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Remove beta' }));
  save();
  await screen.findByText(/Couldn't check what these need: alpha, gamma/);
  fireEvent.click(screen.getByRole('button', { name: 'Update anyway' }));
  await waitFor(() => expect(api.setModpackMods).toHaveBeenCalledOnce());
});

test('shows what is downloaded, why a mod failed, and retries', async () => {
  api.startPackDownloads.mockResolvedValue({ ready: false, working: true, done: 1, total: 2, error: null, mods: [], revision: 'r' });
  await open();
  await screen.findByText('1 of 2 downloaded');
  expect(screen.getByText('Downloaded')).toBeTruthy();
  expect(screen.getByText('v1.0.0 · 1.5 MB')).toBeTruthy();
  expect(screen.getByText('Failed: no account')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Retry beta' }));
  await waitFor(() => expect(api.startPackDownloads).toHaveBeenCalledWith('p', false, 'beta'));
});

test('search hides incompatible mods until asked', async () => {
  await open();
  modTab(/^Add Mods/);
  fireEvent.change(screen.getByLabelText('Search the mod portal'), { target: { value: 'rail' } });
  await screen.findByText(/3 that don't work with Factorio 2.1 hidden/);
  expect(api.searchModsFor).toHaveBeenLastCalledWith('rail', 'stable', false);
  fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
  await waitFor(() => expect(api.searchModsFor).toHaveBeenLastCalledWith('rail', 'stable', true));
});

test('opening templates with unsaved mods asks, keeps the queue, and keeps warning', async () => {
  await open();
  await queueRail();
  await queue().findByText('Rail Tools');
  fireEvent.click(screen.getByRole('button', { name: 'World Gen Presets' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Continue without saving' }));
  expect(screen.getByRole('alert').textContent).toMatch(/unsaved changes/);
  expect(screen.getByRole('alert').textContent).toMatch(/Couldn't download: beta/);
  expect(api.setModpackMods).not.toHaveBeenCalled();
  expect(screen.getByRole('status').textContent).toBe('1 to add, 0 to remove');
});

test('save and continue saves first, then opens templates', async () => {
  await open();
  await queueRail();
  await queue().findByText('Rail Tools');
  fireEvent.click(screen.getByRole('button', { name: 'World Gen Presets' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Save draft and continue' }));
  await screen.findByRole('region', { name: 'World Gen Presets' });
  expect(api.setModpackMods).toHaveBeenCalledOnce();
});

test('a download shows its progress and can be canceled', async () => {
  const onCancel = vi.fn();
  render(
    <ModProgress
      status={{ name: 'big', state: 'downloading', version: null, file: false,
        progress: { received: 50_000_000, total: 200_000_000, bytesPerSecond: 2_000_000, stalled: false, attempt: 2 } }}
      onCancel={onCancel}
    />,
  );
  expect(screen.getByText('50 MB of 200 MB · 2 MB/s · 1m 15s left · try 2 of 3')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel big' }));
  expect(onCancel).toHaveBeenCalled();
});

const ready = { ready: true, working: false, done: 1, total: 1, error: null, revision: 'r', mods: [] };
const pack = { id: 'p', name: 'Pack', description: '', baseGame: 'vanilla', factorioTag: 'stable' };

test('a live template is view-only and opens its draft', async () => {
  api.getModpack.mockResolvedValue({ pack: { ...pack, published: true }, mods: [], usedBy: [], templates: [] });
  api.packDownloads.mockResolvedValue(ready);
  api.openDraft.mockResolvedValue({ pack: { id: 'd' } });
  const go = vi.fn();
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} onOpenTemplatePage={go} />);
  await screen.findByRole('button', { name: 'Edit in a draft' });
  expect(screen.queryByRole('button', { name: /^Save draft/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Edit in a draft' }));
  await waitFor(() => expect(go).toHaveBeenCalledWith('d'));
});

test('World Gen Presets always shows, empty when a live template has none of its own', async () => {
  const own = { id: 'm', name: 'Mine', modpackId: 'p', builtin: false };
  const global = { ...own, id: 'g', modpackId: null };
  api.packDownloads.mockResolvedValue(ready);
  const show = async (draftOf: string | null, templates: unknown[]) => {
    api.getModpack.mockResolvedValue({ pack: { ...pack, published: true, draftOf }, mods: [], usedBy: [], templates });
    render(<ModpackDetail tab="mods" id="p" startOnTemplates onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
    await screen.findByText(draftOf ? 'Draft: editing' : 'Live: view only');
    const shown = !!screen.queryByRole('button', { name: 'World Gen Presets' });
    const empty = !!screen.queryByRole('region', { name: 'Custom (0)' });
    cleanup();
    return [shown, empty];
  };
  expect(await show(null, [global])).toEqual([true, true]);
  expect(await show(null, [global, own])).toEqual([true, false]);
  expect(await show('live', [])).toEqual([true, true]);
});

const passed = { test: { state: 'passed', step: '', startedAt: '', finishedAt: '', factorioVersion: '2.1.25', log: '', current: true, problems: [] } };

test('publish shows its servers, and waits for mods, a passed test and a note', async () => {
  api.getModpack.mockImplementation(async (id: string) => ({
    pack: id === 'p' ? { ...pack, draftOf: 'live', published: false } : { ...pack, id: 'live', published: true },
    mods: [], templates: [], usedBy: id === 'p' ? [] : [{ id: 's', name: 'My Server', mounted: true }],
  }));
  const go = vi.fn();
  const view = render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} onOpenTemplatePage={go} />);
  await screen.findByText('Waiting for mods to download: 1 of 2 ready.');
  expect(screen.getByText('Publishing affects: My Server')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Test mods' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
  view.unmount();

  api.packDownloads.mockResolvedValue(ready);
  api.publishTemplate.mockResolvedValue({ id: 'live', servers: [] });
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} onOpenTemplatePage={go} />);
  await screen.findByText('Test the mods before publishing.');
  expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
  cleanup();
  api.draftTest.mockImplementation(async () => ({ test: { ...passed.test, current: false } }));
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} onOpenTemplatePage={go} />);
  await screen.findByText('The draft changed after the last test.');
  expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
  cleanup();
  api.draftTest.mockImplementation(async () => passed);
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} onOpenTemplatePage={go} />);
  await screen.findByText('Write a note about what changed, then publish.');
  fireEvent.change(await screen.findByLabelText('Publish note'), { target: { value: 'Trains' } });
  const publish = screen.getByRole('button', { name: 'Publish' }) as HTMLButtonElement;
  await waitFor(() => expect(publish.disabled).toBe(false));
  fireEvent.click(publish);
  await waitFor(() => expect(api.publishTemplate).toHaveBeenCalledWith('p', 'Trains'));
  await waitFor(() => expect(go).toHaveBeenCalledWith('live'));
});

test('picked mod updates become unsaved changes', async () => {
  api.modUpdates.mockResolvedValue({ updates: [{ name: 'alpha', from: '1.0.0', to: '1.1.0' }, { name: 'gamma', from: '1.0.0', to: '2.0.0' }], unchecked: ['beta'], notDownloaded: [] });
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Check for mod updates' }));
  fireEvent.click(await screen.findByLabelText(/gamma 1.0.0/));
  expect(screen.getByText("Couldn't check: beta")).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Update 1 mod' }));
  expect(api.setModpackMods).not.toHaveBeenCalled();
  save();
  await waitFor(() => expect(api.setModpackMods).toHaveBeenCalled());
  expect(api.setModpackMods.mock.calls[0][1]).toContainEqual({ name: 'alpha', enabled: true, version: '1.1.0' });
  expect(api.setModpackMods.mock.calls[0][1]).toContainEqual({ name: 'gamma', enabled: true, version: null });
});

test('the note is filled in for updates, and why publishing failed stays on screen', async () => {
  api.draftChanges.mockResolvedValue({ changed: true, suggestedNote: 'foo 1 → 2', warning: null });
  api.draftTest.mockImplementation(async () => passed);
  api.getModpack.mockResolvedValue({ pack: { ...pack, published: false }, mods: [], usedBy: [], templates: [] });
  api.packDownloads.mockResolvedValue(ready);
  api.publishTemplate.mockRejectedValue(new Error('The mod X caused an error'));
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
  const publish = (await screen.findByRole('button', { name: 'Publish' })) as HTMLButtonElement;
  await waitFor(() => expect(publish.disabled).toBe(false));
  fireEvent.click(publish);
  expect((await screen.findByRole('alert')).textContent).toBe('The mod X caused an error');
  expect(api.publishTemplate).toHaveBeenCalledWith('p', 'foo 1 → 2');
});

test('problems from the mod test show in the draft', async () => {
  api.getModpack.mockResolvedValue({ pack: { ...pack, published: false }, mods: [], usedBy: [], templates: [] });
  api.packDownloads.mockResolvedValue(ready);
  api.draftTest.mockImplementation(async () => ({
    test: {
      state: 'failed', step: '', startedAt: '', finishedAt: '', factorioVersion: '2.1.25', log: 'full log', current: true,
      problems: [{ mod: 'Bad Mod', text: 'broke', serious: true }, { mod: null, text: 'a small thing', serious: false }],
    },
  }));
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
  const panel = within(await screen.findByRole('region', { name: 'Mod test' }));
  expect(await panel.findByText('The test failed.')).toBeTruthy();
  expect(panel.getByText('Bad Mod:').closest('li')!.textContent).toBe('Bad Mod: broke');
  expect(panel.getByText('1 warning')).toBeTruthy();
  const start = panel.getByRole('button', { name: 'Test again' }) as HTMLButtonElement;
  await waitFor(() => expect(start.disabled).toBe(false));
  fireEvent.click(start);
  expect(start.classList.contains('primary')).toBe(true);
  await waitFor(() => expect(api.startDraftTest).toHaveBeenCalledWith('p'));
});

test('a draft whose mods are as live needs no test, and says why', async () => {
  for (const builtin of [false, true]) {
    api.getModpack.mockResolvedValue({ pack: { ...pack, published: true, draftOf: 'live', builtin }, mods: [], usedBy: [], templates: [] });
    api.packDownloads.mockResolvedValue(ready);
    api.draftChanges.mockResolvedValue({ changed: true, suggestedNote: '', warning: null, needsTest: false });
    api.draftTest.mockResolvedValue({ test: null });
    render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
    expect(await screen.findByText('No test needed')).toBeTruthy();
    expect(screen.getByText(builtin ? /built-in template's mods and Factorio version never change/ : /Only World Gen Presets or config differ from the live version/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Test mods' })).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Publish note' }), { target: { value: 'more players' } });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Publish' }) as HTMLButtonElement).disabled).toBe(false));
    cleanup();
  }
});

test('editing a template without a Factorio.com account warns at the top, with a button to add one', async () => {
  const none = { factorio: { username: '', hasToken: false, configured: false } };
  api.packDownloads.mockResolvedValue(ready);
  const page = async (over: object, id?: string) => {
    cleanup();
    api.getFactorioAccount.mockResolvedValue(none);
    api.getModpack.mockResolvedValue({ pack: { ...pack, ...over }, mods: [], usedBy: [], templates: [] });
    render(<ModpackDetail tab="mods" id={id} onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
    if (id) await screen.findByRole('heading', { level: 1 });
    await act(async () => {});
    return screen.queryByText(/can't download mods until you add/);
  };
  try {
    expect(await page({ published: false }, 'p')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Set up account' })).toBeTruthy();
    expect(await page({}), 'a new template').toBeTruthy();
    expect(await page({ published: true }, 'p'), 'not being edited').toBeNull();
    expect(await page({ published: true, draftOf: 'live', builtin: true }, 'p'), 'a built-in has no mods to download').toBeNull();
  } finally {
    api.getFactorioAccount.mockResolvedValue({ factorio: { username: 'me', hasToken: true, configured: true } });
  }
});

test('a draft is discarded from the top bar', async () => {
  api.getModpack.mockResolvedValue({ pack: { ...pack, published: true, draftOf: 'live' }, mods: [], usedBy: [], templates: [] });
  api.packDownloads.mockResolvedValue(ready);
  api.discardTemplateDraft.mockResolvedValue({});
  const go = vi.fn();
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} onOpenTemplatePage={go} />);
  const discard = await screen.findByRole('button', { name: 'Discard draft' });
  expect(discard.closest('.save-bar')).toBeTruthy();
  expect(discard.classList.contains('danger')).toBe(true);
  expect(within(screen.getByRole('region', { name: 'Draft' })).queryByRole('button', { name: 'Discard draft' })).toBeNull();
  fireEvent.click(discard);
  fireEvent.click(screen.getAllByRole('button', { name: 'Discard draft' }).pop()!);
  await waitFor(() => expect(api.discardTemplateDraft).toHaveBeenCalledWith('live'));
  expect(go).toHaveBeenCalledWith('live');
});

test('a built-in template has Reset instead of Delete, only once it has changes', async () => {
  const builtinPack = { ...pack, published: true, builtin: true, templateCount: 0, draftId: null };
  api.getModpack.mockResolvedValue({ pack: builtinPack, mods: [], usedBy: [{ id: 's', name: 'Srv', mounted: true }], templates: [] });
  api.packDownloads.mockResolvedValue(ready);
  const page = () => render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
  page();
  await screen.findByText('Built-in template');
  expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Mods' })).toBeTruthy();
  expect(screen.queryByRole('navigation', { name: 'Mod sections' })).toBeNull();
  expect(screen.getByText(/The official mods this built-in template uses/)).toBeTruthy();
  await waitFor(() => expect((screen.getByRole('button', { name: 'Reset' }) as HTMLButtonElement).disabled).toBe(true));
  cleanup();
  api.getModpack.mockResolvedValue({ pack: { ...builtinPack, templateCount: 2, hasConfig: true }, mods: [], usedBy: [{ id: 's', name: 'Srv', mounted: true }], templates: [] });
  api.resetTemplate.mockResolvedValue({});
  page();
  const reset = await screen.findByRole('button', { name: 'Reset' }) as HTMLButtonElement;
  await waitFor(() => expect(reset.disabled).toBe(false));
  fireEvent.click(reset);
  expect(await screen.findByText('Its 2 World Gen Presets are deleted. Its config goes back to the global defaults. Srv gets the change at the next start.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Reset template' }));
  await waitFor(() => expect(api.resetTemplate).toHaveBeenCalledWith('p'));
});

test('a live template says once, at the top, how to change it; its tabs don\'t repeat it', async () => {
  api.getModpack.mockResolvedValue({ pack: { ...pack, published: true }, mods: [], usedBy: [], templates: [] });
  api.packDownloads.mockResolvedValue(ready);
  api.openDraft.mockResolvedValue({ pack: { id: 'd' } });
  const go = vi.fn();
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} onOpenTemplatePage={go} />);
  await screen.findByRole('button', { name: 'Edit in a draft' });
  fireEvent.click(screen.getByRole('button', { name: 'Config' }));
  await screen.findByRole('button', { name: 'Config', current: 'page' });
  expect(screen.queryByText(/To change these, edit the template in a draft/)).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Edit in a draft' })).toHaveLength(1);
  expect(await screen.findByRole('region', { name: 'Players' })).toBeTruthy();
  expect(within(screen.getByRole('region', { name: 'Restarts' })).getByText('Auto-restart for new template versions')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Edit in a draft' }));
  await waitFor(() => expect(go).toHaveBeenCalledWith('d'));
});

test('a passed mod test leads to publishing, with testing again as the quiet button', async () => {
  api.getModpack.mockResolvedValue({ pack: { ...pack, published: false }, mods: [], usedBy: [], templates: [] });
  api.packDownloads.mockResolvedValue(ready);
  api.draftTest.mockResolvedValue(passed);
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
  const panel = within(await screen.findByRole('region', { name: 'Mod test' }));
  const again = await panel.findByRole('button', { name: 'Test again' });
  expect(again.classList.contains('primary')).toBe(false);
  expect(panel.queryByRole('button', { name: 'Test mods' })).toBeNull();
});

const details = (name: string) => ({
  name, title: `The ${name}`, owner: 'someone', summary: 'Short text', description: '# Long\n**words** ![x](y)', downloadsCount: 1200,
  thumbnail: null, homepage: 'https://example.com', source: null, portal: 'https://mods.factorio.com/mod/x', series: '2.1',
  newest: { version: '3.0.0', releasedAt: null }, dependenciesFor: '1.0.0', dependencies: [{ name: 'flib', kind: 'required', constraint: '>= 1' }],
});

test('several mods can be opened at once, in every list', async () => {
  api.modDetails.mockImplementation(async (name: string) => details(name));
  await open();
  await screen.findByText('v1.0.0 · 1.5 MB');
  fireEvent.click(screen.getByRole('button', { name: 'Remove gamma' }));
  await queueRail();
  await queue().findByText('Rail Tools');
  const region = (name: string) => within(screen.getByRole('region', { name }));
  for (const name of ['Search results', 'Queued to add', 'In this template']) {
    modTab(name.startsWith('In') ? /^Mods \(/ : /^Add Mods/);
    fireEvent.click(region(name).getAllByRole('button', { name: /^Show details for/ })[0]);
    await region(name).findByText('flib >= 1');
  }
  expect(screen.getAllByText('flib >= 1')).toHaveLength(3);
  expect(api.modDetails).toHaveBeenCalledWith('alpha', 'stable', '1.0.0');
  const first = region('In this template');
  fireEvent.click(first.getByRole('button', { name: 'Show full description' }));
  expect(document.querySelector('.mod-description')!.textContent).toBe('Long\nwords');
});

test('a removed mod is crossed out where it is, and can be put back', async () => {
  await open();
  const rows = () => [...screen.getByRole('region', { name: 'In this template' }).querySelectorAll('[data-mod]')]
    .map((e) => `${e.classList.contains('is-removed') ? '-' : ''}${e.getAttribute('data-mod')}`);
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  click('Remove beta');
  expect(rows()).toEqual(['alpha', '-beta', 'gamma']);
  expect(screen.queryByLabelText('beta enabled')).toBeNull();
  click('Undo removing beta');
  expect(rows()).toEqual(['alpha', 'beta', 'gamma']);
  click('Remove all');
  expect(rows()).toEqual(['-alpha', '-beta', '-gamma']);
  expect((screen.getByRole('button', { name: 'Remove all' }) as HTMLButtonElement).disabled).toBe(true);
  click('Undo all');
  expect(rows()).toEqual(['alpha', 'beta', 'gamma']);
  expect(screen.queryByRole('button', { name: 'Undo all' })).toBeNull();
});

test('with a filter, only the mods it shows are removed, and the button says how many', async () => {
  await open();
  const filter = screen.getByLabelText('Filter mods in this template');
  fireEvent.change(filter, { target: { value: 'et' } });
  expect(screen.queryByRole('button', { name: 'Remove all' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Remove this one' }));
  fireEvent.change(filter, { target: { value: '' } });
  expect([...document.querySelectorAll('.is-removed')].map((e) => e.getAttribute('data-mod'))).toEqual(['beta']);
  fireEvent.change(filter, { target: { value: 'a' } });
  expect(screen.getByRole('button', { name: 'Remove these 2' })).toBeTruthy();
});

test('the add tab opens first while the template has no mods', async () => {
  await open();
  expect(screen.getByRole('region', { name: 'In this template' })).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Search results' })).toBeNull();
  cleanup();
  api.getModpack.mockResolvedValue({ pack: { id: 'p', name: 'Pack', description: '', baseGame: 'vanilla', factorioTag: 'stable' }, mods: [], usedBy: [], templates: [] });
  await open();
  expect(screen.getByRole('region', { name: 'Search results' })).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'In this template' })).toBeNull();
});

test('missing mods open the add tab and can be queued from the message', async () => {
  api.draftTest.mockImplementation(async () => ({
    test: { ...passed.test, state: 'failed', startedAt: 'now', problems: ['one', 'two'].map((m) => ({ mod: 'alpha', text: `Missing required dependency ${m}.`, serious: true, missing: m })) },
  }));
  await open();
  expect(await screen.findByRole('region', { name: 'Queued to add' })).toBeTruthy();
  modTab(/^Mods \(/);
  fireEvent.click(screen.getByRole('button', { name: 'Queue one, needed by alpha' }));
  expect(await queue().findByText('one')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'one is queued' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Queue two, needed by alpha' }));
  expect(await queue().findByText('two')).toBeTruthy();
  expect(queue().getByText('one')).toBeTruthy();
});

test('a template can be published once its test server has run a while', async () => {
  api.getModpack.mockResolvedValue({ pack: { ...pack, published: false }, mods: [], usedBy: [], templates: [] });
  api.packDownloads.mockResolvedValue(ready);
  api.draftChanges.mockResolvedValue({ changed: true, suggestedNote: 'Trains', warning: null });
  api.publishTemplate.mockResolvedValue({ id: 'p', servers: [] });
  let isReady = false;
  api.draftTest.mockImplementation(async () => ({ test: { ...passed.test, state: 'running', ready: isReady } }));
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
  const good = (await screen.findByRole('button', { name: 'Publish' })) as HTMLButtonElement;
  expect(good.disabled).toBe(true);
  isReady = true;
  await waitFor(() => expect(good.disabled).toBe(false), { timeout: 3000 });
  fireEvent.click(good);
  await waitFor(() => expect(api.publishTemplate).toHaveBeenCalledWith('p', 'Trains'));
  expect(api.approveDraftTest.mock.invocationCallOrder[0]).toBeLessThan(api.publishTemplate.mock.invocationCallOrder[0]);
});

const openBuiltin = async (baseGame: string, mods: unknown[] = []) => {
  api.getModpack.mockResolvedValue({ pack: { id: 'p', name: 'Pack', description: '', baseGame, factorioTag: 'stable' }, mods, usedBy: [], templates: [] });
  await open();
  modTab(/^Built-in Mods/);
  return (name: string) => screen.findByRole('checkbox', { name: `${name} enabled` }) as Promise<HTMLInputElement>;
};

test('Quality can be turned off in Space Age, and nothing is greyed out', async () => {
  const box = await openBuiltin('space_age', [{ name: 'alpha', enabled: true, version: '1.0.0' }]);
  for (const name of ['Space Age', 'Elevated Rails', 'Recycler']) expect((await box(name)).disabled).toBe(false);
  expect(screen.queryByRole('checkbox', { name: 'Base enabled' })).toBeNull();
  expect(screen.getByText('Needed by Quality, Space Age')).toBeTruthy();
  fireEvent.click(await box('Quality'));
  expect(screen.getByRole('button', { name: /^Built-in Mods \(\d+, 1 unsaved\)$/ })).toBeTruthy();
  fireEvent.click(await box('Quality'));
  expect(screen.getByRole('status').textContent).toBe('');
  fireEvent.click(await box('Quality'));
  save();
  await waitFor(() => expect(api.setModpackMods).toHaveBeenCalledWith('p', [
    { name: 'alpha', enabled: true, version: '1.0.0' },
    { name: 'quality', enabled: false, version: null },
  ]));
});

test('Space Age is a switch like the others, and only it and what it needs change', async () => {
  const box = await openBuiltin('vanilla');
  expect(screen.queryByLabelText('Base game')).toBeNull();
  expect((await box('Space Age')).checked).toBe(false);
  fireEvent.click(await box('Space Age'));
  for (const name of ['Space Age', 'Elevated Rails', 'Recycler']) expect((await box(name)).checked).toBe(true);
  expect((await box('Quality')).checked).toBe(false);
  expect(screen.getByRole('button', { name: /^Built-in Mods \(\d+, 3 unsaved\)$/ })).toBeTruthy();
  save();
  await waitFor(() => expect(api.setModpackMods).toHaveBeenCalledWith('p', [{ name: 'quality', enabled: false, version: null }]));
  expect(api.updateModpack).toHaveBeenCalledWith('p', expect.objectContaining({ baseGame: 'space_age' }));
  await screen.findByRole('button', { name: /^Built-in Mods \(/ });
});

test('turning Space Age off leaves the others on, and turning it back on undoes it', async () => {
  const box = await openBuiltin('space_age');
  fireEvent.click(await box('Space Age'));
  for (const name of ['Quality', 'Elevated Rails', 'Recycler']) expect((await box(name)).checked).toBe(true);
  expect((await box('Elevated Rails')).disabled).toBe(false);
  expect(screen.getByRole('button', { name: /^Built-in Mods \(\d+, 1 unsaved\)$/ })).toBeTruthy();
  fireEvent.click(await box('Space Age'));
  expect(screen.getByRole('button', { name: /^Built-in Mods \(\d+\)$/ })).toBeTruthy();
  expect(screen.getByRole('status').textContent).toBe('');
});

test('built-in mods are not listed with the downloaded ones', async () => {
  await openBuiltin('space_age', [{ name: 'alpha', enabled: true, version: '1.0.0' }, { name: 'quality', enabled: false, version: null }]);
  modTab(/^Mods \(/);
  expect(document.querySelectorAll('[aria-label="In this template"] [data-mod]')).toHaveLength(1);
});

test('turning off a mod asks, then turns off everything that needs it', async () => {
  api.packDownloads.mockResolvedValue({
    ...ready, mods: [
      { name: 'alpha', state: 'downloaded', version: '1.0.0', needs: ['quality'] },
      { name: 'beta', state: 'downloaded', version: '1.0.0', needs: ['alpha'] },
      { name: 'gamma', state: 'downloaded', version: '1.0.0', needs: [] },
    ],
  });
  const mod = (name: string) => ({ name, enabled: true, version: '1.0.0' });
  const box = await openBuiltin('space_age', [mod('alpha'), mod('beta'), mod('gamma')]);
  await screen.findByText(/Needed by alpha/);
  fireEvent.click(await box('Recycler'));
  expect(screen.getByText(/will be turned off too: alpha, beta, Quality, Space Age\./)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect((await box('Recycler')).checked).toBe(true);
  fireEvent.click(await box('Recycler'));
  fireEvent.click(screen.getByRole('button', { name: 'Turn off 5 mods' }));
  for (const name of ['Recycler', 'Quality', 'Space Age']) expect((await box(name)).checked).toBe(false);
  expect((await box('Elevated Rails')).checked).toBe(true);
  modTab(/^Mods \(/);
  expect((await box('alpha')).checked).toBe(false);
  expect((await box('beta')).checked).toBe(false);
  expect((await box('gamma')).checked).toBe(true);
  expect(screen.getByRole('button', { name: /^Mods \(\d+, 2 unsaved\)$/ })).toBeTruthy();
});

test('turning off a current mod asks about the current mods that need it', async () => {
  api.packDownloads.mockResolvedValue({
    ...ready, mods: [
      { name: 'alpha', state: 'downloaded', version: '1.0.0', needs: [] },
      { name: 'beta', state: 'downloaded', version: '2.0.0', needs: ['alpha'] },
    ],
  });
  await open();
  await screen.findByText('v2.0.0');
  fireEvent.click(screen.getByRole('checkbox', { name: 'alpha enabled' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Turn off 2 mods' }));
  for (const [name, on] of [['alpha', false], ['beta', false], ['gamma', true]] as const) {
    expect((screen.getByRole('checkbox', { name: `${name} enabled` }) as HTMLInputElement).checked).toBe(on);
  }
});

test('updating the draft shows its downloads above the mods and opens Current Mods', async () => {
  api.packDownloads.mockResolvedValue(ready);
  await open();
  expect(screen.queryByRole('region', { name: 'Downloads' })).toBeNull();
  await queueRail();
  await queue().findByText('Rail Tools');
  api.packDownloads.mockResolvedValue({
    ...ready, ready: false, working: true, done: 1, total: 3,
    mods: [{ name: 'alpha', state: 'downloaded', version: '1.0.0' }, { name: 'late', state: 'waiting', version: null }, { name: 'rail', state: 'downloading', version: null }],
  });
  save();
  const panel = within(await screen.findByRole('region', { name: 'Downloads' }));
  expect([...document.querySelectorAll('[aria-label="Downloads"] [data-mod]')].map((e) => e.getAttribute('data-mod'))).toEqual(['rail', 'late']);
  expect(panel.getByText('1 of 3 mods ready')).toBeTruthy();
  expect(screen.getByRole('region', { name: 'In this template' })).toBeTruthy();
});

test('download history opens from the button and closes', async () => {
  api.packDownloadHistory.mockResolvedValue({
    history: [{ mod: 'alpha', version: '1.0.0', startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:00:05Z', bytes: 5000, attempts: 1, result: 'done', error: null }],
  });
  await open();
  expect(api.packDownloadHistory).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Download history' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Download history' }));
  expect(await dialog.findByText('alpha 1.0.0')).toBeTruthy();
  fireEvent.click(dialog.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Download history' }));
  await screen.findByRole('dialog');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
});

test.each([
  [null, 'Create draft'],
  ['d', 'Add to the draft'],
])('a live template offers to put found updates in a draft (open draft: %s)', async (draftId, label) => {
  const go = vi.fn();
  const mods = ['alpha', 'gamma'].map((name) => ({ name, enabled: true, version: '1.0.0' }));
  api.getModpack.mockResolvedValue({ pack: { ...pack, published: true, draftId }, mods, usedBy: [], templates: [] });
  // The open draft already has the newer gamma.
  api.openDraft.mockResolvedValue({ pack: { id: 'd' }, mods: draftId ? [mods[0], { ...mods[1], version: '2.0.0' }] : mods });
  const alpha = { name: 'alpha', from: '1.0.0', to: '1.1.0' };
  const both = [alpha, { name: 'gamma', from: '1.0.0', to: '2.0.0' }];
  api.modUpdates.mockImplementation(async (id: string) => ({ updates: id === 'd' && draftId ? [alpha] : both, unchecked: [], notDownloaded: [] }));
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} onOpenTemplatePage={go} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Check for mod updates' }));
  expect(await screen.findByText('2 mod updates found')).toBeTruthy();
  expect(api.openDraft).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
  expect(screen.queryByText('2 mod updates found')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Check for mod updates' }));
  fireEvent.click(await screen.findByRole('button', { name: label }));
  await waitFor(() => expect(go).toHaveBeenCalledWith('d'));
  expect(api.setModpackMods).toHaveBeenCalledWith('d', [
    { name: 'alpha', enabled: true, version: '1.1.0' }, { name: 'gamma', enabled: true, version: '2.0.0' },
  ]);
});

test('the publish note can be written before the mod test, which comes before publishing', async () => {
  api.getModpack.mockResolvedValue({ pack: { ...pack, published: false }, mods: [], usedBy: [], templates: [] });
  await open();
  const panel = within(screen.getByRole('region', { name: 'Mod test' }));
  expect(panel.getByRole('textbox', { name: 'Publish note' })).toBeTruthy();
  expect(panel.getByRole('button', { name: 'Test mods' })).toBeTruthy();
  expect(panel.queryByRole('button', { name: 'Publish' })).toBeNull();
});

test('a draft with no changes has nothing to save, so its test is kept', async () => {
  await open();
  const saves = () => screen.queryAllByRole('button', { name: 'Save draft' });
  expect(saves()).toHaveLength(0);
  fireEvent.click(screen.getByRole('checkbox', { name: 'gamma enabled' }));
  expect(saves(), 'in the top bar and the publishing section').toHaveLength(2);
  fireEvent.click(screen.getByRole('checkbox', { name: 'gamma enabled' }));
  expect(saves()).toHaveLength(0);
});

test('the publishing section has one main button: Save draft, then Publish, never both on one double click', async () => {
  const at = (description: string) => ({ pack: { ...pack, published: false, description }, mods: [], usedBy: [], templates: [] });
  api.getModpack.mockResolvedValue(at(''));
  api.packDownloads.mockResolvedValue(ready);
  api.draftChanges.mockResolvedValue({ changed: true, suggestedNote: 'First version', warning: null, needsTest: false });
  await open();
  const section = within(await screen.findByRole('region', { name: 'Mod test' }));
  const main = () => document.querySelector<HTMLButtonElement>('.draft-bar .test-main')!;
  await waitFor(() => expect([main().textContent, main().disabled]).toEqual(['Publish', false]), { timeout: 3000 });
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'new' } });
  expect(main().textContent).toBe('Save draft');
  expect(section.getByText('Save the draft first.')).toBeTruthy();
  expect(section.queryByRole('button', { name: 'Publish' })).toBeNull();
  api.getModpack.mockResolvedValue(at('new'));
  fireEvent.click(main());
  await waitFor(() => expect(main().textContent).toBe('Publish'));
  expect(main().disabled, 'not right away').toBe(true);
  await waitFor(() => expect(main().disabled).toBe(false), { timeout: 3000 });
});

const pick = (label: string, ...names: string[]) =>
  fireEvent.change(screen.getByLabelText(label), { target: { files: names.map((n) => new File(['x'], n)) } });

test('custom mods are uploaded one by one, and a refused one says why', async () => {
  api.uploadTemplateMod.mockImplementation(async (_id: string, f: File) => {
    if (f.name === 'bad.zip') throw new Error('alpha is already in this template.');
  });
  await open();
  modTab(/^Custom Mods/);
  expect(screen.getByText(/Only for mods that aren.t published/)).toBeTruthy();
  pick('Mod files', 'good.zip', 'bad.zip');
  expect((await screen.findByRole('alert')).textContent).toBe('bad.zip: alpha is already in this template.');
  expect(api.uploadTemplateMod).toHaveBeenCalledTimes(2);
});

test('a custom mod blocks the store mod of the same name, is never looked up, and offers what it needs', async () => {
  api.getModpack.mockResolvedValue({
    pack, mods: [{ name: 'rail', enabled: true, version: null, uploaded: true }], usedBy: [], templates: [],
  });
  api.packDownloads.mockResolvedValue({
    ready: true, working: false, done: 1, total: 1, error: null, revision: 'r',
    mods: [{ name: 'rail', state: 'downloaded', version: '0.1.0', needs: ['corelib', 'quality'] }],
  });
  await open();
  modTab(/^Custom Mods/);
  const tab = within(screen.getByRole('region', { name: 'Custom mods' }));
  expect(await tab.findByRole('button', { name: 'Add corelib' })).toBeTruthy();
  expect(tab.queryByRole('button', { name: 'Add quality' })).toBeNull();
  modTab(/^Add Mods/);
  fireEvent.change(screen.getByLabelText('Search the mod portal'), { target: { value: 'rail' } });
  expect(await screen.findByText(/You uploaded a mod with this name/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Queue Rail Tools' })).toBeNull();
  expect(api.modDetails).not.toHaveBeenCalledWith('rail', expect.anything(), expect.anything());
});

test('a custom mod without its file offers Replace file instead of Download', async () => {
  api.getModpack.mockResolvedValue({
    pack, mods: [
      { name: 'rail', enabled: true, version: null, uploaded: true },
      { name: 'lost', enabled: false, version: null, uploaded: true },
    ], usedBy: [], templates: [],
  });
  api.packDownloads.mockResolvedValue({
    ready: true, working: false, done: 1, total: 1, error: null, revision: 'r',
    mods: [
      { name: 'rail', state: 'downloaded', version: '0.1.0', file: true },
      { name: 'lost', state: 'disabled', version: null, file: false },
    ],
  });
  await open();
  modTab(/^Custom Mods/);
  const tab = within(screen.getByRole('region', { name: 'Custom mods' }));
  expect(await tab.findByRole('button', { name: 'Download rail' })).toBeTruthy();
  expect(tab.queryByRole('button', { name: 'Download lost' })).toBeNull();
  expect(tab.getByText('File missing. Upload it with Replace file.')).toBeTruthy();
  expect(tab.getByRole('button', { name: 'Replace the file of lost' })).toBeTruthy();
});

test('mods from a save join the queue, and the ones that cannot are flagged', async () => {
  api.modsFromSave.mockResolvedValue({
    gameVersion: '2.1.20', series: '2.1', found: [{ name: 'alpha', title: 'Alpha' }, { name: 'rail', title: 'Rail Tools' }],
    missing: ['private-mod'], incompatible: ['old-mod'], unchecked: [], builtin: ['quality'],
  });
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Remove alpha' }));
  pick('Save file', 'save.zip');
  await screen.findByText('Mods in this save');
  expect(screen.getByText(/Not in the mod portal, so not added: private-mod/)).toBeTruthy();
  expect(screen.getByText(/No version for Factorio 2.1, so not added: old-mod/)).toBeTruthy();
  expect(screen.getByText(/Turn these on in Built-in Mods: Quality/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Add 2 mods' }));
  expect(queue().getByText('Rail Tools')).toBeTruthy();
  expect(document.querySelector('.is-removed')).toBeNull();
});

const configTab = () => fireEvent.click(within(screen.getByRole('navigation', { name: 'Template sections' })).getByRole('button', { name: 'Config' }));

test('config shows the global default until it is set, saves only itself, and can go back', async () => {
  await open();
  configTab();
  const interval = (await screen.findByLabelText('Autosave interval (min, 0=off)')) as HTMLInputElement;
  expect(interval.value).toBe('10');
  expect(screen.getByText(/Added to the global list: gus/)).toBeTruthy();
  fireEvent.change(interval, { target: { value: '3' } });
  expect(screen.getByRole('button', { name: 'Revert Autosave interval (min, 0=off)' }).textContent).toBe('Revert to global (10)');
  fireEvent.click(screen.getByRole('button', { name: 'Revert Autosave interval (min, 0=off)' }));
  expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull();
  fireEvent.change(interval, { target: { value: '3' } });
  fireEvent.change(screen.getByLabelText('Max players (0 = unlimited)'), { target: { value: '8' } });
  save();
  await waitFor(() => expect(api.setTemplateConfig).toHaveBeenCalledWith('p', { maxPlayers: 8, settings: { autosave_interval: 3 } }));
  // Saving the rest would clear the mod test.
  expect(api.updateModpack).not.toHaveBeenCalled();
  expect(api.setModpackMods).not.toHaveBeenCalled();
});

test('a config number the game would refuse keeps the draft from being saved', async () => {
  await open();
  configTab();
  fireEvent.change(await screen.findByLabelText('Autosave interval (min, 0=off)'), { target: { value: '-1' } });
  expect(screen.getByRole('alert').textContent).toBe('Autosave interval (min, 0=off) must be 0 or more.');
  for (const button of screen.getAllByRole('button', { name: 'Save draft' }) as HTMLButtonElement[]) expect(button.disabled).toBe(true);
});

test('a live template shows its config but does not change it', async () => {
  api.getModpack.mockResolvedValue({ pack: { ...pack, published: true }, mods: [], usedBy: [], templates: [] });
  api.templateConfig.mockResolvedValue({ config: { maxPlayers: 8, whitelist: ['ann'] }, globals });
  await open();
  configTab();
  const max = (await screen.findByLabelText('Max players (0 = unlimited)')) as HTMLInputElement;
  expect([max.value, max.disabled]).toEqual(['8', true]);
  expect(screen.queryByRole('button', { name: /^Revert/ })).toBeNull();
  expect(screen.getByDisplayValue('ann')).toBeTruthy();
});

const liveWithUpdates = (draftId: string | null) => ({
  pack: {
    id: 'p', name: 'Pack', description: '', baseGame: 'vanilla', factorioTag: 'stable', published: true, draftId,
    modUpdates: { checkedAt: 'now', updates: [{ name: 'alpha', from: '1.0.0', to: '1.1.0' }] },
  },
  mods: [{ name: 'alpha', enabled: true, version: '1.0.0' }],
  usedBy: [],
  templates: [],
});

test('a live template flags mod updates and makes a draft with them', async () => {
  api.getModpack.mockResolvedValue(liveWithUpdates(null));
  api.openModUpdateDraft.mockResolvedValue({ pack: { id: 'd' } });
  const go = vi.fn();
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} onOpenTemplatePage={go} />);
  const flag = within(await screen.findByRole('region', { name: 'Mod updates' }));
  expect(flag.getByText(/alpha 1\.0\.0 → 1\.1\.0/)).toBeTruthy();
  fireEvent.click(flag.getByRole('button', { name: 'Make an update draft' }));
  await waitFor(() => expect(go).toHaveBeenCalledWith('d'));
  expect(api.openModUpdateDraft).toHaveBeenCalledWith('p', false);
  expect(screen.getByText(/Stops newer mod releases from being flagged/)).toBeTruthy();
});

test('with a draft open that has every update, the flag only offers to open it', async () => {
  api.getModpack.mockResolvedValue(liveWithUpdates('d'));
  api.openModUpdateDraft.mockClear();
  const go = vi.fn();
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} onOpenTemplatePage={go} />);
  const flag = within(await screen.findByRole('region', { name: 'Mod updates' }));
  expect(flag.getByText(/The open draft has these changes/)).toBeTruthy();
  expect(flag.getAllByRole('button').map((b) => b.textContent)).toEqual(['Open the draft']);
  fireEvent.click(flag.getByRole('button', { name: 'Open the draft' }));
  expect(go).toHaveBeenCalledWith('d');
  expect(api.openModUpdateDraft).not.toHaveBeenCalled();
});

test('changed bookmarks use the same flag, which says what the open draft lacks and adds it on a click', async () => {
  const d = liveWithUpdates('d');
  const changed = { ...d.pack, modUpdates: null, builtin: true, followsBookmarks: true, bookmarkChanges: { checkedAt: 'now', added: ['belts', 'lib'], removed: ['old'] }, draftLacks: ['lib'] };
  api.getModpack.mockResolvedValue({ ...d, pack: changed });
  api.bookmarksCheck.mockResolvedValue({ check: null });
  api.openModUpdateDraft.mockResolvedValue({ pack: { id: 'd' } });
  const go = vi.fn();
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} onOpenTemplatePage={go} />);
  const flag = within(await screen.findByRole('region', { name: 'Mod updates' }));
  expect(flag.getByText('Your bookmarks changed')).toBeTruthy();
  expect(flag.getByText('To add: belts, lib')).toBeTruthy();
  expect(flag.getByText('To remove: old')).toBeTruthy();
  expect(flag.queryByText(/mod updates? available/)).toBeNull();
  expect(flag.getByText("The open draft doesn't have the changes for: lib")).toBeTruthy();
  expect(flag.getByRole('button', { name: 'Open the draft' })).toBeTruthy();
  fireEvent.click(flag.getByRole('button', { name: 'Add to the draft' }));
  await waitFor(() => expect(api.openModUpdateDraft).toHaveBeenCalledWith('p', true));
  await waitFor(() => expect(go).toHaveBeenCalledWith('d'));
});

test('Allow automated updates is saved with a draft, and greyed out while mod updates are ignored', async () => {
  api.getModpack.mockResolvedValue({ pack: { ...pack, published: false, draftOf: 'live' }, mods: [], usedBy: [], templates: [] });
  api.packDownloads.mockResolvedValue(ready);
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
  const box = (await screen.findByLabelText('Allow automated updates')) as HTMLInputElement;
  expect(box.checked).toBe(false);
  expect(screen.getByText(/The check shows that the mods load, not that they suit your world\. .*new Factorio versions follow/)).toBeTruthy();
  fireEvent.click(box);
  fireEvent.click(screen.getByLabelText('Ignore mod updates'));
  expect(box.disabled).toBe(true);
  fireEvent.click(screen.getByLabelText('Ignore mod updates'));
  save();
  await waitFor(() => expect(api.updateModpack).toHaveBeenCalledWith('p', { automatedUpdates: true }));
});

test('the flag says when FSM is testing the updates itself, and why it did not publish them', async () => {
  const d = liveWithUpdates('d');
  api.getModpack.mockResolvedValue({ ...d, pack: { ...d.pack, automatedUpdates: true, autoUpdate: { state: 'testing' }, draftLacks: ['alpha'] } });
  const { unmount } = render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
  let flag = within(await screen.findByRole('region', { name: 'Mod updates' }));
  expect(flag.getByText(/FSM is testing these now/)).toBeTruthy();
  expect(flag.getAllByRole('button').map((b) => b.textContent)).toEqual(['Open the draft']);
  unmount();
  const live = liveWithUpdates(null);
  api.getModpack.mockResolvedValue({ ...live, pack: { ...live.pack, automatedUpdates: true, autoUpdate: { state: 'failed', reason: 'alpha needs beta', retries: false } } });
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
  flag = within(await screen.findByRole('region', { name: 'Mod updates' }));
  expect(flag.getByText(/didn't publish them/)).toBeTruthy();
  expect(flag.getByText('alpha needs beta')).toBeTruthy();
  expect(flag.getByRole('button', { name: 'Make an update draft' })).toBeTruthy();
});

test('Ignore mod updates is part of the template: locked while live, saved with a draft', async () => {
  api.getModpack.mockResolvedValue({ pack: { ...pack, published: true }, mods: [], usedBy: [], templates: [] });
  api.packDownloads.mockResolvedValue(ready);
  const { unmount } = render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
  expect((await screen.findByLabelText('Ignore mod updates')).matches(':disabled')).toBe(true);
  unmount();
  api.getModpack.mockResolvedValue({ pack: { ...pack, published: false, draftOf: 'live' }, mods: [], usedBy: [], templates: [] });
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
  const box = (await screen.findByLabelText('Ignore mod updates')) as HTMLInputElement;
  expect(box.matches(':disabled')).toBe(false);
  fireEvent.click(box);
  save();
  await waitFor(() => expect(api.updateModpack).toHaveBeenCalledWith('p', { ignoreModUpdates: true }));
});

test('the Bookmarked Mods template lists its mods, says where they come from, and checks the bookmarks on request', async () => {
  const bookmarksPack = { ...pack, published: true, builtin: true, followsBookmarks: true, templateCount: 0, draftId: null };
  api.getModpack.mockResolvedValue({ pack: bookmarksPack, mods: [{ name: 'rail', enabled: true, version: '1.0.0' }], usedBy: [], templates: [] });
  api.packDownloads.mockResolvedValue(ready);
  api.bookmarksCheck.mockResolvedValue({ check: { checkedAt: '2026-12-05T07:00:00Z', bookmarks: 1, skipped: [{ name: 'gone', reason: 'not on the mod portal' }], unchecked: ['slow'], error: null, changes: null } });
  api.checkBookmarks.mockResolvedValue({ check: { checkedAt: '2026-12-05T08:00:00Z', bookmarks: 2, skipped: [], unchecked: [], error: null, changes: { added: ['belts'], removed: [] } } });
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
  const panel = within(await screen.findByRole('region', { name: 'Bookmarked mods' }));
  expect(await panel.findByText(/1 bookmarked mod\./)).toBeTruthy();
  expect(panel.getByText('Left out: gone (not on the mod portal)')).toBeTruthy();
  expect(panel.getByText(/didn.t answer for slow, so nothing was removed/)).toBeTruthy();
  expect(screen.queryByText('Built-in template')).toBeNull();
  expect(screen.getAllByText('rail').length).toBeGreaterThan(0);
  api.getModpack.mockClear();
  fireEvent.click(panel.getByRole('button', { name: 'Check bookmarks now' }));
  await waitFor(() => expect(api.checkBookmarks).toHaveBeenCalledWith('p'));
  await waitFor(() => expect(api.getModpack).toHaveBeenCalled());
});

test('with Ignore mod updates on, the Bookmarked Mods template says its check is paused', async () => {
  const bookmarksPack = { ...pack, published: true, builtin: true, followsBookmarks: true, ignoreModUpdates: true, templateCount: 0, draftId: null };
  api.getModpack.mockResolvedValue({ pack: bookmarksPack, mods: [], usedBy: [], templates: [] });
  api.packDownloads.mockResolvedValue(ready);
  api.bookmarksCheck.mockResolvedValue({ check: null });
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
  const panel = within(await screen.findByRole('region', { name: 'Bookmarked mods' }));
  expect(panel.getByText(/Paused: Ignore mod updates is on/)).toBeTruthy();
  expect((panel.getByRole('button', { name: 'Check bookmarks now' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/stops your bookmarks being checked/)).toBeTruthy();
});

test('the open tab can come from the page address, and a tab it lacks opens General', async () => {
  const onTab = vi.fn();
  const view = render(<ModpackDetail id="p" tab="config" onTab={onTab} onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
  const tabs = within(await screen.findByRole('navigation', { name: 'Template sections' }));
  expect(tabs.getByRole('button', { name: 'Config', current: 'page' })).toBeTruthy();
  fireEvent.click(tabs.getByRole('button', { name: 'History' }));
  expect(onTab).toHaveBeenCalledWith('history');
  view.unmount();

  render(<ModpackDetail id="p" tab="nonsense" onTab={onTab} onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
  const again = within(await screen.findByRole('navigation', { name: 'Template sections' }));
  expect(again.getByRole('button', { name: 'General', current: 'page' })).toBeTruthy();
  expect(screen.getByRole('textbox', { name: 'Name *' })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Mods' })).toBeNull();
});

test('Retry downloads sits left of Check for mod updates, only when something failed or was interrupted', async () => {
  const page = async (state: string, over: object = {}) => {
    cleanup();
    api.packDownloads.mockResolvedValue({ ...ready, ready: false, done: 0, mods: [{ name: 'beta', state, version: null }], ...over });
    render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
    await screen.findByRole('button', { name: 'Check for mod updates' });
    await act(async () => {});
    return screen.queryByRole('button', { name: 'Retry downloads' });
  };
  expect(await page('downloaded', { ready: true })).toBeNull();
  expect(await page('downloading', { working: true })).toBeNull();
  expect(await page('canceled'), 'it has its own Download button').toBeNull();
  expect(await page('missing')).toBeTruthy();
  const retry = (await page('failed'))!;
  expect(retry.classList.contains('primary')).toBe(true);
  expect(retry.nextElementSibling).toBe(screen.getByRole('button', { name: 'Check for mod updates' }));
  api.startPackDownloads.mockResolvedValue(ready);
  fireEvent.click(retry);
  await waitFor(() => expect(api.startPackDownloads).toHaveBeenCalledWith('p', false, undefined));
});

test('the draft section shows the Factorio version, as it is picked on General', async () => {
  api.packDownloads.mockResolvedValue(ready);
  render(<ModpackDetail id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
  const draft = within(await screen.findByRole('region', { name: 'Draft' }));
  expect(draft.getByText('Stable (automatic updates)')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: /^Experimental/ }));
  expect(draft.getByText('Experimental (automatic updates)')).toBeTruthy();
});

const presets = [
  { id: 'b-default', name: 'Default', description: '', modpackId: null, builtin: true, settings: { seed: null } },
  { id: 'b-death', name: 'Death world', description: '', modpackId: null, builtin: true, settings: { seed: null } },
];

test('making a preset the default keeps unsaved edits and queued mods', async () => {
  api.getModpack.mockResolvedValue({ pack: { ...pack, draftOf: 'live' }, mods: [], usedBy: [], templates: presets });
  api.updateModpack.mockResolvedValue({ pack: { ...pack, draftOf: 'live', defaultPresetId: 'b-death' } });
  render(<ModpackDetail tab="mods" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={() => {}} />);
  await screen.findByDisplayValue('Pack');
  await queueRail();
  await queue().findByText('Rail Tools');
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Biters everywhere' } });
  fireEvent.click(screen.getByRole('button', { name: 'World Gen Presets' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Continue without saving' }));
  await screen.findByRole('region', { name: 'World Gen Presets' });
  const loads = api.getModpack.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: 'Make default' }));
  await waitFor(() => expect(screen.getByText('Death world').parentElement!.textContent).toMatch(/Default for new servers/));
  expect(api.updateModpack).toHaveBeenCalledWith('p', { defaultPresetId: 'b-death' });
  expect(api.getModpack.mock.calls.length).toBe(loads);
  expect((screen.getByLabelText('Description') as HTMLTextAreaElement).value).toBe('Biters everywhere');
  expect(screen.getByRole('status').textContent).toBe('1 to add, 0 to remove');
  expect(topBar().getByRole('button', { name: 'Save draft' })).toBeTruthy();
});

test('viewing a built-in preset opens it over the template, so its unsaved edits are there on Back', async () => {
  api.getModpack.mockResolvedValue({ pack: { ...pack, draftOf: 'live' }, mods: [], usedBy: [], templates: presets });
  const openTemplate = vi.fn();
  const openPreset = vi.fn();
  render(<ModpackDetail tab="templates" id="p" onBack={() => {}} onCreated={() => {}} onOpenTemplate={openTemplate} onOpenPreset={openPreset} />);
  await screen.findByRole('region', { name: 'World Gen Presets' });
  fireEvent.click(screen.getAllByRole('button', { name: 'View' })[1]);
  expect(openTemplate).toHaveBeenCalledWith('b-death');
  expect(openPreset).not.toHaveBeenCalled();
});
