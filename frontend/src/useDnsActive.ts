import { useEffect, useState } from 'react';
import { api } from './api';

let cached: Promise<boolean> | null = null;

/**
 * Whether DNS automation is set up and on, asked once and shared until DNS settings change.
 * Everything DNS-related hides while it isn't.
 */
export function useDnsActive(): boolean {
  const [active, setActive] = useState(false);
  useEffect(() => {
    let stopped = false;
    // Async from the start, so a failure of any kind just means "off".
    cached ??= Promise.resolve().then(() => api.systemStatus()).then(
      (s) => !!s?.dns?.enabled,
      () => {
        cached = null;
        return false;
      },
    );
    void cached.then((on) => !stopped && setActive(on));
    return () => {
      stopped = true;
    };
  }, []);
  return active;
}

/** Forget the cached answer, after DNS settings change. */
export function dnsActiveChanged(): void {
  cached = null;
}
