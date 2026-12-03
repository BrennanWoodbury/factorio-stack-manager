import type { MapGenTemplate } from '../types';

/** Presets for a select, under the template they belong to. */
export function PresetOptions({ presets }: { presets: MapGenTemplate[] }) {
  const groups = new Map<string, MapGenTemplate[]>();
  for (const p of presets) groups.set(p.modpackName ?? '', [...(groups.get(p.modpackName ?? '') ?? []), p]);
  return (
    <>
      {[...groups].sort(([a], [b]) => a.localeCompare(b)).map(([pack, list]) => {
        const options = list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>);
        return pack ? <optgroup key={pack} label={pack}>{options}</optgroup> : options;
      })}
    </>
  );
}
