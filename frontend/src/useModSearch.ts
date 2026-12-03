import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import type { CatalogEntry, DependencyResolution } from './types';
import { toastError } from './ui';

export interface PickedMod {
  name: string;
  title: string;
  /** The mod that pulled this one in, when it wasn't picked directly. */
  neededBy?: string;
}

export function fmtDownloads(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}k`;
  return String(n);
}

/**
 * Debounced mod portal search plus dependency-aware adding.
 *
 * Add resolves the mod's dependencies first. When it needs nothing the user
 * doesn't already have, it is added straight away; otherwise `pending` holds what
 * would come with it, and `confirm` adds everything the user approved.
 */
export function useModSearch(installed: string[], onAdd: (mods: PickedMod[]) => void, tag?: string) {
  // Looking things up takes a moment, and what is queued can change meanwhile.
  const latestAdd = useRef(onAdd);
  latestAdd.current = onAdd;
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<CatalogEntry[]>([]);
  const [searching, setSearching] = useState(false);
  /** With a tag: mods that don't work on that Factorio version are left out unless asked for. */
  const [all, setAll] = useState(false);
  const [match, setMatch] = useState<{ series: string | null; hidden: number; checked: boolean }>();
  const [resolving, setResolving] = useState<string>();
  const [pending, setPending] = useState<DependencyResolution>();

  const latest = useRef(0);
  useEffect(() => {
    const request = ++latest.current;
    if (query.trim().length < 2) {
      setResults([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        if (tag) {
          const { results: found, ...how } = await api.searchModsFor(query, tag, all);
          if (request !== latest.current) return;
          setResults(found);
          setMatch(how);
        } else {
          const r = await api.searchMods(query);
          if (request === latest.current) setResults(r.results);
        }
      } catch (err) {
        toastError((err as Error).message);
      } finally {
        if (request === latest.current) setSearching(false);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [query, tag, all]);

  /**
   * A resolve failure (the portal being down, say) must not block adding the mod
   * itself, so it falls back to adding just that mod with a warning.
   */
  const add = async (name: string) => {
    const title = results.find((r) => r.name === name)?.title ?? name;
    setResolving(name);
    try {
      const r = await api.resolveModDependencies(name, installed);
      const needsApproval =
        r.required.length > 0 ||
        r.optional.length > 0 ||
        r.missing.length > 0 ||
        r.incompatible.some((d) => d.installed);
      if (needsApproval) setPending(r);
      else latestAdd.current([{ name, title }]);
    } catch (err) {
      toastError(`Couldn't check dependencies: ${(err as Error).message}`);
      latestAdd.current([{ name, title }]);
    } finally {
      setResolving(undefined);
    }
  };

  const confirm = (names: string[]) => {
    if (!pending) return;
    const required = new Map(pending.required.map((d) => [d.name, d]));
    const optional = new Map(pending.optional.map((d) => [d.name, d]));
    setPending(undefined);
    onAdd(
      names.map((name) => ({
        name,
        title: required.get(name)?.title ?? optional.get(name)?.title ?? (name === pending.name ? pending.title : name),
        neededBy: required.get(name)?.via,
      })),
    );
  };

  return { all, setAll, match, query, setQuery, results, searching, resolving, add, pending, confirm, cancel: () => setPending(undefined) };
}
