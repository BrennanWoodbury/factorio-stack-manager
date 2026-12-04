import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Server } from '../types';
import { ServerDetail } from './ServerDetail';
import { ServerGeneralTab } from './ServerGeneralTab';

const apiMocks = vi.hoisted(() => ({
  getServer: vi.fn(),
  status: vi.fn(),
  getDns: vi.fn().mockResolvedValue({ dns: null }),
  getGlobalDefaults: vi.fn().mockResolvedValue({ defaults: null }),
  restarts: vi.fn().mockResolvedValue({ pending: {}, events: [] }),
  startRestartCountdown: vi.fn().mockResolvedValue(undefined),
  getSettings: vi.fn().mockResolvedValue({ settings: null }),
  getAdminlist: vi.fn().mockResolvedValue({ adminlist: [] }),
  getWhitelist: vi.fn().mockResolvedValue({ whitelist: [] }),
}));

vi.mock('../api', () => ({ api: apiMocks }));
vi.mock('react-router-dom', () => ({ useSearchParams: () => [new URLSearchParams(), vi.fn()] }));

const server = (containerId: string | null): Server => ({
  id: 'server-1', name: 'Nauvis', subdomain: 'nauvis', description: '', maxPlayers: 0,
  gamePort: 34197, rconPort: 27015, saveName: 'world.zip', generateNewSave: false,
  gameMode: 'vanilla', hasFactorioCredentials: false, containerId, status: 'running',
  createdAt: '2026-08-05T00:00:00Z', updatedAt: '2026-08-05T00:00:00Z', appliedModpackId: null,
  factorioTag: 'stable', factorioImage: 'factoriotools/factorio:stable', autoRestart: false, autoRestartTemplates: false, autoRestartUpdates: false,
  dnsEnabled: false, autoBackup: false, backupIntervalMinutes: 60, backupKeep: 7, backupKeepManual: 7,
  overrides: { maxPlayers: false, autoRestartTemplates: false, autoRestartUpdates: false, autoRestart: false, autoBackup: false, backupIntervalMinutes: false, backupKeep: false, backupKeepManual: false },
});

beforeEach(() => {
  apiMocks.status.mockResolvedValue({ id: 'server-1', status: 'running', running: true, factorioVersion: '2.0.99' });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ServerDetail overview', () => {
  test('shows the full container ID in the server overview', async () => {
    const id = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    apiMocks.getServer.mockResolvedValue({ server: server(id) });

    render(<ServerDetail id="server-1" onBack={vi.fn()} />);

    expect(await screen.findByText('Container ID')).toBeTruthy();
    expect(screen.getByText(id)).toBeTruthy();
  });

  test('hides subdomain and connect host while DNS is not set up', async () => {
    apiMocks.getServer.mockResolvedValue({ server: server(null) });
    render(<ServerDetail id="server-1" onBack={vi.fn()} />);
    expect(await screen.findByText('Container ID')).toBeTruthy();
    expect(screen.queryByText('Subdomain')).toBeNull();
    expect(screen.queryByText('Connect host')).toBeNull();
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

test('the General tab shows the Factorio version without letting it be picked', async () => {
  const { rerender } = render(<ServerGeneralTab server={{ ...server('container'), modpackMounted: true, factorioTag: '2.1.25' }} onChanged={vi.fn()} onDeleted={vi.fn()} />);
  expect(await screen.findByText('2.1.25')).toBeTruthy();
  expect(screen.getByText('Set by its Server Template.')).toBeTruthy();
  expect(screen.queryByRole('option', { name: /stable/i })).toBeNull();
  rerender(<ServerGeneralTab server={server('container')} onChanged={vi.fn()} onDeleted={vi.fn()} />);
  expect(screen.getByText(/has no Server Template/)).toBeTruthy();
});

test('the Map gen tab is only there until the server has a world', async () => {
  const tabs = async (hasWorld: boolean) => {
    apiMocks.getServer.mockResolvedValue({ server: { ...server('container'), hasWorld } });
    render(<ServerDetail id="srv1" onBack={vi.fn()} />);
    await screen.findByRole('button', { name: 'Overview' });
    const there = screen.queryByRole('button', { name: 'Map gen' }) !== null;
    cleanup();
    return there;
  };
  expect(await tabs(false)).toBe(true);
  expect(await tabs(true)).toBe(false);
});

test('a running server can start the 5-minute restart countdown from its page', async () => {
  apiMocks.getServer.mockResolvedValue({ server: server('container') });
  apiMocks.status.mockResolvedValue({ status: 'running', running: true });
  render(<ServerDetail id="srv1" onBack={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Restart in 5 minutes' }));
  await vi.waitFor(() => expect(apiMocks.startRestartCountdown).toHaveBeenCalledWith('srv1'));
});

test('servers have no per-server image update controls', async () => {
  apiMocks.getServer.mockResolvedValue({ server: server('container') });
  render(<ServerDetail id="server-1" onBack={vi.fn()} />);
  await screen.findByRole('button', { name: 'Overview' });
  expect(screen.queryByRole('button', { name: 'Check for update' })).toBeNull();
});
