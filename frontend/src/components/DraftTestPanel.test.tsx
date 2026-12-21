import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DraftTestPanel } from './DraftTestPanel';

const api = vi.hoisted(() => ({ draftTest: vi.fn(), startDraftTest: vi.fn(), approveDraftTest: vi.fn(), stopDraftTest: vi.fn() }));
vi.mock('../api', () => ({ api }));
const toastError = vi.hoisted(() => vi.fn());
vi.mock('../ui', () => ({ toastError }));

const publish = vi.fn(async () => {});
const finish = { label: 'Publish', anyway: 'Publish anyway', busy: 'Publishing…', blocked: null as string | null, run: publish };

let height = 500;
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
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
  const { rerender } = render(<DraftTestPanel id="d" finish={finish} blocked={null} onTest={never} hasMod={() => false} onAddMod={async () => {}} />);
  await says('a', 500);
  rerender(<DraftTestPanel id="d" finish={finish} blocked={null} reloadKey={1} onTest={never} hasMod={() => false} onAddMod={async () => {}} />);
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
  const panel = (n: number) => <DraftTestPanel id="d" finish={finish} blocked={null} reloadKey={n} onTest={never} hasMod={() => false} onAddMod={async () => {}} />;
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

const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const testIs = (state: string, more = {}) =>
  api.draftTest.mockResolvedValue({ test: { state, ready: true, wait: 0, step: 'Starting the server', problems: [], log: '', current: true, ...more } });
const main = () => document.querySelector('.test-main') as HTMLButtonElement;
const error = { mod: 'foo', text: 'it broke', serious: true };

test('the finish button counts down, so it is clear why it is locked', async () => {
  testIs('running', { ready: false, wait: 5 });
  render(<DraftTestPanel id="d" finish={finish} blocked={null} />);
  await tick(3000);
  expect(main().textContent).toBe('Publish');
  expect(main().disabled).toBe(true);
  expect(screen.getByText('Starting the server. Nothing to do yet.')).toBeTruthy();
  testIs('running', { ready: false, wait: 4 });
  await tick(1010);
  expect(main().textContent).toBe('Publish (4)');
  await tick(1010);
  expect(main().textContent).toBe('Publish (3)');
  await tick(5000);
  expect(main().textContent).toBe('Publish (1)');
  expect(main().disabled).toBe(true);
  testIs('running');
  await tick(1010);
  expect(main().textContent).toBe('Publish');
  expect(main().disabled).toBe(false);
});

test('one button goes from starting the test to finishing, in the same place', async () => {
  api.draftTest.mockResolvedValue({ test: null });
  api.startDraftTest.mockImplementation(async () => void testIs('running'));
  render(<DraftTestPanel id="d" finish={finish} blocked={null} />);
  await tick(0);
  expect(screen.getByText('Test the mods before publishing.')).toBeTruthy();
  expect(main().textContent).toBe('Test mods');
  const place = main().parentElement;
  fireEvent.click(main());
  await tick(0);
  expect(screen.getByText('The mods work.')).toBeTruthy();
  expect(main().textContent).toBe('Publish');
  expect(main().parentElement).toBe(place);

  let approved = () => {};
  api.approveDraftTest.mockImplementation(() => new Promise<void>((r) => { approved = r; }));
  fireEvent.click(main());
  await tick(1010);
  expect(main().textContent).toBe('Publishing…');
  expect(main().disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Test again' })).toBeNull();
  expect(publish, 'not before the result is kept').not.toHaveBeenCalled();
  testIs('passed');
  approved();
  await tick(0);
  expect(publish).toHaveBeenCalledTimes(1);
});

test('a test that could not be called good does not finish anything', async () => {
  testIs('running');
  api.approveDraftTest.mockRejectedValue(new Error('it crashed'));
  render(<DraftTestPanel id="d" finish={finish} blocked={null} />);
  await tick(0);
  testIs('failed', { problems: [error] });
  fireEvent.click(main());
  await tick(0);
  expect(toastError).toHaveBeenCalledWith('it crashed');
  expect(publish).not.toHaveBeenCalled();
  expect(main().textContent).toBe('Test again');
});

test('errors in the log of a running server are listed, and finishing says anyway; warnings change nothing', async () => {
  testIs('running', { problems: [{ ...error, serious: false, text: 'old icon' }] });
  render(<DraftTestPanel id="d" finish={finish} blocked={null} />);
  await tick(0);
  expect(screen.getByText('1 warning')).toBeTruthy();
  expect(main().textContent).toBe('Publish');
  testIs('running', { problems: [error, { ...error, text: 'twice' }] });
  await tick(1010);
  expect(screen.getByText('The server runs, but its log shows 2 errors.')).toBeTruthy();
  expect(screen.getByText('it broke')).toBeTruthy();
  expect(main().textContent).toBe('Publish anyway');
  expect(main().disabled).toBe(false);
});

test('after a pass, finishing needs no new test, and testing again is a small button elsewhere', async () => {
  testIs('passed');
  render(<DraftTestPanel id="d" finish={finish} blocked={null} />);
  await tick(0);
  fireEvent.click(main());
  await tick(0);
  expect(api.approveDraftTest).not.toHaveBeenCalled();
  expect(publish).toHaveBeenCalledTimes(1);
  const again = screen.getByRole('button', { name: 'Test again' });
  expect(main().parentElement!.contains(again)).toBe(false);
});

test('a failed test offers no way past it, unless skipping is allowed', async () => {
  testIs('failed', { problems: [error] });
  const { rerender } = render(<DraftTestPanel id="d" finish={finish} blocked={null} />);
  await tick(0);
  expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Test again']);
  expect(screen.getByText(/can't be published until its test server starts/)).toBeTruthy();
  rerender(<DraftTestPanel id="d" finish={finish} skip="Skip it" blocked={null} />);
  fireEvent.click(screen.getByRole('button', { name: 'Skip it' }));
  await tick(0);
  expect(publish).toHaveBeenCalledTimes(1);
});

test('a locked finish button says what to do', async () => {
  testIs('running');
  render(<DraftTestPanel id="d" finish={{ ...finish, blocked: 'Write a note.' }} blocked={null} />);
  await tick(0);
  expect(main().disabled).toBe(true);
  expect(screen.getByText('Write a note.')).toBeTruthy();
});

test('a locked test button says why next to it, not only on hover', async () => {
  api.draftTest.mockResolvedValue({ test: null });
  render(<DraftTestPanel id="d" finish={finish} blocked="Waiting for mods to download: 3 of 14 ready." onTest={() => {}} hasMod={() => false} onAddMod={async () => {}} />);
  await act(async () => {});
  expect(screen.getByText('Waiting for mods to download: 3 of 14 ready.')).toBeTruthy();
  expect((screen.getByRole('button', { name: /Test mods/ }) as HTMLButtonElement).disabled).toBe(true);
});
