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

test('focus starts in the dialog and Tab wraps around inside it, both ways', () => {
  render(<Modal title="Rename" onClose={() => {}} actions={<><button>Cancel</button><button>Save</button></>}><input aria-label="Name" /></Modal>);
  const dialog = screen.getByRole('dialog', { name: 'Rename' });
  expect(document.activeElement).toBe(dialog);
  const name = screen.getByRole('textbox', { name: 'Name' });
  const save = screen.getByRole('button', { name: 'Save' });
  save.focus();
  fireEvent.keyDown(save, { key: 'Tab' });
  expect(document.activeElement).toBe(name);
  fireEvent.keyDown(name, { key: 'Tab', shiftKey: true });
  expect(document.activeElement).toBe(save);
});

test('a field with autoFocus keeps the focus when the dialog opens', () => {
  render(<Modal title="Rename" onClose={() => {}}><input aria-label="Name" autoFocus /></Modal>);
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Name' }));
});

test('closing the dialog puts focus back on what opened it', () => {
  const { rerender } = render(<><button>Open</button></>);
  const opener = screen.getByRole('button', { name: 'Open' });
  opener.focus();
  rerender(<><button>Open</button><Modal title="Pick one" onClose={() => {}}><button>OK</button></Modal></>);
  expect(document.activeElement).toBe(screen.getByRole('dialog'));
  rerender(<><button>Open</button></>);
  expect(document.activeElement).toBe(opener);
});
