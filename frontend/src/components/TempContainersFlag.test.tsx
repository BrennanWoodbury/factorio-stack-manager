import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { TempContainersFlag } from './TempContainersFlag';

const api = vi.hoisted(() => ({ tempContainers: vi.fn(), stopTempContainer: vi.fn(), stopIdleTempContainers: vi.fn() }));
vi.mock('../api', () => ({ api }));

const now = Date.now();
const preview = { id: 'p1', what: 'World preview', why: 'Rails template', startedAt: new Date(now - 60_000).toISOString(), idle: true };
const test1 = { id: 't1', what: 'Mod test', why: 'Rails draft', startedAt: new Date(now - 120_000).toISOString(), idle: false, loses: 'The test result is lost.' };

beforeEach(() => {
  api.stopTempContainer.mockResolvedValue(undefined);
  api.stopIdleTempContainers.mockResolvedValue({ stopped: 1 });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test('nothing shows while no temporary container runs', async () => {
  api.tempContainers.mockResolvedValue({ containers: [] });
  const { container } = render(<TempContainersFlag />);
  await waitFor(() => expect(api.tempContainers).toHaveBeenCalled());
  expect(container.textContent).toBe('');
});

test('an idle one stops straight away; a busy one asks first and says what is lost', async () => {
  api.tempContainers.mockResolvedValue({ containers: [preview, test1] });
  render(<TempContainersFlag />);
  fireEvent.click(await screen.findByRole('button', { name: /2 running/ }));
  const list = within(screen.getByRole('dialog'));
  expect(list.getByText('Rails template')).toBeTruthy();
  expect((list.getByRole('button', { name: 'Stop all idle' }) as HTMLButtonElement).disabled).toBe(false);

  fireEvent.click(list.getByRole('button', { name: 'Stop World preview' }));
  await waitFor(() => expect(api.stopTempContainer).toHaveBeenCalledWith('p1'));

  fireEvent.click(list.getByRole('button', { name: 'Stop Mod test' }));
  expect(await screen.findByText(/The test result is lost/)).toBeTruthy();
  expect(api.stopTempContainer).not.toHaveBeenCalledWith('t1');
  fireEvent.click(screen.getByRole('button', { name: 'Stop it' }));
  await waitFor(() => expect(api.stopTempContainer).toHaveBeenCalledWith('t1'));
});

test('Stop all idle is off when everything is busy', async () => {
  api.tempContainers.mockResolvedValue({ containers: [test1] });
  render(<TempContainersFlag />);
  fireEvent.click(await screen.findByRole('button', { name: /1 running/ }));
  expect((screen.getByRole('button', { name: 'Stop all idle' }) as HTMLButtonElement).disabled).toBe(true);
});
