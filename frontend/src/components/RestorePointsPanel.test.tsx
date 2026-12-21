import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { RestorePointsView, Server } from '../types';
import { RestorePointsPanel } from './RestorePointsPanel';
import { ConfirmHost } from './ConfirmHost';
import { MemoryRouter } from 'react-router-dom';

const api = vi.hoisted(() => ({
  restorePoints: vi.fn(),
  restorePoint: vi.fn(),
  undoRestore: vi.fn(),
  uploadPoint: vi.fn(),
  newWorldTree: vi.fn(),
  keepAutosave: vi.fn(),
  pinAutosave: vi.fn(),
  updatePoint: vi.fn(),
  setRun: vi.fn(),
  setTree: vi.fn(),
  branchSummary: vi.fn(),
  deleteBranch: vi.fn(),
  treeSummary: vi.fn(),
  deleteTree: vi.fn(),
  keepOnlyThisBranch: vi.fn(),
  captureSave: vi.fn(),
  deleteSave: vi.fn(),
  importTimeline: vi.fn(),
  exportTimelineUrl: (id: string, tree: number) => `/export/${id}/${tree}`,
  downloadSaveUrl: (id: string, name: string) => `/saves/${id}/${name}`,
  downloadCheckpointUrl: (id: string, serial: number) => `/history/${id}/${serial}`,
}));
vi.mock('../api', () => ({ api }));

const facts = (over = {}) => ({ sizeBytes: 1_000_000, modifiedAt: '2026-12-01T10:00:00Z', version: '2.1.25', ticks: 216_000, mods: 2, missingMods: [], problem: null, ...over });
const at = (h: number) => `2026-12-0${h}T12:00:00Z`;

/**
 * Two trees. The original world: its first run (autosaves #1, #2), and a run restored from #2
 * (autosave #3, being played), plus a Save now point in it. And an upload, a timeline of its own.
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
      { id: 2, treeId: 1, name: '', note: 'after biters', startedAt: at(3), source: 'Autosave #2', sourceSerial: 2, previousSerial: 2 },
      { id: 1, treeId: 1, name: '', note: '', startedAt: at(1), source: 'Original run', sourceSerial: null, previousSerial: null },
    ],
    autosaves: [
      { serial: 3, runId: 2, createdAt: at(3), available: true, holds: [], pinned: false, ...facts() },
      { serial: 2, runId: 1, createdAt: at(2), available: true, holds: [], pinned: false, ...facts() },
      { serial: 1, runId: 1, createdAt: at(1), available: true, holds: [], pinned: false, ...facts({ problem: 'Saved in Factorio 2.1.26; this server runs 2.1.25.' }) },
    ],
    points: [
      { name: 'before-rails', kind: 'saved', tree: 1, run: 2, after: 3, note: 'rails next', at: at(3), ...facts() },
      { name: 'friends', kind: 'uploaded', tree: 2, run: null, after: null, note: '', at: at(4), ...facts() },
    ],
    undo: null,
    prune: { runs: 0, autosaves: 0, points: [], bytes: 0, merges: 0, plan: '' },
    diskBytes: 5_000_000,
    ...over,
  };
}

const server = { id: 's1', name: 'Nauvis', status: 'running', updatedAt: 'x' } as Server;

async function show(v = view(), running = true, at = '/servers/s1?tab=saves') {
  api.restorePoints.mockResolvedValue(v);
  render(<MemoryRouter initialEntries={[at]}><ConfirmHost /><RestorePointsPanel server={server} running={running} onChanged={vi.fn()} /></MemoryRouter>);
  await screen.findByRole('navigation', { name: 'Timelines and branches' });
}

const branches = () => within(screen.getByRole('navigation', { name: 'Timelines and branches' }));
const saves = () => within(screen.getByRole('list', { name: 'Saves' }));
const dialog = () => within(screen.getByRole('dialog'));
const open = (name: RegExp) => fireEvent.click(saves().getByRole('button', { name }));

beforeEach(() => {
  for (const fn of Object.values(api)) if (typeof fn === 'function' && 'mockReset' in fn) fn.mockReset();
});
afterEach(() => cleanup());

test('branches on the left, the one being played picked; its saves on the right, newest first, without buttons', async () => {
  await show();
  const card = within(await screen.findByRole('region', { name: 'Current world' }));
  expect(card.getByText(/world · in Original world · saved .* · Factorio 2\.1\.25 · 1h 0m played · 1 MB/)).toBeTruthy();
  const timelines = branches().getAllByRole('region').map((r) => r.getAttribute('aria-label'));
  expect(timelines).toEqual(['Timeline Original world', 'Timeline Uploaded friends']);
  const items = branches().getAllByRole('button').map((b) => b.textContent);
  expect(items).toEqual(['Original worldMade with the server · 2 branches', 'Start', 'Restored from Autosave #2Playing', 'Uploaded friendsUploaded · not played yet']);
  expect(screen.getByRole('heading', { name: 'Restored from Autosave #2' })).toBeTruthy();
  expect(saves().getAllByRole('button').map((b) => b.querySelector('.save-row-name')?.textContent?.trim())).toEqual(['Autosave #3', 'Savedbefore-rails'.replace('Saved', 'Saved ')]);
  expect(saves().queryByRole('button', { name: /Restore|Delete|Download/ })).toBeNull();

  fireEvent.click(branches().getByRole('button', { name: 'Start' }));
  expect(saves().getAllByRole('button').map((b) => b.querySelector('.save-row-name')?.textContent?.trim())).toEqual(['Autosave #2', 'Autosave #1']);
  expect(saves().getByText('branch Restored from Autosave #2 starts here')).toBeTruthy();
});

test('a save opens its details; Restore asks why, then restores against the view it showed', async () => {
  await show();
  api.restorePoint.mockResolvedValue({ kept: 'before-restore-x', run: 3, view: view() });
  await open(/Autosave #3/);
  expect(dialog().getByText('Restored from Autosave #2')).toBeTruthy();
  fireEvent.click(dialog().getByRole('button', { name: 'Restore…' }));
  expect(await screen.findByText('Starts a new branch from it. Nothing has been autosaved since, so nothing stays behind.')).toBeTruthy();
  expect(screen.getByText(/The server stops, saving its world, then starts on it\./)).toBeTruthy();
  fireEvent.click(dialog().getByRole('button', { name: 'Restore' }));
  expect(api.restorePoint).not.toHaveBeenCalled();
  fireEvent.change(dialog().getByLabelText('Why go back?'), { target: { value: 'biters wrecked the north wall' } });
  fireEvent.click(dialog().getByRole('button', { name: 'Restore' }));
  await waitFor(() => expect(api.restorePoint).toHaveBeenCalledWith('s1', { serial: 3 }, 'biters wrecked the north wall', { tree: 1, run: 2 }));
});

test('a save this server can\'t load says why, and Restore is off', async () => {
  await show();
  fireEvent.click(branches().getByRole('button', { name: 'Start' }));
  await open(/Autosave #1/);
  expect(dialog().getByRole('alert').textContent).toBe('Can\'t be restored here: Saved in Factorio 2.1.26; this server runs 2.1.25.');
  expect((dialog().getByRole('button', { name: 'Restore…' }) as HTMLButtonElement).disabled).toBe(true);
});

test('a save outside any timeline, such as an old backup, is listed as a save and downloads as one', async () => {
  await show(view({ points: [...view().points, { name: 'world__auto-2026', kind: 'old-scheduled', tree: null, run: null, after: null, note: '', at: at(1), ...facts() }] }));
  fireEvent.click(branches().getByRole('button', { name: /Not in a timeline yet \(1\)/ }));
  expect(screen.getByText('Saves not in a timeline. Restoring one starts a timeline of its own.')).toBeTruthy();
  await open(/world__auto-2026/);
  expect(dialog().getByText('Old scheduled backup')).toBeTruthy();
  expect(dialog().getByRole('link', { name: 'Download' }).getAttribute('href')).toBe('/saves/s1/world__auto-2026');
});

test('a save\'s details rename it, change its note, and delete it, apart from the rest', async () => {
  await show();
  api.updatePoint.mockResolvedValue(view());
  api.deleteSave.mockResolvedValue(undefined);
  await open(/before-rails/);
  expect(dialog().getByText('rails next')).toBeTruthy();
  fireEvent.click(dialog().getByRole('button', { name: 'Change note' }));
  fireEvent.change(await screen.findByLabelText('Note'), { target: { value: '' } });
  fireEvent.click(dialog().getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.updatePoint).toHaveBeenCalledWith('s1', 'before-rails', { note: '' }));

  await open(/before-rails/);
  fireEvent.click(dialog().getByRole('button', { name: 'Rename' }));
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'pre-rails' } });
  fireEvent.click(dialog().getByRole('button', { name: 'Rename' }));
  await waitFor(() => expect(api.updatePoint).toHaveBeenCalledWith('s1', 'before-rails', { name: 'pre-rails' }));
});

test('Undo shows right after a restore and puts the old world back', async () => {
  await show(view({ undo: { point: 'before-restore-2026-12-07-1900' } }));
  api.undoRestore.mockResolvedValue({ kept: null, run: 1, view: view() });
  fireEvent.click(await screen.findByRole('button', { name: 'Undo restore' }));
  expect(await screen.findByText(/Puts back the world it replaced \(before-restore-2026-12-07-1900\)/)).toBeTruthy();
  fireEvent.click(dialog().getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(api.undoRestore).toHaveBeenCalledWith('s1'));
});

test('an upload can wait as its own timeline or be played straight away, which needs a reason', async () => {
  await show();
  api.uploadPoint.mockResolvedValue({ name: 'base', tree: 3, view: view() });
  fireEvent.click(await screen.findByRole('button', { name: 'Add timeline' }));
  fireEvent.click(dialog().getByRole('button', { name: /^Upload a save/ }));
  const file = new File(['zip'], 'base.zip');
  fireEvent.change(screen.getByLabelText('Upload save ZIP'), { target: { files: [file] } });
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('base');
  expect((screen.getByRole('button', { name: 'Switch to it now' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
  await waitFor(() => expect(api.uploadPoint).toHaveBeenCalledWith('s1', file, 'base', false, undefined));
});

test('branch settings name the branch and its timeline; a branch off the path to now can be deleted', async () => {
  await show(view({ currentRun: 1 }));
  api.setRun.mockResolvedValue(view({ currentRun: 1 }));
  api.setTree.mockResolvedValue(view({ currentRun: 1 }));
  api.branchSummary.mockResolvedValue({ runs: 1, autosaves: 1, points: ['before-rails'], bytes: 2_000_000 });
  api.deleteBranch.mockResolvedValue({ summary: {}, view: view() });
  fireEvent.click(branches().getByRole('button', { name: 'Restored from Autosave #2' }));
  fireEvent.click(screen.getByRole('button', { name: 'Branch settings' }));
  fireEvent.change(dialog().getByLabelText('Branch name'), { target: { value: 'West expansion' } });
  fireEvent.change(dialog().getByLabelText('Timeline name'), { target: { value: 'Main base' } });
  fireEvent.click(dialog().getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.setRun).toHaveBeenCalledWith('s1', 2, { name: 'West expansion', note: 'after biters' }));
  await waitFor(() => expect(api.setTree).toHaveBeenCalledWith('s1', 1, { name: 'Main base', note: 'since launch' }));

  fireEvent.click(screen.getByRole('button', { name: 'Branch settings' }));
  fireEvent.click(dialog().getByRole('button', { name: 'Delete this branch…' }));
  expect(await screen.findByText('This deletes:')).toBeTruthy();
  expect(screen.getByText('1 save: before-rails')).toBeTruthy();
  fireEvent.click(dialog().getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(api.deleteBranch).toHaveBeenCalledWith('s1', 2));

  fireEvent.click(branches().getByRole('button', { name: /^Start/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Branch settings' }));
  expect(dialog().queryByRole('button', { name: 'Delete this branch…' }), 'the branch being played can\'t be deleted').toBeNull();
});

test('an autosave can be pinned from its details so it never ages out, and a pinned one is never folded away', async () => {
  await show();
  api.pinAutosave.mockResolvedValue(view());
  open(/Autosave #3/);
  expect(dialog().queryByText(/Mods/)).toBeNull();
  fireEvent.click(dialog().getByRole('button', { name: 'Pin' }));
  await waitFor(() => expect(api.pinAutosave).toHaveBeenCalledWith('s1', 3, true));
});

test('a branch shows its newest autosaves; older ones open on request, and one a branch came from always shows', async () => {
  const base = view();
  const autosaves = [9, 8, 7, 6, 5, 4, 3, 2].map((serial) => ({ serial, runId: 1, createdAt: `2026-12-01T1${serial}:00:00Z`, available: true, holds: [], pinned: false, ...facts() }));
  await show(view({ currentRun: 1, runs: [{ ...base.runs[0], sourceSerial: 2, source: 'Autosave #2' }, base.runs[1]], autosaves, points: [] }));
  const names = () => saves().getAllByRole('button').map((b) => b.querySelector('.save-row-name')?.textContent?.trim());
  expect(names()).toEqual(['Autosave #9', 'Autosave #8', 'Autosave #7', 'Autosave #6', 'Autosave #5', 'Autosave #2']);
  fireEvent.click(screen.getByRole('button', { name: 'Show 2 older autosaves' }));
  expect(names()).toHaveLength(8);
});

test('on a branch, the Current world card offers to keep only it, saying what goes', async () => {
  await show(view({ prune: { runs: 1, autosaves: 3, points: ['east-save'], bytes: 3_000_000, merges: 1, plan: 'p1' } }));
  api.keepOnlyThisBranch.mockResolvedValue({ summary: {}, view: view() });
  const card = within(await screen.findByRole('region', { name: 'Current world' }));
  fireEvent.click(card.getByRole('button', { name: 'Keep only this branch' }));
  expect(await screen.findByText(/^First the world is saved as it is now \(kept-\d{4}-\d\d-\d\d\), in this branch\. Then everything in this timeline that isn't on the path to it is deleted:$/)).toBeTruthy();
  expect(screen.getByText('3 autosaves')).toBeTruthy();
  expect(screen.getByText('1 save: east-save')).toBeTruthy();
  expect(screen.getByText('The earlier branch on the path merges into this one, so the timeline has one branch.')).toBeTruthy();
  fireEvent.click(dialog().getByRole('button', { name: 'Keep only this branch' }));
  await waitFor(() => expect(api.keepOnlyThisBranch).toHaveBeenCalledWith('s1', 'p1'));
});

test('when the saves changed since Keep only this branch was opened, nothing goes: it asks again with what goes now', async () => {
  await show(view({ prune: { runs: 0, autosaves: 1, points: ['before-restore-a'], bytes: 1_600_000, merges: 0, plan: 'old' } }));
  const changed = 'The saves changed since you looked, so nothing was deleted. Check what Keep only this branch deletes now.';
  api.keepOnlyThisBranch.mockRejectedValueOnce(Object.assign(new Error(changed), { status: 409, code: 'HISTORY_CHANGED' }));
  api.restorePoints.mockResolvedValue(view({ prune: { runs: 1, autosaves: 5, points: ['SaveFromOtherTab', 'before-restore-b'], bytes: 5_700_000, merges: 0, plan: 'new' } }));
  api.keepOnlyThisBranch.mockResolvedValueOnce({ summary: {}, view: view() });
  const card = within(await screen.findByRole('region', { name: 'Current world' }));
  fireEvent.click(card.getByRole('button', { name: 'Keep only this branch' }));
  fireEvent.click(dialog().getByRole('button', { name: 'Keep only this branch' }));
  await waitFor(() => expect(api.keepOnlyThisBranch).toHaveBeenCalledWith('s1', 'old'));
  expect(await screen.findByText(changed)).toBeTruthy();
  expect(dialog().getByText('5 autosaves')).toBeTruthy();
  expect(dialog().getByText('2 saves: SaveFromOtherTab, before-restore-b')).toBeTruthy();
  expect(api.keepOnlyThisBranch).toHaveBeenCalledTimes(1);
  fireEvent.click(dialog().getByRole('button', { name: 'Keep only this branch' }));
  await waitFor(() => expect(api.keepOnlyThisBranch).toHaveBeenLastCalledWith('s1', 'new'));
});

test('with nothing besides the branch, there is no Keep only this branch', async () => {
  await show();
  const card = within(await screen.findByRole('region', { name: 'Current world' }));
  expect(card.queryByRole('button', { name: 'Keep only this branch' })).toBeNull();
});

test('a timeline not played yet has its own settings: its name, note, and deleting it', async () => {
  await show();
  api.setTree.mockResolvedValue(view());
  api.treeSummary.mockResolvedValue({ runs: 0, autosaves: 0, points: ['friends'], bytes: 1_000_000 });
  fireEvent.click(branches().getByRole('button', { name: /^Uploaded friends/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Timeline settings' }));
  expect(dialog().queryByLabelText('Branch name')).toBeNull();
  fireEvent.change(dialog().getByLabelText('Timeline name'), { target: { value: 'Blueprints' } });
  fireEvent.click(dialog().getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.setTree).toHaveBeenCalledWith('s1', 2, { name: 'Blueprints', note: '' }));
  fireEvent.click(screen.getByRole('button', { name: 'Timeline settings' }));
  expect(dialog().getByRole('button', { name: /^Delete the timeline/ })).toBeTruthy();
});

test('a timeline is exported from its settings; one with no file yet can\'t be', async () => {
  await show();
  fireEvent.click(branches().getByRole('button', { name: /^Uploaded friends/ }));
  expect(screen.getByRole('link', { name: 'Export timeline' }).getAttribute('href'), 'beside Timeline settings').toBe('/export/s1/2');
  fireEvent.click(screen.getByRole('button', { name: 'Timeline settings' }));
  expect(dialog().getByRole('link', { name: 'Export timeline' }).getAttribute('href'), 'and in them').toBe('/export/s1/2');
  cleanup();

  // A new world being played, before its first autosave: nothing to put in a file.
  await show(view({
    currentTree: 3, currentRun: 5,
    trees: [{ id: 3, name: 'Fresh', origin: 'new-world', note: '', createdAt: at(5) }, ...view().trees],
    runs: [{ id: 5, treeId: 3, name: '', note: '', startedAt: at(5), source: 'Start', sourceSerial: null, previousSerial: null }, ...view().runs],
  }));
  expect((screen.getByRole('button', { name: 'Export timeline' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Timeline settings' }));
  const off = dialog().getByRole('button', { name: 'Export timeline' }) as HTMLButtonElement;
  expect(off.disabled, 'running, so the world can\'t go in yet').toBe(true);
});

test('Import adds a timeline from an export and shows it', async () => {
  await show();
  const imported = view({ trees: [{ id: 9, name: 'From Sam', origin: 'imported', note: '', createdAt: at(5) }, ...view().trees] });
  api.importTimeline.mockResolvedValue({ tree: 9, name: 'From Sam', view: imported });
  fireEvent.click(screen.getByRole('button', { name: 'Add timeline' }));
  expect(dialog().getAllByRole('button').map((b) => b.querySelector('strong')?.textContent).filter(Boolean)).toEqual(['Upload a save', 'New world', 'Import a timeline']);
  fireEvent.click(dialog().getByRole('button', { name: /^Import a timeline/ }));
  expect((dialog().getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled).toBe(true);
  const file = new File(['zip'], 'sam.fsm-timeline.zip');
  fireEvent.change(dialog().getByLabelText('Timeline export (.zip)'), { target: { files: [file] } });
  fireEvent.click(dialog().getByRole('button', { name: 'Import' }));
  await waitFor(() => expect(api.importTimeline).toHaveBeenCalledWith('s1', file));
  expect(await screen.findByRole('heading', { name: 'From Sam' })).toBeTruthy();
});

test('a timeline with one branch shows as the timeline itself, with timeline settings', async () => {
  const base = view();
  await show(view({ currentRun: 1, runs: [base.runs[1]], autosaves: base.autosaves.filter((a) => a.runId === 1), points: [] }));
  const entries = branches().getAllByRole('button').map((b) => b.textContent);
  expect(entries[0]).toMatch(/^Original worldMade with the server · since .*Playing$/);
  expect(screen.getByRole('heading', { name: 'Original world' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Timeline settings' }));
  expect(dialog().queryByLabelText('Branch name')).toBeNull();
  expect(dialog().getByLabelText('Timeline name')).toBeTruthy();
});

test('the restore prompt says what happens to the branches', async () => {
  await show();
  fireEvent.click(branches().getByRole('button', { name: 'Start' }));
  open(/Autosave #2/);
  fireEvent.click(dialog().getByRole('button', { name: 'Restore…' }));
  expect(await screen.findByText('Starts a new branch from it. "Restored from Autosave #2" stays as it is, with all its autosaves.')).toBeTruthy();
  fireEvent.click(dialog().getByRole('button', { name: 'Cancel' }));
  fireEvent.click(branches().getByRole('button', { name: /^Uploaded friends/ }));
  open(/friends/);
  fireEvent.click(dialog().getByRole('button', { name: 'Restore…' }));
  expect(await screen.findByText('Switches to the timeline "Uploaded friends". "Original world" stays as it is, and you can come back to it.')).toBeTruthy();
});

test('the list says when this timeline\'s autosaves start ageing out', async () => {
  await show();
  expect(screen.getByText('This timeline keeps its newest 48 autosaves. It has 3, so none are deleted yet.')).toBeTruthy();
  cleanup();
  await show(view({ keep: 3 }));
  expect(screen.getByText('This timeline keeps its newest 3 autosaves. At the next autosave, the oldest (#1) will be deleted. Pin it to keep it.')).toBeTruthy();
});

test('a link from History opens that save in its branch', async () => {
  await show(view(), true, '/servers/s1?tab=saves&open=autosave%3A1');
  expect((await screen.findByRole('dialog', { name: 'Autosave #1' }))).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Start' })).toBeTruthy();
});
