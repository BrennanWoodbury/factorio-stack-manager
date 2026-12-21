import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ModUpdates } from './ModUpdates';

const api = vi.hoisted(() => ({ modUpdates: vi.fn() }));
vi.mock('../api', () => ({ api }));
afterEach(cleanup);

test('when every mod is up to date, the button shows a tick with a tooltip and nothing appears below it', async () => {
  api.modUpdates.mockResolvedValue({ updates: [], unchecked: [], notDownloaded: [] });
  render(<ModUpdates id="p" mods={['a', 'b']} disabled={false} onPick={() => {}} />);
  const button = screen.getByRole('button', { name: 'Check for mod updates' });
  expect(button.querySelector('.ok-mark')).toBeNull();
  fireEvent.click(button);
  await vi.waitFor(() => expect(button.getAttribute('title')).toBe('All mods are up to date.'));
  expect(button.querySelector('.ok-mark.text-green')).toBeTruthy();
  expect(screen.queryByText('All mods are up to date.')).toBeNull();
});

test.each([
  [['a'], [], ["No updates found, but some mods couldn't be checked.", "Couldn't check: a"]],
  [[], ['b'], ['No updates found.', 'Not downloaded yet, so not checked: b']],
])('says what was and was not checked (%j %j)', async (unchecked, notDownloaded, texts) => {
  api.modUpdates.mockResolvedValue({ updates: [], unchecked, notDownloaded });
  render(<ModUpdates id="p" mods={['a', 'b']} disabled={false} onPick={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Check for mod updates' }));
  for (const t of texts) expect(await screen.findByText(t)).toBeTruthy();
});

test('results for a mod removed since the check no longer show, and its update cannot be picked', async () => {
  api.modUpdates.mockResolvedValue({
    updates: [{ name: 'gone', from: '1.0.0', to: '1.1.0' }, { name: 'kept', from: '2.0.0', to: '2.1.0' }],
    unchecked: ['gone-too'],
    notDownloaded: ['Squeak Through 2'],
  });
  const onPick = vi.fn();
  const mods = ['gone', 'kept', 'gone-too', 'Squeak Through 2'];
  const { rerender } = render(<ModUpdates id="p" mods={mods} disabled={false} onPick={onPick} />);
  fireEvent.click(screen.getByRole('button', { name: 'Check for mod updates' }));
  expect(await screen.findByText('Not downloaded yet, so not checked: Squeak Through 2')).toBeTruthy();
  expect(screen.getByText("Couldn't check: gone-too")).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Update 2 mods' })).toBeTruthy();

  rerender(<ModUpdates id="p" mods={['kept']} disabled={false} onPick={onPick} />);
  expect(screen.queryByText(/Not downloaded yet/)).toBeNull();
  expect(screen.queryByText(/Couldn't check/)).toBeNull();
  expect(screen.queryByText('gone')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Update 1 mod' }));
  expect(onPick).toHaveBeenCalledWith([{ name: 'kept', from: '2.0.0', to: '2.1.0' }]);
});
