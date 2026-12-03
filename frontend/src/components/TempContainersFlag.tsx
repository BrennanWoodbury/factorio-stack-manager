import { useCallback, useEffect, useState } from 'react';
import Flag from '@mui/icons-material/Flag';
import { api } from '../api';
import type { TempContainer } from '../types';
import { run } from '../ui';
import { ConfirmDialog } from './ConfirmDialog';

const minutes = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} sec` : `${Math.round(s / 60)} min`;
};

/** Shown only while short-lived containers are running; opens a list to stop them. */
export function TempContainersFlag() {
  const [items, setItems] = useState<TempContainer[]>([]);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<TempContainer | null>(null);

  const load = useCallback(async () => {
    try {
      setItems((await api.tempContainers()).containers);
    } catch {
      /* the next check will tell */
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), open ? 1500 : 4000);
    return () => clearInterval(timer);
  }, [load, open]);

  const stop = (c: TempContainer) => void run(() => api.stopTempContainer(c.id), 'Stopped').then(load);

  if (items.length === 0 && !open) return null;
  return (
    <>
      <button className="ghost temp-flag" title="Temporary containers" onClick={() => setOpen(true)}>
        <Flag fontSize="inherit" /> {items.length} running
      </button>
      {open && (
        <div className="temp-backdrop" onClick={() => setOpen(false)}>
          <div className="panel temp-panel" role="dialog" aria-label="Temporary containers" onClick={(e) => e.stopPropagation()}>
            <div className="spread" style={{ marginBottom: 12 }}>
              <h3 style={{ margin: 0 }}>Temporary containers</h3>
              <div className="row">
                <button
                  className="small"
                  disabled={!items.some((c) => c.idle)}
                  onClick={() => void run(() => api.stopIdleTempContainers(), 'Stopped idle containers').then(load)}
                >
                  Stop all idle
                </button>
                <button className="ghost small" onClick={() => setOpen(false)}>Close</button>
              </div>
            </div>
            <div className="small muted" style={{ marginBottom: 10 }}>
              Short-lived helpers for previews, tests and new saves. Your game servers are never listed here.
            </div>
            {items.length === 0 && <div className="muted">Nothing is running.</div>}
            {items.map((c) => (
              <div key={c.id} className="mod-row" style={{ marginTop: 8 }}>
                <div>
                  <strong>{c.what}</strong>
                  <div className="small muted">{c.why}</div>
                  <div className="small muted">
                    Running for {minutes(Date.now() - Date.parse(c.startedAt))}
                    {c.stopsAt && ` · stops by itself in ${minutes(Date.parse(c.stopsAt) - Date.now())}`}
                  </div>
                </div>
                <button className="danger small" aria-label={`Stop ${c.what}`} onClick={() => (c.idle ? stop(c) : setAsking(c))}>
                  Stop
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
      {asking && (
        <ConfirmDialog
          title={`Stop "${asking.what}"?`}
          body={`It is still working. ${asking.loses ?? 'Whatever is waiting for it will have to try again.'}`}
          confirmLabel="Stop it"
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            stop(asking);
            setAsking(null);
          }}
        />
      )}
    </>
  );
}
