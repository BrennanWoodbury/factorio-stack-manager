import { useEffect, useState } from 'react';
import { api } from './api';
import type { Modpack } from './types';
import { t } from './i18n';

/** The Server Templates a server can use, and the one the backend says new servers start with. */
export interface PublishedTemplates {
  templates: Modpack[];
  defaultId: string | null;
}

let loading: Promise<PublishedTemplates> | null = null;

/** Load the published templates. Calls made while one is under way share it. */
export function loadPublishedTemplates(): Promise<PublishedTemplates> {
  loading ??= Promise.all([api.listModpacks(), api.getGlobalDefaults().catch(() => null)])
    .then(([list, defaults]) => ({
      templates: list.modpacks.filter((template) => template.published !== false && !template.draftOf),
      defaultId: defaults?.defaults.modpackId ?? null,
    }))
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** The published templates, once loaded. Errors call `onError`. */
export function usePublishedTemplates(onError?: (err: Error) => void): PublishedTemplates | null {
  const [value, setValue] = useState<PublishedTemplates | null>(null);
  useEffect(() => {
    let stopped = false;
    loadPublishedTemplates().then((v) => !stopped && setValue(v), (err: Error) => !stopped && onError?.(err));
    return () => {
      stopped = true;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return value;
}

/** Built-in templates first, then custom ones, each in name order. Empty groups are left out. */
export function groupTemplates(templates: Modpack[]): [string, Modpack[]][] {
  const byName = (a: Modpack, b: Modpack) => a.name.localeCompare(b.name);
  const groups: [string, Modpack[]][] = [
    [t('published_templates.built_in'), templates.filter((template) => template.builtin).sort(byName)],
    [t('published_templates.custom'), templates.filter((template) => !template.builtin).sort(byName)],
  ];
  return groups.filter(([, list]) => list.length > 0);
}

/** The template a new server starts with: the one asked for, the default, or (only if that can't be loaded) a built-in. */
export function startingTemplate({ templates, defaultId }: PublishedTemplates, asked?: string | null): string | null {
  const pick = (id: string | null | undefined) => (id && templates.some((template) => template.id === id) ? id : null);
  return pick(asked) ?? pick(defaultId) ?? templates.find((template) => template.builtin)?.id ?? templates[0]?.id ?? null;
}
