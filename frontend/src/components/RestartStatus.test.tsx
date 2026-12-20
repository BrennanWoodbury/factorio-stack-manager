import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RestartAllButton, RestartStatus } from './RestartStatus';
import { refreshRestarts } from '../useRestarts';
import { clearHistory, getHistory } from '../ui';

const api = vi.hoisted(() => ({
  restarts: vi.fn(), restartNow: vi.fn(async () => {}), delayRestart: vi.fn(async () => {}), cancelRestart: vi.fn(async () => {}),
  restartAllPending: vi.fn(async () => ({ count: 1 })),
}));
vi.mock('../api', () => ({ api }));

const has = (p: object | null, events: object[] = []) =>
  api.restarts.mockResolvedValue({ pending: p ? { s: { reasons: ['Whitelist changed'], state: 'pending', at: null, error: null, ...p } } : {}, events });
const load = () => act(() => refreshRestarts());

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  clearHistory();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test('nothing shows when no restart is needed', async () => {
  has(null);
  const { container } = render(<><RestartStatus id="s" /><RestartAllButton /></>);
  await load();
  expect(container.textContent).toBe('');
});

test('a pending restart says why and can be done now', async () => {
  has({});
  render(<RestartStatus id="s" />);
  await load();
  expect(screen.getByText('Restart pending')).toBeTruthy();
  expect(screen.getByText('Whitelist changed')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Restart now' }));
  await waitFor(() => expect(api.restartNow).toHaveBeenCalledWith('s'));
});

test('a countdown can be delayed or canceled', async () => {
  has({ state: 'counting', at: new Date(Date.now() + 61_000).toISOString() });
  render(<RestartStatus id="s" />);
  await load();
  expect(screen.getByRole('status').textContent).toMatch(/Restarts in 1:0[01]/);
  fireEvent.click(screen.getByRole('button', { name: 'Delay 15 min' }));
  await waitFor(() => expect(api.delayRestart).toHaveBeenCalledWith('s'));
  await waitFor(() => expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(api.cancelRestart).toHaveBeenCalledWith('s'));
});

test('a failed restart shows the reason and Try again', async () => {
  has({ state: 'failed', error: 'mods are broken' });
  render(<RestartStatus id="s" />);
  await load();
  expect(screen.getByText('mods are broken')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
});

test('restart all asks first', async () => {
  has({});
  render(<RestartAllButton />);
  await load();
  fireEvent.click(screen.getByRole('button', { name: 'Restart all pending (1)' }));
  expect(api.restartAllPending).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Restart all' }));
  await waitFor(() => expect(api.restartAllPending).toHaveBeenCalled());
});

test('only new events go in the bell, once', async () => {
  const e = (id: number, kind: string) => ({ id, serverId: 's', server: 'Srv', at: '', kind, message: kind });
  // Earlier tests may have left a place in memory.
  localStorage.setItem('restart-events-seen', '4');
  has(null, []);
  await load();
  expect(getHistory()).toEqual([]);
  has(null, [e(5, 'failed')]);
  await load();
  expect(api.restarts).toHaveBeenLastCalledWith({ after: 4 });
  expect(getHistory().map((n) => [n.message, n.kind])).toEqual([['Srv: failed', 'error']]);
  expect(localStorage.getItem('restart-events-seen')).toBe('5');
});

test('two checks at once tell about an event once', async () => {
  localStorage.setItem('restart-events-seen', '5');
  has(null, [{ id: 6, serverId: 's', server: 'Srv', at: '', kind: 'restarted', message: 'Restarted.' }]);
  await act(async () => void (await Promise.all([refreshRestarts(), refreshRestarts()])));
  expect(getHistory()).toHaveLength(1);
});
