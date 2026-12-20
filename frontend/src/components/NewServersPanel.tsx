import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { GlobalDefaults, Modpack } from '../types';
import { run } from '../ui';
import { SaveButtons } from './ConfigEditor';
import { PanelHead } from './Panel';
import { Loading } from './Loading';
import { t } from '../i18n';

type NewServers = Pick<GlobalDefaults, 'modpackId'>;

/** The Server Template a new server starts with. Its World Gen Preset is that template's default. */
export function NewServersPanel() {
  const [saved, setSaved] = useState<NewServers | null>(null);
  const [newServers, setNewServers] = useState<NewServers | null>(null);
  const [modpacks, setModpacks] = useState<Modpack[]>([]);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    await run(async () => {
      const [{ defaults: d }, mp] = await Promise.all([api.getGlobalDefaults(), api.listModpacks()]);
      const now = { modpackId: d.modpackId };
      setSaved(now);
      setNewServers(now);
      setModpacks(mp.modpacks.filter((p) => p.published !== false));
    });
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!newServers) return <Loading panel />;
  const dirty = JSON.stringify(newServers) !== JSON.stringify(saved);
  const save = async () => {
    setSaving(true);
    if (await run(() => api.setGlobalDefaults(newServers), t('new_servers_panel.saved'))) await load();
    setSaving(false);
  };

  return (
    <div className="panel">
      <PanelHead
        title={t('new_servers_panel.defaults_for_new_servers')}
        note={t('new_servers_panel.the_server_template_a_new_server')}
        actions={<SaveButtons dirty={dirty} saving={saving} onSave={() => void save()} onUndo={() => setNewServers(saved)} />}
      />
      <label htmlFor="default-template">{t('new_servers_panel.default_server_template')}</label>
      <select
        id="default-template"
        value={newServers.modpackId ?? ''}
        onChange={(e) => setNewServers({ modpackId: e.target.value || null })}
        style={{ maxWidth: 320 }}
      >
        {!newServers.modpackId && <option value="">{t('new_servers_panel.none')}</option>}
        {modpacks.map((m) => (
          <option key={m.id} value={m.id}>{m.name}</option>
        ))}
      </select>
    </div>
  );
}
