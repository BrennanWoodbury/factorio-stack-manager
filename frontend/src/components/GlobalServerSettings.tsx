import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { GlobalDefaults, MapGenTemplate, Modpack, ServerConfig } from '../types';
import { toastError, toastSuccess } from '../ui';
import { ConfigEditor, configKey, configProblem, SaveChangesBar, tidyConfig } from './ConfigEditor';
import { PresetOptions } from './PresetOptions';

type NewServers = Pick<GlobalDefaults, 'modpackId' | 'mapTemplateId'>;

interface Saved {
  config: ServerConfig;
  newServers: NewServers;
}

async function loadGlobals(): Promise<Saved> {
  const [{ defaults: d }, { settings }, { whitelist }, { adminlist }] = await Promise.all([
    api.getGlobalDefaults(),
    api.getGlobalAdvancedSettings(),
    api.getGlobalWhitelist(),
    api.getGlobalAdminlist(),
  ]);
  return {
    config: {
      maxPlayers: d.maxPlayers,
      autoBackup: d.autoBackup,
      backupIntervalMinutes: d.backupIntervalMinutes,
      backupKeep: d.backupKeep,
      autoRestart: d.autoRestart,
      autoRestartTemplates: d.autoRestartTemplates,
      autoRestartUpdates: d.autoRestartUpdates,
      settings,
      whitelist,
      adminlist,
    },
    newServers: { modpackId: d.modpackId, mapTemplateId: d.mapTemplateId },
  };
}

/** The settings every server starts from, in the same editor as a template's or a server's. */
export function GlobalServerSettings({ focus }: { focus?: string | null }) {
  const [saved, setSaved] = useState<Saved | null>(null);
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [newServers, setNewServers] = useState<NewServers | null>(null);
  const [modpacks, setModpacks] = useState<Modpack[]>([]);
  const [presets, setPresets] = useState<MapGenTemplate[]>([]);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const [s, mp, tp] = await Promise.all([loadGlobals(), api.listModpacks(), api.listMapGenTemplates()]);
      setSaved(s);
      setConfig(s.config);
      setNewServers(s.newServers);
      setModpacks(mp.modpacks.filter((p) => p.published !== false));
      setPresets(tp.templates);
    } catch (err) {
      toastError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const configDirty = !!saved && !!config && configKey(config) !== configKey(saved.config);
  const newDirty = !!saved && !!newServers && JSON.stringify(newServers) !== JSON.stringify(saved.newServers);
  const problem = config ? configProblem(config) : null;

  const save = async () => {
    if (!saved || !config || !newServers) return;
    setSaving(true);
    try {
      const was = tidyConfig(saved.config);
      const now = tidyConfig(config);
      const { settings, whitelist, adminlist, ...scalars } = now;
      const changed = Object.fromEntries(
        Object.entries(scalars).filter(([k, v]) => (was as Record<string, unknown>)[k] !== v),
      ) as Partial<GlobalDefaults>;
      if (newDirty) Object.assign(changed, newServers);
      if (Object.keys(changed).length > 0) await api.setGlobalDefaults(changed);
      if (JSON.stringify(settings ?? {}) !== JSON.stringify(was.settings ?? {})) await api.setGlobalAdvancedSettings(settings ?? {});
      if (JSON.stringify(whitelist ?? []) !== JSON.stringify(was.whitelist ?? [])) await api.setGlobalWhitelist(whitelist ?? []);
      if (JSON.stringify(adminlist ?? []) !== JSON.stringify(was.adminlist ?? [])) await api.setGlobalAdminlist(adminlist ?? []);
      toastSuccess('Saved. Servers that use these get them at their next start.');
      await load();
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const undo = () => {
    setConfig(saved?.config ?? null);
    setNewServers(saved?.newServers ?? null);
  };

  return (
    <>
      <SaveChangesBar dirty={configDirty || newDirty} saving={saving} problem={problem} onSave={() => void save()} onUndo={undo} />
      {newServers && (
        <div className="panel">
          <h2>New servers</h2>
          <div className="small muted info-note">What a new server starts with. You can still pick others while making one.</div>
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
      )}
      <ConfigEditor scope="global" config={config} base={null} raw focus={focus} onChange={setConfig} />
    </>
  );
}
