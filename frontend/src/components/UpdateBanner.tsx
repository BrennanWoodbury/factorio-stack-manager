import { Trans } from 'react-i18next';
import type { SystemStatus } from '../types';
import { DocsText } from './DocsLink';
import { Notice } from './Notice';

/** A newer FSM release is out. Got it hides it for that version only, so the next release shows again. */
export function UpdateBanner({ system }: { system: SystemStatus }) {
  const { version, update } = system;
  if (!update?.updateAvailable || !update.latestVersion) return null;
  return (
    <Notice id="fsm-update" className="mb-16" about={{ version: update.latestVersion }}>
      <div>
        <Trans
          i18nKey="update_banner.available"
          values={{ latest: update.latestVersion, running: version }}
          components={{ c1: <strong />, c2: <a href={update.url} target="_blank" rel="noreferrer" />, c3: <DocsText page="upgrading" /> }}
        />
      </div>
    </Notice>
  );
}
