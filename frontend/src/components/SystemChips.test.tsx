import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { FsmVersion, SystemChips } from './SystemChips';

const api = vi.hoisted(() => ({ systemStatus: vi.fn() }));
vi.mock('../api', () => ({ api }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const status = {
  version: '1.4.2',
  update: { enabled: true, updateAvailable: true, latestVersion: '1.5.0', url: 'https://example.com/release' },
  docker: { ok: true },
  dns: { enabled: true, baseDomain: 'games.example.com', hostRecord: 'fsm.games.example.com' },
  ddns: { enabled: true, running: true, lastIp: '203.0.113.42', lastCheck: '2026-12-05T06:00:00Z', intervalSeconds: 300 },
  ports: { game: { used: 0, external: 0, total: 1 }, rcon: { used: 0, external: 0, total: 1 } },
};

test('the top bar shows Docker and the public IP', async () => {
  api.systemStatus.mockResolvedValue(status);
  render(<SystemChips />);
  expect((await screen.findByText(/^Docker$/)).closest('span')?.className).toMatch(/is-running/);
  expect(screen.getByText('203.0.113.42')).toBeTruthy();
});

test('Docker down is red with the reason, and a failed IP check says so', async () => {
  api.systemStatus.mockResolvedValue({ ...status, docker: { ok: false, error: 'socket not found' }, ddns: { ...status.ddns, lastError: 'timed out' } });
  render(<SystemChips />);
  const docker = (await screen.findByText(/Docker down/)).closest('span')!;
  expect(docker.title).toMatch(/socket not found/);
  expect(screen.getByText('203.0.113.42').title).toMatch(/check failed: timed out/);
});

test('the public IP shows without DNS, and says when it was checked', async () => {
  api.systemStatus.mockResolvedValue({ ...status, dns: { enabled: false, baseDomain: null, hostRecord: null }, ddns: { ...status.ddns, enabled: false } });
  render(<SystemChips />);
  const chip = await screen.findByText('203.0.113.42');
  expect(chip.title).toMatch(/^Public IP, checked /);
  expect(chip.className).not.toMatch(/is-crashed/);
});

test('no public IP is shown until FSM knows it', async () => {
  api.systemStatus.mockResolvedValue({ ...status, ddns: { enabled: false, running: true, intervalSeconds: 300 } });
  render(<SystemChips />);
  await screen.findByText(/^Docker$/);
  expect(screen.queryByText('203.0.113.42')).toBeNull();
});

test('FSM Settings shows the version and a newer one', async () => {
  api.systemStatus.mockResolvedValue(status);
  render(<FsmVersion />);
  expect(await screen.findByText('1.4.2')).toBeTruthy();
  expect(screen.getByText(/^Factorio Stack Manager version:/)).toBeTruthy();
  expect(screen.getByRole('link', { name: 'v1.5.0 is available' }).getAttribute('href')).toBe('https://example.com/release');
});

test('FSM Settings shows a scratch build with its commit shortened, and its image tag as a separate item', async () => {
  const version = `scratch-${'1a2b3c4d5e'.repeat(4)}`;
  api.systemStatus.mockResolvedValue({ ...status, version, imageTag: 'scratch', update: { ...status.update, updateAvailable: false } });
  render(<FsmVersion />);
  expect((await screen.findByText('scratch-1a2b3c4')).title).toBe(version);
  expect(screen.getByText('scratch')).toBeTruthy();
  expect(screen.getByText(/Image tag:/)).toBeTruthy();
  expect(screen.queryByText(/is available/)).toBeNull();
});

test('running from source reads as a development build, with no image tag', async () => {
  api.systemStatus.mockResolvedValue({ ...status, version: 'dev', imageTag: null, update: { enabled: true, updateAvailable: false } });
  render(<FsmVersion />);
  expect(await screen.findByText(/Development build/)).toBeTruthy();
  expect(screen.queryByText('dev')).toBeNull();
  expect(screen.queryByText(/Image tag/)).toBeNull();
});
