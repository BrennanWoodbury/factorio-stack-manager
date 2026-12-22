import { useSystemStatus } from '../useSystemStatus';
import type { SystemStatus } from '../types';
import { formatTime } from '../format';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

/**
 * Docker's state and the public IP, as small chips in the top bar. Docker shows red with
 * the error on hover when FSM can't reach it; the IP shows only when FSM knows it.
 */
export function SystemChips({ system }: { system: SystemStatus | null }) {
  if (!system) return null;
  const { docker, ddns } = system;
  const ipProblem = ddns?.lastError;
  return (
    <div className="system-chips">
      <span
        className={`header-count ${docker.ok ? 'is-running' : 'is-crashed'}`}
        title={docker.ok ? t('system_chips.docker_is_reachable') : t('system_chips.docker_is_down_value1', { value1: docker.error ?? 'FSM cannot reach it' })}
      >
        <span className="dot" /> {docker.ok ? t('system_chips.docker') : t('system_chips.docker_down')}
      </span>
      {ddns?.lastIp && (
        <span
          className={`header-count mono ${ipProblem ? 'is-crashed' : ''}`}
          title={ipProblem
            ? t('system_chips.public_ip_check_failed_ipproblem', { ipProblem })
            : ddns.lastCheck ? t('system_chips.public_ip_checked', { time: formatTime(ddns.lastCheck) }) : t('system_chips.public_ip')}
        >
          {ddns.lastIp}
        </span>
      )}
    </div>
  );
}

/** A test build is named by its channel and full commit, such as scratch-<40 letters>: the first 7 are enough to read. */
function shortVersion(version: string): string {
  return version.replace(/^(.+-[0-9a-f]{7})[0-9a-f]{33}$/, '$1');
}

/** The running FSM version, a link when a newer one is out, and the image tag its container uses. For FSM Settings. */
export function FsmVersion() {
  const system = useSystemStatus();
  if (!system?.version) return null;
  const { version, imageTag, update } = system;
  const short = shortVersion(version);
  return (
    <span className="small muted">
      {t('system_chips.factorio_stack_manager_version')} {version === 'dev'
        ? t('system_chips.development_build')
        : <span className="mono" title={short === version ? undefined : version}>{short}</span>}
      {update?.updateAvailable && update.url && (
        <>
          {' · '}
          <a href={update.url} target="_blank" rel="noreferrer" className="text-warn"><Trans i18nKey="system_chips.v_is_available" values={{ latestVersion: update.latestVersion }} /></a>
        </>
      )}
      {imageTag && <>{' · '}{t('system_chips.image_tag')} <span className="mono">{imageTag}</span></>}
    </span>
  );
}
