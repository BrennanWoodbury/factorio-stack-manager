import { Trans } from 'react-i18next';
import type { SystemStatus } from '../types';
import { forwarding } from '../portForwarding';
import { Notice } from './Notice';
import { t } from '../i18n';
import { DocsText } from './DocsLink';

/**
 * How to let players in from outside the network. It comes back if the ports change, or the
 * acknowledged address is no longer one of this computer's: the router's rule needs changing then.
 */
export function PortForwardingBanner({ system }: { system: SystemStatus }) {
  const { ports, address, known } = forwarding(system, window.location.hostname);
  return (
    <Notice
      id="port-forwarding"
      className="mb-16"
      title={t('port_forwarding.title')}
      // Only an address FSM saw itself can be compared later.
      about={{ ports, address: address && known.includes(address) ? address : null }}
      stillFits={(seen) => seen.ports === ports && (!seen.address || known.length === 0 || known.includes(seen.address))}
    >
      <div>
        <Trans
          i18nKey={address ? 'port_forwarding.forward_to_address' : 'port_forwarding.forward'}
          values={{ ports, address }}
          components={{ c1: <strong />, c2: <strong />, c3: <DocsText page="connect" /> }}
        />
      </div>
    </Notice>
  );
}
