import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ImageUpdateSchedulePanel } from './ImageUpdateSchedulePanel';

const apiMocks = vi.hoisted(() => ({
  getImageUpdateSchedule: vi.fn(),
  setImageUpdateSchedule: vi.fn(),
}));
vi.mock('../api', () => ({ api: apiMocks }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

test('turning off the schedule preserves its saved settings even with an unfinished edit', async () => {
  const schedule = { enabled: true, time: '22:30', timeZone: 'UTC', players: 'wait' };
  apiMocks.getImageUpdateSchedule.mockResolvedValue({ ...schedule, lastResult: null, nextCheck: null });
  apiMocks.setImageUpdateSchedule.mockResolvedValue({ ...schedule, enabled: false, lastResult: null, nextCheck: null });
  render(<ImageUpdateSchedulePanel id="server-1" />);

  fireEvent.change(await screen.findByLabelText('Daily check time'), { target: { value: '' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Keep up to date' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save update schedule' }));
  await screen.findByRole('button', { name: 'Save update schedule' });
  expect(apiMocks.setImageUpdateSchedule).toHaveBeenCalledWith('server-1', {
    enabled: false, time: '22:30', timeZone: 'UTC', players: 'wait',
  });
});

test('refreshes a scheduled check result without replacing an unsaved time change', async () => {
  const schedule = { enabled: true, time: '22:30', timeZone: 'UTC', players: 'wait' };
  apiMocks.getImageUpdateSchedule
    .mockResolvedValueOnce({ ...schedule, lastResult: null, nextCheck: '2026-12-01T22:30:00Z' })
    .mockResolvedValueOnce({ ...schedule, lastResult: 'Waiting for 3 players', nextCheck: '2026-12-01T22:35:00Z' });
  render(<ImageUpdateSchedulePanel id="server-1" />);

  const time = await screen.findByLabelText('Daily check time') as HTMLInputElement;
  fireEvent.change(time, { target: { value: '23:15' } });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
  expect(await screen.findByText(/Waiting for 3 players/)).toBeTruthy();
  expect(time.value).toBe('23:15');
});

test('keeps the chosen schedule editable after a save error', async () => {
  apiMocks.getImageUpdateSchedule.mockResolvedValue({
    enabled: true, time: '04:00', timeZone: 'UTC', players: 'wait', nextCheck: null, lastResult: null,
  });
  apiMocks.setImageUpdateSchedule.mockRejectedValue(new Error('Choose a valid IANA time zone.'));
  render(<ImageUpdateSchedulePanel id="server-1" />);

  const zone = await screen.findByLabelText('Time zone') as HTMLInputElement;
  fireEvent.change(zone, { target: { value: 'Americas/Pacific' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save update schedule' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Choose a valid IANA time zone.');
  expect(zone.value).toBe('Americas/Pacific');
});
