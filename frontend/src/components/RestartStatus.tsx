import { useEffect, useState } from 'react';
import { minutes, useAdvanced } from '../useAdvanced';
import { api } from '../api';
import type { PendingRestart, RestartEvent } from '../types';
import { run, toastError } from '../ui';
import { refreshRestarts, useRestarts } from '../useRestarts';
import { ConfirmDialog } from './ConfirmDialog';

function Countdown({ at }: { at: string }) {
  const left = () => Math.max(0, Math.ceil((new Date(at).getTime() - Date.now()) / 1000));
  const [seconds, setSeconds] = useState(left);
  useEffect(() => {
    setSeconds(left());
    const timer = setInterval(() => setSeconds(left()), 1000);
    return () => clearInterval(timer);
  }, [at]); // eslint-disable-line react-hooks/exhaustive-deps
  return <>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</>;
}

function heading(p: PendingRestart) {
  if (p.state === 'counting' && p.at) return <>Restarts in <Countdown at={p.at} /></>;
  if (p.state === 'failed') return 'Restart failed';
  if (p.state === 'restarting') return 'Restarting…';
  if (p.state === 'canceled') return 'Restart pending (automatic restart canceled)';
  return 'Restart pending';
}

/** Why a server needs a restart, and what to do about it. Nothing when it doesn't. */
export function RestartStatus({ id, onChanged }: { id: string; onChanged?: () => void }) {
  const p = useRestarts()[id];
  const [busy, setBusy] = useState(false);
  const delay = useAdvanced().restartDelayMinutes;
  if (!p) return null;
  const act = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    await run(work, done);
    await refreshRestarts().catch(() => {});
    onChanged?.();
    setBusy(false);
  };
  const off = busy || p.state === 'restarting';
  return (
    <div className={`restart-status is-${p.state}`} role="status" onClick={(e) => e.stopPropagation()}>
      <div>
        <strong>{heading(p)}</strong>
        <div className="small restart-reason" title={p.error ?? p.reasons.join('\n')}>{p.error ?? p.reasons.join('\n')}</div>
      </div>
      <div className="row">
        <button className="small" disabled={off} onClick={() => void act(() => api.restartNow(id), 'Restarted')}>
          {p.state === 'failed' ? 'Try again' : 'Restart now'}
        </button>
        {p.state === 'counting' && (
          <>
            <button className="small" disabled={off} onClick={() => void act(() => api.delayRestart(id), `Delayed by ${minutes(delay)}`)}>
              Delay {delay} min
            </button>
            <button className="ghost small" disabled={off} onClick={() => void act(() => api.cancelRestart(id), 'Automatic restart canceled')}>
              Cancel
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** Shown when something is waiting to restart. */
export function RestartAllButton() {
  const pending = Object.values(useRestarts()).filter((p) => p.state !== 'restarting');
  const [asking, setAsking] = useState(false);
  if (pending.length === 0) return null;
  return (
    <>
      <button onClick={() => setAsking(true)}>Restart all pending ({pending.length})</button>
      {asking && (
        <ConfirmDialog
          title={`Restart ${pending.length} server${pending.length === 1 ? '' : 's'}?`}
          body="They restart one after another, right away. Players are disconnected."
          confirmLabel="Restart all"
          danger={false}
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false);
            void run(() => api.restartAllPending(), 'Restarting').then(() => refreshRestarts().catch(() => {}));
          }}
        />
      )}
    </>
  );
}

/** What was restarted and why, newest first. */
export function RestartHistory({ id }: { id: string }) {
  const [events, setEvents] = useState<RestartEvent[]>([]);
  const state = useRestarts()[id]?.state;
  useEffect(() => {
    let stopped = false;
    api.restarts({ server: id }).then((r) => !stopped && setEvents(r.events), (err: Error) => !stopped && toastError(err.message));
    return () => {
      stopped = true;
    };
  }, [id, state]);
  if (events.length === 0) return null;
  return (
    <div className="panel">
      <h2>Restarts</h2>
      {events.map((e) => (
        <div key={e.id} className="restart-event">
          <div className="small muted">{new Date(e.at).toLocaleString()}</div>
          <div className={e.kind === 'failed' ? 'mod-failed' : undefined}>{e.message}</div>
        </div>
      ))}
    </div>
  );
}
