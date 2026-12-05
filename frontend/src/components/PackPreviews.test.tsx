import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { MapGenSettings } from '../types';
import { PackPreviews } from './PackPreviews';

const api = vi.hoisted(() => ({ previewPack: vi.fn() }));
vi.mock('../api', () => ({ api, ApiError: class extends Error {} }));
const host = vi.hoisted(() => ({ autoPreviews: 1 }));
vi.mock('../useAdvanced', () => ({ useAdvanced: () => host }));

const planets = [
  { key: 'nauvis', label: 'Nauvis', controls: [{ key: 'coal' }] },
  { key: 'aquilo', label: 'Aquilo', controls: [{ key: 'lithium' }] },
];
const base: MapGenSettings = { seed: 1, starting_area: 1, cliff_settings: { richness: 1 }, autoplace_controls: { coal: { size: 1 }, lithium: { size: 1 } } };
const page = (settings: MapGenSettings) => (
  <PackPreviews packId="p" planets={planets} settings={settings} ready revision="r" seedLocked onSeed={() => {}} onSeedLocked={() => {}} />
);
const controls = (c: object) => ({ ...base, autoplace_controls: { ...(base.autoplace_controls as object), ...c } });
const later = () => act(async () => void (await vi.advanceTimersByTimeAsync(1100)));
const drawn = () => {
  const list = api.previewPack.mock.calls.map((c) => c[1].planet).join();
  api.previewPack.mockClear();
  return list;
};

beforeEach(() => {
  vi.useFakeTimers();
  window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener() {}, removeEventListener() {} });
  URL.createObjectURL = () => 'blob:x';
  URL.revokeObjectURL = () => {};
  api.previewPack.mockResolvedValue(new Blob());
  host.autoPreviews = 1;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

test('only the planets a change affects go out of date and are drawn again', async () => {
  const { rerender } = render(page(base));
  await later();
  expect(drawn()).toBe('nauvis,aquilo');
  rerender(page(controls({ coal: { size: 2 } })));
  expect(screen.getAllByText('Out of date')).toHaveLength(1);
  await later();
  expect(drawn()).toBe('nauvis');
  rerender(page({ ...base, starting_area: 3 }));
  await later();
  expect(drawn()).toBe('nauvis');
  rerender(page({ ...base, starting_area: 3, peaceful_mode: true }));
  await later();
  expect(drawn()).toBe('');
  rerender(page({ ...base, starting_area: 3, seed: 2 }));
  await later();
  expect(drawn()).toBe('nauvis,aquilo');
});

test("a change on one planet leaves another planet's drawing running, and undoing it keeps the picture", async () => {
  const { rerender } = render(page(base));
  await later();
  drawn();
  const signals: AbortSignal[] = [];
  api.previewPack.mockImplementation((_id, _body, signal) => {
    signals.push(signal);
    return new Promise(() => {});
  });
  rerender(page(controls({ lithium: { size: 2 } })));
  await later();
  rerender(page(controls({ lithium: { size: 2 }, coal: { size: 2 } })));
  await later();
  expect(drawn()).toBe('aquilo,nauvis');
  expect(signals.map((s) => s.aborted)).toEqual([false, false]);
  rerender(page(base));
  await later();
  expect(drawn()).toBe('');
  expect(signals.map((s) => s.aborted)).toEqual([true, true]);
  expect(screen.queryByText('Out of date')).toBeNull();
  expect(screen.queryByText('Updating…')).toBeNull();
});

test('the size is picked from a list that warns about the slow ones', async () => {
  const saved = new Map([['fsm.previewSize', '700']]);
  vi.stubGlobal('localStorage', { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) });
  render(page(base));
  await later();
  expect(api.previewPack.mock.calls[0][1].size).toBe(1024);
  drawn();
  const pick = screen.getByLabelText('Preview size') as HTMLSelectElement;
  expect([...pick.options].map((o) => o.text)).toEqual([
    '512 × 512', '1024 × 1024 (game default)', '1536 × 1536', '2048 × 2048 ⚠ slower', '2560 × 2560 ⚠ slower',
    '3072 × 3072 ⚠ much slower', '3584 × 3584 ⚠ much slower', '4096 × 4096 ⚠ much slower',
  ]);
  fireEvent.change(pick, { target: { value: '2048' } });
  await later();
  expect(api.previewPack.mock.calls[0][1].size).toBe(2048);
  expect(saved.get('fsm.previewSize')).toBe('2048');
  vi.unstubAllGlobals();
});

test('with automatic previews off in FSM Settings, a preview is only made on Refresh', async () => {
  host.autoPreviews = 0;
  const { rerender } = render(page(base));
  await later();
  expect(drawn()).toBe('');
  rerender(page(controls({ coal: { size: 2 } })));
  await later();
  expect(drawn()).toBe('');
  const box = screen.getByRole('checkbox', { name: 'Refresh automatically' }) as HTMLInputElement;
  expect(box.checked).toBe(false);
  expect(box.disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await later();
  expect(drawn()).toBe('nauvis,aquilo');
});
