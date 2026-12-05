import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Server, ServerHistory } from '../types';
import { NewWorldDialog } from './NewWorldDialog';

const api = vi.hoisted(() => ({ getMapGen: vi.fn(), newWorld: vi.fn() }));
vi.mock('../api', () => ({ api }));

const server = { id: 's1', factorioTag: '2.1.24' } as Server;
const history = {
  keep: 5,
  runs: [{ id: 2, startedAt: '', source: 'Original run', sourceSerial: null, previousSerial: null }],
  checkpoints: [
    { serial: 3, runId: 2, createdAt: '2026-12-05T10:00:00Z', available: true, holds: [] },
    { serial: 2, runId: 2, createdAt: '2026-12-05T09:00:00Z', available: true, holds: [] },
    { serial: 1, runId: 1, createdAt: '2026-12-04T09:00:00Z', available: true, holds: [] },
  ],
} as ServerHistory;

beforeEach(() => {
  api.getMapGen.mockResolvedValue({ mapGen: { seed: 3178897807 }, mapSettings: null });
  api.newWorld.mockResolvedValue({ name: 'fresh' });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test('asks everything up front: what it makes, the name, starting on it and the fork', async () => {
  const done = vi.fn();
  render(<NewWorldDialog server={server} history={history} saveNames={new Set(['taken'])} running={false} onClose={() => {}} onDone={done} />);
  expect(await screen.findByText('3178897807')).toBeTruthy();
  expect(screen.getByText(/made with Factorio 2.1.24/)).toBeTruthy();
  expect(screen.getByText(/2 autosaves from this run are newer/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'taken' } });
  expect((screen.getByRole('button', { name: 'Make it and start' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'fresh' } });
  fireEvent.click(screen.getByRole('radio', { name: /Don.t keep them/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Make it and start' }));
  await waitFor(() => expect(api.newWorld).toHaveBeenCalledWith('s1', 'fresh', true, false));
  expect(done).toHaveBeenCalled();
});

test('only making it skips the fork question; a running server must stop first; no seed means a new one', async () => {
  api.getMapGen.mockResolvedValue({ mapGen: {}, mapSettings: null });
  const { rerender } = render(<NewWorldDialog server={server} history={history} saveNames={new Set()} running={false} onClose={() => {}} onDone={() => {}} />);
  expect(await screen.findByText(/with a new random seed/)).toBeTruthy();
  fireEvent.click(screen.getByLabelText('Start the server on it'));
  expect(screen.queryByRole('radio', { name: /Keep them as a fork/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'Make it' })).toBeTruthy();
  rerender(<NewWorldDialog server={server} history={history} saveNames={new Set()} running onClose={() => {}} onDone={() => {}} />);
  expect(screen.getByText(/Stop the server first/)).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Make it' }) as HTMLButtonElement).disabled).toBe(true);
});
