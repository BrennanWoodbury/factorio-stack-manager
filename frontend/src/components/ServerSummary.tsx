import Group from '@mui/icons-material/Group';
import Public from '@mui/icons-material/Public';
import { useNavigate } from 'react-router-dom';
import type { KeyboardEvent } from 'react';
import type { Server, ServerStatus, SystemStatus } from '../types';
import { formatBytes, formatTime, playTime, uptime } from '../format';
import { serverAddress } from '../serverAddress';
import { forwarding } from '../portForwarding';
import { useRestarts } from '../useRestarts';
import { ServerAccessIcons } from './ServerAccessIcons';
import { StatusBadge } from './StatusBadge';
import { Button } from './Button';
import { LifecycleControls } from './LifecycleControls';
import { WorldWarning } from './WorldWarning';
import { RestartStatus } from './RestartStatus';
import { ServerFolder } from './ServerFolder';
import { CopyValue } from './CopyValue';
import { ServerTemplateName } from './ServerTemplateName';
import { FollowTemplate } from './ApplyModpack';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

/**
 * A server at a glance: its name, state, players, address, times, warnings and Start/Stop.
 * The dashboard's card and the top of a server's page are both this, so they show the same
 * things in the same places. On the dashboard (`onOpen`) it opens the server and a stopped
 * one shrinks to a line; on its page (`page`) it also names its template and who is online.
 */
export function ServerSummary({ server: s, status: st, system, page = false, inTemplate = false, onOpen, onPlayers, onChanged }: {
  server: Server;
  status: ServerStatus | null | undefined;
  /** FSM's own status, for the address players connect to. Until it loads, only the port shows. */
  system: SystemStatus | null;
  /** The top of the server's own page, rather than a dashboard card. */
  page?: boolean;
  /** On the dashboard, under its template's heading, which already says the Factorio version. */
  inTemplate?: boolean;
  onOpen?: (id: string) => void;
  /** Open its Players tab, from the player count. */
  onPlayers?: () => void;
  onChanged: () => void;
}) {
  const navigate = useNavigate();
  const restart = useRestarts()[s.id]?.state;
  const status = st?.status ?? s.status;
  const running = st?.running ?? s.status === 'running';
  const { dnsName, ipPort } = serverAddress(s, system);
  const forwardingHint = system ? t('port_forwarding.hint', { ports: forwarding(system, window.location.hostname).ports }) : '';
  const open = onOpen && (() => onOpen(s.id));
  // On the dashboard the whole card is a link to the server, so the keyboard can reach and open it.
  // Enter on a button inside (Start, Copy) does its own thing, not this.
  const openProps = open
    ? {
        onClick: open,
        role: 'link',
        tabIndex: 0,
        'aria-label': s.name,
        onKeyDown: (e: KeyboardEvent) => {
          if (e.key === 'Enter' && e.target === e.currentTarget) open();
        },
      }
    : {};

  // Who is online; it opens the Players tab. A stopped server has no count.
  const online = running && st?.players ? `${st.players.count}${s.maxPlayers > 0 ? ` / ${s.maxPlayers}` : ''}` : null;
  const playerCount = online && (
    <Button variant="ghost" size="small" icon={<Group fontSize="inherit" aria-hidden />} title={t('server_summary.players_online')} aria-label={`${t('server_summary.players_online')}: ${online}`}
      onClick={(e) => { e.stopPropagation(); onPlayers?.(); }}>
      {online}
    </Button>
  );

  const world = (
    <Button variant="ghost" size="small" icon={<Public fontSize="inherit" aria-hidden />} iconOnly aria-label={t('server_summary.world')} title={t('server_summary.world_hint')}
      onClick={(e) => { e.stopPropagation(); navigate(`/servers/${s.id}/world`, { state: { fromDashboard: !page } }); }} />
  );

  // On the dashboard a stopped server is one line: its name and Start. One that needs looking at keeps its card.
  if (!page && status === 'stopped' && !running && !s.worldWarning) {
    return (
      <div className="server-card server-row server-collapsed" {...openProps}>
        <span className="server-name"><strong title={s.name}>{s.name}</strong><ServerAccessIcons server={s} /></span>
        <span className="row items-center gap-12">
          {world}
          <StatusBadge status={status} />
          <LifecycleControls id={s.id} running={false} onChanged={onChanged} small />
        </span>
      </div>
    );
  }

  return (
    <div className={`server-card server-row${page ? ' server-summary-page' : ''}`} {...openProps}>
      <div className="spread">
        <span className="server-name">
          {page ? <h1 className="page-title m-0">{s.name}</h1> : <strong title={s.name}>{s.name}</strong>}
          <ServerAccessIcons server={s} />
        </span>
        <span className="row items-center gap-12">
          {world}
          {playerCount}
          <StatusBadge status={status} />
        </span>
      </div>
      <div className="spread" style={{ alignItems: 'flex-start' }}>
        <div className="small muted server-addresses">
          {dnsName && <CopyValue label={t('server_summary.subdomain')} value={dnsName} title={t('server_summary.subdomain_hint', { forwarding: forwardingHint })} />}
          {/* The address already ends with the port. */}
          {ipPort
            ? <CopyValue label={t('server_summary.address')} value={ipPort} title={t('server_summary.address_hint', { forwarding: forwardingHint })} />
            : <span><Trans i18nKey="server_summary.port_2" values={{ gamePort: s.gamePort }} components={{ c1: <span className="mono" /> }} /></span>}
          <ServerFolder folder={s.folder} short={!page} />
        </div>
        <div className="small muted server-times">
          {running && uptime(st?.startedAt) && <span title={t('server_summary.time_since_it_started')}><Trans i18nKey="server_summary.up_2" values={{ value: uptime(st?.startedAt) }} /></span>}
          {s.playTime && (
            <span title={t('server_summary.in_game_time_read_every_10', { value1: formatTime(s.playTime.at) })}><Trans i18nKey="server_summary.played_2" values={{ value: playTime(s.playTime.seconds) }} /></span>
          )}
          {s.diskBytes != null && (
            <span title={t('server_summary.space_this_servers_own_files_take')}><Trans i18nKey="server_summary.disk_2" values={{ value: formatBytes(s.diskBytes) }} /></span>
          )}
        </div>
      </div>
      {page && (
        <div className="small muted">
          <ServerTemplateName server={s} link />
          {!s.modpackMounted && s.appliedModpackId && s.templateName && (
            <>
              {' '}
              <FollowTemplate variant="ghost" serverId={s.id} templateId={s.appliedModpackId} templateName={s.templateName} onApplied={onChanged} />
            </>
          )}
        </div>
      )}
      {s.playing?.timeline && (
        <div className="small muted" title={t('server_summary.the_timeline_and_branch_on_the')}><Trans i18nKey="server_summary.timeline_2" values={{ timeline: s.playing.timeline, value: s.playing.branch ? ` · ${s.playing.branch}` : '' }} /></div>
      )}
      {/* A template's group already says which Factorio version it runs. */}
      {!inTemplate && <div className="small muted"><Trans i18nKey="server_summary.factorio_2" values={{ value: st?.factorioVersion ?? 'unavailable' }} /></div>}
      {page && running && st?.players && st.players.names.length > 0 && (
        <div className="small muted"><Trans i18nKey="server_summary.online_2" values={{ value: st.players.names.join(', ') }} /></div>
      )}
      {page && st?.playersError && <div className="small muted"><Trans i18nKey="server_summary.player_list_unavailable_2" values={{ playersError: st.playersError }} /></div>}
      <WorldWarning server={s} onChanged={onChanged} />
      <RestartStatus id={s.id} onChanged={onChanged} />
      <div className="row server-row-actions">
        <LifecycleControls
          key={s.id}
          id={s.id}
          running={running}
          onChanged={onChanged}
          small={!page}
          countdown={page && restart !== 'counting' && restart !== 'restarting'}
        />
      </div>
    </div>
  );
}
