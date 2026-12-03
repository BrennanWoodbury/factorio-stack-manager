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
