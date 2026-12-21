import { useEffect, useState, type RefObject } from 'react';
import { api } from './api';
import type { ModDetails } from './types';

/** Shared by every row, so a mod that moves between lists isn't asked for again. */
const cache = new Map<string, { at: number; promise: Promise<ModDetails> }>();
const KEEP_MS = 30 * 60 * 1000;

function load(name: string, tag: string, version: string | null): Promise<ModDetails> {
  const key = JSON.stringify([name, tag, version]);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.promise;
  const promise = api.modDetails(name, tag, version);
  cache.set(key, { at: Date.now(), promise });
  promise.catch(() => cache.delete(key)); // ask again next time
  return promise;
}

/** A mod's details, asked for once its row is on screen or opened. */
export function useModDetails(
  row: RefObject<HTMLElement>,
  { name, tag, version, open, skip }: { name: string; tag: string; version: string | null; open: boolean; skip: boolean },
) {
  const [seen, setSeen] = useState(false);
  const [details, setDetails] = useState<ModDetails | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (seen || skip || !row.current || typeof IntersectionObserver === 'undefined') return;
    const watch = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setSeen(true), { rootMargin: '150px' });
    watch.observe(row.current);
    return () => watch.disconnect();
  }, [row, seen, skip]);

  useEffect(() => {
    if (skip || (!seen && !open)) return;
    let stopped = false;
    setError(null);
    load(name, tag, version).then(
      (d) => !stopped && setDetails(d),
      (err: Error) => !stopped && setError(err.message),
    );
    return () => {
      stopped = true;
    };
  }, [name, tag, version, open, seen, skip]);

  return { details, error };
}
