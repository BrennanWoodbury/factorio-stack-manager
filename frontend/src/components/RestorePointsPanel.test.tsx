import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { RestorePointsView, Server } from '../types';
import { RestorePointsPanel } from './RestorePointsPanel';
import { ConfirmHost } from './ConfirmHost';

const api = vi.hoisted(() => ({
  restorePoints: vi.fn(),
  restorePoint: vi.fn(),
  undoRestore: vi.fn(),
  uploadPoint: vi.fn(),
  newWorldTree: vi.fn(),
  keepAutosave: vi.fn(),
  setPointNote: vi.fn(),
  setRunNote: vi.fn(),
  setTree: vi.fn(),
  branchSummary: vi.fn(),
  deleteBranch: vi.fn(),
  treeSummary: vi.fn(),
  deleteTree: vi.fn(),
  captureSave: vi.fn(),
  deleteSave: vi.fn(),
  downloadSaveUrl: (id: string, name: string) => `/saves/${id}/${name}`,
  downloadCheckpointUrl: (id: string, serial: number) => `/history/${id}/${serial}`,
  downloadBackupUrl: (id: string, name: string) => `/backups/${id}/${name}`,
}));
vi.mock('../api', () => ({ api }));

const facts = (over = {}) => ({ sizeBytes: 1_000_000, modifiedAt: '2026-12-01T10:00:00Z', version: '2.1.25', ticks: 216_000, mods: 2, missingMods: [], problem: null, ...over });
const at = (h: number) => `2026-12-0${h}T12:00:00Z`;

/**
 * Two trees. The original world: its first run (autosaves #1, #2), and a run restored from #2
 * (autosave #3, being played), plus a Save now point in it. And an upload, a tree of its own.
 */
function view(over: Partial<RestorePointsView> = {}): RestorePointsView {
  return {
    keep: 48,
    currentTree: 1,
    currentRun: 2,
    world: { name: 'world', ...facts() },
    trees: [
      { id: 2, name: 'Uploaded friends', origin: 'uploaded', note: '', createdAt: at(4) },
      { id: 1, name: 'Original world', origin: 'created', note: 'since launch', createdAt: at(1) },
    ],
    runs: [
      { id: 2, treeId: 1, note: 'after biters', startedAt: at(3), source: 'Autosave #2', sourceSerial: 2, previousSerial: 2 },
      { id: 1, treeId: 1, note: '', startedAt: at(1), source: 'Original run', sourceSerial: null, previousSerial: null },
    ],
    autosaves: [
      { serial: 3, runId: 2, createdAt: at(3), available: true, holds: [], ...facts() },
      { serial: 2, runId: 1, createdAt: at(2), available: true, holds: [], ...facts() },
      { serial: 1, runId: 1, createdAt: at(1), available: true, holds: [], ...facts({ problem: 'Saved in Factorio 2.1.26; this server runs 2.1.25.' }) },
    ],
    points: [
      { name: 'before-rails', kind: 'saved', tree: 1, run: 2, after: 3, note: 'rails next', at: at(3), ...facts() },
      { name: 'friends', kind: 'uploaded', tree: 2, run: null, after: null, note: '', at: at(4), ...facts() },
    ],
    backups: [],
    undo: null,
    diskBytes: 5_000_000,
    ...over,
  };
}

const server = { id: 's1', name: 'Nauvis', status: 'running', updatedAt: 'x' } as Server;

function show(v = view(), running = true) {
  api.restorePoints.mockResolvedValue(v);
  render(<><ConfirmHost /><RestorePointsPanel server={server} running={running} onChanged={vi.fn()} /></>);
}

const rowOf = (text: string | RegExp) => screen.getAllByRole('row').find((r) => within(r).queryByText(text))!;

beforeEach(() => {
  for (const fn of Object.values(api)) if (typeof fn === 'function' && 'mockReset' in fn) fn.mockReset();
});
afterEach(() => cleanup());

test('the current world, then the tree being played, open down to the run being played', async () => {
  show();
  const card = within(await screen.findByRole('region', { name: 'Current world' }));
  expect(card.getByText(/world · tree Original world · saved .* · Factorio 2\.1\.25 · 1h 0m played · 1 MB/)).toBeTruthy();
  const rows = screen.getAllByRole('row').map((r) => r.textContent ?? '');
  const index = (s: string) => rows.findIndex((r) => r.includes(s));
  // The tree being played first, then its runs: the restored run nests under autosave #2.
  expect(index('Original world')).toBeLessThan(index('Original run'));
  expect(index('Autosave #2')).toBeLessThan(index('Restored from Autosave #2'));
  expect(index('Restored from Autosave #2')).toBeLessThan(index('Autosave #3'));
  expect(rows[index('Restored from Autosave #2')]).toContain('being played');
  expect(rows[index('before-rails')]).toContain('rails next');
  // The upload's tree starts closed: only its own line shows.
  const friendsRows = () => screen.getAllByRole('row').filter((r) => r.textContent?.includes('friends')).length;
  expect(friendsRows()).toBe(1);
  fireEvent.click(within(rowOf('Uploaded friends')).getByRole('button', { name: 'Open' }));
  expect(friendsRows()).toBe(2);
  expect(within(rowOf('Uploaded friends')).getByRole('button', { name: 'Delete tree' })).toBeTruthy();
  expect(within(rowOf('Original world')).queryByRole('button', { name: 'Delete tree' })).toBeNull();
});

test('restoring asks first, then restores against the view it showed', async () => {
  show();
  api.restorePoint.mockResolvedValue({ kept: 'before-restore-x', run: 3, view: view() });
  fireEvent.click(within(await screen.findByRole('row', { name: /^Autosave #2/ })).getByRole('button', { name: 'Restore' }));
  expect(await screen.findByText(/The server stops, saving its world, then starts on autosave #2\. The world it plays now is kept as a Before restore point/)).toBeTruthy();
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Restore' }));
  await waitFor(() => expect(api.restorePoint).toHaveBeenCalledWith('s1', { serial: 2 }, { tree: 1, run: 2 }));
});

test('a point this server can\'t load says why and can\'t be restored', async () => {
  show();
  const restore = within(await screen.findByRole('row', { name: /Autosave #1/ })).getByRole('button', { name: 'Restore' }) as HTMLButtonElement;
  expect(restore.disabled).toBe(true);
  expect(restore.title).toBe('Saved in Factorio 2.1.26; this server runs 2.1.25.');
});

test('Undo shows right after a restore and puts the old world back', async () => {
  show(view({ undo: { point: 'before-restore-2026-12-07-1900' } }));
  api.undoRestore.mockResolvedValue({ kept: null, run: 1, view: view() });
  fireEvent.click(await screen.findByRole('button', { name: 'Undo restore' }));
  expect(await screen.findByText(/Puts back the world it replaced \(before-restore-2026-12-07-1900\)/)).toBeTruthy();
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(api.undoRestore).toHaveBeenCalledWith('s1'));
});

test('an upload can wait as its own tree or be played straight away', async () => {
  show();
  api.uploadPoint.mockResolvedValue({ name: 'base', tree: 3, view: view() });
  fireEvent.click(await screen.findByRole('button', { name: 'Upload' }));
  const file = new File(['zip'], 'base.zip');
  fireEvent.change(screen.getByLabelText('Upload save ZIP'), { target: { files: [file] } });
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('base');
  fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
  await waitFor(() => expect(api.uploadPoint).toHaveBeenCalledWith('s1', file, 'base', false));
});

test('deleting a branch says what goes and the space it frees', async () => {
  // Playing the first run again: the restored run is a branch that can go.
  show(view({ currentRun: 1 }));
  api.branchSummary.mockResolvedValue({ runs: 1, autosaves: 1, points: ['before-rails'], bytes: 2_000_000 });
  api.deleteBranch.mockResolvedValue({ summary: {}, view: view() });
  fireEvent.click(within(await screen.findByRole('row', { name: /Restored from Autosave #2/ })).getByRole('button', { name: 'Delete branch' }));
  expect(await screen.findByText('This deletes 1 run, 1 autosave and 1 restore point (before-rails), freeing 2 MB. It can\'t be undone.')).toBeTruthy();
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(api.deleteBranch).toHaveBeenCalledWith('s1', 2));
  expect(within(rowOf('Original run')).queryByRole('button', { name: 'Delete branch' })).toBeNull();
});

test('an autosave can be kept as a restore point', async () => {
  show();
  api.keepAutosave.mockResolvedValue({ name: 'autosave-3', view: view() });
  fireEvent.click(within(await screen.findByRole('row', { name: /Autosave #3/ })).getByRole('button', { name: 'Keep' }));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Keep it' }));
  await waitFor(() => expect(api.keepAutosave).toHaveBeenCalledWith('s1', 3, 'autosave-3'));
});
