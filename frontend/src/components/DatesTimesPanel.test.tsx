import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { DISPLAY_DEFAULTS, formatDate, setDisplayPrefs } from '../format';
import { DatesTimesPanel } from './DatesTimesPanel';

const api = vi.hoisted(() => ({ displayPrefs: vi.fn(), saveDisplayPrefs: vi.fn() }));
vi.mock('../api', () => ({ api }));
afterEach(() => {
  cleanup();
  setDisplayPrefs(DISPLAY_DEFAULTS);
});

test('the choices preview at once, and saving applies them everywhere', async () => {
  api.displayPrefs.mockResolvedValue({ prefs: DISPLAY_DEFAULTS });
  api.saveDisplayPrefs.mockImplementation(async (prefs) => ({ prefs }));
  render(<DatesTimesPanel />);
  fireEvent.change(await screen.findByLabelText('Clock'), { target: { value: '24' } });
  fireEvent.change(screen.getByLabelText('Date'), { target: { value: 'iso' } });
  expect(screen.getByText(/2026-01-15, 18:39:05/)).toBeTruthy();
  expect(screen.getByText(/10 minutes ago: 10 min ago/)).toBeTruthy();
  expect(formatDate(new Date(2026, 11, 7)), 'nothing changes until saved').not.toBe('2026-12-07');
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(api.saveDisplayPrefs).toHaveBeenCalledWith({ clock: '24', date: 'iso', relative: true }));
  await waitFor(() => expect(formatDate(new Date(2026, 11, 7))).toBe('2026-12-07'));
});
