import type { ReactNode } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { GlobalServerSettings } from './GlobalServerSettings';
import { PageHeader, TabBar } from './PageHeader';
import { configPart, type ConfigPart } from './ConfigEditor';
import { ApiKeysPanel } from './ApiKeysPanel';
import { ManagerLogsPanel } from './ManagerLogsPanel';
import { FactorioAccountPanel } from './FactorioAccountPanel';
import { DnsSettingsPanel } from './DnsSettingsPanel';
import { AdvancedPanel } from './AdvancedPanel';
import { DatesTimesPanel } from './DatesTimesPanel';
import { NewServersPanel } from './NewServersPanel';
import { FsmVersion } from './SystemChips';

/** FSM's own settings, one tab each. */
const TABS: { key: string; label: string; render: () => ReactNode }[] = [
  { key: 'defaults', label: 'Defaults', render: () => <NewServersPanel /> },
  { key: 'account', label: 'Factorio.com account', render: () => <FactorioAccountPanel /> },
  { key: 'dns', label: 'DNS / Cloudflare', render: () => <DnsSettingsPanel /> },
  { key: 'api-keys', label: 'API keys', render: () => <ApiKeysPanel /> },
  { key: 'logs', label: 'Logs', render: () => <ManagerLogsPanel /> },
  { key: 'dates', label: 'Dates and times', render: () => <DatesTimesPanel /> },
  { key: 'advanced', label: 'Advanced', render: () => <AdvancedPanel /> },
];

/** Where links from before Global Config had its own page go now. */
const MOVED: Record<string, string> = {
  servers: '/config',
  whitelist: '/config#whitelist',
  admins: '/config#adminlist',
  'manager-logs': '/settings#settings/logs',
};

/** FSM's own settings: defaults for new servers, the Factorio.com account, DNS, API keys, logs and advanced timings. Addresses are `#settings/<tab>`. */
export function SettingsView() {
  const { hash } = useLocation();
  const navigate = useNavigate();
  const key = hash.replace(/^#settings\/?/, '').replace(/^fsm\//, '');
  // Bookmarks from when these lived in Settings.
  if (key === 'modpacks' || key === 'world-generation-templates') return <Navigate to="/modpacks" replace />;
  if (MOVED[key]) return <Navigate to={MOVED[key]} replace />;
  const current = TABS.find((t) => t.key === key);
  if (!current) return <Navigate to={`/settings#settings/${TABS[0].key}`} replace />;

  return (
    <>
      <PageHeader title="FSM Settings" description={<FsmVersion />} />
      <TabBar
        label="FSM Settings sections"
        tabs={TABS.map((t) => [t.key, t.label] as const)}
        current={current.key}
        onChange={(key) => navigate(`/settings#settings/${key}`, { replace: true })}
      />
      <div key={current.key}>{current.render()}</div>
    </>
  );
}

/**
 * The settings every Factorio server starts from, in two tabs like FSM Settings:
 * `/config#factorio` and `/config#fsm`. `#<group>`, such as `#whitelist`, opens the tab it's on.
 */
export function GlobalConfigView() {
  const { hash } = useLocation();
  const navigate = useNavigate();
  const key = hash.replace(/^#/, '');
  const part: ConfigPart = key === 'fsm' || key === 'factorio' ? key : configPart(key);
  const focus = key === 'fsm' || key === 'factorio' ? null : key || null;
  return (
    <>
      <PageHeader title="Global Config" description="What every server starts from: game settings, players, the whitelist and admins, and when servers restart by themselves. A Server Template can set its own values over these, and a server can set its own over both." />
      <TabBar
        label="Global Config sections"
        tabs={[['factorio', 'Factorio settings'], ['fsm', 'FSM settings']] as const}
        current={part}
        onChange={(k) => navigate(`/config#${k}`, { replace: true })}
      />
      <GlobalServerSettings focus={focus} only={part} />
    </>
  );
}
