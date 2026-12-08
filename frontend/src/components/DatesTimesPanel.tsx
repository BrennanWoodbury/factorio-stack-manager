import { useState } from 'react';
import { api } from '../api';
import { currentPrefs, DISPLAY_DEFAULTS, formatDate, formatTime, previewPrefs, setDisplayPrefs, type DisplayPrefs } from '../format';
import { run } from '../ui';
import { useLoad } from '../useLoad';
import { t } from '../i18n';
import { Button } from './Button';
import { Checkbox } from './Checkbox';
import { ErrorLine, Loading } from './Loading';
import { Panel } from './Panel';

/** An older moment, so the preview shows the date format rather than "… ago". */
const SAMPLE = new Date(2026, 0, 15, 18, 39, 5);

/** FSM's language, and how dates and times are shown everywhere in FSM, for everyone who uses it. */
export function DatesTimesPanel() {
  const { data, error } = useLoad(() => api.displayPrefs(), []);
  const [draft, setDraft] = useState<DisplayPrefs | null>(null);
  const [saving, setSaving] = useState(false);
  if (error && !data) return <ErrorLine message={error} />;
  if (!data) return <Loading />;
  const saved = { ...DISPLAY_DEFAULTS, ...data.prefs };
  const prefs = draft ?? saved;
  const changed = JSON.stringify(prefs) !== JSON.stringify(saved);
  const languages = data.languages ?? { en: 'English' };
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
      title={t('settings.display.title')}
      titleId="dates-times-title"
      note={t('settings.display.note')}
      actions={<>
        <Button disabled={!changed || saving} onClick={() => setDraft(null)}>{t('common.undo_unsaved')}</Button>
        <Button variant="primary" disabled={!changed || saving} onClick={async () => {
          setSaving(true);
          await run(async () => {
            const r = await api.saveDisplayPrefs(prefs);
            setDisplayPrefs(r.prefs);
          }, t('common.saved'));
          setSaving(false);
        }}>{t('common.save_changes')}</Button>
      </>}
    >
      <table className="settings-table">
        <tbody>
          <tr>
            <th><label htmlFor="display-language">{t('settings.display.language')}</label></th>
            <td>
              <select id="display-language" className="w-auto" value={prefs.language} onChange={(e) => setDraft({ ...prefs, language: e.target.value })}>
                <option value="auto">{t('common.browser_default')}</option>
                {Object.entries(languages).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
              </select>
            </td>
          </tr>
          <tr>
            <th><label htmlFor="display-clock">{t('settings.display.clock')}</label></th>
            <td>
              <select id="display-clock" className="w-auto" value={prefs.clock} onChange={(e) => setDraft({ ...prefs, clock: e.target.value as DisplayPrefs['clock'] })}>
                <option value="auto">{t('common.browser_default')}</option>
                <option value="12">{t('settings.display.clock_12')}</option>
                <option value="24">{t('settings.display.clock_24')}</option>
              </select>
            </td>
          </tr>
          <tr>
            <th><label htmlFor="display-date">{t('settings.display.date')}</label></th>
            <td>
              <select id="display-date" className="w-auto" value={prefs.date} onChange={(e) => setDraft({ ...prefs, date: e.target.value as DisplayPrefs['date'] })}>
                <option value="auto">{t('common.browser_default')}</option>
                <option value="iso">2026-12-07</option>
                <option value="dmy">{t('settings.display.date_dmy')}</option>
                <option value="mdy">{t('settings.display.date_mdy')}</option>
                <option value="long">Dec 7, 2026</option>
              </select>
            </td>
          </tr>
          <tr>
            <th>{t('settings.display.recent')}</th>
            <td>
              <Checkbox checked={prefs.relative} onChange={(v) => setDraft({ ...prefs, relative: v })} label={t('settings.display.recent_label')} />
            </td>
          </tr>
          <tr>
            <th>{t('settings.display.looks_like')}</th>
            <td className="mono">
              {preview.time} <span className="muted">{t('settings.display.preview_rest', { date: preview.date, recent: preview.recent })}</span>
            </td>
          </tr>
        </tbody>
      </table>
      {changed && JSON.stringify(prefs) === JSON.stringify(DISPLAY_DEFAULTS) && <div className="small muted mt-8">{t('settings.display.defaults')}</div>}
    </Panel>
  );
}
