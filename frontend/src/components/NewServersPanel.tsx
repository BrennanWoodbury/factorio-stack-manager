import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { GlobalDefaults, MapGenTemplate, Modpack } from '../types';
import { run, toastError } from '../ui';
import { PresetOptions } from './PresetOptions';
import { PanelHead, SaveButtons } from './ConfigEditor';

type NewServers = Pick<GlobalDefaults, 'modpackId' | 'mapTemplateId'>;

/** The Server Template and World Gen Preset a new server starts with. */
export function NewServersPanel() {
  const [saved, setSaved] = useState<NewServers | null>(null);
  const [newServers, setNewServers] = useState<NewServers | null>(null);
  const [modpacks, setModpacks] = useState<Modpack[]>([]);
  const [presets, setPresets] = useState<MapGenTemplate[]>([]);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const [{ defaults: d }, mp, tp] = await Promise.all([api.getGlobalDefaults(), api.listModpacks(), api.listMapGenTemplates()]);
      const now = { modpackId: d.modpackId, mapTemplateId: d.mapTemplateId };
      setSaved(now);
      setNewServers(now);
      setModpacks(mp.modpacks.filter((p) => p.published !== false));
      setPresets(tp.templates);
    } catch (err) {
      toastError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!newServers) return <div className="panel muted">Loading…</div>;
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
        note="What a new server starts with, such as from Quick start. You can still pick others while making one."
        actions={<SaveButtons dirty={dirty} saving={saving} onSave={() => void save()} onUndo={() => setNewServers(saved)} />}
      />
      <label htmlFor="default-template">Default Server Template</label>
      <select
        id="default-template"
        value={newServers.modpackId ?? ''}
        onChange={(e) => {
          // Keep the preset's name, in the new template.
          const modpackId = e.target.value || null;
          const was = presets.find((t) => t.id === newServers.mapTemplateId);
          const same = presets.find((t) => t.modpackId === modpackId && t.name === was?.name);
          // A global preset works with every template.
          const keep = !was || was.modpackId === null;
          setNewServers({ modpackId, mapTemplateId: keep ? newServers.mapTemplateId : (same?.id ?? null) });
        }}
        style={{ maxWidth: 320 }}
      >
        <option value="">None</option>
        {modpacks.map((m) => (
          <option key={m.id} value={m.id}>{m.name}</option>
        ))}
      </select>

      <label htmlFor="default-preset" style={{ marginTop: 12 }}>Default World Gen Preset</label>
      <select
        id="default-preset"
        value={newServers.mapTemplateId ?? ''}
        onChange={(e) => setNewServers({ ...newServers, mapTemplateId: e.target.value || null })}
        style={{ maxWidth: 320 }}
      >
        <option value="">None (game defaults)</option>
        <PresetOptions presets={presets} templateId={newServers.modpackId} />
      </select>
    </div>
  );
}
