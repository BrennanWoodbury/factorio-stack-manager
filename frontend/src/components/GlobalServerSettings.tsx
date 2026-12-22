import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { GlobalDefaults, ServerConfig } from '../types';
import { toast, toastSuccess, run } from '../ui';
import { changedFields, ConfigEditor, configKey, configProblem, SaveButtons, tidyConfig } from './ConfigEditor';
import { t } from '../i18n';

interface Saved {
  config: ServerConfig;
}

async function loadGlobals(): Promise<Saved> {
  const [{ defaults: d }, { settings }, { whitelist }, { adminlist }, { banlist }] = await Promise.all([
    api.getGlobalDefaults(),
    api.getGlobalAdvancedSettings(),
    api.getGlobalWhitelist(),
    api.getGlobalAdminlist(),
    api.getGlobalBanlist(),
  ]);
  return {
    config: {
      maxPlayers: d.maxPlayers,
      autoRestart: d.autoRestart,
      autoRestartTemplates: d.autoRestartTemplates,
      autoRestartUpdates: d.autoRestartUpdates,
      settings,
      whitelist,
      adminlist,
      banlist,
    },
  };
}

/** The settings every server starts from, in the same editor as a template's or a server's. */
export function GlobalServerSettings({ focus }: { focus?: string | null }) {
  const [saved, setSaved] = useState<Saved | null>(null);
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    await run(async () => {
      const s = await loadGlobals();
      setSaved(s);
      setConfig(s.config);
    });
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const configDirty = !!saved && !!config && configKey(config) !== configKey(saved.config);
  const problem = config ? configProblem(config) : null;

  const save = async () => {
    if (!saved || !config) return;
    setSaving(true);
    const ok = await run(async () => {
      const was = tidyConfig(saved.config);
      const now = tidyConfig(config);
      const { settings, whitelist, adminlist, banlist, ...scalars } = now;
      const changed = Object.fromEntries(
        Object.entries(scalars).filter(([k, v]) => (was as Record<string, unknown>)[k] !== v),
      ) as Partial<GlobalDefaults>;
      if (Object.keys(changed).length > 0) await api.setGlobalDefaults(changed);
      // Only the fields changed here, so a save from another tab isn't undone.
      const fields = changedFields(was.settings, settings);
      if (fields.length > 0) await api.setGlobalAdvancedSettings(settings ?? {}, fields);
      if (JSON.stringify(whitelist ?? []) !== JSON.stringify(was.whitelist ?? [])) await api.setGlobalWhitelist(whitelist ?? []);
      if (JSON.stringify(adminlist ?? []) !== JSON.stringify(was.adminlist ?? [])) await api.setGlobalAdminlist(adminlist ?? []);
      const { waiting } = JSON.stringify(banlist ?? []) === JSON.stringify(was.banlist ?? []) ? { waiting: [] } : await api.setGlobalBanlist(banlist ?? []);
      toastSuccess(t('global_server_settings.saved_servers_that_use_these_get'));
      if (waiting.length > 0) toast(t('global_server_settings.bans_waiting', { count: waiting.length, servers: waiting.join(', ') }));
      await load();
    });
    // A write that failed part-way may have kept the ones before it: compare with what's saved now.
    if (!ok) await run(async () => setSaved(await loadGlobals()));
    setSaving(false);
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
        actions={<SaveButtons dirty={configDirty} saving={saving} problem={problem} onSave={() => void save()} onUndo={undo} />}
        onChange={setConfig}
      />
    </>
  );
}
