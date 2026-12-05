import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import type { Server, ServerStatus } from '../types';
import { StatusBadge } from './StatusBadge';
import { Console } from './Console';
import { ContainerLogs } from './ContainerLogs';
import { ServerHistoryPanel } from './ServerHistoryPanel';
import { ModsPanel } from './ModsPanel';
import { MapGenPanel } from './MapGenPanel';
import { ServerConfigTab } from './ServerConfigTab';
import { ServerGeneralTab } from './ServerGeneralTab';
import { LifecycleControls } from './LifecycleControls';
import { WorldWarning } from './WorldWarning';
import { ServerTemplateName, serverTemplateText } from './ServerTemplateName';
import { FollowTemplate } from './ApplyModpack';
import { RestartStatus } from './RestartStatus';
import { ServerEventsPanel } from './ServerEventsPanel';
import { useRestarts } from '../useRestarts';
import { toastError } from '../ui';
import { useDnsActive } from '../useDnsActive';
import { ServerFolder } from './ServerFolder';

type Tab = 'overview' | 'general' | 'config' | 'mods' | 'mapgen' | 'saves' | 'console' | 'history';
const TABS: Tab[] = ['overview', 'general', 'config', 'mods', 'mapgen', 'saves', 'console', 'history'];
const TAB_LABELS: Record<Tab, string> = {
  overview: 'Overview',
  general: 'General',
  config: 'Config',
  mods: 'Mods',
  mapgen: 'Map gen',
  saves: 'Saves',
  console: 'Console',
  history: 'History',
};
/** Tabs that moved: Settings is Config, and the logs are under the console. */
const MOVED: Record<string, Tab> = { settings: 'config', logs: 'console' };

export function ServerDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const restarts = useRestarts();
  const [server, setServer] = useState<Server | null>(null);
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const asked = searchParams.get('tab') ?? '';
  const requested = MOVED[asked] ?? asked;
  const tabs = TABS.filter((t) => t !== 'mapgen' || !server?.hasWorld);
  const tab: Tab = (tabs as string[]).includes(requested ?? '') ? (requested as Tab) : 'overview';
  const setTab = (t: Tab) => setSearchParams(t === 'overview' ? {} : { tab: t });

  const load = useCallback(async () => {
    try {
      const [{ server }, st] = await Promise.all([api.getServer(id), api.status(id).catch(() => null)]);
      setServer(server);
      if (st) setStatus(st);
    } catch (err) {
      toastError((err as Error).message);
    }
  }, [id]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void api.status(id).then(setStatus).catch(() => {}), 4000);
    return () => clearInterval(t);
  }, [id, load]);

  if (!server) return <div className="muted">Loading…</div>;
  const running = status?.running ?? server.status === 'running';
  const restarting = restarts[id]?.state === 'counting' || restarts[id]?.state === 'restarting';

  return (
    <>
      <button className="ghost" onClick={onBack} style={{ marginBottom: 14 }}>
        ← Back to Servers
      </button>

      <div className="row" style={{ alignItems: 'center' }}>
        <h1 className="page-title">{server.name}</h1>
        <StatusBadge status={status?.status ?? server.status} />
      </div>

      <div className="panel">
        <div className="spread">
          <div>
            <div className="small muted mono">
              {server.connectHost ? (
                <>connect: {server.connectHost} · </>
              ) : null}
              game port {server.gamePort} · rcon 127.0.0.1:{server.rconPort} (loopback)
            </div>
            <div className="small muted" style={{ marginTop: 4 }}>
              <ServerTemplateName server={server} link />
              {!server.modpackMounted && server.appliedModpackId && server.templateName && (
                <>
                  {' '}
                  <FollowTemplate
                    className="ghost small"
                    serverId={server.id}
                    templateId={server.appliedModpackId}
                    templateName={server.templateName}
                    onApplied={() => void load()}
                  />
                </>
              )}
            </div>
            <div className="small muted" style={{ marginTop: 2 }}>
              <ServerFolder folder={server.folder} />
            </div>
          </div>
          <WorldWarning server={server} onChanged={() => void load()} />
          <RestartStatus id={id} onChanged={() => void load()} />
          <LifecycleControls key={id} id={id} running={running} onChanged={load} countdown={!restarting} />
        </div>
        {running && status?.players && (
          <div className="small muted" style={{ marginTop: 10 }}>
            👥 {status.players.count} online
            {status.players.names.length > 0 ? `: ${status.players.names.join(', ')}` : ''}
          </div>
        )}
        {status?.playersError && (
          <div className="small" style={{ color: 'var(--muted)', marginTop: 8 }}>
            Player list unavailable ({status.playersError})
          </div>
        )}
      </div>

      <nav className="tabs server-tabs" aria-label="Server sections">
        {tabs.map((t) => (
          <button key={t} type="button" className={`tab ${tab === t ? 'active' : ''}`} aria-current={tab === t ? 'page' : undefined} onClick={() => setTab(t)}>
            {TAB_LABELS[t]}
          </button>
        ))}
      </nav>

      {tab === 'overview' && (
        <Overview server={server} status={status} />
      )}
      {tab === 'console' && (
        <>
          <Console id={id} running={running} />
          <ContainerLogs id={id} running={running} />
        </>
      )}
      {tab === 'saves' && (
        <ServerHistoryPanel key={id} server={server} running={status?.status === 'running' && status.running} stopped={(status?.status ?? server.status) === 'stopped' && !running} onChanged={load} />
      )}
      {tab === 'mapgen' && <MapGenPanel server={server} />}
      {tab === 'history' && <ServerEventsPanel id={id} refresh={`${status?.status ?? server.status}|${server.updatedAt ?? ''}`} />}
      {tab === 'mods' && <ModsPanel server={server} onChanged={() => void load()} />}
      {tab === 'config' && <ServerConfigTab key={id} tabs server={server} focus={searchParams.get('section')} onChanged={() => void load()} />}
      {tab === 'general' && <ServerGeneralTab server={server} onChanged={() => void load()} onDeleted={onBack} />}
    </>
  );
}

function Overview({ server, status }: { server: Server; status: ServerStatus | null }) {
  const dnsOn = useDnsActive();
  const rows: [string, string][] = [
    ['Server Template', serverTemplateText(server)],
    ...(server.folder ? [['Folder', server.folder]] as [string, string][] : []),
    ...(dnsOn ? [['Subdomain', server.subdomain || '(none)'], ['Connect host', server.connectHost ?? '(not in DNS — use IP:port)']] as [string, string][] : []),
    ['Game port (UDP)', String(server.gamePort)],
    ['RCON port (loopback TCP)', String(server.rconPort)],
    ['Factorio image', server.factorioImage ?? '(default)'],
    ['Container ID', server.containerId ?? 'not created'],
    ['Game Version', status?.factorioVersion ?? 'unavailable'],
    ['Selected save', server.saveName],
    ['Generate new save on start', server.generateNewSave ? 'yes' : 'no'],
    ['Factorio.com account (global)', server.hasFactorioCredentials ? 'set' : 'not set'],
    ['Container state', status?.status ?? server.status],
    ['Started at', status?.startedAt ? new Date(status.startedAt).toLocaleString() : '—'],
    ['Created', new Date(server.createdAt).toLocaleString()],
  ];
  return (
    <div className="panel">
      <table>
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <th style={{ width: 220 }}>{k}</th>
              <td className="mono">{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {server.description && <p className="muted" style={{ marginTop: 14 }}>{server.description}</p>}
    </div>
  );
}
