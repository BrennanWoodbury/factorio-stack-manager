import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { Server } from '../types';
import { Dashboard } from './Dashboard';

const apiMocks = vi.hoisted(() => ({
  checkImageUpdate: vi.fn(),
  applyImageUpdate: vi.fn(),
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
  autoBackup: false, backupIntervalMinutes: 60, backupKeep: 7, backupKeepManual: 7,
  overrides: { maxPlayers: false, autoRestartTemplates: false, autoRestartUpdates: false, autoRestart: false, autoBackup: false, backupIntervalMinutes: false, backupKeep: false, backupKeepManual: false },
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
  test('shows version help with the settings info icon and an accessible description', async () => {
    const capacity = { used: 0, external: 0, total: 81 };
    apiMocks.systemStatus.mockResolvedValue({
      version: 'dev', docker: { ok: true }, dns: { enabled: false },
      ports: { game: capacity, rcon: capacity },
    });
    render(<Dashboard onOpen={vi.fn()} />);

    const button = await screen.findByRole('button', {
      name: 'About this version', description: /version of Factorio Stack Manager/,
    });
    expect(within(button).getByTestId('InfoOutlinedIcon')).toBeTruthy();
  });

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

  test('the top bar counts new servers not created yet; the header has the rest', async () => {
    apiMocks.listServers.mockResolvedValue({ servers: [
      server, { ...server, id: 'server-2', status: 'stopped' }, { ...server, id: 'server-3', status: 'crashed' }, { ...server, id: 'server-4', status: 'stopped' },
    ] });
    apiMocks.status.mockImplementation(async (id: string) => ({ id, status: id === 'server-1' ? 'running' : id === 'server-3' ? 'crashed' : 'stopped', running: id === 'server-1' }));
    apiMocks.listDrafts.mockResolvedValue({ drafts: [{ id: 'd1', source: 'generate', name: '' }] });
    render(<Dashboard onOpen={vi.fn()} />);
    const count = (label: string) => screen.getByText(label, { selector: '.l' }).previousElementSibling?.textContent;
    await waitFor(() => expect(count('Not created yet')).toBe('1'));
    expect(screen.queryByText('Running', { selector: '.l' })).toBeNull();
  });

  test('shows players online on the right of a running server\'s card', async () => {
    apiMocks.status.mockResolvedValue({ id: 'server-1', status: 'running', running: true, factorioVersion: '2.0.99', players: { count: 3, names: [] }, startedAt: new Date(Date.now() - 125 * 60_000).toISOString() });
    apiMocks.listServers.mockResolvedValue({ servers: [{ ...server, maxPlayers: 8, folder: '/mnt/user/appdata/fsm/servers/server-1', playTime: { seconds: 9000, at: '2026-12-04T12:00:00Z' } }] });
    render(<Dashboard onOpen={vi.fn()} />);
    const players = await screen.findByTitle('Players online');
    expect(screen.getByTitle('/mnt/user/appdata/fsm/servers/server-1').textContent).toMatch(/Folder: servers\/server-1/);
    expect(players.textContent).toBe('👥 3 / 8');
    expect(screen.getByTitle('Time since it started').textContent).toBe('Up 2h 5m');
    expect(screen.getByText('Played 2h 30m')).toBeTruthy();
    expect(screen.getByText('Port:').textContent).toBe('Port: 34197');
    expect(screen.queryByRole('button', { name: 'Copy address' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy subdomain' })).toBeNull();
  });

  test('with DNS on, the address uses the DNS host, and the subdomain shows without a port', async () => {
    apiMocks.systemStatus.mockResolvedValue({
      version: 'dev', docker: { ok: true }, dns: { enabled: true, baseDomain: 'games.example.com', hostRecord: 'fsm.games.example.com' },
      ddns: {}, ports: { game: { used: 0, external: 0, total: 1 }, rcon: { used: 0, external: 0, total: 1 } },
    });
    apiMocks.listServers.mockResolvedValue({ servers: [{ ...server, connectHost: 'nauvis.games.example.com' }] });
    render(<Dashboard onOpen={vi.fn()} />);
    expect(await screen.findByTitle('fsm.games.example.com:34197')).toBeTruthy();
    expect(screen.getByTitle('nauvis.games.example.com').textContent).toMatch(/^Subdomain: nauvis.games.example.com/);
  });

  test('shows the running game version without repeating overview-only details', async () => {
    render(<Dashboard onOpen={vi.fn()} />);

    expect(await screen.findByText('Factorio 2.0.99')).toBeTruthy();
    expect(screen.queryByText('Image: factoriotools/factorio:stable')).toBeNull();
    expect(screen.queryByText(server.containerId!)).toBeNull();
    expect(screen.queryByText('Container ID')).toBeNull();
  });
});

test('reviews the available image on the dashboard before applying it to this server', async () => {
  const onOpen = vi.fn();
  apiMocks.checkImageUpdate.mockResolvedValue({
    image: server.factorioImage, currentId: 'old-id', targetId: 'new-id',
    currentVersion: '2.0.99', targetVersion: '2.0.100', available: true, running: true,
  });
  apiMocks.applyImageUpdate.mockResolvedValue({ ok: true });
  render(<Dashboard onOpen={onOpen} />);

  fireEvent.click(await screen.findByRole('button', { name: 'Check for update' }));
  const review = within(await screen.findByRole('dialog'));
  expect(review.getByText('2.0.99')).toBeTruthy();
  expect(review.getByText('2.0.100')).toBeTruthy();
  expect(review.getByText(/will restart/i)).toBeTruthy();
  expect(apiMocks.applyImageUpdate).not.toHaveBeenCalled();

  fireEvent.click(review.getByRole('button', { name: 'Apply update' }));
  await screen.findByRole('button', { name: 'Check for update' });
  expect(apiMocks.applyImageUpdate).toHaveBeenCalledWith('server-1', 'new-id');
  expect(onOpen).not.toHaveBeenCalled();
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
  expect(apiMocks.updateDraft).toHaveBeenCalledWith('d9', { flow: 'custom', step: 'world' });
  expect(apiMocks.setDraftTemplate).toHaveBeenCalledWith('d9', 'c');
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

test('Stop all is hidden when nothing is running', async () => {
  apiMocks.listServers.mockResolvedValue({ servers: [{ ...server, status: 'stopped' }] });
  apiMocks.status.mockResolvedValue({ id: 'server-1', status: 'stopped', running: false });
  render(<Dashboard onOpen={vi.fn()} />);
  await screen.findByText('Nauvis');
  expect(screen.queryByRole('button', { name: /^Stop all/ })).toBeNull();
});
