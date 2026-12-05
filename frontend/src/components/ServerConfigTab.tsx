import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { CascadeKey, Server, ServerConfig } from '../types';
import { toastError, toastSuccess } from '../ui';
import { ConfigEditor, configKey, configPart, configProblem, SaveButtons, tidyConfig, type ConfigBase, type ConfigPart } from './ConfigEditor';
import { TabBar } from './PageHeader';

/** The server's own settings that are columns of its own, not game settings. */
const SCALARS = ['maxPlayers', 'autoBackup', 'backupIntervalMinutes', 'backupKeep', 'autoRestart', 'autoRestartTemplates', 'autoRestartUpdates'] as const;
type Scalar = (typeof SCALARS)[number];
const BOOLS: Scalar[] = ['autoBackup', 'autoRestart', 'autoRestartTemplates', 'autoRestartUpdates'];

interface Loaded {
  own: ServerConfig;
  base: ConfigBase;
}

/** What the server sets itself, and what it falls back to. */
export async function loadServerConfig(id: string): Promise<Loaded> {
  const [{ server }, settings, wl, al] = await Promise.all([api.getServer(id), api.getSettings(id), api.getWhitelist(id), api.getAdminlist(id)]);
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
      names: { whitelist: wl.inherited ?? [], adminlist: al.inherited ?? [] },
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
  if (JSON.stringify(after.settings ?? {}) !== JSON.stringify(before.settings ?? {})) await api.updateSettings(id, after.settings ?? {});
  if (JSON.stringify(after.whitelist ?? []) !== JSON.stringify(before.whitelist ?? [])) await api.setWhitelist(id, after.whitelist ?? []);
  if (JSON.stringify(after.adminlist ?? []) !== JSON.stringify(before.adminlist ?? [])) await api.setAdminlist(id, after.adminlist ?? []);
}

/**
 * A server's config: the same editor as the global defaults and its Server Template.
 * On a server page it saves from a bar; a new server's saves as you go.
 */
export function ServerConfigTab({ server, focus, autoSave = false, tabs = false, onChanged }: {
  server: Server;
  focus?: string | null;
  /** Split it into Factorio settings and FSM settings, as Global Config is. */
  tabs?: boolean;
  /** Save each change after a moment, as a new server's draft does. */
  autoSave?: boolean;
  onChanged: () => void;
}) {
  const id = server.id;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [part, setPart] = useState<ConfigPart>(focus ? configPart(focus) : 'factorio');
  // A link to a group, such as Autosaves from the Saves tab, opens its part.
  useEffect(() => {
    if (focus) setPart(configPart(focus));
  }, [focus]);

  const load = useCallback(async () => {
    try {
      const l = await loadServerConfig(id);
      setLoaded(l);
      setConfig(l.own);
    } catch (err) {
      toastError((err as Error).message);
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  const dirty = !!loaded && !!config && configKey(config) !== configKey(loaded.own);
  const problem = config ? configProblem(config) : null;

  const save = async (next: ServerConfig, quiet = false) => {
    if (!loaded) return;
    setSaving(true);
    try {
      await saveServerConfig(id, loaded.own, next);
      if (!quiet) toastSuccess('Config saved');
      const l = await loadServerConfig(id);
      setLoaded(l);
      // Keep anything typed while it saved.
      setConfig((cur) => (cur && configKey(cur) !== configKey(next) ? cur : l.own));
      onChanged();
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setSaving(false);
    }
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
    <>
      {tabs && (
        <TabBar
          sub
          label="Config sections"
          tabs={[['factorio', 'Factorio settings'], ['fsm', 'FSM settings']] as const}
          current={part}
          onChange={setPart}
        />
      )}
      <ConfigEditor
        scope="server"
        config={config}
        base={loaded?.base ?? null}
        raw={!autoSave}
        focus={focus}
        only={tabs ? part : undefined}
        actions={autoSave ? undefined : (
          <SaveButtons dirty={dirty} saving={saving} problem={problem} onSave={() => config && void save(config)} onUndo={() => setConfig(loaded?.own ?? null)} />
        )}
        onChange={setConfig}
      />
    </>
  );
}
