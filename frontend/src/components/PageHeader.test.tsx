import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { SubTabs, TabBar } from './PageHeader';

afterEach(cleanup);

const TABS = [['one', 'One'], ['two', 'Two'], ['off', 'Off', { disabled: true, title: 'Not yet' }]] as const;

test.each([['TabBar', TabBar], ['SubTabs', SubTabs]])('%s marks the current tab, opens another, and leaves a disabled one alone', (_name, Kind) => {
  const onChange = vi.fn();
  render(<Kind label="Sections" tabs={TABS} current="one" onChange={onChange} />);
  expect(screen.getByRole('navigation', { name: 'Sections' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'One' }).getAttribute('aria-current')).toBe('page');
  expect(screen.getByRole('button', { name: 'Two' }).getAttribute('aria-current')).toBeNull();

  const off = screen.getByRole('button', { name: 'Off' }) as HTMLButtonElement;
  expect(off.disabled).toBe(true);
  expect(off.title).toBe('Not yet');
  fireEvent.click(off);
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Two' }));
  expect(onChange.mock.calls).toEqual([['two']]);
});

test('main tabs and sub tabs share no class of their own, so one can be restyled without the other', () => {
  const classes = (Kind: typeof TabBar) => {
    const { container, unmount } = render(<Kind label="Sections" tabs={TABS} current="one" onChange={vi.fn()} />);
    const found = [...container.querySelectorAll('nav, button')].flatMap((el) => [...el.classList]);
    unmount();
    return new Set(found.filter((name) => name !== 'active'));
  };
  expect(classes(TabBar)).toEqual(new Set(['tabs', 'tab']));
  expect(classes(SubTabs)).toEqual(new Set(['sub-tabs', 'sub-tab']));
});

test('main tabs can end with a link to the docs for the open tab', () => {
  const { rerender } = render(<TabBar label="Sections" tabs={TABS} current="one" onChange={vi.fn()} docs="saves" />);
  const link = screen.getByRole('link', { name: 'Docs' });
  expect(link.getAttribute('href')).toBe('https://factorio-stack-manager.com/features/saves/');
  expect(link.getAttribute('target')).toBe('_blank');
  rerender(<TabBar label="Sections" tabs={TABS} current="one" onChange={vi.fn()} />);
  expect(screen.queryByRole('link')).toBeNull();
});
