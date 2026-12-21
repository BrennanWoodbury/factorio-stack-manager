import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CreateServerForm } from './CreateServerForm';

const apiMocks = vi.hoisted(() => ({
  getDraft: vi.fn(),
  updateDraft: vi.fn(),
  finalizeDraft: vi.fn(),
  discardDraft: vi.fn(),
  createDraft: vi.fn(),
  mapGenDefaults: vi.fn(),
  factorioImageInfo: vi.fn(),
  downloadFactorioImage: vi.fn(),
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
  getFactorioAccount: vi.fn(),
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
  apiMocks.factorioImageInfo.mockResolvedValue({ known: true });
  apiMocks.downloadFactorioImage.mockResolvedValue({ image: 'factorio' });
  apiMocks.listModpacks.mockResolvedValue({ modpacks: [
    { id: 't1', name: 'Pack', baseGame: 'vanilla', modCount: 2, published: true, description: '' },
    { id: 't2', name: 'Other', baseGame: 'space_age', modCount: 0, published: true, description: '' },
    { id: 't4', name: 'Base', baseGame: 'space_age', modCount: 0, published: true, description: '', builtin: true },
    { id: 't3', name: 'Unfinished', baseGame: 'vanilla', modCount: 0, published: false, description: '' },
  ] });
  apiMocks.getGlobalDefaults.mockResolvedValue({ defaults: { modpackId: null } });
  apiMocks.getServer.mockResolvedValue({ server: { id: 'd1', updatedAt: '' } });
  apiMocks.setDraftTemplate.mockResolvedValue({ missing: [], state: {} });
  apiMocks.getFactorioAccount.mockResolvedValue({ factorio: { username: 'me', hasToken: true, configured: true } });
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
  vi.useRealTimers();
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
  test('what is on screen is saved and tested, and one click then creates it', async () => {
    apiMocks.startNewServerTest.mockImplementation(async () => void testIs('running', { ready: true, wait: 0 }));
    apiMocks.approveNewServerTest.mockImplementation(async () => void testIs('passed'));
    const { onCreated } = renderWizard();
    const start = (await screen.findByRole('button', { name: 'Test server' })) as HTMLButtonElement;
    await waitFor(() => expect(start.disabled).toBe(false));
    expect(screen.queryByRole('button', { name: 'Create server' })).toBeNull();
    fireEvent.click(start);
    await waitFor(() => expect(apiMocks.startNewServerTest).toHaveBeenCalledWith('d1'));
    expect(apiMocks.updateDraft.mock.invocationCallOrder.slice(-1)[0]).toBeLessThan(apiMocks.startNewServerTest.mock.invocationCallOrder[0]);
    expect(await screen.findByText('the log')).toBeTruthy();
    expect(await screen.findByText('Your server works.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create without testing' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create server' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('srv1'));
    expect(apiMocks.approveNewServerTest.mock.invocationCallOrder[0]).toBeLessThan(apiMocks.finalizeDraft.mock.invocationCallOrder[0]);
  });

  test('when creating fails, the passed test still counts and creating can be tried again', async () => {
    testIs('running', { ready: true, wait: 0 });
    apiMocks.approveNewServerTest.mockImplementation(async () => void testIs('passed'));
    apiMocks.finalizeDraft.mockRejectedValueOnce(new Error('DNS is down'));
    const { onCreated } = renderWizard();
    const create = async () => {
      const b = (await screen.findByRole('button', { name: 'Create server' })) as HTMLButtonElement;
      await waitFor(() => expect(b.disabled).toBe(false));
      fireEvent.click(b);
    };
    await create();
    await waitFor(() => expect(toasts.toastError).toHaveBeenCalledWith('DNS is down'));
    expect(await screen.findByText('Your server passed its test.')).toBeTruthy();
    await create();
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('srv1'));
    expect(apiMocks.approveNewServerTest).toHaveBeenCalledTimes(1);
  });

  test('a result from before a change does not count', async () => {
    testIs('passed', { current: false });
    renderWizard();
    expect(await screen.findByText(/Something changed after the last test/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create server' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Test again' })).toBeTruthy();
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
    expect(screen.getByText('Add a name to create your server.')).toBeTruthy();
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
    await waitFor(() => expect(apiMocks.finalizeDraft).toHaveBeenCalledWith('d1', true));
    expect(onCreated).toHaveBeenCalledWith('srv1');
  });

  test('a new server starts once created, unless that is unticked', async () => {
    renderWizard();
    const start = (await screen.findByRole('checkbox', { name: 'Start server after creating' })) as HTMLInputElement;
    expect(start.checked).toBe(true);
    fireEvent.click(start);
    const create = screen.getByRole('button', { name: 'Create without testing' }) as HTMLButtonElement;
    await waitFor(() => expect(create.disabled).toBe(false));
    fireEvent.click(create);
    await waitFor(() => expect(apiMocks.finalizeDraft).toHaveBeenCalledWith('d1', false));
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
    await screen.findByRole('button', { name: /^Map string/ });
    expect(screen.queryByRole('button', { name: 'From a save' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Map string/ }));
    expect(screen.getByRole('heading', { name: 'From a save' })).toBeTruthy();
    expect(screen.getByText(/The save itself isn't used/)).toBeTruthy();
    expect(screen.getByText(/To use the save and its mods, start a\s+new draft with the Bring a save option/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Save file (.zip)'), { target: { files: [new File(['x'], 'old.zip')] } });
    await waitFor(() => expect(apiMocks.importExchangeString).toHaveBeenCalledWith('d1', '>>>abc<<<'));
    expect(apiMocks.updateDraft).toHaveBeenCalledWith('d1', { source: 'import' });
    expect(apiMocks.uploadDraftSave).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Map exchange string') as HTMLTextAreaElement).value).toBe('>>>abc<<<');
    expect(await screen.findByText('world {"seed":42}')).toBeTruthy();
    expect(apiMocks.updateDraft).toHaveBeenCalledWith('d1', expect.objectContaining({ exchangeString: '>>>abc<<<', decodedString: '>>>abc<<<' }));
  });

  test('after a reload, a map string counts as decoded only if its world was decoded from that string', async () => {
    const world = { flow: 'custom' as const, step: 'world', source: 'import' as const, mapGen: { seed: 1 } };
    renderWizard({ ...world, exchangeString: 'junk', decodedString: undefined });
    expect(await screen.findByRole('button', { name: 'Decode and preview' })).toBeTruthy();
    expect(screen.queryByText('Decoded')).toBeNull();
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();

    renderWizard({ ...world, exchangeString: 'junk', decodedString: '>>>abc<<<' });
    expect(await screen.findByRole('button', { name: 'Decode and preview' })).toBeTruthy();
    expect(screen.queryByText('Decoded')).toBeNull();
    cleanup();

    renderWizard({ ...world, exchangeString: '>>>abc<<<', decodedString: '>>>abc<<<' });
    expect(await screen.findByText('Decoded')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(false);
  });

  test('From a save can start a Bring a save server instead, keeping this one', async () => {
    apiMocks.createDraft.mockResolvedValue({ draft: { id: 'd2' } });
    const onOpenDraft = vi.fn();
    apiMocks.getDraft.mockResolvedValue({ state: { ...draftState, flow: 'custom', step: 'world' } });
    render(<CreateServerForm onClose={vi.fn()} onCreated={vi.fn()} dnsEnabled={false} baseDomain={null} draftId="d1" onOpenDraft={onOpenDraft} />);
    fireEvent.click(await screen.findByRole('button', { name: /^Map string/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Bring a save instead' }));
    await waitFor(() => expect(onOpenDraft).toHaveBeenCalledWith('d2'));
    expect(apiMocks.createDraft).toHaveBeenCalledWith({ source: 'save' });
    expect(apiMocks.updateDraft).toHaveBeenCalledWith('d2', { flow: 'import' });
    expect(apiMocks.discardDraft).not.toHaveBeenCalled();
  });

  test('a draft that had a save as its world opens on Map string, where a save is read', async () => {
    renderWizard({ flow: 'custom', step: 'world', source: 'save', saveStaged: true, saveFileName: 'world' });
    const tab = await screen.findByRole('button', { name: /^Map string/ });
    expect(tab.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /^New world/ }).getAttribute('aria-pressed')).toBe('false');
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
    // The game's own mods, on or off, above them.
    expect(list.getByRole('region', { name: 'Mods (2)' })).toBeTruthy();
    expect(list.getByRole('region', { name: 'Built-in Mods (1)' })).toBeTruthy();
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

  test('after a reload, a world nobody changed still takes the next template\'s default preset', async () => {
    apiMocks.getModpack.mockImplementation(async (id: string) => ({ pack: { defaultPresetId: id === 't2' ? 'p3' : null }, mods: [] }));
    renderWizard({ flow: 'custom', step: 'template', mapGen: { preset: 'p1' }, mapGenEdited: false });
    await waitFor(() => expect(apiMocks.updateDraft).toHaveBeenCalledWith('d1', expect.objectContaining({ mapGenEdited: false })));
    fireEvent.click(await screen.findByRole('radio', { name: /^Other/ }));
    await waitFor(() => expect(apiMocks.setDraftTemplate).toHaveBeenLastCalledWith('d1', 't2'));
    fireEvent.click(screen.getByRole('button', { name: /^\d World$/ }));
    expect(await screen.findByText('world {"preset":"p3"}')).toBeTruthy();
  });

  test('after a reload, a world changed by hand stays when another template is picked', async () => {
    apiMocks.getModpack.mockImplementation(async (id: string) => ({ pack: { defaultPresetId: id === 't2' ? 'p3' : null }, mods: [] }));
    renderWizard({ flow: 'custom', step: 'template', mapGen: { water: 9 }, mapGenEdited: true });
    fireEvent.click(await screen.findByRole('radio', { name: /^Other/ }));
    await waitFor(() => expect(apiMocks.setDraftTemplate).toHaveBeenLastCalledWith('d1', 't2'));
    fireEvent.click(screen.getByRole('button', { name: /^\d World$/ }));
    expect(await screen.findByText('world {"water":9}')).toBeTruthy();
  });
});

describe('CreateServerForm: while Factorio downloads', () => {
  const progress = (percent: number, more = {}) => ({ known: false, error: null, download: { state: 'downloading', percent, received: percent * 6_300_000, total: 630_000_000, ...more } });
  const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
  /** The page asks again every second. */
  const nextLook = () => act(() => vi.advanceTimersByTimeAsync(1000));
  beforeEach(() => {
    vi.useFakeTimers();
    apiMocks.factorioImageInfo.mockResolvedValue({ known: false, download: null, error: null });
  });
  const open = async (overrides = {}) => {
    const r = renderWizard({ templateId: '', chosenTemplateId: 't1', name: '', ...overrides });
    await act(() => vi.advanceTimersByTimeAsync(0));
    return r;
  };

  test('the page opens, shows how far it is, then sets the template up and lets you create', async () => {
    await open();
    expect(screen.getByRole('status').textContent).toBe('Downloading Factorio (Stable), only needed the first time.');
    expect(apiMocks.downloadFactorioImage).toHaveBeenCalledWith('stable');
    expect(button('Test server').disabled).toBe(true);
    expect(screen.getByText('Available once Factorio is downloaded.')).toBeTruthy();

    // The rest can be filled in meanwhile.
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Mine' } });
    expect(button('Create without testing').disabled).toBe(true);

    apiMocks.factorioImageInfo.mockResolvedValue(progress(42));
    await nextLook();
    expect(screen.getByRole('status').textContent).toBe('Downloading Factorio (Stable) (630 MB), only needed the first time.');
    expect(screen.getByRole('progressbar', { name: 'Factorio (Stable) download' }).getAttribute('value')).toBe('42');
    expect(screen.getByText('42% · 265 MB so far')).toBeTruthy();

    apiMocks.factorioImageInfo.mockResolvedValue(progress(100, { state: 'unpacking' }));
    await nextLook();
    expect(screen.getByRole('status').textContent).toMatch(/^Unpacking Factorio/);
    expect(screen.getByRole('progressbar').hasAttribute('value')).toBe(false);
    expect(apiMocks.setDraftTemplate).not.toHaveBeenCalled();

    apiMocks.factorioImageInfo.mockResolvedValue({ known: true });
    await nextLook();
    expect(apiMocks.setDraftTemplate.mock.calls).toEqual([['d1', 't1']]);
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(button('Create without testing').disabled).toBe(false);
    expect(button('Test server').disabled).toBe(false);
    expect(apiMocks.downloadFactorioImage).toHaveBeenCalledTimes(1);
  });

  test('a reload during the download joins it instead of starting another', async () => {
    apiMocks.factorioImageInfo.mockResolvedValue(progress(60));
    await open();
    expect(screen.getByRole('progressbar').getAttribute('value')).toBe('60');
    expect(apiMocks.downloadFactorioImage).not.toHaveBeenCalled();
  });

  test('a failed download says why and can be tried again', async () => {
    await open();
    apiMocks.factorioImageInfo.mockResolvedValue({ known: false, download: null, error: 'The registry is offline' });
    await nextLook();
    expect(screen.getByRole('alert').textContent).toContain('The registry is offline');
    await nextLook();
    expect(apiMocks.downloadFactorioImage, 'not on its own').toHaveBeenCalledTimes(1);
    fireEvent.click(button('Try again'));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(apiMocks.downloadFactorioImage).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
    apiMocks.factorioImageInfo.mockResolvedValue({ known: true });
    await nextLook();
    expect(apiMocks.setDraftTemplate).toHaveBeenCalledWith('d1', 't1');
  });

  test('a download that stopped without a word, as when FSM restarts, is started again', async () => {
    await open();
    await nextLook();
    expect(apiMocks.downloadFactorioImage).toHaveBeenCalledTimes(2);
  });

  test('another template can be picked during the download, and only that one is set up', async () => {
    await open();
    apiMocks.listModpacks.mockClear();
    apiMocks.factorioImageInfo.mockResolvedValue({ known: true });
    fireEvent.change(screen.getByLabelText('Server Template *'), { target: { value: 't2' } });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(apiMocks.updateDraft).toHaveBeenCalledWith('d1', { chosenTemplateId: 't2' });
    expect(apiMocks.setDraftTemplate.mock.calls).toEqual([['d1', 't2']]);
  });

  test('going back to the template it already has needs no download', async () => {
    await open({ templateId: 't1', chosenTemplateId: 't2' });
    expect(screen.getByRole('progressbar')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Server Template *'), { target: { value: 't1' } });
    await nextLook();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(apiMocks.updateDraft).toHaveBeenCalledWith('d1', { chosenTemplateId: null });
    expect(apiMocks.setDraftTemplate).not.toHaveBeenCalled();
    expect(button('Test server').disabled).toBe(false);
  });

  test('a custom server can be filled in up to its last step, with the world waiting', async () => {
    apiMocks.factorioImageInfo.mockResolvedValue(progress(10));
    await open({ flow: 'custom', step: 'world' });
    expect(screen.getByText("The world's settings and previews show here once Factorio is downloaded.")).toBeTruthy();
    expect(apiMocks.packWorldGen, 'nothing asks for a preview yet').not.toHaveBeenCalled();
    fireEvent.click(button('Next'));
    expect(screen.getByLabelText('Name *')).toBeTruthy();
    expect(screen.getByRole('progressbar')).toBeTruthy();
    expect(screen.queryByText('server settings')).toBeNull();
    apiMocks.factorioImageInfo.mockResolvedValue({ known: true });
    await nextLook();
    expect(screen.getByText('server settings')).toBeTruthy();
    expect(apiMocks.packWorldGen).toHaveBeenCalledWith('t1');
  });

  test('a brought save shows the download its mods wait for', async () => {
    apiMocks.packDownloads.mockResolvedValue({ mods: [], factorio: { tag: 'latest', ...progress(5) } });
    await open({ flow: 'import', step: 'mods', source: 'save', chosenTemplateId: undefined, importTemplateId: 'new', importDone: false });
    await nextLook();
    expect(screen.getByRole('status').textContent).toMatch(/^Downloading Factorio \(Experimental\)/);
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

  test('another save after the template is made starts the import over, named after the new save', async () => {
    apiMocks.packDownloads.mockResolvedValue({ mods: [] });
    apiMocks.uploadDraftSave.mockResolvedValue({ saveName: 'Space', gameVersion: '2.1.26', mods: [{ name: 'space-age', version: '2.1.26' }] });
    renderWizard({
      flow: 'import', step: 'upload', source: 'save', templateId: 'old', saveStaged: true, saveFileName: 'Base',
      importTemplateId: 'old', importDone: true, importMissing: [],
    });
    const file = (await screen.findByLabelText('Save file (.zip)')) as HTMLInputElement;
    fireEvent.change(file, { target: { files: [new File(['x'], 'Space.zip')] } });
    await waitFor(() => expect(apiMocks.uploadDraftSave).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Factorio 2.1.26')).toBeTruthy();
    const name = screen.getByLabelText('Name of the new template *') as HTMLInputElement;
    expect(name.value).toBe('Space');
    expect(name.disabled).toBe(false);
    expect(screen.getByRole('button', { name: 'Make the template and get its mods' })).toBeTruthy();
  });

  test('discarding an import says its template goes too; the server deletes it with the draft', async () => {
    const onClose = vi.fn();
    apiMocks.getDraft.mockResolvedValue({ state: { ...draftState, flow: 'import', step: 'mods', source: 'save', importTemplateId: 'new', importDone: true } });
    apiMocks.packDownloads.mockResolvedValue({ mods: [] });
    apiMocks.discardDraft.mockResolvedValue({});
    render(<CreateServerForm onClose={onClose} onCreated={vi.fn()} dnsEnabled={false} baseDomain={null} draftId="d1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(screen.getByText(/template made from its save is deleted too/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Discard' }).pop()!);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(apiMocks.discardDraft).toHaveBeenCalledWith('d1');
    expect(apiMocks.deleteModpack).not.toHaveBeenCalled();
  });
});

test('bringing a save warns about a missing Factorio.com account, unless the save has no mods', async () => {
  apiMocks.getFactorioAccount.mockResolvedValue({ factorio: { username: '', hasToken: false, configured: false } });
  const shown = async (more: object) => {
    cleanup();
    apiMocks.getFactorioAccount.mockClear();
    renderWizard({ source: 'save', templateId: '', ...more });
    await screen.findByRole('heading', { level: 1 });
    await act(async () => {});
    return !!screen.queryByText(/If your save uses mods, add your Factorio.com account first/);
  };
  expect(await shown({ flow: 'import', step: 'upload' })).toBe(true);
  expect(await shown({ flow: 'import', step: 'review', saveMods: [{ name: 'flib', version: '1.0.0' }] })).toBe(true);
  expect(await shown({ flow: 'import', step: 'review', saveMods: [{ name: 'base', version: '2.1.25' }] })).toBe(false);
  expect(await shown({ flow: 'quick', source: 'generate', templateId: 't1' })).toBe(false);
});

describe('CreateServerForm: saving as you go', () => {
  const saved = () => apiMocks.updateDraft.mock.calls.map(([, p]) => p as Record<string, unknown>);

  test('a description typed just before going Back to the start is saved, not lost', async () => {
    apiMocks.getDraft.mockResolvedValue({ state: draftState });
    const onBack = vi.fn();
    const { unmount } = render(<CreateServerForm onClose={vi.fn()} onBack={onBack} onCreated={vi.fn()} dnsEnabled={false} baseDomain={null} draftId="d1" />);
    const description = await screen.findByLabelText('Description');
    await waitFor(() => expect(apiMocks.updateDraft).toHaveBeenCalled());
    fireEvent.change(description, { target: { value: 'Rail world' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back to the start' }));
    unmount();
    expect(onBack).toHaveBeenCalled();
    expect(saved().some((p) => p.description === 'Rail world')).toBe(true);
  });

  test('leaving the page saves what was typed, even without the Back button', async () => {
    const { unmount } = render(<CreateServerForm onClose={vi.fn()} onCreated={vi.fn()} dnsEnabled={false} baseDomain={null} draftId="d1" />);
    const description = await screen.findByLabelText('Description');
    fireEvent.change(description, { target: { value: 'Rail world' } });
    unmount();
    expect(saved().some((p) => p.description === 'Rail world')).toBe(true);
  });

  test('a name over 100 characters is flagged and left unsaved, while the other fields still save', async () => {
    const { onCreated } = renderWizard();
    const name = await screen.findByLabelText('Name *');
    fireEvent.change(name, { target: { value: 'x'.repeat(101) } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Rail world' } });
    expect((await screen.findByRole('alert')).textContent).toMatch(/Keep this to 100 characters or fewer/);
    expect(name.getAttribute('aria-invalid')).toBe('true');
    await waitFor(() => expect(saved().some((p) => p.description === 'Rail world')).toBe(true), { timeout: 2000 });
    expect(saved().some((p) => typeof p.name === 'string' && p.name.length > 100)).toBe(false);
    expect(saved().find((p) => p.description === 'Rail world')!.name).toBeUndefined();
    expect(screen.queryByRole('button', { name: 'Create server' })).toBeNull();
    expect(onCreated).not.toHaveBeenCalled();

    fireEvent.change(name, { target: { value: 'Factory Two' } });
    await waitFor(() => expect(saved().some((p) => p.name === 'Factory Two')).toBe(true), { timeout: 2000 });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a save that fails says so instead of "Saved as you go", until one works', async () => {
    renderWizard();
    const description = await screen.findByLabelText('Description');
    await waitFor(() => expect(apiMocks.updateDraft).toHaveBeenCalled());
    apiMocks.updateDraft.mockRejectedValue(new Error('description: Too big'));
    fireEvent.change(description, { target: { value: 'Rail world' } });
    expect(await screen.findByText("Your latest changes aren't saved: description: Too big", {}, { timeout: 2000 })).toBeTruthy();
    expect(screen.queryByText(/Saved as you go/)).toBeNull();
    expect(toasts.toastError).toHaveBeenCalledTimes(1);
    apiMocks.updateDraft.mockResolvedValue({});
    fireEvent.change(description, { target: { value: 'Rail world 2' } });
    expect(await screen.findByText(/Saved as you go/, {}, { timeout: 2000 })).toBeTruthy();
  });
});

describe('CreateServerForm: a draft that is gone', () => {
  const notFound = () => Object.assign(new Error('Draft not found'), { status: 404 });

  test('a draft that became a server opens that server instead of hanging on Loading', async () => {
    apiMocks.getDraft.mockRejectedValue(notFound());
    apiMocks.getServer.mockResolvedValue({ server: { id: 'd1', name: 'Factory One' } });
    const onCreated = vi.fn();
    render(<CreateServerForm onClose={vi.fn()} onCreated={onCreated} dnsEnabled={false} baseDomain={null} draftId="d1" />);
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('d1'));
    expect(apiMocks.getServer).toHaveBeenCalledWith('d1');
  });

  test('a discarded draft says so and offers a way back', async () => {
    apiMocks.getDraft.mockRejectedValue(notFound());
    apiMocks.getServer.mockRejectedValue(notFound());
    const onClose = vi.fn();
    const onBack = vi.fn();
    const onCreated = vi.fn();
    render(<CreateServerForm onClose={onClose} onBack={onBack} onCreated={onCreated} dnsEnabled={false} baseDomain={null} draftId="d1" />);
    expect((await screen.findByRole('alert')).textContent).toContain("This new server isn't here any more");
    expect(screen.queryByText('Loading…')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Back to Servers/ }));
    expect(onClose).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Start a new server' }));
    expect(onBack).toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  test('another failure shows its message instead of Loading', async () => {
    apiMocks.getDraft.mockRejectedValue(Object.assign(new Error('Server error'), { status: 500 }));
    render(<CreateServerForm onClose={vi.fn()} onCreated={vi.fn()} dnsEnabled={false} baseDomain={null} draftId="d1" />);
    expect((await screen.findByRole('alert')).textContent).toContain('Server error');
    expect(apiMocks.getServer).not.toHaveBeenCalled();
  });
});

test.each([
  ['custom', 'template', '/features/server-templates/'],
  ['custom', 'world', '/features/maps/'],
  ['import', 'upload', '/features/creating-servers/#bring-a-save'],
  ['quick', 'create', '/features/creating-servers/'],
] as const)('the docs link in a %s server goes to the page about its %s step', async (flow, step, page) => {
  renderWizard({ flow, step });
  await waitFor(() => expect(screen.getByRole('link', { name: 'Docs' }).getAttribute('href')).toBe(`https://factorio-stack-manager.com${page}`));
});
