import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { DnsSettings, GlobalDefaults, Server } from '../types';
import type { AdvancedSettingsResult } from '../api';
import { run } from '../ui';
import { AdvancedSettings } from './AdvancedSettings';
import { WhitelistPanel } from './WhitelistPanel';
import { ImageUpdateSchedulePanel } from './ImageUpdateSchedulePanel';
import { DnsNamePreview } from './DnsNamePreview';
import { OverridableField } from './OverridableField';
import { askConfirm } from './ConfirmHost';
import { useDnsActive } from '../useDnsActive';

export function SettingsPanel({
  server,
  onChanged,
  onDeleted,
  section,
  newServer = false,
}: {
  server: Server;
  onChanged: () => void;
  onDeleted: () => void;
  section?: string | null;
  /** A server still being set up: only the settings it will start with. */
  newServer?: boolean;
}) {
  const [name, setName] = useState(server.name);
  const [subdomain, setSubdomain] = useState(server.subdomain);
  const [description, setDescription] = useState(server.description);
  const [dns, setDns] = useState<DnsSettings | null>(null);
  const dnsOn = useDnsActive();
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


  const save = async () => {
    setBusy(true);
    const patch: Record<string, unknown> = {
      name,
      subdomain,
      description,
    };
    await run(() => api.updateServer(server.id, patch), 'Settings saved');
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
        {newServer && (
          <div className="small muted info-note">
            Each setting starts from its template or the global defaults. Change one to set it for this server only.
          </div>
        )}
        {!newServer && <label>Name</label>}
        {!newServer && <input value={name} onChange={(e) => setName(e.target.value)} />}

        {dnsOn && !newServer && (
          <>
            <label>Subdomain (optional; changing it updates the DNS record)</label>
            <input value={subdomain} onChange={(e) => setSubdomain(e.target.value.toLowerCase())} placeholder="none" />
            <DnsNamePreview
              subdomain={subdomain}
              baseDomain={dns?.baseDomain}
              enabled={dns?.enabled ?? false}
            />
          </>
        )}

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

        {!newServer && (
          <>
            <label>Description</label>
            <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />

            <label>Factorio version</label>
            <div className="mono">{server.factorioTag || 'stable'}</div>
            <div className="small muted info-note">
              {server.modpackMounted
                ? 'Set by its Server Template.'
                : 'This server has no Server Template. To change the version, apply one on the Mods tab.'}
            </div>
          </>
        )}

        <div style={{ marginTop: 14 }}>
          {defaults &&
            (
              [
                ['autoRestart', 'Auto-restart on settings change'],
                ['autoRestartTemplates', 'Auto-restart for new template versions'],
                ['autoRestartUpdates', 'Auto-restart for game updates'],
              ] as const
            ).map(([key, label]) => (
              <OverridableField
                key={key}
                label={label}
                kind="bool"
                value={server[key]}
                globalValue={defaults[key]}
                overridden={server.overrides[key]}
                onCommit={(v) => void commit({ [key]: v })}
                onReset={() => void reset(key)}
              />
            ))}
          <div className="small muted" style={{ marginTop: 4 }}>
            An empty server restarts right away. If players are online, they get a 5-minute countdown in chat.
          </div>
        </div>

        {dnsOn && !newServer && <div style={{ marginTop: 14 }}>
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
              : 'This server is excluded from Cloudflare — players connect by IP:port. Other servers are unaffected.'}
          </div>
        </div>}

        {!newServer && (
          <>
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
          </>
        )}
      </div>

      {!newServer && <ImageUpdateSchedulePanel key={server.id} id={server.id} />}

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

      {!newServer && <div className="panel" style={{ borderColor: 'var(--red)' }}>
        <h2 style={{ color: 'var(--red)' }}>Danger zone</h2>
        <div className="spread">
          <span className="muted small">
            Permanently delete this server, its container, DNS record, port allocation and data.
          </span>
          <button className="danger" onClick={() => void remove()}>
            Delete server
          </button>
        </div>
      </div>}
    </>
  );
}
