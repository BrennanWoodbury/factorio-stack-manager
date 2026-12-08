import { api } from '../api';
import { Button } from './Button';
import { useLoad } from '../useLoad';
import { t } from '../i18n';

interface Counts {
  running: number;
  stopped: number;
  crashed: number;
}

/** How many servers are running, stopped and crash looping, for the header. Clicking goes to the servers. */
export function ServerCounts({ onOpen }: { onOpen: () => void }) {
  const { data: counts } = useLoad<Counts>(async () => {
    const { servers } = await api.listServers();
    const states = await Promise.all(servers.map((s) => api.status(s.id).then((r) => r.status, () => s.status)));
    return {
      running: states.filter((s) => s === 'running').length,
      crashed: states.filter((s) => s === 'crashed').length,
      stopped: states.filter((s) => s !== 'running' && s !== 'crashed').length,
    };
  }, [], { every: 10_000, onError: 'silent' });
  if (!counts) return null;
  const chip = (n: number, label: string, cls: string) => (
    <span className={`header-count ${n > 0 ? cls : ''}`} title={`${n} ${label}`}>
      <span className="dot" /> {n} {label}
    </span>
  );
  return (
    <Button type="button" variant="ghost" className="header-counts" aria-label={t('server_counts.server_states')} onClick={onOpen}>
      {chip(counts.running, 'running', 'is-running')}
      {chip(counts.stopped, 'stopped', 'is-stopped')}
      {chip(counts.crashed, 'crash looping', 'is-crashed')}
    </Button>
  );
}
