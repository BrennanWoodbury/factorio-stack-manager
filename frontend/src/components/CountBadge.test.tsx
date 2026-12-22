import { afterEach, expect, test } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { CountBadge } from './CountBadge';

afterEach(cleanup);

const text = (count?: number) => render(<CountBadge count={count} />).container.textContent;

test('nothing shows at zero, or before the count is known', () => {
  expect(text(0)).toBe('');
  expect(text(undefined)).toBe('');
});

test('up to 99 shows as it is, and more as 99+', () => {
  expect(text(1)).toBe('1');
  expect(text(99)).toBe('99');
  expect(text(100)).toBe('99+');
});
