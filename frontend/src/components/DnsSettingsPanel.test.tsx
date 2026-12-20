import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ApiError } from '../api';
import { DnsSettingsPanel } from './DnsSettingsPanel';
import type { DnsSettings } from '../types';

const apiMocks = vi.hoisted(() => ({
  getDns: vi.fn(),
  setDns: vi.fn(),
  testDns: vi.fn(),
  reconcileDns: vi.fn(),
}));

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, api: apiMocks };
});

/** A fresh install: the switch defaults on, but nothing is configured yet. */
const unconfiguredDns: DnsSettings = {
  revision: 0,
  baseDomain: '',
  hostRecordName: '',
  cloudflareZoneId: '',
  cloudflareZoneName: '',
  hasToken: false,
  ddnsIntervalSeconds: 300,
  ddnsSchedule: '*/5 * * * *',
  ipCheckUrl: 'https://api.ipify.org',
  enabled: true,
  configured: false,
  active: false,
};

beforeEach(() => {
  apiMocks.getDns.mockResolvedValue({ dns: unconfiguredDns });
  apiMocks.testDns.mockResolvedValue({
    ok: true,
    zoneName: 'example.com',
    publicIp: '203.0.113.42',
  });
  apiMocks.setDns.mockResolvedValue({
    dns: {
      ...unconfiguredDns,
      revision: 1,
      baseDomain: 'games.example.com',
      hostRecordName: 'factorio-stack-manager.games.example.com',
      cloudflareZoneId: '0123456789abcdef0123456789abcdef',
      cloudflareZoneName: 'example.com',
      hasToken: true,
      enabled: true,
      configured: true,
      active: true,
    },
  });
  apiMocks.reconcileDns.mockResolvedValue({
    reconciliation: {
      ok: true,
      lastRun: '2026-07-25T00:00:00.000Z',
      publicIp: '203.0.113.42',
      records: [
        {
          type: 'A',
          name: 'factorio-stack-manager.games.example.com',
          ok: true,
          action: 'updated',
        },
      ],
    },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('DnsSettingsPanel', () => {
  test('tests unsaved settings before enabling them', async () => {
    render(<DnsSettingsPanel />);

    expect(await screen.findByRole('heading', { name: /DNS \/ Cloudflare/ })).toBeTruthy();
    const save = screen.getByRole('button', { name: 'Save & enable DNS' });
    expect((save as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByRole('textbox', { name: 'Server domain' }), {
      target: { value: 'games.example.com' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Cloudflare Zone ID' }), {
      target: { value: '0123456789abcdef0123456789abcdef' },
    });
    const tokenInput = screen.getByLabelText('API token');
    expect(tokenInput.getAttribute('autocomplete')).toBe('new-password');
    fireEvent.change(tokenInput, {
      target: { value: 'candidate-token' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Test configuration' }));
    await waitFor(() =>
      expect(apiMocks.testDns).toHaveBeenCalledWith({
        baseDomain: 'games.example.com',
        cloudflareZoneId: '0123456789abcdef0123456789abcdef',
        cloudflareToken: 'candidate-token',
      }),
    );
    expect(await screen.findByText(/Public IP 203\.0\.113\.42/)).toBeTruthy();
    expect(screen.getByTestId('dns-host-record').textContent).toBe('factorio-stack-manager.games.example.com');
    expect(screen.queryByRole('textbox', { name: /host record/i })).toBeNull();
    expect((screen.getByRole('textbox', { name: 'Cloudflare Zone ID' }) as HTMLInputElement).value)
      .toBe('0123456789abcdef0123456789abcdef');
    expect(screen.getByTestId('dns-zone-name').textContent).toBe('example.com');
    expect((save as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(save);
    await waitFor(() => expect(apiMocks.setDns).toHaveBeenCalledOnce());
    expect(apiMocks.setDns).toHaveBeenCalledWith({
      expectedRevision: 0,
      enabled: true,
      baseDomain: 'games.example.com',
      cloudflareZoneId: '0123456789abcdef0123456789abcdef',
      cloudflareToken: 'candidate-token',
    });
    expect(apiMocks.setDns.mock.calls[0][0]).not.toHaveProperty('hostRecordName');
  });

  test('is off on a new install with its steps locked, and ticking it starts them', async () => {
    apiMocks.getDns.mockResolvedValue({ dns: { ...unconfiguredDns, enabled: false } });
    render(<DnsSettingsPanel />);
    const box = (await screen.findByRole('checkbox', { name: 'Manage DNS with Cloudflare' })) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.getByText(/While this is off, players connect by IP:port/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
    const locked = (name: string) => screen.getByRole('region', { name }).getAttribute('aria-disabled') === 'true';
    const steps = () => ['Your domain', 'Cloudflare zone', 'Cloudflare API token'].map(locked);
    expect(steps()).toEqual([true, true, true]);
    expect((screen.getByRole('button', { name: 'Test configuration' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(box);
    expect(steps()).toEqual([false, true, true]);
    expect(screen.queryByText(/While this is off, players connect by IP:port/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Save & enable DNS' })).toBeTruthy();
    expect(screen.getAllByText(/Finish step 1 first/).length).toBeGreaterThan(0);
  });

  test('opens each step once the ones before it are done, and links a token to create', async () => {
    render(<DnsSettingsPanel />);
    const step = async (name: string) => (await screen.findByRole('region', { name })).querySelector('fieldset')!;
    expect((await step('Cloudflare zone')).disabled).toBe(true);
    expect(screen.getAllByText('Finish step 1 first').length).toBe(3);

    fireEvent.change(screen.getByRole('textbox', { name: 'Server domain' }), { target: { value: 'games.example.com' } });
    expect((await step('Cloudflare zone')).disabled).toBe(false);
    expect((await step('Cloudflare API token')).disabled).toBe(true);

    fireEvent.change(screen.getByRole('textbox', { name: 'Cloudflare Zone ID' }), { target: { value: 'not-a-zone' } });
    expect(screen.getByText(/A Zone ID is 32 letters and numbers/)).toBeTruthy();
    expect((await step('Cloudflare API token')).disabled).toBe(true);

    fireEvent.change(screen.getByRole('textbox', { name: 'Cloudflare Zone ID' }), { target: { value: '0123456789abcdef0123456789abcdef' } });
    expect((await step('Cloudflare API token')).disabled).toBe(false);
    expect((await step('Test and save')).disabled).toBe(true);
    const link = screen.getByRole('link', { name: 'Create a token in Cloudflare' });
    const url = new URL(link.getAttribute('href')!);
    expect(url.origin + url.pathname).toBe('https://dash.cloudflare.com/profile/api-tokens');
    expect(JSON.parse(url.searchParams.get('permissionGroupKeys')!)).toEqual([{ key: 'dns', type: 'edit' }]);
    expect(url.searchParams.has('zoneId')).toBe(false);
    expect(screen.getByText(/choose/).textContent).toMatch(/Specific zone and the zone for games\.example\.com/);
    expect(url.searchParams.get('name')).toBe('Factorio Stack Manager');

    fireEvent.change(screen.getByLabelText('API token'), { target: { value: 'tok' } });
    expect((await step('Test and save')).disabled).toBe(false);
  });

  test('links directly to Cloudflare Zone ID instructions', async () => {
    render(<DnsSettingsPanel />);
    const link = await screen.findByRole('link', { name: 'Cloudflare instructions' });
    expect(link.getAttribute('href')).toBe(
      'https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/',
    );
  });

  test('reloads current settings when another admin saved first', async () => {
    const activeDns: DnsSettings = {
      ...unconfiguredDns,
      revision: 4,
      baseDomain: 'games.example.com',
      hostRecordName: 'factorio-stack-manager.games.example.com',
      cloudflareZoneId: '0123456789abcdef0123456789abcdef',
      cloudflareZoneName: 'example.com',
      hasToken: true,
      enabled: true,
      configured: true,
      active: true,
    };
    apiMocks.getDns.mockResolvedValue({ dns: activeDns });
    apiMocks.setDns.mockRejectedValue(
      new ApiError('DNS settings changed in another session', 'DNS_SETTINGS_CONFLICT', 409),
    );
    render(<DnsSettingsPanel />);

    const save = await screen.findByRole('button', { name: 'Save & enable DNS' });
    expect((save as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(save);

    await waitFor(() => expect(apiMocks.getDns).toHaveBeenCalledTimes(2));
    expect(apiMocks.setDns).toHaveBeenCalledWith(
      expect.objectContaining({ expectedRevision: 4 }),
    );
  });

  test('runs manual reconciliation and shows per-record health', async () => {
    apiMocks.getDns.mockResolvedValue({
      dns: {
        ...unconfiguredDns,
        baseDomain: 'games.example.com',
        hostRecordName: 'factorio-stack-manager.games.example.com',
        cloudflareZoneId: '0123456789abcdef0123456789abcdef',
        cloudflareZoneName: 'example.com',
        hasToken: true,
        enabled: true,
        configured: true,
        active: true,
      },
    });
    render(<DnsSettingsPanel />);

    fireEvent.click(await screen.findByRole('button', { name: 'Sync DNS now' }));

    await waitFor(() => expect(apiMocks.reconcileDns).toHaveBeenCalledOnce());
    expect(await screen.findByText('Healthy')).toBeTruthy();
    expect(screen.getAllByText(/factorio-stack-manager\.games\.example\.com/).length).toBeGreaterThan(0);
    expect(screen.getByText(/updated/)).toBeTruthy();
  });
});
