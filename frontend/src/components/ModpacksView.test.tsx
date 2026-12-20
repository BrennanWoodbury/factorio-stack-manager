import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ModpacksView } from './ModpacksView';

const api = vi.hoisted(() => ({ getFactorioAccount: vi.fn(async () => ({ factorio: { username: 'me', hasToken: true, configured: true } })), listModpacks: vi.fn(), openDraft: vi.fn(), getModpack: vi.fn(), resetTemplate: vi.fn(), exportModpackUrl: () => '/export' }));
vi.mock('../api', () => ({ api }));

const pack = (id: string, name: string, more = {}) =>
  ({ id, name, description: '', published: true, modCount: 0, templateCount: 0, ...more });

beforeEach(() => {
  api.listModpacks.mockResolvedValue({ modpacks: [pack('b', 'Base', { builtin: true }), pack('m', 'Mine', { draftId: 'd' })] });
});
afterEach(cleanup);

test('built-in and custom templates have their own tabs, and a draft sits beside its template', async () => {
  const onOpen = vi.fn();
  render(<ModpacksView onOpen={onOpen} onNew={() => {}} />);
  const mine = await screen.findByText('Mine');
  expect(screen.queryByText('Base')).toBeNull();
  const group = mine.closest('.template-group')!;
  expect(group.querySelector('.template-draft')!.parentElement).toBe(group);
  expect(screen.getAllByRole('button', { name: /^(Built-in|Custom) \(/ }).map((b) => b.textContent)).toEqual(['Built-in (1)', 'Custom (1)']);
  fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
  expect(onOpen).toHaveBeenCalledWith('d');
  fireEvent.click(screen.getByRole('button', { name: 'Built-in (1)' }));
  expect(screen.getByText('Base')).toBeTruthy();
  expect(screen.queryByText('Mine')).toBeNull();
});

test('with no custom templates the built-in ones show first', async () => {
  api.listModpacks.mockResolvedValue({ modpacks: [pack('b', 'Base', { builtin: true })] });
  render(<ModpacksView onOpen={() => {}} onNew={() => {}} />);
  expect(await screen.findByText('Base')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Custom (0)' }));
  expect(screen.getByText(/No custom templates yet/)).toBeTruthy();
});

test('a built-in template has Reset instead of Delete, greyed out until it has changes', async () => {
  api.listModpacks.mockResolvedValue({ modpacks: [
    pack('b', 'Base', { builtin: true }),
    pack('s', 'Space', { builtin: true, hasConfig: true }),
  ] });
  api.getModpack.mockResolvedValue({ usedBy: [] });
  api.resetTemplate.mockResolvedValue({});
  render(<ModpacksView onOpen={() => {}} onNew={() => {}} />);
  await screen.findByText('Base');
  expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  const [unchanged, changed] = screen.getAllByRole('button', { name: 'Reset' }) as HTMLButtonElement[];
  expect(unchanged.disabled).toBe(true);
  expect(changed.disabled).toBe(false);
  fireEvent.click(changed);
  expect(await screen.findByText('Its config goes back to the global defaults.')).toBeTruthy();
  const confirm = screen.getByRole('button', { name: 'Reset template' }) as HTMLButtonElement;
  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(confirm);
  await waitFor(() => expect(api.resetTemplate).toHaveBeenCalledWith('s'));
});

test('without a Factorio.com account, the page says so', async () => {
  api.getFactorioAccount.mockResolvedValueOnce({ factorio: { username: '', hasToken: false, configured: false } });
  api.listModpacks.mockResolvedValue({ modpacks: [] });
  render(<ModpacksView onOpen={() => {}} onNew={() => {}} />);
  expect(await screen.findByRole('button', { name: 'Set up account' })).toBeTruthy();
});

