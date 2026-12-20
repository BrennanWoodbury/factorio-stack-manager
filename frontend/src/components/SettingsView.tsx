import type { ReactNode } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { GlobalServerSettings } from './GlobalServerSettings';
import { PageHeader, TabBar } from './PageHeader';
import { configPart, type ConfigPart } from './ConfigEditor';
import { ApiKeysPanel } from './ApiKeysPanel';
import { ManagerLogsPanel } from './ManagerLogsPanel';
import { FactorioAccountPanel } from './FactorioAccountPanel';
import { NeedsFactorioAccount } from './NeedsFactorioAccount';
import { DnsSettingsPanel } from './DnsSettingsPanel';
import { AdvancedPanel } from './AdvancedPanel';
import { DatesTimesPanel } from './DatesTimesPanel';
import { NewServersPanel } from './NewServersPanel';
import { FsmVersion } from './SystemChips';
import { t } from '../i18n';

/** FSM's own settings, one tab each. */
const TABS: { key: string; label: string; render: () => ReactNode }[] = [
  { key: 'defaults', get label() { return t('settings_view.defaults'); }, render: () => <NewServersPanel /> },
  { key: 'account', get label() { return t('settings_view.factorio_com_account'); }, render: () => <FactorioAccountPanel /> },
  { key: 'dns', get label() { return t('settings_view.dns_cloudflare'); }, render: () => <DnsSettingsPanel /> },
  { key: 'api-keys', get label() { return t('settings_view.api_keys'); }, render: () => <ApiKeysPanel /> },
  { key: 'logs', get label() { return t('settings_view.logs'); }, render: () => <ManagerLogsPanel /> },
  { key: 'dates', get label() { return t('settings_view.language_and_dates'); }, render: () => <DatesTimesPanel /> },
  { key: 'advanced', get label() { return t('settings_view.advanced'); }, render: () => <AdvancedPanel /> },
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
  const current = TABS.find((tab) => tab.key === key);
  if (!current) return <Navigate to={`/settings#settings/${TABS[0].key}`} replace />;

  const open = (tab: string) => navigate(`/settings#settings/${tab}`, { replace: true });

  return (
    <>
      <NeedsFactorioAccount onSetUp={current.key === 'account' ? null : () => open('account')} />
      <PageHeader title={t('settings_view.fsm_settings')} description={<FsmVersion />} />
      <TabBar
        label={t('settings_view.fsm_settings_sections')}
        tabs={TABS.map((tab) => [tab.key, tab.label] as const)}
        current={current.key}
        onChange={open}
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
      <NeedsFactorioAccount why="public" />
      <PageHeader title={t('settings_view.global_config')} description={t('settings_view.what_every_server_starts_from_game')} />
      <TabBar
        label={t('settings_view.global_config_sections')}
        tabs={[['factorio', t('config.factorio_settings')], ['fsm', t('config.fsm_settings')]] as const}
        current={part}
        onChange={(k) => navigate(`/config#${k}`, { replace: true })}
      />
      <GlobalServerSettings focus={focus} only={part} />
    </>
  );
}
