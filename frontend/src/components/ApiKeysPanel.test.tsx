import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SettingsView } from './SettingsView';
import * as clipboard from '../clipboard';
import { Toaster } from '../ui';
import { ConfirmHost } from './ConfirmHost';
import { stubFetch } from '../test-fetch';

const endpoint = '/api/system/api-keys';
const observer = { id: 'key-1', name: 'Monitor', access: 'read', createdAt: '2026-12-01T12:00:00.000Z' };

function openKeys() {
  render(
    <MemoryRouter initialEntries={['/settings#settings/api-keys']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <SettingsView />
      <Toaster />
    </MemoryRouter>,
  );
}

function mockRequests() {
  const fetch = vi.fn();
  stubFetch(fetch);
  return fetch;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('manager API keys', () => {
  test.each([
    ['read', 'Read only'],
    ['write', 'Read and write'],
  ])('creates a named %s key and shows its copyable secret until dismissed', async (access, label) => {
    const fetch = mockRequests()
      .mockResolvedValueOnce(Response.json({ keys: [] }))
      .mockResolvedValueOnce(Response.json({ key: { ...observer, access }, token: 'test-secret' }, { status: 201 }));
    const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(undefined);
    openKeys();

    await screen.findByText(/no api keys/i);
    const name = screen.getByRole('textbox', { name: 'Key name' });
    const create = screen.getByRole('button', { name: 'Create key' });
    expect((create as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(name, { target: { value: ' Monitor ' } });
    const mode = screen.getByRole('combobox', { name: 'Access' });
    expect((mode as HTMLSelectElement).value).toBe('read');
    expect(screen.getByRole('combobox', { description: /list servers.*status.*logs/i })).toBe(mode);
    expect(screen.queryByText(/debug capture/i)).toBeNull();
    if (access === 'write') {
      fireEvent.change(mode, { target: { value: 'write' } });
      expect(screen.getByRole('combobox', { description: /restart.*debug capture.*player limit.*auto-restart/i })).toBe(mode);
    }
    fireEvent.click(create);

    expect(await screen.findByDisplayValue('test-secret')).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith(endpoint, expect.objectContaining({
      method: 'POST', body: JSON.stringify({ name: 'Monitor', access }),
    }));
    expect(screen.getByRole('row', { name: new RegExp('Monitor ' + label) })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Copy key' }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith('test-secret'));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByDisplayValue('test-secret')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Key name' })).toBeTruthy();
  });

  test('the access hint is one whole sentence for read keys and adds starting and stopping for write keys', async () => {
    mockRequests().mockResolvedValueOnce(Response.json({ keys: [] }));
    openKeys();

    await screen.findByText(/no api keys/i);
    const mode = screen.getByRole('combobox', { name: 'Access' });
    const hint = document.getElementById('api-key-permissions')!;
    expect(hint.textContent).toBe('This key can list servers, check their status, and read logs.');
    expect(hint.textContent).not.toMatch(/false|undefined/);
    fireEvent.change(mode, { target: { value: 'write' } });
    expect(hint.textContent).toMatch(/^This key can list servers, check their status, and read logs\. It can also start, stop, and restart servers/);
    expect(hint.textContent).not.toMatch(/false|undefined/);
  });

  test('revokes the selected key only after confirmation and retains it on error', async () => {
    const fetch = mockRequests()
      .mockResolvedValueOnce(Response.json({ keys: [observer] }))
      .mockResolvedValueOnce(Response.json({ error: { message: 'Could not revoke key' } }, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    render(<ConfirmHost />);
    openKeys();

    const revoke = await screen.findByRole('button', { name: 'Revoke Monitor' });
    fireEvent.click(revoke);
    expect(await screen.findByText(`Revoke "Monitor"?`)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(fetch).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: 'DELETE' }));
    fireEvent.click(revoke);
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke key' }));
    expect(await screen.findByText('Could not revoke key')).toBeTruthy();
    expect(screen.getByText('Monitor')).toBeTruthy();
    fireEvent.click(revoke);
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke key' }));
    expect(await screen.findByText(/no api keys/i)).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith(endpoint + '/key-1', expect.objectContaining({ method: 'DELETE' }));
  });

  test('retries a failed list and preserves the name when creation fails', async () => {
    mockRequests()
      .mockResolvedValueOnce(Response.json({ error: { message: 'Keys unavailable' } }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ keys: [] }))
      .mockResolvedValueOnce(Response.json({ error: { message: 'Key creation failed' } }, { status: 503 }));
    openKeys();

    expect(await screen.findByText('Keys unavailable')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await screen.findByText(/no api keys/i);
    fireEvent.change(screen.getByRole('textbox', { name: 'Key name' }), { target: { value: 'Nightly' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }));
    expect(await screen.findByText('Key creation failed')).toBeTruthy();
    expect(screen.getByDisplayValue('Nightly')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copy key' })).toBeNull();
  });
});
