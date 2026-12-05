import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ServerCounts } from './ServerCounts';

const api = vi.hoisted(() => ({ listServers: vi.fn(), status: vi.fn() }));
vi.mock('../api', () => ({ api }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test('the header counts servers running, stopped and crash looping, and opens the servers', async () => {
  api.listServers.mockResolvedValue({ servers: ['a', 'b', 'c', 'd'].map((id) => ({ id, status: 'stopped' })) });
  api.status.mockImplementation(async (id: string) => ({ status: id === 'a' ? 'running' : id === 'b' ? 'crashed' : 'stopped' }));
  const onOpen = vi.fn();
  render(<ServerCounts onOpen={onOpen} />);
  expect(await screen.findByTitle('1 running')).toBeTruthy();
  expect(screen.getByTitle('2 stopped')).toBeTruthy();
  expect(screen.getByTitle('1 crash looping').className).toContain('is-crashed');
  fireEvent.click(screen.getByRole('button', { name: 'Server states' }));
  expect(onOpen).toHaveBeenCalled();
});
