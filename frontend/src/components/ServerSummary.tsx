import { useNavigate } from 'react-router-dom';
import Group from '@mui/icons-material/Group';
import type { Server, ServerStatus } from '../types';
import { formatBytes, formatTime, playTime, uptime } from '../format';
import { useRestarts } from '../useRestarts';
import { StatusBadge } from './StatusBadge';
import { LifecycleControls } from './LifecycleControls';
import { WorldWarning } from './WorldWarning';
import { RestartStatus } from './RestartStatus';
import { ServerFolder } from './ServerFolder';
import { CopyValue } from './CopyValue';
import { ServerTemplateName } from './ServerTemplateName';
import { FollowTemplate } from './ApplyModpack';
import { Button } from './Button';

/** Kept forks, so they aren't forgotten: opens the server's Forks tab. */
function ForkChip({ server }: { server: Server }) {
  const navigate = useNavigate();
  const forks = server.forks;
  if (!forks || forks.count === 0) return null;
  return (
    <Button
      size="small"
      variant="ghost"
      className="badge fork-chip"
      title={`${formatBytes(forks.bytes)} of autosaves kept by forks. Open them to release what you don't need.`}
      onClick={(e) => {
        e.stopPropagation();
        navigate(`/servers/${server.id}?tab=saves&section=forks`);
      }}
    >
      {forks.count === 1 ? '1 fork' : `${forks.count} forks`}
    </Button>
  );
}

/**
 * A server at a glance: its name, state, players, address, times, warnings and Start/Stop.
 * The dashboard's card and the top of a server's page are both this, so they show the same
 * things in the same places. On the dashboard (`onOpen`) it opens the server and a stopped
 * one shrinks to a line; on its page (`page`) it also names its template and who is online.
 */
export function ServerSummary({ server: s, status: st, host, page = false, inTemplate = false, onOpen, onChanged }: {
  server: Server;
  status: ServerStatus | null | undefined;
  /** DNS's host record, without a port. Without DNS, only the port shows. */
  host: string | null;
  /** The top of the server's own page, rather than a dashboard card. */
  page?: boolean;
  /** On the dashboard, under its template's heading, which already says the Factorio version. */
  inTemplate?: boolean;
  onOpen?: (id: string) => void;
  onChanged: () => void;
}) {
  const restart = useRestarts()[s.id]?.state;
  const status = st?.status ?? s.status;
  const running = st?.running ?? s.status === 'running';
  const open = onOpen && (() => onOpen(s.id));

  // On the dashboard a stopped server is one line: its name and Start. One that needs looking at keeps its card.
  if (!page && status === 'stopped' && !running && !s.worldWarning) {
    return (
      <div className="server-card server-row server-collapsed" onClick={open}>
        <strong>{s.name}</strong>
        <span className="row items-center gap-12">
          <ForkChip server={s} />
          <StatusBadge status={status} />
          <LifecycleControls id={s.id} running={false} onChanged={onChanged} small />
        </span>
      </div>
    );
  }

  return (
    <div className={`server-card server-row${page ? ' server-summary-page' : ''}`} onClick={open}>
      <div className="spread">
        {page ? <h1 className="page-title m-0">{s.name}</h1> : <strong style={{ fontSize: 15 }}>{s.name}</strong>}
        <span className="row items-center gap-12">
          {running && st?.players && (
            <span className="small muted inline-icon" title="Players online">
              <Group fontSize="inherit" aria-hidden /> {st.players.count}
              {s.maxPlayers > 0 ? ` / ${s.maxPlayers}` : ''}
            </span>
          )}
          <ForkChip server={s} />
          <StatusBadge status={status} />
        </span>
      </div>
      <div className="spread" style={{ alignItems: 'flex-start' }}>
        <div className="small muted server-addresses">
          {host && s.connectHost && <CopyValue label="Subdomain" value={s.connectHost} />}
          <span>Port: <span className="mono">{s.gamePort}</span></span>
          <ServerFolder folder={s.folder} short={!page} />
        </div>
        <div className="small muted server-times">
          {running && uptime(st?.startedAt) && <span title="Time since it started">Up {uptime(st?.startedAt)}</span>}
          {s.playTime && (
            <span title={`In-game time, read every 10 minutes while it runs. Last read ${formatTime(s.playTime.at)}.`}>
              Played {playTime(s.playTime.seconds)}
            </span>
          )}
          {s.diskBytes != null && (
            <span title="Space this server's own files take: its saves, autosaves and backups. Its template's mods aren't counted.">
              Disk {formatBytes(s.diskBytes)}
            </span>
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
      {/* A template's group already says which Factorio version it runs. */}
      {!inTemplate && <div className="small muted">Factorio {st?.factorioVersion ?? 'unavailable'}</div>}
      {page && running && st?.players && st.players.names.length > 0 && (
        <div className="small muted">Online: {st.players.names.join(', ')}</div>
      )}
      {page && st?.playersError && <div className="small muted">Player list unavailable ({st.playersError})</div>}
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
