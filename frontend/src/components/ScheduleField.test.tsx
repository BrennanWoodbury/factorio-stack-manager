import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { api } from '../api';
import { formatTime } from '../format';
import { ScheduleField } from './ScheduleField';

const SERVER_NEXT = '2026-12-21T19:47:00.000Z';
let nextRun: ReturnType<typeof vi.fn>;
beforeEach(() => {
  nextRun = vi.fn(async () => ({ next: SERVER_NEXT, problem: null }));
  vi.spyOn(api, 'nextRun').mockImplementation(nextRun);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Field({ initial, onChange }: { initial: string; onChange: (v: string) => void }) {
  const [value, setValue] = useState(initial);
  return <ScheduleField id="s" label="Check" value={value} onChange={(v) => { setValue(v); onChange(v); }} />;
}

test('a preset, a daily time, or custom cron, with when it runs next and what is wrong', async () => {
  const onChange = vi.fn();
  render(<Field initial="*/30 * * * *" onChange={onChange} />);
  const select = screen.getByLabelText('Check') as HTMLSelectElement;
  expect(select.selectedOptions[0].textContent).toBe('Every 30 minutes');
  expect(await screen.findByText(/^Next run: /)).toBeTruthy();

  fireEvent.change(select, { target: { value: 'daily' } });
  fireEvent.change(screen.getByLabelText('Check: time of day'), { target: { value: '03:15' } });
  expect(onChange).toHaveBeenLastCalledWith('15 3 * * *');

  fireEvent.change(select, { target: { value: 'custom' } });
  const cron = screen.getByLabelText('Check: cron schedule');
  fireEvent.change(cron, { target: { value: 'every day' } });
  expect(screen.getByText(/five, six, or seven/)).toBeTruthy();
  fireEvent.change(cron, { target: { value: '0 */2 * * 1-5' } });
  expect(onChange).toHaveBeenLastCalledWith('0 */2 * * 1-5');
  expect(await screen.findByText(/^Next run: /)).toBeTruthy();
});

test('the next run is the server\'s answer, asked once typing pauses', async () => {
  render(<Field initial="7 1 * * 0" onChange={() => {}} />);
  expect(await screen.findByText(`Next run: ${formatTime(SERVER_NEXT)}`, { exact: false })).toBeTruthy();
  expect(nextRun).toHaveBeenCalledWith('7 1 * * 0');
  nextRun.mockClear();
  const cron = screen.getByLabelText('Check: cron schedule');
  for (const value of ['4', '47', '47 1', '47 19', '47 19 * * *']) fireEvent.change(cron, { target: { value } });
  await waitFor(() => expect(nextRun).toHaveBeenCalledWith('47 19 * * *'));
  expect(nextRun).toHaveBeenCalledTimes(1);
});

test('a schedule the server can\'t use says why', async () => {
  nextRun.mockImplementation(async () => ({ next: null, problem: 'It never runs.' }));
  render(<Field initial="0 4 * * 1" onChange={() => {}} />);
  expect(await screen.findByText('It never runs.')).toBeTruthy();
  expect(screen.queryByText(/^Next run: /)).toBeNull();
});

test('a schedule that matches nothing on the list opens as custom', () => {
  render(<Field initial="7 1 * * 0" onChange={() => {}} />);
  expect((screen.getByLabelText('Check') as HTMLSelectElement).value).toBe('custom');
});

test('a value set from outside, such as Reset, shows in the mode that fits it', () => {
  const Outside = () => {
    const [value, setValue] = useState('*/30 * * * *');
    return (
      <>
        <ScheduleField id="s" label="Check" value={value} onChange={setValue} />
        <button type="button" onClick={() => setValue('15 * * * *')}>Reset</button>
      </>
    );
  };
  render(<Outside />);
  const select = screen.getByLabelText('Check') as HTMLSelectElement;
  fireEvent.change(select, { target: { value: 'daily' } });
  expect(screen.getByLabelText('Check: time of day')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
  expect(select.selectedOptions[0].textContent).toBe('Every hour, at quarter past');
  expect(screen.queryByLabelText('Check: time of day')).toBeNull();
  // Custom stays custom while you type, even through a value on the list.
  fireEvent.change(select, { target: { value: 'custom' } });
  fireEvent.change(screen.getByLabelText('Check: cron schedule'), { target: { value: '*/5 * * * *' } });
  expect(select.value).toBe('custom');
  // A broken one can still be reset.
  fireEvent.change(screen.getByLabelText('Check: cron schedule'), { target: { value: 'nope' } });
  fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
  expect(select.selectedOptions[0].textContent).toBe('Every hour, at quarter past');
});
