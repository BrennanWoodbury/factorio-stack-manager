import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CreateServerForm } from './CreateServerForm';

const apiMocks = vi.hoisted(() => ({
  getDraft: vi.fn(),
  updateDraft: vi.fn(),
  finalizeDraft: vi.fn(),
  discardDraft: vi.fn(),
  createDraft: vi.fn(),
  mapGenDefaults: vi.fn(),
  factorioImageInfo: vi.fn(),
  setDraftTemplate: vi.fn(),
  newServerTest: vi.fn(),
  startNewServerTest: vi.fn(),
  approveNewServerTest: vi.fn(),
  stopNewServerTest: vi.fn(),
  uploadDraftSave: vi.fn(),
  packWorldGen: vi.fn(),
  getGlobalDefaults: vi.fn(),
  listMapGenTemplates: vi.fn(),
  getMapGenTemplate: vi.fn(),
  listModpacks: vi.fn(),
  previewMap: vi.fn(),
  importDraft: vi.fn(),
  exchangeFromSave: vi.fn(),
  importExchangeString: vi.fn(),
  packDownloads: vi.fn(),
  getServer: vi.fn(),
  deleteModpack: vi.fn(),
  getModpack: vi.fn(),
  builtinMods: vi.fn(),
}));
vi.mock('../api', () => ({ api: apiMocks }));
vi.mock('./ServerConfigTab', () => ({ ServerConfigTab: () => <div>server settings</div> }));
vi.mock('./ServerWorld', () => ({
  ServerWorld: ({ value, onChange }: { value: object; onChange: (v: object) => void }) => (
    <button onClick={() => onChange({ water: 9 })}>world {JSON.stringify(value)}</button>
  ),
}));

const toasts = vi.hoisted(() => ({ toastError: vi.fn(), toastSuccess: vi.fn() }));
// The real run(), reporting to the mocked toasts.
vi.mock('../ui', () => ({
  ...toasts,
  run: async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); if (ok) toasts.toastSuccess(ok); return true; } catch (e) { toasts.toastError((e as Error).message); return false; }
  },
}));

const draftState = {
  source: 'generate' as 'generate' | 'save' | 'import',
  flow: 'quick' as 'quick' | 'custom' | 'import',
  step: undefined as string | undefined,
  name: 'Factory One',
  subdomain: 'factory1',
  templateId: 't1',
};

beforeEach(() => {
  current = null;
  apiMocks.getDraft.mockResolvedValue({ state: draftState });
  apiMocks.updateDraft.mockResolvedValue({});
  apiMocks.finalizeDraft.mockResolvedValue({ server: { id: 'srv1', name: 'Factory One' } });
  apiMocks.factorioImageInfo.mockResolvedValue({ known: false });
  apiMocks.listModpacks.mockResolvedValue({ modpacks: [
    { id: 't1', name: 'Pack', baseGame: 'vanilla', modCount: 2, published: true, description: '' },
    { id: 't2', name: 'Other', baseGame: 'space_age', modCount: 0, published: true, description: '' },
    { id: 't4', name: 'Base', baseGame: 'space_age', modCount: 0, published: true, description: '', builtin: true },
    { id: 't3', name: 'Unfinished', baseGame: 'vanilla', modCount: 0, published: false, description: '' },
  ] });
  apiMocks.getGlobalDefaults.mockResolvedValue({ defaults: { modpackId: null } });
  apiMocks.getServer.mockResolvedValue({ server: { id: 'd1', updatedAt: '' } });
  apiMocks.setDraftTemplate.mockResolvedValue({ missing: [], state: {} });
  apiMocks.newServerTest.mockImplementation(async () => ({ test: current }));
  apiMocks.packWorldGen.mockResolvedValue({ planets: [] });
  apiMocks.getModpack.mockResolvedValue({ mods: [] });
  apiMocks.mapGenDefaults.mockResolvedValue({ settings: { water: 0 } });
  apiMocks.listMapGenTemplates.mockResolvedValue({ templates: [
    { id: 'p1', name: 'Default', modpackId: null, builtin: true }, { id: 'p2', name: 'Island', modpackId: 't1' },
    { id: 'p3', name: 'Island', modpackId: 't2' }, { id: 'p4', name: 'Island', modpackId: 'elsewhere' },
    { id: 'p5', name: 'Rich', modpackId: null, builtin: true },
  ] });
  apiMocks.getMapGenTemplate.mockImplementation(async (id: string) => ({ settings: { preset: id }, mapSettings: null }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function renderWizard(overrides: Partial<typeof draftState> & Record<string, unknown> = {}) {
  apiMocks.getDraft.mockResolvedValue({ state: { ...draftState, ...overrides } });
  const onCreated = vi.fn();
  render(
    <CreateServerForm
      onClose={vi.fn()}
      onCreated={onCreated}
      dnsEnabled={false}
      baseDomain={null}
      draftId="d1"
    />,
  );
  return { onCreated };
}

/** The test as the manager reports it. */
let current: object | null = null;
const testIs = (state: string, more = {}) =>
  (current = { state, step: 'Loading', ready: false, problems: [], log: 'the log', current: true, factorioVersion: '2.1.25', ...more });

describe('CreateServerForm: testing', () => {
  test('uses the template test: what is on screen is saved, tested, and called good', async () => {
    apiMocks.startNewServerTest.mockImplementation(async () => void testIs('running', { ready: true, wait: 0 }));
    apiMocks.approveNewServerTest.mockImplementation(async () => void testIs('passed'));
    const { onCreated } = renderWizard();
    const start = (await screen.findByRole('button', { name: 'Test server' })) as HTMLButtonElement;
    await waitFor(() => expect(start.disabled).toBe(false));
    expect((screen.getByRole('button', { name: 'Create server' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(start);
    await waitFor(() => expect(apiMocks.startNewServerTest).toHaveBeenCalledWith('d1'));
    expect(apiMocks.updateDraft.mock.invocationCallOrder.slice(-1)[0]).toBeLessThan(apiMocks.startNewServerTest.mock.invocationCallOrder[0]);
    expect(await screen.findByText('the log')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Looks good' }));
    expect(await screen.findByText('Passed')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create without testing' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create server' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('srv1'));
  });

  test('a result from before a change does not count', async () => {
    testIs('passed', { current: false });
    renderWizard();
    expect(await screen.findByText(/Something changed after this test/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Create server' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Create without testing' })).toBeTruthy();
  });

  test('a failed test shows what went wrong', async () => {
    testIs('failed', { problems: [{ mod: 'foo', text: 'it broke', serious: true, missing: 'bar' }] });
    renderWizard();
    expect(await screen.findByText(/it broke/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /bar/ })).toBeNull();
  });

  test('a half-filled draft can be tested but not created', async () => {
    renderWizard({ name: '', subdomain: '' });
    const start = (await screen.findByRole('button', { name: 'Test server' })) as HTMLButtonElement;
    await waitFor(() => expect(start.disabled).toBe(false));
    expect((screen.getByRole('button', { name: 'Create without testing' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Add a name before creating this server.')).toBeTruthy();
  });

  test('a name is enough: the subdomain is optional and hidden while DNS is off', async () => {
    renderWizard({ subdomain: '' });
    const create = (await screen.findByRole('button', { name: 'Create without testing' })) as HTMLButtonElement;
    await waitFor(() => expect(create.disabled).toBe(false));
    expect(screen.queryByLabelText(/Subdomain/)).toBeNull();
  });
});

describe('CreateServerForm: Server Template', () => {
  test('a server can be created without testing', async () => {
    const { onCreated } = renderWizard();
    const create = (await screen.findByRole('button', { name: 'Create without testing' })) as HTMLButtonElement;
    await waitFor(() => expect(create.disabled).toBe(false));
    fireEvent.click(create);
    await waitFor(() => expect(apiMocks.finalizeDraft).toHaveBeenCalledWith('d1', false));
    expect(onCreated).toHaveBeenCalledWith('srv1');
  });

  test('nothing can be tested or created until a published template is chosen', async () => {
    renderWizard({ templateId: '' });
    const select = (await screen.findByLabelText('Server Template *')) as HTMLSelectElement;
    await waitFor(() => expect(select.disabled).toBe(false));
    expect([...select.options].map((o) => o.textContent)).toEqual(['Choose a Server Template…', 'Base', 'Other', 'Pack']);
    expect([...select.querySelectorAll('optgroup')].map((g) => [g.label, [...g.children].map((o) => o.textContent)]))
      .toEqual([['Built-in', ['Base']], ['Custom', ['Other', 'Pack']]]);
    const start = screen.getByRole('button', { name: 'Test server' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    fireEvent.change(select, { target: { value: 't2' } });
    await waitFor(() => expect(start.disabled).toBe(false));
    expect(apiMocks.setDraftTemplate).toHaveBeenCalledWith('d1', 't2');
  });

  test('a new server starts on the default template', async () => {
    apiMocks.getGlobalDefaults.mockResolvedValue({ defaults: { modpackId: 't1' } });
    renderWizard({ templateId: '' });
    await waitFor(() => expect(apiMocks.setDraftTemplate).toHaveBeenCalledWith('d1', 't1'));
  });

  test('a template that cannot be used is not kept', async () => {
    apiMocks.setDraftTemplate.mockRejectedValue(new Error('mods are missing'));
    renderWizard({ templateId: '' });
    const select = (await screen.findByLabelText('Server Template *')) as HTMLSelectElement;
    await waitFor(() => expect(select.disabled).toBe(false));
    fireEvent.change(select, { target: { value: 't2' } });
    await waitFor(() => expect(toasts.toastError).toHaveBeenCalledWith('mods are missing'));
    expect(select.value).toBe('');
  });

  test('From a save, under Map string, pulls its map exchange string into the box and decodes it; the save isn\'t the world', async () => {
    apiMocks.exchangeFromSave.mockResolvedValue({ exchangeString: '>>>abc<<<' });
    apiMocks.importExchangeString.mockResolvedValue({ mapGen: { seed: 42 }, mapSettings: {} });
    renderWizard({ flow: 'custom', step: 'world' });
    await screen.findByRole('button', { name: 'Map string' });
    expect(screen.queryByRole('button', { name: 'From a save' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Map string' }));
    expect(screen.getByRole('heading', { name: 'From a save' })).toBeTruthy();
    expect(screen.getByText(/The save itself isn't used/)).toBeTruthy();
    expect(screen.getByText(/To use the save and its mods, start a\s+new draft with the Bring a save option/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Save file (.zip)'), { target: { files: [new File(['x'], 'old.zip')] } });
    await waitFor(() => expect(apiMocks.importExchangeString).toHaveBeenCalledWith('d1', '>>>abc<<<'));
    expect(apiMocks.updateDraft).toHaveBeenCalledWith('d1', { source: 'import' });
    expect(apiMocks.uploadDraftSave).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Map exchange string') as HTMLTextAreaElement).value).toBe('>>>abc<<<');
    expect(await screen.findByText('world {"seed":42}')).toBeTruthy();
  });

  test('From a save can start a Bring a save server instead, keeping this one', async () => {
    apiMocks.createDraft.mockResolvedValue({ draft: { id: 'd2' } });
    const onOpenDraft = vi.fn();
    apiMocks.getDraft.mockResolvedValue({ state: { ...draftState, flow: 'custom', step: 'world' } });
    render(<CreateServerForm onClose={vi.fn()} onCreated={vi.fn()} dnsEnabled={false} baseDomain={null} draftId="d1" onOpenDraft={onOpenDraft} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Map string' }));
    fireEvent.click(screen.getByRole('button', { name: 'Bring a save instead' }));
    await waitFor(() => expect(onOpenDraft).toHaveBeenCalledWith('d2'));
    expect(apiMocks.createDraft).toHaveBeenCalledWith({ source: 'save' });
    expect(apiMocks.updateDraft).toHaveBeenCalledWith('d2', { flow: 'import' });
    expect(apiMocks.discardDraft).not.toHaveBeenCalled();
  });

  test('a draft that had a save as its world opens on Map string, where a save is read', async () => {
    renderWizard({ flow: 'custom', step: 'world', source: 'save', saveStaged: true, saveFileName: 'world' });
    const tab = await screen.findByRole('button', { name: 'Map string' });
    expect(tab.getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('heading', { name: 'From a save' })).toBeTruthy();
  });

  test('the template step lists the chosen template\'s mods with their versions', async () => {
    apiMocks.getModpack.mockResolvedValue({ pack: { baseGame: 'space_age' }, mods: [
      { name: 'base', enabled: true, version: null },
      { name: 'Krastorio2', enabled: true, version: '1.3.24' },
      { name: 'off-mod', enabled: false, version: '1.0.0' },
      { name: 'even-distribution', enabled: true, version: null },
      { name: 'quality', enabled: false, version: null },
    ] });
    apiMocks.builtinMods.mockResolvedValue({ gameVersion: '2.1.25', mods: [
      { name: 'base', requires: [], vanilla: true, space_age: true },
      { name: 'space-age', requires: [], vanilla: false, space_age: true },
      { name: 'quality', requires: [], vanilla: false, space_age: true },
    ] });
    renderWizard({ flow: 'custom', step: 'template' });
    const list = within(await screen.findByRole('region', { name: 'Mods in Pack' }));
    expect(await list.findByText('Krastorio2')).toBeTruthy();
    expect(list.getByText(/v1\.3\.24/)).toBeTruthy();
    expect(list.getByText('even-distribution')).toBeTruthy();
    expect(list.queryByText('base')).toBeNull();
    expect(list.queryByText('off-mod')).toBeNull();
    expect(apiMocks.getModpack).toHaveBeenCalledWith('t1');
    // The game's own mods, on or off, under their own tab.
    expect(list.getByRole('button', { name: 'Mods (2)', current: 'page' })).toBeTruthy();
    fireEvent.click(list.getByRole('button', { name: 'Built-in Mods (1)' }));
    const builtin = list.getByRole('list', { name: 'Built-in mods in Pack' }).textContent ?? '';
    expect(builtin).toMatch(/Space Age.*On/);
    expect(builtin).toMatch(/Quality.*Off/);
  });

  test('a custom server warms its template\'s preview container as soon as one is chosen', async () => {
    renderWizard({ flow: 'custom', step: 'template' });
    await waitFor(() => expect(apiMocks.packWorldGen).toHaveBeenCalledWith('t1'));
  });

  test('Back returns to the ways to start when the page offers it', async () => {
    apiMocks.getDraft.mockResolvedValue({ state: { ...draftState, flow: 'custom', step: 'world' } });
    const onBack = vi.fn();
    const onClose = vi.fn();
    render(<CreateServerForm onClose={onClose} onBack={onBack} onCreated={vi.fn()} dnsEnabled={false} baseDomain={null} draftId="d1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Back to the start' }));
    expect(onBack).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  test.each([
    ['its template\'s own default preset', 'p2', 'p2'],
    ['a built-in default preset', 'p5', 'p5'],
    ['the built-in Default, not another template\'s preset', 'p3', 'p1'],
    ['the built-in Default when no default is set', null, 'p1'],
  ])('the world starts with %s', async (_what, defaultPresetId, expected) => {
    apiMocks.getModpack.mockResolvedValue({ pack: { defaultPresetId }, mods: [] });
    renderWizard({ flow: 'custom', step: 'world' });
    expect(await screen.findByText(`world {"preset":"${expected}"}`)).toBeTruthy();
  });

  test('another template brings its own preset, but never replaces a changed world', async () => {
    apiMocks.getModpack.mockImplementation(async (id: string) => ({ pack: { defaultPresetId: id === 't2' ? 'p3' : null }, mods: [] }));
    renderWizard({ flow: 'custom', step: 'template' });
    const step = (name: string) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`^\\d ${name}$`) }));
    fireEvent.click(await screen.findByRole('radio', { name: /^Other/ }));
    await waitFor(() => expect(apiMocks.setDraftTemplate).toHaveBeenLastCalledWith('d1', 't2'));
    step('World');
    fireEvent.click(await screen.findByText('world {"preset":"p3"}'));
    await screen.findByText('world {"water":9}');
    step('Template');
    fireEvent.click(await screen.findByRole('radio', { name: /^Pack/ }));
    await waitFor(() => expect(apiMocks.setDraftTemplate).toHaveBeenLastCalledWith('d1', 't1'));
    step('World');
    expect(await screen.findByText('world {"water":9}')).toBeTruthy();
  });
});

describe('CreateServerForm: steps', () => {
  test('a custom server goes Template, World, Details and settings, Test and create', async () => {
    renderWizard({ flow: 'custom', name: '' });
    const next = async () => {
      const b = (await screen.findByRole('button', { name: 'Next' })) as HTMLButtonElement;
      await waitFor(() => expect(b.disabled).toBe(false));
      fireEvent.click(b);
    };
    expect(await screen.findByRole('heading', { name: 'Template' })).toBeTruthy();
    expect(within(screen.getByRole('complementary', { name: 'Summary' })).getByText('Pack')).toBeTruthy();
    await next();
    expect(await screen.findByRole('heading', { name: 'World' })).toBeTruthy();
    await next();
    expect(await screen.findByText('server settings')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Mine' } });
    await next();
    expect(await screen.findByRole('button', { name: 'Test server' })).toBeTruthy();
    expect(apiMocks.updateDraft).toHaveBeenCalledWith('d1', { step: 'create' });
  });

  test('an import makes the template from the save and says which mods could not be found', async () => {
    apiMocks.importDraft.mockResolvedValue({ templateId: 'new' });
    apiMocks.packDownloads.mockResolvedValue({ mods: [{ name: 'flib', state: 'downloaded', version: '0.16.3' }] });
    renderWizard({
      flow: 'import', step: 'review', source: 'save', templateId: '', saveStaged: true, saveFileName: 'My Base.zip',
      saveGameVersion: '2.1.20', saveMods: [{ name: 'base', version: '2.1.20' }, { name: 'flib', version: '0.16.3' }, { name: 'gone', version: '1.0.0' }],
    });
    expect(await screen.findByText('Factorio 2.1.20')).toBeTruthy();
    expect((screen.getByLabelText('Name of the new template *') as HTMLInputElement).value).toBe('My Base');
    apiMocks.getDraft.mockResolvedValue({ state: { ...draftState, flow: 'import', source: 'save', templateId: 'new', importTemplateId: 'new', importDone: true, importMissing: ['gone'] } });
    fireEvent.click(screen.getByRole('button', { name: 'Make the template and get its mods' }));
    await waitFor(() => expect(apiMocks.importDraft).toHaveBeenCalledWith('d1', 'My Base'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/1 mod couldn't be found on the mod portal: gone/);
    expect(screen.getByText(/v0\.16\.3/)).toBeTruthy();
    expect(screen.getByText('Downloaded')).toBeTruthy();
    const next = screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement;
    await waitFor(() => expect(next.disabled).toBe(false));
  });

  test('discarding an import deletes the template made from its save', async () => {
    const onClose = vi.fn();
    apiMocks.getDraft.mockResolvedValue({ state: { ...draftState, flow: 'import', step: 'mods', source: 'save', importTemplateId: 'new', importDone: true } });
    apiMocks.packDownloads.mockResolvedValue({ mods: [] });
    apiMocks.discardDraft.mockResolvedValue({});
    apiMocks.deleteModpack.mockResolvedValue({});
    render(<CreateServerForm onClose={onClose} onCreated={vi.fn()} dnsEnabled={false} baseDomain={null} draftId="d1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(screen.getByText(/template made from its save is deleted too/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Discard' }).pop()!);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(apiMocks.discardDraft).toHaveBeenCalledWith('d1');
    expect(apiMocks.deleteModpack).toHaveBeenCalledWith('new');
  });
});
