import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react';
import { toastError } from './ui';
import { poll } from './usePoll';

/**
 * Load something for a component: `data` is null until it arrives, `error` says why it
 * didn't, and `reload` fetches it again. It loads again when `deps` change, ignores
 * answers that come back after the component is gone or the deps moved on, and with
 * `every` polls on an interval, pausing while the browser tab is hidden. Use this instead of a hand-written useEffect + "stopped"
 * flag.
 */
export function useLoad<T>(
  load: () => Promise<T>,
  deps: DependencyList,
  { every, onError = 'keep', keep = true }: {
    /** Load again every this many milliseconds (not while the tab is hidden). */
    every?: number;
    /** keep: put it in `error`; toast: also show a toast; silent: neither (try again next time). */
    onError?: 'keep' | 'toast' | 'silent';
    /** Keep showing the last data while loading again (default), rather than null. */
    keep?: boolean;
  } = {},
): { data: T | null; error: string | null; reload: () => void; setData: (data: T | null) => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(load);
  run.current = load;
  const generation = useRef(0);

  const fetch = useCallback(() => {
    const mine = ++generation.current;
    // A loader that throws before returning a promise fails like one that rejects.
    let loading: Promise<T>;
    try {
      loading = Promise.resolve(run.current());
    } catch (err) {
      loading = Promise.reject(err);
    }
    loading.then(
      (value) => {
        if (mine !== generation.current) return;
        setData(value);
        setError(null);
      },
      (err: Error) => {
        if (mine !== generation.current || onError === 'silent') return;
        setError(err.message);
        if (onError === 'toast') toastError(err.message);
      },
    );
  }, [onError]);

  useEffect(() => {
    if (!keep) setData(null);
    fetch();
    const stop = every ? poll(fetch, every) : undefined;
    return () => {
      generation.current++;
      stop?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, every, fetch]);

  return { data, error, reload: fetch, setData };
}
