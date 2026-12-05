import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../api';
import { FactorioAccountPanel } from './FactorioAccountPanel';

vi.mock('../api', () => ({
  api: { getFactorioAccount: vi.fn(), testFactorioAccount: vi.fn(), setFactorioAccount: vi.fn() },
}));

afterEach(cleanup);

test('tests the edited account, preserves the form and clears stale feedback', async () => {
  vi.mocked(api.getFactorioAccount).mockResolvedValue({
    factorio: { username: 'saved', hasToken: true, configured: true },
  });
  vi.mocked(api.testFactorioAccount)
    .mockResolvedValueOnce({ ok: false, error: 'Factorio.com rejected the username or token.' })
    .mockResolvedValueOnce({ ok: true });
  render(<FactorioAccountPanel />);
  const username = await screen.findByLabelText('Username');
  const token = screen.getByLabelText(/^Token/);
  const button = screen.getByRole('button', { name: 'Test' });
  fireEvent.change(username, { target: { value: 'edited' } });
  fireEvent.click(button);
  expect(await screen.findByText('Factorio.com rejected the username or token.')).toBeTruthy();
  expect(screen.getByRole('status').querySelector('.ok-mark')?.classList.contains('text-red')).toBe(true);
  expect(api.testFactorioAccount).toHaveBeenLastCalledWith({ username: 'edited' });

  fireEvent.change(token, { target: { value: 'typed-token' } });
  expect(screen.getByRole('status').textContent).toBe('');
  fireEvent.click(button);
  expect(await screen.findByText('Factorio.com accepted the credentials.')).toBeTruthy();
  expect(screen.getByRole('status').querySelector('.ok-mark')?.classList.contains('text-green')).toBe(true);
  expect(api.testFactorioAccount).toHaveBeenLastCalledWith({ username: 'edited', token: 'typed-token' });
  expect((token as HTMLInputElement).value).toBe('typed-token');
  expect(api.setFactorioAccount).not.toHaveBeenCalled();
});
