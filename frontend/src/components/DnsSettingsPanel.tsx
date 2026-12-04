import { HelpLabel } from './FieldHelp';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import type { DnsReconcileResult, DnsSettings } from '../types';
import { run, toastError, toastSuccess } from '../ui';
import { dnsActiveChanged } from '../useDnsActive';
import { askConfirm } from './ConfirmHost';

/**
 * Cloudflare / DNS settings, edited entirely here (nothing in env). Configuring
 * server domain, zone ID and API token enables automatic SRV records per server
 * plus the DDNS A-record sync. The shared A-record name is derived automatically.
 */
export function DnsSettingsPanel() {
  const [dns, setDns] = useState<DnsSettings | null>(null);
  const [baseDomain, setBaseDomain] = useState('');
  const [zoneId, setZoneId] = useState('');
  const [zoneName, setZoneName] = useState('');
  const [token, setToken] = useState('');
  const [interval, setIntervalSecs] = useState(300);
  const [ipCheckUrl, setIpCheckUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [reconciliation, setReconciliation] = useState<DnsReconcileResult | null>(null);
  const [validatedFingerprint, setValidatedFingerprint] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(true);

  const fingerprint = (hasStoredToken: boolean) =>
    JSON.stringify([
      baseDomain.trim().toLowerCase().replace(/\.$/, ''),
      zoneId.trim(),
      token.trim() || (hasStoredToken ? '<stored>' : ''),
      ipCheckUrl.trim(),
    ]);

  const load = useCallback(async () => {
    try {
      const { dns, reconciliation } = await api.getDns();
      setDns(dns);
      setBaseDomain(dns.baseDomain);
      setZoneId(dns.cloudflareZoneId);
      setZoneName(dns.cloudflareZoneName);
      setIntervalSecs(dns.ddnsIntervalSeconds);
      setIpCheckUrl(dns.ipCheckUrl);
      setToken('');
      setTestResult(null);
      setReconciliation(reconciliation ?? null);
      setEnabled(dns.enabled);
      setValidatedFingerprint(
        dns.configured
          ? JSON.stringify([
              dns.baseDomain,
              dns.cloudflareZoneId,
              '<stored>',
              dns.ipCheckUrl,
            ])
          : null,
      );
    } catch (err) {
      toastError((err as Error).message);
    }
  }, []);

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
      ddnsIntervalSeconds: interval,
      ipCheckUrl,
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
    }, 'DNS settings saved');
    setBusy(false);
    if (ok || settingsConflict) await load();
  };

  const clearToken = async () => {
    const yes = await askConfirm({ title: 'Remove the Cloudflare API token?', body: 'This disables DNS automation.', confirmLabel: 'Remove token' });
    if (!yes) return;
    await run(
      () => api.setDns({ cloudflareToken: '', expectedRevision: dns.revision }).finally(dnsActiveChanged),
      'Token cleared',
    );
    await load();
  };

  const test = async () => {
    setTesting(true);
    setTestResult('Testing…');
    try {
      const candidate: Record<string, unknown> = {
        baseDomain,
        cloudflareZoneId: zoneId,
        ipCheckUrl,
      };
      if (token.trim()) candidate.cloudflareToken = token.trim();
      const r = await api.testDns(candidate);
      setZoneName(r.zoneName ?? '');
      if (r.ok) {
        setValidatedFingerprint(fingerprint(dns.hasToken));
        setTestResult(`✓ Public IP ${r.publicIp}`);
        toastSuccess('DNS configuration test passed');
      } else {
        setValidatedFingerprint(null);
        setTestResult(`✗ ${r.error}`);
      }
    } catch (err) {
      setValidatedFingerprint(null);
      setTestResult(`✗ ${(err as Error).message}`);
    } finally {
      setTesting(false);
    }
  };

  const reconcile = async () => {
    setSyncing(true);
    try {
      const { reconciliation } = await api.reconcileDns();
      setReconciliation(reconciliation);
      if (reconciliation.ok) toastSuccess('DNS records synchronized');
      else toastError('DNS synchronization completed with errors');
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setSyncing(false);
    }
  };

  const configurationComplete = Boolean(
    baseDomain.trim() &&
      zoneId.trim() &&
      (token.trim() || dns.hasToken) &&
      ipCheckUrl.trim(),
  );
  const tested = configurationComplete && validatedFingerprint === fingerprint(dns.hasToken);

  return (
    <div className="panel">
      <h2 style={{ marginTop: 0 }}>
        DNS / Cloudflare{' '}
        <span className={`badge ${dns.active ? 'running' : 'stopped'}`} style={{ marginLeft: 6 }}>
          <span className="dot" />
          {dns.active ? 'Active' : 'Off'}
        </span>
      </h2>
      <div className="small muted info-note">
        FSM can give each server its own address, such as <span className="mono">factory1.mydomain.com</span>, with
        Cloudflare DNS records it keeps up to date. Fill it in from top to bottom. Everything is stored in FSM&apos;s
        database, not in env.
      </div>

      <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '12px 0 4px' }}>
        <input type="checkbox" style={{ width: 'auto' }} checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        <span style={{ color: 'var(--text)' }}>Manage DNS with Cloudflare</span>
      </label>
      {!enabled && (
        <div className="small muted">
          DNS automation is off: no records are created, updated or refreshed, and players connect by IP:port. Your
          domain, zone and token stay saved, so ticking this box turns it back on without retyping anything. Records
          already in Cloudflare are left alone.
        </div>
      )}

      <DnsStep n={1} title="Your domain">
        <label htmlFor="dns-domain">Server domain</label>
        <input id="dns-domain" className="mono" aria-label="Server domain" placeholder="mydomain.com" value={baseDomain} onChange={(e) => setBaseDomain(e.target.value)} />
        <div className="small muted" style={{ marginTop: 4 }}>
          The domain in Cloudflare, or a namespace beneath it, such as games.mydomain.com.
        </div>
        <div className="small" style={{ marginTop: 10 }}>
          <span className="muted">Host record (SRV target + A record): </span>
          {baseDomain.trim() ? (
            <span className="mono" data-testid="dns-host-record">{derivedHostRecord(baseDomain)}</span>
          ) : (
            <span className="muted">appears once you enter a domain</span>
          )}
          <div className="muted">Made from your domain, and shared by every server.</div>
        </div>
        <DnsRecordsPreview baseDomain={baseDomain} />
      </DnsStep>

      <DnsStep n={2} title="Cloudflare zone">
        <label htmlFor="dns-zone">Cloudflare Zone ID</label>
        <input
          id="dns-zone"
          className="mono"
          aria-label="Cloudflare Zone ID"
          value={zoneId}
          onChange={(e) => {
            setZoneId(e.target.value);
            setZoneName('');
          }}
        />
        <div className="small muted dns-note">
          <strong>Finding your Zone ID:</strong> In Cloudflare, open your account and select the domain. On its
          Overview page, find the API section and click <strong>Click to copy</strong> beside <strong>Zone ID</strong>.
          Do not use the Account ID.{' '}
          <a href="https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/" target="_blank" rel="noreferrer">
            Cloudflare instructions
          </a>
          .
        </div>
        <div className="small">
          <span className="muted">Zone name (verified): </span>
          {zoneName ? (
            <span className="mono" data-testid="dns-zone-name">{zoneName}</span>
          ) : (
            <span className="muted">filled in by the test in step 5</span>
          )}
        </div>
      </DnsStep>

      <DnsStep n={3} title="Cloudflare API token">
        <label htmlFor="dns-token">API token {dns.hasToken ? '(set — blank keeps it)' : '(not set)'}</label>
        <div className="row" style={{ alignItems: 'center' }}>
          <input
            id="dns-token"
            className="grow"
            type="password"
            aria-label="API token"
            autoComplete="new-password"
            placeholder={dns.hasToken ? '••••••••' : 'Cloudflare API token'}
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
          {dns.hasToken && (
            <button className="danger ghost" onClick={() => void clearToken()}>
              Clear token (disable)
            </button>
          )}
        </div>
        <div className="small muted" style={{ marginTop: 4 }}>
          Make a Cloudflare API token with <span className="mono">Zone:DNS:Edit</span> for this zone.
        </div>
      </DnsStep>

      <DnsStep n={4} title="Public IP">
        <div className="small muted">FSM checks your public IP and keeps the host record pointed at it.</div>
        <HelpLabel topic="Public-IP check URL" htmlFor="public-ip-url" />
        <input id="public-ip-url" className="mono" aria-label="Public-IP check URL" value={ipCheckUrl} onChange={(e) => setIpCheckUrl(e.target.value)} />
        <HelpLabel topic="DDNS check interval (seconds)" htmlFor="ddns-interval" />
        <input id="ddns-interval" type="number" aria-label="DDNS check interval" min={30} style={{ maxWidth: 160 }} value={interval} onChange={(e) => setIntervalSecs(Number(e.target.value))} />
      </DnsStep>

      <DnsStep n={5} title="Test and save">
        <div className="small muted">
          The test checks the zone and token with Cloudflare and finds your public IP. {enabled ? 'Saving turns DNS on once the current values have passed it.' : 'With DNS off, you can save without testing.'}
        </div>
        <div className="row" style={{ marginTop: 10, alignItems: 'center' }}>
          <button onClick={() => void test()} disabled={testing || !configurationComplete}>
            {testing ? 'Testing…' : 'Test configuration'}
          </button>
          <button className="primary" disabled={busy || (enabled && !tested)} onClick={() => void save()}>
            {busy ? 'Saving…' : enabled ? 'Save & enable DNS' : 'Save'}
          </button>
          {testResult && (
            <span className="small" style={{ color: testResult.startsWith('✓') ? 'var(--green)' : 'var(--red)' }}>
              {testResult}
            </span>
          )}
          {!configurationComplete && enabled && <span className="small muted">Fill in steps 1–4 first.</span>}
          {!tested && configurationComplete && !testing && <span className="small muted">Test the current values before saving.</span>}
        </div>
      </DnsStep>

      {dns.active && (
        <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
          <div className="spread" style={{ alignItems: 'center' }}>
            <div>
              <strong>DNS synchronization</strong>
              {reconciliation && (
                <span
                  className={`badge ${reconciliation.ok ? 'running' : 'stopped'}`}
                  style={{ marginLeft: 8 }}
                >
                  {reconciliation.ok ? 'Healthy' : 'Errors'}
                </span>
              )}
            </div>
            <button onClick={() => void reconcile()} disabled={syncing}>
              {syncing ? 'Syncing…' : 'Sync DNS now'}
            </button>
          </div>
          {!reconciliation && (
            <div className="small muted" style={{ marginTop: 8 }}>
              No synchronization has run since the manager started.
            </div>
          )}
          {reconciliation && (
            <div className="small" style={{ marginTop: 8 }}>
              <div className="muted">
                Last run {new Date(reconciliation.lastRun).toLocaleString()}
                {reconciliation.publicIp ? ` · public IP ${reconciliation.publicIp}` : ''}
              </div>
              <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {reconciliation.records.map((record) => (
                  <div
                    key={`${record.type}:${record.serverId ?? record.name}`}
                    style={{ color: record.ok ? 'var(--green)' : 'var(--red)' }}
                  >
                    {record.ok ? '✓' : '✗'} {record.type}{' '}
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

      <div className="small muted dns-note" style={{ marginTop: 18 }}>
        <strong>Doesn&apos;t connect from your own network?</strong> If the domain works for players outside your
        network but times out for anyone on the same LAN as this host, that&apos;s <strong>NAT hairpinning</strong>: a
        router limitation, not a DNS problem FSM can fix. See the README&apos;s{' '}
        <span className="mono">Troubleshooting</span> section. Turn on NAT loopback/reflection on your router if it
        supports it, or add one local DNS override for the generated host record. It&apos;s shared by every server, so
        one override fixes them all.
      </div>
    </div>
  );
}

/** One numbered step of setting up DNS. */
function DnsStep({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section className="dns-step" aria-label={title}>
      <h3>
        <span className="dns-step-n">{n}</span>
        {title}
      </h3>
      <div className="dns-step-body">{children}</div>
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
        Set a base domain to preview the DNS records that will be created.
      </div>
    );
  }
  const host = derivedHostRecord(base);
  return (
    <div className="small muted" style={{ margin: '4px 0 12px', lineHeight: 1.7 }}>
      <div>
        <strong>Preview</strong> (updates as you type):
      </div>
      <div>
        A record <span className="mono">{host}</span> → your public IP
      </div>
      <div>
        Example server <span className="mono">factory1</span> connects to{' '}
        <span className="mono">factory1.{base}</span>
      </div>
      <div>
        via SRV <span className="mono">_factorio._udp.factory1.{base}</span> →{' '}
        <span className="mono">{host}:34197</span>
      </div>
    </div>
  );
}
