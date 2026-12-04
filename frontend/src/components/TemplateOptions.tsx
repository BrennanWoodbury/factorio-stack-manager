import type { ReactNode } from 'react';
import type { Modpack } from '../types';
import { groupTemplates } from '../publishedTemplates';

/** Server Templates for a select: Built-in first, then Custom, each in name order. */
export function TemplateOptions({ templates, label = (t) => t.name }: {
  templates: Modpack[];
  label?: (t: Modpack) => ReactNode;
}) {
  return (
    <>
      {groupTemplates(templates).map(([name, list]) => (
        <optgroup key={name} label={name}>
          {list.map((t) => <option key={t.id} value={t.id}>{label(t)}</option>)}
        </optgroup>
      ))}
    </>
  );
}
