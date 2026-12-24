import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Server, ServerStatus } from '../types';
import { ServerSummary } from './ServerSummary';

const navigate = vi.hoisted(() => vi.fn());
vi.mock('../api', () => ({ api: { restarts: vi.fn().mockResolvedValue({ pending: {}, events: [] }) } }));
vi.mock('react-router-dom', () => ({
  useNavigate: () => navigate,
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
}));

const server = {
  id: 'server-1', name: 'Nauvis', maxPlayers: 0, gamePort: 34197, status: 'running', appliedModpackId: null,
} as Server;

/** Each place a server shows, with the class that tells it apart. */
const places = [
  { place: 'the dashboard card', page: false, status: 'running', shape: '.server-row:not(.server-collapsed):not(.server-summary-page)' },
  { place: "a stopped server's row", page: false, status: 'stopped', shape: '.server-collapsed' },
  { place: "the server's page", page: true, status: 'running', shape: '.server-summary-page' },
];

function show(access: Partial<Server>, { page, status }: { page: boolean; status: string }, onOpen?: (id: string) => void) {
  return render(
    <ServerSummary server={{ ...server, status, ...access }} status={{ id: 'server-1', status, running: status === 'running' } as ServerStatus}
      system={null} page={page} onOpen={onOpen} onChanged={vi.fn()} />,
  ).container;
}
const tooltips = () => screen.queryAllByRole('img').map((icon) => icon.title);

afterEach(cleanup);

test.each(places)('$place shows public, password and whitelisted beside the name, in that order', ({ shape, ...at }) => {
  const container = show({ public: true, hasPassword: true, whitelistCount: 3 }, at);
  expect(container.querySelector(shape)).not.toBeNull();
  expect(screen.getAllByRole('img').map((icon) => icon.getAttribute('aria-label'))).toEqual(['Public', 'Password', 'Whitelisted']);
  expect(tooltips()).toEqual([
    "Public: anyone can find it in Factorio's server list.",
    'Password: players need a password to join.',
    'Whitelisted: only the 3 players on its whitelist can join.',
  ]);
  expect(container.querySelector('.server-name')!.contains(screen.getByRole('img', { name: 'Public' }))).toBe(true);
});

test.each(places)('$place says when a server is not whitelisted, and that anyone with the address can join', (at) => {
  show({ public: false, hasPassword: false, whitelistCount: 0 }, at);
  expect(tooltips()).toEqual(['Not whitelisted: anyone with the address can join.']);
  expect(screen.getByRole('img', { name: 'Not whitelisted' }).classList).toContain('text-warn');
  expect(screen.queryByRole('img', { name: 'Whitelisted' })).toBeNull();
});

test.each(places)('$place says a server that is not whitelisted but has a password needs both', (at) => {
  show({ public: false, hasPassword: true, whitelistCount: 0 }, at);
  expect(tooltips()).toEqual([
    'Password: players need a password to join.',
    'Not whitelisted: anyone with the address and the password can join.',
  ]);
});

test.each(places)('$place shows neither whitelist icon while who can join is not known', (at) => {
  show({}, at);
  expect(tooltips()).toEqual([]);
});

test('whitelisted and not whitelisted are different pictures, and only not whitelisted stands out', () => {
  const [card] = places;
  const icon = (whitelistCount: number, name: string) => {
    show({ whitelistCount }, card);
    const found = screen.getByRole('img', { name });
    cleanup();
    return { shape: found.querySelector('path')!.getAttribute('d'), standsOut: found.classList.contains('text-warn') };
  };
  const [on, off] = [icon(2, 'Whitelisted'), icon(0, 'Not whitelisted')];
  expect(off.shape).not.toBe(on.shape);
  expect([on.standsOut, off.standsOut]).toEqual([false, true]);
});

test('each icon shows on its own, and one whitelisted player reads as one', () => {
  const [card] = places;
  show({ public: true }, card);
  expect(tooltips()).toEqual(["Public: anyone can find it in Factorio's server list."]);
  cleanup();
  show({ hasPassword: true }, card);
  expect(tooltips()).toEqual(['Password: players need a password to join.']);
  cleanup();
  show({ whitelistCount: 1 }, card);
  expect(tooltips()).toEqual(['Whitelisted: only the 1 player on its whitelist can join.']);
});

test('clicking an icon on the dashboard opens the server', () => {
  const onOpen = vi.fn();
  show({ public: true }, places[1], onOpen);
  fireEvent.click(screen.getByRole('img', { name: 'Public' }));
  expect(onOpen).toHaveBeenCalledWith('server-1');
});

test.each(places.slice(0, 2))('$place keeps a long name on one line, with the whole name in its tooltip', (at) => {
  const name = 'A'.repeat(85);
  const container = show({ name, public: true }, at);
  const shown = container.querySelector('.server-name > strong')!;
  expect(shown.textContent).toBe(name);
  expect(shown.getAttribute('title')).toBe(name);
  expect(screen.getByRole('img', { name: 'Public' })).toBeTruthy();
});

test("the server's page shows a long name whole, as its title", () => {
  const name = 'A'.repeat(85);
  const container = show({ name }, places[2]);
  expect(container.querySelector('.server-name > h1.page-title')!.textContent).toBe(name);
});

test('the count of players online opens the Players tab, not the card, and a stopped server has none', () => {
  const [onOpen, onPlayers] = [vi.fn(), vi.fn()];
  const draw = (s: Partial<Server>, status: Partial<ServerStatus>) => render(
    <ServerSummary server={{ ...server, ...s }} status={{ id: 'server-1', ...status } as ServerStatus} system={null} onOpen={onOpen} onPlayers={onPlayers} onChanged={vi.fn()} />,
  );
  draw({ maxPlayers: 8 }, { status: 'running', running: true, players: { count: 2, names: ['a', 'b'] } });
  fireEvent.click(screen.getByRole('button', { name: 'Players online: 2 / 8' }));
  cleanup();
  expect([onPlayers.mock.calls.length, onOpen.mock.calls.length]).toEqual([1, 0]);
  cleanup();
  draw({ maxPlayers: 8 }, { status: 'stopped', running: false, players: { count: 0, names: [] } });
  expect(screen.queryByRole('button', { name: /Players online/ })).toBeNull();
});

test.each(places)('$place has a World button, which does not open the server too', ({ page, status }) => {
  const onOpen = vi.fn();
  show({}, { page, status }, onOpen);
  fireEvent.click(screen.getByRole('button', { name: 'World' }));
  expect(navigate).toHaveBeenCalledWith('/servers/server-1/world', { state: { fromDashboard: !page } });
  expect(onOpen).not.toHaveBeenCalled();
  navigate.mockClear();
});
