import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { Server } from '../types';
import { WorldWarning } from './WorldWarning';

vi.mock('../api', () => ({ api: { dismissWorldWarning: vi.fn() } }));
afterEach(cleanup);

const server = (worldWarning: Server['worldWarning']) => ({ id: 's1', worldWarning }) as Server;

test('a start from an older save says why, and where the newer world is', () => {
  render(<WorldWarning server={server({
    at: '', missing: [], backup: null,
    olderWorld: { saved: '2.1.0', runs: '2.0.10', started: 'autosave #4', kept: 'nauvis__manual-1' },
  })} onChanged={() => {}} />);
  expect(screen.getByText('Started from an older save')).toBeTruthy();
  expect(screen.getByText(/Factorio 2.0.10 can.t open the world saved in 2.1.0, so it started from autosave #4/)).toBeTruthy();
  expect(screen.getByText(/kept as backup "nauvis__manual-1"/)).toBeTruthy();
  expect(screen.queryByText('World started without some mods')).toBeNull();
});

test('missing mods still show on their own', () => {
  render(<WorldWarning server={server({ at: '', missing: ['rail'], backup: 'b1' })} onChanged={() => {}} />);
  expect(screen.getByText('World started without some mods')).toBeTruthy();
  expect(screen.queryByText('Started from an older save')).toBeNull();
});
