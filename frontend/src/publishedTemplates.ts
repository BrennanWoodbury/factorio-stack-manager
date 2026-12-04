import { useEffect, useState } from 'react';
import { api } from './api';
import type { Modpack } from './types';

/** The Server Templates a server can use, and the default one. */
export interface PublishedTemplates {
  templates: Modpack[];
  defaultId: string | null;
}

let loading: Promise<PublishedTemplates> | null = null;

/** Load the published templates. Calls made while one is under way share it. */
export function loadPublishedTemplates(): Promise<PublishedTemplates> {
  loading ??= Promise.all([api.listModpacks(), api.getGlobalDefaults().catch(() => null)])
    .then(([list, defaults]) => ({
      templates: list.modpacks.filter((t) => t.published !== false && !t.draftOf),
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
    ['Built-in', templates.filter((t) => t.builtin).sort(byName)],
    ['Custom', templates.filter((t) => !t.builtin).sort(byName)],
  ];
  return groups.filter(([, list]) => list.length > 0);
}

/** The template a new server starts with: the one asked for, the default, or a built-in. */
export function startingTemplate({ templates, defaultId }: PublishedTemplates, asked?: string | null): string | null {
  const pick = (id: string | null | undefined) => (id && templates.some((t) => t.id === id) ? id : null);
  return pick(asked) ?? pick(defaultId) ?? templates.find((t) => t.builtin)?.id ?? templates[0]?.id ?? null;
}
