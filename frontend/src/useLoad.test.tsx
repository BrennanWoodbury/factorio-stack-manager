import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { useLoad } from './useLoad';

afterEach(cleanup);

function Show({ load, dep }: { load: (dep: string) => Promise<string>; dep: string }) {
  const { data, error } = useLoad(() => load(dep), [dep]);
  return <div>{error ? `error: ${error}` : data ?? 'none'}</div>;
}

test('loads, says why it failed, and ignores an answer the deps have moved past', async () => {
  let release!: (v: string) => void;
  const load = vi.fn((dep: string) => (dep === 'slow' ? new Promise<string>((r) => (release = r)) : dep === 'bad' ? Promise.reject(new Error('nope')) : Promise.resolve(`got ${dep}`)));
  const { rerender } = render(<Show load={load} dep="a" />);
  expect(await screen.findByText('got a')).toBeTruthy();
  rerender(<Show load={load} dep="bad" />);
  expect(await screen.findByText('error: nope')).toBeTruthy();
  rerender(<Show load={load} dep="slow" />);
  rerender(<Show load={load} dep="b" />);
  expect(await screen.findByText('got b')).toBeTruthy();
  release('too late');
  await waitFor(() => expect(screen.getByText('got b')).toBeTruthy());
});
