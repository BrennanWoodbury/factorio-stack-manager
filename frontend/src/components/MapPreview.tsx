import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { copyText } from '../clipboard';
import type { MapGenSettings } from '../types';
import { toastError, toastSuccess, run } from '../ui';
import { getPath, isModdedMode, previewPlanetsForMode, setPath } from './MapGenEditor';
import { ExperimentalNote } from './ExperimentalNote';
import { Modal } from './Modal';
import { Button } from './Button';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

/**
 * A random map seed in Factorio's full uint32 range (0 … 2^32-1), excluding 0 and 1
 * — low sentinel values that are reported to be treated as "pick a random seed"
 * rather than as the literal seed. Yields 2 … 4294967295.
 */
export function randomSeed(): number {
  return Math.floor(Math.random() * (2 ** 32 - 2)) + 2;
}

/**
 * Renders a map preview PNG for the given (unsaved) settings via a backend one-shot.
 * For Space Age, each planet (Nauvis, Vulcanus, Fulgora, …) can be previewed; the world
 * seed is held in the settings so every planet shows the same world. Click the image to
 * expand.
 *
 * The seed input box lives here so the preview and the seed stay in lockstep: whatever
 * seed a render uses is written back into the box (via `onChange`), and whatever the box
 * holds is what the next render uses.
 */
export function MapPreview({
  serverId,
  render,
  mapGen,
  onChange,
  mode = 'vanilla',
  planets: packPlanets,
}: {
  /** The server to render with; its mods are used. */
  serverId?: string;
  /** Renders without a server (world-generation presets). Takes precedence. */
  render?: (opts: { mapGen: MapGenSettings; planet: string; seed: number; size: number }) => Promise<Blob>;
  mapGen: MapGenSettings;
  onChange: (v: MapGenSettings) => void;
  mode?: string;
  /** Planets reported by a modpack; replaces the built-in list. */
  planets?: { key: string; label: string }[];
}) {
  const planets = packPlanets ?? previewPlanetsForMode(mode);
  const [planet, setPlanet] = useState(planets.some((p) => p.key === 'nauvis') ? 'nauvis' : (planets[0]?.key ?? 'nauvis'));
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const urlRef = useRef<string | null>(null);

  const seedRaw = getPath(mapGen, ['seed']);
  const seed = typeof seedRaw === 'number' ? String(seedRaw) : '';

  // Revoke the previous object URL whenever it changes / on unmount.
  useEffect(() => {
    urlRef.current = url;
    return () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    };
  }, [url]);

  const setSeed = (value: number | null) => onChange(setPath(mapGen, ['seed'], value));

  const generate = async (which: string, opts?: { reroll?: boolean }) => {
    setBusy(true);
    // Reroll always mints a fresh seed; otherwise reuse the box value, and only pick a
    // random one when the box is empty. Either way we render with an explicit seed and
    // write it back, so the box always shows the seed the preview actually used.
    const current = typeof seedRaw === 'number' ? seedRaw : undefined;
    const effective = opts?.reroll || current === undefined ? randomSeed() : current;
    if (effective !== current) setSeed(effective);
    await run(async () => {
      const opts = { mapGen, planet: which, seed: effective, size: 1024 };
      const blob = render ? await render(opts) : await api.previewMap(serverId!, opts);
      setUrl(URL.createObjectURL(blob));
      setPlanet(which);
    });
    setBusy(false);
  };

  const copySeed = async () => {
    try {
      await copyText(seed);
      toastSuccess(t('map_preview.copied_seed_to_clipboard'));
    } catch {
      toastError(t('map_preview.couldnt_copy_the_seed_you_can'));
    }
  };

  const activeLabel = planets.find((p) => p.key === planet)?.label ?? t('map_preview.nauvis');

  return (
    <div className="mb-12">
      <label className="small">{t('map_preview.map_seed_blank_random')}</label>
      <div className="row gap-8 mb-12">
        <input
          type="number"
          value={seed}
          placeholder={t('map_preview.seed_placeholder')}
          onChange={(e) => {
            const val = e.target.value.trim();
            setSeed(val === '' ? null : Number(val));
          }}
        />
        <Button type="button" size="small" disabled={!seed} onClick={() => void copySeed()}>
          {t('map_preview.copy_seed')}
        </Button>
        <Button
          type="button"
          variant="ghost" size="small"
          disabled={busy}
          onClick={() => void generate(planet, { reroll: true })}
        >
          {t('map_preview.reroll_seed')}
        </Button>
      </div>

      {planets.length > 1 && (
        <div className="row gap-8 mb-8 wrap">
          {planets.map((p) => (
            <Button
              key={p.key}
              className={p.key === planet ? 'primary small' : 'ghost small'}
              disabled={busy}
              onClick={() => void generate(p.key)}
            >
              {p.label}
            </Button>
          ))}
        </div>
      )}
      <div className="row items-center gap-12">
        <Button disabled={busy} onClick={() => void generate(planet)}>
          {busy ? t('map_preview.rendering') : url ? t('map_preview.refresh_preview') : t('map_preview.preview_map')}
        </Button>
        <span className="small muted"><Trans i18nKey="map_preview.renders_your_current_unsaved_settings_2" values={{ activeLabel }} /></span>
      </div>

      {isModdedMode(mode) && (
        <ExperimentalNote style={{ marginTop: 8 }}><Trans i18nKey="map_preview.some_mod_sets_wont_render_2" values={{ value: render
            ? t('map_preview.previews_render_with_the_templates_mods')
            : t('map_preview.previews_render_with_this_servers_mods') }} /></ExperimentalNote>
      )}

      {url && (
        <div className="mt-12">
          <img
            src={url}
            alt={t('map_preview.map_preview')}
            title={t('map_preview.click_to_expand')}
            onClick={() => setExpanded(true)}
            style={{
              width: 260,
              maxWidth: '100%',
              height: 'auto',
              objectFit: 'cover',
              borderRadius: 'var(--radius)',
              border: '1px solid var(--border)',
              cursor: 'zoom-in',
              imageRendering: 'pixelated',
            }}
          />
        </div>
      )}

      {expanded && url && (
        <Modal bare label={t('map_preview.enlarged_map_preview')} onClose={() => setExpanded(false)}>
          <img
            src={url}
            alt={t('map_preview.map_preview_expanded')}
            style={{ maxWidth: '95vw', maxHeight: '95vh', imageRendering: 'pixelated', borderRadius: 8 }}
          />
        </Modal>
      )}
    </div>
  );
}
