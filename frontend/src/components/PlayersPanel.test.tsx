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
const panel = async () => within(await screen.findByRole('region', { name: /^Players/ }));
const names = (s: ReturnType<typeof within>) => s.queryAllByRole('listitem').map((li: HTMLElement) => li.querySelector('strong')!.textContent);
const openPlayer = async (name: string) => {
  const row = (await panel()).getByText(name, { selector: 'strong' });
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

test('one list has everyone: online, then admins, then whitelisted, then by name, and banned last', async () => {
  show([
    player('abe', { admin: own, whitelisted: own, online: true, banned: { ...bannedHere, reason: 'griefing' } }),
    player('ann', { lastOnline: '2026-12-21T10:00:00Z' }),
    player('bob'),
    player('cat', { whitelisted: own }),
    player('dan', { admin: own }),
    player('eve', { admin: own, whitelisted: own, joined: false }),
    player('fay', { online: true }),
    player('gus', { online: true, whitelisted: own }),
    player('hal', { joined: false, banned: { ...bannedHere, reason: null } }),
  ]);
  const all = await panel();
  expect(names(all)).toEqual(['gus', 'fay', 'eve', 'dan', 'cat', 'ann', 'bob', 'abe', 'hal']);
  expect(screen.getByRole('heading', { name: 'Players (9)' })).toBeTruthy();
  expect(all.getAllByRole('list'), 'nobody is listed twice').toHaveLength(1);
});

test('a row has an icon for each thing someone is, and says when they were online or why they are banned', async () => {
  show([
    player('ann', { lastOnline: '2026-12-21T10:00:00Z', admin: { from: 'global' } }),
    player('bob'),
    player('cat', { joined: false, whitelisted: own }),
    player('eve', { admin: own, whitelisted: own, banned: { ...bannedHere, reason: 'griefing' } }),
  ]);
  const all = await panel();
  const row = (name: string) => within(all.getByText(name, { selector: 'strong' }).closest('li')!);
  const icons = (name: string) => row(name).getAllByRole('img').map((i) => i.getAttribute('aria-label'));
  expect(icons('ann')).toEqual(['Offline', 'Admin']);
  expect(row('ann').getByRole('img', { name: 'Admin' }).title).toBe('Admin (Global Config)');
  expect(row('ann').getByText(/^Last online /)).toBeTruthy();
  expect(icons('bob')).toEqual(['Offline']);
  expect(row('bob').getByText('Not seen online yet')).toBeTruthy();
  expect(row('cat').getByText("Hasn't joined this world")).toBeTruthy();
  expect(icons('eve')).toEqual(['Offline', 'Admin', 'Whitelisted', 'Banned']);
  expect(row('eve').getByText('griefing')).toBeTruthy();
});

test('a player always shows all four: status, admin, whitelisted and banned', async () => {
  show([player('ann', { online: true }), player('eve', { admin: own, whitelisted: { from: 'global' }, banned: { ...bannedHere, reason: 'griefing' } })]);
  const facts = (d: ReturnType<typeof within>) => d.getAllByRole('row').map((row: HTMLElement) => {
    expect(row.querySelector('svg'), 'each has its icon').toBeTruthy();
    return [row.querySelector('th')!.textContent, row.querySelector('td')!.textContent!.trim()];
  });
  expect(facts(await openPlayer('ann'))).toEqual([['Status', 'Online'], ['Admin', 'No'], ['Whitelisted', 'No'], ['Banned', 'No']]);
  fireEvent.click(dialog('ann').getByRole('button', { name: 'Close' }));
  expect(facts(await openPlayer('eve'))).toEqual([['Status', 'Not seen online yet'], ['Admin', 'Yes, from This server'], ['Whitelisted', 'Yes, from Global Config'], ['Banned', 'Yes: griefing']]);
});

test('a stopped server shows its last list and when it is from; an unknown world says so', async () => {
  show([player('ann')], { running: false });
  expect(await screen.findByText(/The server isn't running\. This is its list from/)).toBeTruthy();
  cleanup();
  show([player('gus', { joined: false, admin: own })], { running: false, at: null });
  expect(await screen.findByText(/FSM hasn't read this world's players yet/)).toBeTruthy();
  expect(names(await panel()), 'the lists FSM keeps still show').toEqual(['gus']);
  expect(screen.queryByText("Hasn't joined this world"), 'FSM can\'t tell').toBeNull();
});

test('a line says who can join: whitelisted or not, with or without a password', async () => {
  show([]);
  expect(await screen.findByText('Not whitelisted: anyone with the address can join.')).toBeTruthy();
  cleanup();
  show([], { hasPassword: true });
  expect(await screen.findByText('Not whitelisted: anyone with the address and the password can join.')).toBeTruthy();
  cleanup();
  show([player('ann', { whitelisted: own }), player('bob', { whitelisted: own })]);
  expect(await screen.findByText('Whitelisted: only the 2 players on its whitelist can join.')).toBeTruthy();
});

test.each([['Kick', 'kickPlayer'], ['Ban', 'banPlayer']] as const)('%s asks for a reason and does nothing without one', async (label, call) => {
  show([player('ann', { online: true })]);
  fireEvent.click((await openPlayer('ann')).getByRole('button', { name: label }));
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
  fireEvent.click((await openPlayer('ann')).getByRole('button', { name: 'Ban' }));
  fireEvent.click(dialog('Ban ann?').getByRole('button', { name: 'Cancel' }));
  expect(await screen.findByRole('dialog', { name: 'ann' })).toBeTruthy();
  expect(api.banPlayer).not.toHaveBeenCalled();
});

test('someone offline cannot be kicked, and the tooltip says why', async () => {
  show([player('bob')]);
  const d = await openPlayer('bob');
  const kick = d.getByRole('button', { name: 'Kick' }) as HTMLButtonElement;
  expect(kick.disabled).toBe(true);
  // Around the button, as a button that is off may not show its own.
  expect(kick.parentElement!.title).toBe('Only a player who is online can be kicked.');
});

test('making an admin is confirmed for this server only and adds to its own list', async () => {
  api.getAdminlist.mockResolvedValue({ adminlist: ['zoe'], inherited: ['gus'] });
  const onChanged = show([player('ann')]);
  fireEvent.click((await openPlayer('ann')).getByRole('button', { name: 'Make Admin' }));
  const ask = dialog('Make ann an admin?');
  expect(ask.getByText('This applies to Nauvis only, not your other servers.')).toBeTruthy();
  fireEvent.click(ask.getByRole('button', { name: 'Make Admin' }));
  await waitFor(() => expect(api.setAdminlist).toHaveBeenCalledWith('s1', { adminlist: ['zoe', 'ann'] }));
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
});

test('the first one on the whitelist is told it closes the server, and who that shuts out', async () => {
  show([player('ann'), player('bob'), player('cat')]);
  fireEvent.click((await openPlayer('ann')).getByRole('button', { name: 'Whitelist' }));
  const ask = dialog('Add ann to the whitelist?');
  expect(ask.getByText(/Adding ann turns it on: from then on, only players on the whitelist can join/)).toBeTruthy();
  expect(ask.getByText("2 other players who have joined before can't join again until you add them too.")).toBeTruthy();
  expect(ask.getByText('This applies to Nauvis only, not your other servers.')).toBeTruthy();
  cleanup();
  show([player('ann'), player('bob', { whitelisted: own })]);
  fireEvent.click((await openPlayer('ann')).getByRole('button', { name: 'Whitelist' }));
  expect(dialog('Add ann to the whitelist?').queryByText(/turns it on/)).toBeNull();
});

test('taking the last one off the whitelist says it opens the server', async () => {
  api.getWhitelist.mockResolvedValue({ whitelist: ['Ann'], inherited: [] });
  show([player('ann', { whitelisted: own })], { hasPassword: true });
  fireEvent.click((await openPlayer('ann')).getByRole('button', { name: 'Remove From Whitelist' }));
  const ask = dialog('Remove ann from the whitelist?');
  expect(ask.getByText(/from then on, anyone with the address and the password can join/)).toBeTruthy();
  fireEvent.click(ask.getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(api.setWhitelist).toHaveBeenCalledWith('s1', { whitelist: [] }));
});

test.each([
  [{ from: 'global' } as const, 'Global Config', /through Global Config\. They can't be removed here, because your other servers use that list too\. To change it, go to Global Config/],
  [{ from: 'template', template: 'Trains' } as const, 'Template Trains', /through the template Trains\. They can't be removed here, because other servers can use that template too\. To change it, open the template's Config tab/],
])('a name from %o shows where it is from, cannot be removed here, and says why on hover', async (from, source, why) => {
  show([player('gus', { admin: from, whitelisted: from })]);
  const row = await panel();
  for (const role of ['Admin', 'Whitelisted']) expect(row.getByRole('img', { name: role }).title).toBe(`${role} (${source})`);
  const d = await openPlayer('gus');
  expect(d.queryByRole('button', { name: /^Help for/ }), 'nothing beside the buttons to open').toBeNull();
  for (const name of ['Remove Admin', 'Remove From Whitelist']) {
    const button = d.getByRole('button', { name }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.parentElement!.title).toMatch(why);
    expect(button.getAttribute('aria-description')).toMatch(why);
  }
});

const addDialog = () => dialog('Add Player');
const typeName = (value: string) => fireEvent.change(addDialog().getByLabelText('Factorio username'), { target: { value } });
const pick = (name: RegExp) => fireEvent.click(addDialog().getByRole('radio', { name }));
const next = () => addDialog().getByRole('button', { name: 'Continue' }) as HTMLButtonElement;

test('Add Player needs a name and a choice of admin, whitelist or ban, with none picked for you', async () => {
  show([player('ann')]);
  fireEvent.click(await screen.findByRole('button', { name: 'Add Player' }));
  expect(addDialog().getAllByRole('radio').map((r) => (r as HTMLInputElement).checked)).toEqual([false, false, false]);
  expect(next().disabled).toBe(true);
  typeName('mal');
  expect(next().disabled, 'a name alone is not enough').toBe(true);
  pick(/^Ban/);
  expect(next().disabled).toBe(false);
  typeName('  ');
  expect(next().disabled, 'nor is a choice alone').toBe(true);
  typeName('two words');
  expect(addDialog().getByRole('alert').textContent).toMatch(/without spaces/);
  expect(next().disabled).toBe(true);
});

test.each([
  [/^Admin/, 'Make mal an admin?', 'Make Admin', 'setAdminlist'],
  [/^Whitelist/, 'Add mal to the whitelist?', 'Add to Whitelist', 'setWhitelist'],
] as const)('Add Player as %s confirms, then adds someone who never joined', async (choice, title, confirm, call) => {
  show([player('ann')]);
  fireEvent.click(await screen.findByRole('button', { name: 'Add Player' }));
  typeName(' mal ');
  pick(choice);
  fireEvent.click(next());
  fireEvent.click(within(await screen.findByRole('dialog', { name: title })).getByRole('button', { name: confirm }));
  await waitFor(() => expect(api[call]).toHaveBeenCalledWith('s1', { [call === 'setAdminlist' ? 'adminlist' : 'whitelist']: ['mal'] }));
});

test('banning from Add Player asks for the reason, and cancelling goes back to what was typed', async () => {
  show([player('ann')]);
  fireEvent.click(await screen.findByRole('button', { name: 'Add Player' }));
  typeName('mal');
  pick(/^Ban/);
  fireEvent.click(next());
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Ban mal?' })).getByRole('button', { name: 'Cancel' }));
  await screen.findByRole('dialog', { name: 'Add Player' });
  expect((addDialog().getByLabelText('Factorio username') as HTMLInputElement).value).toBe('mal');
  expect((addDialog().getByRole('radio', { name: /^Ban/ }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(next());
  const ask = within(await screen.findByRole('dialog', { name: 'Ban mal?' }));
  fireEvent.change(ask.getByLabelText('Reason'), { target: { value: 'spam' } });
  fireEvent.click(ask.getByRole('button', { name: 'Ban' }));
  await waitFor(() => expect(api.banPlayer).toHaveBeenCalledWith('s1', 'mal', 'spam'));
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('Add Player says when someone already is what was picked, however the name is typed', async () => {
  show([player('Ann', { admin: own }), player('eve', { banned: { ...bannedHere, reason: 'x' } })]);
  fireEvent.click(await screen.findByRole('button', { name: 'Add Player' }));
  typeName('ANN');
  pick(/^Admin/);
  expect(addDialog().getByRole('alert').textContent).toBe('Ann is already an admin.');
  expect(next().disabled).toBe(true);
  pick(/^Whitelist/);
  expect(next().disabled).toBe(false);
  typeName('eve');
  pick(/^Ban/);
  expect(addDialog().getByRole('alert').textContent).toBe('eve is already banned.');
});

test('unbanning says when the whitelist still keeps them out', async () => {
  show([player('eve', { joined: false, banned: { ...bannedHere, reason: 'x' } }), player('ann', { whitelisted: own })]);
  fireEvent.click((await openPlayer('eve')).getByRole('button', { name: 'Unban' }));
  const ask = dialog('Unban eve?');
  expect(ask.getByText(/they aren't on the whitelist/)).toBeTruthy();
  fireEvent.click(ask.getByRole('button', { name: 'Unban' }));
  await waitFor(() => expect(api.unbanPlayer).toHaveBeenCalledWith('s1', 'eve'));
});

test.each([
  [{ from: 'global' } as const, 'Global Config', /banned through Global Config\. They can't be unbanned here, because your other servers use that list too\. To change it, go to Global Config → Ban list/],
  [{ from: 'template', template: 'Trains' } as const, 'Template Trains', /banned through the template Trains\. .* open the template's Config tab → Ban list/],
])('a ban from %o shows its reason and where it is from, and cannot be lifted here', async (source, name, why) => {
  show([player('gus', { banned: { reason: 'griefing', source, waiting: false } }), player('ann')]);
  expect(names(await panel())).toEqual(['ann', 'gus']);
  const mark = (await panel()).getByText(`griefing (${name})`);
  expect(mark.title).toMatch(why);
  const unban = (await openPlayer('gus')).getByRole('button', { name: 'Unban' }) as HTMLButtonElement;
  expect(unban.disabled).toBe(true);
  expect(unban.parentElement!.title).toMatch(why);
});

test('a ban the running server has not been told about yet says so', async () => {
  show([player('gus', { banned: { reason: 'x', source: { from: 'global' }, waiting: true } })]);
  expect((await openPlayer('gus')).getByText(/couldn't add this ban to the running server yet/)).toBeTruthy();
});

test('banning an admin says they stay on the admin list', async () => {
  show([player('gus', { admin: own })]);
  fireEvent.click((await openPlayer('gus')).getByRole('button', { name: 'Ban' }));
  expect((await screen.findByRole('dialog', { name: 'Ban gus?' })).textContent).toMatch(/gus stays on the admin list and the whitelist/);
});

const many = (count: number, more: Partial<PlayerEntry> = {}) => Array.from({ length: count }, (_, i) => player(`p${String(i).padStart(2, '0')}`, more));
const toggle = (s: ReturnType<typeof within>) => s.queryByRole('button', { name: /^Show (all|fewer)/ });

test('a list only just longer than 10 shows everyone, with no button for one or two names', async () => {
  show(many(12));
  const all = await panel();
  expect([names(all).length, toggle(all)]).toEqual([12, null]);
});

test('a long list shows its first 10, then everyone and back', async () => {
  show(many(13));
  const s = await panel();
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
});

test('the button says when banned players are among those it hides', async () => {
  show([...many(12), ...['x', 'y', 'z'].map((n) => player(n, { banned: { ...bannedHere, reason: 'x' } }))]);
  expect(toggle(await panel())!.textContent).toBe('Show all 15 (3 banned)');
});

test('everyone online shows, however many there are', async () => {
  show([...many(20).map((p, i) => ({ ...p, online: i !== 3 && i < 14 })), player('zed', { online: true })]);
  const s = await panel();
  expect(names(s)).toHaveLength(14);
  expect(s.getAllByRole('img', { name: 'Online' })).toHaveLength(14);
  expect(toggle(s)!.textContent).toBe('Show all 21');
});

test('an opened list stays open when the tab reloads by itself', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    show(many(15));
    const s = await panel();
    fireEvent.click(toggle(s)!);
    api.players.mockResolvedValue({ ...(await api.players()), players: many(16) });
    await vi.advanceTimersByTimeAsync(6000);
    expect(names(await panel())).toHaveLength(16);
  } finally {
    vi.useRealTimers();
  }
});
