import { useState } from 'react';
import { api } from '../api';
import { run } from '../ui';
import { refreshRestarts } from '../useRestarts';

/**
 * Start / Stop / Restart controls for a server, shown depending on its running
 * state. While an action is in flight the buttons are disabled and a spinner is
 * overlaid on top of them. Safe to place inside a clickable card — button clicks
 * stop propagation.
 */
export function LifecycleControls({
  id,
  running,
  onChanged,
  small,
  countdown = false,
}: {
  id: string;
  running: boolean;
  onChanged?: () => void | Promise<void>;
  small?: boolean;
  /** Offer a restart with the 5-minute warning in chat. */
  countdown?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const act = async (e: React.MouseEvent, fn: () => Promise<unknown>, okMsg: string) => {
    e.stopPropagation();
    setBusy(true);
    await run(fn, okMsg);
    await onChanged?.();
    setBusy(false);
  };

  const cls = small ? 'small' : '';

  return (
    <div className={`lifecycle ${busy ? 'busy' : ''}`} onClick={(e) => e.stopPropagation()}>
      {running ? (
        <>
          <button
            className={`tint-blue ${cls}`}
            disabled={busy}
            onClick={(e) => act(e, () => api.restart(id), 'Restarted')}
          >
            Restart
          </button>
          {countdown && (
            <button
              className={`tint-blue ${cls}`}
              disabled={busy}
              title="Warns players in chat and restarts in 5 minutes, like an automatic restart"
              onClick={(e) => act(e, async () => {
                await api.startRestartCountdown(id);
                await refreshRestarts();
              }, 'Restart in 5 minutes started')}
            >
              Restart in 5 minutes
            </button>
          )}
          <button
            className={`tint-red ${cls}`}
            disabled={busy}
            onClick={(e) => act(e, () => api.stop(id), 'Stopped')}
          >
            Stop
          </button>
        </>
      ) : (
        <button
          className={`tint-green ${cls}`}
          disabled={busy}
          onClick={(e) => act(e, () => api.start(id), 'Started')}
        >
          Start
        </button>
      )}
      {busy && (
        <div className="lifecycle-overlay">
          <span className="spinner" />
        </div>
      )}
    </div>
  );
}
