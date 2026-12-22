import { useEffect, useRef, useState } from 'react';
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
import { useAdvanced } from '../useAdvanced';
import { Modal } from './Modal';
import { Button } from './Button';
import { Checkbox } from './Checkbox';
import { t } from '../i18n';

/**
 * A random map seed in Factorio's full uint32 range (0 … 2^32-1), excluding 0 and 1
 * — low sentinel values that are reported to be treated as "pick a random seed"
 * rather than as the literal seed. Yields 2 … 4294967295.
 */
export function randomSeed(): number {
  return Math.floor(Math.random() * (2 ** 32 - 2)) + 2;
}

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
  t(n === DEFAULT_SIZE ? 'pack_previews.size_default' : n >= 3072 ? 'pack_previews.size_much_slower' : n >= 2048 ? 'pack_previews.size_slower' : 'pack_previews.size', { n });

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
  // FSM Settings → Advanced can turn automatic previews off for the whole host. Nothing draws by itself until that's known.
  const { autoPreviews } = useAdvanced();
  const autoAllowed = autoPreviews === 1;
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
        [planet]: { ...s[planet], busy: false, key: stopped ? s[planet]?.key : key, error: stopped ? t('pack_previews.stopped_by_you') : (err as Error).message },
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
        <span className="small">{t('pack_previews.map_seed')}</span>
        <input
          type="number"
          aria-label={t('pack_previews.map_seed')}
          min={0}
          max={4294967295}
          value={seed ?? ''}
          disabled={readOnly}
          onChange={(e) => onSeed(e.target.value.trim() === '' ? null : Number(e.target.value))}
        />
        <Button size="small" aria-label={t('pack_previews.new_random_seed')} title={t('pack_previews.new_random_seed')} disabled={readOnly && seedLocked} onClick={() => onSeed(randomSeed())} icon={<Casino fontSize="inherit" />}>
                  </Button>
        <Button
          size="small"
          aria-label={t('pack_previews.copy_seed')}
          title={t('pack_previews.copy_seed')}
          disabled={seed === null}
          onClick={() => void copyText(String(seed)).then(() => toastSuccess(t('pack_previews.copied_seed')), () => toastError(t('pack_previews.couldnt_copy_the_seed')))} icon={<ContentCopy fontSize="inherit" />}>
                  </Button>
        {!forServer && (
          <Checkbox
            checked={seedLocked}
            disabled={readOnly}
            label={t('pack_previews.use_a_specific_seed')}
            title={t('pack_previews.use_a_specific_seed_tooltip')}
            onChange={(on) => onSeedLocked?.(on)}
          />
        )}
        <span className="grow" />
        <Checkbox
          checked={auto}
          disabled={!autoAllowed}
          label={t('pack_previews.refresh_automatically')}
          title={autoPreviews !== 0 ? undefined : t('pack_previews.turned_off_in_fsm_settings_advanced')}
          onChange={(on) => {
            setAuto(on);
            window.localStorage?.setItem(AUTO_KEY, on ? 'on' : 'off');
          }}
        />
        <Button
          size="small"
          disabled={!ready || seed === null}
          onClick={() => shown.forEach((p) => void draw(p.key, true))} icon={<Refresh fontSize="inherit" />}>
          {t('pack_previews.refresh')}
        </Button>
      </div>
      <div className="preview-size small">
        <label htmlFor="preview-size">{t('pack_previews.preview_size')}</label>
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
      <div className="small muted mb-12">
        {forServer
          ? t('pack_previews.the_world_is_made_with_this')
          : seedLocked
          ? t('pack_previews.every_server_made_from_this_template')
          : t('pack_previews.this_seed_is_only_for_trying')}
      </div>

      {!wide && planets.length > 1 && (
        <div className="row gap-8 mb-8 wrap">
          {planets.map((p) => (
            <Button key={p.key} variant={p.key === current ? 'primary' : 'ghost'} size="small" onClick={() => setCurrent(p.key)}>
              {p.label}
            </Button>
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
              <Button
                className="preview-picture"
                aria-label={t('pack_previews.enlarge_label', { label: p.label })}
                disabled={!shot?.url}
                onClick={() => setExpanded(p.key)}
              >
                {shot?.url ? (
                  <img src={shot.url} alt={t('pack_previews.map_preview_of_label', { label: p.label })} className={old || shot.busy ? 'preview-old' : ''} />
                ) : (
                  <span className="muted small">{shot?.busy ? t('pack_previews.drawing') : ready ? t('pack_previews.no_preview_yet') : t('pack_previews.waiting_for_mods')}</span>
                )}
              </Button>
              <figcaption>
                <strong>{p.label}</strong>
                <span className="small muted">
                  {shot?.busy ? (shot.url ? t('pack_previews.updating') : t('pack_previews.drawing')) : old && !shot?.error ? t('pack_previews.out_of_date') : ''}
                </span>
                {shot?.error && !shot.busy && (
                  <>
                    <span className="small preview-error" title={shot.error}>{shot.error}</span>
                    <Button size="small" onClick={() => void draw(p.key, true)}>{t('pack_previews.try_again')}</Button>
                  </>
                )}
              </figcaption>
            </figure>
          );
        })}
      </div>

      {expanded && shots[expanded]?.url && (
        <Modal bare label={t('pack_previews.enlarged_preview')} onClose={() => setExpanded(null)}>
          <div className="preview-full"><img src={shots[expanded].url} alt={t('pack_previews.enlarged_map_preview')} /></div>
        </Modal>
      )}
    </div>
  );
}

function useWide(): boolean {
  const query = t('pack_previews.min_width_1200px');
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
