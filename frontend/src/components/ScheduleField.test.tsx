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
