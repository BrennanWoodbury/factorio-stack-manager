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
  expect(screen.queryByRole('button', { name: 'Edit' }), 'its draft has Resume').toBeNull();
  expect(screen.getAllByRole('button', { name: /^(Built-in|Custom) \(/ }).map((b) => b.textContent)).toEqual(['Built-in (1)', 'Custom (1)']);
  fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
  expect(onOpen).toHaveBeenCalledWith('d');
  fireEvent.click(screen.getByRole('button', { name: 'Built-in (1)' }));
  expect(screen.getByText('Base')).toBeTruthy();
  expect(screen.queryByText('Mine')).toBeNull();
});

test("each tab counts its own templates with updates waiting, by the backend's word for it", async () => {
  const modUpdates = { checkedAt: '', updates: [{ name: 'rail', from: '1.0.0', to: '1.1.0' }] };
  api.listModpacks.mockResolvedValue({ modpacks: [
    pack('b', 'Base', { builtin: true, updatesWaiting: true }),
    pack('m', 'Mine', { updatesWaiting: true }), pack('n', 'Other', { updatesWaiting: true }), pack('o', 'Unflagged', { modUpdates, updatesWaiting: false }),
  ] });
  render(<ModpacksView onOpen={() => {}} onNew={() => {}} />);
  await screen.findByText('Mine');
  const tab = (name: string) => {
    const button = screen.getByRole('button', { name });
    return [button.querySelector('.update-count')?.textContent, button.title];
  };
  expect(tab('Built-in (1)')).toEqual(['1', '1 template has updates that need you']);
  expect(tab('Custom (3)')).toEqual(['2', '2 templates have updates that need you']);
});

test('a tab with nothing waiting has no counter', async () => {
  api.listModpacks.mockResolvedValue({ modpacks: [pack('b', 'Base', { builtin: true, updatesWaiting: true }), pack('m', 'Mine')] });
  render(<ModpacksView onOpen={() => {}} onNew={() => {}} />);
  await screen.findByText('Mine');
  expect(screen.getByRole('button', { name: 'Custom (1)' }).textContent).toBe('Custom (1)');
  expect(document.querySelectorAll('.update-count')).toHaveLength(1);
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

test('a built-in template with another default World Gen Preset can be reset, and the dialog says Default comes back', async () => {
  api.listModpacks.mockResolvedValue({ modpacks: [pack('b', 'Base', { builtin: true, defaultPresetId: 'b-death', customDefaultPreset: true })] });
  api.getModpack.mockResolvedValue({ usedBy: [] });
  render(<ModpacksView onOpen={() => {}} onNew={() => {}} />);
  await screen.findByText('Base');
  const reset = screen.getByRole('button', { name: 'Reset' }) as HTMLButtonElement;
  expect(reset.disabled).toBe(false);
  fireEvent.click(reset);
  expect(await screen.findByText('Its new servers start with the Default World Gen Preset again.')).toBeTruthy();
});

test('without a Factorio.com account, the page says so', async () => {
  api.getFactorioAccount.mockResolvedValueOnce({ factorio: { username: '', hasToken: false, configured: false } });
  api.listModpacks.mockResolvedValue({ modpacks: [] });
  render(<ModpacksView onOpen={() => {}} onNew={() => {}} />);
  expect(await screen.findByRole('button', { name: 'Set up account' })).toBeTruthy();
});

test('Edit on a published template starts a draft and opens it; an unpublished one opens itself', async () => {
  const onOpen = vi.fn();
  api.listModpacks.mockResolvedValue({ modpacks: [pack('m', 'Mine'), pack('n', 'New', { published: false })] });
  api.openDraft.mockResolvedValue({ pack: { id: 'd' } });
  render(<ModpacksView onOpen={onOpen} onNew={() => {}} />);
  await screen.findByText('Mine');
  fireEvent.click(screen.getByText('Mine'));
  fireEvent.keyDown(screen.getByRole('link', { name: 'Mine' }), { key: 'Enter' });
  expect(onOpen.mock.calls, 'the card opens the published version').toEqual([['m'], ['m']]);
  expect(api.openDraft).not.toHaveBeenCalled();
  onOpen.mockClear();
  const [published, unpublished] = screen.getAllByRole('button', { name: 'Edit' });
  fireEvent.click(published);
  await waitFor(() => expect(onOpen.mock.calls).toEqual([['d']]));
  expect(api.openDraft).toHaveBeenCalledWith('m');
  fireEvent.click(unpublished);
  expect(onOpen).toHaveBeenLastCalledWith('n');
  expect(api.openDraft).toHaveBeenCalledTimes(1);
});
