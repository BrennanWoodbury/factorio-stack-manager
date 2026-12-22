import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { copyText } from './clipboard';

describe('copyText', () => {
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const execCommand = Object.getOwnPropertyDescriptor(document, 'execCommand');
  const copy = vi.fn();

  beforeEach(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: copy });
  });

  afterEach(() => {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
    if (execCommand) Object.defineProperty(document, 'execCommand', execCommand);
    else Reflect.deleteProperty(document, 'execCommand');
    document.body.replaceChildren();
    vi.resetAllMocks();
  });

  test('uses the Clipboard API when the browser has it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await copyText('12345');
    expect(writeText).toHaveBeenCalledWith('12345');
    expect(copy).not.toHaveBeenCalled();
  });

  test('copies over plain HTTP, where there is no Clipboard API, and gives the focus back', async () => {
    const button = document.body.appendChild(document.createElement('button'));
    button.focus();
    copy.mockImplementation(() => {
      const field = document.querySelector('textarea')!;
      expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe('12345');
      return true;
    });
    await copyText('12345');
    expect(copy).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  test('says so when the browser refuses to copy', async () => {
    copy.mockReturnValue(false);
    await expect(copyText('12345')).rejects.toThrow();
    expect(document.querySelector('textarea')).toBeNull();
  });
});
