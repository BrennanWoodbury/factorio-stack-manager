import { useEffect, useState } from 'react';
import { api } from '../api';
import type { DnsSettings, Server } from '../types';
import { run } from '../ui';
import { ImageUpdateSchedulePanel } from './ImageUpdateSchedulePanel';
import { DnsNamePreview } from './DnsNamePreview';
import { askConfirm } from './ConfirmHost';
import { SaveChangesBar } from './ConfigEditor';
import { useDnsActive } from '../useDnsActive';

/** A server's name, address, image updates and deleting it. Its game settings are on Config. */
export function ServerGeneralTab({ server, onChanged, onDeleted }: {
  server: Server;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const saved = { name: server.name, subdomain: server.subdomain, description: server.description };
  const [form, setForm] = useState(saved);
  const [dns, setDns] = useState<DnsSettings | null>(null);
  const dnsOn = useDnsActive();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.getDns().then((r) => setDns(r.dns)).catch(() => {});
  }, []);
  // Show what was saved, once it has been.
  useEffect(() => {
    setForm({ name: server.name, subdomain: server.subdomain, description: server.description });
  }, [server.name, server.subdomain, server.description]);

  const dirty = form.name !== saved.name || form.subdomain !== saved.subdomain || form.description !== saved.description;
  const problem = form.name.trim() ? null : 'The server needs a name.';

  const save = async () => {
    setSaving(true);
    const patch: Record<string, unknown> = { name: form.name, description: form.description };
    if (form.subdomain !== saved.subdomain) patch.subdomain = form.subdomain;
    if (await run(() => api.updateServer(server.id, patch), 'Saved')) onChanged();
    setSaving(false);
  };

  const remove = async () => {
    const yes = await askConfirm({
      title: `Delete server "${server.name}"?`, body: 'This removes the container, DNS record, ports and all data.', confirmLabel: 'Delete server',
    });
    if (!yes) return;
    if (await run(() => api.deleteServer(server.id), 'Server deleted')) onDeleted();
  };

  return (
    <>
      <SaveChangesBar dirty={dirty} saving={saving} problem={problem} onSave={() => void save()} onUndo={() => setForm(saved)} />
      <div className="panel">
        <h2>Server</h2>
        <label htmlFor="server-name">Name</label>
        <input id="server-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />

        <label htmlFor="server-description">Description</label>
        <textarea id="server-description" rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        <div className="small muted">The name and description reach the game at its next start.</div>

        {dnsOn && (
          <>
            <label htmlFor="server-subdomain">Subdomain (optional; changing it updates the DNS record)</label>
            <input id="server-subdomain" value={form.subdomain} onChange={(e) => setForm({ ...form, subdomain: e.target.value.toLowerCase() })} placeholder="none" />
            <DnsNamePreview subdomain={form.subdomain} baseDomain={dns?.baseDomain} enabled={dns?.enabled ?? false} />
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 14 }}>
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
                ? "Players connect by hostname. Turning this off removes this server's Cloudflare record right away; the server keeps running and stays reachable at its IP:port."
                : 'This server is left out of Cloudflare, so players connect by IP:port. Other servers are unaffected.'}
            </div>
          </>
        )}

        <label>Factorio version</label>
        <div className="mono">{server.factorioTag || 'stable'}</div>
        <div className="small muted info-note">
          {server.modpackMounted
            ? 'Set by its Server Template.'
            : 'This server has no Server Template. To change the version, apply one on the Mods tab.'}
        </div>
      </div>

      <ImageUpdateSchedulePanel key={server.id} id={server.id} />

      <div className="panel" style={{ borderColor: 'var(--red)' }}>
        <h2 style={{ color: 'var(--red)' }}>Danger zone</h2>
        <div className="spread">
          <span className="muted small">Permanently delete this server, its container, DNS record, port allocation and data.</span>
          <button className="danger" onClick={() => void remove()}>
            Delete server
          </button>
        </div>
      </div>
    </>
  );
}
