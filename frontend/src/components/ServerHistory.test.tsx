import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ServerDetail } from './ServerDetail';

const date = (day: number) => `2026-08-0${day}T12:00:00Z`;
const fixture = () => ({
  keep: 4,
  pendingSource: 'Evening backup',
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
let writes: { method: string; url: string; body?: unknown }[];

function openTab(tab: string) {
  return render(<MemoryRouter initialEntries={[`/servers/nauvis?tab=${tab}`]}
    future={{ v7_relativeSplatPath: true, v7_startTransition: true }}>
    <ServerDetail id="nauvis" onBack={vi.fn()} />
  </MemoryRouter>);
}

beforeEach(() => {
  history = fixture();
  writes = [];
  vi.stubGlobal('fetch', async (url: string, request: RequestInit) => {
    const method = request.method ?? 'GET';
    if (method !== 'GET') writes.push({ method, url, ...(request.body && { body: JSON.parse(String(request.body)) }) });
    if (method === 'DELETE') {
      const checkpoint = history.checkpoints.find(c => c.serial === 2)!;
      checkpoint.holds = checkpoint.holds.filter(id => id !== 3);
    }
    let result: unknown;
    if (url.includes('/history')) result = history;
    else if (url.endsWith('/status')) result = { id: 'nauvis', status: 'stopped', running: false };
    else if (url.endsWith('/saves')) result = { selected: 'world', saves: ['world', '_autosave1', '_AutoSave1'].map(name => ({ name, sizeBytes: 42, modifiedAt: date(1) })) };
    else if (url.endsWith('/backups')) result = { backups: [] };
    else if (url.endsWith('/defaults')) result = { defaults: null };
    else if (url.endsWith('/servers/nauvis')) result = { server: { id: 'nauvis', name: 'Nauvis', saveName: 'world', status: 'stopped' } };
    else throw new Error(`Unexpected request ${method} ${url}`);
    return Response.json(result);
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('server history', () => {
  test('opens the current run, lists older runs and keeps expired checkpoints in the timeline', async () => {
    openTab('history');
    await screen.findByRole('heading', { name: 'Retained saves' });
    const current = (await screen.findByText(/current run/i)).closest('details')!;
    expect(current.open).toBe(true);
    expect(screen.getByText(/queued for next start.*Evening backup/i)).toBeTruthy();
    expect(current.textContent).toMatch(/previous.*#4/i);
    expect(current.textContent).toMatch(/produced.*#5.*#6/i);
    expect(current.textContent).toMatch(/retained by this restore.*#3, #2/i);
    const original = screen.getByText(/original run/i).closest('details')!;
    expect(original.open).toBe(false);
    fireEvent.click(original.querySelector('summary')!);
    expect(await within(original).findByText(/zip expired/i)).toBeTruthy();
    expect(within(original).queryByRole('button', { name: 'Restore #1' })).toBeNull();
  });

  test.each([
    ['endpoints', [6, 2]],
    ['all', [6, 5, 2]],
    ['custom', [5]],
    ['normal', []],
  ] as const)('restores with the %s retention choice and the reviewed history version', async (mode, retain) => {
    openTab('saves');
    fireEvent.click(await screen.findByRole('button', { name: 'Restore #2' }));
    const dialog = within(screen.getByRole('dialog'));
    expect((dialog.getByRole('radio', { name: /endpoints/i }) as HTMLInputElement).checked).toBe(true);
    if (mode !== 'endpoints') fireEvent.click(dialog.getByRole('radio', { name: new RegExp(mode, 'i') }));
    if (mode === 'custom') {
      for (const box of dialog.getAllByRole('checkbox') as HTMLInputElement[]) {
        const wanted = box.labels![0].textContent?.includes('#5');
        if (box.checked !== wanted) fireEvent.click(box);
      }
    }
    if (mode === 'normal') {
      expect(dialog.getByText(/#6.*4 more autosaves.*#10/i)).toBeTruthy();
      expect(dialog.getByText(/newest 4/i)).toBeTruthy();
      expect(dialog.getByText(/#2.*retained.*restore/i)).toBeTruthy();
    }
    fireEvent.click(dialog.getByRole('button', { name: 'Restore #2' }));
    await waitFor(() => expect(writes).toEqual([{
      method: 'POST', url: '/api/servers/nauvis/history/2/restore',
      body: { retain, expectedRunId: 3, expectedLatest: 6, expectedKeep: 4,
        expectedEndpointHolds: [{ serial: 6, holds: [] }, { serial: 2, holds: [2, 3] }],
      },
    }]));
  });

  test('releases one restore’s hold and explains the effect of releasing the remaining hold', async () => {
    openTab('history');
    const retained = within(await screen.findByRole('region', { name: 'Retained saves' }));
    expect(retained.queryByRole('button', { name: /release #2.*run 3/i })).toBeNull();
    expect(await retained.findByRole('button', { name: 'Restore #2' })).toBeTruthy();
    fireEvent.click(retained.getByRole('button', { name: 'Manage #2' }));
    fireEvent.click(retained.getByRole('button', { name: /release #2.*run 3/i }));
    let dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(/still retained/i).textContent).toContain(new Date(date(2)).toLocaleString());
    fireEvent.click(dialog.getByRole('button', { name: /release hold/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toEqual([{ method: 'DELETE', url: '/api/servers/nauvis/history/2/holds/3',
      body: { expectedHolds: [2, 3], expectedLatest: 6, expectedKeep: 4 },
    }]);
    fireEvent.click(retained.getByRole('button', { name: /release #2.*run 2/i }));
    dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(/zip.*immediately/i)).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Release and delete ZIP' })).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(retained.getByRole('button', { name: 'Manage #3' }));
    fireEvent.click(retained.getByRole('button', { name: /release #3.*run 3/i }));
    expect(within(screen.getByRole('dialog')).getByText(/1 more autosave.*#7/i)).toBeTruthy();
  });

  test('uses the restored checkpoint as the endpoint until the new run produces an autosave', async () => {
    history.runs.unshift({ id: 4, startedAt: date(4), source: 'Autosave #3', sourceSerial: 3, previousSerial: 6 });
    openTab('saves');
    expect(await screen.findByText('world')).toBeTruthy();
    const historyLink = await screen.findByRole('link', { name: 'View 2 retained saves' });
    expect(screen.getByRole('link', { name: 'Download #2' }).getAttribute('href')).toBe('/api/servers/nauvis/history/2/download');
    fireEvent.click(await screen.findByRole('button', { name: 'Restore #2' }));
    expect(screen.queryByText('_autosave1')).toBeNull();
    expect(screen.getByText('_AutoSave1')).toBeTruthy();
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByRole('radio', { name: /endpoints.*#3.*#2/i })).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(historyLink);
    expect(await screen.findByText(/no autosaves yet/i)).toBeTruthy();
  });
});
