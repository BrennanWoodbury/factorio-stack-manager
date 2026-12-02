import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { DebugDurationUnit, ManagerDebugChange, ManagerLogRetention, ManagerLogStatus } from '../types';
import { Collapsible } from './Collapsible';

const base = '/api/system/manager-logs';

function size(bytes: number) {
  const units = ['B', 'kB', 'MB', 'GB', 'TB', 'PB', 'EB'];
  let index = 0;
  while (bytes >= 1000 && index < units.length - 1) {
    bytes /= 1000;
    index++;
  }
  return `${bytes.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${units[index]}`;
}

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
        <label>Debug logging
          <select value={timed ? 'timed' : debug.mode} disabled={busy} onChange={(e) => {
            if (e.target.value === 'timed') setEditingTimer(true);
            else void apply({ mode: e.target.value as 'off' | 'on' });
          }}>
            <option value="off">Off</option><option value="on">On</option><option value="timed">On for…</option>
          </select>
        </label>
        {timed && <>
          <label>Duration
            <input type="number" min="1" step="1" value={duration} disabled={busy} onChange={(e) => setDuration(e.target.value)} />
          </label>
          <label>Unit
            <select value={unit} disabled={busy} onChange={(e) => setUnit(e.target.value as DebugDurationUnit)}>
              <option value="minutes">Minutes</option><option value="hours">Hours</option><option value="days">Days</option>
            </select>
          </label>
          <button disabled={busy || !whole(duration, 1)} onClick={() => void apply({ mode: 'timed', duration: Number(duration), unit })}>
            Apply timer
          </button>
        </>}
      </div>
      <p className="small muted" role="status">
        {debug.expiresAt !== null
          ? <>Debug is on until <time dateTime={new Date(debug.expiresAt).toISOString()}>{new Date(debug.expiresAt).toLocaleString()}</time>.</>
          : debug.mode === 'on' ? 'Debug is on until you turn it off.' : 'Debug is off. Info, warning and error messages are recorded.'}
      </p>
    </>
  );
}

const retentionFields = [
  { key: 'days', label: 'Rotate after (days)', min: 1 },
  { key: 'maxMB', label: 'Maximum active file size (MB)', min: 1 },
  { key: 'archives', label: 'Saved ZIP archives', min: 0 },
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
        <p className="small muted">Estimated space before compression: {size(maxMB * 1_000_000 * (1 + archives))} for the active file and retained archives.</p>
      )}
      {whole(draft.maxMB, 1) && maxMB > 100 && (
        <p className="small log-warn">The active log can grow to {size(maxMB * 1_000_000)} before size-based rotation. Compression may temporarily need additional disk space.</p>
      )}
      {whole(draft.archives, 0) && archives === 0 && <p className="small muted">Only the active file will be retained.</p>}
      {whole(draft.archives, 0) && remove > 0 && (
        <p className="small log-warn">Saving will remove {remove} existing archive{remove === 1 ? '' : 's'}.</p>
      )}
      <button className="primary" disabled={busy || !valid}>Save</button>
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
          <h2>Active log</h2>
          <span className={`log-dot ${live ? 'on' : ''}`} />
          <span className="small muted">{live ? 'Live' : 'Connecting…'}</span>
        </div>
        <div className="row manager-log-actions">
          <label><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Follow</label>
          <button className="small ghost" onClick={() => setLines([])}>Clear</button>
          <a href={base + '/active'} target="_blank" rel="noopener noreferrer">View full log</a>
          <a href={base + '/download/active'} download>Download active log</a>
        </div>
      </div>
      <div className="console manager-log-output" ref={box} tabIndex={0} role="region" aria-label="Active log output">
        {lines.length ? lines.map((line, index) => <div key={index} className={severityClass(line)}>{line}</div>) : <span className="muted">Waiting for output…</span>}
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
  useEffect(() => {
    void refresh();
    const visibleRefresh = () => { if (!document.hidden) void refresh(); };
    const timer = setInterval(visibleRefresh, 30_000);
    document.addEventListener('visibilitychange', visibleRefresh);
    window.addEventListener('focus', visibleRefresh);
    return () => {
      pendingRead.current = null;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visibleRefresh);
      window.removeEventListener('focus', visibleRefresh);
    };
  }, [refresh]);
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
        <h2>Manager logs</h2>
        {error && <p role="alert">{error} <button onClick={() => void refresh()}>Retry</button></p>}
        {!status && !error && <p>Loading…</p>}
        {status && <>
          {status.error && <p className="log-err" role="alert">{status.error}</p>}
          <DebugControl debug={status.debug} busy={busy} save={(change) => save(() => api.setManagerDebug(change), 'Debug setting saved.')} />
          <Collapsible title="Advanced logging">
            <RetentionForm key={JSON.stringify(status.retention)} retention={status.retention} archiveCount={status.archives.length}
              busy={busy} save={(value) => void save(() => api.setManagerLogRetention(value), 'Logging limits saved.')} />
          </Collapsible>
          {saveMessage && <p role="status">{saveMessage}</p>}
        </>}
      </section>
      <LogViewer refresh={refresh} />
      {status && <section className="panel">
        <h2>Saved archives</h2>
        {status.archives.length === 0 ? <p className="small muted">No saved archives.</p> : (
          <ul className="history-list">
            {status.archives.map((file) => {
              const range = `${new Date(file.start).toLocaleString()} – ${new Date(file.end).toLocaleString()}`;
              return (
                <li key={file.name}>
                  <div>
                    <span>{range}</span> <span className="small muted">· {size(file.bytes)}</span>
                  </div>
                  <a href={base + '/download/' + encodeURIComponent(file.name)}
                    download={file.name} aria-label={`Download ZIP for ${range}`}>
                    Download ZIP
                  </a>
                </li>
              );
            })}
          </ul>
        )}
      </section>}
    </>
  );
}
