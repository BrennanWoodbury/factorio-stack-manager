import { useState } from 'react';
import { api } from '../api';
import { currentPrefs, DISPLAY_DEFAULTS, formatDate, formatTime, previewPrefs, setDisplayPrefs, type DisplayPrefs } from '../format';
import { run } from '../ui';
import { useLoad } from '../useLoad';
import { Button } from './Button';
import { Checkbox } from './Checkbox';
import { ErrorLine, Loading } from './Loading';
import { Panel } from './Panel';

/** An older moment, so the preview shows the date format rather than "… ago". */
const SAMPLE = new Date(2026, 0, 15, 18, 39, 5);

/** How dates and times are shown everywhere in FSM, for everyone who uses it. */
export function DatesTimesPanel() {
  const { data, error } = useLoad(() => api.displayPrefs(), []);
  const [draft, setDraft] = useState<DisplayPrefs | null>(null);
  const [saving, setSaving] = useState(false);
  if (error && !data) return <ErrorLine message={error} />;
  if (!data) return <Loading />;
  const saved = data.prefs;
  const prefs = draft ?? saved;
  const changed = JSON.stringify(prefs) !== JSON.stringify(saved);
  // The preview uses the choices on screen, then puts back what's in use.
  const preview = (() => {
    const inUse = currentPrefs();
    previewPrefs(prefs);
    const out = { time: formatTime(SAMPLE), date: formatDate(SAMPLE), recent: formatTime(Date.now() - 10 * 60_000) };
    previewPrefs(inUse);
    return out;
  })();
  return (
    <Panel
      title="Dates and times"
      titleId="dates-times-title"
      note="How FSM shows dates and times, on every page, for everyone who uses it. Browser default follows each browser's language."
      actions={<>
        <Button disabled={!changed || saving} onClick={() => setDraft(null)}>Undo unsaved changes</Button>
        <Button variant="primary" disabled={!changed || saving} onClick={async () => {
          setSaving(true);
          await run(async () => {
            const r = await api.saveDisplayPrefs(prefs);
            setDisplayPrefs(r.prefs);
          }, 'Saved');
          setSaving(false);
        }}>Save changes</Button>
      </>}
    >
      <table className="settings-table">
        <tbody>
          <tr>
            <th><label htmlFor="display-clock">Clock</label></th>
            <td>
              <select id="display-clock" className="w-auto" value={prefs.clock} onChange={(e) => setDraft({ ...prefs, clock: e.target.value as DisplayPrefs['clock'] })}>
                <option value="auto">Browser default</option>
                <option value="12">12-hour (6:39 PM)</option>
                <option value="24">24-hour (18:39)</option>
              </select>
            </td>
          </tr>
          <tr>
            <th><label htmlFor="display-date">Date</label></th>
            <td>
              <select id="display-date" className="w-auto" value={prefs.date} onChange={(e) => setDraft({ ...prefs, date: e.target.value as DisplayPrefs['date'] })}>
                <option value="auto">Browser default</option>
                <option value="iso">2026-12-07</option>
                <option value="dmy">07/12/2026 (day first)</option>
                <option value="mdy">12/07/2026 (month first)</option>
                <option value="long">Dec 7, 2026</option>
              </select>
            </td>
          </tr>
          <tr>
            <th>Recent times</th>
            <td>
              <Checkbox checked={prefs.relative} onChange={(v) => setDraft({ ...prefs, relative: v })}
                label='Show times in the last day as "10 min ago"' />
            </td>
          </tr>
          <tr>
            <th>Looks like</th>
            <td className="mono">
              {preview.time} <span className="muted">· a day: {preview.date} · 10 minutes ago: {preview.recent}</span>
            </td>
          </tr>
        </tbody>
      </table>
      {changed && JSON.stringify(prefs) === JSON.stringify(DISPLAY_DEFAULTS) && <div className="small muted mt-8">These are the defaults.</div>}
    </Panel>
  );
}
