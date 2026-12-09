import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CreateServerForm } from './CreateServerForm';

const apiMocks = vi.hoisted(() => ({
  getDraft: vi.fn(),
  updateDraft: vi.fn(),
  finalizeDraft: vi.fn(),
  discardDraft: vi.fn(),
  createDraft: vi.fn(),
  mapGenDefaults: vi.fn(),
  factorioImageInfo: vi.fn(),
  getMods: vi.fn(),
  putMods: vi.fn(),
  listModpacks: vi.fn(),
  planModpack: vi.fn(),
  applyModpack: vi.fn(),
  resolveModDependencies: vi.fn(),
  searchMods: vi.fn(),
  previewMap: vi.fn(),
}));
vi.mock('../api', () => ({ api: apiMocks }));

const toasts = vi.hoisted(() => ({ toastError: vi.fn(), toastSuccess: vi.fn() }));
vi.mock('../ui', () => ({ ...toasts, run: vi.fn() }));

const requests: {
  url: string;
  init: RequestInit;
  controller: ReadableStreamDefaultController<Uint8Array>;
  closed: boolean;
}[] = [];

const draftState = {
  source: 'generate' as const,
  name: 'Factory One',
  subdomain: 'factory1',
  gameMode: 'space_age',
};

beforeEach(() => {
  requests.length = 0;
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { requests.push({ url, init, controller, closed: false }); },
      cancel() { requests.find(request => request.init === init)!.closed = true; },
    });
    return Promise.resolve(new Response(stream));
  });
  apiMocks.getDraft.mockResolvedValue({ state: draftState });
  apiMocks.updateDraft.mockResolvedValue({});
  apiMocks.finalizeDraft.mockResolvedValue({ server: { id: 'srv1', name: 'Factory One' } });
  apiMocks.factorioImageInfo.mockResolvedValue({ known: false });
  apiMocks.getMods.mockResolvedValue({ mods: [] });
  apiMocks.listModpacks.mockResolvedValue({ modpacks: [] });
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

async function stream() {
  await waitFor(() => expect(requests.length).toBeGreaterThan(0));
  const request = requests[requests.length - 1];
  return {
    ...request,
    get closed() { return request.closed; },
    emit: (type: string, data: unknown) => act(async () => {
      request.controller.enqueue(new TextEncoder().encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`));
    }),
  };
}

describe('CreateServerForm: Test button', () => {
  test('tests the draft without creating a server', async () => {
    // The gap this closes: the only way to check a configuration booted was
    // Test & Create, which committed the server the moment the test passed.
    const { onCreated } = renderWizard();

    fireEvent.click(await screen.findByRole('button', { name: 'Test' }));

    const es = await stream();
    expect(es.url).toContain('create=0');
    expect(es.init.method).toBe('POST');
    await es.emit('log', { line: 'Loading mods' });
    await es.emit('passed', { message: 'Test passed — this configuration boots.' });

    expect(await screen.findByText('Test passed ✓')).toBeTruthy();
    expect(screen.getByText('Loading mods')).toBeTruthy();
    expect(apiMocks.finalizeDraft).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
    expect(es.closed).toBe(true);
  });

  test('keeps progress across partial UTF-8/CRLF frames and surfaces a dropped connection without resubmission', async () => {
    renderWizard();
    fireEvent.click(await screen.findByRole('button', { name: 'Test' }));
    const request = await stream();
    const bytes = new TextEncoder().encode(': ping\r\n\r\nevent: log\r\ndata: {"line":"🛠"}\r\n\r\n');
    await act(async () => {
      for (const byte of bytes) request.controller.enqueue(Uint8Array.of(byte));
      request.controller.close();
    });
    expect(await screen.findByText('🛠')).toBeTruthy();
    expect(await screen.findByText('Lost connection to the test stream.')).toBeTruthy();
    expect(requests).toHaveLength(1);
  });

  test('aborts an active probe request when the wizard unmounts', async () => {
    renderWizard();
    fireEvent.click(await screen.findByRole('button', { name: 'Test' }));
    const request = await stream();
    cleanup();
    expect(request.init.signal?.aborted).toBe(true);
    request.controller.close();
  });

  test('a passing test leads into creating the server it just verified', async () => {
    const { onCreated } = renderWizard();

    fireEvent.click(await screen.findByRole('button', { name: 'Test' }));
    await (await stream()).emit('passed', { message: 'Test passed' });

    fireEvent.click(await screen.findByRole('button', { name: 'Create server' }));

    await waitFor(() => expect(apiMocks.finalizeDraft).toHaveBeenCalledWith('d1', false));
    expect(onCreated).toHaveBeenCalledWith('srv1');
  });

  test('errors from a failed test are shown, and Re-test stays test-only', async () => {
    const { onCreated } = renderWizard();

    fireEvent.click(await screen.findByRole('button', { name: 'Test' }));
    await (await stream()).emit('failed', { errors: ['Mod "flib" is missing.'] });

    expect(await screen.findByText('Mod "flib" is missing.')).toBeTruthy();
    expect(onCreated).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Re-test' }));

    await waitFor(() => expect(requests.length).toBe(2));
    expect(requests[requests.length - 1].url).toContain('create=0');
  });

  test('Test & Create still creates as soon as the probe passes', async () => {
    const { onCreated } = renderWizard();

    fireEvent.click(await screen.findByRole('button', { name: 'Test & Create' }));

    const es = await stream();
    expect(es.url).toContain('create=1');
    await es.emit('done', { server: { id: 'srv1', name: 'Factory One' } });

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('srv1'));
  });

  test('a half-filled draft can be tested but not created', async () => {
    // Testing a map doesn't need a name or a subdomain — only creating does.
    renderWizard({ name: '', subdomain: '' });

    const testBtn = await screen.findByRole('button', { name: 'Test' });
    expect(testBtn.hasAttribute('disabled')).toBe(false);
    expect(screen.getByRole('button', { name: 'Test & Create' }).hasAttribute('disabled')).toBe(true);

    fireEvent.click(testBtn);
    await (await stream()).emit('passed', { message: 'Test passed' });

    expect(await screen.findByText('Add a name and subdomain before creating this server.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create server' }).hasAttribute('disabled')).toBe(true);
  });
});

describe('CreateServerForm: mods not applied on create', () => {
  // The gap this closes: mods added in the wizard only ever get downloaded when
  // "Save & download" is pressed. Clicking Create straight after adding a mod used to
  // finalize the draft with whatever mod list it already had, silently dropping the
  // addition (or falling back to a default modpack) instead of asking first.
  test('adding a mod without saving it prompts before creating, and applies it on confirm', async () => {
    apiMocks.resolveModDependencies.mockResolvedValue({
      required: [],
      optional: [],
      missing: [],
      incompatible: [],
    });
    apiMocks.searchMods.mockResolvedValue({
      results: [{ name: 'flib', title: 'Flib', owner: 'raiguard', summary: '', downloadsCount: 1000 }],
    });
    apiMocks.putMods.mockResolvedValue({
      mods: [{ name: 'flib', enabled: true }],
      downloaded: [{ name: 'flib', version: '1.0.0' }],
      errors: [],
    });
    const { onCreated } = renderWizard();

    fireEvent.change(await screen.findByPlaceholderText(/e.g. space exploration/), {
      target: { value: 'flib' },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
    await screen.findByText('flib');

    fireEvent.click(await screen.findByRole('button', { name: 'Create without testing' }));

    expect(await screen.findByText('Mods not applied')).toBeTruthy();
    expect(apiMocks.finalizeDraft).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Apply & continue' }));

    await waitFor(() => expect(apiMocks.putMods).toHaveBeenCalledWith('d1', [{ name: 'flib', enabled: true }]));
    await waitFor(() => expect(apiMocks.finalizeDraft).toHaveBeenCalledWith('d1', false));
    expect(onCreated).toHaveBeenCalledWith('srv1');
  });

  test('cancelling the prompt leaves the draft uncreated', async () => {
    apiMocks.resolveModDependencies.mockResolvedValue({
      required: [],
      optional: [],
      missing: [],
      incompatible: [],
    });
    apiMocks.searchMods.mockResolvedValue({
      results: [{ name: 'flib', title: 'Flib', owner: 'raiguard', summary: '', downloadsCount: 1000 }],
    });
    renderWizard();

    fireEvent.change(await screen.findByPlaceholderText(/e.g. space exploration/), {
      target: { value: 'flib' },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
    await screen.findByText('flib');

    fireEvent.click(await screen.findByRole('button', { name: 'Create without testing' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    await act(async () => {});
    expect(apiMocks.putMods).not.toHaveBeenCalled();
    expect(apiMocks.finalizeDraft).not.toHaveBeenCalled();
  });

  test('creating without touching mods does not prompt', async () => {
    const { onCreated } = renderWizard();

    fireEvent.click(await screen.findByRole('button', { name: 'Create without testing' }));

    await waitFor(() => expect(apiMocks.finalizeDraft).toHaveBeenCalledWith('d1', false));
    expect(apiMocks.putMods).not.toHaveBeenCalled();
    expect(onCreated).toHaveBeenCalledWith('srv1');
  });
});
