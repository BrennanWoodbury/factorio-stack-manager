import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../api';
import * as clipboard from '../clipboard';
import type { Server } from '../types';
import { MapGenPanel } from './MapGenPanel';

vi.mock('./ServerMapGenEditor', () => ({ ServerMapGenEditor: () => null }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test('copies the entire exported exchange string from its preview', async () => {
  const exchangeString = '>>>' + 'Ab1+/'.repeat(300) + '<<<';
  vi.spyOn(api, 'getMapGen').mockResolvedValue({ mapGen: {}, mapSettings: null });
  vi.spyOn(api, 'factorioImageInfo').mockRejectedValue(new Error('Unavailable'));
  vi.spyOn(api, 'exportExchangeString').mockResolvedValue({ exchangeString });
  const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(undefined);
  render(<MapGenPanel server={{ id: 'one', gameMode: 'vanilla', saveName: 'world' } as Server} />);

  fireEvent.click(await screen.findByText('Import / export a map exchange string'));
  fireEvent.click(screen.getByRole('button', { name: 'Export current as string' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Copy exchange string' }));
  expect(copy).toHaveBeenCalledWith(exchangeString);
  expect(screen.getByText(exchangeString).tagName).toBe('CODE');
});
