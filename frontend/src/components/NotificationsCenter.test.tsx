import { afterEach, expect, test } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NotificationsCenter } from './NotificationsCenter';
import { clearHistory, toastError, toastSuccess } from '../ui';

afterEach(() => {
  cleanup();
  clearHistory();
});

test('the bell counts new notices, lists them, and clears them', async () => {
  render(<NotificationsCenter />);
  expect(screen.getByRole('button', { name: 'Notifications' })).toBeTruthy();
  act(() => {
    toastSuccess('Saved the template');
    toastError('Docker is down');
  });
  fireEvent.click(screen.getByRole('button', { name: 'Notifications, 2 new' }));
  expect(screen.getByText('Saved the template')).toBeTruthy();
  expect(screen.getByText('Docker is down')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  expect(screen.getByText('No notifications yet.')).toBeTruthy();
});

test('a notice that arrives while the list is open isn\'t new once it is closed', async () => {
  render(<NotificationsCenter />);
  fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
  await new Promise((r) => setTimeout(r, 5));
  act(() => toastSuccess('Seen while open'));
  expect(screen.getByText('Seen while open')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.getByRole('button', { name: 'Notifications' })).toBeTruthy();
});
