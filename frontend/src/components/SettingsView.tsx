import type { ReactNode } from 'react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { DefaultsView } from './DefaultsView';
import { GlobalAdvancedSettings } from './GlobalAdvancedSettings';
import { ApiKeysPanel } from './ApiKeysPanel';
import { ManagerLogsPanel } from './ManagerLogsPanel';
import { FactorioAccountPanel } from './FactorioAccountPanel';
import { DnsSettingsPanel } from './DnsSettingsPanel';
import { WhitelistPanel } from './WhitelistPanel';
import { MapGenTemplatesView } from './MapGenTemplatesView';
import { ModpacksView } from './ModpacksView';
import { ModpackDetail } from './ModpackDetail';
import { Collapsible } from './Collapsible';

function ModpacksSection() {
  const { id } = useParams();
  const navigate = useNavigate();
  if (id) return <ModpackDetail id={id} onBack={() => navigate('/settings#settings/modpacks')} />;
  return <ModpacksView onOpen={(id) => navigate(`/modpacks/${id}`)} />;
}

function ServerDefaults() {
  const { hash } = useLocation();
  return (
    <>
      <DefaultsView />
      <Collapsible title="Advanced defaults" defaultOpen={hash === '#settings/advanced'}>
        <GlobalAdvancedSettings />
      </Collapsible>
    </>
  );
}

type Group = 'shared' | 'presets' | 'manager';

interface Subsection {
  key: string;
  label: string;
  group: Group;
  render: () => ReactNode;
}

const GROUPS: { id: Group; label: string; hint: string }[] = [
  { id: 'shared', label: 'Shared across instances', hint: 'Applied to every Factorio server.' },
  { id: 'presets', label: 'Server presets', hint: 'Reusable choices for setting up servers.' },
  { id: 'manager', label: 'Manager config', hint: 'The manager itself.' },
];

/**
 * The settings registry. Each entry reuses an existing panel component unchanged —
 * this page only relocates and groups them. Add future manager-level settings
 * (auth, network/ports, storage) as new `manager` entries.
 */
const SECTIONS: Subsection[] = [
  { key: 'defaults', label: 'Server defaults', group: 'shared', render: () => <ServerDefaults /> },
  {
    key: 'whitelist',
    label: 'Global whitelist',
    group: 'shared',
    render: () => (
      <WhitelistPanel
        title="Global whitelist"
        description="These players can join every server. Each server can also allow its own players. The whitelist allows everyone when both lists are empty. Applies to each server on its next start/restart."
        load={async () => (await api.getGlobalWhitelist()).whitelist}
        save={async (names) => (await api.setGlobalWhitelist(names)).whitelist}
      />
    ),
  },
  {
    key: 'admins',
    label: 'Global admin list',
    group: 'shared',
    render: () => (
      <WhitelistPanel
        title="Global admins"
        description="These Factorio usernames are admins on every server, on top of each server's own admin list. Applies to each server on its next start/restart."
        addLabel="Add user to admin list"
        saveLabel="Save admin list"
        hint={(n) => (n === 0 ? 'No global admins.' : `${n} admin${n === 1 ? '' : 's'}.`)}
        load={async () => (await api.getGlobalAdminlist()).adminlist}
        save={async (names) => (await api.setGlobalAdminlist(names)).adminlist}
      />
    ),
  },
  { key: 'modpacks', label: 'Modpacks', group: 'presets', render: () => <ModpacksSection /> },
  {
    key: 'world-generation-templates',
    label: 'World generation templates',
    group: 'presets',
    render: () => <MapGenTemplatesView />,
  },
  { key: 'account', label: 'Factorio.com account', group: 'manager', render: () => <FactorioAccountPanel /> },
  { key: 'api-keys', label: 'API keys', group: 'manager', render: () => <ApiKeysPanel /> },
  { key: 'manager-logs', label: 'Manager logs', group: 'manager', render: () => <ManagerLogsPanel /> },
  { key: 'dns', label: 'DNS / Cloudflare', group: 'manager', render: () => <DnsSettingsPanel /> },
];

export function SettingsView() {
  const { id } = useParams();
  const { hash } = useLocation();
  const navigate = useNavigate();
  const key = id ? 'modpacks' : hash.replace(/^#settings\//, '');
  const current = SECTIONS.find((s) => s.key === (key === 'advanced' ? 'defaults' : key));
  if (!current) return <Navigate to="/settings#settings/defaults" replace />;

  return (
    <div className="settings-layout">
      <nav className="settings-rail">
        {GROUPS.map((g) => (
          <div key={g.id} className="grp" role="group" aria-label={g.label}>
            <div className="grp-label" title={g.hint}>
              {g.label}
            </div>
            {SECTIONS.filter((s) => s.group === g.id).map((s) => (
              <button
                key={s.key}
                className={`settings-nav-item${s.key === current.key ? ' active' : ''}`}
                aria-current={s.key === current.key ? 'page' : undefined}
                onClick={() => navigate(`/settings#settings/${s.key}`, { replace: !id })}
              >
                {s.label}
              </button>
            ))}
          </div>
        ))}
      </nav>
      <div key={current.key} className="settings-content">
        {current.render()}
      </div>
    </div>
  );
}
