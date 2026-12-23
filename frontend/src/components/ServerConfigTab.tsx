import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { CascadeKey, PlayerListKey, Server, ServerConfig } from '../types';
import { toastSuccess, run } from '../ui';
import { changedFields, ConfigEditor, configKey, configProblem, SaveButtons, tidyConfig, type ConfigBase } from './ConfigEditor';
import { t } from '../i18n';

/** The server's own settings that are columns of its own, not game settings. */
const SCALARS = ['maxPlayers', 'autoRestart', 'autoRestartTemplates', 'autoRestartUpdates'] as const;
type Scalar = (typeof SCALARS)[number];
const BOOLS: Scalar[] = ['autoRestart', 'autoRestartTemplates', 'autoRestartUpdates'];

interface Loaded {
  own: ServerConfig;
  base: ConfigBase;
}

/** What the server sets itself, and what it falls back to. */
export async function loadServerConfig(id: string): Promise<Loaded> {
  const [{ server }, settings, wl, al, bl] = await Promise.all([api.getServer(id), api.getSettings(id), api.getWhitelist(id), api.getAdminlist(id), api.getBanlist(id)]);
  const own: ServerConfig = {};
  const baseConfig: ServerConfig = {};
  for (const key of SCALARS) {
    if (server.overrides[key]) (own as Record<string, unknown>)[key] = server[key];
    const inherited = settings.inherited?.[key as CascadeKey];
    (baseConfig as Record<string, unknown>)[key] = inherited ? (BOOLS.includes(key) ? inherited.value === 1 : inherited.value) : server[key];
  }
  const mine = Object.fromEntries((settings.overridden ?? []).map((k) => [k, settings.settings[k]]));
  if (Object.keys(mine).length > 0) own.settings = mine;
  if (wl.whitelist.length > 0) own.whitelist = wl.whitelist;
  if (al.adminlist.length > 0) own.adminlist = al.adminlist;
  if (bl.banlist.length > 0) own.banlist = bl.banlist;
  own.inherit = { ...(!wl.inherit && { whitelist: false }), ...(!al.inherit && { adminlist: false }), ...(!bl.inherit && { banlist: false }) };
  baseConfig.settings = settings.globalDefaults;
  const fromTemplate = new Set(settings.fromTemplate ?? []);
  return {
    own,
    base: {
      config: baseConfig,
      from: (key) => {
        const scalar = settings.inherited?.[key as CascadeKey];
        if (scalar) return scalar.from;
        return fromTemplate.has(key) ? 'template' : 'global';
      },
      names: { whitelist: [...wl.inherited, ...wl.ignored], adminlist: [...al.inherited, ...al.ignored], banlist: [...bl.inherited, ...bl.ignored] },
    },
  };
}

/** Save what changed between two of a server's configs. */
export async function saveServerConfig(id: string, was: ServerConfig, now: ServerConfig): Promise<void> {
  const before = tidyConfig(was);
  const after = tidyConfig(now);
  const patch: Record<string, unknown> = {};
  const resets: Scalar[] = [];
  for (const key of SCALARS) {
    if (after[key] === before[key]) continue;
    if (after[key] === undefined) resets.push(key);
    else patch[key] = after[key];
  }
  if (Object.keys(patch).length > 0) await api.updateServer(id, patch);
  for (const key of resets) await api.resetServerSetting(id, key);
  // Only the fields changed here, so a save from another tab isn't undone.
  const fields = changedFields(before.settings, after.settings);
  if (fields.length > 0) await api.updateSettings(id, after.settings ?? {}, fields);
  // A list's names and its Inherit switch go together, so nobody is let in or shut out in between.
  const names = (key: PlayerListKey) => JSON.stringify(after[key] ?? []) !== JSON.stringify(before[key] ?? []);
  const inherit = (key: PlayerListKey) => (after.inherit?.[key] !== before.inherit?.[key] ? { inherit: after.inherit?.[key] !== false } : null);
  const whitelist = { ...(names('whitelist') && { whitelist: after.whitelist ?? [] }), ...inherit('whitelist') };
  if (Object.keys(whitelist).length > 0) await api.setWhitelist(id, whitelist);
  const adminlist = { ...(names('adminlist') && { adminlist: after.adminlist ?? [] }), ...inherit('adminlist') };
  if (Object.keys(adminlist).length > 0) await api.setAdminlist(id, adminlist);
  const banlist = { ...(names('banlist') && { banlist: after.banlist ?? [], was: before.banlist ?? [] }), ...inherit('banlist') };
  if (Object.keys(banlist).length > 0) await api.setBanlist(id, banlist);
}

/**
 * A server's config: the same editor as the global defaults and its Server Template.
 * On a server page it saves from a bar; a new server's saves as you go.
 */
export function ServerConfigTab({ server, focus, autoSave = false, onChanged }: {
  server: Server;
  focus?: string | null;
  /** Save each change after a moment, as a new server's draft does. */
  autoSave?: boolean;
  onChanged: () => void;
}) {
  const id = server.id;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    await run(async () => {
      const l = await loadServerConfig(id);
      setLoaded(l);
      setConfig(l.own);
    });
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  const dirty = !!loaded && !!config && configKey(config) !== configKey(loaded.own);
  const problem = config ? configProblem(config) : null;

  const save = async (next: ServerConfig, quiet = false) => {
    if (!loaded) return;
    setSaving(true);
    const ok = await run(async () => {
      await saveServerConfig(id, loaded.own, next);
      if (!quiet) toastSuccess(t('server_config_tab.config_saved'));
      const l = await loadServerConfig(id);
      setLoaded(l);
      // Keep anything typed while it saved.
      setConfig((cur) => (cur && configKey(cur) !== configKey(next) ? cur : l.own));
      onChanged();
    });
    // A write that failed part-way may have kept the ones before it: compare with what's saved now.
    if (!ok) await run(async () => setLoaded(await loadServerConfig(id)));
    setSaving(false);
  };

  // A new server saves each change after a moment.
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => {
    if (!autoSave || !dirty || problem || saving || !config) return;
    timer.current = setTimeout(() => void save(config, true), 600);
    return () => clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSave, dirty, problem, saving, config]);

  return (
    <ConfigEditor
      scope="server"
      config={config}
      base={loaded?.base ?? null}
      raw={!autoSave}
      focus={focus}
      actions={autoSave ? undefined : (
        <SaveButtons dirty={dirty} saving={saving} problem={problem} onSave={() => config && void save(config)} onUndo={() => setConfig(loaded?.own ?? null)} />
      )}
      onChange={setConfig}
    />
  );
}
