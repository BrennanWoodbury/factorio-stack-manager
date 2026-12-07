import { useEffect, useState } from 'react';
import { api } from './api';

interface Dns {
  enabled: boolean;
  /** The host record servers are reached under, without a port. */
  hostRecord: string | null;
}

const OFF: Dns = { enabled: false, hostRecord: null };
let cached: Promise<Dns> | null = null;

/** DNS automation's state, asked once and shared until DNS settings change. */
function useDns(): Dns {
  const [dns, setDns] = useState(OFF);
  useEffect(() => {
    let stopped = false;
    // Async from the start, so a failure of any kind just means "off".
    cached ??= Promise.resolve().then(() => api.systemStatus()).then(
      (s) => ({ enabled: !!s?.dns?.enabled, hostRecord: s?.dns?.hostRecord ?? null }),
      () => {
        cached = null;
        return OFF;
      },
    );
    void cached.then((d) => !stopped && setDns(d));
    return () => {
      stopped = true;
    };
  }, []);
  return dns;
}

/** Whether DNS automation is set up and on. Everything DNS-related hides while it isn't. */
export function useDnsActive(): boolean {
  return useDns().enabled;
}

/** The host record servers are reached under while DNS is on, or null. */
export function useDnsHost(): string | null {
  const dns = useDns();
  return dns.enabled ? dns.hostRecord : null;
}

/** Forget the cached answer, after DNS settings change. */
export function dnsActiveChanged(): void {
  cached = null;
}
