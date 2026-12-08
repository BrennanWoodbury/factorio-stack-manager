import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { DebugDurationUnit, ManagerDebugChange, ManagerLogRetention, ManagerLogStatus } from '../types';
import { Collapsible } from './Collapsible';
import { formatBytes, formatTime } from '../format';
import { Button, ButtonLink } from './Button';
import { usePoll } from '../usePoll';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

const base = '/api/system/manager-logs';

const size = formatBytes;

function whole(value: string, min: number) {
  return value !== '' && Number.isSafeInteger(Number(value)) && Number(value) >= min;
}

function DebugControl({ debug, busy, save }: {
  debug: ManagerLogStatus['debug']; busy: boolean; save: (change: ManagerDebugChange) => Promise<boolean>;
}) {
  const [editingTimer, setEditingTimer] = useState(false);
  const [duration, setDuration] = useState('15');
  const [unit, setUnit] = useState<DebugDurationUnit>('minutes');
  const timed = editingTimer || debug.mode === 'timed';

  async function apply(change: ManagerDebugChange) {
    if (await save(change)) setEditingTimer(false);
  }

  return (
    <>
      <div className="row manager-log-fields">
        <label>{t('manager_logs_panel.debug_logging')}
          <select value={timed ? 'timed' : debug.mode} disabled={busy} onChange={(e) => {
            if (e.target.value === 'timed') setEditingTimer(true);
            else void apply({ mode: e.target.value as 'off' | 'on' });
          }}>
            <option value="off">{t('manager_logs_panel.off')}</option><option value="on">{t('manager_logs_panel.on')}</option><option value="timed">{t('manager_logs_panel.on_for')}</option>
          </select>
        </label>
        {timed && <>
          <label>{t('manager_logs_panel.duration')}
            <input type="number" min="1" step="1" value={duration} disabled={busy} onChange={(e) => setDuration(e.target.value)} />
          </label>
          <label>{t('manager_logs_panel.unit')}
            <select value={unit} disabled={busy} onChange={(e) => setUnit(e.target.value as DebugDurationUnit)}>
              <option value="minutes">{t('manager_logs_panel.minutes')}</option><option value="hours">{t('manager_logs_panel.hours')}</option><option value="days">{t('manager_logs_panel.days')}</option>
            </select>
          </label>
          <Button disabled={busy || !whole(duration, 1)} onClick={() => void apply({ mode: 'timed', duration: Number(duration), unit })}>
            {t('manager_logs_panel.apply_timer')}
          </Button>
        </>}
      </div>
      <p className="small muted" role="status">
        {debug.expiresAt !== null
          ? <>{t('manager_logs_panel.debug_is_on_until')} <time dateTime={new Date(debug.expiresAt).toISOString()}>{formatTime(debug.expiresAt)}</time>.</>
          : debug.mode === 'on' ? t('manager_logs_panel.debug_is_on_until_you_turn') : t('manager_logs_panel.debug_is_off_info_warning_and')}
      </p>
    </>
  );
}

const retentionFields = [
  { key: 'days', get label() { return t('manager_logs_panel.rotate_after_days'); }, min: 1 },
  { key: 'maxMB', get label() { return t('manager_logs_panel.maximum_active_file_size_mb'); }, min: 1 },
  { key: 'archives', get label() { return t('manager_logs_panel.saved_zip_archives'); }, min: 0 },
] as const;

function RetentionForm({ retention, archiveCount, busy, save }: {
  retention: ManagerLogRetention; archiveCount: number; busy: boolean; save: (value: ManagerLogRetention) => void;
}) {
  const [draft, setDraft] = useState({
    days: String(retention.days), maxMB: String(retention.maxMB), archives: String(retention.archives),
  });
  const valid = retentionFields.every(({ key, min }) => whole(draft[key], min));
  const days = Number(draft.days), maxMB = Number(draft.maxMB), archives = Number(draft.archives);
  const remove = archiveCount - archives;
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (valid) save({ days, maxMB, archives }); }}>
      <div className="row manager-log-fields">
        {retentionFields.map(({ key, label, min }) => (
          <label key={key}>{label}
            <input type="number" min={min} step="1" required value={draft[key]} disabled={busy}
              onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
          </label>
        ))}
      </div>
      {whole(draft.maxMB, 1) && whole(draft.archives, 0) && (
        <p className="small muted"><Trans i18nKey="manager_logs_panel.estimated_space_before_compression_for_the" values={{ value: size(maxMB * 1_000_000 * (1 + archives)) }} /></p>
      )}
      {whole(draft.maxMB, 1) && maxMB > 100 && (
        <p className="small log-warn"><Trans i18nKey="manager_logs_panel.the_active_log_can_grow_to_2" values={{ value: size(maxMB * 1_000_000) }} /></p>
      )}
      {whole(draft.archives, 0) && archives === 0 && <p className="small muted">{t('manager_logs_panel.only_the_active_file_will_be')}</p>}
      {whole(draft.archives, 0) && remove > 0 && (
        <p className="small log-warn"><Trans i18nKey="manager_logs_panel.saving_will_remove_existing_archive" values={{ remove, value: remove === 1 ? '' : 's' }} /></p>
      )}
      <Button variant="primary" disabled={busy || !valid}>{t('manager_logs_panel.save')}</Button>
    </form>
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
    <section className="panel">
      <div className="spread manager-log-toolbar">
        <div className="row manager-log-actions">
          <h2>{t('manager_logs_panel.active_log')}</h2>
          <span className={`log-dot ${live ? 'on' : ''}`} />
          <span className="small muted">{live ? t('manager_logs_panel.live') : t('manager_logs_panel.connecting')}</span>
        </div>
        <div className="row manager-log-actions">
          <label><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> {t('manager_logs_panel.follow')}</label>
          <Button variant="ghost" size="small" onClick={() => setLines([])}>{t('manager_logs_panel.clear')}</Button>
          <a href={base + '/active'} target="_blank" rel="noopener noreferrer">{t('manager_logs_panel.view_full_log')}</a>
          <ButtonLink size="small" variant="ghost" href={base + '/download/active'} download>{t('manager_logs_panel.download_active_log')}</ButtonLink>
        </div>
      </div>
      <div className="console manager-log-output" ref={box} tabIndex={0} role="region" aria-label={t('manager_logs_panel.active_log_output')}>
        {lines.length ? lines.map((line, index) => <div key={index} className={severityClass(line)}>{line}</div>) : <span className="muted">{t('manager_logs_panel.waiting_for_output')}</span>}
      </div>
    </section>
  );
}

export function ManagerLogsPanel() {
  const [status, setStatus] = useState<ManagerLogStatus | null>(null);
  const [error, setError] = useState('');
  const [saveMessage, setSaveMessage] = useState('');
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

  async function save(change: () => Promise<ManagerLogStatus>, message: string) {
    if (saving.current) return false;
    pendingRead.current = null;
    saving.current = true;
    setBusy(true);
    setSaveMessage('');
    try {
      setStatus(await change());
      setError('');
      setSaveMessage(message);
      return true;
    } catch (e) {
      setSaveMessage((e as Error).message);
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <section className="panel">
        <h2>{t('manager_logs_panel.manager_logs')}</h2>
        {error && <p role="alert">{error} <Button onClick={() => void refresh()}>{t('manager_logs_panel.retry')}</Button></p>}
        {!status && !error && <p>{t('manager_logs_panel.loading')}</p>}
        {status && <>
          {status.error && <p className="log-err" role="alert">{status.error}</p>}
          <DebugControl debug={status.debug} busy={busy} save={(change) => save(() => api.setManagerDebug(change), t('manager_logs_panel.debug_saved'))} />
          <Collapsible title={t('manager_logs_panel.advanced_logging')}>
            <RetentionForm key={JSON.stringify(status.retention)} retention={status.retention} archiveCount={status.archives.length}
              busy={busy} save={(value) => void save(() => api.setManagerLogRetention(value), t('manager_logs_panel.limits_saved'))} />
          </Collapsible>
          {saveMessage && <p role="status">{saveMessage}</p>}
        </>}
      </section>
      <LogViewer refresh={refresh} />
      {status && <section className="panel">
        <h2>{t('manager_logs_panel.saved_archives')}</h2>
        {status.archives.length === 0 ? <p className="small muted">{t('manager_logs_panel.no_saved_archives')}</p> : (
          <ul className="history-list">
            {status.archives.map((file) => {
              const range = `${formatTime(file.start)} – ${formatTime(file.end)}`;
              return (
                <li key={file.name}>
                  <div>
                    <span>{range}</span> <span className="small muted">· {size(file.bytes)}</span>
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
      </section>}
    </>
  );
}
