import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MapPreview, randomSeed } from './MapPreview';
import type { MapGenSettings } from '../types';
import { toastError, toastSuccess } from '../ui';

const apiMocks = vi.hoisted(() => ({
  previewMap: vi.fn(),
}));

vi.mock('../api', () => ({ api: apiMocks }));
// Toasts pull in the app's toast host; stub them so the component under test stays isolated.
const toasts = vi.hoisted(() => ({ toastError: vi.fn(), toastSuccess: vi.fn() }));
// The real run(), reporting to the mocked toasts.
vi.mock('../ui', () => ({
  ...toasts,
  run: async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); if (ok) toasts.toastSuccess(ok); return true; } catch (e) { toasts.toastError((e as Error).message); return false; }
  },
}));

/** The preview is controlled by its parent, so the harness owns the settings the app does. */
function Harness({ initial = {} as MapGenSettings }: { initial?: MapGenSettings }) {
  const [value, setValue] = useState<MapGenSettings>(initial);
  return <MapPreview serverId="s1" mapGen={value} onChange={setValue} mode="vanilla" />;
}

const seedBox = () => screen.getByPlaceholderText('random') as HTMLInputElement;

beforeEach(() => {
  apiMocks.previewMap.mockResolvedValue(new Blob(['png'], { type: 'image/png' }));
  // jsdom doesn't implement object URLs; the component creates/revokes them on render.
  URL.createObjectURL = vi.fn(() => 'blob:mock');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('MapPreview seed box', () => {
  test('reroll mints a fresh seed, uses it, and writes it into the box', async () => {
    // Fix Math.random so the rerolled seed is deterministic, and derive the expected
    // value from the same full-uint32 (excl. 0/1) range the component draws from.
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const expected = randomSeed();

    render(<Harness />);
    expect(seedBox().value).toBe(''); // starts empty (random)

    fireEvent.click(screen.getByRole('button', { name: /Reroll seed/i }));

    // The box is populated with the seed the render used...
    await waitFor(() => expect(seedBox().value).toBe(String(expected)));
    // ...and that same seed is what the preview was rendered with.
    await waitFor(() => expect(apiMocks.previewMap).toHaveBeenCalledTimes(1));
    expect(apiMocks.previewMap).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ seed: expected }),
    );
  });

  test('a value in the box is used verbatim when previewing, without rerolling', async () => {
    const randomSpy = vi.spyOn(Math, 'random');

    render(<Harness />);
    fireEvent.change(seedBox(), { target: { value: '12345' } });
    await waitFor(() => expect(seedBox().value).toBe('12345'));

    fireEvent.click(screen.getByRole('button', { name: /Preview map/i }));

    await waitFor(() => expect(apiMocks.previewMap).toHaveBeenCalledTimes(1));
    // The typed seed is passed through untouched, and no random seed was minted.
    expect(apiMocks.previewMap).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ seed: 12345 }),
    );
    expect(randomSpy).not.toHaveBeenCalled();
    // The box keeps the user's value.
    expect(seedBox().value).toBe('12345');
  });
});

describe('MapPreview copy seed', () => {
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const execCommand = Object.getOwnPropertyDescriptor(document, 'execCommand');
  const copy = vi.fn();
  const writeText = vi.fn();

  beforeEach(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: copy });
    render(<Harness initial={{ seed: 12345 }} />);
  });

  afterEach(() => {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
    if (execCommand) Object.defineProperty(document, 'execCommand', execCommand);
    else Reflect.deleteProperty(document, 'execCommand');
  });

  test('copies via the Clipboard API when available', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    writeText.mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Copy seed' }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('Copied seed to clipboard'));
    expect(writeText).toHaveBeenCalledWith('12345');
    expect(copy).not.toHaveBeenCalled();
  });

  test('copies the selected seed when the Clipboard API is unavailable', async () => {
    copy.mockImplementation(() => {
      const field = document.querySelector('textarea')!;
      expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe('12345');
      return true;
    });
    const button = screen.getByRole('button', { name: 'Copy seed' });
    button.focus();
    fireEvent.click(button);

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('Copied seed to clipboard'));
    expect(copy).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  test('shows a manual-copy message when the fallback fails', async () => {
    copy.mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'Copy seed' }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't copy the seed. You can select and copy it manually."),
    );
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(document.querySelector('textarea')).toBeNull();
  });
});
