import { expect, test } from 'vitest';
import { playTime, uptime } from './uptime';

test('uptime reads as days and hours, hours and minutes, or minutes', () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  expect(uptime('2026-12-04T11:48:00Z', now)).toBe('12m');
  expect(uptime('2026-12-04T09:55:00Z', now)).toBe('2h 5m');
  expect(uptime('2026-11-30T08:00:00Z', now)).toBe('4d 4h');
  expect(uptime(undefined, now)).toBeNull();
  expect(uptime('not a date', now)).toBeNull();
});

test('play time rounds to the nearest 15 minutes', () => {
  expect(playTime(7)).toBe('under 15m');
  expect(playTime(7 * 60)).toBe('under 15m');
  expect(playTime(8 * 60)).toBe('15m');
  expect(playTime(2 * 3600 + 22 * 60)).toBe('2h 15m');
  expect(playTime(2 * 3600 + 23 * 60)).toBe('2h 30m');
  expect(playTime(26 * 3600 + 52 * 60 + 30)).toBe('1d 3h 0m');
});
