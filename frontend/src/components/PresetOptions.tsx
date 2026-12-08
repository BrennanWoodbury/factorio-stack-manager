import type { MapGenTemplate } from '../types';
import { t } from '../i18n';

/**
 * Presets for a select: Built-in and Custom, which every template can use, then templates' own presets
 * under the template's name: only the given template's, or every template's when none is given.
 */
export function PresetOptions({ presets, templateId }: { presets: MapGenTemplate[]; templateId?: string | null }) {
  const options = (list: MapGenTemplate[]) => list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>);
  const global = presets.filter((p) => p.modpackId === null);
  const groups: [string, MapGenTemplate[]][] = [
    [t('preset_options.built_in'), global.filter((p) => p.builtin)],
    [t('preset_options.custom'), global.filter((p) => !p.builtin)],
  ];
  const byTemplate = new Map<string, MapGenTemplate[]>();
  for (const p of presets.filter((x) => x.modpackId !== null && (!templateId || x.modpackId === templateId))) {
    const name = p.modpackName ?? t('preset_options.other');
    byTemplate.set(name, [...(byTemplate.get(name) ?? []), p]);
  }
  groups.push(...[...byTemplate].sort(([a], [b]) => a.localeCompare(b)));
  return (
    <>
      {groups.filter(([, list]) => list.length > 0).map(([label, list], i) => (
        <optgroup key={i} label={label}>{options(list)}</optgroup>
      ))}
    </>
  );
}
