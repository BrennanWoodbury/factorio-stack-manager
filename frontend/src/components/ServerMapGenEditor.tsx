import type { MapGenSettings } from '../types';
import { MapGenEditor } from './MapGenEditor';
import { MapPreview } from './MapPreview';

export function ServerMapGenEditor({ serverId, value, mode, onChange, mapSettings, onMapSettings }: {
  serverId?: string | null;
  value: MapGenSettings;
  mode: string;
  onChange: (value: MapGenSettings) => void;
  mapSettings?: MapGenSettings | null;
  onMapSettings?: (value: MapGenSettings | null) => void;
}) {
  return (
    <div className={serverId ? 'mapgen-layout' : undefined}>
      {serverId && <aside className="mapgen-preview">
        <MapPreview serverId={serverId} mapGen={value} mode={mode} onChange={onChange} />
      </aside>}
      <MapGenEditor value={value} mode={mode} onChange={onChange} mapSettings={mapSettings} onMapSettings={onMapSettings} />
    </div>
  );
}
