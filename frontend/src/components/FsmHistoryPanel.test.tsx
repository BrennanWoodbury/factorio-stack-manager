import { afterEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FsmHistoryPanel } from './FsmHistoryPanel';

const api = vi.hoisted(() => ({ notifications: vi.fn() }));
vi.mock('../api', () => ({ api }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const rows = [
  { id: 2, at: '2026-12-02T10:00:00Z', kind: 'error', message: 'Docker is down', by: 'Admin' },
  { id: 1, at: '2026-12-01T10:00:00Z', kind: 'info', message: 'Nauvis: Restarting in 5 minutes', by: 'FSM' },
];

test('lists every notification with its kind and who did it, and can show one kind', async () => {
  api.notifications.mockResolvedValue({ notifications: rows });
  render(<FsmHistoryPanel />);
  const error = (await screen.findByText('Docker is down')).closest('tr')!;
  expect(error.textContent).toContain('Error');
  expect(error.textContent).toContain('Admin');
  expect(screen.getAllByRole('row')).toHaveLength(2);
  fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'info' } });
  expect(screen.queryByText('Docker is down')).toBeNull();
  expect(screen.getByText('Nauvis: Restarting in 5 minutes')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'success' } });
  expect(screen.getByText('Nothing of this kind yet.')).toBeTruthy();
});

test('says so when there is nothing, and a new notification shows up by itself', async () => {
  vi.useFakeTimers();
  api.notifications.mockResolvedValue({ notifications: [] });
  render(<FsmHistoryPanel />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByText('No notifications yet.')).toBeTruthy();
  api.notifications.mockResolvedValue({ notifications: rows });
  await act(() => vi.advanceTimersByTimeAsync(5100));
  expect(screen.getByText('Docker is down')).toBeTruthy();
});
