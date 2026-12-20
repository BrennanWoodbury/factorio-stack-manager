import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChoiceCards } from './ChoiceCards';

afterEach(cleanup);

const choice = (key: string, onPick = vi.fn()) => ({ key, icon: null, title: key, blurb: '', onPick });

test('a choice is a button that runs what it does, and shows whether it is picked', () => {
  const onPick = vi.fn();
  render(<ChoiceCards current="a" choices={[choice('a'), choice('b', onPick)]} />);
  expect(screen.queryByRole('link')).toBeNull();
  const [a, b] = screen.getAllByRole('button');
  expect([a.className, a.getAttribute('aria-pressed')]).toEqual(['ghost choice-card is-picked', 'true']);
  expect([b.className, b.getAttribute('aria-pressed')]).toEqual(['ghost choice-card', 'false']);
  fireEvent.click(b);
  expect(onPick).toHaveBeenCalledOnce();
});

test('a choice with an address is a link in a new tab with the same card look', () => {
  const onPick = vi.fn();
  render(<ChoiceCards choices={[{ ...choice('a', onPick), href: 'https://example.com/' }]} />);
  const link = screen.getByRole('link', { name: 'a' });
  expect(link.className).toBe('ghost button-link choice-card');
  expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]).toEqual(['https://example.com/', '_blank', 'noreferrer']);
  fireEvent.click(link);
  expect(onPick).toHaveBeenCalledOnce();
});

test('a disabled choice cannot be picked, link or not', () => {
  render(<ChoiceCards disabled choices={[choice('a'), { ...choice('b'), href: 'https://example.com/' }]} />);
  expect(screen.queryByRole('link')).toBeNull();
  for (const b of screen.getAllByRole('button')) expect((b as HTMLButtonElement).disabled).toBe(true);
});
