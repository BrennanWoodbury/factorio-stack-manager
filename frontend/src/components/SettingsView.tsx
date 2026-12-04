import type { ReactNode } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { GlobalServerSettings } from './GlobalServerSettings';
import { ApiKeysPanel } from './ApiKeysPanel';
import { ManagerLogsPanel } from './ManagerLogsPanel';
import { FactorioAccountPanel } from './FactorioAccountPanel';
import { DnsSettingsPanel } from './DnsSettingsPanel';

/** FSM's own settings, one tab each. */
const TABS: { key: string; label: string; render: () => ReactNode }[] = [
  { key: 'account', label: 'Factorio.com account', render: () => <FactorioAccountPanel /> },
  { key: 'dns', label: 'DNS / Cloudflare', render: () => <DnsSettingsPanel /> },
  { key: 'api-keys', label: 'API keys', render: () => <ApiKeysPanel /> },
  { key: 'logs', label: 'Logs', render: () => <ManagerLogsPanel /> },
];

/** Where links from before Global Config had its own page go now. */
const MOVED: Record<string, string> = {
  defaults: '/config',
  advanced: '/config',
  servers: '/config',
  whitelist: '/config#whitelist',
  admins: '/config#adminlist',
  'manager-logs': '/settings#settings/logs',
};

/** FSM's own settings: the Factorio.com account, DNS, API keys and logs. Addresses are `#settings/<tab>`. */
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
      <h1 className="page-title">FSM Settings</h1>
      <nav className="tabs server-tabs" aria-label="FSM Settings sections">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            className={`tab ${t.key === current.key ? 'active' : ''}`}
            aria-current={t.key === current.key ? 'page' : undefined}
            onClick={() => navigate(`/settings#settings/${t.key}`, { replace: true })}
          >
            {t.label}
          </button>
        ))}
      </nav>
      <div key={current.key}>{current.render()}</div>
    </>
  );
}

/** The settings every Factorio server starts from. `#<group>` opens at a group, such as `#whitelist`. */
export function GlobalConfigView() {
  const { hash } = useLocation();
  return (
    <>
      <h1 className="page-title">Global Config</h1>
      <GlobalServerSettings focus={hash.replace(/^#/, '') || null} />
    </>
  );
}
