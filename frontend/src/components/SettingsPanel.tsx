import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { DnsSettings, GlobalDefaults, Server } from '../types';
import type { AdvancedSettingsResult } from '../api';
import { run, toast } from '../ui';
import { AdvancedSettings } from './AdvancedSettings';
import { WhitelistPanel } from './WhitelistPanel';
import { ImageUpdateSchedulePanel } from './ImageUpdateSchedulePanel';
import { DnsNamePreview } from './DnsNamePreview';
import { OverridableField } from './OverridableField';
import { askConfirm } from './ConfirmHost';

export function SettingsPanel({
  server,
  onChanged,
  onDeleted,
  section,
}: {
  server: Server;
  onChanged: () => void;
  onDeleted: () => void;
  section?: string | null;
}) {
  const [name, setName] = useState(server.name);
  const [subdomain, setSubdomain] = useState(server.subdomain);
  const [description, setDescription] = useState(server.description);
  const [dns, setDns] = useState<DnsSettings | null>(null);
  const [defaults, setDefaults] = useState<GlobalDefaults | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.getDns().then((r) => setDns(r.dns)).catch(() => {});
    api.getGlobalDefaults().then((r) => setDefaults(r.defaults)).catch(() => {});
  }, []);

  const backupHeading = useRef<HTMLHeadingElement>(null);
  const defaultsLoaded = defaults != null;
  useEffect(() => {
    if (section === 'backups' && defaultsLoaded) backupHeading.current?.focus();
  }, [section, defaultsLoaded]);

  // Per-field override: editing commits an override, the reset button re-inherits.
  const commit = (patch: Record<string, unknown>) =>
    run(() => api.updateServer(server.id, patch), 'Saved').then((ok) => ok && onChanged());
  const reset = (setting: string) =>
    run(() => api.resetServerSetting(server.id, setting), 'Reset to the default').then(
      (ok) => ok && onChanged(),
    );

  const [inherited, setInherited] = useState<AdvancedSettingsResult['inherited']>();
  useEffect(() => {
    api.getSettings(server.id).then((r) => setInherited(r.inherited)).catch(() => {});
  }, [server.id, server.updatedAt]);
  /** Where a setting comes from when the server doesn't set it. */
  const inheritedFrom = (key: 'maxPlayers' | 'autoBackup' | 'backupIntervalMinutes' | 'backupKeep') => {
    const i = inherited?.[key];
    return { globalValue: key === 'autoBackup' ? (i ? i.value === 1 : defaults![key]) : (i?.value ?? defaults![key]), from: i?.from };
  };

  const running = server.status === 'running';

  const save = async () => {
    setBusy(true);
    const patch: Record<string, unknown> = {
      name,
      subdomain,
      description,
    };
    const ok = await run(() => api.updateServer(server.id, patch), 'Settings saved');
    if (ok && server.autoRestart && running) {
      toast('Auto-restarting the server to apply changes…', 'info');
    }
    setBusy(false);
    onChanged();
  };

  const remove = async () => {
    const yes = await askConfirm({
      title: `Delete server "${server.name}"?`, body: 'This removes the container, DNS record, ports and all data.', confirmLabel: 'Delete server',
    });
    if (!yes) return;
    const ok = await run(() => api.deleteServer(server.id), 'Server deleted');
    if (ok) onDeleted();
  };

  return (
    <>
      <div className="panel">
        <h2>Settings</h2>
        <label>Name</label>
        <input value={name} onChange={(e) => setName(e.target.value)} />

        <label>Subdomain (changing this updates the SRV record)</label>
        <input value={subdomain} onChange={(e) => setSubdomain(e.target.value.toLowerCase())} />
        <DnsNamePreview
          subdomain={subdomain}
          baseDomain={dns?.baseDomain}
          enabled={dns?.enabled ?? false}
        />

        {defaults && (
          <div style={{ marginTop: 14 }}>
            <OverridableField
              label="Max players (0 = unlimited)"
              kind="number"
              min={0}
              value={server.maxPlayers}
              {...inheritedFrom('maxPlayers')}
              overridden={server.overrides.maxPlayers}
              onCommit={(v) => void commit({ maxPlayers: v })}
              onReset={() => void reset('maxPlayers')}
            />
          </div>
        )}

        <label>Description</label>
        <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />

        <label>Factorio version</label>
        <div className="mono">{server.factorioTag || 'stable'}</div>
        <div className="small muted info-note">
          {server.modpackMounted
            ? 'Set by its Server Template.'
            : 'This server has no Server Template. To change the version, apply one on the Mods tab.'}
        </div>

        <div style={{ marginTop: 14 }}>
          {defaults && (
            <OverridableField
              label="Auto-restart on settings change"
              kind="bool"
              value={server.autoRestart}
              globalValue={defaults.autoRestart}
              overridden={server.overrides.autoRestart}
              onCommit={(v) =>
                void run(() => api.updateServer(server.id, { autoRestart: v }), 'Saved').then(
                  (ok) => ok && onChanged(),
                )
              }
              onReset={() =>
                void run(() => api.resetServerSetting(server.id, 'autoRestart'), 'Reset to global default').then(
                  (ok) => ok && onChanged(),
                )
              }
            />
          )}
          <div className="small muted" style={{ marginTop: 4 }}>
            When on, saving a change that needs a restart (version/tag, server settings, mods,
            whitelist) automatically restarts the server if it's running — otherwise changes apply on
            the next manual start.
          </div>
        </div>

        <div style={{ marginTop: 14 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: 0 }}>
            <input
              type="checkbox"
              style={{ width: 'auto' }}
              checked={server.dnsEnabled}
              onChange={(e) =>
                void run(
                  () => api.updateServer(server.id, { dnsEnabled: e.target.checked }),
                  e.target.checked ? 'DNS record created' : 'DNS record removed',
                ).then((ok) => ok && onChanged())
              }
            />
            <span style={{ color: 'var(--text)' }}>Publish this server in DNS</span>
          </label>
          <div className="small muted" style={{ marginTop: 4 }}>
            {server.dnsEnabled
              ? 'Players connect by hostname. Turning this off removes this server\'s Cloudflare record immediately; the server keeps running and stays reachable at its IP:port.'
              : 'This server is excluded from Cloudflare — players connect by IP:port. Other servers are unaffected.'}{' '}
            Only has an effect while DNS is configured on the Servers dashboard.
          </div>
        </div>

        <div className="small muted" style={{ marginTop: 12 }}>
          Factorio.com credentials (mods & public listing) are a global setting on the Servers
          dashboard — {server.hasFactorioCredentials ? 'currently set' : 'not set yet'}.
        </div>

        <div className="row" style={{ marginTop: 16 }}>
          <button className="primary" disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save settings'}
          </button>
          <span className="small muted" style={{ alignSelf: 'center' }}>
            Name/description apply on next start.
          </span>
        </div>
      </div>

      <ImageUpdateSchedulePanel key={server.id} id={server.id} />

      <AdvancedSettings serverId={server.id} focusAutosaves={section === 'autosaves'} />

      {defaults && <section className="panel" aria-labelledby="backup-settings-title">
        <h2 id="backup-settings-title" ref={backupHeading} tabIndex={-1}>Backup settings</h2>
        <div style={{ maxWidth: 480 }}>
          <OverridableField
            label="Scheduled backups"
            kind="bool"
            value={server.autoBackup}
            {...inheritedFrom('autoBackup')}
            overridden={server.overrides.autoBackup}
            onCommit={(v) => void commit({ autoBackup: v })}
            onReset={() => void reset('autoBackup')}
          />
          <OverridableField
            label="Every (minutes)"
            kind="number"
            min={5}
            value={server.backupIntervalMinutes}
            {...inheritedFrom('backupIntervalMinutes')}
            overridden={server.overrides.backupIntervalMinutes}
            onCommit={(v) => void commit({ backupIntervalMinutes: v })}
            onReset={() => void reset('backupIntervalMinutes')}
          />
          <OverridableField
            label="Scheduled backups to keep"
            kind="number"
            min={1}
            value={server.backupKeep}
            {...inheritedFrom('backupKeep')}
            overridden={server.overrides.backupKeep}
            onCommit={(v) => void commit({ backupKeep: v })}
            onReset={() => void reset('backupKeep')}
          />
        </div>
      </section>}

      <WhitelistPanel
        title="Player whitelist"
        description="Only these Factorio usernames may join this server (in addition to the global whitelist and its template's). Applies on next start/restart."
        load={async () => (await api.getWhitelist(server.id)).whitelist}
        loadInherited={async () => (await api.getWhitelist(server.id)).inherited ?? []}
        save={async (names) => (await api.setWhitelist(server.id, names)).whitelist}
      />

      <WhitelistPanel
        title="Server admins"
        description="These Factorio usernames are admins on this server (in addition to the global admin list and its template's). Applies on next start/restart."
        addLabel="Add user to admin list"
        saveLabel="Save admin list"
        hint={(n) => (n === 0 ? 'No admins set.' : `${n} admin${n === 1 ? '' : 's'}.`)}
        load={async () => (await api.getAdminlist(server.id)).adminlist}
        loadInherited={async () => (await api.getAdminlist(server.id)).inherited ?? []}
        save={async (names) => (await api.setAdminlist(server.id, names)).adminlist}
      />

      <div className="panel" style={{ borderColor: 'var(--red)' }}>
        <h2 style={{ color: 'var(--red)' }}>Danger zone</h2>
        <div className="spread">
          <span className="muted small">
            Permanently delete this server, its container, DNS record, port allocation and data.
          </span>
          <button className="danger" onClick={() => void remove()}>
            Delete server
          </button>
        </div>
      </div>
    </>
  );
}
