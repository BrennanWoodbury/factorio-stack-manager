import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import type { Server, ServerStatus, SystemStatus } from '../types';
import { Console } from './Console';
import { ContainerLogs } from './ContainerLogs';
import { RestorePointsPanel } from './RestorePointsPanel';
import { PlayersPanel } from './PlayersPanel';
import { ModsPanel } from './ModsPanel';
import { ServerConfigTab } from './ServerConfigTab';
import { ServerGeneralTab } from './ServerGeneralTab';
import { serverTemplateText } from './ServerTemplateName';
import { ServerSummary } from './ServerSummary';
import { ServerEventsPanel } from './ServerEventsPanel';
import { toastError } from '../ui';
import { serverAddress } from '../serverAddress';
import { useSystemStatus } from '../useSystemStatus';
import { usePoll } from '../usePoll';
import { Panel } from './Panel';
import { BackButton } from './Button';
import { TabBar } from './PageHeader';
import { Loading } from './Loading';
import { formatBytes, formatTime } from '../format';
import { t } from '../i18n';
import type { DocsPage } from '../website';

type Tab = 'overview' | 'general' | 'config' | 'mods' | 'players' | 'saves' | 'console' | 'history';
const TABS: Tab[] = ['overview', 'general', 'config', 'mods', 'players', 'saves', 'console', 'history'];
const TAB_DOCS: Record<Tab, DocsPage> = {
  overview: 'serverDashboard', general: 'serverTemplates', config: 'serverSettings', mods: 'mods',
  players: 'serverSettings', saves: 'saves', console: 'consoleAndLogs', history: 'serverHistory',
};
const TAB_LABELS: Record<Tab, string> = {
  get overview() { return t('server_detail.overview'); },
  get general() { return t('server_detail.general'); },
  get config() { return t('server_detail.config'); },
  get mods() { return t('server_detail.mods'); },
  get players() { return t('server_detail.players'); },
  get saves() { return t('server_detail.saves'); },
  get console() { return t('server_detail.console'); },
  get history() { return t('server_detail.history'); },
};
/** Tabs that moved: Settings is Config, and the logs are under the console. */
const MOVED: Record<string, Tab> = { settings: 'config', logs: 'console' };

export function ServerDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const system = useSystemStatus();
  const [server, setServer] = useState<Server | null>(null);
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const asked = searchParams.get('tab') ?? '';
  const requested = MOVED[asked] ?? asked;
  const tabs = TABS;
  const tab: Tab = (tabs as string[]).includes(requested ?? '') ? (requested as Tab) : 'overview';
  const setTab = (next: Tab) => setSearchParams(next === 'overview' ? {} : { tab: next });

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
  }, [load]);
  usePoll(() => api.status(id).then(setStatus).catch(() => {}), 4000, [id], { now: false });

  if (!server) return <Loading />;
  const running = status?.running ?? server.status === 'running';

  return (
    <>
      <BackButton className="mb-16" onClick={onBack}>{t('server_detail.back_to_servers')}</BackButton>

      <ServerSummary page server={server} status={status} system={system} onPlayers={() => setTab('players')} onChanged={() => void load()} />

      <TabBar label={t('server_detail.server_sections')} current={tab} onChange={setTab} docs={TAB_DOCS[tab]} tabs={tabs.map((tab) => [tab, TAB_LABELS[tab]] as const)} />

      {tab === 'overview' && (
        <Overview server={server} status={status} system={system} />
      )}
      {tab === 'players' && <PlayersPanel key={id} server={server} running={running} onChanged={() => void load()} />}
      {tab === 'console' && (
        <>
          <Console id={id} running={running} />
          <ContainerLogs id={id} running={running} />
        </>
      )}
      {tab === 'saves' && (
        <RestorePointsPanel key={id} server={server} running={status?.status === 'running' && !!status.running} onChanged={load} />
      )}
      {tab === 'history' && <ServerEventsPanel id={id} refresh={`${status?.status ?? server.status}|${server.updatedAt ?? ''}`} />}
      {tab === 'mods' && <ModsPanel server={server} onChanged={() => void load()} />}
      {tab === 'config' && <ServerConfigTab key={id} server={server} focus={searchParams.get('section')} onChanged={() => void load()} />}
      {tab === 'general' && <ServerGeneralTab server={server} onChanged={() => void load()} onDeleted={onBack} />}
    </>
  );
}

function Overview({ server, status, system }: { server: Server; status: ServerStatus | null; system: SystemStatus | null }) {
  const { dnsName, ipPort } = serverAddress(server, system);
  const rows: [string, string][] = [
    [t('server_detail.server_template'), serverTemplateText(server)],
    ...(server.folder ? [[t('server_detail.folder'), server.folder]] as [string, string][] : []),
    ...(system?.dns?.enabled ? [[t('server_detail.subdomain'), server.subdomain || t('server_detail.none')]] as [string, string][] : []),
    ...(system?.dns?.enabled && !ipPort ? [[t('server_detail.connect_host'), dnsName ?? t('server_detail.not_in_dns_use_ip_port')]] as [string, string][] : []),
    ...(ipPort ? [[t('server_detail.address'), ipPort]] as [string, string][] : []),
    [t('server_detail.game_port_udp'), String(server.gamePort)],
    [t('server_detail.rcon_port_loopback_tcp'), String(server.rconPort)],
    [t('server_detail.factorio_image'), server.factorioImage ?? t('server_detail.default')],
    [t('server_detail.container_id'), server.containerId ?? t('server_detail.not_created')],
    [t('server_detail.game_version'), status?.factorioVersion ?? 'unavailable'],
    [t('server_detail.factorio_com_account_global'), server.hasFactorioCredentials ? 'set' : t('server_detail.not_set')],
    [t('server_detail.container_state'), status?.status ?? server.status],
    [t('server_detail.started_at'), status?.startedAt ? formatTime(status.startedAt) : '—'],
    [t('server_detail.created'), formatTime(server.createdAt)],
    ...(server.diskBytes != null ? [[t('server_detail.disk_use_world_saves_autosaves'), formatBytes(server.diskBytes)]] as [string, string][] : []),
  ];
  return (
    <Panel title={t('server_detail.overview')} titleId="server-overview-title" note={server.description || undefined}>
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
    </Panel>
  );
}
