import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { WorldMapView } from '../types';
import { WorldPage } from './WorldPage';

const apiMocks = vi.hoisted(() => ({
  getServer: vi.fn(), world: vi.fn(), refreshWorld: vi.fn(), worldPictureUrl: (id: string, file: string) => `/pic/${id}/${file}`,
}));
vi.mock('../api', () => ({ api: apiMocks }));

const planet = (name: string, file: string) => ({ name, spawn: { x: 0, y: 0 }, bounds: { left: -512, top: -512, right: 512, bottom: 512 }, tiles: [[0, 0, file], [-1, -1, `${file}2`]] as [number, number, string][] });
const view = (over: Partial<WorldMapView> = {}): WorldMapView => ({
  map: { at: '2026-01-01T00:00:00Z', planets: [planet('nauvis', 'n'), planet('some-modded-moon', 'm')] }, drawing: false, error: null, noWorld: false, ...over,
});

function Address() {
  return <output>{useLocation().search}</output>;
}
const onLeave = vi.fn();
const open = (search = '', state?: unknown) => render(
  <MemoryRouter initialEntries={[{ pathname: '/servers/s1/world', search, state }]}><WorldPage id="s1" onLeave={onLeave} /><Address /></MemoryRouter>,
).container;
const pictures = (c: HTMLElement) => [...c.querySelectorAll('.world-map > img')].map((i) => i.getAttribute('src'));

beforeEach(() => {
  apiMocks.getServer.mockResolvedValue({ server: { id: 's1', name: 'Main' } });
  apiMocks.world.mockResolvedValue(view());
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 800 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 600 });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth;
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight;
});

test('shows the first planet, and picking another keeps it in the address', async () => {
  const c = open();
  expect(await screen.findByRole('heading', { name: 'Main: World' })).toBeTruthy();
  expect(pictures(c)).toEqual(['/pic/s1/n', '/pic/s1/n2']);
  fireEvent.click(screen.getByRole('button', { name: 'Some modded moon' }));
  expect(pictures(c)).toEqual(['/pic/s1/m', '/pic/s1/m2']);
  expect(screen.getByRole('status').textContent).toBe('?planet=some-modded-moon');
  fireEvent.click(screen.getByRole('button', { name: 'Back to Main' }));
  expect(onLeave).toHaveBeenCalledWith('server');
  expect(screen.queryByRole('button', { name: 'Go to Main' }), 'Back already goes there').toBeNull();
});

test('opened from the dashboard, Back returns there, also after picking another planet, and a button goes to the server', async () => {
  open('', { fromDashboard: true });
  fireEvent.click(await screen.findByRole('button', { name: 'Some modded moon' }));
  fireEvent.click(screen.getByRole('button', { name: 'Back to Servers' }));
  expect(onLeave).toHaveBeenLastCalledWith('dashboard');
  fireEvent.click(screen.getByRole('button', { name: 'Go to Main' }));
  expect(onLeave).toHaveBeenLastCalledWith('server');
});

test('dragging and zooming move the map, and it stays there when a new one arrives', async () => {
  const c = open();
  const map = await screen.findByRole('group', { name: /Map of Nauvis/ });
  const where = () => c.querySelector<HTMLElement>('.world-map > img')!.style.cssText;
  const start = where();
  fireEvent.pointerDown(map, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(map, { pointerId: 1, clientX: 160, clientY: 100 });
  fireEvent.pointerUp(map, { pointerId: 1 });
  expect(where()).not.toBe(start);
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  const moved = where();
  apiMocks.refreshWorld.mockResolvedValue(view({ map: { at: '2026-01-02T00:00:00Z', planets: [planet('nauvis', 'new')] } }));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(pictures(c)[0]).toBe('/pic/s1/new'));
  expect(where()).toBe(moved);
  fireEvent.click(screen.getByRole('button', { name: 'Go to spawn' }));
  expect(where()).toBe(start);
});

test('the wheel zooms the map and does not scroll the page', async () => {
  const c = open();
  const map = await screen.findByRole('group', { name: /Map of Nauvis/ });
  const width = () => c.querySelector<HTMLElement>('.world-map > img')!.style.width;
  const before = parseInt(width(), 10);
  expect(fireEvent.wheel(map, { deltaY: -100, clientX: 10, clientY: 10 })).toBe(false);
  expect(parseInt(width(), 10)).toBeGreaterThan(before);
});

test('a failed update says why above the map from before', async () => {
  apiMocks.world.mockResolvedValue(view({ error: "There isn't enough free memory." }));
  const c = open();
  expect(await screen.findByText("Couldn't update the map")).toBeTruthy();
  expect(pictures(c)).toHaveLength(2);
});

test.each([
  ['the first map is being drawn', view({ map: null, drawing: true }), /^Drawing the map/, true],
  ['the server has no world', view({ map: null, noWorld: true }), /no world yet/, true],
  ['nobody has explored it', view({ map: { at: '2026-01-01T00:00:00Z', planets: [] } }), /Nobody has revealed/, false],
])('says so when %s', async (_when, answer, says, off) => {
  apiMocks.world.mockResolvedValue(answer);
  open();
  expect(await screen.findByText(says)).toBeTruthy();
  expect((screen.getByRole('button', { name: /Refresh|Updating/ }) as HTMLButtonElement).disabled).toBe(off);
});

test("the map's buttons say what they do, and zooming out stops where everything shows", async () => {
  const c = open();
  const out = await screen.findByRole('button', { name: 'Zoom out' });
  expect(out.nextElementSibling?.textContent).toBe('Zoom out');
  const where = () => [...c.querySelectorAll<HTMLElement>('.world-map > img')].map((i) => i.style.cssText);
  for (let i = 0; i < 20; i++) fireEvent.click(out);
  const furthest = where();
  fireEvent.click(screen.getByRole('button', { name: 'Show everything revealed' }));
  expect(where()).toEqual(furthest);
});
