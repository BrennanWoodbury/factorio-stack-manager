import { useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TemplateVersion } from './TemplateVersion';

const api = vi.hoisted(() => ({ factorioVersions: vi.fn() }));
vi.mock('../api', () => ({ api }));

beforeEach(() => {
  api.factorioVersions.mockResolvedValue({ versions: ['2.1.26', '2.1.25', '2.0.76', '2.0.21', '1.1.110'] });
});
afterEach(cleanup);

let picked = '';
function Picker({ start, current }: { start: string; current?: string }) {
  const [value, setValue] = useState(start);
  picked = value;
  return <TemplateVersion value={value} current={current} onChange={setValue} />;
}
const show = async (start: string, current?: string) => {
  render(<Picker start={start} current={current} />);
  await act(async () => {});
};
const auto = () => screen.getByRole('switch', { name: 'Automatic updates' }) as HTMLInputElement;
const radio = (name: RegExp) => screen.getByRole('radio', { name }) as HTMLInputElement;
const box = () => screen.getByRole('combobox', { name: 'Version' }) as HTMLInputElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const listed = () => screen.queryAllByRole('option').map((o) => o.textContent);

test('automatic updates offer Stable and Experimental; turning them off starts at the version running', async () => {
  await show('stable', '2.1.25');
  expect(screen.getByRole('region', { name: 'Factorio version' })).toBeTruthy();
  expect([auto().checked, radio(/^Stable/).checked]).toEqual([true, true]);
  fireEvent.click(radio(/^Experimental/));
  expect(picked).toBe('latest');
  fireEvent.click(auto());
  expect([picked, box().value]).toEqual(['2.1.25', '2.1.25']);
  expect(screen.queryByRole('radio', { name: /^Stable/ })).toBeNull();
  fireEvent.click(auto());
  expect(picked, 'back to what was picked before').toBe('latest');
});

test('typing a version lists what fits, to click or pick with the keyboard', async () => {
  await show('2.1.26');
  fireEvent.focus(box());
  expect(listed()).toHaveLength(5);
  type('2.0');
  expect(listed()).toEqual(['2.0.76', '2.0.21']);
  expect(picked, 'not until it is picked').toBe('2.1.26');
  fireEvent.mouseDown(screen.getByRole('option', { name: '2.0.21' }));
  expect([picked, box().value, listed().length]).toEqual(['2.0.21', '2.0.21', 0]);
  type('2.1');
  expect(listed(), 'those starting with it come first').toEqual(['2.1.26', '2.1.25']);
  fireEvent.keyDown(box(), { key: 'ArrowDown' });
  fireEvent.keyDown(box(), { key: 'Enter' });
  expect(picked).toBe('2.1.25');
});

test('a half-typed version goes back, and one that is not listed is used as typed', async () => {
  await show('2.1.26');
  for (const text of ['2.0', '']) {
    type(text);
    fireEvent.blur(box());
    expect([picked, box().value]).toEqual(['2.1.26', '2.1.26']);
  }
  type('2.0.76');
  fireEvent.keyDown(box(), { key: 'Escape' });
  expect(picked).toBe('2.1.26');
  type('2.1.25-rootless');
  fireEvent.blur(box());
  expect(picked).toBe('2.1.25-rootless');
  expect(screen.getByText(/didn't find this version/)).toBeTruthy();
});

test('offline with no known version, automatic updates stay on; one already picked still shows', async () => {
  api.factorioVersions.mockRejectedValue(new Error('offline'));
  await show('stable');
  expect(auto().disabled).toBe(true);
  cleanup();
  await show('1.0.0');
  expect(box().value).toBe('1.0.0');
});
