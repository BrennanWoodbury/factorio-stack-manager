import { useEffect, useState } from 'react';
import { api } from '../api';
import type { DnsSettings, Server } from '../types';
import { run } from '../ui';
import { DnsNamePreview } from './DnsNamePreview';
import { askConfirm } from './ConfirmHost';
import { SaveButtons } from './ConfigEditor';
import { Panel, PanelHead } from './Panel';
import { ApplyModpack, FollowTemplate } from './ApplyModpack';
import { useDnsActive } from '../useDnsActive';
import { Button, ButtonLink } from './Button';
import { Checkbox } from './Checkbox';
import { t } from '../i18n';

/** A server's name, address and deleting it. Its game settings are on Config. */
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
  const problem = form.name.trim() ? null : t('server_general_tab.the_server_needs_a_name');

  const save = async () => {
    setSaving(true);
    const patch: Record<string, unknown> = { name: form.name, description: form.description };
    if (form.subdomain !== saved.subdomain) patch.subdomain = form.subdomain;
    if (await run(() => api.updateServer(server.id, patch), t('server_general_tab.saved'))) onChanged();
    setSaving(false);
  };

  const remove = async () => {
    const yes = await askConfirm({
      title: t('server_general_tab.delete_server_name', { name: server.name }), body: t('server_general_tab.this_removes_the_container_dns_record'), confirmLabel: t('server_general_tab.delete_server'),
    });
    if (!yes) return;
    if (await run(() => api.deleteServer(server.id), t('server_general_tab.server_deleted'))) onDeleted();
  };

  return (
    <>
      <div className="panel">
        <PanelHead title={t('server_general_tab.server')} actions={<SaveButtons dirty={dirty} saving={saving} problem={problem} onSave={() => void save()} onUndo={() => setForm(saved)} />} />
        <label htmlFor="server-name">{t('server_general_tab.name')}</label>
        <input id="server-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />

        <label htmlFor="server-description">{t('server_general_tab.description')}</label>
        <textarea id="server-description" rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        <div className="small muted">{t('server_general_tab.the_name_and_description_reach_the')}</div>

        {dnsOn && (
          <>
            <label htmlFor="server-subdomain">{t('server_general_tab.subdomain_optional_changing_it_updates_the')}</label>
            <input id="server-subdomain" value={form.subdomain} onChange={(e) => setForm({ ...form, subdomain: e.target.value.toLowerCase() })} placeholder="none" />
            <DnsNamePreview subdomain={form.subdomain} baseDomain={dns?.baseDomain} enabled={dns?.enabled ?? false} />
            <Checkbox
              className="mt-12"
              checked={server.dnsEnabled}
              label={t('server_general_tab.publish_this_server_in_dns')}
              onChange={(on) =>
                void run(
                  () => api.updateServer(server.id, { dnsEnabled: on }),
                  on ? t('server_general_tab.dns_record_created') : t('server_general_tab.dns_record_removed'),
                ).then((ok) => ok && onChanged())
              }
            />
            <div className="small muted mt-4">
              {server.dnsEnabled
                ? "Players connect by hostname. Turning this off removes this server's Cloudflare record right away; the server keeps running and stays reachable at its IP:port."
                : t('server_general_tab.this_server_is_left_out_of')}
            </div>
          </>
        )}

      </div>

      <Panel
        title={t('server_general_tab.server_template')}
        titleId="server-template-title"
        note={t('server_general_tab.the_template_decides_this_servers_mods')}
      >
        <div className="row items-center gap-12 wrap">
          {server.appliedModpackId && server.templateName
            ? <ButtonLink variant="ghost" href={`/modpacks/${server.appliedModpackId}`}>{server.templateName}</ButtonLink>
            : <span className="muted">{t('server_general_tab.none')}</span>}
          {server.appliedModpackId && server.templateName && !server.modpackMounted && (
            <FollowTemplate serverId={server.id} templateId={server.appliedModpackId} templateName={server.templateName} onApplied={onChanged} />
          )}
        </div>
        <div className="small muted info-note">
          {server.modpackMounted
            ? t('server_general_tab.it_follows_this_template_published_changes')
            : server.appliedModpackId
              ? t('server_general_tab.it_has_its_own_copy_of')
              : t('server_general_tab.it_has_no_server_template_choose')}
        </div>
        <label>{t('server_general_tab.factorio_version')}</label>
        <div className="mono">{server.factorioTag || 'stable'}</div>
        <ApplyModpack serverId={server.id} appliedModpackId={server.appliedModpackId} onApplied={onChanged} />
      </Panel>

      <Panel className="danger-zone" title={<span className="text-red">{t('server_general_tab.danger_zone')}</span>}>
        <div className="spread">
          <span className="muted small">{t('server_general_tab.permanently_delete_this_server_its_container')}</span>
          <Button variant="danger" onClick={() => void remove()}>
            {t('server_general_tab.delete_server')}
          </Button>
        </div>
      </Panel>
    </>
  );
}
