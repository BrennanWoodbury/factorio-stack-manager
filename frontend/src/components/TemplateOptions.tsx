import type { ReactNode } from 'react';
import type { Modpack } from '../types';
import { groupTemplates } from '../publishedTemplates';

/** Server Templates for a select: Built-in first, then Custom, each in name order. */
export function TemplateOptions({ templates, label = (template) => template.name }: {
  templates: Modpack[];
  label?: (template: Modpack) => ReactNode;
}) {
  return (
    <>
      {groupTemplates(templates).map(([name, list]) => (
        <optgroup key={name} label={name}>
          {list.map((template) => <option key={template.id} value={template.id}>{label(template)}</option>)}
        </optgroup>
      ))}
    </>
  );
}
