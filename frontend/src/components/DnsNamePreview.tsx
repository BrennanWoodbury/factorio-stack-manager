import { t } from '../i18n';
import { Trans } from 'react-i18next';
/**
 * Live preview of the DNS name players would connect to for a server, given a
 * subdomain and the configured base domain — updates as either is typed. The
 * connect host is `<subdomain>.<baseDomain>`; the SRV record Factorio looks up is
 * `_factorio._udp.<subdomain>.<baseDomain>`.
 */
export function DnsNamePreview({
  subdomain,
  baseDomain,
  enabled = true,
  exampleSubdomain = 'factory1',
  style,
}: {
  subdomain: string;
  baseDomain: string | null | undefined;
  /** Whether DNS automation is fully configured; when false, a hint is appended. */
  enabled?: boolean;
  /** Placeholder subdomain used in the preview when none is typed yet. */
  exampleSubdomain?: string;
  style?: React.CSSProperties;
}) {
  const base = (baseDomain ?? '').trim().toLowerCase();
  if (!base) {
    return (
      <div className="small muted" style={{ marginTop: 4, ...style }}><Trans i18nKey="dns_name_preview.no_base_domain_set_players_connect_2" components={{ c1: <span className="mono" /> }} /></div>
    );
  }
  const sub = (subdomain.trim() || exampleSubdomain).toLowerCase();
  const host = `${sub}.${base}`;
  return (
    <div className="small muted" style={{ marginTop: 4, ...style }}>
      {t('dns_name_preview.players_connect_to')} <span className="mono">{host}</span>
      {!enabled && t('dns_name_preview.finish_dns_setup_to_activate')}
      <div className="mt-4"><Trans i18nKey="dns_name_preview.srv_factorio_udp" values={{ host }} components={{ c1: <span className="mono" /> }} /></div>
    </div>
  );
}
