import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Casino from '@mui/icons-material/Casino';
import ContentCopy from '@mui/icons-material/ContentCopy';
import Refresh from '@mui/icons-material/Refresh';
import { api, ApiError } from '../api';
import { copyText } from '../clipboard';
import { planetSettings } from '../planetSettings';
import type { MapGenSettings } from '../types';
import { toastError, toastSuccess } from '../ui';
import { FieldHelp } from './FieldHelp';
import { PreviewStarting } from './PreviewStarting';
import { randomSeed } from './MapPreview';
import { useAdvanced } from '../useAdvanced';

const AUTO_KEY = 'fsm.autoPreview';
const WAIT_MS = 1000;
const SIZE_KEY = 'fsm.previewSize';
const DEFAULT_SIZE = 1024;
const SIZES = [512, 1024, 1536, 2048, 2560, 3072, 3584, 4096];
const savedSize = () => {
  const n = Number(window.localStorage?.getItem(SIZE_KEY));
  return SIZES.includes(n) ? n : DEFAULT_SIZE;
};
const sizeLabel = (n: number) =>
  `${n} × ${n}${n === DEFAULT_SIZE ? ' (game default)' : n >= 3072 ? ' ⚠ much slower' : n >= 2048 ? ' ⚠ slower' : ''}`;

interface Shot {
  url?: string;
  busy: boolean;
  error?: string;
  /** The settings this picture shows. */
  key?: string;
}

/**
 * Every planet of a modpack at once on a big screen, one at a time on a small one.
 * Pictures follow the settings about a second after they stop changing.
 */
export function PackPreviews({
  packId,
  planets,
  settings,
  ready,
  revision,
  seedLocked,
  readOnly = false,
  forServer = false,
  onSeed,
  onSeedLocked,
}: {
  packId: string;
  planets: { key: string; label: string; controls: { key: string }[] }[];
  settings: MapGenSettings;
  /** All the pack's mods are downloaded. */
  ready: boolean;
  revision: string;
  seedLocked: boolean;
  /** The live version: previews can be looked at, the seed can't be changed. */
  readOnly?: boolean;
  /** One server's world: it is made with the seed shown. */
  forServer?: boolean;
  onSeed: (seed: number | null) => void;
  onSeedLocked?: (locked: boolean) => void;
}) {
  const wide = useWide();
  const [current, setCurrent] = useState(planets[0]?.key ?? 'nauvis');
  const [autoHere, setAuto] = useState(() => window.localStorage?.getItem(AUTO_KEY) !== 'off');
  // FSM Settings → Advanced can turn automatic previews off for the whole host.
  const autoAllowed = useAdvanced().autoPreviews !== 0;
  const auto = autoAllowed && autoHere;
  const [size, setSize] = useState(savedSize);
  const [shots, setShots] = useState<Record<string, Shot>>({});
  const [expanded, setExpanded] = useState<string | null>(null);
  const running = useRef(new Map<string, { job: AbortController; key: string }>());
  const shotsNow = useRef(shots);
  shotsNow.current = shots;
  const urls = useRef(new Map<string, string>());

  const seed = typeof settings.seed === 'number' ? settings.seed : null;
  // A picture needs some seed; an empty box on an unlocked template gets one to try.
  useEffect(() => {
    if (seed === null && !seedLocked) onSeed(randomSeed());
  }, [seed, seedLocked]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = wide ? planets : planets.filter((p) => p.key === current);
  const shownKeys = shown.map((p) => p.key).join();
  // One key per planet, so a picture only goes out of date when its own settings change.
  const keys = new Map(planets.map((p) => [p.key, JSON.stringify([revision, planetSettings(settings, p), size])]));
  const shownWork = shown.map((p) => keys.get(p.key)).join();

  const draw = async (planet: string, force = false) => {
    const key = keys.get(planet);
    if (seed === null || key === undefined) return;
    const now = running.current.get(planet);
    if (!force && now?.key === key) return;
    now?.job.abort();
    running.current.delete(planet);
    if (!force && shotsNow.current[planet]?.key === key) {
      // Changed back to what the picture shows.
      if (now) setShots((s) => ({ ...s, [planet]: { ...s[planet], busy: false } }));
      return;
    }
    const mine = new AbortController();
    running.current.set(planet, { job: mine, key });
    setShots((s) => ({ ...s, [planet]: { ...s[planet], busy: true, error: undefined } }));
    const live = () => running.current.get(planet)?.job === mine;
    try {
      const blob = await api.previewPack(packId, { settings, planet, seed, size }, mine.signal);
      if (!live()) return;
      running.current.delete(planet);
      const old = urls.current.get(planet);
      const url = URL.createObjectURL(blob);
      urls.current.set(planet, url);
      setShots((s) => ({ ...s, [planet]: { url, busy: false, key } }));
      if (old) URL.revokeObjectURL(old);
    } catch (err) {
      if (!live() || mine.signal.aborted) return;
      running.current.delete(planet);
      const stopped = err instanceof ApiError && err.code === 'STOPPED_BY_USER';
      // Remember the key so a failure isn't retried until something changes.
      setShots((s) => ({
        ...s,
        [planet]: { ...s[planet], busy: false, key: stopped ? s[planet]?.key : key, error: stopped ? 'Stopped by you' : (err as Error).message },
      }));
    }
  };

  useEffect(() => {
    if (!auto || !ready || seed === null) return;
    const timer = setTimeout(() => shown.forEach((p) => void draw(p.key)), WAIT_MS);
    return () => clearTimeout(timer);
  }, [auto, ready, shownWork, shownKeys]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const jobs = running.current;
    const made = urls.current;
    return () => {
      jobs.forEach(({ job }) => job.abort());
      jobs.clear();
      made.forEach((u) => URL.revokeObjectURL(u));
      made.clear();
    };
  }, []);

  return (
    <div>
      <div className="preview-tools">
        {forServer ? (
          <span className="small">Map seed</span>
        ) : (
          <label className="mod-check">
            <input type="checkbox" disabled={readOnly} checked={seedLocked} onChange={(e) => onSeedLocked?.(e.target.checked)} />
            Use a specific seed
          </label>
        )}
        <input
          type="number"
          aria-label="Map seed"
          min={0}
          max={4294967295}
          value={seed ?? ''}
          disabled={readOnly}
          onChange={(e) => onSeed(e.target.value.trim() === '' ? null : Number(e.target.value))}
        />
        <button className="small" aria-label="New random seed" title="New random seed" disabled={readOnly && seedLocked} onClick={() => onSeed(randomSeed())}>
          <Casino fontSize="inherit" />
        </button>
        <button
          className="small"
          aria-label="Copy seed"
          title="Copy seed"
          disabled={seed === null}
          onClick={() => void copyText(String(seed)).then(() => toastSuccess('Copied seed'), () => toastError("Couldn't copy the seed"))}
        >
          <ContentCopy fontSize="inherit" />
        </button>
        <span className="grow" />
        <label className="mod-check" title={autoAllowed ? undefined : 'Turned off in FSM Settings → Advanced'}>
          <input
            type="checkbox"
            disabled={!autoAllowed}
            checked={auto}
            onChange={(e) => {
              setAuto(e.target.checked);
              window.localStorage?.setItem(AUTO_KEY, e.target.checked ? 'on' : 'off');
            }}
          />
          Refresh automatically
        </label>
        <button
          className="small"
          disabled={!ready || seed === null}
          onClick={() => shown.forEach((p) => void draw(p.key, true))}
        >
          <Refresh fontSize="inherit" /> Refresh
        </button>
      </div>
      <div className="preview-size small">
        <label htmlFor="preview-size">Preview size</label>
        <FieldHelp topic="Preview size" />
        <select
          id="preview-size"
          value={size}
          onChange={(e) => {
            setSize(Number(e.target.value));
            window.localStorage?.setItem(SIZE_KEY, e.target.value);
          }}
        >
          {SIZES.map((n) => (
            <option key={n} value={n}>{sizeLabel(n)}</option>
          ))}
        </select>
      </div>
      <div className="small muted" style={{ marginBottom: 10 }}>
        {forServer
          ? 'The world is made with this seed.'
          : seedLocked
          ? 'Every server made from this template starts with this seed.'
          : 'This seed is only for trying things out. Each server gets a random one.'}
      </div>

      {!wide && planets.length > 1 && (
        <div className="row" style={{ gap: 6, marginBottom: 8, flexWrap: 'wrap' }}>
          {planets.map((p) => (
            <button key={p.key} className={p.key === current ? 'primary small' : 'ghost small'} onClick={() => setCurrent(p.key)}>
              {p.label}
            </button>
          ))}
        </div>
      )}

      {shown.some((p) => shots[p.key]?.busy) && !Object.values(shots).some((s) => s.url) && <PreviewStarting />}

      <div className={`preview-grid${shown.length > 1 ? ' preview-many' : ''}`}>
        {shown.map((p) => {
          const shot = shots[p.key];
          const old = !!shot?.url && shot.key !== keys.get(p.key);
          return (
            <figure key={p.key} className="preview-tile">
              <button
                className="preview-picture"
                aria-label={`Enlarge ${p.label}`}
                disabled={!shot?.url}
                onClick={() => setExpanded(p.key)}
              >
                {shot?.url ? (
                  <img src={shot.url} alt={`Map preview of ${p.label}`} className={old || shot.busy ? 'preview-old' : ''} />
                ) : (
                  <span className="muted small">{shot?.busy ? 'Drawing…' : ready ? 'No preview yet' : 'Waiting for mods'}</span>
                )}
              </button>
              <figcaption>
                <strong>{p.label}</strong>
                <span className="small muted">
                  {shot?.busy ? (shot.url ? 'Updating…' : 'Drawing…') : old && !shot?.error ? 'Out of date' : ''}
                </span>
                {shot?.error && !shot.busy && (
                  <>
                    <span className="small preview-error" title={shot.error}>{shot.error}</span>
                    <button className="small" onClick={() => void draw(p.key, true)}>Try again</button>
                  </>
                )}
              </figcaption>
            </figure>
          );
        })}
      </div>

      {expanded && shots[expanded]?.url && createPortal(
        <div className="preview-full" role="dialog" aria-label="Enlarged preview" onClick={() => setExpanded(null)}>
          <img src={shots[expanded].url} alt="Enlarged map preview" />
        </div>,
        document.body,
      )}
    </div>
  );
}

function useWide(): boolean {
  const query = '(min-width: 1200px)';
  const [wide, setWide] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const m = window.matchMedia?.(query);
    if (!m) return;
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return wide;
}
