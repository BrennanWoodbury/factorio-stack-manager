import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { PlayerEntry, Server, ServerPlayers } from '../types';
import { ConfirmHost } from './ConfirmHost';
import { PlayersPanel } from './PlayersPanel';

const api = vi.hoisted(() => ({
  players: vi.fn(), kickPlayer: vi.fn(), banPlayer: vi.fn(), unbanPlayer: vi.fn(),
  getWhitelist: vi.fn(), setWhitelist: vi.fn(), getAdminlist: vi.fn(), setAdminlist: vi.fn(),
}));
vi.mock('../api', () => ({ api }));

const server = { id: 's1', name: 'Nauvis' } as Server;
const own = { from: 'server' } as const;
const bannedHere = { source: own, waiting: false };
const player = (name: string, more: Partial<PlayerEntry> = {}): PlayerEntry =>
  ({ name, joined: true, online: false, lastOnline: null, admin: null, whitelisted: null, banned: null, ...more });

function show(players: PlayerEntry[], more: Partial<ServerPlayers> = {}) {
  api.players.mockResolvedValue({
    running: true, at: '2026-12-22T10:00:00Z', error: null, players, whitelistCount: players.filter((p) => p.whitelisted).length, hasPassword: false, ...more,
  } satisfies ServerPlayers);
  const onChanged = vi.fn();
  render(<><PlayersPanel server={server} running={more.running ?? true} onChanged={onChanged} /><ConfirmHost /></>);
  return onChanged;
}
/** The list of players, not the panel around it. */
const PLAYERS = /^Players \(/;
const section = async (name: RegExp) => within(await screen.findByRole('region', { name }));
const names = (s: ReturnType<typeof within>) => s.queryAllByRole('listitem').map((li: HTMLElement) => li.querySelector('strong')!.textContent);
const openPlayer = async (list: RegExp, name: string) => {
  const row = (await section(list)).getByText(name, { selector: 'strong' });
  fireEvent.click(row.closest('button')!);
  return within(await screen.findByRole('dialog', { name }));
};
const dialog = (name: string | RegExp) => within(screen.getByRole('dialog', { name }));

beforeEach(() => {
  api.kickPlayer.mockResolvedValue(undefined);
  api.banPlayer.mockResolvedValue(undefined);
  api.unbanPlayer.mockResolvedValue(undefined);
  api.getWhitelist.mockResolvedValue({ whitelist: [], inherited: [] });
  api.getAdminlist.mockResolvedValue({ adminlist: [], inherited: [] });
  api.setWhitelist.mockResolvedValue({ whitelist: [], live: true });
  api.setAdminlist.mockResolvedValue({ adminlist: [], live: true });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

test('one list has everyone who joined: online first, then whoever was online last, shown with an icon', async () => {
  show([
    player('ann'),
    player('bob', { lastOnline: '2026-12-18T10:00:00Z', whitelisted: own }),
    player('cat', { lastOnline: '2026-12-20T10:00:00Z' }),
    player('dan', { online: true, lastOnline: '2026-12-22T10:00:00Z', admin: own }),
  ]);
  const all = await section(PLAYERS);
  expect(names(all)).toEqual(['dan', 'cat', 'bob', 'ann']);
  expect(all.getByRole('img', { name: 'Online' }).title).toBe('Online');
  expect(all.getAllByRole('img', { name: 'Offline' })).toHaveLength(3);
  expect(all.getAllByText(/^Last online /)).toHaveLength(2);
  expect(all.getByText('Not seen online yet')).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Players (4)' })).toBeTruthy();
  expect(names(await section(/Admins \(1\)/))).toEqual(['dan']);
  expect(names(await section(/Whitelist \(1\)/))).toEqual(['bob']);
  expect(document.body.textContent).not.toContain('(online)');
});

test('someone banned leaves the player list, but stays an admin and on the whitelist', async () => {
  show([player('ann'), player('eve', { admin: own, whitelisted: own, banned: { ...bannedHere, reason: 'griefing' } })]);
  expect(names(await section(PLAYERS))).toEqual(['ann']);
  expect(names(await section(/Admins \(1\)/))).toEqual(['eve']);
  expect(names(await section(/Whitelist \(1\)/))).toEqual(['eve']);
  const banned = await section(/Banned \(1\)/);
  expect(names(banned)).toEqual(['eve']);
  expect(banned.getByText('griefing')).toBeTruthy();
});

test('a stopped server shows its last list and when it is from; an unknown world says so', async () => {
  show([player('ann')], { running: false });
  expect(await screen.findByText(/The server isn't running\. This is its list from/)).toBeTruthy();
  cleanup();
  show([], { running: false, at: null });
  expect(await screen.findByText(/FSM hasn't read this world's players yet/)).toBeTruthy();
});

test('an empty whitelist says who can join, with or without a password', async () => {
  show([]);
  expect(await screen.findByText('Not whitelisted: anyone with the address can join.')).toBeTruthy();
  cleanup();
  show([], { hasPassword: true });
  expect(await screen.findByText('Not whitelisted: anyone with the address and the password can join.')).toBeTruthy();
});

test.each([['Kick', 'kickPlayer'], ['Ban', 'banPlayer']] as const)('%s asks for a reason and does nothing without one', async (label, call) => {
  show([player('ann', { online: true })]);
  fireEvent.click((await openPlayer(PLAYERS, 'ann')).getByRole('button', { name: label }));
  const ask = dialog(`${label} ann?`);
  const confirm = ask.getByRole('button', { name: label }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  fireEvent.change(ask.getByLabelText('Reason'), { target: { value: '   ' } });
  expect(confirm.disabled).toBe(true);
  fireEvent.change(ask.getByLabelText('Reason'), { target: { value: ' blew up the train ' } });
  fireEvent.click(confirm);
  await waitFor(() => expect(api[call]).toHaveBeenCalledWith('s1', 'ann', 'blew up the train'));
});

test('cancelling goes back to the player and changes nothing', async () => {
  show([player('ann', { online: true })]);
  fireEvent.click((await openPlayer(PLAYERS, 'ann')).getByRole('button', { name: 'Ban' }));
  fireEvent.click(dialog('Ban ann?').getByRole('button', { name: 'Cancel' }));
  expect(await screen.findByRole('dialog', { name: 'ann' })).toBeTruthy();
  expect(api.banPlayer).not.toHaveBeenCalled();
});

test('someone offline cannot be kicked, and the tooltip says why', async () => {
  show([player('bob')]);
  const d = await openPlayer(PLAYERS, 'bob');
  const kick = d.getByRole('button', { name: 'Kick' }) as HTMLButtonElement;
  expect(kick.disabled).toBe(true);
  // Around the button, as a button that is off may not show its own.
  expect(kick.parentElement!.title).toBe('Only a player who is online can be kicked.');
});

test('making an admin is confirmed for this server only and adds to its own list', async () => {
  api.getAdminlist.mockResolvedValue({ adminlist: ['zoe'], inherited: ['gus'] });
  const onChanged = show([player('ann')]);
  fireEvent.click((await openPlayer(PLAYERS, 'ann')).getByRole('button', { name: 'Make Admin' }));
  const ask = dialog('Make ann an admin?');
  expect(ask.getByText('This applies to Nauvis only, not your other servers.')).toBeTruthy();
  fireEvent.click(ask.getByRole('button', { name: 'Make Admin' }));
  await waitFor(() => expect(api.setAdminlist).toHaveBeenCalledWith('s1', ['zoe', 'ann']));
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
});

test('the first one on the whitelist is told it closes the server, and who that shuts out', async () => {
  show([player('ann'), player('bob'), player('cat')]);
  fireEvent.click((await openPlayer(PLAYERS, 'ann')).getByRole('button', { name: 'Whitelist' }));
  const ask = dialog('Add ann to the whitelist?');
  expect(ask.getByText(/Adding ann turns it on: from then on, only players on the whitelist can join/)).toBeTruthy();
  expect(ask.getByText("2 other players who have joined before can't join again until you add them too.")).toBeTruthy();
  expect(ask.getByText('This applies to Nauvis only, not your other servers.')).toBeTruthy();
  cleanup();
  show([player('ann'), player('bob', { whitelisted: own })]);
  fireEvent.click((await openPlayer(PLAYERS, 'ann')).getByRole('button', { name: 'Whitelist' }));
  expect(dialog('Add ann to the whitelist?').queryByText(/turns it on/)).toBeNull();
});

test('taking the last one off the whitelist says it opens the server', async () => {
  api.getWhitelist.mockResolvedValue({ whitelist: ['Ann'], inherited: [] });
  show([player('ann', { whitelisted: own })], { hasPassword: true });
  fireEvent.click((await openPlayer(/Whitelist/, 'ann')).getByRole('button', { name: 'Remove From Whitelist' }));
  const ask = dialog('Remove ann from the whitelist?');
  expect(ask.getByText(/from then on, anyone with the address and the password can join/)).toBeTruthy();
  fireEvent.click(ask.getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(api.setWhitelist).toHaveBeenCalledWith('s1', []));
});

test.each([
  [{ from: 'global' } as const, 'Global Config', /through Global Config\. They can't be removed here, because your other servers use that list too\. To change it, go to Global Config/],
  [{ from: 'template', template: 'Trains' } as const, 'Template Trains', /through the template Trains\. They can't be removed here, because other servers can use that template too\. To change it, open the template's Config tab/],
])('a name from %o cannot be removed here, and says why on hover', async (from, source, why) => {
  show([player('gus', { admin: from, whitelisted: from })]);
  for (const list of [/Admins/, /Whitelist/]) {
    const s = await section(list);
    expect(s.getByText(source).title).toMatch(why);
    expect(s.getByText(source).closest('button')!.getAttribute('aria-description')).toMatch(why);
  }
  const d = await openPlayer(/Admins/, 'gus');
  expect(d.queryByRole('button', { name: /^Help for/ }), 'nothing beside the buttons to open').toBeNull();
  for (const name of ['Remove Admin', 'Remove From Whitelist']) {
    const button = d.getByRole('button', { name }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.parentElement!.title).toMatch(why);
    expect(button.getAttribute('aria-description')).toMatch(why);
  }
});

test('someone who never joined can be banned by name, with the same confirmation', async () => {
  show([player('eve', { joined: false, banned: { ...bannedHere, reason: null } })]);
  fireEvent.click(await screen.findByRole('button', { name: 'Ban a player' }));
  const type = dialog('Ban a player');
  const next = type.getByRole('button', { name: 'Continue' }) as HTMLButtonElement;
  for (const [value, problem] of [['two words', /without spaces/], ['EVE', /already banned/]] as const) {
    fireEvent.change(type.getByLabelText('Factorio username'), { target: { value } });
    expect(type.getByRole('alert').textContent).toMatch(problem);
    expect(next.disabled).toBe(true);
  }
  fireEvent.change(type.getByLabelText('Factorio username'), { target: { value: 'mal' } });
  fireEvent.click(next);
  const ask = within(await screen.findByRole('dialog', { name: 'Ban mal?' }));
  fireEvent.change(ask.getByLabelText('Reason'), { target: { value: 'spam' } });
  fireEvent.click(ask.getByRole('button', { name: 'Ban' }));
  await waitFor(() => expect(api.banPlayer).toHaveBeenCalledWith('s1', 'mal', 'spam'));
});

test('unbanning says when the whitelist still keeps them out', async () => {
  show([player('eve', { joined: false, banned: { ...bannedHere, reason: 'x' } }), player('ann', { whitelisted: own })]);
  fireEvent.click((await openPlayer(/Banned/, 'eve')).getByRole('button', { name: 'Unban' }));
  const ask = dialog('Unban eve?');
  expect(ask.getByText(/they aren't on the whitelist/)).toBeTruthy();
  fireEvent.click(ask.getByRole('button', { name: 'Unban' }));
  await waitFor(() => expect(api.unbanPlayer).toHaveBeenCalledWith('s1', 'eve'));
});

test.each([
  [{ from: 'global' } as const, 'Global Config', /banned through Global Config\. They can't be unbanned here, because your other servers use that list too\. To change it, go to Global Config → Ban list/],
  [{ from: 'template', template: 'Trains' } as const, 'Template Trains', /banned through the template Trains\. .* open the template's Config tab → Ban list/],
])('a ban from %o is under Banned with its reason, and cannot be lifted here', async (source, name, why) => {
  show([player('gus', { banned: { reason: 'griefing', source, waiting: false } }), player('ann')]);
  expect(names(await section(PLAYERS)), 'not with the players').toEqual(['ann']);
  const mark = (await section(/^Banned/)).getByText(`griefing (${name})`);
  expect(mark.title).toMatch(why);
  const unban = (await openPlayer(/^Banned/, 'gus')).getByRole('button', { name: 'Unban' }) as HTMLButtonElement;
  expect(unban.disabled).toBe(true);
  expect(unban.parentElement!.title).toMatch(why);
});

test('a ban the running server has not been told about yet says so', async () => {
  show([player('gus', { banned: { reason: 'x', source: { from: 'global' }, waiting: true } })]);
  expect((await openPlayer(/^Banned/, 'gus')).getByText(/couldn't add this ban to the running server yet/)).toBeTruthy();
});

test('banning an admin says they stay on the admin list', async () => {
  show([player('gus', { admin: own })]);
  fireEvent.click((await openPlayer(/^Admins/, 'gus')).getByRole('button', { name: 'Ban' }));
  expect((await screen.findByRole('dialog', { name: 'Ban gus?' })).textContent).toMatch(/gus stays on the admin list and the whitelist/);
});

const many = (count: number, more: Partial<PlayerEntry> = {}) => Array.from({ length: count }, (_, i) => player(`p${String(i).padStart(2, '0')}`, more));
const toggle = (s: ReturnType<typeof within>) => s.queryByRole('button', { name: /^Show (all|fewer)/ });

test('a list only just longer than 10 shows everyone, with no button for one or two names', async () => {
  show(many(12));
  const all = await section(PLAYERS);
  expect([names(all).length, toggle(all)]).toEqual([12, null]);
});

test('every long list shows its first 10 and its full count, then everyone and back', async () => {
  show([...many(13, { admin: own, whitelisted: own }), ...many(13).map((p) => ({ ...p, name: `b${p.name}`, banned: { ...bannedHere, reason: 'x' } }))]);
  for (const list of [/^Players \(13\)/, /^Admins \(13\)/, /^Whitelist \(13\)/, /^Banned \(13\)/]) {
    const s = await section(list);
    expect(names(s)).toHaveLength(10);
    const button = toggle(s)!;
    expect([button.textContent, button.getAttribute('aria-expanded')]).toEqual(['Show all 13', 'false']);
    button.focus();
    fireEvent.click(button);
    expect(names(s)).toHaveLength(13);
    expect([toggle(s)!.textContent, toggle(s)!.getAttribute('aria-expanded')]).toEqual(['Show fewer', 'true']);
    expect(document.activeElement, 'the keyboard stays on the button').toBe(toggle(s));
    fireEvent.click(toggle(s)!);
    expect(names(s)).toHaveLength(10);
  }
});

test('everyone online shows, however many there are and wherever they are in a list', async () => {
  show([...many(20, { online: true, whitelisted: own }).map((p, i) => ({ ...p, online: i !== 3 && i < 14 })), player('zed', { online: true, whitelisted: own })]);
  const players = await section(PLAYERS);
  expect(names(players)).toHaveLength(14);
  expect(players.getAllByRole('img', { name: 'Online' })).toHaveLength(14);
  expect(toggle(players)!.textContent).toBe('Show all 21');
  expect(names(await section(/^Whitelist/)), 'last by name, but online').toContain('zed');
});

test('an opened list stays open when the tab reloads by itself', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    show(many(15));
    const s = await section(PLAYERS);
    fireEvent.click(toggle(s)!);
    api.players.mockResolvedValue({ ...(await api.players()), players: many(16) });
    await vi.advanceTimersByTimeAsync(6000);
    expect(names(await section(/^Players \(16\)/))).toHaveLength(16);
  } finally {
    vi.useRealTimers();
  }
});
