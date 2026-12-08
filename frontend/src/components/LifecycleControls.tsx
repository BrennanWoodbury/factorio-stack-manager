import { useState } from 'react';
import { minutes, useAdvanced } from '../useAdvanced';
import { api } from '../api';
import { run } from '../ui';
import { refreshRestarts } from '../useRestarts';
import { Button } from './Button';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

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
  /** Offer a restart with the countdown warning in chat. */
  countdown?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const countdown_ = minutes(useAdvanced().restartCountdownMinutes);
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
          <Button
            className={`tint-blue ${cls}`}
            disabled={busy}
            onClick={(e) => act(e, () => api.restart(id), t('lifecycle_controls.restarted'))}
          >
            {t('lifecycle_controls.restart')}
          </Button>
          {countdown && (
            <Button
              className={`tint-blue ${cls}`}
              disabled={busy}
              title={t('lifecycle_controls.warns_players_in_chat_and_restarts', { countdown_ })}
              onClick={(e) => act(e, async () => {
                await api.startRestartCountdown(id);
                await refreshRestarts();
              }, t('lifecycle_controls.countdown_started', { time: countdown_ }))}
            ><Trans i18nKey="lifecycle_controls.restart_in_2" values={{ countdown_ }} /></Button>
          )}
          <Button
            className={`tint-red ${cls}`}
            disabled={busy}
            onClick={(e) => act(e, () => api.stop(id), t('lifecycle_controls.stopped'))}
          >
            {t('lifecycle_controls.stop')}
          </Button>
        </>
      ) : (
        <Button
          className={`tint-green ${cls}`}
          disabled={busy}
          onClick={(e) => act(e, () => api.start(id), t('lifecycle_controls.started'))}
        >
          {t('lifecycle_controls.start')}
        </Button>
      )}
      {busy && (
        <div className="lifecycle-overlay">
          <span className="spinner" />
        </div>
      )}
    </div>
  );
}
