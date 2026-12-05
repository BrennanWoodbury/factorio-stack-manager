import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { GlobalDefaults, Modpack } from '../types';
import { run, toastError } from '../ui';
import { SaveButtons } from './ConfigEditor';
import { PanelHead } from './Panel';
import { Loading } from './Loading';

type NewServers = Pick<GlobalDefaults, 'modpackId'>;

/** The Server Template a new server starts with. Its World Gen Preset is that template's default. */
export function NewServersPanel() {
  const [saved, setSaved] = useState<NewServers | null>(null);
  const [newServers, setNewServers] = useState<NewServers | null>(null);
  const [modpacks, setModpacks] = useState<Modpack[]>([]);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const [{ defaults: d }, mp] = await Promise.all([api.getGlobalDefaults(), api.listModpacks()]);
      const now = { modpackId: d.modpackId };
      setSaved(now);
      setNewServers(now);
      setModpacks(mp.modpacks.filter((p) => p.published !== false));
    } catch (err) {
      toastError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!newServers) return <Loading panel />;
  const dirty = JSON.stringify(newServers) !== JSON.stringify(saved);
  const save = async () => {
    setSaving(true);
    if (await run(() => api.setGlobalDefaults(newServers), 'Saved')) await load();
    setSaving(false);
  };

  return (
    <div className="panel">
      <PanelHead
        title="Defaults for new servers"
        note="The Server Template a new server starts with, such as from Quick start. Its world starts from that template's default World Gen Preset, set on the template's World Gen Presets tab. You can still pick others while making one."
        actions={<SaveButtons dirty={dirty} saving={saving} onSave={() => void save()} onUndo={() => setNewServers(saved)} />}
      />
      <label htmlFor="default-template">Default Server Template</label>
      <select
        id="default-template"
        value={newServers.modpackId ?? ''}
        onChange={(e) => setNewServers({ modpackId: e.target.value || null })}
        style={{ maxWidth: 320 }}
      >
        <option value="">None</option>
        {modpacks.map((m) => (
          <option key={m.id} value={m.id}>{m.name}</option>
        ))}
      </select>
    </div>
  );
}
