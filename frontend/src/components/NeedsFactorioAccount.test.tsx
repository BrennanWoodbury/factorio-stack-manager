import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NeedsFactorioAccount } from './NeedsFactorioAccount';

const api = vi.hoisted(() => ({ getFactorioAccount: vi.fn(), setFactorioAccount: vi.fn(), testFactorioAccount: vi.fn() }));
vi.mock('../api', () => ({ api }));

const none = { factorio: { username: '', hasToken: false, configured: false } };
const added = { factorio: { username: 'me', hasToken: true, configured: true } };

beforeEach(() => {
  api.getFactorioAccount.mockResolvedValue(none);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
async function open() {
  render(<NeedsFactorioAccount />);
  fireEvent.click(await screen.findByRole('button', { name: 'Set up account' }));
  return (await screen.findByLabelText('Username')) as HTMLInputElement;
}

test('the account is added in a popup over the page, and then the warning goes', async () => {
  const username = await open();
  expect(screen.getByRole('dialog').textContent).toContain('You can change these at any time in FSM Settings → Factorio.com account.');
  expect(button('Save').disabled, 'needs both').toBe(true);
  fireEvent.change(username, { target: { value: 'me' } });
  expect(button('Save').disabled, 'needs both').toBe(true);
  fireEvent.change(screen.getByLabelText(/^Token/), { target: { value: 'tok' } });
  api.setFactorioAccount.mockResolvedValue(added);
  api.getFactorioAccount.mockResolvedValue(added);
  fireEvent.click(button('Save'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(api.setFactorioAccount).toHaveBeenCalledWith({ username: 'me', token: 'tok' });
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
});

test('a save that fails keeps the popup open with what was typed, and Cancel saves nothing', async () => {
  const username = await open();
  fireEvent.change(username, { target: { value: 'me' } });
  fireEvent.change(screen.getByLabelText(/^Token/), { target: { value: 'tok' } });
  api.setFactorioAccount.mockRejectedValue(new Error('no'));
  fireEvent.click(button('Save'));
  await waitFor(() => expect(api.setFactorioAccount).toHaveBeenCalledOnce());
  await waitFor(() => expect(button('Save').disabled).toBe(false));
  expect([username.value, (screen.getByLabelText(/^Token/) as HTMLInputElement).value]).toEqual(['me', 'tok']);
  fireEvent.click(button('Cancel'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(api.setFactorioAccount).toHaveBeenCalledOnce();
  expect(screen.getByRole('alert')).toBeTruthy();
});
