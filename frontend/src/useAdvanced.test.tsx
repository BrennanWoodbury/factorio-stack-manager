import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PackPreviews } from './components/PackPreviews';
import { advancedChanged } from './useAdvanced';

const api = vi.hoisted(() => ({ previewPack: vi.fn(), getAdvanced: vi.fn() }));
vi.mock('./api', () => ({ api, ApiError: class extends Error {} }));

const later = () => act(async () => void (await vi.advanceTimersByTimeAsync(1100)));
const show = () =>
  render(<PackPreviews packId="p" planets={[{ key: 'nauvis', label: 'Nauvis', controls: [] }]} settings={{ seed: 1 }} ready revision="r" seedLocked onSeed={() => {}} />);
const auto = () => screen.getByRole('checkbox', { name: 'Refresh automatically' }) as HTMLInputElement;

beforeEach(() => {
  vi.useFakeTimers();
  advancedChanged();
  URL.createObjectURL = () => 'blob:x';
  URL.revokeObjectURL = () => {};
  api.previewPack.mockResolvedValue(new Blob());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

test('no preview draws by itself until the settings load, then they do if the server has them on', async () => {
  let answer!: (r: object) => void;
  api.getAdvanced.mockReturnValue(new Promise((done) => (answer = done)));
  show();
  await later();
  expect(api.previewPack).not.toHaveBeenCalled();
  expect(auto().closest('[title]')).toBeNull();
  await act(async () => answer({ settings: { autoPreviews: 1 } }));
  await later();
  expect(api.previewPack).toHaveBeenCalledTimes(1);
  expect(auto().checked).toBe(true);
});

test.each([
  ['the server has automatic previews off', () => Promise.resolve({ settings: { autoPreviews: 0 } })],
  ["the settings can't be loaded", () => Promise.reject(new Error('no'))],
])('when %s, a preview is only drawn on Refresh', async (_what, answer) => {
  api.getAdvanced.mockImplementation(answer);
  show();
  await later();
  expect(api.previewPack).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await later();
  expect(api.previewPack).toHaveBeenCalledTimes(1);
});
