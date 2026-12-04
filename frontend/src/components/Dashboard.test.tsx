import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Server } from '../types';
import { Dashboard } from './Dashboard';

const apiMocks = vi.hoisted(() => ({
  checkImageUpdate: vi.fn(),
  applyImageUpdate: vi.fn(),
  listServers: vi.fn(),
  listDrafts: vi.fn(),
  status: vi.fn(),
  systemStatus: vi.fn(),
}));

vi.mock('../api', () => ({ api: apiMocks }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));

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

  test('shows the Server Template a server is tied to', async () => {
    apiMocks.listServers.mockResolvedValue({ servers: [
      { ...server, appliedModpackId: 'p', templateName: 'Spectrum Vanilla', modpackMounted: true },
      { ...server, id: 'server-2', name: 'Old', appliedModpackId: 'p', templateName: 'Spectrum Vanilla', modpackMounted: false },
      { ...server, id: 'server-3', name: 'Loose' },
    ] });
    render(<Dashboard onOpen={vi.fn()} />);
    expect(await screen.findByText('Template: Spectrum Vanilla')).toBeTruthy();
    expect(screen.getByText('Template: Spectrum Vanilla (own copy of an earlier version)')).toBeTruthy();
    expect(screen.getByText('Template: None')).toBeTruthy();
  });

  test('shows the running game version without repeating overview-only details', async () => {
    render(<Dashboard onOpen={vi.fn()} />);

    expect(await screen.findByText('Game Version: 2.0.99')).toBeTruthy();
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
