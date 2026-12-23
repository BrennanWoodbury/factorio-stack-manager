import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SettingsView } from './SettingsView';
import { stubFetch } from '../test-fetch';

const base = '/api/system/manager-logs';
const archive = { name: 'manager 1.zip', start: 1_700_000_000_000, end: 1_700_000_100_000, bytes: 2000 };
const initial = {
  debug: { mode: 'off', expiresAt: null as number | null },
  retention: { days: 7, maxMB: 10, archives: 3 },
  archives: [archive],
  error: null as string | null,
};
let server = structuredClone(initial);
let stream: Stream;
class Stream extends EventTarget {
  static CLOSED = 2;
  readyState = 1;
  closed = false;
  constructor(readonly url: string) {
    super();
    stream = this;
  }
  close() { this.closed = true; }
  lines(...lines: string[]) {
    this.dispatchEvent(new MessageEvent('lines', { data: JSON.stringify(lines) }));
  }
}
const request = vi.fn(async (url: string, init: RequestInit) => {
  if (url === base + '/retention' && init.method === 'PUT') {
    server.retention = JSON.parse(init.body as string);
    server.archives = server.archives.slice(0, server.retention.archives);
  } else if (url === base + '/debug' && init.method === 'PUT') {
    const { mode, duration, unit } = JSON.parse(init.body as string);
    const units: Record<string, number> = { minutes: 60000, hours: 3600000, days: 86400000 };
    server.debug = { mode, expiresAt: mode === 'timed' ? Date.now() + duration * units[unit] : null };
  } else if (url !== base || init.method !== 'GET') {
    throw new Error('Unexpected request ' + url);
  }
  return Response.json(server);
});

beforeEach(() => {
  server = structuredClone(initial);
  stubFetch(request);
  vi.stubGlobal('EventSource', Stream);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.clearAllMocks();
});
function openPanel() {
  return render(
    <MemoryRouter initialEntries={['/settings#settings/manager-logs']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <SettingsView />
    </MemoryRouter>,
  );
}
function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

const saveChanges = () => fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

test('debug logging and the limits are saved together, and Undo puts both back', async () => {
  openPanel();
  const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;
  await screen.findByLabelText('Debug logging');
  const writes = () => request.mock.calls.filter(([, init]) => init.method === 'PUT').map(([url]) => url.replace(base, ''));
  change('Debug logging', 'timed');
  change('Archives to keep', '5');
  expect(screen.getByText('Unsaved changes')).toBeTruthy();
  change('Turn off after', '0');
  expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Undo unsaved changes' }));
  expect([value('Debug logging'), value('Archives to keep')]).toEqual(['off', '3']);
  expect(screen.queryByLabelText('Turn off after')).toBeNull();
  expect(writes()).toEqual([]);

  change('Debug logging', 'on');
  change('Archives to keep', '5');
  saveChanges();
  expect(await screen.findByText(/debug is on until you turn it off/i)).toBeTruthy();
  expect(writes()).toEqual(['/retention', '/debug']);
  await waitFor(() => expect(screen.queryByText('Unsaved changes')).toBeNull());
  expect(value('Archives to keep')).toBe('5');
});

test('limits preview large files and archive pruning, and survive reopening', async () => {
  const page = openPanel();
  await screen.findByLabelText('Largest log file');
  expect(screen.getByText(/40 MB/)).toBeTruthy();
  change('Largest log file', '100');
  change('Archives to keep', '30');
  expect(screen.getByText(/3.1 GB/)).toBeTruthy();
  expect(screen.queryByText(/before size-based rotation/)).toBeNull();
  change('Largest log file', '1000000');
  change('Start a new file after', '365');
  change('Archives to keep', '0');
  expect(screen.getByText(/1 TB before size-based rotation/)).toBeTruthy();
  expect(screen.getByText(/remove 1 existing archive/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText(/no saved archives/i)).toBeTruthy();
  expect(server.retention).toEqual({ days: 365, maxMB: 1000000, archives: 0 });
  page.unmount();
  openPanel();
  await screen.findByLabelText('Largest log file');
  expect(screen.getByDisplayValue('365')).toBeTruthy();
  expect(screen.getByDisplayValue('1000000')).toBeTruthy();
  change('Archives to keep', '-1');
  expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);
});

test('shows the active expiry when an operator switches directly from On to a timer', async () => {
  server.debug.mode = 'on';
  openPanel();
  await screen.findByLabelText('Debug logging');
  change('Debug logging', 'timed');
  change('Turn off after', '3');
  change('Unit', 'hours');
  expect(server.debug.mode, 'nothing changes until it is saved').toBe('on');
  saveChanges();
  await waitFor(() => expect(server.debug.mode).toBe('timed'));
  const expiry = server.debug.expiresAt!;
  expect(await screen.findByText(new Date(expiry).toLocaleString())).toBeTruthy();
  // Set a moment ago, or a while ago on a slow machine.
  expect(expiry - Date.now()).toBeLessThanOrEqual(3 * 3600000);
  expect(expiry - Date.now()).toBeGreaterThan(3 * 3600000 - 60_000);
  change('Debug logging', 'off');
  saveChanges();
  await screen.findByText(/debug is off/i);
  expect(screen.queryByText(new Date(expiry).toLocaleString())).toBeNull();
});

test('shows refreshed writer health and retrieves current debug status at expiry', async () => {
  vi.useFakeTimers();
  const expiry = Date.now() + 1000;
  server.debug = { mode: 'timed', expiresAt: expiry };
  server.error = 'Log file is unavailable';
  await act(async () => { openPanel(); });
  expect(screen.getByText(/Log file is unavailable/)).toBeTruthy();
  expect(screen.getByText(new Date(expiry).toLocaleString())).toBeTruthy();
  server.debug = { mode: 'off', expiresAt: null };
  server.error = null;
  await act(() => vi.advanceTimersByTimeAsync(1100));
  expect(screen.getByText(/debug is off/i)).toBeTruthy();
  expect(screen.queryByText(/Log file is unavailable/)).toBeNull();
});

test('follows incoming lines while paused and replaces stale history on reconnect', async () => {
  const page = openPanel();
  await screen.findByRole('heading', { name: 'Log settings' });
  const nav = within(screen.getByRole('navigation', { name: 'FSM Settings sections' }));
  expect(nav.getByRole('button', { name: 'Logs', current: 'page' })).toBeTruthy();
  expect(stream.url).toBe(base + '/stream');
  const output = screen.getByRole('region', { name: 'Active log output' });
  Object.defineProperty(output, 'scrollHeight', { configurable: true, value: 800 });
  act(() => {
    stream.dispatchEvent(new Event('open'));
    stream.lines('tail of old file');
  });
  expect(output.scrollTop).toBe(800);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Follow' }));
  output.scrollTop = 150;
  act(() => stream.lines('first line after rotation'));
  expect(output.scrollTop).toBe(150);
  expect(screen.getByText('tail of old file')).toBeTruthy();
  expect(screen.getByText('first line after rotation')).toBeTruthy();
  await act(async () => {
    stream.dispatchEvent(new Event('error'));
    stream.dispatchEvent(new Event('open'));
    stream.lines('first line after rotation', 'new build');
  });
  expect(screen.queryByText('tail of old file')).toBeNull();
  expect(screen.getAllByText('first line after rotation')).toHaveLength(1);
  const view = screen.getByRole('link', { name: 'View full log' });
  expect(view.getAttribute('href')).toBe(base + '/active');
  expect(view.getAttribute('target')).toBe('_blank');
  expect(view.hasAttribute('download')).toBe(false);
  expect(screen.getByRole('link', { name: 'Download active log' }).getAttribute('href')).toBe(base + '/download/active');
  const start = new Date(archive.start).toLocaleString();
  const end = new Date(archive.end).toLocaleString();
  const download = screen.getByRole('link', { name: `Download ZIP for ${start} – ${end}` });
  expect(download.textContent).toBe('Download ZIP');
  expect(download.getAttribute('href')).toBe(base + '/download/manager%201.zip');
  expect(screen.getByText(`${start} – ${end}`)).toBeTruthy();
  expect(screen.getByText(/2 kB/i)).toBeTruthy();
  page.unmount();
  expect(stream.closed).toBe(true);
});

test('displays a slow inventory read even when it spans a polling interval', async () => {
  vi.useFakeTimers();
  const slowRead = vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 45_000));
    return Response.json(server);
  });
  stubFetch(slowRead);
  await act(async () => { openPanel(); });
  await act(() => vi.advanceTimersByTimeAsync(45_000));
  expect(screen.getByText(/debug is off/i)).toBeTruthy();
  expect(slowRead).toHaveBeenCalledTimes(1);
});

test('ignores an earlier inventory response when debug changes during the read', async () => {
  vi.useFakeTimers();
  await act(async () => { openPanel(); });
  request.mockImplementationOnce(async () => {
    const previous = Response.json(server);
    await new Promise((resolve) => setTimeout(resolve, 5000));
    return previous;
  });
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  act(() => change('Debug logging', 'on'));
  await act(async () => saveChanges());
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(screen.getByText(/debug is on until you turn it off/i)).toBeTruthy();
});

test('classifies retained lines by the manager severity prefix', async () => {
  openPanel();
  await screen.findByLabelText('Debug logging');
  const prefix = '2026-12-01T13:15:00.000Z ';
  const info = prefix + 'info: [server] No error reported';
  const warn = prefix + 'warn: [backup] Skipping backup';
  const error = prefix + 'error: [jobs] Could not start';
  act(() => stream.lines(info, warn, error));
  expect(screen.getByText(info).className).toBe('');
  expect(screen.getByText(warn).classList.contains('log-warn')).toBe(true);
  expect(screen.getByText(error).classList.contains('log-err')).toBe(true);
});
