import { useSystemStatus } from '../useSystemStatus';
import { formatTime } from '../format';

/**
 * Docker's state and the public IP, as small chips in the top bar. Docker shows red with
 * the error on hover when FSM can't reach it; the IP shows only when FSM knows it.
 */
export function SystemChips() {
  const system = useSystemStatus();
  if (!system) return null;
  const { docker, ddns } = system;
  const ipProblem = ddns?.lastError;
  return (
    <div className="system-chips">
      <span
        className={`header-count ${docker.ok ? 'is-running' : 'is-crashed'}`}
        title={docker.ok ? 'Docker is reachable' : `Docker is down: ${docker.error ?? 'FSM cannot reach it'}`}
      >
        <span className="dot" /> {docker.ok ? 'Docker' : 'Docker down'}
      </span>
      {ddns?.lastIp && (
        <span
          className={`header-count mono ${ipProblem ? 'is-crashed' : ''}`}
          title={ipProblem
            ? `Public IP check failed: ${ipProblem}`
            : `Public IP${ddns.lastCheck ? `, checked ${formatTime(ddns.lastCheck)}` : ''}`}
        >
          {ddns.lastIp}
        </span>
      )}
    </div>
  );
}

/** The running FSM version, and a link when a newer one is out. For FSM Settings. */
export function FsmVersion() {
  const system = useSystemStatus();
  if (!system?.version) return null;
  const update = system.update;
  return (
    <span className="small muted">
      Factorio Stack Manager version: <span className="mono">{system.version}</span>
      {update?.updateAvailable && update.url && (
        <>
          {' · '}
          <a href={update.url} target="_blank" rel="noreferrer" className="text-warn">
            v{update.latestVersion} is available
          </a>
        </>
      )}
    </span>
  );
}
