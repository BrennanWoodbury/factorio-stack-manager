import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ApplyModpack, FollowTemplate } from './ApplyModpack';

const api = vi.hoisted(() => ({ listModpacks: vi.fn(), templateChange: vi.fn(), applyModpack: vi.fn() }));
vi.mock('../api', () => ({ api }));

const same = { blocked: null, from: 'Old', to: 'New', missing: [], version: null, settings: [], whitelistLost: [], adminsLost: [], bansLost: [], opens: false };
const onApplied = vi.fn();

beforeEach(() => {
  api.listModpacks.mockResolvedValue({ modpacks: [
    { id: 'a', name: 'Old', published: true, modCount: 1 }, { id: 'b', name: 'New', published: true, modCount: 2 }, { id: 'c', name: 'Draft', published: false, modCount: 0 },
  ] });
  api.applyModpack.mockResolvedValue({ downloaded: [], errors: [] });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const ask = async (change: object) => {
  api.templateChange.mockResolvedValue({ ...same, ...change });
  render(<ApplyModpack serverId="s" appliedModpackId="a" onApplied={onApplied} />);
  const select = (await screen.findByLabelText('Change template')) as HTMLSelectElement;
  expect([...select.options].map((o) => o.textContent)).toEqual(['Choose a Server Template…', 'New (2 mods)']);
  fireEvent.change(select, { target: { value: 'b' } });
  fireEvent.click(screen.getByRole('button', { name: 'Change template…' }));
};

test('what would change is shown, and nothing happens until it is confirmed', async () => {
  await ask({ missing: ['gone'], opens: true, whitelistLost: ['ann'], bansLost: ['eve'], version: { from: '2.0.77', to: '2.1.0' }, settings: [{ what: 'Max players', from: '5', to: '0' }] });
  expect(await screen.findByText('Use New?')).toBeTruthy();
  for (const text of [/Anyone could join/, /these mods added: gone/, /Off the whitelist: ann/, /No longer banned: eve/, /2.0.77 → 2.1.0/, /Max players: 5 → 0/]) {
    expect(screen.getByText(text)).toBeTruthy();
  }
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(api.applyModpack).not.toHaveBeenCalled();
});

test('confirming changes the template', async () => {
  await ask({});
  expect(await screen.findByText(/Nothing else changes/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Change template' }));
  await waitFor(() => expect(api.applyModpack).toHaveBeenCalledWith('b', 's'));
  await waitFor(() => expect(onApplied).toHaveBeenCalled());
});

test('a template that cannot be used only says why', async () => {
  await ask({ blocked: 'The world was last used in Factorio 2.1.30.' });
  expect(await screen.findByText(/last used in Factorio 2.1.30/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'OK' }));
  expect(api.applyModpack).not.toHaveBeenCalled();
});

test('a server with its own copy can follow its template again, after seeing what changes', async () => {
  api.templateChange.mockResolvedValue({ ...same, from: null, to: 'Old', missing: ['extra'] });
  render(<FollowTemplate serverId="s" templateId="a" templateName="Old" onApplied={onApplied} />);
  fireEvent.click(screen.getByRole('button', { name: 'Follow this template again' }));
  expect(await screen.findByText('Follow Old again?')).toBeTruthy();
  expect(screen.getByText(/these mods added: extra/)).toBeTruthy();
  expect(api.templateChange).toHaveBeenCalledWith('s', 'a');
  const buttons = screen.getAllByRole('button', { name: 'Follow this template again' });
  fireEvent.click(buttons[buttons.length - 1]);
  await waitFor(() => expect(api.applyModpack).toHaveBeenCalledWith('a', 's'));
  await waitFor(() => expect(onApplied).toHaveBeenCalled());
});
