import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { Server } from '../types';
import { Dashboard } from './Dashboard';

const apiMocks = vi.hoisted(() => ({
  listServers: vi.fn(),
  listDrafts: vi.fn(),
  status: vi.fn(),
  systemStatus: vi.fn(),
  listModpacks: vi.fn(),
  discardDraft: vi.fn(),
  createDraft: vi.fn(),
  updateDraft: vi.fn(),
  setDraftTemplate: vi.fn(),
  getGlobalDefaults: vi.fn(),
  stop: vi.fn(),
}));
const navigate = vi.hoisted(() => vi.fn());

vi.mock('../api', () => ({ api: apiMocks }));
vi.mock('react-router-dom', () => ({
  useNavigate: () => navigate,
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));

const server: Server = {
  id: 'server-1', name: 'Nauvis', subdomain: 'nauvis', description: '', maxPlayers: 0,
  gamePort: 34197, rconPort: 27015, saveName: 'world.zip', generateNewSave: false,
  gameMode: 'vanilla', hasFactorioCredentials: false,
  containerId: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  status: 'running', createdAt: '', updatedAt: '', appliedModpackId: null, factorioTag: 'stable',
  factorioImage: 'factoriotools/factorio:stable', autoRestartTemplates: false, autoRestartUpdates: false, autoRestart: false, dnsEnabled: false,
  backupKeepManual: 7,
  overrides: { maxPlayers: false, autoRestartTemplates: false, autoRestartUpdates: false, autoRestart: false, backupKeepManual: false },
};

beforeEach(() => {
  apiMocks.listServers.mockResolvedValue({ servers: [server] });
  apiMocks.listDrafts.mockResolvedValue({ drafts: [] });
  apiMocks.listModpacks.mockResolvedValue({ modpacks: [] });
  apiMocks.status.mockResolvedValue({ id: 'server-1', status: 'running', running: true, factorioVersion: '2.0.99' });
  apiMocks.systemStatus.mockRejectedValue(new Error('not relevant to this test'));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Dashboard', () => {
  test('servers are grouped by template: built-in, then custom, then none, with drafts in their group', async () => {
    const t = (id: string, name: string, builtin = false) => ({ id, name, builtin, runsVersion: '2.1.25', published: true, draftOf: null });
    apiMocks.listModpacks.mockResolvedValue({ modpacks: [t('c', 'Spectrum'), t('b', 'Space Age (Stable)', true), t('e', 'Empty')] });
    apiMocks.listServers.mockResolvedValue({ servers: [
      { ...server, appliedModpackId: 'c' },
      { ...server, id: 'server-2', name: 'Base one', appliedModpackId: 'b' },
      { ...server, id: 'server-3', name: 'Loose' },
    ] });
    apiMocks.listDrafts.mockResolvedValue({ drafts: [{ id: 'd1', source: 'save', name: '', templateId: 'c' }] });
    render(<Dashboard onOpen={vi.fn()} />);
    await screen.findByText('Base one');
    const groups = screen.getAllByRole('region').sort((a, b) => Number(a.style.order) - Number(b.style.order));
    // Alternating columns: the first and third groups on the left, the second on the right.
    const columns = [...document.querySelectorAll('.server-group-column')];
    expect(columns.map((c) => [...c.querySelectorAll('section')].map((g) => g.getAttribute('aria-label'))))
      .toEqual([['Space Age (Stable)', 'No template'], ['Spectrum']]);
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['Space Age (Stable)', 'Spectrum', 'No template']);
    expect(within(groups[1]).getByText('Nauvis')).toBeTruthy();
    expect(within(groups[1]).getByText('Unnamed new server')).toBeTruthy();
    expect(within(groups[2]).getByText('Loose')).toBeTruthy();
    expect(within(groups[0]).getByRole('button', { name: 'Restart all' })).toBeTruthy();
    expect(within(groups[2]).queryByRole('button', { name: 'New server' })).toBeNull();
    expect(within(groups[1]).queryByText(/Factorio 2.0.99/)).toBeNull();
    expect(within(groups[2]).getByText('Factorio 2.0.99')).toBeTruthy();
  });

  test('a lone group takes the whole width, with its servers two across', async () => {
    apiMocks.listServers.mockResolvedValue({ servers: [server, { ...server, id: 'server-2', name: 'Vulcanus' }] });
    render(<Dashboard onOpen={vi.fn()} />);
    await screen.findByText('Vulcanus');
    const groups = document.querySelector('.server-groups')!;
    expect(groups.classList.contains('single')).toBe(true);
    expect(document.querySelectorAll('.server-group-column')).toHaveLength(1);
    const cards = groups.querySelector('.server-group-cards')!;
    expect(within(cards as HTMLElement).getByText('Nauvis')).toBeTruthy();
    expect(within(cards as HTMLElement).getByText('Vulcanus')).toBeTruthy();
  });

  test('two or more groups keep the two columns', async () => {
    const t = (id: string, name: string) => ({ id, name, builtin: true, runsVersion: '2.1.25', published: true, draftOf: null });
    apiMocks.listModpacks.mockResolvedValue({ modpacks: [t('b', 'Space Age (Stable)')] });
    apiMocks.listServers.mockResolvedValue({ servers: [{ ...server, appliedModpackId: 'b' }, { ...server, id: 'server-2', name: 'Loose' }] });
    render(<Dashboard onOpen={vi.fn()} />);
    await screen.findByText('Loose');
    expect(document.querySelector('.server-groups')!.classList.contains('single')).toBe(false);
    expect(document.querySelectorAll('.server-group-column')).toHaveLength(2);
  });

  test('has no status banner: Docker and the public IP are in the top bar, the version in FSM Settings', async () => {
    render(<Dashboard onOpen={vi.fn()} />);
    await screen.findByText('Nauvis');
    expect(document.querySelector('.system-bar')).toBeNull();
    expect(screen.queryByText(/ports used/i)).toBeNull();
  });

  test('shows players online on the right of a running server\'s card', async () => {
    apiMocks.status.mockResolvedValue({ id: 'server-1', status: 'running', running: true, factorioVersion: '2.0.99', players: { count: 3, names: [] }, startedAt: new Date(Date.now() - 125 * 60_000).toISOString() });
    apiMocks.listServers.mockResolvedValue({ servers: [{ ...server, maxPlayers: 8, folder: '/mnt/user/appdata/fsm/servers/server-1', playTime: { seconds: 9000, at: '2026-12-04T12:00:00Z' }, diskBytes: 1_500_000_000 }] });
    render(<Dashboard onOpen={vi.fn()} />);
    const players = await screen.findByTitle('Players online');
    expect(screen.getByTitle('/mnt/user/appdata/fsm/servers/server-1').textContent).toMatch(/Folder: servers\/server-1/);
    expect(players.textContent).toBe('3 / 8');
    expect(players.querySelector('svg')).toBeTruthy();
    expect(screen.getByTitle('Time since it started').textContent).toBe('Up 2h 5m');
    expect(screen.getByText('Played 2h 30m')).toBeTruthy();
    expect(screen.getByText('Disk 1.5 GB')).toBeTruthy();
    expect(screen.getByText('Port:').textContent).toBe('Port: 34197');
    expect(screen.queryByRole('button', { name: 'Copy address' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy subdomain' })).toBeNull();
  });

  test('a server nobody has played yet shows its play time too', async () => {
    apiMocks.listServers.mockResolvedValue({ servers: [{ ...server, playTime: { seconds: 0, at: '2026-12-04T12:00:00Z' } }] });
    render(<Dashboard onOpen={vi.fn()} />);
    expect(await screen.findByText('Played under 15m')).toBeTruthy();
  });

  test('with DNS on, the subdomain shows with a copy button, and the port below it', async () => {
    apiMocks.systemStatus.mockResolvedValue({
      version: 'dev', docker: { ok: true }, dns: { enabled: true, baseDomain: 'games.example.com', hostRecord: 'fsm.games.example.com' },
      ddns: {}, ports: { game: { range: [34197, 34296], used: 0, external: 0, total: 1 }, rcon: { used: 0, external: 0, total: 1 } },
    });
    apiMocks.listServers.mockResolvedValue({ servers: [{ ...server, connectHost: 'nauvis.games.example.com' }] });
    render(<Dashboard onOpen={vi.fn()} />);
    expect((await screen.findByTitle(/^For players to type into Connect to address.*UDP ports 34197–34296/)).textContent).toMatch(/^Subdomain: nauvis.games.example.com/);
    expect(screen.queryByTitle('fsm.games.example.com:34197')).toBeNull();
    expect(screen.getByText('Port:').textContent).toBe('Port: 34197');
  });

  const system = (dnsOn: boolean, lastIp?: string) => ({
    version: 'dev', docker: { ok: true },
    dns: dnsOn ? { enabled: true, baseDomain: 'games.example.com', hostRecord: 'fsm.games.example.com' } : { enabled: false, baseDomain: null, hostRecord: null },
    ddns: { enabled: dnsOn, running: true, lastIp, intervalSeconds: 300 },
    ports: { game: { range: [34197, 34296] } },
  });

  test('how to forward the ports shows once there is a server to join', async () => {
    const title = 'Let players outside your network join';
    apiMocks.systemStatus.mockResolvedValue(system(false));
    const { unmount } = render(<Dashboard onOpen={vi.fn()} />);
    expect(await screen.findByText(title)).toBeTruthy();
    unmount();
    apiMocks.listServers.mockResolvedValue({ servers: [] });
    render(<Dashboard onOpen={vi.fn()} />);
    await screen.findByText(/No servers yet/);
    expect(screen.queryByText(title)).toBeNull();
  });

  test('a release that comes out while the dashboard is open shows by itself, below how to forward the ports', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const update = { enabled: true, latestVersion: '2.4.1', url: 'https://example.com/release', updateAvailable: false };
      apiMocks.systemStatus.mockResolvedValue({ ...system(false), version: '2.4.1', update });
      render(<Dashboard onOpen={vi.fn()} />);
      await screen.findByText('Let players outside your network join');
      expect(document.querySelectorAll('.banner')).toHaveLength(1);
      apiMocks.systemStatus.mockResolvedValue({ ...system(false), version: '2.4.1', update: { ...update, latestVersion: '2.5.0', updateAvailable: true } });
      await act(() => vi.advanceTimersByTimeAsync(15_000));
      const banners = [...document.querySelectorAll('.banner')].map((b) => b.textContent);
      expect(banners).toHaveLength(2);
      expect(banners[1]).toContain('FSM 2.5.0 is available');
    } finally {
      vi.useRealTimers();
    }
  });

  test('without DNS, the public IP and port show with a copy button that copies exactly that', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    try {
      apiMocks.systemStatus.mockResolvedValue(system(false, '203.0.113.42'));
      // A domain kept from when DNS was on still gives the server a name, which no longer works.
      apiMocks.listServers.mockResolvedValue({ servers: [{ ...server, connectHost: 'nauvis.games.example.com' }] });
      const onOpen = vi.fn();
      render(<Dashboard onOpen={onOpen} />);
      const copy = await screen.findByRole('button', { name: 'Copy address' });
      expect(copy.closest('.copy-value')!.textContent).toMatch(/^Address: 203\.0\.113\.42:34197/);
      expect(screen.getByTitle(/UDP ports 34197–34296 must be forwarded on your router/)).toBeTruthy();
      expect(screen.queryByText('Port:')).toBeNull();
      expect(screen.queryByText('nauvis.games.example.com')).toBeNull();
      fireEvent.click(copy);
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('203.0.113.42:34197'));
      expect(onOpen).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('with DNS on, a server with a name shows no IP, and one with its own DNS off shows its IP and port', async () => {
    apiMocks.systemStatus.mockResolvedValue(system(true, '203.0.113.42'));
    apiMocks.listServers.mockResolvedValue({ servers: [
      { ...server, dnsEnabled: true, connectHost: 'nauvis.games.example.com' },
      { ...server, id: 'server-2', name: 'Vulcanus', gamePort: 34198 },
    ] });
    render(<Dashboard onOpen={vi.fn()} />);
    await screen.findByText('203.0.113.42:34198');
    const card = (name: string) => screen.getByText(name).closest('.server-card')!.querySelector('.server-addresses')!.textContent;
    expect(card('Nauvis')).toMatch(/^Subdomain: nauvis\.games\.example\.com Port: 34197$/);
    expect(card('Vulcanus')).toMatch(/^Address: 203\.0\.113\.42:34198 $/);
  });

  test('until the public IP is known, only the port shows', async () => {
    apiMocks.systemStatus.mockResolvedValue(system(false));
    render(<Dashboard onOpen={vi.fn()} />);
    await screen.findByText('Nauvis');
    await waitFor(() => expect(apiMocks.systemStatus).toHaveBeenCalled());
    expect(screen.getByText('Port:').textContent).toBe('Port: 34197');
    expect(screen.queryByRole('button', { name: 'Copy address' })).toBeNull();
  });

  test('shows the running game version without repeating overview-only details', async () => {
    render(<Dashboard onOpen={vi.fn()} />);

    expect(await screen.findByText('Factorio 2.0.99')).toBeTruthy();
    expect(screen.queryByText('Image: factoriotools/factorio:stable')).toBeNull();
    expect(screen.queryByText(server.containerId!)).toBeNull();
    expect(screen.queryByText('Container ID')).toBeNull();
  });
});

test('a template\'s New server goes straight to a custom server on it, at the World step', async () => {
  apiMocks.listModpacks.mockResolvedValue({ modpacks: [{ id: 'c', name: 'Spectrum', published: true, draftOf: null }] });
  apiMocks.listServers.mockResolvedValue({ servers: [{ ...server, appliedModpackId: 'c' }] });
  apiMocks.createDraft.mockResolvedValue({ draft: { id: 'd9' } });
  apiMocks.updateDraft.mockResolvedValue({});
  apiMocks.setDraftTemplate.mockResolvedValue({ missing: [] });
  apiMocks.getGlobalDefaults.mockResolvedValue({ defaults: { modpackId: null } });
  render(<Dashboard onOpen={vi.fn()} />);
  fireEvent.click(await within(await screen.findByRole('region', { name: 'Spectrum' })).findByRole('button', { name: 'New server' }));
  await waitFor(() => expect(navigate).toHaveBeenCalledWith('/servers/new/d9'));
  expect(apiMocks.createDraft).toHaveBeenCalledWith({ source: 'generate' });
  expect(apiMocks.updateDraft).toHaveBeenCalledWith('d9', { flow: 'custom', step: 'world', chosenTemplateId: 'c' });
  expect(apiMocks.setDraftTemplate).not.toHaveBeenCalled();
});

test('Stop all stops every running server after asking, and says who is online', async () => {
  apiMocks.listServers.mockResolvedValue({ servers: [
    server, { ...server, id: 'server-2', name: 'Second' }, { ...server, id: 'server-3', name: 'Off', status: 'stopped' },
  ] });
  apiMocks.status.mockImplementation(async (id: string) => ({ id, status: id === 'server-3' ? 'stopped' : 'running', running: id !== 'server-3', players: { count: id === 'server-1' ? 2 : 0, names: [] } }));
  apiMocks.stop.mockResolvedValue({ ok: true });
  render(<Dashboard onOpen={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Stop all (2)' }));
  expect(screen.getByText('Nauvis, Second stop now. 2 players are online and will be disconnected.')).toBeTruthy();
  fireEvent.click(screen.getAllByRole('button', { name: 'Stop all' }).pop()!);
  await waitFor(() => expect(apiMocks.stop).toHaveBeenCalledTimes(2));
  expect(apiMocks.stop).toHaveBeenCalledWith('server-1');
  expect(apiMocks.stop).toHaveBeenCalledWith('server-2');
});

test('discarding a brought save from the dashboard says its template is deleted too', async () => {
  apiMocks.listDrafts.mockResolvedValue({ drafts: [{ id: 'd1', source: 'save', name: 'Brought', templateId: null, importTemplateId: 'm1' }] });
  apiMocks.discardDraft.mockResolvedValue(undefined);
  render(<Dashboard onOpen={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
  expect(screen.getByText(/the template made from its save are deleted/)).toBeTruthy();
  fireEvent.click(screen.getAllByRole('button', { name: 'Discard' }).pop()!);
  await waitFor(() => expect(apiMocks.discardDraft).toHaveBeenCalledWith('d1'));
});

test('Stop all is hidden when nothing is running', async () => {
  apiMocks.listServers.mockResolvedValue({ servers: [{ ...server, status: 'stopped' }] });
  apiMocks.status.mockResolvedValue({ id: 'server-1', status: 'stopped', running: false });
  render(<Dashboard onOpen={vi.fn()} />);
  await screen.findByText('Nauvis');
  expect(screen.queryByRole('button', { name: /^Stop all/ })).toBeNull();
});

test('a stopped server is one line with only World and Start; one with a world warning keeps its card', async () => {
  apiMocks.listServers.mockResolvedValue({ servers: [{ ...server, status: 'stopped' }] });
  apiMocks.status.mockResolvedValue({ id: 'server-1', status: 'stopped', running: false });
  const { unmount } = render(<Dashboard onOpen={vi.fn()} />);
  const card = (await screen.findByRole('button', { name: 'Start' })).closest('.server-card')!;
  expect(card.classList.contains('server-collapsed')).toBe(true);
  expect(card.textContent).not.toMatch(/Port:/);
  expect([...card.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['World', 'Start']);
  unmount();

  apiMocks.listServers.mockResolvedValue({ servers: [{ ...server, status: 'stopped', worldWarning: { at: '', missing: ['foo'], backup: null } }] });
  render(<Dashboard onOpen={vi.fn()} />);
  const full = (await screen.findByRole('button', { name: 'Start' })).closest('.server-card')!;
  expect(full.classList.contains('server-collapsed')).toBe(false);
});

test('a server\'s card can be reached and opened from the keyboard, and Enter on its own buttons doesn\'t open it', async () => {
  for (const status of ['running', 'stopped'] as const) {
    apiMocks.listServers.mockResolvedValue({ servers: [{ ...server, status }] });
    apiMocks.status.mockResolvedValue({ id: 'server-1', status, running: status === 'running', factorioVersion: '2.0.99' });
    const onOpen = vi.fn();
    render(<Dashboard onOpen={onOpen} />);
    const card = await screen.findByRole('link', { name: 'Nauvis' });
    expect(card.tabIndex).toBe(0);
    const button = await within(card).findByRole('button', { name: status === 'running' ? 'Stop' : 'Start' });
    fireEvent.keyDown(button, { key: 'Enter' });
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(onOpen).toHaveBeenCalledWith('server-1');
    cleanup();
  }
});
