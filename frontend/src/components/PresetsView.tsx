import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { MapGenTemplate } from '../types';
import { toastError } from '../ui';
import { PackTemplates } from './PackTemplates';

/** The global presets every Server Template can use. */
export function PresetsView({ onOpen, onOpenPreset }: {
  onOpen: (id: string) => void;
  onOpenPreset: (packId: string | null, id: string) => void;
}) {
  const [presets, setPresets] = useState<MapGenTemplate[] | null>(null);
  const load = useCallback(async () => {
    try {
      setPresets((await api.listMapGenTemplates()).templates.filter((t) => t.modpackId === null));
    } catch (err) {
      toastError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (!presets) return <div className="muted">Loading…</div>;
  return <PackTemplates packId={null} templates={presets} onOpen={onOpen} onOpenPreset={onOpenPreset} onChanged={() => void load()} />;
}
