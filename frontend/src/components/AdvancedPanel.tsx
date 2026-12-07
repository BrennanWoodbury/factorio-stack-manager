import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { AdvancedLimits, AdvancedSettings, ScheduleKey, UnusedImage } from '../types';
import { scheduleProblem } from '../schedule';
import { ScheduleField } from './ScheduleField';
import { formatBytes } from '../format';
import { toastError, toastSuccess, run } from '../ui';
import { SaveButtons } from './ConfigEditor';
import { PanelHead } from './Panel';
import { advancedChanged } from '../useAdvanced';
import { Button } from './Button';
import { Loading } from './Loading';

type Key = keyof AdvancedSettings;

/**
 * A row is a number box, a checkbox when `toggle` is set (saved as 1 for on, 0 for off),
 * or a ScheduleField when `schedule` is set.
 */
const GROUPS: { title: string; note: string; rows: { key: Key; label: string; unit: string; about: string; toggle?: boolean; schedule?: boolean }[] }[] = [
  {
    title: 'Schedules',
    note: "When FSM's background jobs run, in the server's time. Each also runs once when FSM starts.",
    rows: [
      {
        key: 'templateUpdateSchedule',
        label: 'Check templates for updates',
        unit: '',
        schedule: true,
        about: "Looks for new Factorio releases for templates on Stable or Experimental, and newer releases of each template's mods.",
      },
      {
        key: 'updateCheckSchedule',
        label: 'Check for a new FSM version',
        unit: '',
        schedule: true,
        about: 'Looks for a newer version of FSM itself. Off entirely with UPDATE_CHECK_ENABLED=false.',
      },
      {
        key: 'playTimeSchedule',
        label: 'Read in-game time',
        unit: '',
        schedule: true,
        about: 'Asks each running server for its in-game time, which shows on its card. Each read is one quick console command.',
      },
      {
        key: 'bookmarksSchedule',
        label: 'Check your bookmarked mods',
        unit: '',
        schedule: true,
        about: 'Reads the mods bookmarked on your Factorio.com account. When they change, the Bookmarked Mods template gets a draft with them, to test and publish.',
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
    title: 'Saves',
    note: 'The autosaves FSM keeps so a server can go back to them.',
    rows: [
      {
        key: 'autosavesKeptPerTree',
        label: 'Autosaves kept for each world',
        unit: '',
        about: 'FSM archives every autosave Factorio makes. It keeps this many of the newest for each tree of a server\'s saves (its world, and each upload or new world), besides those a fork keeps. At least 5. Lowering it deletes the older autosaves at the next check.',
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
      {
        key: 'autoPreviews',
        label: 'Refresh world previews automatically',
        unit: '',
        toggle: true,
        about: 'World previews redraw by themselves about a second after a setting changes. Turn this off on a low-resource host: a preview is then only made when you click Refresh.',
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
  {
    title: 'Factorio images',
    note: 'Each Factorio version is a Docker image of about 400 MB. FSM removes an image on each update check once no server, Server Template or draft names it and no container runs from it. It downloads again if something needs it later.',
    rows: [],
  },
];

/** The Factorio images nothing uses now, and a button to remove them all. */
function UnusedImages() {
  const [unused, setUnused] = useState<UnusedImage[] | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const load = useCallback(async () => {
    await run(async () => {
      setUnused((await api.getUnusedImages()).unused);
    });
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const cleanUp = async () => {
    setCleaning(true);
    await run(async () => {
      const r = await api.cleanUpImages();
      if (r.failed.length > 0) toastError(`Couldn't remove ${r.failed.map((f) => `${f.image} (${f.error})`).join(', ')}`);
      if (r.removed > 0) toastSuccess(`Removed ${r.removed} image${r.removed === 1 ? '' : 's'}, freeing ${formatBytes(r.freedBytes)}`);
    });
    setCleaning(false);
    void load();
  };

  if (!unused) return <div className="small muted">Looking for unused images…</div>;
  const total = unused.reduce((sum, i) => sum + i.size, 0);
  return (
    <div className="advanced-images">
      <div className="advanced-images-head">
        <div>
          <strong>Unused now</strong>
          <div className="small muted">{unused.length === 0 ? 'Every Factorio image here is in use.' : `${unused.length} image${unused.length === 1 ? '' : 's'}, ${formatBytes(total)} in all.`}</div>
        </div>
        <Button disabled={unused.length === 0 || cleaning} onClick={() => void cleanUp()}>
          {cleaning ? 'Cleaning up…' : unused.length === 0 ? 'Clean up old images' : `Clean up old images (frees ${formatBytes(total)})`}
        </Button>
      </div>
      {unused.length > 0 && (
        <ul className="advanced-images-list small">
          {unused.map((i) => (
            <li key={i.id}>
              <span>{i.tags.length > 0 ? i.tags.join(', ') : `Factorio ${i.version ?? '?'}, no longer named`}</span>
              <span className="muted">{formatBytes(i.size)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** FSM's timings and limits, each with what it does and its default. */
export function AdvancedPanel() {
  const [saved, setSaved] = useState<AdvancedSettings | null>(null);
  const [form, setForm] = useState<Record<Key, string> | null>(null);
  const [limits, setLimits] = useState<AdvancedLimits | null>(null);
  const [scheduleDefaults, setScheduleDefaults] = useState<Record<ScheduleKey, string> | null>(null);
  const [saving, setSaving] = useState(false);

  const show = (s: AdvancedSettings) => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, String(v)])) as Record<Key, string>;
  const load = useCallback(async () => {
    await run(async () => {
      const r = await api.getAdvanced();
      setSaved(r.settings);
      setForm(show(r.settings));
      setLimits(r.limits);
      setScheduleDefaults(r.scheduleDefaults);
    });
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!saved || !form || !limits || !scheduleDefaults) return <Loading panel />;

  const isSchedule = (k: Key): k is ScheduleKey => k in scheduleDefaults;
  const defaultOf = (k: Key) => (isSchedule(k) ? scheduleDefaults[k] : limits[k].default);
  const problemFor = (k: Key): string | null => {
    if (isSchedule(k)) return scheduleProblem(form[k]);
    const v = Number(form[k]);
    const { min, max } = limits[k];
    return form[k].trim() !== '' && Number.isInteger(v) && v >= min && v <= max ? null : `From ${min} to ${max}`;
  };
  const keys = GROUPS.flatMap((g) => g.rows.map((r) => r.key));
  const changed = keys.filter((k) => form[k] !== String(saved[k]));
  const problem = keys.map(problemFor).find(Boolean) ?? null;

  const save = async () => {
    setSaving(true);
    await run(async () => {
      const r = await api.setAdvanced(Object.fromEntries(changed.map((k) => [k, isSchedule(k) ? form[k].trim() : Number(form[k])])));
      setSaved(r.settings);
      setForm(show(r.settings));
      advancedChanged();
      toastSuccess('Advanced settings saved');
    });
    setSaving(false);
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
            const def = defaultOf(row.key);
            const bad = problemFor(row.key);
            return (
              <div key={row.key} className="advanced-row">
                <div className="advanced-row-label">
                  <label htmlFor={id}>{row.label}</label>
                  <div className="small muted">{row.about}</div>
                </div>
                <div className="advanced-row-control">
                  {row.schedule ? (
                    <ScheduleField id={id} label={row.label} value={form[row.key]} onChange={(cron) => setForm({ ...form, [row.key]: cron })} />
                  ) : row.toggle ? (
                    <input className="w-auto"
                      id={id}
                      type="checkbox"
                     
                      checked={form[row.key] === '1'}
                      onChange={(e) => setForm({ ...form, [row.key]: e.target.checked ? '1' : '0' })}
                    />
                  ) : (
                  <input
                    id={id}
                    type="number"
                    min={isSchedule(row.key) ? undefined : limits[row.key].min}
                    max={isSchedule(row.key) ? undefined : limits[row.key].max}
                    aria-invalid={bad ? true : undefined}
                    value={form[row.key]}
                    onChange={(e) => setForm({ ...form, [row.key]: e.target.value })}
                  />
                  )}
                  {row.unit && <span className="small muted">{row.unit}</span>}
                </div>
                <div className="small muted advanced-row-default">
                  {bad && !row.schedule ? <span className="text-red">{bad}</span> : form[row.key] === String(def) ? 'Default' : (
                    <Button variant="ghost" size="small" aria-label={`Reset ${row.label} to ${row.toggle ? (def ? 'on' : 'off') : def}`} onClick={() => setForm({ ...form, [row.key]: String(def) })}>
                      {row.schedule ? 'Reset' : `Reset to ${row.toggle ? (def ? 'on' : 'off') : def}`}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
          {g.title === 'Factorio images' && <UnusedImages />}
        </div>
      ))}
    </>
  );
}
