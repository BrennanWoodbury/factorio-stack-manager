import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Server } from '../types';
import { ServerDetail } from './ServerDetail';
import { ServerGeneralTab } from './ServerGeneralTab';

const apiMocks = vi.hoisted(() => ({
  getServer: vi.fn(),
  status: vi.fn(),
  systemStatus: vi.fn(),
  getDns: vi.fn().mockResolvedValue({ dns: null }),
  getGlobalDefaults: vi.fn().mockResolvedValue({ defaults: null }),
  restarts: vi.fn().mockResolvedValue({ pending: {}, events: [] }),
  startRestartCountdown: vi.fn().mockResolvedValue(undefined),
  updateSettings: vi.fn(),
  getSettings: vi.fn().mockResolvedValue({ settings: null }),
  getAdminlist: vi.fn().mockResolvedValue({ adminlist: [], inherit: true, inherited: [], ignored: [] }),
  getBanlist: vi.fn().mockResolvedValue({ banlist: [], inherit: true, inherited: [], ignored: [] }),
  getWhitelist: vi.fn().mockResolvedValue({ whitelist: [], inherit: true, inherited: [], ignored: [] }),
  listModpacks: vi.fn().mockResolvedValue({ modpacks: [
    { id: 't1', name: 'Trains', published: true, modCount: 3 }, { id: 't2', name: 'Vanilla', published: true, modCount: 0 },
  ] }),
  templateChange: vi.fn(),
  applyModpack: vi.fn(),
}));

vi.mock('../api', () => ({ api: apiMocks }));
vi.mock('react-router-dom', () => ({
  useSearchParams: () => [new URLSearchParams(), vi.fn()],
  useNavigate: () => vi.fn(),
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
}));

const server = (containerId: string | null): Server => ({
  id: 'server-1', name: 'Nauvis', subdomain: 'nauvis', description: '', maxPlayers: 0,
  gamePort: 34197, rconPort: 27015, saveName: 'world.zip', generateNewSave: false,
  gameMode: 'vanilla', hasFactorioCredentials: false, containerId, status: 'running',
  createdAt: '2026-08-05T00:00:00Z', updatedAt: '2026-08-05T00:00:00Z', appliedModpackId: null,
  factorioTag: 'stable', factorioImage: 'factoriotools/factorio:stable', autoRestart: false, autoRestartTemplates: false, autoRestartUpdates: false,
  dnsEnabled: false, backupKeepManual: 7,
  overrides: { maxPlayers: false, autoRestartTemplates: false, autoRestartUpdates: false, autoRestart: false, backupKeepManual: false },
});

beforeEach(() => {
  apiMocks.systemStatus.mockRejectedValue(new Error('not relevant to this test'));
  apiMocks.status.mockResolvedValue({ id: 'server-1', status: 'running', running: true, factorioVersion: '2.0.99' });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ServerDetail overview', () => {
  test('shows the full container ID in the server overview', async () => {
    const id = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    apiMocks.getServer.mockResolvedValue({ server: { ...server(id), diskBytes: 2_000_000 } });

    render(<ServerDetail id="server-1" onBack={vi.fn()} />);

    expect(await screen.findByText('Container ID')).toBeTruthy();
    expect(screen.getByText(id)).toBeTruthy();
    expect(screen.getByText('Disk use (world, saves, autosaves)')).toBeTruthy();
    expect(screen.getByText('2 MB')).toBeTruthy();
  });

  test('hides subdomain and connect host while DNS is not set up', async () => {
    apiMocks.getServer.mockResolvedValue({ server: server(null) });
    render(<ServerDetail id="server-1" onBack={vi.fn()} />);
    expect(await screen.findByText('Container ID')).toBeTruthy();
    expect(screen.queryByText('Subdomain')).toBeNull();
    expect(screen.queryByText('Connect host')).toBeNull();
  });

  const system = (dnsOn: boolean, lastIp?: string) => ({ docker: { ok: true }, dns: { enabled: dnsOn }, ddns: { lastIp }, ports: { game: { range: [34197, 34296] } } });
  const row = (label: string) => screen.queryByText(label, { selector: 'th' })?.closest('tr')!.querySelector('td')!.textContent ?? null;

  test('without DNS, the address is at the top with a copy button and in the overview', async () => {
    apiMocks.systemStatus.mockResolvedValue(system(false, '203.0.113.42'));
    apiMocks.getServer.mockResolvedValue({ server: server(null) });
    render(<ServerDetail id="server-1" onBack={vi.fn()} />);
    const copy = await screen.findByRole('button', { name: 'Copy address' });
    expect(copy.closest('.copy-value')!.textContent).toMatch(/^Address: 203\.0\.113\.42:34197/);
    expect(row('Address')).toBe('203.0.113.42:34197');
    expect(row('Subdomain')).toBeNull();
    expect(row('Connect host')).toBeNull();
  });

  test('with DNS on, the overview shows the name, or the address when this server is left out of DNS', async () => {
    apiMocks.systemStatus.mockResolvedValue(system(true, '203.0.113.42'));
    apiMocks.getServer.mockResolvedValue({ server: { ...server(null), dnsEnabled: true, connectHost: 'nauvis.example.com' } });
    const { unmount } = render(<ServerDetail id="server-1" onBack={vi.fn()} />);
    await screen.findByRole('button', { name: 'Copy subdomain' });
    expect(row('Connect host')).toBe('nauvis.example.com');
    expect(row('Address')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy address' })).toBeNull();
    unmount();

    apiMocks.getServer.mockResolvedValue({ server: server(null) });
    render(<ServerDetail id="server-1" onBack={vi.fn()} />);
    await screen.findByRole('button', { name: 'Copy address' });
    expect(row('Address')).toBe('203.0.113.42:34197');
    expect(row('Connect host')).toBeNull();
  });

  test('a server left out of DNS says to use IP:port until the public IP is known', async () => {
    apiMocks.systemStatus.mockResolvedValue(system(true));
    apiMocks.getServer.mockResolvedValue({ server: server(null) });
    render(<ServerDetail id="server-1" onBack={vi.fn()} />);
    await screen.findByText('Connect host');
    expect(row('Connect host')).toBe('(not in DNS — use IP:port)');
    expect(screen.getByText('Port:').textContent).toBe('Port: 34197');
  });

  test('identifies a server that has not created a container yet', async () => {
    apiMocks.getServer.mockResolvedValue({ server: server(null) });

    render(<ServerDetail id="server-1" onBack={vi.fn()} />);

    expect(await screen.findByText('not created')).toBeTruthy();
  });

  test('keeps the configured image and running game version together in the overview', async () => {
    apiMocks.getServer.mockResolvedValue({ server: server('container-id') });

    render(<ServerDetail id="server-1" onBack={vi.fn()} />);

    expect(await screen.findByText('Factorio image')).toBeTruthy();
    expect(screen.getByText('factoriotools/factorio:stable')).toBeTruthy();
    expect(screen.getByText('Game Version')).toBeTruthy();
    expect(screen.getByText('2.0.99')).toBeTruthy();
  });
});

test('the General tab shows the Server Template, its Factorio version, and how to change it', async () => {
  const { rerender } = render(<ServerGeneralTab server={{ ...server('container'), modpackMounted: true, appliedModpackId: 't1', templateName: 'Trains', factorioTag: '2.1.25' }} onChanged={vi.fn()} onDeleted={vi.fn()} />);
  const section = within(screen.getByRole('region', { name: 'Server Template' }));
  expect((section.getByRole('link', { name: 'Trains' }) as HTMLAnchorElement).getAttribute('href')).toBe('/modpacks/t1');
  expect(section.getByText(/It follows this template/)).toBeTruthy();
  expect(section.getByText('2.1.25')).toBeTruthy();
  const change = (await section.findByLabelText('Change template')) as HTMLSelectElement;
  expect([...change.options].map((o) => o.textContent)).toEqual(['Choose a Server Template…', 'Vanilla (0 mods)']);
  expect(section.queryByRole('button', { name: 'Follow this template again' })).toBeNull();

  // Its own copy from an earlier version: a way back.
  rerender(<ServerGeneralTab server={{ ...server('container'), modpackMounted: false, appliedModpackId: 't1', templateName: 'Trains' }} onChanged={vi.fn()} onDeleted={vi.fn()} />);
  expect(section.getByRole('button', { name: 'Follow this template again' })).toBeTruthy();
  expect(section.getByText(/own copy of the mods/)).toBeTruthy();

  rerender(<ServerGeneralTab server={server('container')} onChanged={vi.fn()} onDeleted={vi.fn()} />);
  expect(section.getByText(/has no Server Template/)).toBeTruthy();
});

test('a server has no Map gen tab: its world settings are chosen when it is created', async () => {
  apiMocks.getServer.mockResolvedValue({ server: { ...server('container'), hasWorld: false } });
  render(<ServerDetail id="srv1" onBack={vi.fn()} />);
  await screen.findByRole('button', { name: 'Overview' });
  expect(screen.queryByRole('button', { name: 'Map gen' })).toBeNull();
});

test('a running server can start the 5-minute restart countdown from its page', async () => {
  apiMocks.getServer.mockResolvedValue({ server: server('container') });
  apiMocks.status.mockResolvedValue({ status: 'running', running: true });
  render(<ServerDetail id="server-1" onBack={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Restart in 5 minutes' }));
  await vi.waitFor(() => expect(apiMocks.startRestartCountdown).toHaveBeenCalledWith('server-1'));
});

test('servers have no per-server image update controls', async () => {
  apiMocks.getServer.mockResolvedValue({ server: server('container') });
  render(<ServerDetail id="server-1" onBack={vi.fn()} />);
  await screen.findByRole('button', { name: 'Overview' });
  expect(screen.queryByRole('button', { name: 'Check for update' })).toBeNull();
});

test('the top of a server page is the dashboard card, with its template and who is online', async () => {
  apiMocks.getServer.mockResolvedValue({ server: {
    ...server('container'), appliedModpackId: 't1', templateName: 'Trains', modpackMounted: true, maxPlayers: 8,
    diskBytes: 1_500_000_000, playTime: { seconds: 9000, at: '2026-08-05T00:00:00Z' }, playing: { timeline: 'Nauvis', branch: 'West expansion' },
  } });
  apiMocks.status.mockResolvedValue({ id: 'server-1', status: 'running', running: true, factorioVersion: '2.0.99', players: { count: 2, names: ['ann', 'bo'] } });
  render(<ServerDetail id="server-1" onBack={vi.fn()} />);

  expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Nauvis');
  expect((await screen.findByTitle('Players online')).textContent).toContain('2 / 8');
  expect(screen.getByText('Port:').textContent).toBe('Port: 34197');
  expect(screen.getByText('Played 2h 30m')).toBeTruthy();
  expect(screen.getByText('Disk 1.5 GB')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Trains' }).getAttribute('href')).toBe('/modpacks/t1');
  expect(screen.getByText('Factorio 2.0.99')).toBeTruthy();
  expect(screen.getByText('Online: ann, bo')).toBeTruthy();
  expect(screen.getByText('Timeline: Nauvis · West expansion')).toBeTruthy();
});
