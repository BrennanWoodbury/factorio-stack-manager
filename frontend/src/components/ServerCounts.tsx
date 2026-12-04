import { useEffect, useState } from 'react';
import { api } from '../api';

interface Counts {
  running: number;
  stopped: number;
  crashed: number;
}

/** How many servers are running, stopped and crash looping, for the header. Clicking goes to the servers. */
export function ServerCounts({ onOpen }: { onOpen: () => void }) {
  const [counts, setCounts] = useState<Counts | null>(null);
  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const { servers } = await api.listServers();
        const states = await Promise.all(servers.map((s) => api.status(s.id).then((r) => r.status, () => s.status)));
        if (stopped) return;
        setCounts({
          running: states.filter((s) => s === 'running').length,
          crashed: states.filter((s) => s === 'crashed').length,
          stopped: states.filter((s) => s !== 'running' && s !== 'crashed').length,
        });
      } catch {
        /* try again next time */
      }
    };
    void load();
    const t = setInterval(() => void load(), 10_000);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, []);
  if (!counts) return null;
  const chip = (n: number, label: string, cls: string) => (
    <span className={`header-count ${n > 0 ? cls : ''}`} title={`${n} ${label}`}>
      <span className="dot" /> {n} {label}
    </span>
  );
  return (
    <button type="button" className="ghost header-counts" aria-label="Server states" onClick={onOpen}>
      {chip(counts.running, 'running', 'is-running')}
      {chip(counts.stopped, 'stopped', 'is-stopped')}
      {chip(counts.crashed, 'crash looping', 'is-crashed')}
    </button>
  );
}
