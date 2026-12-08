import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DraftTestPanel } from './DraftTestPanel';

const api = vi.hoisted(() => ({ draftTest: vi.fn() }));
vi.mock('../api', () => ({ api }));

let height = 500;
beforeEach(() => {
  vi.useFakeTimers();
  height = 500;
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => height);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('the log follows new lines, unless scrolled up', async () => {
  const says = (log: string, tall: number) => {
    height = tall;
    api.draftTest.mockResolvedValue({ test: { state: 'running', ready: false, step: '', problems: [], log, current: true } });
    return act(async () => void (await vi.advanceTimersByTimeAsync(1100)));
  };
  api.draftTest.mockResolvedValue({ test: null });
  const never = () => {};
  const { rerender } = render(<DraftTestPanel id="d" blocked={null} onTest={never} hasMod={() => false} onAddMod={async () => {}} />);
  await says('a', 500);
  rerender(<DraftTestPanel id="d" blocked={null} reloadKey={1} onTest={never} hasMod={() => false} onAddMod={async () => {}} />);
  await says('a', 500);
  const log = document.querySelector('.test-log') as HTMLElement;
  expect(log.scrollTop).toBe(500);
  await says('a b', 700);
  expect(log.scrollTop).toBe(700);
  log.scrollTop = 50;
  fireEvent.scroll(log);
  await says('a b c', 900);
  expect(log.scrollTop).toBe(50);
  log.scrollTop = 800;
  fireEvent.scroll(log);
  await says('a b c d', 1000);
  expect(log.scrollTop).toBe(1000);
  log.scrollTop = 0;
  fireEvent.scroll(log);
  const details = document.querySelector('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  expect(log.scrollTop).toBe(1000);
});

test('the log opens for a running test and can be closed', async () => {
  const says = (state: string) => {
    api.draftTest.mockResolvedValue({ test: { state, ready: false, step: '', problems: [], log: 'x', current: true } });
  };
  const panel = (n: number) => <DraftTestPanel id="d" blocked={null} reloadKey={n} onTest={never} hasMod={() => false} onAddMod={async () => {}} />;
  const never = () => {};
  const wait = () => act(async () => void (await vi.advanceTimersByTimeAsync(1100)));
  const box = () => document.querySelector('details') as HTMLDetailsElement;
  says('passed');
  const { rerender } = render(panel(0));
  await wait();
  expect(box().open).toBe(false);
  says('running');
  rerender(panel(1));
  await wait();
  expect(box().open).toBe(true);
  box().open = false;
  fireEvent(box(), new Event('toggle'));
  await wait();
  expect(box().open).toBe(false);
  says('failed');
  await wait();
  says('running');
  rerender(panel(2));
  await wait();
  expect(box().open).toBe(true);
  says('failed');
  await wait();
  expect(box().open).toBe(true);
});

test('Looks good counts down, so it is clear why it is locked', async () => {
  const says = (wait: number, ready = false) =>
    api.draftTest.mockResolvedValue({ test: { state: 'running', ready, wait, step: '', problems: [], log: '', current: true } });
  const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const button = () => [...document.querySelectorAll('button')].find((b) => b.textContent!.startsWith('Looks good'))!;
  const never = () => {};
  says(5);
  render(<DraftTestPanel id="d" blocked={null} onTest={never} hasMod={() => false} onAddMod={async () => {}} />);
  await tick(3000);
  expect(button().textContent).toBe('Looks good (5)');
  expect(button().disabled).toBe(true);
  says(4);
  await tick(1010);
  expect(button().textContent).toBe('Looks good (4)');
  await tick(1010);
  expect(button().textContent).toBe('Looks good (3)');
  await tick(5000);
  expect(button().textContent).toBe('Looks good (1)');
  expect(button().disabled).toBe(true);
  says(0, true);
  await tick(1010);
  expect(button().textContent).toBe('Looks good');
  expect(button().disabled).toBe(false);
});

test('a locked test button says why next to it, not only on hover', async () => {
  api.draftTest.mockResolvedValue({ test: null });
  render(<DraftTestPanel id="d" blocked="Waiting for mods to download: 3 of 14 ready." onTest={() => {}} hasMod={() => false} onAddMod={async () => {}} />);
  await act(async () => {});
  expect(screen.getByText('Waiting for mods to download: 3 of 14 ready.')).toBeTruthy();
  expect((screen.getByRole('button', { name: /Test mods/ }) as HTMLButtonElement).disabled).toBe(true);
});
