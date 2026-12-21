import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { MapGenSettings } from '../types';
import { usePackDownloads } from '../usePackDownloads';
import { MapGenEditor, type Planet } from './MapGenEditor';
import { PackPreviews } from './PackPreviews';
import { PreviewStarting } from './PreviewStarting';
import { newViewer, toPlanets } from './TemplateDetail';
import { Button } from './Button';
import { t } from '../i18n';

/** A new server's world, with the same previews and settings as a preset's page. */
export function ServerWorld({ templateId, value, mapSettings, onChange, onSeed, onMapSettings }: {
  templateId: string;
  value: MapGenSettings;
  mapSettings: MapGenSettings | null;
  /** The person changed something. */
  onChange: (value: MapGenSettings) => void;
  onSeed: (seed: number | null) => void;
  onMapSettings: (value: MapGenSettings | null) => void;
}) {
  const { downloads } = usePackDownloads(templateId);
  const ready = downloads?.ready ?? false;
  const [planets, setPlanets] = useState<Planet[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    setPlanets(null);
    try {
      setPlanets(toPlanets(await api.packWorldGen(templateId)));
    } catch (err) {
      setError((err as Error).message);
    }
  }, [templateId]);
  useEffect(() => {
    if (ready) void load();
  }, [ready, load]);

  // Keeps the preview container waiting while this is open.
  useEffect(() => {
    const viewer = newViewer();
    void api.openPreviewSession(templateId, viewer).catch(() => {});
    const close = () => api.closePreviewSession(templateId, viewer);
    window.addEventListener('pagehide', close);
    return () => {
      window.removeEventListener('pagehide', close);
      close();
    };
  }, [templateId]);

  if (error) {
    return (
      <>
        <div className="small mod-failed pre-wrap mb-12">{error}</div>
        <Button onClick={() => void load()}>{t('server_world.try_again')}</Button>
      </>
    );
  }
  if (!planets) {
    return (
      <div className="muted">
        {downloads && !ready ? t('server_world.waiting_for_mods_to_download') : t('server_world.loading_planets_and_settings')}
        {ready && <PreviewStarting factorio={downloads?.factorio} />}
      </div>
    );
  }
  return (
    <div className="mapgen-layout template-layout">
      <aside className="mapgen-preview">
        <PackPreviews
          key={templateId}
          packId={templateId}
          planets={planets}
          settings={value}
          ready={ready}
          revision={downloads?.revision ?? ''}
          seedLocked={false}
          forServer
          onSeed={onSeed}
        />
      </aside>
      <MapGenEditor
        value={value}
        planets={planets}
        presetsOf={templateId}
        onChange={onChange}
        editMapSettings
        mapSettings={mapSettings}
        onMapSettings={onMapSettings}
      />
    </div>
  );
}
