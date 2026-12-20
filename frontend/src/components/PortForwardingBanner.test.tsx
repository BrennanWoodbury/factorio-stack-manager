import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { SystemStatus } from '../types';
import { forwarding } from '../portForwarding';
import { PortForwardingBanner } from './PortForwardingBanner';

const system = (addresses: string[], hostNetwork = true, range: [number, number] = [34197, 34296]) =>
  ({ ports: { game: { range } }, lan: { hostNetwork, addresses } }) as unknown as SystemStatus;
const at = (s: SystemStatus, openedAt: string) => forwarding(s, openedAt).address;

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Opens the dashboard's banner afresh and says whether it shows. */
const shows = (s: SystemStatus) => {
  cleanup();
  render(<PortForwardingBanner system={s} />);
  return screen.queryByText('Let players outside your network join') !== null;
};
const gotIt = () => fireEvent.click(screen.getByRole('button', { name: 'Got it' }));

test('it names the ports and the address to forward them to', () => {
  expect(shows(system(['192.168.1.50']))).toBe(true);
  expect(document.querySelector('.banner')!.textContent).toContain('forward UDP ports 34197–34296 to 192.168.1.50, the computer running FSM');
  expect(shows(system([]))).toBe(true);
  expect(document.querySelector('.banner')!.textContent).toContain('forward UDP ports 34197–34296 to the computer running FSM');
});

test('the address is one FSM is sure of, or none', () => {
  expect(at(system(['192.168.1.50']), 'localhost')).toBe('192.168.1.50');
  expect(at(system(['192.168.1.50', '10.0.0.5']), '10.0.0.5'), 'the one FSM was opened at').toBe('10.0.0.5');
  expect(at(system(['192.168.1.50', '10.0.0.5']), 'localhost')).toBeNull();
  // On a Docker network only the browser knows.
  expect(at(system([], false), '192.168.1.50')).toBe('192.168.1.50');
  for (const host of ['localhost', '203.0.113.7', '172.32.0.1', 'fsm.example.com', '10.example.com']) expect(at(system([], false), host), host).toBeNull();
});

test('Got it hides it for good, until the ports or the address change', () => {
  expect(shows(system(['192.168.1.50']))).toBe(true);
  gotIt();
  expect(screen.queryByRole('button', { name: 'Got it' }), 'right away').toBeNull();
  expect(shows(system(['192.168.1.50']))).toBe(false);
  expect(shows(system(['10.0.0.5', '192.168.1.50'])), 'still one of its addresses').toBe(false);
  expect(shows(system(['192.168.1.50'], true, [34197, 34396]))).toBe(true);
  expect(shows(system(['192.168.1.99']))).toBe(true);
  gotIt();
  expect(shows(system(['192.168.1.99']))).toBe(false);
});

test('on a Docker network only the ports are compared', () => {
  expect(shows(system([], false))).toBe(true);
  gotIt();
  expect(shows(system([], false))).toBe(false);
  expect(shows(system([], false, [40000, 40099]))).toBe(true);
});
