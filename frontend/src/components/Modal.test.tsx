import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Modal } from './Modal';

afterEach(cleanup);

test('Escape and the backdrop close it, but not while closing is off', () => {
  const onClose = vi.fn();
  const { rerender } = render(<Modal title="Pick one" onClose={onClose} actions={<button>OK</button>}>Body</Modal>);
  const dialog = screen.getByRole('dialog', { name: 'Pick one' });
  fireEvent.click(dialog);
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.click(dialog.parentElement!);
  expect(onClose).toHaveBeenCalledTimes(2);
  rerender(<Modal title="Pick one" closeDisabled onClose={onClose}>Body</Modal>);
  fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.click(screen.getByRole('dialog').parentElement!);
  expect(onClose).toHaveBeenCalledTimes(2);
});
