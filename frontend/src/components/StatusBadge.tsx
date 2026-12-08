import { t } from '../i18n';
/**
 * `crashed` is its own state on purpose: a server whose mods won't load exits and
 * Docker restarts it forever, which used to render as plain "Stopped" — the one
 * badge that suggests nothing is wrong.
 */
export function StatusBadge({ status }: { status: string }) {
  if (status === 'crashed') {
    return (
      <span className="badge crashed" title={t('status_badge.the_container_keeps_exiting_and_restarting')}>
        <span className="dot" />
        {t('status_badge.crash_looping')}
      </span>
    );
  }
  const running = status === 'running';
  return (
    <span className={`badge ${running ? 'running' : 'stopped'}`}>
      <span className="dot" />
      {running ? t('status_badge.running') : t('status_badge.stopped')}
    </span>
  );
}
