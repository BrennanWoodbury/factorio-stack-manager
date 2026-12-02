import { useEffect, useId, useState, type FormEvent } from 'react';
import { api } from '../api';
import type { ImageUpdateSchedule, ImageUpdateSettings } from '../types';
import { toastSuccess } from '../ui';

const zones = [...new Set([
  'UTC', 'America/Los_Angeles', Intl.DateTimeFormat().resolvedOptions().timeZone,
  ...(Intl.supportedValuesOf?.('timeZone') ?? []),
])];

function nextCheckLabel(schedule: ImageUpdateSchedule) {
  if (!schedule.nextCheck) return 'Not scheduled';
  const date = new Date(schedule.nextCheck);
  try {
    return date.toLocaleString(undefined, {
      timeZone: schedule.timeZone, timeZoneName: 'short',
      year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    });
  } catch {
    // Older browsers can lack IANA zones accepted by the manager.
    return date.toUTCString();
  }
}

export function ImageUpdateSchedulePanel({ id }: { id: string }) {
  const [schedule, setSchedule] = useState<ImageUpdateSchedule | null>(null);
  const [edits, setEdits] = useState<ImageUpdateSettings | null>(null);
  const draft = edits ?? schedule;
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const fieldId = useId();

  useEffect(() => {
    let active = true;
    setError('');
    setLoading(true);
    api.getImageUpdateSchedule(id)
      .then(result => { if (active) setSchedule(result); })
      .catch((err: Error) => { if (active) setError(err.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [id, reload]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || !schedule) return;
    setSaving(true);
    setError('');
    try {
      const { enabled } = draft;
      const { time, timeZone, players } = enabled ? draft : schedule;
      const result = await api.setImageUpdateSchedule(id, { enabled, time, timeZone, players });
      setSchedule(result);
      setEdits(null);
      toastSuccess('Update schedule saved');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return <section className="panel" aria-labelledby={fieldId}>
    <h2 id={fieldId}>Server image updates</h2>
    {schedule && draft ? <form onSubmit={save}>
      <fieldset className="image-update-fields" disabled={saving}>
        <label className="image-update-toggle">
          <input type="checkbox" checked={draft.enabled}
            onChange={e => setEdits({ ...draft, enabled: e.target.checked })} />
          Keep up to date
        </label>
        <p className="small muted">Check the configured Factorio image daily and apply available updates.</p>
        {draft.enabled && <>
          <div className="row">
            <div>
              <label htmlFor={fieldId + '-time'}>Daily check time</label>
              <input id={fieldId + '-time'} type="time" required value={draft.time}
                onChange={e => setEdits({ ...draft, time: e.target.value })} />
            </div>
            <div className="grow">
              <label htmlFor={fieldId + '-zone'}>Time zone</label>
              <input id={fieldId + '-zone'} type="text" required list={fieldId + '-zones'} value={draft.timeZone}
                onChange={e => setEdits({ ...draft, timeZone: e.target.value })} />
              <datalist id={fieldId + '-zones'}>
                {zones.map(zone => <option key={zone} value={zone}>
                  {zone === 'America/Los_Angeles' ? 'Pacific time' : zone}
                </option>)}
              </datalist>
            </div>
          </div>
          <label htmlFor={fieldId + '-players'}>When players are online</label>
          <select id={fieldId + '-players'} value={draft.players}
            onChange={e => setEdits({ ...draft, players: e.target.value as ImageUpdateSettings['players'] })}>
            <option value="wait">Wait for the server to empty</option>
            <option value="warn">Warn players 5 minutes and 1 minute before restarting</option>
            <option value="skip">Skip until tomorrow</option>
          </select>
        </>}
        <button type="submit" disabled={loading} className="primary" style={{ marginTop: 14 }}>
          {saving ? 'Saving…' : 'Save update schedule'}
        </button>
      </fieldset>
      <div className="spread" style={{ marginTop: 14 }}>
        <div className="small muted" aria-live="polite">
          <div>Next check · {nextCheckLabel(schedule)}</div>
          <div>Last result · {schedule.lastResult ?? 'No checks yet'}</div>
        </div>
        <button type="button" className="small" disabled={loading || saving} onClick={() => setReload(reload + 1)}>
          {loading ? 'Refreshing…' : 'Refresh status'}
        </button>
      </div>
    </form> : !error && <p className="small muted">Loading schedule…</p>}
    {error && <p role="alert">{error}</p>}
    {error && !schedule && <button onClick={() => setReload(reload + 1)}>Retry</button>}
  </section>;
}
