import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { SystemStatus } from '../types';
import { UpdateBanner } from './UpdateBanner';

const system = (latestVersion?: string, update: Partial<SystemStatus['update']> = {}) => ({
  version: '2.4.1',
  update: { enabled: true, latestVersion, url: `https://github.com/x/y/releases/tag/v${latestVersion}`, updateAvailable: !!latestVersion, ...update },
}) as unknown as SystemStatus;

const kept = new Map<string, string>();
beforeEach(() => {
  kept.clear();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const banner = () => document.querySelector('.banner');
/** Opens the banner afresh, as a reload does, and says whether it shows. */
const shows = (s: SystemStatus) => {
  cleanup();
  render(<UpdateBanner system={s} />);
  return banner() !== null;
};
const gotIt = () => fireEvent.click(screen.getByRole('button', { name: 'Got it' }));

test('a new release says which version is out and which is running, with its notes and how to upgrade', () => {
  expect(shows(system('2.5.0'))).toBe(true);
  expect(banner()!.classList.contains('info')).toBe(true);
  expect(banner()!.querySelector('.banner-text')!.textContent).toBe("FSM 2.5.0 is available, and you're running 2.4.1. See the release notes and how to upgrade.");
  expect(screen.getByRole('link', { name: 'release notes' }).getAttribute('href')).toBe('https://github.com/x/y/releases/tag/v2.5.0');
  expect(screen.getByRole('link', { name: 'how to upgrade' }).getAttribute('href')).toBe('https://factorio-stack-manager.com/reference/upgrading/');
});

test('Got it hides that version for good', () => {
  shows(system('2.5.0'));
  gotIt();
  expect(banner(), 'right away').toBeNull();
  expect(shows(system('2.5.0')), 'after a reload').toBe(false);
});

test('the next release shows again, can be hidden too, and only the last one hidden is remembered', () => {
  shows(system('2.5.0'));
  gotIt();
  expect(shows(system('2.5.1'))).toBe(true);
  gotIt();
  expect(shows(system('2.5.1'))).toBe(false);
  expect([...kept.values()].map((v) => JSON.parse(v))).toEqual([{ 'fsm-update': { version: '2.5.1' } }]);
});

test('a release already found keeps showing when a later check fails', () => {
  expect(shows(system('2.5.0', { lastError: 'timed out' }))).toBe(true);
});

test('nothing shows without an update, or when the check never worked or is off', () => {
  expect(shows(system('2.4.1', { updateAvailable: false })), 'up to date').toBe(false);
  expect(shows(system(undefined, { lastError: 'timed out' })), 'never worked').toBe(false);
  expect(shows(system(undefined, { enabled: false })), 'off').toBe(false);
  expect(shows({ version: '2.4.1' } as SystemStatus), 'no answer').toBe(false);
});
