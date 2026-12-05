import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageHeader, TabBar } from './PageHeader';

/** The Server Configuration page's tabs, each at its own address. */
export const SERVER_CONFIGURATION_TABS = [
  ['/modpacks', 'Server Templates'],
  ['/config', 'Global Config'],
  ['/defaults', 'Defaults'],
] as const;

export type ServerConfigurationTab = (typeof SERVER_CONFIGURATION_TABS)[number][0];

/** What servers are made from and start with: Server Templates (with World Gen Presets), Global Config and the defaults for new servers. */
export function ServerConfiguration({ current, children }: { current: ServerConfigurationTab; children: ReactNode }) {
  const navigate = useNavigate();
  return (
    <>
      <PageHeader title="Server Configuration" />
      <TabBar label="Server Configuration sections" tabs={SERVER_CONFIGURATION_TABS} current={current} onChange={(path) => navigate(path)} />
      {children}
    </>
  );
}

/** A tab's line about itself and its buttons, under the page's tabs. */
export function TabHead({ description, actions }: { description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head tab-head">
      <div className="page-head-title">{description && <div className="small muted page-head-description">{description}</div>}</div>
      {actions && <div className="row page-head-actions">{actions}</div>}
    </div>
  );
}
