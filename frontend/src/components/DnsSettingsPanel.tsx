import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api';
import type { DnsReconcileResult, DnsSettings } from '../types';
import { run, toastError, toastSuccess } from '../ui';
import { dnsActiveChanged } from '../useDnsActive';
import { askConfirm } from './ConfirmHost';
import { Button, ButtonLink } from './Button';
import { formatTime } from '../format';
import { SaveButtons } from './ConfigEditor';
import { OkMark } from './OkMark';
import { Panel } from './Panel';
import { Switch } from './Switch';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

/**
 * Cloudflare / DNS settings, edited entirely here (nothing in env). Configuring
 * server domain, zone ID and API token enables automatic SRV records per server
 * plus the DDNS A-record sync. The shared A-record name is derived automatically. How the public
 * IP is checked is under Advanced, since FSM uses it with or without DNS.
 */
export function DnsSettingsPanel() {
  const [dns, setDns] = useState<DnsSettings | null>(null);
  const [baseDomain, setBaseDomain] = useState('');
  const [zoneId, setZoneId] = useState('');
  const [zoneName, setZoneName] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [reconciliation, setReconciliation] = useState<DnsReconcileResult | null>(null);
  const [validatedFingerprint, setValidatedFingerprint] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(false);
  /** Whether a passing test has already turned the switch on, so testing again leaves it as it was put. */
  const switchedOn = useRef(false);

  const fingerprint = (hasStoredToken: boolean) =>
    JSON.stringify([
      baseDomain.trim().toLowerCase().replace(/\.$/, ''),
      zoneId.trim(),
      token.trim() || (hasStoredToken ? t('dns_settings_panel.stored') : ''),
    ]);

  /** Fill the page in from what's saved. Saved settings that are complete count as tested: FSM tests them again before turning DNS on. */
  const show = useCallback((saved: DnsSettings) => {
    setBaseDomain(saved.baseDomain);
    setZoneId(saved.cloudflareZoneId);
    setZoneName(saved.cloudflareZoneName);
    setToken('');
    setTestResult(null);
    setEnabled(saved.enabled);
    switchedOn.current = false;
    setValidatedFingerprint(
      saved.configured ? JSON.stringify([saved.baseDomain, saved.cloudflareZoneId, t('dns_settings_panel.stored')]) : null,
    );
  }, []);

  const load = useCallback(async () => {
    await run(async () => {
      const { dns, reconciliation } = await api.getDns();
      setDns(dns);
      show(dns);
      setReconciliation(reconciliation ?? null);
    });
  }, [show]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!dns) return null;

  const save = async () => {
    setBusy(true);
    let settingsConflict = false;
    const patch: Record<string, unknown> = {
      expectedRevision: dns.revision,
      enabled,
      baseDomain,
      cloudflareZoneId: zoneId,
    };
    // Only send the token when the admin actually typed one (blank keeps the current).
    if (token.trim()) patch.cloudflareToken = token.trim();
    const ok = await run(async () => {
      try {
        const r = await api.setDns(patch);
        dnsActiveChanged();
        setDns(r.dns);
        setReconciliation(r.reconciliation ?? null);
        setToken('');
      } catch (err) {
        settingsConflict = err instanceof ApiError && err.code === 'DNS_SETTINGS_CONFLICT';
        throw err;
      }
    }, t('dns_settings_panel.dns_settings_saved'));
    setBusy(false);
    if (ok || settingsConflict) await load();
  };

  const clearToken = async () => {
    const yes = await askConfirm({ title: t('dns_settings_panel.remove_the_cloudflare_api_token'), body: t('dns_settings_panel.this_disables_dns_automation'), confirmLabel: t('dns_settings_panel.remove_token') });
    if (!yes) return;
    await run(
      () => api.setDns({ cloudflareToken: '', expectedRevision: dns.revision }).finally(dnsActiveChanged),
      t('dns_settings_panel.token_cleared'),
    );
    await load();
  };

  const test = async () => {
    setTesting(true);
    setTestResult(null); // the button says it's testing
    try {
      const candidate: Record<string, unknown> = {
        baseDomain,
        cloudflareZoneId: zoneId,
      };
      if (token.trim()) candidate.cloudflareToken = token.trim();
      const r = await api.testDns(candidate);
      setZoneName(r.zoneName ?? '');
      if (r.ok) {
        setValidatedFingerprint(fingerprint(dns.hasToken));
        // Setting DNS up for the first time means wanting it on. It still waits for Save.
        if (!dns.configured && !switchedOn.current) {
          switchedOn.current = true;
          setEnabled(true);
        }
        setTestResult({ ok: true, message: t('dns_settings_panel.public_ip_publicip', { publicIp: r.publicIp }) });
        toastSuccess(t('dns_settings_panel.dns_configuration_test_passed'));
      } else {
        setValidatedFingerprint(null);
        setTestResult({ ok: false, message: r.error ?? t('dns_settings_panel.the_test_failed') });
      }
    } catch (err) {
      setValidatedFingerprint(null);
      setTestResult({ ok: false, message: (err as Error).message });
    } finally {
      setTesting(false);
    }
  };

  const reconcile = async () => {
    setSyncing(true);
    try {
      const { reconciliation } = await api.reconcileDns();
      setReconciliation(reconciliation);
      if (reconciliation.ok) toastSuccess(t('dns_settings_panel.dns_records_synced'));
      else toastError(t('dns_settings_panel.dns_sync_finished_with_errors'));
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setSyncing(false);
    }
  };

  // Each step opens once the ones before it are done.
  const done = [
    DOMAIN.test(baseDomain.trim()),
    ZONE_ID.test(zoneId.trim()),
    Boolean(token.trim() || dns.hasToken),
  ];
  /** The first step still to do before step `n`, or null when there's none. */
  const waitingOn = (n: number) => {
    const i = done.slice(0, n - 1).indexOf(false);
    return i === -1 ? null : i + 1;
  };
  const configurationComplete = done.every(Boolean);
  const tested = configurationComplete && validatedFingerprint === fingerprint(dns.hasToken);
  const dirty = enabled !== dns.enabled || baseDomain !== dns.baseDomain || zoneId !== dns.cloudflareZoneId || !!token.trim();

  return (
    <>
      {dns.active && (
        <div className="panel" aria-label={t('dns_settings_panel.dns_synchronization')} role="region">
          <div className="spread items-center">
            <div>
              <h2 style={{ display: 'inline', margin: 0 }}>{t('dns_settings_panel.dns_sync')}</h2>
              {reconciliation && (
                <span
                  className={`badge ${reconciliation.ok ? 'running' : 'stopped'}`}
                  style={{ marginLeft: 8 }}
                >
                  {reconciliation.ok ? t('dns_settings_panel.healthy') : t('dns_settings_panel.errors')}
                </span>
              )}
            </div>
            <Button onClick={() => void reconcile()} disabled={syncing}>
              {syncing ? t('dns_settings_panel.syncing') : t('dns_settings_panel.sync_dns_now')}
            </Button>
          </div>
          {!reconciliation && (
            <div className="small muted mt-8">
              {t('dns_settings_panel.dns_hasnt_synced_since_fsm_started')}
            </div>
          )}
          {reconciliation && (
            <div className="small mt-8">
              <div className="muted"><Trans i18nKey="dns_settings_panel.last_run_2" values={{ value: formatTime(reconciliation.lastRun), value2: reconciliation.publicIp ? t('dns_settings_panel.public_ip_publicip_2', { publicIp: reconciliation.publicIp }) : '' }} /></div>
              <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {reconciliation.records.map((record) => (
                  <div
                    key={`${record.type}:${record.serverId ?? record.name}`}
                    className={record.ok ? 'text-green' : 'text-red'}
                  >
                    <OkMark ok={record.ok} /> {record.type}{' '}
                    <span className="mono">{record.name}</span>
                    {record.action ? ` · ${record.action}` : ''}
                    {record.error ? ` · ${record.error}` : ''}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    <Panel
      title={<>
        {t('dns_settings_panel.dns_cloudflare')}{' '}
        <span className={`badge ${dns.active ? 'running' : 'stopped'}`} style={{ marginLeft: 6 }}>
          <span className="dot" />
          {dns.active ? t('dns_settings_panel.active') : t('dns_settings_panel.off')}
        </span>
      </>}
      note={<Trans i18nKey="dns_settings_panel.fsm_can_give_each_server_its_2" components={{ c1: <span className="mono" /> }} />}
      actions={<SaveButtons
        dirty={dirty}
        saving={busy}
        problem={enabled && !tested ? t('dns_settings_panel.test_the_current_values_before_saving') : null}
        onSave={() => void save()}
        onUndo={() => show(dns)}
      />}
    >
      {/* Turning DNS on needs a setup that works; turning it off never does. */}
      <Switch label={t('dns_settings_panel.manage_dns_with_cloudflare')} checked={enabled} onChange={setEnabled} disabled={!enabled && !tested} />
      {!dns.active || !enabled ? (
        <div className="small muted mt-4">
          {enabled ? t('dns_settings_panel.turns_on_when_saved') : tested ? t('dns_settings_panel.dns_automation_is_off_no_records') : t('dns_settings_panel.dns_not_set_up')}
        </div>
      ) : null}

      <DnsStep n={1} title={t('dns_settings_panel.your_domain')}>
        <label htmlFor="dns-domain">{t('dns_settings_panel.server_domain')}</label>
        <input id="dns-domain" className="mono" aria-label={t('dns_settings_panel.server_domain')} placeholder="mydomain.com" value={baseDomain} onChange={(e) => setBaseDomain(e.target.value)} />
        <div className="small muted mt-4">
          {t('dns_settings_panel.the_domain_in_cloudflare_or_a')}
        </div>
        <div className="small mt-12">
          <span className="muted">{t('dns_settings_panel.host_record_srv_target_a_record')} </span>
          {baseDomain.trim() ? (
            <span className="mono" data-testid="dns-host-record">{derivedHostRecord(baseDomain)}</span>
          ) : (
            <span className="muted">{t('dns_settings_panel.appears_once_you_enter_a_domain')}</span>
          )}
          <div className="muted">{t('dns_settings_panel.made_from_your_domain_and_shared')}</div>
        </div>
        <DnsRecordsPreview baseDomain={baseDomain} />
      </DnsStep>

      <DnsStep n={2} waitingOn={waitingOn(2)} title={t('dns_settings_panel.cloudflare_zone')}>
        <label htmlFor="dns-zone">{t('dns_settings_panel.cloudflare_zone_id')}</label>
        <input
          id="dns-zone"
          className="mono"
          aria-label={t('dns_settings_panel.cloudflare_zone_id')}
          value={zoneId}
          onChange={(e) => {
            setZoneId(e.target.value);
            setZoneName('');
          }}
        />
        {zoneId.trim() && !ZONE_ID.test(zoneId.trim()) && (
          <div className="small text-red mt-4">
            {t('dns_settings_panel.a_zone_id_is_32_letters')}
          </div>
        )}
        <div className="small muted dns-note"><Trans i18nKey="dns_settings_panel.finding_your_zone_id_in_cloudflare" components={{ c1: <strong />, c2: <strong />, c3: <strong />, c4: <a href="https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/" target="_blank" rel="noreferrer" /> }} /></div>
        <div className="small">
          <span className="muted">{t('dns_settings_panel.zone_name_verified')} </span>
          {zoneName ? (
            <span className="mono" data-testid="dns-zone-name">{zoneName}</span>
          ) : (
            <span className="muted">{t('dns_settings_panel.filled_in_by_the_test_in')}</span>
          )}
        </div>
      </DnsStep>

      <DnsStep n={3} waitingOn={waitingOn(3)} title={t('dns_settings_panel.cloudflare_api_token')}>
        <label htmlFor="dns-token"><Trans i18nKey="dns_settings_panel.api_token_2" values={{ value: dns.hasToken ? t('dns_settings_panel.set_blank_keeps_it') : t('dns_settings_panel.not_set') }} /></label>
        <div className="row items-center">
          <input
            id="dns-token"
            className="grow"
            type="password"
            aria-label={t('dns_settings_panel.api_token')}
            autoComplete="new-password"
            placeholder={dns.hasToken ? '••••••••' : t('dns_settings_panel.cloudflare_api_token')}
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
          {dns.hasToken && (
            <Button variant="danger-ghost" onClick={() => void clearToken()}>
              {t('dns_settings_panel.clear_token_disable')}
            </Button>
          )}
        </div>
        <div className="row mt-8 items-center">
          <ButtonLink href={TOKEN_TEMPLATE_URL} target="_blank" rel="noreferrer">
            {t('dns_settings_panel.create_a_token_in_cloudflare')}
          </ButtonLink>
        </div>
        <div className="small muted mt-8"><Trans i18nKey="dns_settings_panel.opens_cloudflare_with_the_dns_edit" values={{ value: zoneName || baseDomain.trim() || 'your domain' }} components={{ c1: <span className="mono" />, c2: <strong />, c3: <strong />, c4: <span className="mono" /> }} /></div>
      </DnsStep>

      <DnsStep n={4} waitingOn={waitingOn(4)} title={t('dns_settings_panel.test')}>
        <div className="small muted">{t('dns_settings_panel.the_test_checks_the_zone_and')}</div>
        <div className="row mt-12 items-center">
          <Button onClick={() => void test()} disabled={testing || !configurationComplete}>
            {testing ? t('dns_settings_panel.testing') : t('dns_settings_panel.test_configuration')}
          </Button>
          {testResult && (
            <span className={`small ${testResult.ok ? 'text-green' : 'text-red'}`}>
              <OkMark ok={testResult.ok} /> {testResult.message}
            </span>
          )}
          {enabled && !tested && configurationComplete && !testing && <span className="small muted">{t('dns_settings_panel.test_the_current_values_before_saving')}</span>}
        </div>
      </DnsStep>

      <div className="small muted dns-note" style={{ marginTop: 18 }}><Trans i18nKey="dns_settings_panel.doesnt_connect_from_your_own_network_2" components={{ c1: <strong />, c2: <strong />, c3: <a href="https://github.com/BrennanWoodbury/factorio-stack-manager/blob/main/README.md#cant-connect-by-domain-name-from-the-same-network-as-the-host"
          target="_blank"
          rel="noreferrer" /> }} /></div>
    </Panel>
    </>
  );
}

/** A domain name with at least one dot, such as mydomain.com. */
const DOMAIN = /^(?=.{1,253}\.?$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]\.?$/i;
/** Cloudflare Zone IDs are 32 hex characters. */
const ZONE_ID = /^[0-9a-f]{32}$/i;

/**
 * Cloudflare's create-token page with DNS edit and a name filled in. The link can't pick
 * one zone (Cloudflare only takes all zones), so it leaves that for you to choose.
 */
export const TOKEN_TEMPLATE_URL = `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodeURIComponent(
  JSON.stringify([{ key: 'dns', type: 'edit' }]),
)}&accountId=*&name=${encodeURIComponent('Factorio Stack Manager')}`;

/** One numbered step of setting up DNS, locked until the steps before it are done. */
function DnsStep({ n, title, waitingOn = null, children }: { n: number; title: string; waitingOn?: number | null; children: React.ReactNode }) {
  const locked = !!waitingOn;
  return (
    <section className={`dns-step ${locked ? 'is-locked' : ''}`} aria-label={title} aria-disabled={locked || undefined}>
      <h3>
        <span className="dns-step-n">{n}</span>
        {title}
        {waitingOn && <span className="small muted" style={{ fontWeight: 400 }}><Trans i18nKey="dns_settings_panel.finish_step_first" values={{ waitingOn }} /></span>}
      </h3>
      <fieldset className="plain dns-step-body" disabled={locked}>
        {children}
      </fieldset>
    </section>
  );
}

/**
 * Live preview of the DNS records that will be created. The shared host target
 * is derived from the base domain and updates as the user types.
 */
const derivedHostRecord = (baseDomain: string) => {
  const base = baseDomain.trim().toLowerCase().replace(/\.$/, '');
  return base ? `factorio-stack-manager.${base}` : '';
};

function DnsRecordsPreview({ baseDomain }: { baseDomain: string }) {
  const base = baseDomain.trim().toLowerCase();
  if (!base) {
    return (
      <div className="small muted" style={{ margin: '4px 0 12px' }}>
        {t('dns_settings_panel.set_a_base_domain_to_preview')}
      </div>
    );
  }
  const host = derivedHostRecord(base);
  return (
    <div className="small muted" style={{ margin: '4px 0 12px', lineHeight: 1.7 }}>
      <div><Trans i18nKey="dns_settings_panel.preview_updates_as_you_type" components={{ c1: <strong /> }} /></div>
      <div><Trans i18nKey="dns_settings_panel.a_record_your_public_ip" values={{ host }} components={{ c1: <span className="mono" /> }} /></div>
      <div><Trans i18nKey="dns_settings_panel.example_server_factory1_connects_to_factory1" values={{ base }} components={{ c1: <span className="mono" />, c2: <span className="mono" /> }} /></div>
      <div><Trans i18nKey="dns_settings_panel.via_srv_factorio_udp_factory1_34197" values={{ base, host }} components={{ c1: <span className="mono" />, c2: <span className="mono" /> }} /></div>
    </div>
  );
}
