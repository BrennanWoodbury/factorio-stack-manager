import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { AdvancedLimits, AdvancedSettings } from '../types';
import { toastError, toastSuccess } from '../ui';
import { PanelHead, SaveButtons } from './ConfigEditor';
import { advancedChanged } from '../useAdvanced';

type Key = keyof AdvancedSettings;

const GROUPS: { title: string; note: string; rows: { key: Key; label: string; unit: string; about: string }[] }[] = [
  {
    title: 'Checks',
    note: 'How often FSM looks for things that change on their own.',
    rows: [
      {
        key: 'updateCheckMinutes',
        label: 'Check for updates every',
        unit: 'minutes',
        about:
          'How often FSM looks for new Factorio releases for templates on Stable or Experimental, newer releases of each template\'s mods, and a new version of FSM itself.',
      },
      {
        key: 'playTimeMinutes',
        label: 'Read in-game time every',
        unit: 'minutes',
        about: 'How often FSM asks each running server for its in-game time, which shows on its card. Each read is one quick console command.',
      },
    ],
  },
  {
    title: 'Restarts',
    note: 'How automatic restarts and Restart in a few minutes warn players.',
    rows: [
      {
        key: 'restartCountdownMinutes',
        label: 'Countdown before a restart',
        unit: 'minutes',
        about: 'When a server restarts with players online, they are warned in chat this long before. An empty server restarts right away.',
      },
      {
        key: 'restartDelayMinutes',
        label: 'Delay restart adds',
        unit: 'minutes',
        about: 'How much later a countdown ends when someone clicks Delay restart.',
      },
    ],
  },
  {
    title: 'Tests and previews',
    note: 'Throwaway Factorio runs that check a template or show a world. They use no ports and nobody can join them.',
    rows: [
      {
        key: 'testRunMinutes',
        label: 'A test server waits for you for',
        unit: 'minutes',
        about: 'Once a test server reaches the game, it keeps running while you read its log and click Looks good. If nobody does, it stops after this long without a result.',
      },
      {
        key: 'previewIdleMinutes',
        label: 'Close an unused preview after',
        unit: 'minutes',
        about: 'While you make world previews, FSM keeps a container ready so the next one is quick. It closes after this long without a preview.',
      },
      {
        key: 'previewsAtOnce',
        label: 'Previews at once',
        unit: '',
        about: 'How many world previews can be made at the same time. More is faster when several are open, but each takes a CPU core and memory.',
      },
    ],
  },
  {
    title: 'Downloads',
    note: 'Mods a template downloads from the Factorio mod portal.',
    rows: [
      {
        key: 'modDownloadsAtOnce',
        label: 'Mod downloads at once',
        unit: '',
        about: 'How many mods a template downloads at the same time.',
      },
      {
        key: 'modDownloadAttempts',
        label: 'Attempts per mod',
        unit: '',
        about: 'How many times FSM tries a download that stalls or fails before it reports the mod as failed.',
      },
    ],
  },
];

/** FSM's timings and limits, each with what it does and its default. */
export function AdvancedPanel() {
  const [saved, setSaved] = useState<AdvancedSettings | null>(null);
  const [form, setForm] = useState<Record<Key, string> | null>(null);
  const [limits, setLimits] = useState<AdvancedLimits | null>(null);
  const [saving, setSaving] = useState(false);

  const show = (s: AdvancedSettings) => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, String(v)])) as Record<Key, string>;
  const load = useCallback(async () => {
    try {
      const r = await api.getAdvanced();
      setSaved(r.settings);
      setForm(show(r.settings));
      setLimits(r.limits);
    } catch (err) {
      toastError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!saved || !form || !limits) return <div className="panel muted">Loading…</div>;

  const problemFor = (k: Key): string | null => {
    const v = Number(form[k]);
    const { min, max } = limits[k];
    return form[k].trim() !== '' && Number.isInteger(v) && v >= min && v <= max ? null : `From ${min} to ${max}`;
  };
  const keys = GROUPS.flatMap((g) => g.rows.map((r) => r.key));
  const changed = keys.filter((k) => form[k] !== String(saved[k]));
  const problem = keys.map(problemFor).find(Boolean) ?? null;

  const save = async () => {
    setSaving(true);
    try {
      const r = await api.setAdvanced(Object.fromEntries(changed.map((k) => [k, Number(form[k])])));
      setSaved(r.settings);
      setForm(show(r.settings));
      advancedChanged();
      toastSuccess('Advanced settings saved');
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      {GROUPS.map((g, i) => (
        <div key={g.title} className="panel">
          <PanelHead
            title={g.title}
            note={g.note}
            actions={i === 0 ? (
              <SaveButtons dirty={changed.length > 0} saving={saving} problem={problem} onSave={() => void save()} onUndo={() => setForm(show(saved))} />
            ) : undefined}
          />
          {g.rows.map((row) => {
            const id = `advanced-${row.key}`;
            const def = limits[row.key].default;
            const bad = problemFor(row.key);
            return (
              <div key={row.key} className="advanced-row">
                <div className="advanced-row-label">
                  <label htmlFor={id}>{row.label}</label>
                  <div className="small muted">{row.about}</div>
                </div>
                <div className="advanced-row-control">
                  <input
                    id={id}
                    type="number"
                    min={limits[row.key].min}
                    max={limits[row.key].max}
                    aria-invalid={bad ? true : undefined}
                    value={form[row.key]}
                    onChange={(e) => setForm({ ...form, [row.key]: e.target.value })}
                  />
                  {row.unit && <span className="small muted">{row.unit}</span>}
                </div>
                <div className="small muted advanced-row-default">
                  {bad ? <span style={{ color: 'var(--red)' }}>{bad}</span> : form[row.key] === String(def) ? 'Default' : (
                    <button className="ghost small" aria-label={`Reset ${row.label} to ${def}`} onClick={() => setForm({ ...form, [row.key]: String(def) })}>
                      Reset to {def}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}
