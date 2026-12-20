import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { DebugDurationUnit, ManagerDebugChange, ManagerLogRetention, ManagerLogStatus } from '../types';
import { toastError, toastSuccess } from '../ui';
import { Banner } from './Banner';
import { SaveButtons } from './ConfigEditor';
import { Loading } from './Loading';
import { Panel, SettingRow } from './Panel';
import { formatBytes, formatTime } from '../format';
import { Checkbox } from './Checkbox';
import { Button, ButtonLink } from './Button';
import { usePoll } from '../usePoll';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

const base = '/api/system/manager-logs';

function whole(value: string, min: number) {
  return value !== '' && Number.isSafeInteger(Number(value)) && Number(value) >= min;
}

/** Debug logging as picked but not saved yet. */
interface DebugDraft { mode: ManagerLogStatus['debug']['mode']; duration: string; unit: DebugDurationUnit }

/** `draft` is null until something is picked; a timer that is already running has no duration to show. */
function DebugRows({ debug, draft, busy, onChange }: {
  debug: ManagerLogStatus['debug']; draft: DebugDraft | null; busy: boolean; onChange: (draft: DebugDraft) => void;
}) {
  const mode = draft?.mode ?? debug.mode;
  const timer = { mode: 'timed' as const, duration: draft?.duration ?? '', unit: draft?.unit ?? 'minutes' };
  return (
    <>
      <SettingRow
        label={t('manager_logs_panel.debug_logging')}
        htmlFor="log-debug"
        about={<span role="status">
          {debug.expiresAt !== null
            ? <>{t('manager_logs_panel.debug_is_on_until')} <time dateTime={new Date(debug.expiresAt).toISOString()}>{formatTime(debug.expiresAt)}</time>.</>
            : debug.mode === 'on' ? t('manager_logs_panel.debug_is_on_until_you_turn') : t('manager_logs_panel.debug_is_off_info_warning_and')}
        </span>}
      >
        <select id="log-debug" value={mode} disabled={busy} onChange={(e) => onChange({ mode: e.target.value as DebugDraft['mode'], duration: '15', unit: 'minutes' })}>
          <option value="off">{t('manager_logs_panel.off')}</option><option value="on">{t('manager_logs_panel.on')}</option><option value="timed">{t('manager_logs_panel.on_for')}</option>
        </select>
      </SettingRow>
      {mode === 'timed' && (
        <SettingRow
          label={t('manager_logs_panel.duration')}
          htmlFor="log-debug-duration"
          about={draft ? t('manager_logs_panel.duration_about') : t('manager_logs_panel.duration_running')}
        >
          <input id="log-debug-duration" type="number" min="1" step="1" value={timer.duration} disabled={busy} onChange={(e) => onChange({ ...timer, duration: e.target.value })} />
          <select aria-label={t('manager_logs_panel.unit')} value={timer.unit} disabled={busy} style={{ width: 'auto' }} onChange={(e) => onChange({ ...timer, unit: e.target.value as DebugDurationUnit })}>
            <option value="minutes">{t('manager_logs_panel.minutes')}</option><option value="hours">{t('manager_logs_panel.hours')}</option><option value="days">{t('manager_logs_panel.days')}</option>
          </select>
        </SettingRow>
      )}
    </>
  );
}

const retentionFields = [
  { key: 'days', get label() { return t('manager_logs_panel.rotate_after'); }, get about() { return t('manager_logs_panel.rotate_after_about'); }, get unit() { return t('manager_logs_panel.days_unit'); }, min: 1 },
  { key: 'maxMB', get label() { return t('manager_logs_panel.largest_file'); }, get about() { return t('manager_logs_panel.largest_file_about'); }, unit: 'MB', min: 1 },
  { key: 'archives', get label() { return t('manager_logs_panel.archives_to_keep'); }, get about() { return t('manager_logs_panel.archives_to_keep_about'); }, unit: '', min: 0 },
] as const;

interface LogChanges { debug?: ManagerDebugChange; retention?: ManagerLogRetention }

/** Debug logging and how much log to keep, saved together. */
function LogSettings({ status, busy, save }: { status: ManagerLogStatus; busy: boolean; save: (changes: LogChanges) => Promise<boolean> }) {
  const { retention } = status;
  const saved = { days: String(retention.days), maxMB: String(retention.maxMB), archives: String(retention.archives) };
  const [draft, setDraft] = useState(saved);
  const [debugDraft, setDebugDraft] = useState<DebugDraft | null>(null);
  // Picking what it already is changes nothing, except a timer, which starts again.
  const debug = debugDraft && (debugDraft.mode === 'timed' || debugDraft.mode !== status.debug.mode) ? debugDraft : null;
  const bad = retentionFields.find(({ key, min }) => !whole(draft[key], min));
  const problem = debug?.mode === 'timed' && !whole(debug.duration, 1)
    ? t('config_editor.label_must_be_min_or_more', { label: t('manager_logs_panel.duration'), min: 1 })
    : bad ? t('config_editor.label_must_be_min_or_more', { label: bad.label, min: bad.min }) : null;
  const limitsChanged = retentionFields.some(({ key }) => draft[key] !== saved[key]);
  const maxMB = Number(draft.maxMB), archives = Number(draft.archives);
  const remove = status.archives.length - archives;
  const warnings = {
    days: null,
    maxMB: whole(draft.maxMB, 1) && maxMB > 100
      && <Trans i18nKey="manager_logs_panel.the_active_log_can_grow_to_2" values={{ value: formatBytes(maxMB * 1_000_000) }} />,
    archives: whole(draft.archives, 0) && remove > 0
      && <Trans i18nKey="manager_logs_panel.saving_will_remove_existing_archive" values={{ remove, value: remove === 1 ? '' : 's' }} />,
  };
  return (
    <Panel
      title={t('manager_logs_panel.log_settings')}
      actions={<SaveButtons
        dirty={!!debug || limitsChanged}
        saving={busy}
        problem={problem}
        onUndo={() => { setDraft(saved); setDebugDraft(null); }}
        onSave={() => void save({
          debug: !debug ? undefined : debug.mode === 'timed' ? { mode: 'timed', duration: Number(debug.duration), unit: debug.unit } : { mode: debug.mode },
          retention: limitsChanged ? { days: Number(draft.days), maxMB, archives } : undefined,
        }).then((ok) => {
          if (!ok) return;
          setDebugDraft(null);
          // As the server has them, so 07 doesn't still look like a change from 7.
          setDraft({ days: String(Number(draft.days)), maxMB: String(maxMB), archives: String(archives) });
        })}
      />}
    >
      {problem && <div className="small mod-failed" role="alert">{problem}</div>}
      <DebugRows debug={status.debug} draft={debugDraft} busy={busy} onChange={setDebugDraft} />
      {retentionFields.map(({ key, label, about, unit, min }) => (
        <SettingRow key={key} label={label} htmlFor={`log-${key}`} about={<>{about}{warnings[key] && <div className="log-warn">{warnings[key]}</div>}</>}>
          <input id={`log-${key}`} type="number" min={min} step="1" value={draft[key]} disabled={busy} aria-invalid={bad?.key === key || undefined}
            onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
          {unit && <span className="small muted">{unit}</span>}
        </SettingRow>
      ))}
      {whole(draft.maxMB, 1) && whole(draft.archives, 0) && (
        <div className="small muted mt-8"><Trans i18nKey="manager_logs_panel.estimated_space_before_compression_for_the" values={{ value: formatBytes(maxMB * 1_000_000 * (1 + archives)) }} /></div>
      )}
    </Panel>
  );
}

function severityClass(line: string) {
  const level = /^\S+ (warn|error):/.exec(line)?.[1];
  if (level === 'warn') return 'log-warn';
  if (level === 'error') return 'log-err';
}

function LogViewer({ refresh }: { refresh: () => void }) {
  const [lines, setLines] = useState<string[]>([]);
  const [live, setLive] = useState(false);
  const [follow, setFollow] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let source: EventSource;
    let retry: ReturnType<typeof setTimeout>;
    let opened = false;
    function connect() {
      source = new EventSource(base + '/stream', { withCredentials: true });
      let firstBatch = true;
      source.addEventListener('open', () => {
        firstBatch = true;
        setLive(true);
        if (opened) refresh();
        opened = true;
      });
      source.addEventListener('lines', (e) => {
        const batch: string[] = JSON.parse((e as MessageEvent).data);
        const snapshot = firstBatch;
        firstBatch = false;
        setLines((prev) => (snapshot ? batch : prev.concat(batch)).slice(-2000));
      });
      source.addEventListener('error', () => {
        setLive(false);
        // Browsers retry broken connections, but a proxy can return a fatal HTTP error during upgrades.
        if (source.readyState === EventSource.CLOSED) retry = setTimeout(connect, 5000);
      });
    }
    connect();
    return () => { clearTimeout(retry); source.close(); };
  }, [refresh]);
  useEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines, follow]);
  return (
    <Panel
      title={t('manager_logs_panel.active_log')}
      actions={
        <div className="row items-center wrap gap-8">
          <span className={`log-dot ${live ? 'on' : ''}`} />
          <span className="small muted">{live ? t('manager_logs_panel.live') : t('manager_logs_panel.connecting')}</span>
          <Checkbox small checked={follow} onChange={setFollow} label={t('manager_logs_panel.follow')} />
          <Button variant="ghost" size="small" onClick={() => setLines([])}>{t('manager_logs_panel.clear')}</Button>
          <ButtonLink size="small" variant="ghost" href={base + '/active'} target="_blank" rel="noopener noreferrer">{t('manager_logs_panel.view_full_log')}</ButtonLink>
          <ButtonLink size="small" variant="ghost" href={base + '/download/active'} download>{t('manager_logs_panel.download_active_log')}</ButtonLink>
        </div>
      }
    >
      <div className="console manager-log-output" ref={box} tabIndex={0} role="region" aria-label={t('manager_logs_panel.active_log_output')}>
        {lines.length ? lines.map((line, index) => <div key={index} className={severityClass(line)}>{line}</div>) : <span className="muted">{t('manager_logs_panel.waiting_for_output')}</span>}
      </div>
    </Panel>
  );
}

export function ManagerLogsPanel() {
  const [status, setStatus] = useState<ManagerLogStatus | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const pendingRead = useRef<Promise<ManagerLogStatus> | null>(null);
  const refresh = useCallback(async () => {
    if (saving.current || pendingRead.current) return;
    const read = api.managerLogs();
    pendingRead.current = read;
    try {
      const result = await read;
      if (pendingRead.current === read) {
        setStatus(result);
        setError('');
      }
    } catch (e) {
      if (pendingRead.current === read) setError((e as Error).message);
    } finally {
      if (pendingRead.current === read) pendingRead.current = null;
    }
  }, []);
  usePoll(refresh, 30_000, [refresh]);
  useEffect(() => () => { pendingRead.current = null; }, [refresh]);
  useEffect(() => {
    const expiry = status?.debug.expiresAt;
    if (expiry == null) return;
    const delay = expiry - Date.now() + 50;
    // Regular status refreshes pick up longer timers as their deadline approaches.
    if (delay < 0 || delay > 2_147_483_647) return;
    const timer = setTimeout(refresh, delay);
    return () => clearTimeout(timer);
  }, [status, refresh]);

  async function save({ debug, retention }: LogChanges) {
    if (saving.current) return false;
    pendingRead.current = null;
    saving.current = true;
    setBusy(true);
    try {
      // The limits go first: if they're refused, debug logging hasn't changed either.
      if (retention) setStatus(await api.setManagerLogRetention(retention));
      if (debug) setStatus(await api.setManagerDebug(debug));
      setError('');
      toastSuccess(t('manager_logs_panel.settings_saved'));
      return true;
    } catch (e) {
      toastError((e as Error).message);
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      {error && <Banner kind="error" actions={<Button onClick={() => void refresh()}>{t('manager_logs_panel.retry')}</Button>}>{error}</Banner>}
      {status?.error && <Banner kind="error">{status.error}</Banner>}
      {status ? (
        <LogSettings status={status} busy={busy} save={save} />
      ) : !error && <Loading panel />}
      <LogViewer refresh={refresh} />
      {status && <Panel title={t('manager_logs_panel.saved_archives')}>
        {status.archives.length === 0 ? <p className="small muted">{t('manager_logs_panel.no_saved_archives')}</p> : (
          <ul className="history-list">
            {status.archives.map((file) => {
              const range = `${formatTime(file.start)} – ${formatTime(file.end)}`;
              return (
                <li key={file.name}>
                  <div>
                    <span>{range}</span> <span className="small muted">· {formatBytes(file.bytes)}</span>
                  </div>
                  <ButtonLink size="small" variant="ghost" href={base + '/download/' + encodeURIComponent(file.name)}
                    download={file.name} aria-label={t('manager_logs_panel.download_zip_for_range', { range })}>
                    {t('manager_logs_panel.download_zip')}
                  </ButtonLink>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>}
    </>
  );
}
