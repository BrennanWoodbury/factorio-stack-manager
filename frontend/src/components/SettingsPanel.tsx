import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { DnsSettings, GlobalDefaults, Server } from '../types';
import { run, toast } from '../ui';
import { useFactorioSettings } from '../useFactorioSettings';
import { AutosaveFields } from './AutosaveFields';
import { AdvancedSettings } from './AdvancedSettings';
import { WhitelistPanel } from './WhitelistPanel';
import { FactorioTagSelect } from './FactorioTagSelect';
import { ImageUpdateSchedulePanel } from './ImageUpdateSchedulePanel';
import { DnsNamePreview } from './DnsNamePreview';
import { OverridableField } from './OverridableField';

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
  const factorio = useFactorioSettings(server.id);
  const [name, setName] = useState(server.name);
  const [subdomain, setSubdomain] = useState(server.subdomain);
  const [maxPlayers, setMaxPlayers] = useState(server.maxPlayers);
  const [description, setDescription] = useState(server.description);
  const [factorioImageRepository, setFactorioImageRepository] = useState(server.factorioImageRepository);
  const [factorioTag, setFactorioTag] = useState(server.factorioTag);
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
    run(() => api.resetServerSetting(server.id, setting), 'Reset to global default').then(
      (ok) => ok && onChanged(),
    );

  const running = server.status === 'running';

  const save = async () => {
    setBusy(true);
    const patch: Record<string, unknown> = {
      name,
      subdomain,
      maxPlayers,
      description,
      factorioImageRepository,
      factorioTag,
    };
    const ok = await run(() => api.updateServer(server.id, patch), 'Settings saved');
    if (ok && server.autoRestart && running) {
      toast('Auto-restarting the server to apply changes…', 'info');
    }
    setBusy(false);
    onChanged();
  };

  const remove = async () => {
    if (!confirm(`Delete server "${server.name}"? This removes the container, DNS record, ports and all data.`))
      return;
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

        <label>Max players (0 = unlimited)</label>
        <input type="number" min={0} value={maxPlayers} onChange={(e) => setMaxPlayers(Number(e.target.value))} />

        <label>Description</label>
        <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />

        <FactorioTagSelect
          repository={factorioImageRepository}
          defaultRepository={server.defaultFactorioImageRepository}
          onRepositoryChange={setFactorioImageRepository}
          tag={factorioTag}
          onTagChange={setFactorioTag}
        />
        <div className="small muted" style={{ marginTop: 4 }}>
          Configured image: <span className="mono">{server.factorioImage ?? 'the default image'}</span>.
          The image is pulled (checking for updates) on every start/restart.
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
            When on, saving a change that needs a restart (image, server settings, mods,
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
            Name/players/description apply on next start.
          </span>
        </div>
      </div>

      <ImageUpdateSchedulePanel key={server.id} id={server.id} />

      {factorio.loaded && <AdvancedSettings factorio={factorio} />}

      {(defaults || factorio.loaded) && <section className="panel" aria-labelledby="backup-settings-title">
        <h2 id="backup-settings-title" ref={backupHeading} tabIndex={-1}>Backups and autosaves</h2>
        {defaults && <div style={{ maxWidth: 480 }}>
          <OverridableField
            label="Scheduled backups"
            kind="bool"
            value={server.autoBackup}
            globalValue={defaults.autoBackup}
            overridden={server.overrides.autoBackup}
            onCommit={(v) => void commit({ autoBackup: v })}
            onReset={() => void reset('autoBackup')}
          />
          <OverridableField
            label="Every (minutes)"
            kind="number"
            min={5}
            value={server.backupIntervalMinutes}
            globalValue={defaults.backupIntervalMinutes}
            overridden={server.overrides.backupIntervalMinutes}
            onCommit={(v) => void commit({ backupIntervalMinutes: v })}
            onReset={() => void reset('backupIntervalMinutes')}
          />
          <OverridableField
            label="Scheduled backups to keep"
            kind="number"
            min={1}
            value={server.backupKeep}
            globalValue={defaults.backupKeep}
            overridden={server.overrides.backupKeep}
            onCommit={(v) => void commit({ backupKeep: v })}
            onReset={() => void reset('backupKeep')}
          />
        </div>}
        {factorio.loaded && <form onSubmit={e => {
          e.preventDefault();
          void run(() => factorio.save(factorio.autosaves), 'Autosave settings saved');
        }}>
          <AutosaveFields settings={factorio} focusInterval={section === 'autosaves'} />
          <button type="submit" className="primary" style={{ marginTop: 12 }} disabled={factorio.saving || !Object.keys(factorio.autosaves.edits).length}>
            Save autosaves
          </button>
        </form>}
      </section>}

      <WhitelistPanel
        title="Player whitelist"
        description="Only these Factorio usernames may join this server (in addition to the global whitelist). Applies on next start/restart."
        load={async () => (await api.getWhitelist(server.id)).whitelist}
        save={async (names) => (await api.setWhitelist(server.id, names)).whitelist}
      />

      <WhitelistPanel
        title="Server admins"
        description="These Factorio usernames are admins on this server (in addition to the global admin list). Applies on next start/restart."
        addLabel="Add user to admin list"
        saveLabel="Save admin list"
        hint={(n) => (n === 0 ? 'No admins set.' : `${n} admin${n === 1 ? '' : 's'}.`)}
        load={async () => (await api.getAdminlist(server.id)).adminlist}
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
