import { afterEach, expect, test } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { LinkedText } from './LinkedText';

afterEach(cleanup);

test('web addresses in text become links that open in a new tab', () => {
  render(<p><LinkedText text="Bookmarked on the mod portal (mods.factorio.com). See https://factorio.com/blog." /></p>);
  const portal = screen.getByRole('link', { name: 'mods.factorio.com' }) as HTMLAnchorElement;
  expect(portal.href).toBe('https://mods.factorio.com/');
  expect(portal.target).toBe('_blank');
  expect((screen.getByRole('link', { name: 'https://factorio.com/blog' }) as HTMLAnchorElement).href).toBe('https://factorio.com/blog');
  expect(screen.getByRole('paragraph').textContent).toBe('Bookmarked on the mod portal (mods.factorio.com). See https://factorio.com/blog.');
});
