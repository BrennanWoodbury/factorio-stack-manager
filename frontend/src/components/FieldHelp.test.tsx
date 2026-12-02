import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { FieldHelp, HelpLabel } from './FieldHelp';

afterEach(cleanup);

test('explains a labelled field on focus and dismisses with Escape', () => {
  render(<><HelpLabel topic="Autosave slots" htmlFor="slots" /><input id="slots" type="number" /></>);
  expect(screen.getByRole('spinbutton', { name: 'Autosave slots' })).toBeTruthy();
  const button = screen.getByRole('button', { name: 'Help for Autosave slots' });
  fireEvent.focus(button);
  expect(button.getAttribute('aria-describedby')).toBe(screen.getByRole('tooltip').id);
  fireEvent.keyDown(button, { key: 'Escape' });
  expect(screen.queryByRole('tooltip')).toBeNull();
});

test('mouse hover shows transient help', () => {
  render(<FieldHelp topic="Resources" />);
  const button = screen.getByRole('button');
  fireEvent.pointerOver(button, { pointerType: 'mouse' });
  expect(screen.getByRole('tooltip').textContent).toContain('Richness');
  fireEvent.pointerOut(button, { pointerType: 'mouse', relatedTarget: document.body });
  expect(screen.queryByRole('tooltip')).toBeNull();
});

test('tap toggles help independently of the setting and an outside tap dismisses it', () => {
  const change = vi.fn();
  render(<><label><input type="checkbox" onChange={change} />Enabled</label><FieldHelp topic="Enabled" /></>);
  const button = screen.getByRole('button');
  fireEvent.click(button);
  expect(screen.getByRole('tooltip')).toBeTruthy();
  fireEvent.click(button);
  expect(screen.queryByRole('tooltip')).toBeNull();
  fireEvent.click(button);
  fireEvent.pointerDown(document.body, { pointerType: 'touch' });
  expect(screen.queryByRole('tooltip')).toBeNull();
  expect(change).not.toHaveBeenCalled();
});
