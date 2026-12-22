import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render as draw, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { NotificationsCenter } from './NotificationsCenter';
import { SettingsView } from './SettingsView';
import { clearHistory, getHistory, toast, toastError, toastSuccess } from '../ui';

const api = vi.hoisted(() => ({ addNotification: vi.fn(), notifications: vi.fn(), getFactorioAccount: vi.fn(), systemStatus: vi.fn() }));
vi.mock('../api', () => ({ api }));

const render = (ui: React.ReactNode, at = '/servers') =>
  draw(<MemoryRouter initialEntries={[at]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>{ui}</MemoryRouter>);

/** Lets the clock move on: a notice is new only if it came after the bell appeared, to the millisecond. */
const tick = () => new Promise((r) => setTimeout(r, 5));

beforeEach(() => {
  api.addNotification.mockReset().mockResolvedValue(undefined);
  api.notifications.mockResolvedValue({ notifications: [] });
  api.getFactorioAccount.mockResolvedValue({ factorio: { username: 'me', hasToken: true, configured: true } });
  api.systemStatus.mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  clearHistory();
});

test('the bell counts new notices, lists them, and clears them', async () => {
  render(<NotificationsCenter />);
  expect(screen.getByRole('button', { name: 'Notifications' })).toBeTruthy();
  await tick();
  act(() => {
    toastSuccess('Saved the template');
    toastError('Docker is down');
  });
  const bell = screen.getByRole('button', { name: 'Notifications, 2 new' });
  expect(bell.querySelector('.count-badge')?.textContent).toBe('2');
  fireEvent.click(bell);
  expect(bell.querySelector('.count-badge'), 'seen, so nothing to count').toBeNull();
  expect(screen.getByText('Saved the template')).toBeTruthy();
  expect(screen.getByText('Docker is down')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  expect(screen.getByText('No notifications yet.')).toBeTruthy();
});

test('a notice that arrives while the list is open isn\'t new once it is closed', async () => {
  render(<NotificationsCenter />);
  fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
  await tick();
  act(() => toastSuccess('Seen while open'));
  expect(screen.getByText('Seen while open')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.getByRole('button', { name: 'Notifications' })).toBeTruthy();
});

test('each notification is saved to History once, also under StrictMode and after a reload of the bell', () => {
  render(<StrictMode><NotificationsCenter /></StrictMode>);
  act(() => toastSuccess('Saved the template'));
  expect(api.addNotification.mock.calls).toEqual([['success', 'Saved the template']]);
  cleanup();
  render(<StrictMode><NotificationsCenter /></StrictMode>);
  expect(api.addNotification).toHaveBeenCalledTimes(1);
});

test('one FSM already keeps itself shows under the bell without being saved again', async () => {
  render(<NotificationsCenter />);
  await tick();
  act(() => toast('Nauvis: Restarted', 'success', { saved: true }));
  expect(screen.getByRole('button', { name: 'Notifications, 1 new' })).toBeTruthy();
  expect(api.addNotification).not.toHaveBeenCalled();
});

test('a failure to save stays quiet, and a very long message is cut to what FSM takes', async () => {
  api.addNotification.mockRejectedValue(new Error('no connection'));
  render(<NotificationsCenter />);
  await act(async () => toastError('x'.repeat(5000)));
  expect(api.addNotification).toHaveBeenCalledTimes(1);
  expect(api.addNotification.mock.calls[0][1]).toHaveLength(2000);
  expect(getHistory()).toHaveLength(1);
});

test('nothing is saved while signed out, when there is no bell', () => {
  act(() => toastError('Wrong password'));
  expect(api.addNotification).not.toHaveBeenCalled();
});

test('See more opens Notification History in FSM Settings and closes the list, and what was cleared is still there', async () => {
  api.notifications.mockResolvedValue({ notifications: [{ id: 1, at: '2026-12-01T10:00:00Z', kind: 'success', message: 'Saved the template', by: 'Admin' }] });
  render(<><NotificationsCenter /><SettingsView /></>, '/settings#settings/account');
  await tick();
  await screen.findByRole('button', { name: 'Factorio.com account', current: 'page' });
  act(() => toastSuccess('Saved the template'));
  fireEvent.click(screen.getByRole('button', { name: 'Notifications, 1 new' }));
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  expect(screen.getByText('No notifications yet.')).toBeTruthy();
  fireEvent.click(screen.getByRole('link', { name: 'See more' }));
  expect(screen.queryByText('No notifications yet.')).toBeNull();
  expect(screen.getByRole('button', { name: 'Notification History', current: 'page' })).toBeTruthy();
  expect((await screen.findByText('Saved the template')).closest('table')!.getAttribute('aria-label')).toBe('Notification history entries');
});
