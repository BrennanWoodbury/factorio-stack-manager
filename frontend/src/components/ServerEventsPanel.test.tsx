import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ServerEventsPanel } from './ServerEventsPanel';

const api = vi.hoisted(() => ({ serverEvents: vi.fn(), restarts: vi.fn().mockResolvedValue({ pending: {}, events: [] }) }));
vi.mock('../api', () => ({ api }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const events = [
  { id: 'e3', at: '2026-12-01T10:00:00Z', kind: 'restore', message: 'Restored backup b1.', by: 'Admin' },
  { id: 'e2', at: '2026-12-01T09:00:00Z', kind: 'settings', message: 'Changed name.', by: 'API key "bot"' },
  { id: 'e1', at: '2026-12-01T08:00:00Z', kind: 'start', message: 'Started.', by: 'FSM' },
];

test('lists what happened, newest first, with who did it, and can show one kind', async () => {
  api.serverEvents.mockResolvedValue({ events });
  render(<ServerEventsPanel id="s" />);
  const list = within(await screen.findByRole('region', { name: 'History' }));
  expect(screen.getByRole('heading', { name: 'History' })).toBeTruthy();
  expect(await list.findByText('Restored backup b1.')).toBeTruthy();
  expect(list.getAllByRole('row').map((r) => r.textContent)).toEqual([
    expect.stringMatching(/Restore.*Restored backup b1\..*Admin/),
    expect.stringMatching(/Settings.*Changed name\..*API key "bot"/),
    expect.stringMatching(/Start.*Started\..*FSM/),
  ]);
  fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'lifecycle' } });
  expect(list.getAllByRole('row')).toHaveLength(1);
  expect(list.getByText('Started.')).toBeTruthy();
});

test('says so when nothing has happened yet', async () => {
  api.serverEvents.mockResolvedValue({ events: [] });
  render(<ServerEventsPanel id="s" />);
  expect(await screen.findByText('Nothing has happened to this server yet.')).toBeTruthy();
});
