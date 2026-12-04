import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { GlobalDefaults, ServerConfig } from '../types';
import { toastError, toastSuccess } from '../ui';
import { ConfigEditor, configKey, configProblem, SaveButtons, tidyConfig, type ConfigPart } from './ConfigEditor';

interface Saved {
  config: ServerConfig;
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
  };
}

/** The settings every server starts from, in the same editor as a template's or a server's. */
export function GlobalServerSettings({ focus, only }: { focus?: string | null; only?: ConfigPart }) {
  const [saved, setSaved] = useState<Saved | null>(null);
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const s = await loadGlobals();
      setSaved(s);
      setConfig(s.config);
    } catch (err) {
      toastError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const configDirty = !!saved && !!config && configKey(config) !== configKey(saved.config);
  const problem = config ? configProblem(config) : null;

  const save = async () => {
    if (!saved || !config) return;
    setSaving(true);
    try {
      const was = tidyConfig(saved.config);
      const now = tidyConfig(config);
      const { settings, whitelist, adminlist, ...scalars } = now;
      const changed = Object.fromEntries(
        Object.entries(scalars).filter(([k, v]) => (was as Record<string, unknown>)[k] !== v),
      ) as Partial<GlobalDefaults>;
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
  };

  return (
    <>
      <ConfigEditor
        scope="global"
        config={config}
        base={null}
        raw
        focus={focus}
        only={only}
        actions={<SaveButtons dirty={configDirty} saving={saving} problem={problem} onSave={() => void save()} onUndo={undo} />}
        onChange={setConfig}
      />
    </>
  );
}
