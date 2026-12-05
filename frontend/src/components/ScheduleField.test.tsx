import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { ScheduleField } from './ScheduleField';

afterEach(cleanup);

function Field({ initial, onChange }: { initial: string; onChange: (v: string) => void }) {
  const [value, setValue] = useState(initial);
  return <ScheduleField id="s" label="Check" value={value} onChange={(v) => { setValue(v); onChange(v); }} />;
}

test('a preset, a daily time, or custom cron, with when it runs next and what is wrong', () => {
  const onChange = vi.fn();
  render(<Field initial="*/30 * * * *" onChange={onChange} />);
  const select = screen.getByLabelText('Check') as HTMLSelectElement;
  expect(select.selectedOptions[0].textContent).toBe('Every 30 minutes');
  expect(screen.getByText(/^Next run: /)).toBeTruthy();

  fireEvent.change(select, { target: { value: 'daily' } });
  fireEvent.change(screen.getByLabelText('Check: time of day'), { target: { value: '03:15' } });
  expect(onChange).toHaveBeenLastCalledWith('15 3 * * *');

  fireEvent.change(select, { target: { value: 'custom' } });
  const cron = screen.getByLabelText('Check: cron schedule');
  fireEvent.change(cron, { target: { value: 'every day' } });
  expect(screen.getByText(/five, six, or seven/)).toBeTruthy();
  fireEvent.change(cron, { target: { value: '0 */2 * * 1-5' } });
  expect(onChange).toHaveBeenLastCalledWith('0 */2 * * 1-5');
  expect(screen.getByText(/^Next run: /)).toBeTruthy();
});

test('a schedule that matches nothing on the list opens as custom', () => {
  render(<Field initial="7 1 * * 0" onChange={() => {}} />);
  expect((screen.getByLabelText('Check') as HTMLSelectElement).value).toBe('custom');
});
