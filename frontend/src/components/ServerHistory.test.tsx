import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ServerDetail } from './ServerDetail';
import type { BackupInfo } from '../types';
import { ConfirmHost } from './ConfirmHost';

const date = (day: number) => `2026-08-0${day}T12:00:00Z`;
const fixture = () => ({
  keep: 4,
  runs: [
    { id: 3, startedAt: date(3), source: 'Autosave #2', sourceSerial: 2, previousSerial: 4 },
    { id: 2, startedAt: date(2), source: 'Autosave #2', sourceSerial: 2, previousSerial: 2 },
    { id: 1, startedAt: date(1), source: 'Original run', sourceSerial: null, previousSerial: null },
  ],
  checkpoints: [
    { serial: 6, runId: 3, holds: [] as number[] },
    { serial: 5, runId: 3, holds: [] },
    { serial: 4, runId: 2, holds: [] },
    { serial: 3, runId: 2, holds: [3] },
    { serial: 2, runId: 1, holds: [2, 3] },
    { serial: 1, runId: 1, holds: [] },
  ].map(c => ({ ...c, available: c.serial > 1, createdAt: date(c.runId) })),
});
let history = fixture();
let saveNames: string[];
let selected: string;
let archives: BackupInfo[];
let origins: Record<string, 'uploaded' | 'manual'>;
let running: boolean;
let restoreError: { code: string; message: string; status?: number } | null;
let selectedCheckpointSerial: number | null;
let writes: { method: string; url: string; body?: unknown }[];

/** Open the newest fork on the Forks tab. */
async function openNewestFork() {
  const forks = within(await screen.findByRole('region', { name: 'Forks' }));
  fireEvent.click((await forks.findAllByRole('button', { name: /Open the fork/ }))[0]);
  return forks;
}

/** Open the run timeline at the bottom of the Forks tab. */
async function openTimeline() {
  const summary = await screen.findByText('Timeline', { selector: '.drawer-title' });
  fireEvent.click(summary.closest('summary')!);
  return summary.closest('details')!;
}

function openTab(tab: string) {
  return render(<MemoryRouter initialEntries={[`/servers/nauvis?tab=${tab}`]}
    future={{ v7_relativeSplatPath: true, v7_startTransition: true }}>
    <ServerDetail id="nauvis" onBack={vi.fn()} />
  </MemoryRouter>);
}

beforeEach(() => {
  history = fixture();
  writes = [];
  origins = {};
  archives = [];
  running = false;
  restoreError = null;
  selected = '_autosave1';
  selectedCheckpointSerial = 6;
  saveNames = ['world', '_autosave1', '_AutoSave1'];
  vi.stubGlobal('fetch', async (url: string, request: RequestInit) => {
    const method = request.method ?? 'GET';
    if (request.body instanceof FormData) {
      const file = request.body.get('file') as File;
      saveNames.push(file.name.replace(/\.zip$/, ''));
      writes.push({ method, url });
    } else if (method !== 'GET') writes.push({ method, url, ...(request.body && { body: JSON.parse(String(request.body)) }) });
    if (method === 'POST' && url.endsWith('/restore') && restoreError) {
      const error = restoreError;
      restoreError = null;
      return Response.json({ error }, { status: error.status ?? 400 });
    }
    if (method === 'DELETE' && url.includes('/history/')) {
      const checkpoint = history.checkpoints.find(c => c.serial === 2)!;
      checkpoint.holds = checkpoint.holds.filter(id => id !== 3);
    }
    let result: unknown;
    if (method === 'POST' && url.endsWith('/history/2/restore')) {
      history.runs.unshift({ id: 4, startedAt: date(4), source: 'Autosave #2', sourceSerial: 2, previousSerial: 6 });
      selectedCheckpointSerial = null;
      result = history;
    } else if (url.includes('/history')) result = history;
    else if (url.includes('/saves/') && url.endsWith('/restore')) result = {};
    else if (method === 'DELETE' && url.includes('/saves/')) {
      saveNames = saveNames.filter(name => !url.endsWith('/' + encodeURIComponent(name)));
      result = {};
    }
    else if (url.endsWith('/status')) result = { id: 'nauvis', status: running ? 'running' : 'stopped', running };
    else if (url.endsWith('/saves/capture')) {
      const { name } = JSON.parse(String(request.body));
      origins[name] = 'manual';
      saveNames.push(name);
      result = { name };
    } else if (url.includes('/backups/') && url.endsWith('/restore')) result = { restoredTo: 'working-copy' };
    else if (method === 'DELETE' && url.includes('/backups/')) {
      archives = archives.filter(b => !url.endsWith('/' + encodeURIComponent(b.name)));
      result = {};
    } else if (url.endsWith('/saves')) result = { selected, selectedCheckpointSerial, saves: saveNames.map(name => ({ name, working: name === 'world', origin: origins[name] ?? null, sizeBytes: 42, modifiedAt: date(name === '_AutoSave1' ? 3 : 1) })) };
    else if (url.endsWith('/backups')) result = { backups: archives };
    else if (url.endsWith('/defaults')) result = { defaults: null };
    else if (url.endsWith('/servers/nauvis')) result = { server: { id: 'nauvis', name: 'Nauvis', saveName: 'world', status: 'stopped' } };
    else throw new Error(`Unexpected request ${method} ${url}`);
    return Response.json(result);
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('server history', () => {
  test('going back to Saves dismisses an unconfirmed History restore', async () => {
    let navigate!: ReturnType<typeof useNavigate>;
    function ServerPage() {
      navigate = useNavigate();
      return <ServerDetail id="nauvis" onBack={vi.fn()} />;
    }
    render(<MemoryRouter initialEntries={['/servers/nauvis?tab=saves']}
      future={{ v7_relativeSplatPath: true, v7_startTransition: true }}><ServerPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('link', { name: '2 forks are kept from earlier restores' }));
    const forks = await openNewestFork();
    fireEvent.click(forks.getByRole('button', { name: 'Restore #2' }));
    expect(screen.getByRole('dialog')).toBeTruthy();

    act(() => navigate(-1));
    await screen.findByRole('region', { name: 'Current world' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(writes).toEqual([]);
  });

  test('follows a restore event to its manual save in the library', async () => {
    const name = 'before-rail-rebuild';
    Object.assign(history.runs[0], { preRestoreSave: { name, available: true } });
    origins[name] = 'manual';
    saveNames.push(name);
    openTab('saves&section=history');
    await openTimeline();
    fireEvent.click(await screen.findByRole('link', { name }));
    const library = within(await screen.findByRole('region', { name: 'Manual saves' }));
    const row = (await library.findByText(name)).closest('tr');
    await waitFor(() => expect(document.activeElement).toBe(row));
  });

  test('a deleted capture stays in History without linking to a reused name', async () => {
    const name = 'before-rail-rebuild';
    Object.assign(history.runs[0], { preRestoreSave: { name, available: false } });
    saveNames.push(name);
    openTab('saves&section=history');
    await openTimeline();
    expect(await screen.findByText(/before-rail-rebuild.*deleted/i)).toBeTruthy();
    expect(screen.queryByRole('link', { name })).toBeNull();
  });

  test('opens the current run, lists older runs and keeps expired checkpoints in the timeline', async () => {
    openTab('saves&section=history');
    const timeline = await openTimeline();
    const current = (await within(timeline).findByText(/current run/i)).closest('details')!;
    expect(current.open).toBe(true);
    expect(current.textContent).toMatch(/left behind #4/i);
    expect(current.textContent).toMatch(/autosaves #5–#6/i);
    expect(current.textContent).toMatch(/kept by this restore.*#3, #2/i);
    const original = within(timeline).getByText(/original world/i, { selector: '.drawer-title' }).closest('details')!;
    expect(original.open).toBe(false);
    fireEvent.click(original.querySelector('summary')!);
    expect(await within(original).findByText(/zip expired/i)).toBeTruthy();
    expect(within(original).queryByRole('button', { name: 'Restore #1' })).toBeNull();
  });

  test.each([
    ['keep', [6, 5, 2]],
    ['drop', []],
  ] as const)('restores keeping the newer autosaves as a fork or not (%s), with the reviewed history version', async (mode, retain) => {
    openTab('saves');
    fireEvent.click(await screen.findByRole('button', { name: 'Restore #2' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.queryByRole('checkbox', { name: 'Save before restore' })).toBeNull();
    expect(dialog.getByText(/3 autosaves from this run are newer/)).toBeTruthy();
    expect((dialog.getByRole('radio', { name: /Keep them as a fork/ }) as HTMLInputElement).checked).toBe(true);
    if (mode === 'drop') fireEvent.click(dialog.getByRole('radio', { name: /Don.t keep them/ }));
    fireEvent.click(dialog.getByRole('button', { name: 'Restore #2' }));
    await waitFor(() => expect(writes).toEqual([{
      method: 'POST', url: '/api/servers/nauvis/history/2/restore',
      body: { retain, expectedRunId: 3, expectedLatest: 6, expectedKeep: 4,
        expectedEndpointHolds: [{ serial: 6, holds: [] }, { serial: 2, holds: [2, 3] }],
      },
    }]));
  });

  test('the Forks tab lists each restore\'s kept autosaves; one can be released, or the whole fork', async () => {
    openTab('saves&section=forks');
    expect(await screen.findByRole('button', { name: 'Forks (2)', current: 'page' })).toBeTruthy();
    const forks = within(await screen.findByRole('region', { name: 'Forks' }));
    expect(forks.getByText(/When autosave #2 was restored · 2 autosaves \(#3, #2\)/)).toBeTruthy();
    const opens = forks.getAllByRole('button', { name: /Open the fork/ });
    fireEvent.click(opens[0]);
    fireEvent.click(forks.getByRole('button', { name: /release #2 hold for run 3/i }));
    let dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(/still retained/i).textContent).toContain(new Date(date(2)).toLocaleString());
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));

    // Releasing the newer fork deletes nothing yet: #3 is among the newest 4, and #2 is also in the older fork.
    fireEvent.click(forks.getAllByRole('button', { name: 'Release fork' })[0]);
    expect(within(screen.getByRole('dialog')).getByText('Nothing is deleted now.')).toBeTruthy();
    expect(within(screen.getByRole('dialog')).getByText(/2 autosaves stay/)).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    // The older fork's only autosave is also in the newer fork, so releasing it deletes nothing.
    fireEvent.click(forks.getAllByRole('button', { name: 'Release fork' })[1]);
    dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('Nothing is deleted now.')).toBeTruthy();
    expect(dialog.getByText(/1 autosave stays/)).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Release fork' }));
    await waitFor(() => expect(writes).toEqual([{ method: 'DELETE', url: '/api/servers/nauvis/history/runs/2/holds',
      body: { expectedHolds: [2], expectedLatest: 6, expectedKeep: 4 } }]));
  });

  test('orders files and archives together and routes same-name actions to the right item', async () => {
    selected = 'rail-world';
    saveNames.push('rail-world');
    origins['rail-world'] = 'uploaded';
    archives = [
      { name: 'rail-world', source: 'rail-world', kind: 'auto', sizeBytes: 12, createdAt: date(4) },
      { name: 'old-manual', source: 'world', kind: 'manual', sizeBytes: 12, createdAt: date(2) },
    ];
    render(<ConfirmHost />);
    openTab('saves&section=manual');
    const library = within(await screen.findByRole('region', { name: 'Manual saves' }));
    const rows = library.getAllByRole('row').slice(1);
    expect(rows.map(row => (row as HTMLTableRowElement).cells[1].textContent)).toEqual(['Old scheduled backup', 'World file', 'Manual save', 'Uploaded save']);
    const backup = within(rows[0]);
    const uploaded = within(rows[3]);
    expect(backup.getByText('rail-world')).toBeTruthy();
    expect(uploaded.getByText('rail-world')).toBeTruthy();
    expect(library.queryByText(/next start/i)).toBeNull();
    for (const row of rows) {
      expect(Array.from((row as HTMLTableRowElement).cells[4].querySelectorAll('a,button'), action => action.textContent)).toEqual(['Download', 'Restore', 'Delete']);
    }
    expect(backup.getByRole('link', { name: 'Download' }).getAttribute('href')).toBe('/api/servers/nauvis/backups/rail-world/download');
    expect(uploaded.getByRole('link', { name: 'Download' }).getAttribute('href')).toBe('/api/servers/nauvis/saves/rail-world/download');
    fireEvent.click(backup.getByRole('button', { name: 'Restore' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.queryByRole('checkbox', { name: 'Save before restore' })).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(writes[0]).toEqual({ method: 'POST', url: '/api/servers/nauvis/backups/rail-world/restore', body: { keepFork: true } }));
    fireEvent.click(backup.getByRole('button', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete backup' }));
    await waitFor(() => expect(library.queryByText('Old scheduled backup')).toBeNull());
    expect(uploaded.getByText('rail-world')).toBeTruthy();
    expect(writes[1]).toEqual({ method: 'DELETE', url: '/api/servers/nauvis/backups/rail-world' });
    fireEvent.click(uploaded.getByRole('button', { name: 'Restore' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(writes[2]?.url).toBe('/api/servers/nauvis/saves/rail-world/restore'));
    fireEvent.click(uploaded.getByRole('button', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete save' }));
    await waitFor(() => expect(library.queryByText('rail-world')).toBeNull());
    expect(writes[3]).toEqual({ method: 'DELETE', url: '/api/servers/nauvis/saves/rail-world' });
  });

  test('cancelling an immediate archive restore leaves a running server alone', async () => {
    running = true;
    archives = [{ name: 'auto', source: '_autosave1', kind: 'auto', sizeBytes: 12, createdAt: date(2) }];
    openTab('saves&section=manual');
    const row = (await screen.findByText('Old scheduled backup')).closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Restore' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(/restarts the server/i)).toBeTruthy();
    expect(dialog.getByText(/unsaved progress/i)).toBeTruthy();
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Save before restore' }));
    expect(dialog.queryByText(/unsaved progress/i)).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Restore' }));
    expect((within(screen.getByRole('dialog')).getByRole('checkbox', { name: 'Save before restore' }) as HTMLInputElement).checked).toBe(false);
    expect(writes).toEqual([]);
  });

  test.each(['saves', 'saves&section=forks'])('captures under an edited name while restoring an autosave in %s', async tab => {
    running = true;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T08:09:10Z'));
    try {
      saveNames.push('pre-restore-2026-12-01-08-09-10', 'pre-restore-2026-12-01-08-09-10-1');
      openTab(tab);
      if (tab !== 'saves') await openNewestFork();
      fireEvent.click((await screen.findAllByRole('button', { name: 'Restore #2' }))[0]);
      const dialog = within(screen.getByRole('dialog'));
      const checkbox = dialog.getByRole('checkbox', { name: 'Save before restore' }) as HTMLInputElement;
      expect(checkbox.checked).toBe(false);
      expect(dialog.queryByRole('textbox', { name: 'Save name' })).toBeNull();
      fireEvent.click(checkbox);
      const name = dialog.getByRole('textbox', { name: 'Save name' }) as HTMLInputElement;
      expect(name.value).toBe('pre-restore-2026-12-01-08-09-10-2');
      const restore = dialog.getByRole('button', { name: 'Restore #2' }) as HTMLButtonElement;
      for (const value of [' ', '_autosave7.zip', 'bad/name', 'two.zip.zip', '.', 'x'.repeat(101), 'world.zip']) {
        fireEvent.change(name, { target: { value } });
        expect(name.getAttribute('aria-invalid')).toBe('true');
        expect(dialog.getByRole('alert').textContent).toBeTruthy();
        expect(restore.disabled).toBe(true);
      }
      fireEvent.change(name, { target: { value: 'before trains.zip' } });
      fireEvent.click(dialog.getByRole('radio', { name: /Don.t keep them/ }));
      restoreError = { code: 'PRE_RESTORE_SAVE_NAME', message: 'A save named "before trains" already exists' };
      fireEvent.click(restore);
      expect(await dialog.findByRole('alert')).toHaveProperty('textContent', 'A save named "before trains" already exists');
      expect(name.getAttribute('aria-invalid')).toBe('true');
      fireEvent.change(name, { target: { value: 'fresh copy' } });
      fireEvent.click(restore);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(writes.map(w => w.body)).toEqual([
        expect.objectContaining({ preRestoreSaveName: 'before trains', retain: [] }),
        expect.objectContaining({ preRestoreSaveName: 'fresh copy', retain: [] }),
      ]);
    } finally { vi.useRealTimers(); }
  });

  test.each(['archive', 'named'])('supports capture for an immediate %s restore', async kind => {
    running = true;
    archives = [{ name: 'old', source: 'morning', kind: 'manual', sizeBytes: 12, createdAt: date(2) }];
    saveNames.push('trains');
    openTab('saves&section=manual');
    const row = (await screen.findByText(kind === 'archive' ? 'morning' : 'trains')).closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Restore' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Save before restore' }));
    const name = dialog.getByRole('textbox', { name: 'Save name' });
    fireEvent.change(name, { target: { value: 'my factory' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toEqual([{ method: 'POST', url: '/api/servers/nauvis/' + (kind === 'archive' ? 'backups/old' : 'saves/trains') + '/restore',
      body: { preRestoreSaveName: 'my factory', keepFork: true } }]);
  });

  test('closes a library restore confirmation when the replacement server is already starting', async () => {
    running = true;
    saveNames.push('trains');
    openTab('saves&section=manual');
    const row = (await screen.findByText('trains')).closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Restore' }));
    restoreError = { code: 'RESTORE_PENDING', status: 409, message: 'Factorio is still loading the restored world.' };
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('a stopped server cannot silently retry a restore without the requested capture', async () => {
    running = true;
    openTab('saves');
    fireEvent.click(await screen.findByRole('button', { name: 'Restore #2' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Save before restore' }));
    running = false;
    restoreError = { code: 'SERVER_STOPPED', status: 409, message: 'The game has stopped.' };
    fireEvent.click(dialog.getByRole('button', { name: 'Restore #2' }));
    await waitFor(() => expect(dialog.queryByRole('checkbox', { name: 'Save before restore' })).toBeNull());
    expect((dialog.getByRole('button', { name: 'Restore #2' }) as HTMLButtonElement).disabled).toBe(true);
    expect(dialog.getByText(/review the restore again/i)).toBeTruthy();
    expect(writes).toHaveLength(1);
  });

  test('unchecking after a capture failure retries without saving', async () => {
    running = true;
    openTab('saves');
    fireEvent.click(await screen.findByRole('button', { name: 'Restore #2' }));
    const dialog = within(screen.getByRole('dialog'));
    const checkbox = dialog.getByRole('checkbox', { name: 'Save before restore' });
    fireEvent.click(checkbox);
    restoreError = { code: 'RCON_ERROR', message: 'RCON disconnected' };
    fireEvent.click(dialog.getByRole('button', { name: 'Restore #2' }));
    expect(await dialog.findByText('RCON disconnected')).toBeTruthy();
    fireEvent.click(checkbox);
    expect(dialog.queryByRole('textbox', { name: 'Save name' })).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Restore #2' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes[0].body).toHaveProperty('preRestoreSaveName');
    expect(writes[1].body).not.toHaveProperty('preRestoreSaveName');
  });

  test('Save now captures a distinct named manual save without changing the startup target', async () => {
    render(<ConfirmHost />);
    openTab('saves&section=manual');
    const current = within(await screen.findByRole('region', { name: 'Current world' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save now' }));
    const name = (await screen.findByRole('textbox', { name: 'Name of the manual save' })) as HTMLInputElement;
    expect(name.value).toMatch(/^world-/);
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    fireEvent.change(name, { target: { value: 'world' } });
    expect((await screen.findByRole('alert')).textContent).toMatch(/already exists/i);
    expect(save.disabled).toBe(true);
    expect(writes).toEqual([]);
    fireEvent.change(name, { target: { value: 'before-trains' } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    const row = (await screen.findByText('before-trains')).closest('tr')!;
    expect(within(row).getByText('Manual save')).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Restore' })).toBeTruthy();
    expect(current.getByText('Resumes on next start.')).toBeTruthy();
    expect(writes).toEqual([{ method: 'POST', url: '/api/servers/nauvis/saves/capture', body: { name: 'before-trains' } }]);
  });

  test('the running server shows its current save without next-start text', async () => {
    running = true;
    openTab('saves');
    const card = within(await screen.findByRole('region', { name: 'Current world' }));
    expect(card.getByText('Autosave #6')).toBeTruthy();
    expect(card.queryByText('Latest autosave')).toBeNull();
    expect(card.queryByText(/next start/i)).toBeNull();
    expect(card.queryByRole('link')).toBeNull();
  });

  test('uploading adds a library entry without switching worlds', async () => {
    openTab('saves&section=manual');
    const current = within(await screen.findByRole('region', { name: 'Current world' }));
    expect(await current.findByText('Autosave #6')).toBeTruthy();
    expect(current.getByText('Resumes on next start.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Upload save ZIP'), {
      target: { files: [new File(['world'], 'rail-world.zip')] },
    });
    const row = (await screen.findByText('rail-world')).closest('tr')!;
    expect(within(row).queryByText(/loads on next start/i)).toBeNull();
    expect(current.getByText('Autosave #6')).toBeTruthy();
    expect(writes).toEqual([{ method: 'POST', url: '/api/servers/nauvis/saves' }]);
  });

  test('cancelling replacement of the configured startup save preserves it', async () => {
    selected = 'world';
    render(<ConfirmHost />);
    openTab('saves&section=manual');
    const input = await screen.findByLabelText('Upload save ZIP');
    fireEvent.change(input, { target: { files: [new File(['upload'], ' world.ZIP ')] } });
    expect(await screen.findByText('Replace “world” with this upload?')).toBeTruthy();
    expect(screen.getByText(/next start/i, { selector: '.small.muted' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(writes).toEqual([]);
  });

  test('a native autosave slot must be renamed before uploading', async () => {
    openTab('saves&section=manual');
    const input = await screen.findByLabelText('Upload save ZIP');
    fireEvent.change(input, { target: { files: [new File(['upload'], '_autosave1.ZIP')] } });
    expect((await screen.findByRole('alert')).textContent).toMatch(/rename.*autosave/i);
    expect(writes).toEqual([]);
  });

  test('restoring an older checkpoint changes Current Save until a new autosave arrives', async () => {
    openTab('saves');
    const current = within(await screen.findByRole('region', { name: 'Current world' }));
    expect(current.getByText('Autosave #6')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Restore #2' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Restore #2' }));
    expect(await current.findByText('Autosave #2')).toBeTruthy();

    history.checkpoints.unshift({ serial: 7, runId: 4, createdAt: date(4), available: true, holds: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await current.findByText('Autosave #7')).toBeTruthy();
    expect(current.queryByText('Resumes on next start.')).toBeNull();
  });

  test('uses the restored checkpoint as the endpoint until the new run produces an autosave', async () => {
    history.runs.unshift({ id: 4, startedAt: date(4), source: 'Autosave #3', sourceSerial: 3, previousSerial: 6 });
    openTab('saves');
    const current = within(await screen.findByRole('region', { name: 'Current world' }));
    expect(await current.findByText('Autosave #3')).toBeTruthy();
    expect(screen.queryByText('world')).toBeNull();
    const historyLink = await screen.findByRole('link', { name: '2 forks are kept from earlier restores' });
    expect(screen.getByRole('link', { name: 'Download #2' }).getAttribute('href')).toBe('/api/servers/nauvis/history/2/download');
    fireEvent.click(await screen.findByRole('button', { name: 'Restore #2' }));
    const dialog = within(screen.getByRole('dialog'));
    // The restored checkpoint counts as where this run left off, until it makes an autosave.
    expect(dialog.getByRole('radio', { name: /Keep them as a fork/ })).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(historyLink);
    const timeline = await openTimeline();
    expect(await within(timeline).findByText(/no autosaves yet/i)).toBeTruthy();
  });
});

describe('forks from a library restore', () => {
  test('restoring a save asks about the autosaves made since it, and can leave them to age out', async () => {
    saveNames.push('trains');
    openTab('saves&section=manual');
    // "trains" was saved on day 1; this run's autosaves #5 and #6 are from day 3.
    const row = (await screen.findByText('trains')).closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Restore' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(/2 autosaves from this run are newer/)).toBeTruthy();
    fireEvent.click(dialog.getByRole('radio', { name: /Don.t keep them/ }));
    fireEvent.click(dialog.getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(writes[writes.length - 1]?.body).toEqual({ keepFork: false }));
  });
});
