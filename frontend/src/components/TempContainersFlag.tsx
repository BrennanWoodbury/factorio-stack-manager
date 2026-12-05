import { useCallback, useEffect, useState } from 'react';
import Flag from '@mui/icons-material/Flag';
import { api } from '../api';
import type { TempContainer } from '../types';
import { run } from '../ui';
import { ConfirmDialog } from './ConfirmDialog';
import { Modal } from './Modal';
import { Button } from './Button';
import { formatDuration } from '../format';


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
      <Button variant="ghost" className="temp-flag" title="Temporary containers" onClick={() => setOpen(true)} icon={<Flag fontSize="inherit" />}>
        {items.length} running
      </Button>
      {open && (
        <Modal
          title="Temporary containers"
          size="medium"
          onClose={() => setOpen(false)}
          headerActions={
            <>
              <Button
                size="small"
                disabled={!items.some((c) => c.idle)}
                onClick={() => void run(() => api.stopIdleTempContainers(), 'Stopped idle containers').then(load)}
              >
                Stop all idle
              </Button>
              <Button variant="ghost" size="small" onClick={() => setOpen(false)}>Close</Button>
            </>
          }
        >
            <div className="small muted mb-12">
              Short-lived helpers for previews, tests and new saves. Your game servers are never listed here.
            </div>
            {items.length === 0 && <div className="muted">Nothing is running.</div>}
            {items.map((c) => (
              <div key={c.id} className="mod-row mt-8">
                <div>
                  <strong>{c.what}</strong>
                  <div className="small muted">{c.why}</div>
                  <div className="small muted">
                    Running for {formatDuration(Date.now() - Date.parse(c.startedAt))}
                    {c.stopsAt && ` · stops by itself in ${formatDuration(Date.parse(c.stopsAt) - Date.now())}`}
                  </div>
                </div>
                <Button variant="danger" size="small" aria-label={`Stop ${c.what}`} onClick={() => (c.idle ? stop(c) : setAsking(c))}>
                  Stop
                </Button>
              </div>
            ))}
        </Modal>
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
