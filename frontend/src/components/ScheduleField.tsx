import { useState } from 'react';
import { formatTime } from '../format';
import { nextRuns, scheduleProblem } from '../schedule';

export interface SchedulePreset {
  label: string;
  cron: string;
}

/** The usual choices. Pass `presets` for a job that needs others. */
export const SCHEDULE_PRESETS: SchedulePreset[] = [
  { label: 'Every 5 minutes', cron: '*/5 * * * *' },
  { label: 'Every 10 minutes', cron: '*/10 * * * *' },
  { label: 'Every 15 minutes', cron: '*/15 * * * *' },
  { label: 'Every 30 minutes', cron: '*/30 * * * *' },
  { label: 'Every hour', cron: '0 * * * *' },
  { label: 'Every 6 hours', cron: '0 */6 * * *' },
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
  const [mode, setMode] = useState<Mode>(() => modeOf(value, presets));
  const daily = DAILY.exec(value.trim());
  const time = daily ? `${pad(Number(daily[2]))}:${pad(Number(daily[1]))}` : '04:00';
  const problem = scheduleProblem(value);
  const [next] = problem ? [] : nextRuns(value);

  const pick = (m: string) => {
    const chosen: Mode = m === 'daily' || m === 'custom' ? m : Number(m);
    setMode(chosen);
    if (typeof chosen === 'number') onChange(presets[chosen].cron);
    else if (chosen === 'daily') onChange(atTime(time));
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
          <option value="daily">Every day at…</option>
          <option value="custom">Custom (cron)</option>
        </select>
        {mode === 'daily' && (
          <input type="time" aria-label={`${label}: time of day`} className="w-auto" value={time} disabled={disabled} onChange={(e) => onChange(atTime(e.target.value))} />
        )}
        {mode === 'custom' && (
          <input
            className="mono schedule-cron"
            aria-label={`${label}: cron schedule`}
            aria-invalid={!!problem}
            placeholder="*/30 * * * *"
            value={value}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
          />
        )}
      </div>
      <div className={`small mt-4 ${problem ? 'text-red' : 'muted'}`}>
        {problem ?? (next ? `Next run: ${formatTime(next)}` : '')}
        {!problem && mode === 'custom' && ' · minute hour day month weekday'}
      </div>
    </div>
  );
}
