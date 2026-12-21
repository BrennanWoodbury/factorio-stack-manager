import { useEffect, useState } from 'react';
import { minutes, useAdvanced } from '../useAdvanced';
import { api } from '../api';
import type { PendingRestart } from '../types';
import { run } from '../ui';
import { refreshRestarts, useRestarts } from '../useRestarts';
import { ConfirmDialog } from './ConfirmDialog';
import { Button } from './Button';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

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
  if (p.state === 'counting' && p.at) return <>{t('restart_status.restarts_in')} <Countdown at={p.at} /></>;
  if (p.state === 'failed') return t('restart_status.restart_failed');
  if (p.state === 'restarting') return t('restart_status.restarting_2');
  if (p.state === 'canceled') return t('restart_status.restart_pending_automatic_restart_canceled');
  return t('restart_status.restart_pending');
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
        <Button size="small" disabled={off} onClick={() => void act(() => api.restartNow(id), t('restart_status.restarted'))}>
          {p.state === 'failed' ? t('restart_status.try_again') : t('restart_status.restart_now')}
        </Button>
        {p.state === 'counting' && (
          <>
            <Button size="small" disabled={off} onClick={() => void act(() => api.delayRestart(id), t('restart_status.delayed', { time: minutes(delay) }))}><Trans i18nKey="restart_status.delay_min" values={{ delay }} /></Button>
            <Button variant="ghost" size="small" disabled={off} onClick={() => void act(() => api.cancelRestart(id), t('restart_status.canceled'))}>
              {t('restart_status.cancel')}
            </Button>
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
      <Button onClick={() => setAsking(true)}><Trans i18nKey="restart_status.restart_all_pending_2" values={{ length: pending.length }} /></Button>
      {asking && (
        <ConfirmDialog
          title={t('restart_status.restart_servers', { count: pending.length })}
          body={t('restart_status.they_restart_one_after_another_right')}
          confirmLabel={t('restart_status.restart_all')}
          danger={false}
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false);
            void run(() => api.restartAllPending(), t('restart_status.restarting')).then(() => refreshRestarts().catch(() => {}));
          }}
        />
      )}
    </>
  );
}
