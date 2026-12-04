import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NewServerStart } from './NewServerStart';

const api = vi.hoisted(() => ({
  createDraft: vi.fn(),
  updateDraft: vi.fn(),
  setDraftTemplate: vi.fn(),
  listModpacks: vi.fn(),
  getGlobalDefaults: vi.fn(),
}));
vi.mock('../api', () => ({ api }));
vi.mock('../ui', () => ({ toastError: vi.fn() }));

beforeEach(() => {
  api.createDraft.mockResolvedValue({ draft: { id: 'd1' } });
  api.updateDraft.mockResolvedValue({});
  api.setDraftTemplate.mockResolvedValue({ missing: [] });
  api.listModpacks.mockResolvedValue({ modpacks: [
    { id: 'b', name: 'Space Age (Stable)', builtin: true, published: true },
    { id: 'c', name: 'Mine', published: true },
  ] });
  api.getGlobalDefaults.mockResolvedValue({ defaults: { modpackId: 'c' } });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test.each([
  ['Quick start', 'quick', 'generate', null, 'c'],
  ['Custom', 'custom', 'generate', 'b', 'b'],
  ['Bring a server from elsewhere', 'import', 'save', null, null],
])('%s makes a draft in that flow, with the default or chosen template', async (title, flow, source, asked, template) => {
  const onStarted = vi.fn();
  render(<NewServerStart templateId={asked} onStarted={onStarted} onClose={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${title}`) }));
  await waitFor(() => expect(onStarted).toHaveBeenCalledWith('d1'));
  expect(api.createDraft).toHaveBeenCalledWith({ source });
  expect(api.updateDraft).toHaveBeenCalledWith('d1', { flow });
  if (template) expect(api.setDraftTemplate).toHaveBeenCalledWith('d1', template);
  else expect(api.setDraftTemplate).not.toHaveBeenCalled();
});
