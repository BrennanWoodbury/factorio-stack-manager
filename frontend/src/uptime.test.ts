import { expect, test } from 'vitest';
import { uptime } from './uptime';

test('uptime reads as days and hours, hours and minutes, or minutes', () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  expect(uptime('2026-12-04T11:48:00Z', now)).toBe('12m');
  expect(uptime('2026-12-04T09:55:00Z', now)).toBe('2h 5m');
  expect(uptime('2026-11-30T08:00:00Z', now)).toBe('4d 4h');
  expect(uptime(undefined, now)).toBeNull();
  expect(uptime('not a date', now)).toBeNull();
});
