import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ModUpdates } from './ModUpdates';

const api = vi.hoisted(() => ({ modUpdates: vi.fn() }));
vi.mock('../api', () => ({ api }));
afterEach(cleanup);

test('when every mod is up to date, the button shows a tick with a tooltip and nothing appears below it', async () => {
  api.modUpdates.mockResolvedValue({ updates: [], unchecked: [], notDownloaded: [] });
  render(<ModUpdates id="p" disabled={false} onPick={() => {}} />);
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
  render(<ModUpdates id="p" disabled={false} onPick={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Check for mod updates' }));
  for (const t of texts) expect(await screen.findByText(t)).toBeTruthy();
});
