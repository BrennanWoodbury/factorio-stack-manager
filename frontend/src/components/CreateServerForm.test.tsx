import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  templateFromSave: vi.fn(),
  uploadDraftSave: vi.fn(),
  packWorldGen: vi.fn(),
  getGlobalDefaults: vi.fn(),
  listMapGenTemplates: vi.fn(),
  getMapGenTemplate: vi.fn(),
  listModpacks: vi.fn(),
  previewMap: vi.fn(),
}));
vi.mock('../api', () => ({ api: apiMocks }));
vi.mock('./ServerWorld', () => ({
  ServerWorld: ({ value, onChange }: { value: object; onChange: (v: object) => void }) => (
    <button onClick={() => onChange({ water: 9 })}>world {JSON.stringify(value)}</button>
  ),
}));

const toasts = vi.hoisted(() => ({ toastError: vi.fn(), toastSuccess: vi.fn() }));
vi.mock('../ui', () => ({ ...toasts, run: vi.fn() }));

const draftState = {
  source: 'generate' as const,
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
  apiMocks.setDraftTemplate.mockResolvedValue({ missing: [], state: {} });
  apiMocks.newServerTest.mockImplementation(async () => ({ test: current }));
  apiMocks.packWorldGen.mockResolvedValue({ planets: [] });
  apiMocks.mapGenDefaults.mockResolvedValue({ settings: { water: 0 } });
  apiMocks.listMapGenTemplates.mockResolvedValue({ templates: [
    { id: 'p1', name: 'Default', modpackId: null, builtin: true }, { id: 'p2', name: 'Island', modpackId: 't1' },
    { id: 'p3', name: 'Island', modpackId: 't2' }, { id: 'p4', name: 'Island', modpackId: 'elsewhere' },
    { id: 'p5', name: 'Mine', modpackId: null },
  ] });
  apiMocks.getMapGenTemplate.mockImplementation(async (id: string) => ({ settings: { preset: id }, mapSettings: null }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function renderWizard(overrides: Partial<typeof draftState> = {}) {
  apiMocks.getDraft.mockResolvedValue({ state: { ...draftState, ...overrides } });
  const onCreated = vi.fn();
  render(
    <CreateServerForm
      onClose={vi.fn()}
      onCreated={onCreated}
      dnsEnabled={false}
      baseDomain={null}
      resumeDraftId="d1"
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
    expect(screen.getByText('Add a name and subdomain before creating this server.')).toBeTruthy();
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

  test('reopening a draft warns about missing mods again', async () => {
    apiMocks.setDraftTemplate.mockResolvedValue({ missing: ['gone'], state: {} });
    apiMocks.getDraft.mockResolvedValue({ state: { ...draftState, source: 'save', saveStaged: true, saveFileName: 'world' } });
    render(<CreateServerForm onClose={vi.fn()} onCreated={vi.fn()} dnsEnabled={false} baseDomain={null} resumeDraftId="d1" />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/gone/);
  });

  test('an uploaded save warns about mods the template lacks, and can become a template', async () => {
    apiMocks.uploadDraftSave.mockResolvedValue({ saveName: 'world', gameVersion: '2.1.25', mods: [] });
    apiMocks.setDraftTemplate.mockResolvedValue({ missing: ['gone'], state: {} });
    apiMocks.templateFromSave.mockResolvedValue({ id: 'new' });
    apiMocks.getDraft.mockResolvedValue({ state: { ...draftState, source: 'save' } });
    const onOpenTemplate = vi.fn();
    const { container } = render(
      <CreateServerForm onClose={vi.fn()} onCreated={vi.fn()} dnsEnabled={false} baseDomain={null} resumeDraftId="d1" onOpenTemplate={onOpenTemplate} />,
    );
    await screen.findByText('Save file (.zip)');
    fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'world.zip')] } });
    expect((await screen.findByRole('alert')).textContent).toMatch(/doesn't have: gone/);
    fireEvent.click(screen.getByRole('button', { name: 'Make a template from this save' }));
    await waitFor(() => expect(onOpenTemplate).toHaveBeenCalledWith('new'));
    expect(apiMocks.templateFromSave).toHaveBeenCalledWith('d1', 'world');
  });

  test.each([
    ['a global default preset', 'p5', 'p5'],
    ['the default preset of this template', 'p2', 'p2'],
    ['its own preset of the same name', 'p4', 'p2'],
    ['the global Default when no default is set', null, 'p1'],
  ])('the world starts with %s', async (_what, mapTemplateId, expected) => {
    apiMocks.getGlobalDefaults.mockResolvedValue({ defaults: { modpackId: null, mapTemplateId } });
    renderWizard();
    expect(await screen.findByText(`world {"preset":"${expected}"}`)).toBeTruthy();
  });

  test('another template brings its own preset, but never replaces a changed world', async () => {
    apiMocks.getGlobalDefaults.mockResolvedValue({ defaults: { modpackId: null, mapTemplateId: 'p4' } });
    renderWizard();
    await screen.findByText('world {"preset":"p2"}');
    const select = screen.getByLabelText('Server Template *');
    fireEvent.change(select, { target: { value: 't2' } });
    fireEvent.click(await screen.findByText('world {"preset":"p3"}'));
    await screen.findByText('world {"water":9}');
    fireEvent.change(select, { target: { value: 't1' } });
    await waitFor(() => expect(apiMocks.setDraftTemplate).toHaveBeenLastCalledWith('d1', 't1'));
    expect(await screen.findByText('world {"water":9}')).toBeTruthy();
  });
});
