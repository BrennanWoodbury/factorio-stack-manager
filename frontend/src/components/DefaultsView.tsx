import { useEffect, useState } from 'react';
import { api } from '../api';
import type { GlobalDefaults, MapGenTemplate, Modpack } from '../types';
import { run, toastError, toastSuccess } from '../ui';
import { useFactorioSettings } from '../useFactorioSettings';
import { FieldHelp, HelpLabel } from './FieldHelp';
import { AutosaveFields } from './AutosaveFields';
import { GlobalAdvancedSettings } from './GlobalAdvancedSettings';
import { ConfirmDialog } from './ConfirmDialog';
import { Collapsible } from './Collapsible';

/**
 * Global server defaults — the "Server defaults" subsection of the Settings page.
 * The scalar settings (auto-restart + backup config) cascade: saving pushes the new
 * value to every server that hasn't overridden it. The default modpack / map template
 * are creation-time — applied to new servers only.
 */
export function DefaultsView({ advancedOpen = false }: { advancedOpen?: boolean }) {
  const [saved, setSaved] = useState<GlobalDefaults | null>(null);
  const [changes, setChanges] = useState<Partial<GlobalDefaults>>({});
  const [modpacks, setModpacks] = useState<Modpack[] | null>(null);
  const [templates, setTemplates] = useState<MapGenTemplate[] | null>(null);
  const [busy, setBusy] = useState(false);

  const factorio = useFactorioSettings();
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [restarting, setRestarting] = useState(false);

  const offerRestart = async () => {
    // These settings are baked into server-settings.json only at (re)start, so
    // offer to restart already-running servers rather than leaving them stale
    // until they happen to restart on their own.
    try {
      const { count } = await api.getRunningCount();
      if (count > 0) setConfirmRestart(true);
    } catch (err) {
      toastError((err as Error).message);
    }
  };

  const restartNow = async () => {
    if (restarting) return;
    setRestarting(true);
    try {
      const { restarted, failed } = await api.restartRunning();
      if (restarted.length > 0) toastSuccess(`Restarted ${restarted.length} server(s)`);
      if (failed.length > 0) toastError(`${failed.length} server(s) failed to restart`);
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setRestarting(false);
      setConfirmRestart(false);
    }
  };

  useEffect(() => {
    const reportError = (err: Error) => toastError(err.message);
    api.getGlobalDefaults().then(({ defaults }) => setSaved(defaults)).catch(reportError);
    api.listModpacks().then(({ modpacks }) => setModpacks(modpacks)).catch(reportError);
    api.listMapGenTemplates().then(({ templates }) => setTemplates(templates)).catch(reportError);
  }, []);

  const d = saved && { ...saved, ...changes };
  const set = <K extends keyof GlobalDefaults>(key: K, value: GlobalDefaults[K]) =>
    setChanges(current => ({ ...current, [key]: value }));

  const save = async () => {
    setBusy(true);
    const autosavesChanged = Object.keys(factorio.autosaves.edits).length > 0;
    const ok = await run(
      async () => {
        if (Object.keys(changes).length) {
          const { defaults } = await api.setGlobalDefaults(changes);
          setSaved(defaults);
          setChanges(current => {
            const remaining = { ...current };
            for (const key of Object.keys(changes) as (keyof GlobalDefaults)[]) {
              if (current[key] === changes[key]) delete remaining[key];
            }
            return remaining;
          });
        }
        if (autosavesChanged) await factorio.save(factorio.autosaves);
      },
      'Defaults saved — pushed to inheriting servers',
    );
    setBusy(false);
    if (ok && autosavesChanged) await offerRestart();
  };

  return (
    <>
      <form className="panel" onSubmit={e => { e.preventDefault(); void save(); }}>
        <div className="spread" style={{ marginBottom: 6 }}>
          <h2 style={{ margin: 0 }}>Server defaults</h2>
          <button type="submit" className="primary" disabled={busy || factorio.saving}>
            {busy ? 'Saving…' : 'Save defaults'}
          </button>
        </div>
        <div className="small muted" style={{ marginBottom: 16 }}>
          Defaults for every server. The settings below <strong>cascade</strong>: saving updates
          each server that hasn't overridden that setting (a server that overrode it keeps its own
          value until reset). New servers start out inheriting all of these.
        </div>

        {d && <>
          <div className="help-label">
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '10px 0' }}>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                checked={d.autoRestart}
                onChange={(e) => set('autoRestart', e.target.checked)}
              />
              Auto-restart on settings change
            </label>
            <FieldHelp topic="Auto-restart on settings change" />
          </div>

          <div className="help-label">
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '10px 0' }}>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                checked={d.autoBackup}
                onChange={(e) => set('autoBackup', e.target.checked)}
              />
              Scheduled backups
            </label>
            <FieldHelp topic="Scheduled backups" />
          </div>

          <div className="row" style={{ gap: 14, flexWrap: 'wrap' }}>
            <div>
              <label>Backup every (minutes)</label>
              <input
                type="number"
                min={5}
                style={{ width: 120 }}
                value={d.backupIntervalMinutes}
                onChange={(e) => set('backupIntervalMinutes', Number(e.target.value))}
              />
            </div>
            <div>
              <HelpLabel topic="Scheduled backups to keep" htmlFor="backup-keep" />
              <input id="backup-keep"
                type="number"
                min={1}
                style={{ width: 120 }}
                value={d.backupKeep}
                onChange={(e) => set('backupKeep', Number(e.target.value))}
              />
            </div>
          </div>
        </>}
        {factorio.loaded && <AutosaveFields settings={factorio} />}
      </form>

      {d && <div className="panel">
        <h3 style={{ marginTop: 0 }}>New-server defaults</h3>
        <div className="small muted" style={{ marginBottom: 12 }}>
          Applied when a server is created (not retroactively). You can still change them per server
          in the create wizard.
        </div>
        <label>Default modpack</label>
        <select
          disabled={!modpacks}
          value={d.modpackId ?? ''}
          onChange={(e) => set('modpackId', e.target.value || null)}
          style={{ maxWidth: 320 }}
        >
          <option value="">None</option>
          {modpacks?.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>

        <label style={{ marginTop: 12 }}>Default world generation template</label>
        <select
          disabled={!templates}
          value={d.mapTemplateId ?? ''}
          onChange={(e) => set('mapTemplateId', e.target.value || null)}
          style={{ maxWidth: 320 }}
        >
          <option value="">None (game defaults)</option>
          {templates?.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </div>}
      <Collapsible title="Advanced defaults" defaultOpen={advancedOpen}>
        {factorio.loaded && <GlobalAdvancedSettings settings={factorio} onSaved={offerRestart} busy={busy} />}
      </Collapsible>
      {confirmRestart && (
        <ConfirmDialog
          title="Restart running servers?"
          danger={false}
          confirmLabel={restarting ? 'Restarting…' : 'Restart now'}
          cancelLabel="Not now"
          body="These settings only take effect the next time a server (re)starts. Restart every currently running server now to apply them?"
          onConfirm={() => void restartNow()}
          onCancel={() => setConfirmRestart(false)}
        />
      )}
    </>
  );
}
