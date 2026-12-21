import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AdvancedPanel } from './AdvancedPanel';
import { Notice } from './Notice';
import { clearHistory, getHistory } from '../ui';

const api = vi.hoisted(() => ({ getAdvanced: vi.fn(), setAdvanced: vi.fn(), getDns: vi.fn(), setDns: vi.fn(), getUnusedImages: vi.fn(), cleanUpImages: vi.fn() }));
vi.mock('../api', () => ({ api }));

const schedules = { templateUpdateSchedule: '*/30 * * * *', updateCheckSchedule: '*/30 * * * *', playTimeSchedule: '*/10 * * * *', bookmarksSchedule: '15 * * * *' };
const numbers = {
  restartCountdownMinutes: 5, restartDelayMinutes: 10, autosavesKeptPerTree: 20, testRunMinutes: 10, previewIdleMinutes: 5,
  previewsAtOnce: 2, autoPreviews: 1, modDownloadsAtOnce: 4, modDownloadAttempts: 3, telemetry: 1,
};
const repo = { factorioImageRepo: 'factoriotools/factorio' };
const dns = { ddnsSchedule: '*/5 * * * *', ipCheckUrl: 'https://api.ipify.org' };

beforeEach(() => {
  api.getAdvanced.mockResolvedValue({
    settings: { ...schedules, ...numbers, ...repo },
    limits: Object.fromEntries(Object.entries(numbers).map(([k, v]) => [k, { min: 0, max: 100, default: v }])),
    scheduleDefaults: schedules,
  });
  api.setAdvanced.mockImplementation(async (patch: object) => ({ settings: { ...schedules, ...numbers, ...repo, ...patch } }));
  api.getDns.mockResolvedValue({ dns });
  api.setDns.mockImplementation(async (patch: object) => ({ dns: { ...dns, ...patch } }));
  api.getUnusedImages.mockResolvedValue({ unused: [], leftoverVolumes: 0 });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const save = () => screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement;

test('the public IP address to ask is checked, and saves on its own without touching the DNS switch', async () => {
  render(<AdvancedPanel />);
  const url = (await screen.findByLabelText('Address to ask')) as HTMLInputElement;
  expect(url.value).toBe('https://api.ipify.org');
  fireEvent.change(url, { target: { value: 'nonsense' } });
  expect(screen.getAllByText(/Enter a web address/).length).toBeGreaterThan(0);
  expect(save().disabled).toBe(true);
  fireEvent.change(url, { target: { value: ' https://ip.example.test ' } });
  fireEvent.click(save());
  await waitFor(() => expect(api.setDns).toHaveBeenCalledWith({ ipCheckUrl: 'https://ip.example.test' }));
  expect(api.setAdvanced).not.toHaveBeenCalled();
  await waitFor(() => expect(url.value).toBe('https://ip.example.test'));
  expect(save().disabled).toBe(true);
});

test('when the public IP part is refused, nothing typed is lost', async () => {
  api.setDns.mockRejectedValue(new Error('no'));
  render(<AdvancedPanel />);
  const url = (await screen.findByLabelText('Address to ask')) as HTMLInputElement;
  const countdown = screen.getByLabelText('Countdown before a restart') as HTMLInputElement;
  fireEvent.change(url, { target: { value: 'https://ip.example.test' } });
  fireEvent.change(countdown, { target: { value: '7' } });
  fireEvent.click(save());
  await waitFor(() => expect(api.setDns).toHaveBeenCalled());
  await waitFor(() => expect(save().disabled).toBe(false));
  expect([url.value, countdown.value]).toEqual(['https://ip.example.test', '7']);
});

test('automatic previews show and go back to the default the server gives', async () => {
  const limits = Object.fromEntries(Object.entries({ ...numbers, autoPreviews: 0 }).map(([k, v]) => [k, { min: 0, max: 100, default: v }]));
  api.getAdvanced.mockResolvedValue({ settings: { ...schedules, ...numbers, ...repo, autoPreviews: 0 }, limits, scheduleDefaults: schedules });
  render(<AdvancedPanel />);
  const box = (await screen.findByLabelText('Refresh world previews automatically')) as HTMLInputElement;
  const revert = () => screen.queryByRole('button', { name: /Refresh world previews automatically.*off/i });
  expect(box.checked).toBe(false);
  expect(revert()).toBeNull();
  fireEvent.click(box);
  fireEvent.click(revert()!);
  expect(box.checked).toBe(false);
  expect(save().disabled).toBe(true);
});

test('other settings save without the DNS settings', async () => {
  render(<AdvancedPanel />);
  fireEvent.change(await screen.findByLabelText('Countdown before a restart'), { target: { value: '7' } });
  fireEvent.click(save());
  await waitFor(() => expect(api.setAdvanced).toHaveBeenCalledWith({ restartCountdownMinutes: 7 }));
  expect(api.setDns).not.toHaveBeenCalled();
});

test('the Factorio image repository is a name without a tag, and Save just saves it', async () => {
  render(<AdvancedPanel />);
  const field = (await screen.findByLabelText('Factorio image repository')) as HTMLInputElement;
  expect(field.value).toBe('factoriotools/factorio');
  fireEvent.change(field, { target: { value: 'factoriotools/factorio:stable' } });
  expect(screen.getAllByText(/without a tag or spaces/).length).toBeGreaterThan(0);
  expect(save().disabled).toBe(true);
  fireEvent.change(field, { target: { value: 'registry.lan:5000/factorio' } });
  expect(save().disabled).toBe(false);
  fireEvent.click(save());
  await waitFor(() => expect(api.setAdvanced).toHaveBeenCalledWith({ factorioImageRepo: 'registry.lan:5000/factorio' }));
});

test('acknowledged notices can be cleared, so they show again', async () => {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  const clear = () => screen.getByRole('button', { name: 'Clear acknowledged notices' }) as HTMLButtonElement;
  const notice = <Notice id="tip">A tip</Notice>;
  const first = render(notice);
  fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
  expect(screen.queryByText('A tip')).toBeNull();
  first.unmount();
  const settings = render(<AdvancedPanel />);
  await screen.findByRole('region', { name: 'Notices' });
  fireEvent.click(clear());
  expect(clear().disabled, 'nothing left to clear').toBe(true);
  settings.unmount();
  render(notice);
  expect(screen.getByText('A tip')).toBeTruthy();
  vi.unstubAllGlobals();
});

test('every section sits in one container, with Save beside its title', async () => {
  render(<AdvancedPanel />);
  const sections = (await screen.findAllByRole('region')).map((r) => r.getAttribute('aria-label'));
  expect([sections[0], sections[sections.length - 1]]).toEqual(['Notices', 'Factorio images']);
  expect(document.querySelectorAll('.panel')).toHaveLength(1);
  const about = /When FSM's background jobs run/;
  expect(screen.queryByText(about), 'behind its help icon').toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Schedules/ }));
  expect(screen.getByText(about)).toBeTruthy();
  expect(save().closest('.mod-header')!.querySelector('h2')!.textContent).toBe('Advanced settings');
});

test('Clean up says how many images and empty volumes it removed', async () => {
  clearHistory();
  api.getUnusedImages.mockResolvedValue({ unused: [{ id: 'old', tags: ['factoriotools/factorio:2.0.1'], size: 400 * 1024 * 1024, version: '2.0.1' }] });
  api.cleanUpImages.mockResolvedValue({ removed: 1, freedBytes: 400 * 1024 * 1024, failed: [], volumesRemoved: 12 });
  render(<AdvancedPanel />);
  fireEvent.click(await screen.findByRole('button', { name: /Clean up old images/ }));
  await waitFor(() => expect(getHistory().map((n) => n.message)).toContain('Removed 12 empty Docker volumes left behind'));
  expect(getHistory().some((n) => n.message.startsWith('Removed 1 image,'))).toBe(true);
});

test('with only leftover volumes, Clean up is still offered, and says when only volumes went', async () => {
  clearHistory();
  api.getUnusedImages.mockResolvedValue({ unused: [], leftoverVolumes: 3 });
  api.cleanUpImages.mockResolvedValue({ removed: 0, freedBytes: 0, failed: [], volumesRemoved: 3 });
  render(<AdvancedPanel />);
  expect(await screen.findByText('3 leftover Docker volumes no container uses.')).toBeTruthy();
  const button = screen.getByRole('button', { name: /Clean up old images/ }) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  await waitFor(() => expect(getHistory().map((n) => n.message)).toEqual(['Removed 3 empty Docker volumes left behind']));
});

test('with no unused images and no leftover volumes, Clean up is off', async () => {
  render(<AdvancedPanel />);
  await screen.findByText('Every Factorio image here is in use.');
  expect((screen.getByRole('button', { name: /Clean up old images/ }) as HTMLButtonElement).disabled).toBe(true);
});

test('usage statistics are on by default and save as 0 when turned off', async () => {
  render(<AdvancedPanel />);
  const box = (await screen.findByLabelText('Send anonymous usage statistics')) as HTMLInputElement;
  expect(box.checked).toBe(true);
  expect(box.disabled).toBe(false);
  expect(screen.getByRole('link', { name: "what's sent" }).getAttribute('href')).toMatch(/factorio-stack-manager\.com\/reference\/usage-statistics\/$/);
  fireEvent.click(box);
  fireEvent.click(save());
  await waitFor(() => expect(api.setAdvanced).toHaveBeenCalledWith({ telemetry: 0 }));
});

test('TELEMETRY_ENABLED=false shows usage statistics off and locked, and says why', async () => {
  api.getAdvanced.mockResolvedValue({
    settings: { ...schedules, ...numbers, ...repo },
    limits: Object.fromEntries(Object.entries(numbers).map(([k, v]) => [k, { min: 0, max: 100, default: v }])),
    scheduleDefaults: schedules,
    telemetryLock: 'env',
  });
  render(<AdvancedPanel />);
  const box = (await screen.findByLabelText('Send anonymous usage statistics')) as HTMLInputElement;
  expect(box.checked).toBe(false);
  expect(box.disabled).toBe(true);
  expect(screen.getByText('Turned off by TELEMETRY_ENABLED=false')).toBeTruthy();
  expect(save().disabled).toBe(true);
});

test('without a collector, usage statistics are locked with a note saying so', async () => {
  api.getAdvanced.mockResolvedValue({
    settings: { ...schedules, ...numbers, ...repo },
    limits: Object.fromEntries(Object.entries(numbers).map(([k, v]) => [k, { min: 0, max: 100, default: v }])),
    scheduleDefaults: schedules,
    telemetryLock: 'collector',
  });
  render(<AdvancedPanel />);
  const box = (await screen.findByLabelText('Send anonymous usage statistics')) as HTMLInputElement;
  expect(box.disabled).toBe(true);
  expect(screen.getByText(/No collector is set/)).toBeTruthy();
});
