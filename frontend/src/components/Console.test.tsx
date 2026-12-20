import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Console } from './Console';

const api = vi.hoisted(() => ({ rcon: vi.fn() }));
vi.mock('../api', () => ({ api }));

// Node's own localStorage (unconfigured) hides jsdom's, so tests get one of their own.
const kept = new Map<string, string>();
beforeEach(() => {
  kept.clear();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  api.rcon.mockResolvedValue({ response: 'ok' });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const field = () => screen.getByLabelText('Command') as HTMLInputElement;
const key = (k: string) => fireEvent.keyDown(field(), { key: k });

async function send(command: string) {
  fireEvent.change(field(), { target: { value: command } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(field().disabled).toBe(false));
}

test('Up and Down walk back and forth through past commands, and Down past the newest gives back the line being typed', async () => {
  render(<Console id="s1" running />);
  await send('/time');
  await send('/players online');
  await send('/players online');
  fireEvent.change(field(), { target: { value: '/half typ' } });

  key('ArrowUp');
  expect(field().value).toBe('/players online');
  key('ArrowUp');
  expect(field().value, 'the same command twice in a row is remembered once').toBe('/time');
  key('ArrowUp');
  expect(field().value, 'the oldest stays put').toBe('/time');
  key('ArrowDown');
  expect(field().value).toBe('/players online');
  key('ArrowDown');
  expect(field().value).toBe('/half typ');
});

test('each server has its own history, and it lasts after the page is closed', async () => {
  const { unmount } = render(<Console id="s1" running />);
  await send('/time');
  unmount();

  render(<Console id="s2" running />);
  key('ArrowUp');
  expect(field().value, 's2 has no history yet').toBe('');
  await send('/evolution');
  cleanup();

  render(<Console id="s1" running />);
  key('ArrowUp');
  expect(field().value).toBe('/time');
  key('ArrowUp');
  expect(field().value).toBe('/time');
});
