import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Modpack } from '../types';
import { DeleteTemplateDialog } from './DeleteTemplateDialog';

const api = vi.hoisted(() => ({ getModpack: vi.fn(), deleteModpack: vi.fn() }));
vi.mock('../api', () => ({ api }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const template = { id: 'p', name: 'Spectrum', templateCount: 0, draftId: null } as unknown as Modpack;
const show = () => render(
  <MemoryRouter><DeleteTemplateDialog template={template} onCancel={() => {}} onDeleted={() => {}} /></MemoryRouter>,
);

test('a template servers run on cannot be deleted until they move, and links to them', async () => {
  api.getModpack.mockResolvedValue({ usedBy: [{ id: 's1', name: 'Test1', mounted: true }], newServerDrafts: 0 });
  show();
  const link = await screen.findByRole('link', { name: 'Test1' });
  expect(link.getAttribute('href')).toBe('/servers/s1?tab=mods');
  expect((screen.getByRole('button', { name: 'Delete template' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByText(/keep their current mods/)).toBeNull();
});

test('servers with their own copy and unfinished new servers are named, and it can be deleted', async () => {
  api.getModpack.mockResolvedValue({ usedBy: [{ id: 's2', name: 'Old', mounted: false }], newServerDrafts: 1 });
  show();
  expect(await screen.findByText(/Old has its own copy of the mods from an earlier version and keeps it\. 1 new server still being set up will need another template\./)).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Delete template' }) as HTMLButtonElement).disabled).toBe(false);
});
