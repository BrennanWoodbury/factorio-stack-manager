import { expect, test } from 'vitest';
import { buttonClass } from './Button';

test('a look becomes the classes the stylesheet knows', () => {
  expect(buttonClass({})).toBe('');
  expect(buttonClass({ variant: 'danger-ghost', size: 'small' })).toBe('danger ghost small');
  expect(buttonClass({ variant: 'primary', icon: 'x' })).toBe('primary icon-text');
  expect(buttonClass({ variant: 'ghost', icon: 'x', iconOnly: true }, 'extra')).toBe('ghost icon-only extra');
});
