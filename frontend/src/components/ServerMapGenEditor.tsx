import type { MapGenSettings } from '../types';
import { MapGenEditor } from './MapGenEditor';
import { MapPreview } from './MapPreview';

export function ServerMapGenEditor({ serverId, value, mode, onChange }: {
  serverId?: string | null;
  value: MapGenSettings;
  mode: string;
  onChange: (value: MapGenSettings) => void;
}) {
  return (
    <div className={serverId ? 'mapgen-layout' : undefined}>
      {serverId && <aside className="mapgen-preview">
        <MapPreview serverId={serverId} mapGen={value} mode={mode} onChange={onChange} />
      </aside>}
      <MapGenEditor value={value} mode={mode} onChange={onChange} />
    </div>
  );
}
