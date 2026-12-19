import { afterEach, expect, test, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { PreviewStarting } from './PreviewStarting';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test('says why it is slow, but only when it is', () => {
  vi.useFakeTimers();
  render(<PreviewStarting />);
  expect(screen.queryByRole('status')).toBeNull();
  act(() => void vi.advanceTimersByTime(1000));
  expect(screen.getByRole('status').textContent).toContain('temporary Factorio container');
});

test('shows the download when the template\'s Factorio version isn\'t here yet', () => {
  vi.useFakeTimers();
  render(<PreviewStarting factorio={{ tag: '2.1.25', download: { state: 'downloading', percent: 7, received: 44_000_000, total: 630_000_000 }, error: null }} />);
  act(() => void vi.advanceTimersByTime(1000));
  expect(screen.getByRole('status').textContent).toBe('Downloading Factorio 2.1.25 (630 MB), only needed the first time.');
});
