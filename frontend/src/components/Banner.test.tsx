import { afterEach, expect, test } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Banner } from './Banner';

afterEach(cleanup);

test('every kind has its own icon in a strip beside the words', () => {
  const icons = (['info', 'warning', 'error', 'success'] as const).map((kind) => {
    const { container } = render(<Banner kind={kind} title="Title" actions={<button>Fix it</button>}>Words</Banner>);
    const banner = container.querySelector(`.banner.${kind}`)!;
    expect(banner.querySelector('.banner-text')!.textContent).toBe('TitleWords');
    expect(banner.querySelector('.banner-text svg')).toBeNull();
    return banner.querySelector('.banner-icon svg')!.getAttribute('data-testid');
  });
  expect(new Set(icons).size).toBe(4);
});

test('warnings and errors are announced; the others are not', () => {
  render(<><Banner kind="info">a</Banner><Banner kind="success">b</Banner></>);
  expect(screen.queryByRole('alert')).toBeNull();
  render(<><Banner kind="warning">c</Banner><Banner kind="error">d</Banner></>);
  expect(screen.getAllByRole('alert').map((e) => e.textContent)).toEqual(['c', 'd']);
});
