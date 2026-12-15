import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ConfigEditor } from './ConfigEditor';

const api = vi.hoisted(() => ({ systemStatus: vi.fn() }));
vi.mock('../api', () => ({ api }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderEditor() {
  render(<ConfigEditor scope="global" config={{ settings: { visibility: { public: false, lan: true } } }} base={null} only="factorio" onChange={() => {}} />);
}

test('on a bridge, the LAN checkbox says FSM must run on Host networking and how to switch', async () => {
  api.systemStatus.mockResolvedValue({ lan: { hostNetwork: false, relaying: false, portBusy: false } });
  renderEditor();
  expect(await screen.findByText(/FSM must run on Host networking\. On Unraid, set Network Type to Host/)).toBeTruthy();
});

test('on host networking, the LAN checkbox says LAN discovery is on', async () => {
  api.systemStatus.mockResolvedValue({ lan: { hostNetwork: true, relaying: true, portBusy: false } });
  renderEditor();
  expect(await screen.findByText(/LAN discovery is on/)).toBeTruthy();
});

test('when a Factorio game on the FSM machine holds the port, it says LAN discovery is waiting', async () => {
  api.systemStatus.mockResolvedValue({ lan: { hostNetwork: true, relaying: false, portBusy: true } });
  renderEditor();
  expect(await screen.findByText(/LAN discovery is waiting/)).toBeTruthy();
});

test('an older or unreachable manager shows no LAN note', async () => {
  api.systemStatus.mockRejectedValue(new Error('offline'));
  renderEditor();
  await Promise.resolve();
  expect(screen.queryByText(/LAN discovery/)).toBeNull();
  expect(screen.getByText('LAN')).toBeTruthy();
});
