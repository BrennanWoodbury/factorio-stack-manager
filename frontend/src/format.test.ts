import { afterEach, describe, expect, test } from 'vitest';
import { DISPLAY_DEFAULTS, formatDate, formatShortTime, formatTime, onDisplayPrefs, playTime, setDisplayPrefs, uptime } from './format';

test('uptime reads as days and hours, hours and minutes, or minutes', () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  expect(uptime('2026-12-04T11:48:00Z', now)).toBe('12m');
  expect(uptime('2026-12-04T09:55:00Z', now)).toBe('2h 5m');
  expect(uptime('2026-11-30T08:00:00Z', now)).toBe('4d 4h');
  expect(uptime(undefined, now)).toBeNull();
  expect(uptime('not a date', now)).toBeNull();
});

test('play time rounds to the nearest 15 minutes', () => {
  expect(playTime(0)).toBe('under 15m');
  expect(playTime(7)).toBe('under 15m');
  expect(playTime(7 * 60)).toBe('under 15m');
  expect(playTime(8 * 60)).toBe('15m');
  expect(playTime(2 * 3600 + 22 * 60)).toBe('2h 15m');
  expect(playTime(2 * 3600 + 23 * 60)).toBe('2h 30m');
  expect(playTime(26 * 3600 + 52 * 60 + 30)).toBe('27h 0m');
  expect(playTime(312 * 3600 + 30 * 60)).toBe('312h 30m');
});

describe('dates and times follow FSM Settings', () => {
  const at = new Date(2026, 11, 7, 18, 39, 5);
  afterEach(() => setDisplayPrefs(DISPLAY_DEFAULTS));

  test('date orders and the clock', () => {
    setDisplayPrefs({ clock: '24', date: 'iso', relative: false });
    expect(formatDate(at)).toBe('2026-12-07');
    expect(formatTime(at)).toMatch(/^2026-12-07, 18:39:05$/);
    setDisplayPrefs({ clock: '12', date: 'dmy', relative: false });
    expect(formatDate(at)).toBe('07/12/2026');
    expect(formatTime(at)).toMatch(/^07\/12\/2026, 6:39:05\s?PM$/i);
    setDisplayPrefs({ clock: '24', date: 'mdy', relative: false });
    expect(formatShortTime(at)).toBe('12/07/2026, 18:39');
  });

  test('recent times read as how long ago, when turned on', () => {
    setDisplayPrefs({ clock: 'auto', date: 'auto', relative: true });
    expect(formatTime(Date.now() - 10 * 60_000)).toBe('10 min ago');
    expect(formatTime(Date.now() - 3 * 3_600_000)).toBe('3 h ago');
    expect(formatTime(Date.now() - 5_000)).toBe('just now');
    expect(formatTime(new Date(2026, 0, 2, 3, 4, 5))).not.toMatch(/ago/);
  });

  test('a change is announced so the app draws again', () => {
    let told = 0;
    const stop = onDisplayPrefs(() => told++);
    setDisplayPrefs({ clock: '24', date: 'iso', relative: false });
    stop();
    setDisplayPrefs(DISPLAY_DEFAULTS);
    expect(told).toBe(1);
  });
});
