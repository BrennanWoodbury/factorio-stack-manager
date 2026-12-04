import type { ReactNode } from 'react';
import type { Modpack } from '../types';

/** Server Templates for a select: Built-in first, then Custom, each in name order. */
export function TemplateOptions({ templates, label = (t) => t.name }: {
  templates: Modpack[];
  label?: (t: Modpack) => ReactNode;
}) {
  const byName = (a: Modpack, b: Modpack) => a.name.localeCompare(b.name);
  const groups: [string, Modpack[]][] = [
    ['Built-in', templates.filter((t) => t.builtin).sort(byName)],
    ['Custom', templates.filter((t) => !t.builtin).sort(byName)],
  ];
  return (
    <>
      {groups.filter(([, list]) => list.length > 0).map(([name, list]) => (
        <optgroup key={name} label={name}>
          {list.map((t) => <option key={t.id} value={t.id}>{label(t)}</option>)}
        </optgroup>
      ))}
    </>
  );
}
