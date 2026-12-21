import { useEffect, useState } from 'react';
import { api } from '../api';
import { formatTime } from '../format';
import { scheduleProblem } from '../schedule';
import { t } from '../i18n';
import { useLoad } from '../useLoad';

export interface SchedulePreset {
  label: string;
  cron: string;
}

/** The usual choices. Pass `presets` for a job that needs others. */
export const SCHEDULE_PRESETS: SchedulePreset[] = [
  { get label() { return t('schedule_field.every_5_minutes'); }, cron: '*/5 * * * *' },
  { get label() { return t('schedule_field.every_10_minutes'); }, cron: '*/10 * * * *' },
  { get label() { return t('schedule_field.every_15_minutes'); }, cron: '*/15 * * * *' },
  { get label() { return t('schedule_field.every_30_minutes'); }, cron: '*/30 * * * *' },
  { get label() { return t('schedule_field.every_hour'); }, cron: '0 * * * *' },
  { get label() { return t('schedule_field.every_hour_at_quarter_past'); }, cron: '15 * * * *' },
  { get label() { return t('schedule_field.every_6_hours'); }, cron: '0 */6 * * *' },
];

const DAILY = /^(\d{1,2}) (\d{1,2}) \* \* \*$/;
const pad = (n: number) => String(n).padStart(2, '0');

type Mode = number | 'daily' | 'custom';

function modeOf(value: string, presets: SchedulePreset[]): Mode {
  const i = presets.findIndex((p) => p.cron === value.trim());
  if (i >= 0) return i;
  const d = DAILY.exec(value.trim());
  if (d && Number(d[1]) < 60 && Number(d[2]) < 24) return 'daily';
  return 'custom';
}

/**
 * When a background job runs: a preset, every day at a time, or a custom cron
 * schedule, with when it runs next. `onChange` gets the cron expression. Use this for
 * every schedule setting.
 */
export function ScheduleField({ id, label, value, onChange, presets = SCHEDULE_PRESETS, disabled }: {
  id: string;
  /** Names the field for screen readers. */
  label: string;
  value: string;
  onChange: (cron: string) => void;
  presets?: SchedulePreset[];
  disabled?: boolean;
}) {
  // The mode picked here, for the value it gave. A value from outside (Reset, Undo, a save)
  // shows in the mode that fits it.
  const [picked, setPicked] = useState<{ mode: Mode; value: string } | null>(null);
  const mode = picked && picked.value === value ? picked.mode : modeOf(value, presets);
  const emit = (m: Mode, cron: string) => {
    setPicked({ mode: m, value: cron });
    if (cron !== value) onChange(cron);
  };
  const daily = DAILY.exec(value.trim());
  const time = daily ? `${pad(Number(daily[2]))}:${pad(Number(daily[1]))}` : '04:00';
  const problem = scheduleProblem(value);
  // The server works out the next run, by its clock; asked once typing pauses.
  const [asked, setAsked] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setAsked(value), 400);
    return () => clearTimeout(timer);
  }, [value]);
  const { data: answer } = useLoad(
    () => (scheduleProblem(asked) ? Promise.resolve(null) : api.nextRun(asked)),
    [asked],
    { onError: 'silent', keep: false },
  );
  const shown = !problem && asked === value ? answer : null;
  const next = shown?.next ? new Date(shown.next) : null;

  const pick = (m: string) => {
    const chosen: Mode = m === 'daily' || m === 'custom' ? m : Number(m);
    if (typeof chosen === 'number') emit(chosen, presets[chosen].cron);
    else if (chosen === 'daily') emit(chosen, atTime(time));
    else emit(chosen, value);
  };
  const atTime = (hhmm: string) => {
    const [h, m] = hhmm.split(':').map(Number);
    return `${m || 0} ${h || 0} * * *`;
  };

  return (
    <div className="schedule-field">
      <div className="row items-center gap-8">
        <select id={id} aria-label={label} className="w-auto" value={String(mode)} disabled={disabled} onChange={(e) => pick(e.target.value)}>
          {presets.map((p, i) => <option key={p.cron} value={i}>{p.label}</option>)}
          <option value="daily">{t('schedule_field.every_day_at')}</option>
          <option value="custom">{t('schedule_field.custom_cron')}</option>
        </select>
        {mode === 'daily' && (
          <input type="time" aria-label={t('schedule_field.label_time_of_day', { label })} className="w-auto" value={time} disabled={disabled} onChange={(e) => emit('daily', atTime(e.target.value))} />
        )}
        {mode === 'custom' && (
          <input
            className="mono schedule-cron"
            aria-label={t('schedule_field.label_cron_schedule', { label })}
            aria-invalid={!!problem}
            placeholder="*/30 * * * *"
            value={value}
            disabled={disabled}
            onChange={(e) => emit('custom', e.target.value)}
          />
        )}
      </div>
      <div className={`small mt-4 ${problem || shown?.problem ? 'text-red' : 'muted'}`}>
        {problem ?? shown?.problem ?? (next ? t('schedule_field.next_run_value1', { value1: formatTime(next) }) : '')}
        {!problem && !shown?.problem && mode === 'custom' && t('schedule_field.minute_hour_day_month_weekday')}
      </div>
    </div>
  );
}
